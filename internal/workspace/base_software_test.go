package workspace

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestBaseSoftwareDiscoveryReportsPartialAndSkipsSymlinks(t *testing.T) {
	root := t.TempDir()
	for i := 0; i < BaseProjectLimit+2; i++ {
		folder := filepath.Join(root, fmt.Sprintf("project%03d", i))
		if err := os.Mkdir(folder, 0750); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(filepath.Join(folder, ".git"), 0750); err != nil {
			t.Fatal(err)
		}
	}
	rows, id, partial, err := DiscoverBaseProjects(t.Context(), root, false)
	if err != nil || !partial || len(rows) != BaseProjectLimit || id == "" {
		t.Fatalf("partial=%v count=%d err=%v", partial, len(rows), err)
	}
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(root, link); err != nil {
		t.Skip(err)
	}
	if _, _, _, err := DiscoverBaseProjects(t.Context(), link, false); err == nil {
		t.Fatal("followed link")
	}
	if rows[0].Marker != "git repository" || rows[0].Identity == "" {
		t.Fatal("missing git marker or witness")
	}
}
