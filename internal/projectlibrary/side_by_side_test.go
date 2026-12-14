package projectlibrary

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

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
	if len(after) != 1 || after["One Logic"].ID != before["One Logic"].ID || row.Project != nil ||
		row.Availability != "available" || len(row.Alternates) != 2 {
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
