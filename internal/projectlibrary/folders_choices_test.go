package projectlibrary

import (
	"encoding/json"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// home-songs-folders 3.0: the Home's choices follow the folders a picture
// moves, in the write that has its record follow each one, and Undo brings
// back exactly the choices that were there before.

type foldersDisk struct {
	s     *Store
	scope Scope
	root  string
	moves *LinkedMoves
}

// foldersOnDisk is a Home whose linked folder holds songs as folders on disk,
// each with its project file, and the saved list and review a scan leaves.
func foldersOnDisk(t *testing.T, songs []foldersSong, edit func(doc *Document)) foldersDisk {
	t.Helper()
	requireMoveWalk(t)
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir = filepath.Join(dir, "Music Projects")
	for _, song := range songs {
		folder := filepath.Join(dir, filepath.FromSlash(song.folder))
		if err := os.MkdirAll(folder, 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(folder, "song.rpp"), []byte("never read"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	identity := func(rel string) string {
		info, err := os.Stat(filepath.Join(dir, filepath.FromSlash(rel)))
		if err != nil {
			t.Fatal(err)
		}
		id, err := directoryIdentity(info)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	file, scope := libraryHome(t)
	s := NewStore(file)
	initializeLibrary(t, s, scope)
	if _, _, err := s.mutate(scope, 1, operation{key: "folders-disk", action: "seed", digest: "fixture"},
		func(doc *Document) (string, error) {
			foldersDocumentAt(doc, songs, dir, identity)
			if edit != nil {
				edit(doc)
			}
			return "folders-disk", nil
		}); err != nil {
		t.Fatal(err)
	}
	return foldersDisk{s: s, scope: scope, root: dir, moves: NewLinkedMoves(s)}
}

func (f foldersDisk) read(t *testing.T) Document {
	t.Helper()
	doc, err := f.s.Read(f.scope)
	if err != nil {
		t.Fatal(err)
	}
	return doc
}

func (f foldersDisk) request(id string) workspace.LinkedMoveRequest {
	return workspace.LinkedMoveRequest{MoveID: id, Owner: f.scope.HomeID,
		Link: workspace.DirectoryReference{ID: "anchor", WorkspaceID: "station", Path: f.root}}
}

// movedFolder is one folder a test moved, with what the Home kept of it.
type movedFolder struct {
	from, to string
	home     json.RawMessage
}

// move moves the folders of the picture's ticked destinations as the Files
// side does, one at a time, each followed by the Home in its own write.
func (f foldersDisk) move(t *testing.T, unticked ...string) []movedFolder {
	t.Helper()
	roots, err := f.s.foldersRoots(f.scope, "UTC")
	if err != nil {
		t.Fatal(err)
	}
	var moved []movedFolder
	for _, dest := range roots[0].picture.Destinations {
		if slices.Contains(unticked, dest.Name) {
			continue
		}
		for _, m := range roots[0].moves[dest.ID] {
			to := m.Into + "/" + path.Base(m.From)
			moveOnDisk(t, filepath.Join(f.root, filepath.FromSlash(m.From)), filepath.Join(f.root, filepath.FromSlash(to)))
			followed := f.moves.FollowLinkedMove(f.request("folders-1"), workspace.LinkedMoveItem{From: m.From, To: to, Folder: true, Home: m.Note})
			if followed.Err != nil || followed.Followed != 1 || len(followed.Home) == 0 {
				t.Fatalf("follow %s: %+v", m.From, followed)
			}
			moved = append(moved, movedFolder{from: m.From, to: to, home: followed.Home})
		}
	}
	return moved
}

// undo puts the folders back, newest first, each followed by the Home with
// what it kept of the move.
func (f foldersDisk) undo(t *testing.T, moved []movedFolder) {
	t.Helper()
	for i := len(moved) - 1; i >= 0; i-- {
		m := moved[i]
		moveOnDisk(t, filepath.Join(f.root, filepath.FromSlash(m.to)), filepath.Join(f.root, filepath.FromSlash(m.from)))
		back := f.moves.FollowLinkedMove(f.request("undo-folders-1"), workspace.LinkedMoveItem{From: m.to, To: m.from, Folder: true,
			Home: m.home, Undo: true})
		if back.Err != nil || back.Followed != 1 {
			t.Fatalf("follow back %s: %+v", m.to, back)
		}
	}
}

// choicesOf is a reading's rulings and pins, in order, without times.
func choicesOf(doc Document) []string {
	var out []string
	for _, reading := range doc.Readings {
		for _, r := range reading.Rulings {
			out = append(out, "ruling "+r.Branch+"="+r.Verdict+"/"+r.Reason+"/"+r.SuggestedBy+"@"+r.ConfirmedAt.Format(time.RFC3339Nano))
		}
		for _, p := range reading.Pins {
			out = append(out, "pin "+p.Branch+"="+p.Kind+"@"+p.At.Format(time.RFC3339Nano))
		}
	}
	slices.Sort(out)
	return out
}

func keptNames(doc Document) []string {
	var names []string
	for _, entry := range doc.KeptEntries() {
		names = append(names, entry.Fields.DisplayName)
	}
	slices.Sort(names)
	return names
}

func entryNamed(t *testing.T, doc Document, name string) Entry {
	t.Helper()
	for _, entry := range doc.Entries {
		if entry.Fields.DisplayName == name {
			return entry
		}
	}
	t.Fatalf("no song %q", name)
	return Entry{}
}

func folderHeading(doc Document, entry Entry) string {
	roots := map[string]Root{}
	for _, root := range doc.Roots {
		roots[root.ID] = root
	}
	section := sourceSection(uniqueFolderSource(entry, roots, nil, ""), roots, doc.readingIndex())
	if section == nil {
		return ""
	}
	return section.Label
}

func TestFoldersChoices_TheListHoldsTheSameSongsAndUndoBringsBackExactlyTheChoices(t *testing.T) {
	f := foldersOnDisk(t, foldersAcceptanceSongs(), nil)
	before := f.read(t)
	moved := f.move(t)
	if len(moved) != 19 {
		t.Fatalf("moved %d folders", len(moved))
	}
	after := f.read(t)
	if got, want := keptNames(after), keptNames(before); !slices.Equal(got, want) || len(got) != 34 {
		t.Fatalf("the list changed:\n%q\nwant\n%q", got, want)
	}
	// No older version is listed, and nothing waits for a review.
	if summary := after.readingSummary(); summary != nil && summary.Waiting != 0 {
		t.Fatalf("a review waits after the move: %+v", summary)
	}
	// The songs that moved are covered by a choice, as they were; only the
	// albums' and clients' songs no review read are still not.
	if n, was := after.uncoveredCandidates("music"), before.uncoveredCandidates("music"); n != was || n != 21 {
		t.Fatalf("%d songs are covered by no choice after the move, %d before", n, was)
	}
	// Each year folder is kept and Older versions left out as a whole, as
	// confirmed choices; the older versions' own rulings went with them.
	reading := after.reading("music")
	var rulings []string
	for _, r := range reading.Rulings {
		rulings = append(rulings, r.Branch+"="+r.Verdict+"/"+r.Reason+"/"+r.SuggestedBy)
	}
	slices.Sort(rulings)
	if want := []string{"2023=kept//Ori", "2024=kept//Ori", "2025=kept//Ori", "Older versions=left_out/backup_or_older_version/Ori"}; !slices.Equal(rulings, want) {
		t.Fatalf("rulings = %q\nwant %q", rulings, want)
	}
	if !slices.ContainsFunc(reading.Pins, func(p ReadingPin) bool { return p.Branch == "2025/Glass Hours" && p.Kind == pinKept }) {
		t.Fatalf("a loose song's own choice did not move with it: %+v", reading.Pins)
	}
	// Group by Folder: the year folder is each moved song's heading.
	if heading := folderHeading(after, entryNamed(t, after, "Low Tide")); heading != "2024" {
		t.Fatalf("Low Tide's heading = %q", heading)
	}
	// Team and settings shows the six older versions under one folder.
	view := after.readingsView()
	if len(view.Folders) != 1 || len(view.Folders[0].LeftOut) != 1 || view.Folders[0].LeftOut[0].Total != 6 {
		t.Fatalf("left out = %+v", view.Folders[0].LeftOut)
	}
	// A project folder saved into a year folder later is listed with nothing
	// asked; one put into Older versions is not.
	index := after.readingIndex()
	if kept, covered := index.roots["music"].verdict("2025/New Song"); !kept || !covered {
		t.Fatal("a new song in a year folder would not be listed with nothing asked")
	}
	if kept, _ := index.roots["music"].verdict("Older versions/Another v1"); kept {
		t.Fatal("a new folder in Older versions would be listed")
	}
	f.undo(t, moved)
	restored := f.read(t)
	if got, want := choicesOf(restored), choicesOf(before); !slices.Equal(got, want) {
		t.Fatalf("Undo did not bring back the choices:\n%q\nwant\n%q", got, want)
	}
	if got := keptNames(restored); !slices.Equal(got, keptNames(before)) {
		t.Fatalf("the list after Undo = %q", got)
	}
}

func TestFoldersChoices_AnUntickedYearKeepsItsSongsChoicesAndAMoveThatStopsChangesOnlyWhatMoved(t *testing.T) {
	f := foldersOnDisk(t, foldersAcceptanceSongs(), nil)
	before := f.read(t)
	moved := f.move(t, "2023", "2024", "Older versions")
	if len(moved) != 4 {
		t.Fatalf("moved %d", len(moved))
	}
	after := f.read(t)
	reading := after.reading("music")
	for _, name := range []string{"Dust Motes", "Low Tide", "Night Drive v1"} {
		if !slices.ContainsFunc(reading.Pins, func(p ReadingPin) bool { return p.Branch == name }) &&
			!slices.ContainsFunc(reading.Rulings, func(r Ruling) bool { return r.Branch == name }) {
			t.Fatalf("%s lost its own choice", name)
		}
	}
	if slices.ContainsFunc(reading.Rulings, func(r Ruling) bool { return r.Branch == "2024" || r.Branch == FoldersOlderName }) {
		t.Fatal("a folder nothing moved into got a ruling")
	}
	if !slices.Equal(keptNames(after), keptNames(before)) {
		t.Fatal("the list changed")
	}
}

func TestFoldersChoices_SongsAlreadyInTheFolderKeepTheirPlaceAndAPutBackGoesHomeWithItsFolder(t *testing.T) {
	songs := append(foldersAcceptanceSongs(),
		foldersSong{folder: "Older versions/Keeper", saved: savedIn(2022, 1, 1)},
		foldersSong{folder: "2024/Already", saved: savedIn(2024, 2, 2)})
	f := foldersOnDisk(t, songs, nil)
	before := f.read(t)
	moved := f.move(t)
	after := f.read(t)
	// A listed song already in Older versions stays listed; one in 2024 too.
	if !slices.Contains(keptNames(after), "Keeper") || !slices.Contains(keptNames(after), "Already") ||
		!slices.Equal(keptNames(after), keptNames(before)) {
		t.Fatalf("the list changed: %q", keptNames(after))
	}
	// The owner puts an older version back after the move: it is listed,
	// under Older versions.
	older := entryNamed(t, after, "Low Tide old")
	id := branchID("music", "Older versions/Low Tide old")
	if _, err := f.s.PutBack(f.scope, "music", id, "put-back-1"); err != nil {
		t.Fatal(err)
	}
	put := f.read(t)
	if !slices.Contains(keptNames(put), "Low Tide old") || folderHeading(put, entryNamed(t, put, "Low Tide old")) != FoldersOlderName {
		t.Fatalf("put back: listed %v, heading %q", slices.Contains(keptNames(put), "Low Tide old"), folderHeading(put, older))
	}
	// Undo: their choice goes back with the folder, so it stays listed; every
	// other choice is as it was before the move.
	f.undo(t, moved)
	restored := f.read(t)
	if !slices.Contains(keptNames(restored), "Low Tide old") {
		t.Fatal("Undo hid the older version the owner put back")
	}
	var want []string
	for _, choice := range choicesOf(before) {
		if !strings.HasPrefix(choice, "ruling Low Tide old=") {
			want = append(want, choice)
		}
	}
	var got []string
	for _, choice := range choicesOf(restored) {
		if !strings.HasPrefix(choice, "pin Low Tide old=") {
			got = append(got, choice)
		}
	}
	if !slices.Equal(got, want) {
		t.Fatalf("choices after Undo:\n%q\nwant\n%q", got, want)
	}
}

func TestFoldersChoices_AClearedReadingStaysClearedAndTheSongsStayListed(t *testing.T) {
	var songs []foldersSong
	for _, song := range foldersAcceptanceSongs() {
		if !song.older {
			songs = append(songs, song)
		}
	}
	f := foldersOnDisk(t, songs, func(doc *Document) {
		cleared := foldersNow
		doc.Readings[0].Rulings, doc.Readings[0].ClearedAt = nil, &cleared
	})
	before := f.read(t)
	moved := f.move(t)
	after := f.read(t)
	if reading := after.reading("music"); reading.ClearedAt == nil || len(reading.Rulings) != 0 {
		t.Fatalf("the move undid the owner's clear: %+v", reading)
	}
	if !slices.Equal(keptNames(after), keptNames(before)) {
		t.Fatal("the list changed")
	}
	f.undo(t, moved)
	if got := choicesOf(f.read(t)); !slices.Equal(got, choicesOf(before)) {
		t.Fatalf("choices after Undo = %q", got)
	}
}

// 2.0 b: the Home's side of five hundred folders, each followed in its own
// write, and Undo.
func TestFoldersChoices_FiveHundredLooseSongs(t *testing.T) {
	if testing.Short() {
		t.Skip("measures five hundred writes")
	}
	f := foldersOnDisk(t, foldersScaleSongs(500), nil)
	before := f.read(t)
	start := time.Now()
	moved := f.move(t)
	took := time.Since(start)
	if len(moved) != 500 || !slices.Equal(keptNames(f.read(t)), keptNames(before)) {
		t.Fatalf("moved %d", len(moved))
	}
	start = time.Now()
	f.undo(t, moved)
	t.Logf("the Home's side of 500 folders: move %s, Undo %s", took, time.Since(start))
	if got := choicesOf(f.read(t)); !slices.Equal(got, choicesOf(before)) {
		t.Fatal("Undo did not bring back the choices")
	}
}

func TestFoldersChoices_ANoteThatIsNotAPicturesChangesNoChoice(t *testing.T) {
	f := foldersOnDisk(t, []foldersSong{{folder: "Song", saved: savedIn(2024, 1, 1), reviewed: true}}, nil)
	before := f.read(t)
	moveOnDisk(t, filepath.Join(f.root, "Song"), filepath.Join(f.root, "Albums", "Song"))
	followed := f.moves.FollowLinkedMove(f.request("files-1"), workspace.LinkedMoveItem{From: "Song", To: "Albums/Song", Folder: true,
		Home: json.RawMessage(`{"kind":"something else"}`)})
	if followed.Err != nil || followed.Followed != 1 || followed.Home != nil {
		t.Fatalf("follow: %+v", followed)
	}
	if got := choicesOf(f.read(t)); !slices.Equal(got, choicesOf(before)) {
		t.Fatalf("a move in Files changed the choices: %q", got)
	}
}
