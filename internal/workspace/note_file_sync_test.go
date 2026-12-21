package workspace

import (
	"os"
	"path/filepath"
	"testing"
)

func TestNewNoteMirrorNeverReplacesFilesOrFollowsLinks(t *testing.T) {
	folder := t.TempDir()
	note := NoteFileParams{ID: "12345678", Name: "Project description", Content: "Original"}
	if err := writeNewNoteFile(folder, note); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(folder, NotesDir, NoteFilename(note.Name, note.ID))
	note.Content = "Changed"
	if err := writeNewNoteFile(folder, note); err == nil {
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
	if err := writeNewNoteFile(other, note); err == nil {
		t.Fatal("followed linked notes directory")
	}
	if entries, err := os.ReadDir(external); err != nil || len(entries) != 0 {
		t.Fatal("wrote outside the workspace", err)
	}
}
