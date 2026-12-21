package workspace

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestNoteMirrorCollisionSurvivesEditAndDelete(t *testing.T) {
	store, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := newTestWorkspace("collision", "Collision")
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	folder, err := store.GetFolderPath(ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	original := NoteFileParams{ID: "12345678-first", WorkspaceID: ws.ID, Name: "Recipes", Content: "Mine"}
	SyncNoteFile(store, original)
	path := filepath.Join(folder, NotesDir, NoteFilename(original.Name, original.ID))
	other := original
	other.ID, other.Content = "12345678-second", "Other"
	for _, create := range []bool{true, false} {
		other.CreateOnly = create
		SyncNoteFile(store, other)
	}
	DeleteNoteFile(store, ws.ID, other.ID, other.Name)
	if got, err := os.ReadFile(path); err != nil || string(got) != string(noteMarkdown(original)) {
		t.Fatal(err, string(got))
	}
	original.Content = "My edit"
	SyncNoteFile(store, original)
	if got, err := os.ReadFile(path); err != nil || string(got) != string(noteMarkdown(original)) {
		t.Fatal(err, string(got))
	}
	DeleteNoteFile(store, ws.ID, original.ID, original.Name)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal(err)
	}
}

func TestProjectNoteDoesNotAutoStoreResults(t *testing.T) {
	path := filepath.Join(t.TempDir(), "private.txt")
	task := &Task{Context: map[string]any{TaskContextFirstTaskRecipe: ProjectNoteRecipe}, ResultStorage: &ResultStorageConfig{Enabled: true, FilePath: path}}
	AutoStoreResult(newTestWorkspace("output", "Output"), task, "Done", nil)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("unexpected external result", err)
	}
}

func TestNoteMirrorCreatesPrivateFiles(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX mode bits")
	}
	store, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := newTestWorkspace("private-notes", "Private notes")
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	folder, err := store.GetFolderPath(ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, note := range []NoteFileParams{
		{ID: "ordinary", WorkspaceID: ws.ID, Name: "Ordinary"},
		{ID: "project", WorkspaceID: ws.ID, Name: "Project description", CreateOnly: true},
	} {
		SyncNoteFile(store, note)
		info, err := os.Stat(filepath.Join(folder, NotesDir, NoteFilename(note.Name, note.ID)))
		if err != nil {
			t.Fatal(err)
		}
		if perm := info.Mode().Perm(); perm != 0600 {
			t.Errorf("%s permissions = %o, want 0600", note.ID, perm)
		}
	}
}

func TestNewNoteMirrorNeverReplacesFilesOrFollowsLinks(t *testing.T) {
	folder := t.TempDir()
	note := NoteFileParams{ID: "12345678", Name: "Project description", Content: "Original", CreateOnly: true}
	if err := writeNoteMirror(folder, note); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(folder, NotesDir, NoteFilename(note.Name, note.ID))
	note.Content = "Changed"
	if err := writeNoteMirror(folder, note); err == nil {
		t.Fatal("overwrote existing note")
	}
	note.Content = "Original"
	if data, err := os.ReadFile(target); err != nil || string(data) != string(noteMarkdown(note)) {
		t.Fatal("changed original", err)
	}
	other, external := t.TempDir(), t.TempDir()
	if err := os.Symlink(external, filepath.Join(other, NotesDir)); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	if err := writeNoteMirror(other, note); err == nil {
		t.Fatal("followed linked notes directory")
	}
	if entries, err := os.ReadDir(external); err != nil || len(entries) != 0 {
		t.Fatal("wrote outside the workspace", err)
	}
}
