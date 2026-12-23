package durable

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// A closed file tells the two behaviours apart without a disk: a real sync
// refuses it, and the test-binary shortcut never looks at it.
func closedFile(t *testing.T) *os.File {
	t.Helper()
	f, err := os.Create(filepath.Join(t.TempDir(), "note"))
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestSyncIsSkippedInATestBinary(t *testing.T) {
	if !skip {
		t.Fatal("a test binary must start with the sync skipped")
	}
	if err := Sync(closedFile(t)); err != nil {
		t.Fatalf("the skipped sync touched the file: %v", err)
	}
}

func TestSyncReachesTheFileEverywhereElse(t *testing.T) {
	skip = false
	t.Cleanup(func() { skip = true })
	if err := Sync(closedFile(t)); !errors.Is(err, os.ErrClosed) {
		t.Fatalf("sync of a closed file: %v, want %v", err, os.ErrClosed)
	}
	f, err := os.Create(filepath.Join(t.TempDir(), "note"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = f.Close() })
	if _, err := f.WriteString("kept"); err != nil {
		t.Fatal(err)
	}
	if err := Sync(f); err != nil {
		t.Fatalf("sync of an open file: %v", err)
	}
}
