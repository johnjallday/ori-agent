package projectlibrary

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A folder that directly holds an FL Studio project or a Pro Tools session is
// a song in that format, one per folder, however many files of the app it
// holds (fl-studio-pro-tools-songs requirements 1 to 4). Only .ptx is a Pro
// Tools session, and nothing is opened to tell.
func TestRecognizedProject_FLStudioAndProToolsAreSongsOfTheirOwn(t *testing.T) {
	at := func(day int) time.Time { return time.Date(2026, 12, day, 9, 0, 0, 0, time.UTC) }
	for _, tc := range []struct {
		name     string
		rows     []DirectoryRow
		format   string
		files    int
		dated    string
		question bool
	}{
		{"one FL Studio project", []DirectoryRow{{Name: "Beat.flp", Identity: "1", ModifiedAt: at(1)}}, "fl-studio", 1, "Beat.flp", false},
		{"several FL Studio projects are one song dated by the newest", []DirectoryRow{
			{Name: "Beat.flp", Identity: "1", ModifiedAt: at(1)},
			{Name: "Beat v3.FLP", Identity: "2", ModifiedAt: at(3)},
			{Name: "Beat v2.flp", Identity: "3", ModifiedAt: at(2)},
		}, "fl-studio", 3, "Beat v3.FLP", false},
		{"one Pro Tools session", []DirectoryRow{{Name: "Session.ptx", Identity: "1", ModifiedAt: at(1)}}, "pro-tools", 1, "Session.ptx", false},
		{"several Pro Tools sessions are one song", []DirectoryRow{
			{Name: "Session.ptx", Identity: "1", ModifiedAt: at(2)}, {Name: "Session copy.ptx", Identity: "2", ModifiedAt: at(1)},
		}, "pro-tools", 2, "Session.ptx", false},
		// The table's order keeps an existing format first and makes the folder a
		// question (requirement 4).
		{"a Live set beside an FL Studio project", []DirectoryRow{
			{Name: "Song.als", Identity: "1", ModifiedAt: at(1)}, {Name: "Song.flp", Identity: "2", ModifiedAt: at(2)},
		}, "ableton", 1, "Song.als", true},
		{"a REAPER session beside a Pro Tools session", []DirectoryRow{
			{Name: "Song.rpp", Identity: "1", ModifiedAt: at(1)}, {Name: "Song.ptx", Identity: "2", ModifiedAt: at(2)},
		}, "reaper", 1, "Song.rpp", true},
		{"an FL Studio project beside a Pro Tools session", []DirectoryRow{
			{Name: "Song.ptx", Identity: "1", ModifiedAt: at(1)}, {Name: "Song.flp", Identity: "2", ModifiedAt: at(2)},
		}, "fl-studio", 1, "Song.flp", true},
		{"older Pro Tools sessions beside a .ptx are not files of it", []DirectoryRow{
			{Name: "Session.ptx", Identity: "1", ModifiedAt: at(1)}, {Name: "Session.ptf", Identity: "2", ModifiedAt: at(2)},
			{Name: "Session.pts", Identity: "3", ModifiedAt: at(3)},
		}, "pro-tools", 1, "Session.ptx", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			candidate, ok := recognizedProject("Song", "identity", tc.rows)
			if !ok || candidate.Format != tc.format || len(candidate.Alternates) != tc.files || candidate.Ambiguous != tc.question {
				t.Fatalf("candidate %+v, want %s with %d files, a question: %v", candidate, tc.format, tc.files, tc.question)
			}
			if candidate.DatedFile == nil || candidate.DatedFile.File != tc.dated || candidate.Projects != nil {
				t.Fatalf("dated by %+v, want %s and no project folders", candidate.DatedFile, tc.dated)
			}
		})
	}
	for _, rows := range [][]DirectoryRow{
		{{Name: "Session.ptf"}, {Name: "Session.pts"}},
		{{Name: "Beat.flp", IsDir: true, Identity: "1"}},
		{{Name: "Session.ptx", IsDir: true, Identity: "1"}},
		{{Name: ".Beat.flp"}, {Name: "Beat.flp.icloud"}, {Name: "Linked.ptx", IsLink: true}},
	} {
		if candidate, ok := recognizedProject("Song", "identity", rows); ok {
			t.Fatalf("not a song: %+v from %+v", candidate, rows)
		}
	}
}

// A Base listed before these formats keeps every row's format. A folder that
// also holds an FL Studio project now holds two apps' files: its row asks for a
// file choice, and nothing written on it, its link included, is lost.
func TestScan_ARowWhoseFolderGainsAnFLStudioProjectKeepsItsRecord(t *testing.T) {
	r, scope, _, tree, root := connectedMusicRoot(t)
	scanRoot(t, r, scope, root.ID, "before")
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	var ableton, single string
	for _, entry := range doc.Entries {
		switch observationFor(entry, root.ID).RelativeFolder {
		case "Ableton":
			ableton = entry.ID
		case "Single":
			single = entry.ID
		}
	}
	if ableton == "" || single == "" {
		t.Fatalf("fixture rows: %+v", doc.Entries)
	}
	link := &ExactLink{WorkspaceID: "on-the-map", LinkID: "bound-set", Revision: 1}
	if _, _, err := r.library.mutate(scope, doc.Revision, operation{key: "written-rows", action: "fixture", digest: "fixture"}, func(doc *Document) (string, error) {
		for i := range doc.Entries {
			switch doc.Entries[i].ID {
			case ableton:
				doc.Entries[i].Fields.NextAction = "Bounce the rough mix"
				doc.Entries[i].Link = link
			case single:
				doc.Entries[i].Fields.Stage = "mixing"
			}
			doc.Entries[i].Revision++
		}
		return "fixture", nil
	}); err != nil {
		t.Fatal(err)
	}
	for path, body := range map[string]string{
		filepath.Join(tree.ableton, "Arrangement.flp"): "never read",
		filepath.Join(tree.single, "Song.ptx"):         "never read",
	} {
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	scanRoot(t, r, scope, root.ID, "after")
	after, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Entries) != len(doc.Entries) {
		t.Fatalf("rows %d, were %d", len(after.Entries), len(doc.Entries))
	}
	for _, entry := range after.Entries {
		observed := observationFor(entry, root.ID)
		switch entry.ID {
		case ableton:
			if observed.Format != "ableton" || observed.Availability != "ambiguous" || !observed.MixedFormats ||
				len(observed.Alternates) != 1 || observed.Alternates[0] != "Arrangement.als" ||
				entry.Fields.NextAction != "Bounce the rough mix" || entry.Link == nil || *entry.Link != *link {
				t.Fatalf("the Live row on the map: %+v %+v", entry, observed)
			}
		case single:
			if observed.Format != "reaper" || observed.Availability != "ambiguous" || entry.Fields.Stage != "mixing" {
				t.Fatalf("the REAPER row: %+v %+v", entry, observed)
			}
		}
	}
}

// Side-by-side Logic songs a Base already lists stay listed when an FL Studio
// project is saved beside them (requirement 4).
func TestScan_SideBySideSongsStayListedBesideAnFLStudioProject(t *testing.T) {
	tree := newSideBySideTree(t)
	r, scope, _, root := connectSideBySideRoot(t, tree.root)
	before := songsIn(scanSideBySide(t, r, scope, root, "first"), root, "Logic Sessions")
	if err := os.WriteFile(filepath.Join(tree.sessions, "Sketch.flp"), []byte("never read"), 0o600); err != nil {
		t.Fatal(err)
	}
	after := songsIn(scanSideBySide(t, r, scope, root, "second"), root, "Logic Sessions")
	if len(after) != 3 {
		t.Fatalf("side-by-side songs after an FL Studio project was saved beside them: %+v", after)
	}
	for name, entry := range before {
		observed := observationFor(after[name], root.ID)
		if after[name].ID != entry.ID || observed.Project == nil || observed.Availability != "available" {
			t.Fatalf("%s: %+v", name, observed)
		}
	}
}

// An Ori that does not know a format refuses the whole record of a Base that
// lists a song in it, and so writes nothing to it: this is what an Ori without
// FL Studio and Pro Tools does with a Base this one listed them in.
func TestDecodeDocument_AFormatThisOriDoesNotKnowRefusesTheRecord(t *testing.T) {
	r, scope, file, tree, root := connectedMusicRoot(t)
	if err := os.WriteFile(filepath.Join(tree.empty, "Beat.flp"), []byte("never read"), 0o600); err != nil {
		t.Fatal(err)
	}
	scanRoot(t, r, scope, root.ID, "new-format")
	home, err := file.Get(scope.HomeID)
	if err != nil {
		t.Fatal(err)
	}
	stored := home.GetAssistantProgramState().ProjectLibrary
	if !bytes.Contains(stored, []byte(`"format":"fl-studio"`)) {
		t.Fatalf("the FL Studio song is not stored under its format name: %s", stored)
	}
	if _, err := decodeDocument(stored, scope); err != nil {
		t.Fatalf("this Ori reads it: %v", err)
	}
	var raw map[string]any
	decoder := json.NewDecoder(bytes.NewReader(stored))
	decoder.UseNumber()
	if err := decoder.Decode(&raw); err != nil {
		t.Fatal(err)
	}
	for _, entry := range raw["entries"].([]any) {
		for _, observation := range entry.(map[string]any)["observations"].([]any) {
			if o := observation.(map[string]any); o["format"] == "fl-studio" {
				o["format"] = "a-format-this-ori-does-not-know"
			}
		}
	}
	older, err := json.Marshal(raw)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeDocument(older, scope); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("an unknown format decoded: %v", err)
	}
}
