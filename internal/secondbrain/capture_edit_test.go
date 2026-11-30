package secondbrain

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCapturePublicationRefusesALateReplacementOrRemoval(t *testing.T) {
	for _, remove := range []bool{false, true} {
		tree := newWriterTree(t)
		writer := newWriterFor(t, tree.vault)
		c, err := NewCapture("original", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		rel := c.Rel(1)
		name := filepath.Base(rel)
		if _, err := writer.Create(rel, NoteKindCapture, c.Body); err != nil {
			t.Fatal(err)
		}
		opened, err := ReadPreview(tree.vault, PreviewInbox, name)
		if err != nil || opened.Capture == nil {
			t.Fatal("open", err)
		}
		dir, err := os.OpenRoot(filepath.Join(tree.vault, FolderInbox))
		if err != nil {
			t.Fatal(err)
		}
		next := RenderNote(NoteKindCapture, []byte("replacement"))
		temp, err := writeTemp(dir, next)
		if err != nil {
			t.Fatal(err)
		}
		if remove {
			err = dir.Remove(name)
		} else {
			err = dir.WriteFile(name, []byte("late external edit"), 0600)
		}
		if err != nil {
			t.Fatal(err)
		}
		if err := replaceCapture(dir, temp, name, opened.Capture.Revision, next); !errors.Is(err, ErrCaptureChanged) {
			t.Fatal("accepted race", err)
		}
		b, err := dir.ReadFile(name)
		if remove && !os.IsNotExist(err) || !remove && (err != nil || string(b) != "late external edit") {
			t.Fatal("lost external change", err)
		}
		if _, err := dir.Lstat(temp); !os.IsNotExist(err) {
			t.Fatal("unexpected stage left over", err)
		}
		_ = dir.Close()
	}
}
