package workspace

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/logger"
)

// NoteTagOwnerOnly keeps a note from the workspace's agents: they are not told
// of it, and it has no file in the notes folder. Removing the tag shares it.
const NoteTagOwnerOnly = "owner-only"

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
// An owner-only note has no file: a workspace's agents may read its notes
// folder. One written before the tag was added is taken away.
func SyncNoteFile(fs *FileStore, note NoteFileParams) {
	if fs == nil {
		return
	}
	if slices.Contains(note.Tags, NoteTagOwnerOnly) {
		DeleteNoteFile(fs, note.WorkspaceID, note.ID, note.Name)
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
	return openOwnedNoteDirectory(folder, create, "")
}

func openOwnedNoteDirectory(folder string, create bool, owner string) (*os.Root, error) {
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
	if owner != "" {
		marker, err := root.Lstat(WorkspaceConfigFile)
		if err != nil || !marker.Mode().IsRegular() {
			return nil, ErrSourceChanged
		}
		data, err := root.ReadFile(WorkspaceConfigFile)
		var ws struct {
			ID string `json:"id"`
		}
		if err != nil || json.Unmarshal(data, &ws) != nil || ws.ID != owner {
			return nil, ErrSourceChanged
		}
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

// NoteMirrorRestore pins the owning directory before SQLite's writer lock.
// Neither the staged file nor the displaced one is visible to import or
// continuity. Only publish a Markdown file for a committed note version.
type NoteMirrorRestore struct {
	dir                          *os.Root
	old, next, staged, displaced string
	before                       NoteFileParams
	claimed                      bool
}

func PrepareNoteMirrorRestore(fs *FileStore, before, after NoteFileParams, token uuid.UUID) (*NoteMirrorRestore, error) {
	if fs == nil || before.WorkspaceID == "" || before.WorkspaceID != after.WorkspaceID || before.ID == "" || before.ID != after.ID {
		return nil, ErrSourceChanged
	}
	folder, err := fs.GetFolderPath(before.WorkspaceID)
	if err != nil {
		return nil, err
	}
	dir, err := openOwnedNoteDirectory(folder, false, before.WorkspaceID)
	if err != nil {
		return nil, err
	}
	m := &NoteMirrorRestore{dir: dir, old: NoteFilename(before.Name, before.ID), next: NoteFilename(after.Name, after.ID), before: before,
		staged: ".tmp-note-" + token.String(), displaced: ".tmp-previous-" + token.String()}
	if filepath.Base(m.old) != m.old || filepath.Base(m.next) != m.next || !matchesNoteMirror(dir, m.old, before) {
		_ = dir.Close()
		return nil, ErrSourceChanged
	}
	if err := createNoteMirror(dir, m.staged, after); err != nil {
		_ = dir.Close()
		return nil, err
	}
	// Reserve a private destination and check no-clobber publication is
	// supported on this volume before displacing any user-visible file.
	if err := dir.Link(m.staged, m.displaced); err != nil {
		_ = dir.Remove(m.staged)
		_ = dir.Close()
		return nil, err
	}
	return m, nil
}

// Claim moves the entry aside BEFORE comparing its bytes. An editor's atomic
// replacement during the initial check is thus preserved, never overwritten.
func (m *NoteMirrorRestore) Claim() error {
	if err := m.dir.Rename(m.old, m.displaced); err != nil {
		return err
	}
	m.claimed = true
	if !matchesNoteMirror(m.dir, m.displaced, m.before) {
		return ErrSourceChanged
	}
	if _, err := m.dir.Lstat(m.next); !os.IsNotExist(err) {
		return ErrSourceChanged
	}
	return nil
}

// Finish publishes exclusively, including rollback. Never remove an editor's
// newer save to make room. Leave the displaced file intact on a conflict.
func (m *NoteMirrorRestore) Finish(committed bool) error {
	defer func() { _ = m.dir.Close() }()
	if !m.claimed {
		_ = m.dir.Remove(m.staged)
		return m.dir.Remove(m.displaced)
	}
	if !committed {
		if err := m.dir.Link(m.displaced, m.old); err != nil {
			return err
		}
	} else {
		if err := m.dir.Link(m.staged, m.next); err != nil {
			return err
		}
		if !matchesNoteMirror(m.dir, m.displaced, m.before) {
			return ErrSourceChanged
		}
	}
	_ = m.dir.Remove(m.staged)
	return m.dir.Remove(m.displaced)
}

// RecoverNoteMirror only republishes the exact committed version from this
// installation's interrupted restore. Never infer authority from a scratch
// filename or replace a newer file. An unrecognized backup stays untouched.
func RecoverNoteMirror(fs *FileStore, n NoteFileParams, token uuid.UUID, committed bool) error {
	folder, err := fs.GetFolderPath(n.WorkspaceID)
	if err != nil {
		return err
	}
	dir, err := openOwnedNoteDirectory(folder, false, n.WorkspaceID)
	if err != nil {
		return err
	}
	defer func() { _ = dir.Close() }()
	name := NoteFilename(n.Name, n.ID)
	if filepath.Base(name) != name {
		return ErrSourceChanged
	}
	pending := ".tmp-previous-" + token.String()
	if committed {
		pending = ".tmp-note-" + token.String()
	}
	if !matchesNoteMirror(dir, name, n) {
		if !matchesNoteMirror(dir, pending, n) {
			return ErrSourceChanged
		}
		if err := dir.Link(pending, name); err != nil {
			return err
		}
	}
	if matchesNoteMirror(dir, pending, n) {
		_ = dir.Remove(pending)
	}
	return nil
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
	if err != nil && strings.HasPrefix(name, ".tmp-note-") {
		_ = dir.Remove(name)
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
