package workspace

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/logger"
)

// NoteFileParams contains the parameters needed to sync a note to disk.
type NoteFileParams struct {
	ID          string
	WorkspaceID string
	Name        string
	Content     string
	Tags        []string
	CreatedAt   time.Time
	UpdatedAt   time.Time
	CreateOnly  bool // initial delivery must never replace a person's file
}

// SyncNoteFile writes a note as a markdown file in the workspace's notes directory.
// The file contains YAML frontmatter (id, timestamps) followed by the note content.
// This is a no-op if the FileStore is nil or the workspace folder is not found.
func SyncNoteFile(fs *FileStore, note NoteFileParams) {
	if fs == nil {
		return
	}

	folderPath, err := fs.GetFolderPath(note.WorkspaceID)
	if err != nil {
		logger.Debug("Cannot sync note to file: workspace folder not found", logger.Fields{
			"note_id":      note.ID,
			"workspace_id": note.WorkspaceID,
			"error":        err,
		})
		return
	}

	if err := writeNoteMirror(folderPath, note); err != nil {
		logger.Warn("Could not safely mirror note", logger.Fields{"note_id": note.ID, "error": err})
	}
}

// Pin the folder for the entire operation, including later edits and deletes.
func openNoteDirectory(folder string, create bool) (*os.Root, error) {
	info, err := os.Lstat(folder)
	if err != nil || !info.IsDir() {
		return nil, ErrSourceChanged
	}
	root, err := os.OpenRoot(folder) // #nosec G304 G703 -- FileStore-resolved workspace, identity verified below.
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	if current, err := root.Stat("."); err != nil || !os.SameFile(info, current) {
		return nil, ErrSourceChanged
	}
	if create {
		if err := root.Mkdir(NotesDir, 0750); err != nil && !os.IsExist(err) {
			return nil, err
		}
	}
	return openContainedDir(root, NotesDir)
}

// The filename contains only a short prefix. It is not proof that an existing
// file belongs to the note; a collision at first delivery must stay harmless.
func ownsNoteMirror(dir *os.Root, name, id string) bool {
	info, err := dir.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || id == "" || filepath.Base(name) != name {
		return false
	}
	f, err := dir.Open(name)
	if err != nil {
		return false
	}
	defer func() { _ = f.Close() }()
	want := fmt.Sprintf("---\nid: %q\n", id)
	header := make([]byte, len(want))
	_, err = io.ReadFull(f, header)
	return err == nil && string(header) == want
}

func writeNoteMirror(folder string, note NoteFileParams) error {
	dir, err := openNoteDirectory(folder, true)
	if err != nil {
		return err
	}
	defer func() { _ = dir.Close() }()
	name := NoteFilename(note.Name, note.ID)
	if filepath.Base(name) != name || note.ID == "" {
		return ErrSourceChanged
	}
	if err := createNoteMirror(dir, name, note); !os.IsExist(err) || note.CreateOnly {
		return err
	}
	// Replace the directory entry, never truncate a hard link's target.
	tmp := ".note-" + uuid.NewString()
	if err := createNoteMirror(dir, tmp, note); err != nil {
		return err
	}
	defer func() { _ = dir.Remove(tmp) }()
	if !ownsNoteMirror(dir, name, note.ID) {
		return ErrSourceChanged
	}
	return dir.Rename(tmp, name)
}

// ReplaceNoteMirror is the stricter write used by review restoration. The
// file may have been edited outside Ori without being imported yet. Require
// the entire expected mirror, not just ownership of its eight-character path.
func ReplaceNoteMirror(fs *FileStore, before, after NoteFileParams) error {
	if fs == nil {
		return nil // DB-only note store
	}
	if before.WorkspaceID != after.WorkspaceID || before.ID == "" || before.ID != after.ID {
		return ErrSourceChanged
	}
	folder, err := fs.GetFolderPath(before.WorkspaceID)
	if err != nil {
		return err
	}
	dir, err := openNoteDirectory(folder, false)
	if err != nil {
		return err
	}
	defer func() { _ = dir.Close() }()
	old, next := NoteFilename(before.Name, before.ID), NoteFilename(after.Name, after.ID)
	if filepath.Base(old) != old || filepath.Base(next) != next || !matchesNoteMirror(dir, old, before) {
		return ErrSourceChanged
	}
	// Stage privately. Never truncate an existing file or follow a link.
	tmp := ".note-" + uuid.NewString()
	if err := createNoteMirror(dir, tmp, after); err != nil {
		return err
	}
	defer func() { _ = dir.Remove(tmp) }()
	if old == next {
		if !matchesNoteMirror(dir, old, before) {
			return ErrSourceChanged
		}
		return dir.Rename(tmp, old)
	}
	// A rename must not evict a colliding destination. Publish the complete
	// file exclusively before removing the old one, and unwind on failure.
	if err := dir.Link(tmp, next); err != nil {
		return err
	}
	if !matchesNoteMirror(dir, old, before) {
		err = ErrSourceChanged
	} else {
		err = dir.Remove(old)
	}
	if err != nil && matchesNoteMirror(dir, next, after) {
		_ = dir.Remove(next)
	}
	return err
}

func matchesNoteMirror(dir *os.Root, name string, note NoteFileParams) bool {
	info, err := dir.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	want := noteMarkdown(note)
	if info.Size() != int64(len(want)) {
		return false
	}
	f, err := dir.Open(name)
	if err != nil {
		return false
	}
	defer func() { _ = f.Close() }()
	if opened, err := f.Stat(); err != nil || !os.SameFile(info, opened) {
		return false
	}
	got, err := io.ReadAll(io.LimitReader(f, info.Size()+1))
	return err == nil && bytes.Equal(got, want)
}

func createNoteMirror(dir *os.Root, name string, note NoteFileParams) error {
	f, err := dir.OpenFile(name, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(noteMarkdown(note))
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	return err
}

func noteMarkdown(note NoteFileParams) []byte {
	var sb strings.Builder
	sb.WriteString("---\n")
	fmt.Fprintf(&sb, "id: %q\n", note.ID)
	fmt.Fprintf(&sb, "name: %q\n", note.Name)
	if tags := NormalizeWorkspaceTags(note.Tags); len(tags) > 0 {
		// Obsidian-compatible tag list so tags survive in the folder.
		sb.WriteString("tags:\n")
		for _, tag := range tags {
			fmt.Fprintf(&sb, "  - %q\n", tag)
		}
	}
	fmt.Fprintf(&sb, "created_at: %q\n", note.CreatedAt.Format("2006-01-02T15:04:05Z07:00"))
	fmt.Fprintf(&sb, "updated_at: %q\n", note.UpdatedAt.Format("2006-01-02T15:04:05Z07:00"))
	sb.WriteString("---\n\n")
	sb.WriteString(note.Content)

	// Ensure content ends with a newline
	if !strings.HasSuffix(note.Content, "\n") {
		sb.WriteString("\n")
	}

	return []byte(sb.String())
}

// DeleteNoteFile removes a note's markdown file from the workspace's notes directory.
// This is a no-op if the FileStore is nil or the workspace folder is not found.
func DeleteNoteFile(fs *FileStore, workspaceID, noteID, noteName string) {
	if fs == nil {
		return
	}

	folderPath, err := fs.GetFolderPath(workspaceID)
	if err != nil {
		return
	}

	dir, err := openNoteDirectory(folderPath, false)
	if err != nil {
		return
	}
	defer func() { _ = dir.Close() }()
	filename := NoteFilename(noteName, noteID)
	if !ownsNoteMirror(dir, filename, noteID) {
		return
	}
	if err := dir.Remove(filename); err != nil && !os.IsNotExist(err) {
		logger.Error("Failed to delete note file", logger.Fields{
			"path":    filename,
			"note_id": noteID,
			"error":   err,
		})
	}
}

// NoteFilename generates a filename for a note.
// Format: {slugified-name}--{first 8 chars of ID}.md
func NoteFilename(name, id string) string {
	slug := Slugify(name)

	shortID := id
	if len(shortID) > 8 {
		shortID = shortID[:8]
	}

	return slug + "--" + shortID + ".md"
}
