package projectlibrary

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestResolveLinkedAppFileChecksCurrentLinkAndAttachedFile(t *testing.T) {
	s, scope, fixture := createScopedBrowserFixture(t, t.TempDir(), Scope{OwnerUserID: "local", HomeID: "browser-home", ProviderID: "music-project-management", ProgramID: "music-producer-assistant"})
	file := filepath.Join(fixture.SourceRoot, "active", "browser-000", "Project.rpp")
	open := func() (string, error) { return s.ResolveLinkedAppFile(scope, "browser-000", "browser-child-0") }
	if path, err := open(); err != nil || path != file {
		t.Fatalf("expected only the attached file: %q %v", path, err)
	}
	if path, err := s.ResolveLinkedAppFile(scope, "browser-000", "browser-child-1"); err == nil || path != "" {
		t.Fatal("different expected child accepted")
	}
	if path, err := s.ResolveLinkedAppFile(scope, "browser-003", "browser-child-3"); err == nil || path != "" {
		t.Fatal("broken reciprocal link accepted")
	}
	if path, err := s.ResolveLinkedAppFile(scope, "browser-005", ""); err == nil || path != "" {
		t.Fatal("library-only file selected")
	}
	if err := os.Rename(file, file+".moved"); err != nil {
		t.Fatal(err)
	}
	refuses := func() {
		t.Helper()
		if path, err := open(); !errors.Is(err, ErrAttachmentChanged) || path != "" {
			t.Fatalf("expected missing/replaced refusal: %q %v", path, err)
		}
	}
	refuses()
	if err := os.WriteFile(file, []byte("replacement"), 0o600); err != nil {
		t.Fatal(err)
	}
	refuses()
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(file+".moved", file); err != nil {
		t.Fatal(err)
	}
	refuses()
}

func TestResolveLinkedAppFileRefusesUnreviewedHomeWithValidAttachment(t *testing.T) {
	s, scope, _ := createBrowserFixture(t, t.TempDir())
	if path, err := s.ResolveLinkedAppFile(scope, "browser-000", "browser-child-0"); !errors.Is(err, ErrNoVerifiedFile) || path != "" {
		t.Fatal("a matching extension and valid link in another Home were accepted")
	}
}

func TestLegacyRPPOpenNeedsCommittedWitnessForSameAttachment(t *testing.T) {
	ref := workspace.DirectoryReference{ID: "reference", WorkspaceID: "child", Path: "/library/song"}
	at := time.Now().UTC()
	state := &workspace.AssistantProgramState{}
	doc := Document{Roots: []Root{{ID: "root", Path: "/library"}}, Reviews: []ReviewReceipt{{
		Action: "activate_project", Digest: "digest", Activation: &ActivationBinding{EntryID: "entry", RootID: "root", RelativeFolder: "song", ProjectFile: "Song.rpp", ProjectFileIdentity: "file", FolderIdentity: "folder"},
	}}, Operations: []OperationReceipt{{Action: "activate_project", Digest: "digest", ConsequenceID: "child"}}}
	stamp := func() string { return committedAttachmentStamp(doc, state, "entry", ref, "Song.rpp") }
	if stamp() != "" {
		t.Fatal("unconsumed review was treated as a selection")
	}
	doc.Reviews[0].ConsumedAt = &at
	if stamp() != projectconnection.AttachedFileStamp(ref, "Song.rpp", "folder", "file") {
		t.Fatal("lost verified legacy selection")
	}
	state.ProjectLibraryInactiveRoots = []string{"root"}
	if stamp() != "" {
		t.Fatal("revoked root accepted for legacy lookup")
	}
	state.ProjectLibraryInactiveRoots = nil
	doc.Operations[0].ConsequenceID = "other"
	if stamp() != "" {
		t.Fatal("foreign receipt accepted")
	}
}
