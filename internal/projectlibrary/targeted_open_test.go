package projectlibrary

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestResolveLinkedAppFileChecksCurrentLinkAndAttachedFile(t *testing.T) {
	s, scope, fixture := createScopedBrowserFixture(t, t.TempDir(), Scope{OwnerUserID: "local", HomeID: "browser-home", ProviderID: "music-project-management", ProgramID: "music-producer-assistant"})
	file := filepath.Join(fixture.SourceRoot, "active", "browser-000", "Project.rpp")
	open := func() (string, error) { return s.ResolveLinkedAppFile(scope, "browser-000", "browser-child-0", "") }
	if path, err := open(); err != nil || path != file {
		t.Fatalf("expected only the attached file: %q %v", path, err)
	}
	if path, err := s.ResolveLinkedAppFile(scope, "browser-000", "browser-child-1", ""); err == nil || path != "" {
		t.Fatal("different expected child accepted")
	}
	if path, err := s.ResolveLinkedAppFile(scope, "browser-003", "browser-child-3", ""); err == nil || path != "" {
		t.Fatal("broken reciprocal link accepted")
	}
	if path, err := s.ResolveLinkedAppFile(scope, "browser-005", "", ""); err == nil || path != "" {
		t.Fatal("library-only file selected")
	}
	// A library-only song's files are not opened by name either.
	if path, err := s.ResolveLinkedAppFile(scope, "browser-005", "", "Alternate.rpp"); err == nil || path != "" {
		t.Fatal("library-only file opened by name")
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
	if path, err := s.ResolveLinkedAppFile(scope, "browser-000", "browser-child-0", ""); !errors.Is(err, ErrNoVerifiedFile) || path != "" {
		t.Fatal("a matching extension and valid link in another Home were accepted")
	}
}

// A song with several project files of its app is asked about on every open,
// newest saved first, and opens only a file of that list: a regular file of
// the app directly inside the attached folder. One file opens with no question.
func TestResolveLinkedAppFile_SeveralFilesAskEachTimeAndOpenOnlyAListedOne(t *testing.T) {
	s, scope, fixture := createScopedBrowserFixture(t, t.TempDir(), Scope{OwnerUserID: "local", HomeID: "browser-home", ProviderID: "music-project-management", ProgramID: "music-producer-assistant"})
	folder := filepath.Join(fixture.SourceRoot, "active", "browser-000")
	attached := filepath.Join(folder, "Project.rpp")
	open := func(selected string) (string, error) {
		return s.ResolveLinkedAppFile(scope, "browser-000", "browser-child-0", selected)
	}
	notOffered := func(names ...string) {
		t.Helper()
		for _, name := range names {
			if path, err := open(name); !errors.Is(err, ErrAppFileNotOffered) || path != "" {
				t.Fatalf("%q was not refused as a file that is not listed: %q %v", name, path, err)
			}
		}
	}

	// One project file: no question, by no name or by its own.
	for _, selected := range []string{"", "Project.rpp"} {
		if path, err := open(selected); err != nil || path != attached {
			t.Fatalf("a song with one file, selected %q: %q %v", selected, path, err)
		}
	}
	notOffered("Other.rpp")

	saved := time.Now().Add(-time.Hour).Truncate(time.Second)
	write := func(name string, at time.Time) {
		t.Helper()
		path := filepath.Join(folder, name)
		if err := os.WriteFile(path, []byte("fixture"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chtimes(attached, saved.Add(-48*time.Hour), saved.Add(-48*time.Hour)); err != nil {
		t.Fatal(err)
	}
	write("Project v2.rpp", saved)
	write("Project alt.RPP", saved.Add(-24*time.Hour))
	write("Project b.rpp", saved.Add(-24*time.Hour))
	// None of these is a project file the owner may open from here.
	write("Project.rpp-bak", saved)
	write(".Hidden.rpp", saved)
	write("Notes.txt", saved)
	write("Other.als", saved)
	if err := os.Mkdir(filepath.Join(folder, "Folder.rpp"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(folder, "Takes"), 0o700); err != nil {
		t.Fatal(err)
	}
	write(filepath.Join("Takes", "Deep.rpp"), saved)
	outside := filepath.Join(t.TempDir(), "Outside.rpp")
	if err := os.WriteFile(outside, []byte("not this song"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(folder, "Linked.rpp")); err != nil {
		t.Fatal(err)
	}

	listed := []string{"Project v2.rpp", "Project alt.RPP", "Project b.rpp", "Project.rpp"}
	for range 2 { // Asked every time: no choice is remembered.
		path, err := open("")
		var choice *AppFileChoice
		if !errors.As(err, &choice) || path != "" {
			t.Fatalf("several files and no name: %q %v", path, err)
		}
		var names []string
		for _, file := range choice.Files {
			names = append(names, file.Name)
		}
		if !slices.Equal(names, listed) || !choice.Files[0].SavedAt.Equal(saved) {
			t.Fatalf("files offered %v (%+v), want %v newest saved first", names, choice.Files, listed)
		}
	}
	for _, name := range listed {
		if path, err := open(name); err != nil || path != filepath.Join(folder, name) {
			t.Fatalf("a listed file %q: %q %v", name, path, err)
		}
	}
	notOffered("Linked.rpp", "Folder.rpp", ".Hidden.rpp", "Other.als", "Project.rpp-bak", "Notes.txt",
		"Deep.rpp", "Takes/Deep.rpp", "../browser-001/Project.rpp", "Missing.rpp")

	// A file put aside since the list is no longer opened by its name.
	if err := os.Rename(filepath.Join(folder, "Project b.rpp"), filepath.Join(folder, "Project b.rpp.aside")); err != nil {
		t.Fatal(err)
	}
	notOffered("Project b.rpp")

	// The attachment is still what opens anything: with the attached file
	// gone, no other file of the folder opens, asked or named.
	if err := os.Rename(attached, attached+".moved"); err != nil {
		t.Fatal(err)
	}
	for _, selected := range []string{"", "Project v2.rpp"} {
		if path, err := open(selected); !errors.Is(err, ErrAttachmentChanged) || path != "" {
			t.Fatalf("attached file gone, selected %q: %q %v", selected, path, err)
		}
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
