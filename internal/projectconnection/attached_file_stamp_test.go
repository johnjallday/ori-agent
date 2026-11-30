//go:build unix

package projectconnection

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestAttachmentNeverStampsAnUnreviewedReplacement(t *testing.T) {
	root := t.TempDir()
	file := filepath.Join(root, "Take.rpp")
	write := func() {
		t.Helper()
		if err := os.WriteFile(file, []byte("fixture"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write()
	scan, err := ScanExistingProject(root, &projecttemplates.AttachExistingDeclaration{EntryExtensions: []string{".rpp"}})
	if err != nil {
		t.Fatal(err)
	}
	// Even if the input digest has already passed and the owner check takes a
	// moment, the commit must not bind the replacement as the reviewed file.
	if err := os.Rename(file, file+".moved"); err != nil {
		t.Fatal(err)
	}
	write()
	ws := &workspace.Workspace{ID: "child"}
	if err := scan.RecordAttachment(ws, "Song", "Take.rpp", "project"); !errors.Is(err, ErrChanged) || len(ws.DirectoryReferences) != 0 || ws.SharedData != nil {
		t.Fatalf("changed file recorded: %v", err)
	}
	if err := scan.RecordAttachment(ws, "Song", "Other.rpp", "project"); !errors.Is(err, ErrEntryNotFound) {
		t.Fatalf("unlisted file selected: %v", err)
	}
}
