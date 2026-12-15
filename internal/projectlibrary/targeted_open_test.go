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

// rebindFixtureSong points a fixture song's link at another bound entry in its
// own folder (a file, or "." for a project folder), with the setup witness a
// file gets, as a later setup or a move would leave it.
func rebindFixtureSong(t *testing.T, s *Store, childID, entry string) {
	t.Helper()
	if err := s.workspaces.Update(childID, func(ws *workspace.Workspace) error {
		ref, err := ws.GetDirectoryReference("project-source")
		if err != nil {
			return err
		}
		next := *ref
		next.AttachedFileStamp = ""
		if entry != workspace.ProjectEntryIsReference {
			next.AttachedFileStamp = projectconnection.CurrentAttachedFileStamp(next, entry)
		}
		if err := ws.UpdateDirectoryReference(next); err != nil {
			return err
		}
		return workspace.SetProjectEntryLocator(ws.SharedData, workspace.ProjectEntryLocator{
			SchemaVersion: workspace.ProjectEntryLocatorSchemaVersion, Kind: workspace.ProjectEntryDirectoryReference,
			DirectoryReferenceID: "project-source", RelativePath: entry,
		})
	}); err != nil {
		t.Fatal(err)
	}
}

// A song's own bound file chooses its app (open-in-live R1, R15, R16): an
// Ableton set lists and opens only the Base's sets beside it, never the other
// app's files in the same folder, and a song bound to its project folder has
// no app at all.
func TestResolveLinkedAppFile_TheSongsOwnFileChoosesItsApp(t *testing.T) {
	s, scope, fixture := createScopedBrowserFixture(t, t.TempDir(), Scope{OwnerUserID: "local", HomeID: "browser-home", ProviderID: "music-project-management", ProgramID: "music-producer-assistant"})
	folder := filepath.Join(fixture.SourceRoot, "active", "browser-000")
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
	write("Set.als", saved)
	rebindFixtureSong(t, s, "browser-child-0", "Set.als")
	if file, err := s.LinkedSongFile(scope, "browser-000", "browser-child-0"); err != nil || file != "Set.als" {
		t.Fatalf("the bound file is %q (%v), want the song's own set", file, err)
	}
	if _, err := s.LinkedSongFile(scope, "browser-000", "browser-child-1"); !errors.Is(err, ErrProjectLinkChanged) {
		t.Fatalf("another expected workspace: %v", err)
	}
	// Project.rpp sits beside it and is never listed: one set opens at once.
	open := func(selected string) (string, error) {
		return s.ResolveLinkedAppFile(scope, "browser-000", "browser-child-0", selected)
	}
	if path, err := open(""); err != nil || path != filepath.Join(folder, "Set.als") {
		t.Fatalf("one set: %q %v", path, err)
	}
	if path, err := open("Project.rpp"); !errors.Is(err, ErrAppFileNotOffered) || path != "" {
		t.Fatalf("another app's file beside the set was offered: %q %v", path, err)
	}
	write("Set v2.als", saved.Add(time.Minute))
	var choice *AppFileChoice
	if _, err := open(""); !errors.As(err, &choice) || len(choice.Files) != 2 || choice.Files[0].Name != "Set v2.als" || choice.Files[1].Name != "Set.als" {
		t.Fatalf("two sets ask which one, newest first: %v %+v", err, choice)
	}
	if path, err := open("Set v2.als"); err != nil || path != filepath.Join(folder, "Set v2.als") {
		t.Fatalf("the picked set: %q %v", path, err)
	}

	// A song bound to its project folder has no app: nothing is listed.
	rebindFixtureSong(t, s, "browser-child-0", workspace.ProjectEntryIsReference)
	if file, err := s.LinkedSongFile(scope, "browser-000", "browser-child-0"); err != nil || file != workspace.ProjectEntryIsReference {
		t.Fatalf("a project folder's bound entry: %q %v", file, err)
	}
	if path, err := open(""); !errors.Is(err, ErrNoVerifiedFile) || path != "" {
		t.Fatalf("a project folder resolved a file: %q %v", path, err)
	}
}

// The owner's rows are told each song's app by its own bound file, and only
// through MarkSongApps: a plain Query, which the manager and plugin pages read,
// carries none (open-in-live R1, R6, R7).
func TestMarkSongApps_EachSongOnTheMapGetsItsOwnApp(t *testing.T) {
	s, scope, fixture := createScopedBrowserFixture(t, t.TempDir(), Scope{OwnerUserID: "local", HomeID: "browser-home", ProviderID: "music-project-management", ProgramID: "music-producer-assistant"})
	if err := os.WriteFile(filepath.Join(fixture.SourceRoot, "active", "browser-000", "Set.als"), []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	rebindFixtureSong(t, s, "browser-child-0", "Set.als")
	page, err := s.Query(scope, Search{PageSize: 50})
	if err != nil {
		t.Fatal(err)
	}
	apps := func() map[string]*SongApp {
		got := map[string]*SongApp{}
		for _, row := range page.Rows {
			got[row.ID] = row.OpenApp
		}
		return got
	}
	for id, app := range apps() {
		if app != nil {
			t.Fatalf("a plain query told %s its app: %+v", id, app)
		}
	}
	MarkSongApps(scope, page.Rows)
	got := apps()
	if a := got["browser-000"]; a == nil || *a != (SongApp{Name: "Ableton Live", Format: "ableton"}) {
		t.Fatalf("the Ableton song: %+v", a)
	}
	if a := got["browser-001"]; a == nil || *a != (SongApp{Name: "REAPER", Format: "reaper"}) {
		t.Fatalf("the song in the Base's first app: %+v", a)
	}
	if got["browser-002"] != nil || got["browser-005"] != nil {
		t.Fatal("a song not on the map was told an app")
	}
	rebindFixtureSong(t, s, "browser-child-0", workspace.ProjectEntryIsReference)
	if page, err = s.Query(scope, Search{PageSize: 50}); err != nil {
		t.Fatal(err)
	}
	MarkSongApps(scope, page.Rows)
	if a := apps()["browser-000"]; a != nil {
		t.Fatalf("a song bound to its project folder was told an app: %+v", a)
	}
	other := Scope{OwnerUserID: scope.OwnerUserID, HomeID: scope.HomeID, ProviderID: "browser-fixture", ProgramID: "browser-guide"}
	MarkSongApps(other, page.Rows)
	for id, app := range apps() {
		if app != nil {
			t.Fatalf("a Base the table opens no app for told %s %+v", id, app)
		}
	}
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

// The list of files to open carries the numbers the Home holds for each file,
// only while its song details are on and only for the very file they were read
// from: a file saved since shows none.
func TestResolveLinkedAppFile_TheFilesCarryTheNumbersHeldForThem(t *testing.T) {
	s, scope, fixture := createScopedBrowserFixture(t, t.TempDir(), Scope{OwnerUserID: "local", HomeID: "browser-home", ProviderID: "music-project-management", ProgramID: "music-producer-assistant"})
	folder := filepath.Join(fixture.SourceRoot, "active", "browser-000")
	saved := time.Now().Add(-time.Hour).UTC().Truncate(time.Second)
	place := func(name string, at time.Time) FactsSource {
		t.Helper()
		path := filepath.Join(folder, name)
		if err := os.WriteFile(path, []byte("fixture "+name), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
		info, err := os.Lstat(path)
		if err != nil {
			t.Fatal(err)
		}
		return FactsSource{File: name, Identity: "id-" + name, Size: info.Size(), ModifiedAt: at}
	}
	// The attached file stays as it is (its stamp witnesses it); only its time
	// moves, so it is the song's oldest file.
	attachedAt := saved.Add(-48 * time.Hour)
	if err := os.Chtimes(filepath.Join(folder, "Project.rpp"), attachedAt, attachedAt); err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(filepath.Join(folder, "Project.rpp"))
	if err != nil {
		t.Fatal(err)
	}
	attached := FactsSource{File: "Project.rpp", Identity: "id-attached", Size: info.Size(), ModifiedAt: attachedAt}
	newest := place("Project v2.rpp", saved)
	place("Project v1.rpp", saved.Add(-24*time.Hour)) // listed, never read
	gave := place("Scratch.rpp", saved.Add(-36*time.Hour))

	doc, err := s.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.mutate(scope, doc.Revision, operation{key: "file-numbers", action: "fixture", digest: "fixture"}, func(doc *Document) (string, error) {
		entry := sessionEntry(*doc, "browser-000")
		observed := &entry.Observations[0]
		observed.Alternates = []string{"Project v1.rpp", "Project v2.rpp", "Project.rpp", "Scratch.rpp"}
		observed.FileModifiedAt = saved
		observed.Facts = &ObservedFacts{SongFacts: SongFacts{TempoBPM: 96, TempoVaries: true, LengthSeconds: 75, TrackCount: 3}, ReadFrom: newest}
		observed.OtherFacts = []FileFacts{
			{SongFacts: SongFacts{TempoBPM: 120, LengthSeconds: 30, TrackCount: 1}, ReadFrom: attached},
			// Read, and it gave nothing: no numbers to show.
			{NotRead: NotReadUnreadable, ReadFrom: gave},
		}
		return "browser-000", nil
	}); err != nil {
		t.Fatal(err)
	}
	offered := func() map[string]*SongFacts {
		t.Helper()
		_, err := s.ResolveLinkedAppFile(scope, "browser-000", "browser-child-0", "")
		var choice *AppFileChoice
		if !errors.As(err, &choice) || len(choice.Files) != 4 || choice.Files[0].Name != "Project v2.rpp" {
			t.Fatalf("several files and no name: %v %+v", err, choice)
		}
		facts := map[string]*SongFacts{}
		for _, file := range choice.Files {
			facts[file.Name] = file.Facts
		}
		return facts
	}

	// The Home never agreed to read inside its songs: names and times only.
	for name, facts := range offered() {
		if facts != nil {
			t.Fatalf("%s carries %+v on a Home whose song details are not on", name, facts)
		}
	}
	grantSongDetails(t, s.workspaces, scope)
	got := offered()
	if got["Project v2.rpp"] == nil || *got["Project v2.rpp"] != (SongFacts{TempoBPM: 96, TempoVaries: true, LengthSeconds: 75, TrackCount: 3}) {
		t.Fatalf("the newest file carries %+v", got["Project v2.rpp"])
	}
	if got["Project.rpp"] == nil || *got["Project.rpp"] != (SongFacts{TempoBPM: 120, LengthSeconds: 30, TrackCount: 1}) {
		t.Fatalf("an older file carries %+v, want the numbers read from it", got["Project.rpp"])
	}
	if got["Project v1.rpp"] != nil || got["Scratch.rpp"] != nil {
		t.Fatalf("a file never read (%+v) or one that gave nothing (%+v) carries numbers", got["Project v1.rpp"], got["Scratch.rpp"])
	}

	// Saved again since it was read: the numbers held are another file's.
	place("Project v2.rpp", saved.Add(time.Minute))
	if got := offered(); got["Project v2.rpp"] != nil || got["Project.rpp"] == nil {
		t.Fatalf("after a save: the saved file carries %+v, the untouched one %+v", got["Project v2.rpp"], got["Project.rpp"])
	}
	switchSongDetailsOff(t, s.workspaces, scope)
	for name, facts := range offered() {
		if facts != nil {
			t.Fatalf("%s carries %+v with the song details switched off", name, facts)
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
