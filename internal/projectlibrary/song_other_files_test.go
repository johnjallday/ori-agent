package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A song with several project files is read file by file: the file that dates
// it gives the song's facts, and each other file keeps its own three numbers,
// with the exact file they came from.

// otherFactsAt are the numbers a song keeps for its other files.
func otherFactsAt(t *testing.T, r *Roots, scope Scope, rootID, relative string) []FileFacts {
	t.Helper()
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	_, observation, ok := observationAt(doc, rootID, relative)
	if !ok {
		t.Fatalf("no usable observation of %q", relative)
	}
	return observation.OtherFacts
}

func TestRecognizedProject_ListsTheFormatsFilesNewestFirst(t *testing.T) {
	saved := time.Date(2026, time.September, 1, 10, 0, 0, 0, time.UTC)
	file := func(name string, age time.Duration) DirectoryRow {
		return DirectoryRow{Name: name, Identity: "id-" + name, Size: 10, ModifiedAt: saved.Add(-age)}
	}
	rows := []DirectoryRow{file("Old.rpp", 48*time.Hour), file("B.rpp", time.Hour), file("A.rpp", time.Hour), file("New.rpp", 0),
		file("Sketch.als", 0), file("New.rpp-bak", 0), file("notes.txt", 0),
		{Name: "Linked.rpp", Identity: "id-link", IsLink: true, ModifiedAt: saved}}
	candidate, ok := recognizedProject("Song", "folder", rows)
	if !ok || candidate.DatedFile == nil || candidate.DatedFile.File != "New.rpp" {
		t.Fatalf("candidate: %+v", candidate)
	}
	var names []string
	for _, listed := range candidate.Files {
		names = append(names, listed.File)
	}
	if !slices.Equal(names, []string{"New.rpp", "A.rpp", "B.rpp", "Old.rpp"}) {
		t.Fatalf("files = %v, want the REAPER files newest first, then by name", names)
	}
	if first := candidate.Files[0]; first != *candidate.DatedFile {
		t.Fatalf("the first file %+v is not the dated file %+v", first, candidate.DatedFile)
	}

	// More files than a fact pass reads: the newest are kept.
	var many []DirectoryRow
	for i := range maxSongFiles + 5 {
		many = append(many, file(fmt.Sprintf("Take %02d.rpp", i), time.Duration(i)*time.Hour))
	}
	crowded, _ := recognizedProject("Song", "folder", many)
	if len(crowded.Files) != maxSongFiles || crowded.Files[0].File != "Take 00.rpp" ||
		crowded.Files[maxSongFiles-1].File != fmt.Sprintf("Take %02d.rpp", maxSongFiles-1) {
		t.Fatalf("a crowded folder lists %d files, first %q", len(crowded.Files), crowded.Files[0].File)
	}
}

func TestSongFacts_ASongsOtherFilesKeepTheirOwnNumbers(t *testing.T) {
	f, reader := newFileReadFixture(t)
	r, scope, root, tree := f.r, f.scope, f.root, f.tree
	f.scan(t, "first")
	reader.take()

	others := otherFactsAt(t, r, scope, root.ID, "Alternates")
	if len(others) != 1 || others[0].ReadFrom.File != "Take A.rpp" || others[0].NotRead != "" ||
		others[0].SongFacts != (SongFacts{TempoBPM: 120, LengthSeconds: 30, TrackCount: 1}) ||
		!others[0].ReadFrom.ModifiedAt.Equal(f.saved.Add(-48*time.Hour)) || others[0].ReadFrom.Identity == "" {
		t.Fatalf("the song's other file kept %+v", others)
	}
	// The song's own facts are still its dated file's.
	if own := factsAt(t, r, scope, root.ID, "Alternates"); own == nil || own.ReadFrom.File != "Take B.RPP" || own.TempoBPM != 96 {
		t.Fatalf("the song's own facts = %+v", own)
	}
	if single := otherFactsAt(t, r, scope, root.ID, "Single"); len(single) != 0 {
		t.Fatalf("a song with one file keeps %+v for other files", single)
	}

	// Nothing changed: nothing is read, by a rescan or by a fill asked for again.
	f.scan(t, "unchanged")
	if got := reader.take(); len(got) != 0 {
		t.Fatalf("an unchanged rescan asked the plugin to read %v", got)
	}

	// A third, older file: only it is read, and the song's row counts as filled.
	writeSongProject(t, filepath.Join(tree.alternate, "Take 0.rpp"),
		rppProject("84", nil, [][][2]string{{{"0", "12"}}, {}}), f.saved.Add(-72*time.Hour))
	f.list(t, "third-file")
	request, err := f.runner.RequestAndWait(context.Background(), scope, FillAsk{StartedBy: FillByOwner, RequestKey: "fill-third-file"})
	if err != nil || request.State != FillCompleted || request.Rows != 1 || request.Counts.Filled != 1 || len(request.FailedRows) != 0 {
		t.Fatalf("the fill for one new file: %+v %v", request, err)
	}
	if got := reader.take(); !slices.Equal(got, []string{filepath.Join("Alternates", "Take 0.rpp")}) {
		t.Fatalf("a new older file asked the plugin to read %v, want that file only", got)
	}
	others = otherFactsAt(t, r, scope, root.ID, "Alternates")
	if len(others) != 2 || others[1].ReadFrom.File != "Take 0.rpp" || others[1].TempoBPM != 84 || others[1].TrackCount != 2 {
		t.Fatalf("after a third file: %+v", others)
	}

	// One of the other files is saved again (still older than the dated one):
	// its numbers go at the scan and only it is read again.
	writeSongProject(t, filepath.Join(tree.alternate, "Take A.rpp"),
		rppProject("133", nil, [][][2]string{{{"0", "40"}}}), f.saved.Add(-2*time.Hour))
	f.list(t, "resaved-other")
	if stale := otherFactsAt(t, r, scope, root.ID, "Alternates"); len(stale) != 1 || stale[0].ReadFrom.File != "Take 0.rpp" {
		t.Fatalf("a re-saved file kept its old numbers through the scan: %+v", stale)
	}
	if _, err := f.runner.RequestAndWait(context.Background(), scope, FillAsk{StartedBy: FillByOwner, RequestKey: "fill-resaved-other"}); err != nil {
		t.Fatal(err)
	}
	if got := reader.take(); !slices.Equal(got, []string{filepath.Join("Alternates", "Take A.rpp")}) {
		t.Fatalf("a re-saved other file asked the plugin to read %v, want that file only", got)
	}
	byFile := map[string]FileFacts{}
	for _, other := range otherFactsAt(t, r, scope, root.ID, "Alternates") {
		byFile[other.ReadFrom.File] = other
	}
	if len(byFile) != 2 || byFile["Take A.rpp"].TempoBPM != 133 || byFile["Take A.rpp"].LengthSeconds != 40 {
		t.Fatalf("after the re-save: %+v", byFile)
	}

	// A removed file's numbers go with it.
	if err := os.Remove(filepath.Join(tree.alternate, "Take 0.rpp")); err != nil {
		t.Fatal(err)
	}
	f.scan(t, "removed")
	if got := reader.take(); len(got) != 0 {
		t.Fatalf("removing a file asked the plugin to read %v", got)
	}
	if left := otherFactsAt(t, r, scope, root.ID, "Alternates"); len(left) != 1 || left[0].ReadFrom.File != "Take A.rpp" {
		t.Fatalf("after removing a file: %+v", left)
	}
}

// When another file becomes the newest, the numbers follow their files: the
// song's facts become that file's, the file that dated it becomes one of the
// others, and under a consent for numbers nothing is read again.
func TestSongFacts_NumbersFollowTheirFileWhenAnotherDatesTheSong(t *testing.T) {
	f, reader := newFileReadFixture(t)
	r, scope, root, tree := f.r, f.scope, f.root, f.tree
	f.scan(t, "first")
	reader.take()

	// The dated file is made the older one, without changing either file's content:
	// only the times move, so both are new files to the listing and are read again.
	setSaved(t, filepath.Join(tree.alternate, "Take B.RPP"), f.saved.Add(-96*time.Hour))
	f.scan(t, "older-dated")
	if got := reader.take(); !slices.Equal(got, []string{filepath.Join("Alternates", "Take B.RPP")}) {
		t.Fatalf("the file whose time moved was read as %v, want it alone", got)
	}
	own := factsAt(t, r, scope, root.ID, "Alternates")
	others := otherFactsAt(t, r, scope, root.ID, "Alternates")
	if own == nil || own.ReadFrom.File != "Take A.rpp" || own.SongFacts != (SongFacts{TempoBPM: 120, LengthSeconds: 30, TrackCount: 1}) {
		t.Fatalf("the song's facts are %+v, want the numbers already held for the file that dates it now", own)
	}
	if len(others) != 1 || others[0].ReadFrom.File != "Take B.RPP" || others[0].TempoBPM != 96 || !others[0].TempoVaries {
		t.Fatalf("the file that dated the song before: %+v", others)
	}

	// A plain exchange of the two, no file touched: reconciliation alone.
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	_, held, _ := observationAt(doc, root.ID, "Alternates")
	swapped := Observation{Format: held.Format, Alternates: held.Alternates}
	keepFacts(&swapped, held, Candidate{Format: held.Format, DatedFile: &others[0].ReadFrom,
		Files: []FactsSource{others[0].ReadFrom, own.ReadFrom}})
	if swapped.Facts == nil || swapped.Facts.ReadFrom.File != "Take B.RPP" || swapped.Facts.TempoBPM != 96 || swapped.Facts.Names != nil ||
		len(swapped.OtherFacts) != 1 || swapped.OtherFacts[0].ReadFrom.File != "Take A.rpp" || swapped.OtherFacts[0].TempoBPM != 120 {
		t.Fatalf("an exchange of the two files: %+v, others %+v", swapped.Facts, swapped.OtherFacts)
	}
	// A file that is no longer the one that was read keeps nothing.
	changed := others[0].ReadFrom
	changed.Size++
	dropped := Observation{Format: held.Format, Alternates: held.Alternates}
	keepFacts(&dropped, held, Candidate{Format: held.Format, DatedFile: &own.ReadFrom, Files: []FactsSource{own.ReadFrom, changed}})
	if dropped.Facts == nil || len(dropped.OtherFacts) != 0 {
		t.Fatalf("a changed other file kept its numbers: %+v", dropped.OtherFacts)
	}
}

// A file that gives nothing is remembered with why, and is not read again until
// it changes; a file too large is recorded without being sent.
func TestSongFacts_AnOtherFileThatGivesNothingIsRemembered(t *testing.T) {
	f, reader := newFileReadFixture(t)
	r, scope, root, tree := f.r, f.scope, f.root, f.tree
	writeSongProject(t, filepath.Join(tree.alternate, "Take A.rpp"), "not a project\n", f.saved.Add(-48*time.Hour))
	huge := filepath.Join(tree.alternate, "Take Huge.rpp")
	writeSongProject(t, huge, "x", f.saved.Add(-72*time.Hour))
	if err := os.Truncate(huge, maxSongFileBytes+1); err != nil { // sparse: no disk used
		t.Fatal(err)
	}
	setSaved(t, huge, f.saved.Add(-72*time.Hour))
	f.scan(t, "first")
	if got := reader.take(); slices.Contains(got, filepath.Join("Alternates", "Take Huge.rpp")) {
		t.Fatalf("a file over the size cap was sent to the plugin: %v", got)
	}
	why := map[string]string{}
	for _, other := range otherFactsAt(t, r, scope, root.ID, "Alternates") {
		if !other.empty() {
			t.Fatalf("%s gave nothing but keeps %+v", other.ReadFrom.File, other.SongFacts)
		}
		why[other.ReadFrom.File] = other.NotRead
	}
	if len(why) != 2 || why["Take A.rpp"] != NotReadUnreadable || why["Take Huge.rpp"] != NotReadTooLarge {
		t.Fatalf("why the other files gave nothing: %v", why)
	}
	if own := factsAt(t, r, scope, root.ID, "Alternates"); own == nil || own.TempoBPM != 96 {
		t.Fatalf("the song's own facts = %+v", own)
	}
	f.scan(t, "again")
	if got := reader.take(); len(got) != 0 {
		t.Fatalf("files that gave nothing were read again: %v", got)
	}
}

// A stored record of another file must be one of the song's listed files, once,
// and not the file the song's own facts came from.
func TestDecodeDocument_RefusesOtherFactsThatAreNotTheSongs(t *testing.T) {
	f, _ := newFileReadFixture(t)
	scope, file := f.scope, f.file
	f.scan(t, "first")
	stored := storedLibrary(t, file, scope)
	if _, err := decodeDocument(stored, scope); err != nil {
		t.Fatalf("the stored library does not decode: %v", err)
	}
	for name, change := range map[string]func(observation map[string]any, other map[string]any){
		"a file the song does not list": func(_ map[string]any, other map[string]any) {
			other["read_from"].(map[string]any)["file"] = "Elsewhere.rpp"
		},
		"the file the song's own facts came from": func(observation map[string]any, other map[string]any) {
			other["read_from"].(map[string]any)["file"] = observation["facts"].(map[string]any)["read_from"].(map[string]any)["file"]
		},
		"a file twice": func(observation map[string]any, other map[string]any) {
			observation["other_facts"] = []any{other, other}
		},
		"more files than are kept": func(observation map[string]any, other map[string]any) {
			var many []any
			for range maxOtherFileFacts + 1 {
				many = append(many, other)
			}
			observation["other_facts"] = many
		},
		"numbers on a file that was not read": func(_ map[string]any, other map[string]any) {
			other["not_read"] = NotReadUnreadable
		},
		"another app's file": func(_ map[string]any, other map[string]any) {
			other["read_from"].(map[string]any)["file"] = "Sketch.als"
		},
		"names": func(_ map[string]any, other map[string]any) {
			other["names"] = map[string]any{"tracks": []any{"Kick"}}
		},
	} {
		t.Run(name, func(t *testing.T) {
			var doc map[string]any
			if err := json.Unmarshal(stored, &doc); err != nil {
				t.Fatal(err)
			}
			changed := false
			for _, entry := range doc["entries"].([]any) {
				for _, raw := range entry.(map[string]any)["observations"].([]any) {
					observation := raw.(map[string]any)
					if others, ok := observation["other_facts"].([]any); ok && len(others) == 1 {
						change(observation, others[0].(map[string]any))
						changed = true
					}
				}
			}
			encoded, err := json.Marshal(doc)
			if err != nil || !changed {
				t.Fatalf("fixture: changed=%v %v", changed, err)
			}
			if _, err := decodeDocument(encoded, scope); !errors.Is(err, ErrCorrupt) {
				t.Fatalf("decode = %v, want the document refused", err)
			}
		})
	}
}

// failingFor is a file reader whose answer for a file is "failed" while fail
// says so of its name.
func failingFor(reader *fileReader, fail func(name string) bool) FillCaller {
	return func(ctx context.Context, installed plugin.InstalledPlugin, input json.RawMessage) (json.RawMessage, error) {
		out, err := reader.call(ctx, installed, input)
		if err != nil {
			return out, err
		}
		var in fillInput
		var answer struct {
			SchemaVersion int              `json:"schema_version"`
			Files         []map[string]any `json:"files"`
		}
		if err := json.Unmarshal(input, &in); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(out, &answer); err != nil {
			return nil, err
		}
		for i, file := range in.Files {
			if fail(filepath.Base(file.Path)) {
				answer.Files[i] = map[string]any{"id": file.ID, "result": "failed"}
			}
		}
		return json.Marshal(answer)
	}
}

// A song is filled once its dated file is read. Another of its files that fails
// in the same fill never turns it into a failed row; asked again, the song is a
// row by that file alone, and the file's outcome is the row's.
func TestSongFacts_AnOtherFileThatFailsNeverUnfillsItsSong(t *testing.T) {
	reader := &fileReader{}
	var failing atomic.Bool
	failing.Store(true)
	f := newReadFixtureWith(t, fixtureOptions{filler: failingFor(reader, func(name string) bool {
		return failing.Load() && name == "Take A.rpp"
	})})
	r, scope, root := f.r, f.scope, f.root
	ask := func(key string) FillRequest {
		t.Helper()
		request, err := f.runner.RequestAndWait(context.Background(), scope, FillAsk{StartedBy: FillByOwner, RequestKey: key})
		if err != nil {
			t.Fatal(err)
		}
		return request
	}
	f.list(t, "first")
	first := ask("fill-first")
	if first.State != FillCompleted || first.Rows != 2 || first.Counts.Filled != 2 || first.Counts.Failed != 0 || len(first.FailedRows) != 0 {
		t.Fatalf("the fill that read both songs' dated files: %+v", first)
	}
	if own := factsAt(t, r, scope, root.ID, "Alternates"); own == nil || own.TempoBPM != 96 {
		t.Fatalf("the song's own facts = %+v", own)
	}
	if others := otherFactsAt(t, r, scope, root.ID, "Alternates"); len(others) != 0 {
		t.Fatalf("a failed read was kept: %+v", others)
	}

	second := ask("fill-second")
	if second.Rows != 1 || second.Counts.Filled != 0 || second.Counts.Failed != 1 || len(second.FailedRows) != 1 ||
		second.FailedRows[0].Reason != RowFailed {
		t.Fatalf("the fill for the song's other file alone: %+v", second)
	}
	if own := factsAt(t, r, scope, root.ID, "Alternates"); own == nil || own.TempoBPM != 96 {
		t.Fatalf("a failed other file took the song's own facts: %+v", own)
	}

	failing.Store(false)
	reader.take()
	third := ask("fill-third")
	if third.State != FillCompleted || third.Rows != 1 || third.Counts.Filled != 1 || third.Counts.Failed != 0 {
		t.Fatalf("the fill once the file reads: %+v", third)
	}
	if got := reader.take(); !slices.Equal(got, []string{filepath.Join("Alternates", "Take A.rpp")}) {
		t.Fatalf("the plugin was asked to read %v, want the one file left", got)
	}
	if others := otherFactsAt(t, r, scope, root.ID, "Alternates"); len(others) != 1 || others[0].TempoBPM != 120 {
		t.Fatalf("the other file's numbers: %+v", others)
	}
}

// The fill's size limit ends the pass over the other files. A fill that read
// every song's dated file still ends completed; one that had only other files
// to read says the limit stopped it and counts the song as left.
func TestSongFacts_TheSizeLimitEndsTheOtherFilesPass(t *testing.T) {
	f, reader := newFileReadFixture(t)
	r, scope, root, tree := f.r, f.scope, f.root, f.tree
	limit := maxFillBytes
	defer func() { maxFillBytes = limit }()
	size := func(folder, name string) int64 {
		t.Helper()
		info, err := os.Stat(filepath.Join(folder, name))
		if err != nil {
			t.Fatal(err)
		}
		return info.Size()
	}
	ask := func(key string) FillRequest {
		t.Helper()
		request, err := f.runner.RequestAndWait(context.Background(), scope, FillAsk{StartedBy: FillByOwner, RequestKey: key})
		if err != nil {
			t.Fatal(err)
		}
		return request
	}
	dated := []string{filepath.Join("Alternates", "Take B.RPP"), filepath.Join("Single", "Song.rpp")}

	// Room for each song's dated file and not one byte of another.
	maxFillBytes = size(tree.alternate, "Take B.RPP") + size(tree.single, "Song.rpp")
	f.list(t, "limited")
	first := ask("fill-limited")
	if first.State != FillCompleted || first.Rows != 2 || first.Counts.Filled != 2 || first.Counts.Left != 0 {
		t.Fatalf("a fill whose limit holds every dated file: %+v", first)
	}
	if got := reader.take(); !slices.Equal(got, dated) {
		t.Fatalf("the plugin was asked to read %v, want %v", got, dated)
	}
	if others := otherFactsAt(t, r, scope, root.ID, "Alternates"); len(others) != 0 {
		t.Fatalf("a file past the limit was kept: %+v", others)
	}

	// Only the other file is left to read, and the limit has no room for it.
	maxFillBytes = size(tree.alternate, "Take A.rpp") - 1
	second := ask("fill-no-room")
	if second.State != FillStopped || second.Reason != FillTimeLimit || second.Rows != 1 || second.Counts.Left != 1 || second.Counts.Filled != 0 {
		t.Fatalf("a fill with no room for the one file left: %+v", second)
	}
	if got := reader.take(); len(got) != 0 {
		t.Fatalf("a file past the limit was sent: %v", got)
	}

	maxFillBytes = limit
	third := ask("fill-room")
	if third.State != FillCompleted || third.Rows != 1 || third.Counts.Filled != 1 {
		t.Fatalf("a fill with room again: %+v", third)
	}
	if got := reader.take(); !slices.Equal(got, []string{filepath.Join("Alternates", "Take A.rpp")}) {
		t.Fatalf("the plugin was asked to read %v, want the one file left", got)
	}
}

// A song with more files than a fill keeps numbers for is read newest first, up
// to the cap, in as many calls as it takes, and then asks for nothing more.
func TestSongFacts_ASongWithManyFilesReadsTheNewestAndThenAsksNothing(t *testing.T) {
	f, reader := newFileReadFixture(t)
	r, scope, root, tree := f.r, f.scope, f.root, f.tree
	const older = 40
	for i := range older {
		writeSongProject(t, filepath.Join(tree.alternate, fmt.Sprintf("Old %02d.rpp", i)),
			rppProject("100", nil, [][][2]string{{{"0", "10"}}}), f.saved.Add(-time.Duration(100+i)*time.Hour))
	}
	f.scan(t, "many")
	read := reader.take()
	// The song's dated file, its 31 newest others (Take A and Old 00 to Old 29),
	// and the other song's one file.
	if len(read) != 1+maxOtherFileFacts+1 || slices.Contains(read, filepath.Join("Alternates", "Old 30.rpp")) ||
		!slices.Contains(read, filepath.Join("Alternates", "Old 29.rpp")) || !slices.Contains(read, filepath.Join("Alternates", "Take A.rpp")) {
		t.Fatalf("the plugin was asked to read %d files: %v", len(read), read)
	}
	others := otherFactsAt(t, r, scope, root.ID, "Alternates")
	if len(others) != maxOtherFileFacts {
		t.Fatalf("%d other files keep numbers, want %d", len(others), maxOtherFileFacts)
	}
	for _, other := range others {
		if other.ReadFrom.File == "Take B.RPP" || other.ReadFrom.File >= "Old 30.rpp" && other.ReadFrom.File <= "Old 39.rpp" || other.empty() {
			t.Fatalf("a record for %q: %+v", other.ReadFrom.File, other)
		}
	}
	f.scan(t, "many-again")
	if got := reader.take(); len(got) != 0 {
		t.Fatalf("a song at the cap asked the plugin to read %v", got)
	}
}

// Switching the details off erases the other files' numbers with the song's own.
func TestSetSongDetails_OffClearsTheOtherFilesNumbers(t *testing.T) {
	f, _ := newFileReadFixture(t)
	f.scan(t, "first")
	if len(otherFactsAt(t, f.r, f.scope, f.root.ID, "Alternates")) != 1 {
		t.Fatal("fixture has no other file's numbers")
	}
	if state, err := f.r.library.SetSongDetails(f.scope, false, false); err != nil || state != workspace.SongDetailsOff {
		t.Fatalf("off: %q %v", state, err)
	}
	if left := otherFactsAt(t, f.r, f.scope, f.root.ID, "Alternates"); len(left) != 0 {
		t.Fatalf("switching off left %+v", left)
	}
	if count := storedFacts(t, f.file, f.scope); count != 0 {
		t.Fatalf("switching off left %d songs with facts", count)
	}
}
