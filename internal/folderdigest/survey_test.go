package folderdigest

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

// surveyHome builds a synthetic home. A path that ends in "/" is a folder.
func surveyHome(t *testing.T, paths ...string) string {
	t.Helper()
	t.Setenv(applicationsDirEnv, t.TempDir())
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range paths {
		full := filepath.Join(home, path)
		dir := filepath.Dir(full)
		if strings.HasSuffix(path, "/") {
			dir = full
		}
		if err := os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		if dir != full {
			if err := os.WriteFile(full, []byte("CONTENT_SENTINEL"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	return home
}

func everydayRoots(home string) []SurveyRoot {
	return []SurveyRoot{
		{"documents", filepath.Join(home, "Documents")},
		{"downloads", filepath.Join(home, "Downloads")},
		{"desktop", filepath.Join(home, "Desktop")},
	}
}

func survey(t *testing.T, home string, opts SurveyOptions) Survey {
	t.Helper()
	if opts.Roots == nil {
		opts.Roots = everydayRoots(home)
	}
	result, err := SurveyHome(t.Context(), home, opts)
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func placeNamed(t *testing.T, s Survey, name string) SurveyPlace {
	t.Helper()
	for _, place := range s.Places {
		if place.Name == name {
			return place
		}
	}
	t.Fatalf("no place %q in %+v", name, s.Places)
	return SurveyPlace{}
}

func numbered(pattern string, count int) []string {
	var out []string
	for i := range count {
		out = append(out, fmt.Sprintf(pattern, i))
	}
	return out
}

func TestSurveyHome_FindsPlacesInTheTablesWords(t *testing.T) {
	paths := []string{
		"Documents/", "Downloads/", "Desktop/",
		"Obsidian/.obsidian/", "Obsidian/note.md", "Obsidian/sub/.obsidian/",
		"Projects/api/go.mod", "Projects/api/web/package.json", "Projects/client/site/package.json",
		"Projects/node_modules/x/package.json",
		"Taxes 2025/return.pdf", "junk/a.bin",
		"Library/Caches/go.mod", ".config/go.mod", "Tool.app/Contents/go.mod",
	}
	paths = append(paths, numbered("Music/Song %02d/song.rpp", 41)...)
	home := surveyHome(t, paths...)
	if err := os.Symlink(filepath.Join(home, "Projects"), filepath.Join(home, "linked")); err != nil {
		t.Fatal(err)
	}
	got := survey(t, home, SurveyOptions{})
	for name, want := range map[string]string{
		"Music": "41 REAPER projects", "Projects": "2 software projects", "Obsidian": "1 Obsidian vault",
		"Taxes 2025": "", "junk": "", "Documents": "",
	} {
		place := placeNamed(t, got, name)
		if words := SurveyWords(place.Holds); words != want || place.State != SurveyRead {
			t.Errorf("%s: %q %s, want %q", name, words, place.State, want)
		}
	}
	if got.Nothing != 2 {
		t.Errorf("held nothing: %d, want Taxes 2025 and junk only", got.Nothing)
	}
	if len(got.Places) != 8 {
		t.Errorf("unexpected places: %+v", got.Places)
	}
	if left := got.LeftOut; !left.Library || !left.Hidden || !left.Links || left.Cloud || left.Refused != 0 || left.Unfinished != 0 {
		t.Errorf("left out: %+v", left)
	}
	inside := placeNamed(t, got, "Projects").Inside
	want := []SurveyFolder{
		{Name: "api", Holds: []Holding{{Shape: ShapeCode, Count: 1, Words: "1 software project"}}},
		{Name: "client", Holds: []Holding{{Shape: ShapeCode, Count: 1, Words: "1 software project"}}},
	}
	if !reflect.DeepEqual(inside, want) {
		t.Errorf("second level: %+v", inside)
	}
	if !placeNamed(t, got, "Desktop").Empty || placeNamed(t, got, "junk").Empty {
		t.Error("empty is said of the folders that are")
	}
}

// The folders inside a folder that is one project are named by the same rules
// as any other: what a survey passes over is not named there either.
func TestSurveyHome_NamesInsideAProjectFolder(t *testing.T) {
	home := surveyHome(t, "Repo/go.mod", "Repo/docs/x", "Repo/node_modules/x", "Repo/.git/x", "Repo/Tool.app/x", "Repo/Song.logicx/x", "Repo/Data/x", "Repo/Cloud/x")
	got := survey(t, home, SurveyOptions{
		Skip:     []string{filepath.Join(home, "Repo", "Data")},
		dataless: func(info os.FileInfo) bool { return info.Name() == "Cloud" },
	})
	var names []string
	for _, folder := range placeNamed(t, got, "Repo").Inside {
		names = append(names, folder.Name)
	}
	if !reflect.DeepEqual(names, []string{"docs"}) || !got.LeftOut.Cloud {
		t.Fatalf("named %v, left out %+v", names, got.LeftOut)
	}
}

// A folder the survey did not get to list says so: nothing is known of it. One
// inside a place is not named.
func TestSurveyHome_SaysWhatItDidNotList(t *testing.T) {
	home := surveyHome(t, "Documents/", "Beats/Locked/x", "Beats/Open/a.rpp", "Beats/Zed/x", "Work/go.mod")
	got := survey(t, home, SurveyOptions{list: func(dir string) ([]os.DirEntry, error) {
		if filepath.Base(dir) == "Locked" {
			return nil, os.ErrPermission
		}
		return os.ReadDir(dir)
	}})
	beats := placeNamed(t, got, "Beats")
	var names []string
	for _, folder := range beats.Inside {
		names = append(names, folder.Name+": "+SurveyWords(folder.Holds))
	}
	if !reflect.DeepEqual(names, []string{"Open: 1 REAPER project", "Zed: "}) || beats.Unlisted || got.LeftOut.Refused != 1 {
		t.Fatalf("%v, %+v", names, beats)
	}
	// The limit passes while Beats is listed, so Work is never reached.
	late := survey(t, home, SurveyOptions{Limit: time.Second, grace: time.Minute, list: func(dir string) ([]os.DirEntry, error) {
		if filepath.Base(dir) == "Beats" {
			time.Sleep(1100 * time.Millisecond)
		}
		return os.ReadDir(dir)
	}})
	if beats, work := placeNamed(t, late, "Beats"), placeNamed(t, late, "Work"); late.End != SurveyTimedOut || beats.Unlisted || !work.Unlisted {
		t.Fatalf("%s: %+v, %+v", late.End, beats, work)
	}
}

func TestSurveyHome_SaysWhichRootsLieElsewhere(t *testing.T) {
	home := surveyHome(t, "Documents/", "Deep/Downloads/")
	got := survey(t, home, SurveyOptions{Roots: []SurveyRoot{
		{"documents", filepath.Join(home, "Documents")}, {"downloads", filepath.Join(home, "Deep", "Downloads")}, {"desktop", home},
	}})
	elsewhere := map[string]bool{}
	for _, place := range got.Places {
		if place.Key != "" {
			elsewhere[place.Key] = place.Elsewhere
		}
	}
	if want := map[string]bool{"documents": false, "downloads": true, "desktop": true}; !reflect.DeepEqual(elsewhere, want) {
		t.Fatalf("%v", elsewhere)
	}
}

func TestSurveyHome_NeverOpensFiles(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root ignores file modes")
	}
	home := surveyHome(t, "Documents/Songs/a.rpp", "Documents/loose.als", "Downloads/", "Desktop/",
		"Music/one.rpp", "Music/two.rpp", "Code/x/go.mod", "Notes/.obsidian/", "Paper/main.tex", "Junk/a.txt")
	before := survey(t, home, SurveyOptions{})
	makeUnreadable(t, home)
	if after := survey(t, home, SurveyOptions{}); !reflect.DeepEqual(before, after) {
		t.Fatalf("unreadable files changed the survey:\n%+v\n%+v", before, after)
	}
}

func TestSurveyHome_EverydayFoldersHoldTheirOwnPlaces(t *testing.T) {
	home := surveyHome(t, "Documents/Songs/a.rpp", "Documents/Songs/b.rpp", "Documents/loose.rpp", "Documents/Bills/x.pdf", "Downloads/", "Desktop/.DS_Store")
	got := survey(t, home, SurveyOptions{})
	if words := SurveyWords(placeNamed(t, got, "Documents").Holds); words != "3 REAPER projects" {
		t.Errorf("documents: %q", words)
	}
	if songs := placeNamed(t, got, "Songs"); songs.In != "documents" || SurveyWords(songs.Holds) != "2 REAPER projects" {
		t.Errorf("songs: %+v", songs)
	}
	if got.Nothing != 0 {
		t.Errorf("a folder in Documents is not one of the home's: %d", got.Nothing)
	}
	if !placeNamed(t, got, "Desktop").Empty {
		t.Error("a folder with only hidden entries is empty to a person")
	}
}

func TestSurveyHome_BackupAndBundleRules(t *testing.T) {
	home := surveyHome(t, "Live/Set Project/set.als", "Live/Set Project/Backup/old1.als", "Live/Set Project/Backup/old2.als",
		"Logic/Song.logicx/Alternatives/x.rpp", "Logic/Other.logicx/a", "Documents/", "Downloads/", "Desktop/")
	got := survey(t, home, SurveyOptions{})
	if words := SurveyWords(placeNamed(t, got, "Live").Holds); words != "1 Ableton Live project" {
		t.Errorf("an app's backups were counted: %q", words)
	}
	if words := SurveyWords(placeNamed(t, got, "Logic").Holds); words != "2 Logic Pro projects" {
		t.Errorf("a project folder was entered: %q", words)
	}
}

func TestSurveyHome_SkipsTheHostsFoldersByIdentity(t *testing.T) {
	home := surveyHome(t, "Documents/", "Downloads/", "Desktop/", "Stuff/go.mod", "Work/Ori/go.mod", "Work/other/go.mod")
	got := survey(t, home, SurveyOptions{Skip: []string{filepath.Join(home, "Stuff"), filepath.Join(home, "Work", "Ori"), home, filepath.Join(home, "missing")}})
	for _, place := range got.Places {
		if place.Name == "Stuff" {
			t.Fatal("the host's own folder is a place")
		}
	}
	if words := SurveyWords(placeNamed(t, got, "Work").Holds); words != "1 software project" {
		t.Errorf("counted the host's own folder: %q", words)
	}
	if got.Nothing != 0 {
		t.Error("the host's own folder counted as holding nothing")
	}
}

func TestSurveyHome_CloudPlaceholdersAreNotNothing(t *testing.T) {
	home := surveyHome(t, "Documents/", "Downloads/", "Desktop/", "Songs/.a.rpp.icloud", "Plain/x")
	got := survey(t, home, SurveyOptions{})
	if got.Nothing != 1 || !got.LeftOut.Cloud || len(placeNamed(t, got, "Songs").Holds) != 0 {
		t.Fatalf("nothing %d, left out %+v", got.Nothing, got.LeftOut)
	}
}

// A folder macOS has evicted keeps its name here and its listing in the cloud:
// it is neither listed, which would download it, nor counted as empty.
func TestSurveyHome_EvictedFoldersAreNeitherListedNorNothing(t *testing.T) {
	home := surveyHome(t, "Documents/a.rpp", "Downloads/", "Desktop/", "Songs/Evicted/a.rpp", "Plain/x")
	evicted := func(info os.FileInfo) bool { return info.Name() == "Evicted" || info.Name() == "Documents" }
	got := survey(t, home, SurveyOptions{dataless: evicted, list: func(dir string) ([]os.DirEntry, error) {
		if name := filepath.Base(dir); name == "Evicted" || name == "Documents" {
			t.Errorf("listed %s", name)
		}
		return os.ReadDir(dir)
	}})
	if got.Nothing != 1 || !got.LeftOut.Cloud || got.LeftOut.Unfinished != 0 {
		t.Errorf("nothing %d, left out %+v", got.Nothing, got.LeftOut)
	}
	if place := placeNamed(t, got, "Documents"); place.State != SurveyInCloud || place.Empty {
		t.Errorf("documents: %+v", place)
	}
}

func TestSurveyHome_AStrayMarkerDoesNotCloseARoot(t *testing.T) {
	home := surveyHome(t, "Documents/package.json", "Documents/Songs/a.rpp", "Downloads/", "Desktop/")
	got := survey(t, home, SurveyOptions{})
	if placeNamed(t, got, "Songs").Projects() != 1 || placeNamed(t, got, "Documents").Projects() != 2 {
		t.Fatalf("places: %+v", got.Places)
	}
}

func TestSurveyHome_ARootThatIsTheHostsOwnIsNotRead(t *testing.T) {
	home := surveyHome(t, "Documents/alpha/go.mod", "Downloads/", "Desktop/")
	got := survey(t, home, SurveyOptions{Skip: []string{filepath.Join(home, "Documents")}})
	if got.Places[0].State != SurveyPassedOver || len(got.Places) != 3 {
		t.Fatalf("places: %+v", got.Places)
	}
}

func TestSurveyHome_RefusedIsNeverEmpty(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root ignores folder modes")
	}
	home := surveyHome(t, "Documents/", "Downloads/", "Desktop/x", "Locked/a.rpp", "Work/deep/go.mod", "Work/shut/")
	for _, name := range []string{"Desktop", "Locked", "Work/shut"} {
		path := filepath.Join(home, name)
		if err := os.Chmod(path, 0); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(path, 0o700) })
	}
	got := survey(t, home, SurveyOptions{})
	for _, name := range []string{"Desktop", "Locked"} {
		if place := placeNamed(t, got, name); place.State != SurveyRefused || place.Empty {
			t.Errorf("%s: %+v", name, place)
		}
	}
	if work := placeNamed(t, got, "Work"); work.State != SurveyPartial || SurveyWords(work.Holds) != "1 software project" {
		t.Errorf("partly refused: %+v", work)
	}
	if got.LeftOut.Refused != 3 || got.Nothing != 0 {
		t.Errorf("refused %d, nothing %d", got.LeftOut.Refused, got.Nothing)
	}
	// macOS answers Don't Allow with EPERM, a folder mode with EACCES.
	if stateFor(&fs.PathError{Op: "open", Err: syscall.EPERM}) != SurveyRefused {
		t.Error("macOS's own refusal is not recognized")
	}
}

func TestSurveyHome_StopKeepsWhatWasRead(t *testing.T) {
	home := surveyHome(t, append(numbered("B deep/%02d/x/y", 30), "Documents/", "Downloads/", "Desktop/", "A songs/a.rpp", "C after/x")...)
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	listed := 0
	got, err := SurveyHome(ctx, home, SurveyOptions{Roots: everydayRoots(home), list: func(dir string) ([]os.DirEntry, error) {
		if strings.Contains(dir, "B deep") {
			if listed++; listed == 5 {
				stop()
			}
		}
		return os.ReadDir(dir)
	}})
	if err != nil {
		t.Fatal(err)
	}
	if got.End != SurveyStopped || got.Nothing != 0 || got.LeftOut.Unfinished != 2 {
		t.Fatalf("end %q, nothing %d, left %+v", got.End, got.Nothing, got.LeftOut)
	}
	if songs := placeNamed(t, got, "A songs"); songs.State != SurveyRead || songs.Projects() != 1 {
		t.Errorf("lost what was read: %+v", songs)
	}
	if deep := placeNamed(t, got, "B deep"); deep.State != SurveyPartial {
		t.Errorf("unfinished folder: %+v", deep)
	}
}

func TestSurveyHome_LimitAndEntryCap(t *testing.T) {
	home := surveyHome(t, append(numbered("Big/f%02d", 40), "Documents/", "Downloads/", "Desktop/", "Small/x")...)
	got := survey(t, home, SurveyOptions{MaxEntries: 10})
	if got.End != SurveyComplete || placeNamed(t, got, "Big").State != SurveyPartial || got.Nothing != 1 || got.LeftOut.Unfinished != 1 {
		t.Fatalf("one large folder: %+v", got)
	}
	got = survey(t, home, SurveyOptions{Limit: time.Nanosecond})
	if got.End != SurveyTimedOut || got.Nothing != 0 {
		t.Fatalf("limit: %+v", got)
	}
}

// macOS holds a listing back while it asks. That time is the person's.
func TestSurveyHome_WaitingIsNotChargedAndCanBeStopped(t *testing.T) {
	home := surveyHome(t, "Documents/", "Downloads/", "Desktop/", "Songs/a.rpp")
	held := make(chan struct{})
	var waited []string
	slow := func(dir string) ([]os.DirEntry, error) {
		if filepath.Base(dir) == "Documents" {
			<-held
		}
		return os.ReadDir(dir)
	}
	progress := func(p SurveyProgress) {
		if p.Waiting {
			waited = append(waited, p.Folder)
			time.AfterFunc(400*time.Millisecond, func() { close(held) })
		}
	}
	got := survey(t, home, SurveyOptions{Limit: 200 * time.Millisecond, grace: 10 * time.Millisecond, list: slow, Progress: progress})
	if got.End != SurveyComplete || !slices.Equal(waited, []string{"Documents"}) || placeNamed(t, got, "Songs").Projects() != 1 {
		t.Fatalf("waiting was charged: end %q, waited %v", got.End, waited)
	}

	never := make(chan struct{})
	defer close(never)
	stuck := func(dir string) ([]os.DirEntry, error) {
		if filepath.Base(dir) == "Documents" {
			<-never
		}
		return os.ReadDir(dir)
	}
	got = survey(t, home, SurveyOptions{Patience: 20 * time.Millisecond, grace: 10 * time.Millisecond, list: stuck})
	if placeNamed(t, got, "Documents").State != SurveyUnanswered || got.LeftOut.Unfinished != 1 || placeNamed(t, got, "Songs").Projects() != 1 {
		t.Fatalf("an unanswered question ended the survey: %+v", got)
	}

	ctx, stop := context.WithCancel(t.Context())
	got, err := SurveyHome(ctx, home, SurveyOptions{Roots: everydayRoots(home), grace: 10 * time.Millisecond, list: stuck,
		Progress: func(p SurveyProgress) {
			if p.Waiting {
				stop()
			}
		}})
	if err != nil || got.End != SurveyStopped {
		t.Fatalf("a waiting survey could not be stopped: %+v %v", got, err)
	}
}

func TestSurveyHome_SameDirectoryOnceAndMissingRoots(t *testing.T) {
	home := surveyHome(t, "Documents/a.rpp", "Songs/b.rpp")
	got := survey(t, home, SurveyOptions{Roots: []SurveyRoot{
		{"documents", filepath.Join(home, "Songs")}, {"downloads", filepath.Join(home, "Downloads")},
	}})
	count := 0
	for _, place := range got.Places {
		if place.Path == filepath.Join(home, "Songs") {
			count++
		}
	}
	if count != 1 || got.Places[0].Key != "documents" || got.Places[1].State != SurveyMissing {
		t.Fatalf("places: %+v", got.Places)
	}
	if _, err := SurveyHome(t.Context(), filepath.Join(home, "gone"), SurveyOptions{}); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("a home that is not there: %v", err)
	}
}

func TestRankPlaces_IsStable(t *testing.T) {
	now := time.Now()
	places := []SurveyPlace{
		{Path: "/b", Newest: now.Add(-time.Hour), Holds: []Holding{{Count: 9}}},
		{Path: "/c", Newest: now},
		{Path: "/a", Newest: now.Add(-time.Hour), Holds: []Holding{{Count: 4}, {Count: 5}}},
		{Path: "/d", Newest: now.Add(-time.Hour), Holds: []Holding{{Count: 40}}},
	}
	order := func(in []SurveyPlace) (out []string) {
		for _, place := range RankPlaces(in) {
			out = append(out, place.Path)
		}
		return out
	}
	want := []string{"/c", "/d", "/a", "/b"}
	if got := order(places); !slices.Equal(got, want) {
		t.Fatalf("order %v", got)
	}
	slices.Reverse(places)
	if got := order(places); !slices.Equal(got, want) {
		t.Fatalf("order depends on the listing: %v", got)
	}
}

func TestSurveyRootActivityCountsOnlyVisibleLooseFiles(t *testing.T) {
	const shot = "Screenshot 2026-12-09 at 10.21.30 AM.png"
	home := surveyHome(t, "Desktop/"+shot, "Desktop/other.png", "Desktop/.hidden", "Desktop/file.icloud", "Desktop/Sub/"+shot, "Downloads/"+shot, "Downloads/new.pdf")
	if err := os.Symlink(filepath.Join(home, "Desktop", shot), filepath.Join(home, "Desktop", "Screenshot 2026-10-18 at 21.03.02.png")); err != nil {
		t.Fatal(err)
	}
	result := survey(t, home, SurveyOptions{})
	desktop, downloads := placeNamed(t, result, "Desktop"), placeNamed(t, result, "Downloads")
	if desktop.LooseFiles != 2 || desktop.Screenshots != 1 || downloads.LooseFiles != 2 || downloads.Screenshots != 0 {
		t.Fatalf("Desktop %+v, Downloads %+v", desktop, downloads)
	}
}

func TestSurveySelectedOnlyNeverListsAnUnselectedLocation(t *testing.T) {
	home := surveyHome(t, "Documents/Tax Returns/", "Documents/Nested/Tracks/mix.wav", "Desktop/Secret/song.rpp", "Documents/Refused/")
	docs := filepath.Join(home, "Documents")
	if err := os.Symlink(filepath.Join(home, "Desktop"), filepath.Join(docs, "shortcut")); err != nil {
		t.Fatal(err)
	}
	calls := map[string]int{}
	got := survey(t, home, SurveyOptions{SelectedOnly: true, Roots: []SurveyRoot{
		{"documents", docs}, {"again", docs}, {"nested", filepath.Join(docs, "Nested")},
	}, list: func(p string) ([]os.DirEntry, error) {
		calls[p]++
		if filepath.Base(p) == "Refused" {
			return nil, fs.ErrPermission
		}
		return os.ReadDir(p)
	}})
	if len(calls) != 5 || len(got.Apps) > 0 {
		t.Fatalf("unexpected listings %v, apps %v", calls, got.Apps)
	}
	for path, n := range calls {
		if n != 1 || (path != docs && !strings.HasPrefix(path, docs+string(os.PathSeparator))) {
			t.Fatalf("unexpected listing %v", calls)
		}
	}
	if placeNamed(t, got, "Tax Returns").Identity == "" || placeNamed(t, got, "Tracks").FileTypes[".wav"] != 1 || placeNamed(t, got, "Refused").State != SurveyRefused {
		t.Fatalf("%+v", got)
	}
}

func TestSurveySelectedStoppedBeforeListing(t *testing.T) {
	home := surveyHome(t, "Desktop/Tax/")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	got, err := SurveyHome(ctx, home, SurveyOptions{Roots: everydayRoots(home), SelectedOnly: true})
	if err != nil || got.End != SurveyStopped || len(got.Places) > 0 {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestSurveySelectedFolderReplacedByALink(t *testing.T) {
	home := surveyHome(t, "Documents/Releases/", "Desktop/Private/song.rpp")
	docs := filepath.Join(home, "Documents")
	folder := filepath.Join(docs, "Releases")
	swapped := false
	got := survey(t, home, SurveyOptions{SelectedOnly: true, Roots: []SurveyRoot{{"documents", docs}}, Progress: func(p SurveyProgress) {
		if p.Folder != "Releases" || swapped {
			return
		}
		swapped = true
		if err := os.Rename(folder, folder+"-old"); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(filepath.Join(home, "Desktop"), folder); err != nil {
			t.Fatal(err)
		}
	}})
	child := placeNamed(t, got, "Releases")
	if !swapped || !child.Unlisted || child.Projects() != 0 || len(child.FileTypes) > 0 {
		t.Fatalf("listed a replacement: %+v", child)
	}
}

func TestHomeFolderChoicesOnlyNamesAndPinnedSelection(t *testing.T) {
	home := surveyHome(t, "Studio/Songs/track.wav", "Private/Tax/", "Library/Secret/")
	choices, err := HomeFolderChoices(t.Context(), home, []string{filepath.Join(home, "Private")})
	if err != nil || len(choices) != 1 || choices[0].Name != "Studio" || choices[0].Identity == "" || len(choices[0].Holds) != 0 || len(choices[0].FileTypes) != 0 || len(choices[0].Inside) != 0 {
		t.Fatal(choices, err)
	}
	p := choices[0]
	if err := os.Rename(p.Path, p.Path+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(p.Path, 0o750); err != nil {
		t.Fatal(err)
	}
	read := false
	got := survey(t, home, SurveyOptions{SelectedOnly: true, Roots: []SurveyRoot{{"home:pick", p.Path}}, Expected: map[string]string{p.Path: p.Identity}, list: func(string) ([]os.DirEntry, error) { read = true; return nil, nil }})
	if read || len(got.Places) != 1 || !got.Places[0].Unlisted {
		t.Fatal("replacement was listed", got)
	}
}

func TestSurveySelectedGapsNameFoldersAndReasons(t *testing.T) {
	home := surveyHome(t, "Documents/Cloud/.private.icloud", "Documents/Cloud/.other.icloud",
		"Documents/Deep/a/b/c/d/hidden.wav", "Documents/Protected/Not allowed/", "Documents/Big/one.txt", "Documents/Big/two.txt")
	docs := filepath.Join(home, "Documents")
	blocked := filepath.Join(docs, "Protected", "Not allowed")
	opts := SurveyOptions{SelectedOnly: true, Roots: []SurveyRoot{{"documents", docs}}, list: func(dir string) ([]os.DirEntry, error) {
		if dir == blocked {
			return nil, fs.ErrPermission
		}
		return os.ReadDir(dir)
	}}
	got := survey(t, home, opts)
	for reason, path := range map[SurveyState]string{
		SurveyInCloud: filepath.Join(docs, "Cloud"), SurveyDepthLimit: filepath.Join(docs, "Deep", "a", "b", "c", "d"), SurveyRefused: blocked,
	} {
		if g := got.Gaps[reason]; g == nil || !reflect.DeepEqual(g.Paths, []string{path}) {
			t.Fatalf("unexpected %s gap: %+v", reason, g)
		}
	}
	opts.MaxEntries = 1
	capped := survey(t, home, opts)
	if g := capped.Gaps[SurveyEntryLimit]; g == nil || !slices.Contains(g.Paths, filepath.Join(docs, "Big")) {
		t.Fatal("missing entry limit", g)
	}
	opts.SelectedOnly = false
	if legacy := survey(t, home, opts); len(legacy.Gaps) != 0 {
		t.Fatal("exposed paths outside selected Categories scan")
	}
}

func TestSurveyFolderNamesOnlyDoesNotEnterLibrariesOrProjects(t *testing.T) {
	home := surveyHome(t,
		"Documents/Studio Tools/Presets/Instruments/Bank/Effects/Drums/take.wav",
		"Documents/.local.icloud", "Documents/__pycache__/temp.pyc", "Documents/loose.mp3",
		"Projects/Experiment/Data/a.csv", "Projects/Experiment/Data/b.csv", "Projects/Other/",
		"Desktop/Unreadable/", "Elsewhere/Private/")
	docs, projects, desktop := filepath.Join(home, "Documents"), filepath.Join(home, "Projects"), filepath.Join(home, "Desktop")
	if err := os.Symlink(filepath.Join(home, "Elsewhere"), filepath.Join(docs, "Link")); err != nil {
		t.Fatal(err)
	}
	listed := make(chan string, 12)
	opts := SurveyOptions{SelectedOnly: true, NamesOnly: true, MaxEntries: 1, Roots: []SurveyRoot{{"documents", docs}, {"home:projects", projects}, {"desktop", desktop}}, list: func(dir string) ([]os.DirEntry, error) {
		listed <- dir
		if dir == desktop {
			return nil, fs.ErrPermission
		}
		return os.ReadDir(dir)
	}}
	got := survey(t, home, opts)
	close(listed)
	var dirs []string
	for path := range listed {
		dirs = append(dirs, path)
	}
	if !slices.Equal(dirs, []string{docs, projects, desktop}) || got.End != SurveyComplete || got.LeftOut.Deeper || got.LeftOut.Cloud {
		t.Fatal(dirs, got)
	}
	if len(got.Gaps) != 1 || got.Gaps[SurveyRefused] == nil || !slices.Equal(got.Gaps[SurveyRefused].Paths, []string{desktop}) {
		t.Fatal(got.Gaps)
	}
	var children []string
	for _, place := range got.Places {
		if len(place.Holds)+len(place.FileTypes)+len(place.Direct)+place.LooseFiles != 0 {
			t.Fatal(place)
		}
		if place.In != "" {
			if place.Identity == "" || place.State != SurveyRead {
				t.Fatal(place)
			}
			children = append(children, place.Name)
		}
	}
	if !slices.Equal(children, []string{"Studio Tools", "Experiment", "Other"}) {
		t.Fatal(children)
	}
}
