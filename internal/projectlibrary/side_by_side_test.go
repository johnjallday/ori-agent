package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// sideBySideTree is a linked folder that directly holds a folder of three
// project folders side by side (with a bounce beside them and a file planted
// inside one), a folder with one project folder, a folder of two Ableton sets
// and a folder of two project folders beside another app's project file.
type sideBySideTree struct {
	root, sessions, one, sets, mixed string
	planted                          string
}

func newSideBySideTree(t *testing.T) sideBySideTree {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	tree := sideBySideTree{root: filepath.Join(base, "Music")}
	tree.sessions = filepath.Join(tree.root, "Logic Sessions")
	tree.one = filepath.Join(tree.root, "One Logic")
	tree.sets = filepath.Join(tree.root, "Sets")
	tree.mixed = filepath.Join(tree.root, "Mixed")
	for _, dir := range []string{
		filepath.Join(tree.sessions, "Night Drive.logicx", "Alternatives"),
		filepath.Join(tree.sessions, "Glass Hours.logicx"),
		filepath.Join(tree.sessions, "Low Tide.logicx"),
		filepath.Join(tree.one, "Only.logicx"),
		tree.sets,
		filepath.Join(tree.mixed, "M1.logicx"),
		filepath.Join(tree.mixed, "M2.logicx"),
	} {
		if err := os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
	}
	tree.planted = filepath.Join(tree.sessions, "Night Drive.logicx", "Alternatives", "planted-secret-take.txt")
	for path, body := range map[string]string{
		tree.planted: "inside a project",
		filepath.Join(tree.sessions, "bounce.wav"): "audio",
		filepath.Join(tree.sets, "First.als"):      "set",
		filepath.Join(tree.sets, "First v2.als"):   "set",
		filepath.Join(tree.mixed, "Song.rpp"):      "rpp",
	} {
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// Distinct save times so each song's own date is checkable.
	for i, name := range []string{"Night Drive.logicx", "Glass Hours.logicx", "Low Tide.logicx"} {
		at := time.Date(2026, 3, 1+i, 12, 0, 0, 0, time.UTC)
		if err := os.Chtimes(filepath.Join(tree.sessions, name), at, at); err != nil {
			t.Fatal(err)
		}
	}
	return tree
}

func connectSideBySideRoot(t *testing.T, path string) (*Roots, Scope, *workspace.FileStore, Root) {
	t.Helper()
	r, scope, file, picker := rootTestService(t)
	picker.path = path
	pick, err := r.Pick(context.Background(), scope)
	if err != nil {
		t.Fatal(err)
	}
	review, err := r.Review(scope, pick, 1)
	if err != nil {
		t.Fatal(err)
	}
	root, _, err := r.Commit(scope, review.Token, "connect-side-by-side")
	if err != nil {
		t.Fatal(err)
	}
	return r, scope, file, root
}

func scanSideBySide(t *testing.T, r *Roots, scope Scope, root Root, key string) Document {
	t.Helper()
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	review, err := r.ReviewScan(scope, root.ID, doc.Revision)
	if err != nil {
		t.Fatal(err)
	}
	scan, _, err := r.CommitScan(context.Background(), scope, root.ID, review.Token, key)
	if err != nil || scan.Status != "complete" {
		t.Fatalf("scan %s: %+v %v", key, scan, err)
	}
	doc, err = r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	return doc
}

// songsIn lists the songs observed in one folder by their listed name.
func songsIn(doc Document, root Root, folder string) map[string]Entry {
	songs := map[string]Entry{}
	for _, entry := range doc.Entries {
		if observed := observationFor(entry, root.ID); observed != nil && observed.RelativeFolder == folder {
			songs[observed.songName(root.Path)] = entry
		}
	}
	return songs
}

func TestSideBySide_EachProjectFolderIsItsOwnSong(t *testing.T) {
	tree := newSideBySideTree(t)
	r, scope, _, root := connectSideBySideRoot(t, tree.root)
	doc := scanSideBySide(t, r, scope, root, "first")

	sessions := songsIn(doc, root, "Logic Sessions")
	if len(sessions) != 3 {
		t.Fatalf("side-by-side songs: %+v", sessions)
	}
	for i, name := range []string{"Night Drive", "Glass Hours", "Low Tide"} {
		entry, ok := sessions[name]
		if !ok {
			t.Fatalf("%s not listed: %+v", name, sessions)
		}
		observed := observationFor(entry, root.ID)
		if observed.Project == nil || observed.Project.Name != name+".logicx" || observed.Project.Identity == "" ||
			len(observed.Alternates) != 1 || observed.Alternates[0] != name+".logicx" || observed.Format != "logic" ||
			observed.Availability != "available" || observed.Facts != nil {
			t.Fatalf("%s observation: %+v", name, observed)
		}
		if want := time.Date(2026, 3, 1+i, 12, 0, 0, 0, time.UTC); !observed.FileModifiedAt.Equal(want) {
			t.Fatalf("%s is dated %v, want its own %v", name, observed.FileModifiedAt, want)
		}
		// The list names it after its project, dates it by its own save and
		// counts one project file (requirements 3 and 4).
		row := r.library.projectSearchRow(scope, entry, map[string]Root{root.ID: root}, nil, nil, false)
		if row.Name != name || row.Alternatives != 1 || row.LastSavedAt == nil || !row.LastSavedAt.Equal(observed.FileModifiedAt) {
			t.Fatalf("%s row: %+v", name, row)
		}
	}
	// One project folder in a folder is the folder's one song (requirement 5).
	one := songsIn(doc, root, "One Logic")
	if entry, ok := one["One Logic"]; !ok || len(one) != 1 || observationFor(entry, root.ID).Project != nil {
		t.Fatalf("a folder with one project folder: %+v", one)
	}
	// Several sets of another app stay one song (requirement 2).
	sets := songsIn(doc, root, "Sets")
	if entry, ok := sets["Sets"]; !ok || len(sets) != 1 || len(observationFor(entry, root.ID).Alternates) != 2 {
		t.Fatalf("several sets: %+v", sets)
	}
	// Project folders beside another app's project file are one row that asks
	// which app (requirement 9).
	mixed := songsIn(doc, root, "Mixed")
	if entry, ok := mixed["Mixed"]; !ok || len(mixed) != 1 || observationFor(entry, root.ID).Availability != "ambiguous" {
		t.Fatalf("mixed folder: %+v", mixed)
	}
	encoded, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "planted-secret-take") || strings.Contains(string(encoded), "Alternatives") ||
		strings.Contains(string(encoded), "bounce.wav") {
		t.Fatalf("the record names something inside a project or beside the songs: %s", encoded)
	}

	// A second scan finds the same songs, not new ones.
	again := scanSideBySide(t, r, scope, root, "second")
	if len(again.Entries) != len(doc.Entries) {
		t.Fatalf("rescan: %d songs, was %d", len(again.Entries), len(doc.Entries))
	}
	for name, entry := range songsIn(again, root, "Logic Sessions") {
		if entry.ID != sessions[name].ID || observationFor(entry, root.ID).Availability != "available" {
			t.Fatalf("rescan changed %s: %+v", name, entry)
		}
	}
}

func TestSideBySide_ALastProjectLeftStaysItsOwnSong(t *testing.T) {
	tree := newSideBySideTree(t)
	r, scope, _, root := connectSideBySideRoot(t, tree.root)
	first := songsIn(scanSideBySide(t, r, scope, root, "first"), root, "Logic Sessions")
	for _, name := range []string{"Glass Hours.logicx", "Low Tide.logicx"} {
		if err := os.RemoveAll(filepath.Join(tree.sessions, name)); err != nil {
			t.Fatal(err)
		}
	}
	after := songsIn(scanSideBySide(t, r, scope, root, "second"), root, "Logic Sessions")
	night := observationFor(after["Night Drive"], root.ID)
	if after["Night Drive"].ID != first["Night Drive"].ID || night.Project == nil || night.Availability != "available" {
		t.Fatalf("the last project left did not stay its own song (6.2): %+v", after)
	}
	for _, name := range []string{"Glass Hours", "Low Tide"} {
		if observed := observationFor(after[name], root.ID); after[name].ID != first[name].ID || observed.Availability != "unavailable" {
			t.Fatalf("%s gone from disk: %+v", name, observed)
		}
	}
	if len(after) != 3 {
		t.Fatalf("a folder song appeared beside its songs: %+v", after)
	}
}

func TestSideBySide_AFolderAlreadyListedAsOneSongStaysOneRow(t *testing.T) {
	tree := newSideBySideTree(t)
	// Before this change the Base listed the folder of one project as one row.
	r, scope, _, root := connectSideBySideRoot(t, tree.root)
	before := songsIn(scanSideBySide(t, r, scope, root, "first"), root, "One Logic")
	if err := os.Mkdir(filepath.Join(tree.one, "Second.logicx"), 0o750); err != nil {
		t.Fatal(err)
	}
	after := songsIn(scanSideBySide(t, r, scope, root, "second"), root, "One Logic")
	row := observationFor(after["One Logic"], root.ID)
	// It also keeps what it listed, so its review knows it held one project
	// folder (20).
	if len(after) != 1 || after["One Logic"].ID != before["One Logic"].ID || row.Project != nil ||
		row.Availability != "available" || len(row.Alternates) != 1 || row.Alternates[0] != "Only.logicx" {
		t.Fatalf("a row the Base holds must stay one row until its review (22): %+v", after)
	}
}

func TestSideBySide_AProjectMovesAsItselfAndARenameIsANewSong(t *testing.T) {
	tree := newSideBySideTree(t)
	other := filepath.Join(tree.root, "More Sessions")
	for _, dir := range []string{filepath.Join(other, "A.logicx"), filepath.Join(other, "B.logicx")} {
		if err := os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
	}
	r, scope, _, root := connectSideBySideRoot(t, tree.root)
	first := scanSideBySide(t, r, scope, root, "first")
	sessions := songsIn(first, root, "Logic Sessions")
	// Glass Hours moves to the other side-by-side folder; Low Tide is renamed.
	if err := os.Rename(filepath.Join(tree.sessions, "Glass Hours.logicx"), filepath.Join(other, "Glass Hours.logicx")); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(tree.sessions, "Low Tide.logicx"), filepath.Join(tree.sessions, "High Tide.logicx")); err != nil {
		t.Fatal(err)
	}
	second := scanSideBySide(t, r, scope, root, "second")
	moved := songsIn(second, root, "More Sessions")["Glass Hours"]
	if moved.ID != sessions["Glass Hours"].ID {
		t.Fatalf("a moved project folder did not keep its song: %+v", moved)
	}
	if from := observationFor(moved, root.ID).MovedFrom; from == nil || from.RelativeFolder != "Logic Sessions" {
		t.Fatalf("moved from: %+v", from)
	}
	now := songsIn(second, root, "Logic Sessions")
	if observed := observationFor(now["Low Tide"], root.ID); now["Low Tide"].ID != sessions["Low Tide"].ID || observed.Availability != "unavailable" {
		t.Fatalf("a renamed project folder is gone from its place: %+v", observed)
	}
	if renamed, ok := now["High Tide"]; !ok || renamed.ID == sessions["Low Tide"].ID {
		t.Fatalf("a renamed project folder is a new song by today's relink rules: %+v", now)
	}
}

func TestSideBySide_ABaseWithoutThemIsStoredAsBefore(t *testing.T) {
	r, scope, _, _, root := connectedMusicRoot(t)
	doc := scanSideBySide(t, r, scope, root, "plain")
	if len(doc.Entries) == 0 {
		t.Fatal("nothing listed")
	}
	for _, entry := range doc.Entries {
		for _, observed := range entry.Observations {
			encoded, err := json.Marshal(observed)
			if err != nil {
				t.Fatal(err)
			}
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(encoded, &fields); err != nil {
				t.Fatal(err)
			}
			if _, stored := fields["project"]; stored {
				t.Fatalf("a Base with no side-by-side songs stores a new field: %s", encoded)
			}
		}
	}
}

// observeProjects lists each named project folder in folder as a song of its
// own, as a scan of a side-by-side folder does.
func observeProjects(t *testing.T, a *ActivationInspector, scope Scope, folder string, names ...string) {
	t.Helper()
	info, err := os.Lstat(folder)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := DirectoryIdentity(info)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := a.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	root := doc.Roots[0]
	if _, _, err := a.library.mutate(scope, doc.Revision, operation{key: "projects-" + filepath.Base(folder), action: "fixture_scan", digest: "projects"}, func(current *Document) (string, error) {
		finished := a.library.now().UTC()
		scanID := "scan-" + filepath.Base(folder)
		current.Scans = append(current.Scans, Scan{ID: scanID, RootID: root.ID, RootRevision: root.Revision,
			RootDigest: strings.Repeat("c", 64), ResultDigest: strings.Repeat("d", 64),
			Status: "complete", StartedAt: finished, FinishedAt: &finished})
		for _, name := range names {
			projectInfo, statErr := os.Lstat(filepath.Join(folder, name))
			if statErr != nil {
				return "", statErr
			}
			projectIdentity, idErr := DirectoryIdentity(projectInfo)
			if idErr != nil {
				return "", idErr
			}
			current.Entries = append(current.Entries, Entry{ID: strings.TrimSuffix(name, ".logicx"), Revision: 1,
				Observations: []Observation{{RootID: root.ID, RelativeFolder: filepath.Base(folder), FileIdentity: identity,
					Format: "logic", Availability: "available", Alternates: []string{name}, ScanID: scanID, ScannedAt: finished,
					Project: &ObservedProject{Name: name, Identity: projectIdentity}}}})
		}
		return "projects", nil
	}); err != nil {
		t.Fatal(err)
	}
}

// projectFolderCreator is the creator double for a side-by-side song: it
// records the folder the reviewed resolver hands it and whether the selection
// is a project folder itself, and makes one linked child per run.
type projectFolderCreator struct {
	activationCreatorTest
	childID  string
	resolved *[]string
}

func (c *projectFolderCreator) Preview(_ context.Context, _ projectconnection.Scope, request projectconnection.Request) (projectconnection.Preview, error) {
	path, err := c.resolver.Resolve(request.SelectionToken)
	if err != nil {
		return projectconnection.Preview{}, err
	}
	selector, ok := c.resolver.(projectconnection.ProjectFolderSelector)
	if !ok || !selector.SelectsProjectFolder(request.SelectionToken) || filepath.Base(path) != request.EntryName {
		return projectconnection.Preview{}, projectconnection.ErrInvalid
	}
	*c.resolved = append(*c.resolved, path)
	return projectconnection.Preview{InputDigest: strings.Repeat("a", 64), OwnerDigest: strings.Repeat("b", 64),
		Projection: projectconnection.Projection{EntryName: request.EntryName}}, nil
}

func (c *projectFolderCreator) Commit(ctx context.Context, scope projectconnection.Scope, request projectconnection.Request, input, owner string) (projectconnection.CommitResult, error) {
	if _, err := c.Preview(ctx, scope, request); err != nil {
		return projectconnection.CommitResult{}, err
	}
	*c.commits++
	child := &workspace.Workspace{ID: c.childID, Name: request.WorkspaceName, OwnerUserID: scope.OwnerUserID, ParentID: c.homeID}
	home, err := c.store.Get(c.homeID)
	if err != nil {
		return projectconnection.CommitResult{}, err
	}
	child.SetAssistantProjectLink(&workspace.AssistantProjectLink{ID: workspace.AssistantProjectLinkID(c.homeID, child.ID),
		StationWorkspaceID: c.homeID, Key: home.GetAssistantProgramState().Key, StateRevision: 1})
	if err := c.store.Save(child); err != nil {
		return projectconnection.CommitResult{}, err
	}
	if err := c.store.Update(c.homeID, func(current *workspace.Workspace) error {
		state := current.GetAssistantProgramState()
		state.LinkedProjectIDs = append(state.LinkedProjectIDs, child.ID)
		current.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		return projectconnection.CommitResult{}, err
	}
	c.result = projectconnection.CommitResult{HomeWorkspaceID: c.homeID, ProjectWorkspaceID: child.ID,
		ModeID: projecttemplates.ProjectConnectionExistingProject}
	return c.result, nil
}

func TestSideBySide_EachSongGoesOnTheMapWithItsOwnProjectFolder(t *testing.T) {
	a, scope, roots, file, tree, installed := activationFixture(t)
	both := NewActivationInspector(a.library, roots, withSongTeams(t, file, scope, installed, true), file)
	sessions := filepath.Join(tree.root, "Sessions")
	logicProject(t, sessions, "A.logicx")
	logicProject(t, sessions, "B.logicx")
	observeProjects(t, both, scope, sessions, "A.logicx", "B.logicx")

	got, err := both.Eligibility(t.Context(), scope, "A")
	if err != nil || got.State != "review_available" || got.ProjectFile != "A.logicx" || got.BlueprintID != plainBlueprintID {
		t.Fatalf("a side-by-side song: %+v %v", got, err)
	}
	commits := 0
	var resolved []string
	service := func(child string) *ActivationService {
		return NewActivationService(both, func(resolver projectconnection.SelectionResolver) ActivationCreator {
			return &projectFolderCreator{activationCreatorTest: activationCreatorTest{store: file, resolver: resolver,
				homeID: scope.HomeID, commits: &commits}, childID: child, resolved: &resolved}
		})
	}
	put := func(entryID, child string) (ActivationResult, error) {
		doc, err := both.library.Read(scope)
		if err != nil {
			t.Fatal(err)
		}
		review, err := service(child).Review(t.Context(), scope, entryID, doc.Revision, "", entryID)
		if err != nil {
			return ActivationResult{}, err
		}
		return service(child).Commit(t.Context(), scope, entryID, review.Token, "commit-"+entryID)
	}

	// A project folder replaced since the scan is another project (13).
	if err := os.Rename(filepath.Join(sessions, "A.logicx"), filepath.Join(sessions, "A-old.logicx")); err != nil {
		t.Fatal(err)
	}
	logicProject(t, sessions, "A.logicx")
	if _, err := put("A", "song-a"); err == nil || commits != 0 {
		t.Fatalf("a replaced project folder went on the map: commits=%d err=%v", commits, err)
	}
	if err := os.RemoveAll(filepath.Join(sessions, "A.logicx")); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(sessions, "A-old.logicx"), filepath.Join(sessions, "A.logicx")); err != nil {
		t.Fatal(err)
	}

	result, err := put("A", "song-a")
	if err != nil || result.WorkspaceID != "song-a" || commits != 1 {
		t.Fatalf("A on the map: %+v commits=%d err=%v", result, commits, err)
	}
	// Putting one song on the map neither blocks nor changes another (14).
	if got, err := both.Eligibility(t.Context(), scope, "B"); err != nil || got.State != "review_available" {
		t.Fatalf("the second song after the first: %+v %v", got, err)
	}
	if result, err := put("B", "song-b"); err != nil || result.WorkspaceID != "song-b" || commits != 2 {
		t.Fatalf("B on the map: %+v commits=%d err=%v", result, commits, err)
	}
	canonical, err := filepath.EvalSymlinks(sessions)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range resolved {
		if filepath.Dir(path) != canonical || !strings.HasSuffix(path, ".logicx") {
			t.Fatalf("the creator was handed more than a project folder: %v", resolved)
		}
	}
	// Each is connected to its own workspace.
	for id, workspaceID := range map[string]string{"A": "song-a", "B": "song-b"} {
		if got, err := both.Eligibility(t.Context(), scope, id); err != nil || got.State != "connected" || got.WorkspaceID != workspaceID {
			t.Fatalf("%s connected: %+v %v", id, got, err)
		}
	}
}

// The Base's Files, its marks and the folders picture take each side-by-side
// project as a song (requirements 29 and 30).
func TestSideBySide_FilesMarksAndFoldersTakeEachProjectAsASong(t *testing.T) {
	tree := newSideBySideTree(t)
	r, scope, _, root := connectSideBySideRoot(t, tree.root)
	doc := scanSideBySide(t, r, scope, root, "first")
	sessions := songsIn(doc, root, "Logic Sessions")

	rows := filesSongRowsFrom(doc, &workspace.AssistantProgramState{}, filesSongInputs{
		feeds: map[string]feedPlace{root.ID: {workspaceID: "home", dirID: "music"}}, songDirs: map[string]string{}, movable: true,
		shelf: func(entry Entry, roots map[string]Root, inactive map[string]bool) SearchRow {
			return r.library.projectSearchRow(scope, entry, roots, nil, inactive, false)
		}})
	byName := map[string]FilesSong{}
	for _, row := range rows {
		byName[row.song.Name] = row.song
	}
	for _, name := range []string{"Night Drive", "Glass Hours", "Low Tide"} {
		song := byName[name]
		if !song.Project || song.State != SongAvailable || song.Place != nil || song.Move != nil {
			t.Fatalf("%s in the Base's Files: one row, no place inside its project or its shared folder: %+v", name, song)
		}
	}
	if song := byName["Sets"]; song.Project || song.Place == nil || song.Place.Path != "Sets" {
		t.Fatalf("a folder song keeps its place: %+v", song)
	}

	marks := map[string]string{}
	addFilesProjects(marks, "home", "music", root, doc.Entries)
	night := observationFor(sessions["Night Drive"], root.ID)
	own := directoryid.ListingStamp("home", "music", "Logic Sessions/Night Drive.logicx", root.FileIdentity, night.Project.Identity)
	folder := directoryid.ListingStamp("home", "music", "Logic Sessions", root.FileIdentity, night.FileIdentity)
	if marks[own] != sessions["Night Drive"].ID {
		t.Fatalf("the project folder's row is not its song's: %v", marks)
	}
	if _, marked := marks[folder]; marked {
		t.Fatal("the folder the songs sit in is marked as a song")
	}

	picture := doc.foldersPicture(root, map[string]string{}, "UTC").picture
	stays := map[string]string{}
	for _, stay := range picture.Stays {
		stays[stay.Name] = stay.Reason
	}
	for _, name := range []string{"Night Drive", "Glass Hours", "Low Tide"} {
		if stays[name] != FoldersStaySideBySide {
			t.Fatalf("%s does not stay with its reason: %+v", name, picture.Stays)
		}
	}
	for _, dest := range picture.Destinations {
		for _, song := range dest.Songs {
			if _, side := sessions[song.Name]; side {
				t.Fatalf("a side-by-side song moves: %+v", dest)
			}
		}
	}
	// They sit in a folder, so they are not counted among the loose folders.
	looseFolders := 0
	for _, entry := range doc.Entries {
		observed := observationFor(entry, root.ID)
		if observed.Project == nil && observed.RelativeFolder != "" && !strings.Contains(observed.RelativeFolder, "/") {
			looseFolders++
		}
	}
	if picture.Loose+picture.LeftOut != looseFolders {
		t.Fatalf("loose %d + left out %d, want the %d folder songs directly inside", picture.Loose, picture.LeftOut, looseFolders)
	}

	// Projects side by side in the linked folder itself stay and say why too,
	// and each is a loose folder there.
	r2, scope2, _, root2 := connectSideBySideRoot(t, tree.sessions)
	flat := scanSideBySide(t, r2, scope2, root2, "flat")
	flatPicture := flat.foldersPicture(root2, map[string]string{}, "UTC").picture
	stays = map[string]string{}
	for _, stay := range flatPicture.Stays {
		stays[stay.Name] = stay.Reason
	}
	if len(stays) != 3 || stays["Night Drive"] != FoldersStaySideBySide || flatPicture.Loose != 3 {
		t.Fatalf("projects in the linked folder itself: %+v loose %d", stays, flatPicture.Loose)
	}

	// A song's detail says it is one project folder, on the map or not.
	if _, err := r.library.browserSource(scope, sessions["Night Drive"].ID); !errors.Is(err, ErrBrowserProject) {
		t.Fatalf("a side-by-side song's detail Files: %v", err)
	}
}

// A move made in Files of the folder that holds side-by-side songs: each
// song's record follows its own project folder (requirement 31).
func TestSideBySide_AMovedFolderCarriesEachSongsRecord(t *testing.T) {
	tree := newSideBySideTree(t)
	r, scope, _, root := connectSideBySideRoot(t, tree.root)
	doc := scanSideBySide(t, r, scope, root, "first")
	before := songsIn(doc, root, "Logic Sessions")
	if err := os.MkdirAll(filepath.Join(tree.root, "Albums"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tree.sessions, filepath.Join(tree.root, "Albums", "Logic Sessions")); err != nil {
		t.Fatal(err)
	}
	var songs []moveSong
	for name, entry := range before {
		songs = append(songs, moveSong{entryID: entry.ID, rootID: root.ID, from: "Logic Sessions",
			to: filepath.Join("Albums", "Logic Sessions"), name: name})
	}
	folderIdentity := observationFor(before["Night Drive"], root.ID).FileIdentity
	rows, _, err := readPinnedDirectory(context.Background(), root, filepath.Join("Albums", "Logic Sessions"), folderIdentity, 100)
	if err != nil {
		t.Fatal(err)
	}
	candidate, ok := recognizedProject(filepath.Join("Albums", "Logic Sessions"), folderIdentity, rows)
	if !ok {
		t.Fatal("no candidate at the new place")
	}
	followed := applyLinkedMove(&doc, songs, map[string][]Candidate{root.ID: {candidate}}, time.Now().UTC())
	if followed.Followed != 3 || len(followed.Unmatched) != 0 {
		t.Fatalf("followed: %+v", followed)
	}
	after := songsIn(doc, root, filepath.Join("Albums", "Logic Sessions"))
	for name, entry := range before {
		moved := after[name]
		if moved.ID != entry.ID || observationFor(moved, root.ID).Project == nil || observationFor(moved, root.ID).Availability != "available" {
			t.Fatalf("%s did not follow its project folder: %+v", name, after)
		}
	}
	if !doc.valid(scope) {
		t.Fatal("the followed document is not valid")
	}
}

func TestSideBySide_NoLibraryListingOpensAProjectFolder(t *testing.T) {
	tree := newSideBySideTree(t)
	r, scope, _, root := connectSideBySideRoot(t, tree.root)
	for _, relative := range []string{
		filepath.Join("Logic Sessions", "Night Drive.logicx"),
		filepath.Join("Logic Sessions", "Night Drive.logicx", "Alternatives"),
	} {
		if rows, _, err := r.ReadDirectory(context.Background(), scope, root.ID, relative, 100); err == nil {
			t.Fatalf("listed inside a project folder %q: %+v", relative, rows)
		}
	}
}
