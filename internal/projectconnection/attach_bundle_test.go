package projectconnection

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

var plainSongTypes = &projecttemplates.AttachExistingDeclaration{EntryExtensions: []string{".als", ".logicx"}}

// A Logic project is a folder named <song>.logicx. The scan takes it as a
// candidate because the host table marks that file type as a project folder,
// binds its identity, and records it as the entry; any other folder, and a link
// to one, is not a candidate (plain-song-team R13).
func TestScanExistingProject_TakesARecognizedProjectFolder(t *testing.T) {
	root := t.TempDir()
	for _, folder := range []string{"Night.logicx/Alternatives", "Set.als"} {
		if err := os.MkdirAll(filepath.Join(root, folder), 0o750); err != nil {
			t.Fatal(err)
		}
	}
	scan, err := ScanExistingProject(root, plainSongTypes)
	if err != nil || !slices.Equal(scan.Candidates, []string{"Night.logicx"}) {
		t.Fatalf("scan: %+v %v", scan.Candidates, err)
	}
	ws := &workspace.Workspace{ID: "night"}
	if err := scan.RecordAttachment(ws, "Night", "Night.logicx", "reference-1"); err != nil {
		t.Fatalf("record: %v", err)
	}
	locator, err := workspace.GetProjectEntryLocator(ws.SharedData)
	if err != nil || locator == nil || locator.RelativePath != "Night.logicx" {
		t.Fatalf("locator: %+v %v", locator, err)
	}
}

func TestScanExistingProject_RefusesALinkedProjectFolder(t *testing.T) {
	root, elsewhere := t.TempDir(), t.TempDir()
	if err := os.Mkdir(filepath.Join(elsewhere, "Night.logicx"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(elsewhere, "Night.logicx"), filepath.Join(root, "Night.logicx")); err != nil {
		t.Fatal(err)
	}
	if _, err := ScanExistingProject(root, plainSongTypes); !errors.Is(err, ErrNoProjectEntry) {
		t.Fatalf("a linked project folder was taken: %v", err)
	}
}

// Several project folders of one app side by side are several songs; the
// folder is not attached as one (R41). Several Ableton sets stay one project.
func TestScanExistingProject_RefusesProjectFoldersSideBySide(t *testing.T) {
	root := t.TempDir()
	for _, folder := range []string{"A.logicx", "B.logicx"} {
		if err := os.Mkdir(filepath.Join(root, folder), 0o750); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := ScanExistingProject(root, plainSongTypes); !errors.Is(err, ErrProjectsSideBySide) {
		t.Fatalf("side by side: %v", err)
	}
	sets := t.TempDir()
	for _, name := range []string{"One.als", "Two.als"} {
		if err := os.WriteFile(filepath.Join(sets, name), []byte("set"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if scan, err := ScanExistingProject(sets, plainSongTypes); err != nil || len(scan.Candidates) != 2 {
		t.Fatalf("two Ableton sets: %+v %v", scan.Candidates, err)
	}
}
