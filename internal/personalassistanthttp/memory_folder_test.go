package personalassistanthttp

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestMemoryFolderPublishesOnlyCompleteFiles(t *testing.T) {
	root := t.TempDir()
	info, err := os.Stat(root)
	if err != nil {
		t.Fatal(err)
	}
	d := memoryDestination{dir: info, path: root}
	path := filepath.Join(root, memoryDirectory, memoryFile)
	full := errors.New("disk full")
	err = d.publish(func(f *os.File) error {
		if _, err := f.WriteString("partial"); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatal("published before completion", err)
		}
		return full
	})
	if !errors.Is(err, full) {
		t.Fatal(err)
	}
	if files, err := os.ReadDir(root); err != nil || len(files) != 0 {
		t.Fatal(files, err)
	}
	if err := d.write("complete"); err != nil {
		t.Fatal(err)
	}
	if entries, err := os.ReadDir(filepath.Dir(path)); err != nil || len(entries) != 1 || entries[0].Name() != memoryFile {
		t.Fatal(entries, err)
	}
}
