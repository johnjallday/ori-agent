package workspace

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
)

func TestNoteRestorePreservesConcurrentEditorReplacement(t *testing.T) {
	for _, during := range []string{"before claim", "before publish"} {
		t.Run(during, func(t *testing.T) {
			fs, err := NewFileStore(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = fs.Close() }()
			if err := fs.Save(newTestWorkspace("ws", "Market")); err != nil {
				t.Fatal(err)
			}
			n := NoteFileParams{ID: "abc", WorkspaceID: "ws", Name: "List", Content: "4 lemons"}
			SyncNoteFile(fs, n)
			folder, _ := fs.GetFolderPath(n.WorkspaceID)
			path := filepath.Join(folder, NotesDir, NoteFilename(n.Name, n.ID))
			after := n
			after.Content = "2 lemons"
			m, err := PrepareNoteMirrorRestore(fs, n, after, uuid.New())
			if err != nil {
				t.Fatal(err)
			}
			if !continuityNeverCovered("notes/"+m.staged, false) || !continuityNeverCovered("notes/"+m.displaced, false) {
				t.Fatal("restore scratch could travel")
			}
			if during == "before publish" {
				if err := m.Claim(); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.WriteFile(path+".edit", []byte("later edit"), 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.Rename(path+".edit", path); err != nil {
				t.Fatal(err)
			}
			if during == "before claim" {
				if err := m.Claim(); err == nil {
					t.Fatal("claimed editor's replacement")
				}
				if err := m.Finish(false); err != nil {
					t.Fatal(err)
				}
			} else if err := m.Finish(true); err == nil {
				t.Fatal("published over editor")
			}
			if got, err := os.ReadFile(path); err != nil || string(got) != "later edit" {
				t.Fatal(string(got), err)
			}
		})
	}
}
