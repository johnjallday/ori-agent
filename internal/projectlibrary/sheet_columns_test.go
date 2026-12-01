package projectlibrary

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/homesheet"
)

// checkedRead is what a filler's cells become, through the sheet's own checks and
// the one map to the saved facts.
func checkedRead(t *testing.T, names bool, cells string) songFactsRead {
	t.Helper()
	var raw map[string]json.RawMessage
	if err := json.Unmarshal([]byte(cells), &raw); err != nil {
		t.Fatal(err)
	}
	sheet := fixtureSheet()
	read := rowRead{fillRow: fillRow{Relative: "One", Format: "zzfmt"}, Asked: sheet.IDs(), Names: names, Cells: map[string]homesheet.Cell{}}
	for _, column := range sheet.Columns {
		if cell, ok := column.Check(raw[column.ID]); ok {
			read.Cells[column.ID] = cell
		}
	}
	return read.savedRead()
}

// Every value is bounded again, names only under a names grant, cleaned and capped
// exactly as they were stored before.
func TestSavedRead_KeepsTheStoredFactsRules(t *testing.T) {
	base := `{"tempo_bpm":92.04,"tempo_varies":true,"length_seconds":221.12345,"track_count":14,
		"track_names":{"items":["Kick","Vox L/R","/Users/me/Audio","  Bass  "],"left_out":0},
		"markers":{"items":[{"text":"Verse","at":10},{"text":"Chorus","at":40,"end":72.25}],"left_out":0}}`
	got := checkedRead(t, true, base)
	if got.Facts != (SongFacts{TempoBPM: 92, TempoVaries: true, LengthSeconds: 221.123, TrackCount: 14}) {
		t.Fatalf("facts = %+v", got.Facts)
	}
	if strings.Join(got.Names.Tracks, "|") != "Kick|Vox L/R|Bass" || len(got.Names.Markers) != 2 || got.Names.Markers[1].End != 72.25 {
		t.Fatalf("names = %+v", got.Names)
	}
	if checkedRead(t, false, base).Names != nil {
		t.Fatal("names kept under a numbers-only grant")
	}
	// Out-of-bounds values are dropped one by one.
	for name, test := range map[string]struct {
		cells string
		want  SongFacts
	}{
		"tempo too high":           {`{"tempo_bpm":2000,"tempo_varies":true,"track_count":3}`, SongFacts{TrackCount: 3}},
		"no tempo, varies":         {`{"tempo_varies":true}`, SongFacts{}},
		"length over 100 hours":    {`{"length_seconds":360001,"track_count":1}`, SongFacts{TrackCount: 1}},
		"negative length":          {`{"length_seconds":-1,"tempo_bpm":100}`, SongFacts{TempoBPM: 100}},
		"too many tracks":          {`{"track_count":10001,"tempo_bpm":100}`, SongFacts{TempoBPM: 100}},
		"half a track":             {`{"track_count":1.5,"tempo_bpm":100}`, SongFacts{TempoBPM: 100}},
		"tempo rounded to a tenth": {`{"tempo_bpm":119.96}`, SongFacts{TempoBPM: 120}},
		"words":                    {`{"tempo_bpm":"120","track_count":2}`, SongFacts{TrackCount: 2}},
		"nothing":                  {`{}`, SongFacts{}},
	} {
		if got := checkedRead(t, false, test.cells).Facts; got != test.want {
			t.Errorf("%s = %+v, want %+v", name, got, test.want)
		}
	}
	// 129 names keep 128 and count the rest; the filler's own left-out adds up.
	var many []string
	for i := range 129 {
		many = append(many, fmt.Sprintf("Track %d", i))
	}
	encoded, _ := json.Marshal(many)
	if names := checkedRead(t, true, `{"track_names":{"items":`+string(encoded)+`,"left_out":5}}`).Names; len(names.Tracks) != 128 || names.TracksLeftOut != 6 {
		t.Fatalf("caps = %d tracks, %d left out", len(names.Tracks), names.TracksLeftOut)
	}
	// A region whose end is not after its start is a plain marker; a marker whose
	// name is dropped keeps its time.
	odd := checkedRead(t, true, `{"markers":{"items":[{"text":"Back","at":50,"end":20},{"text":"../x","at":5}],"left_out":0}}`).Names
	if odd.Markers[0].End != 0 || odd.Markers[1].Name != "" || odd.Markers[1].At != 5 {
		t.Fatalf("markers = %+v", odd.Markers)
	}
	// A column whose declared type is not the saved field's is not fillable.
	if columnSaved(homesheet.Column{ID: columnTempo, Type: homesheet.TypeTextList}) || columnSaved(homesheet.Column{ID: "key", Type: homesheet.TypeNumber}) {
		t.Fatal("a column with no saved field of its type is fillable")
	}
}

// The run's one tool is built for that run alone: no registry, provider or handler
// outside this package names it, so it cannot be offered to another agent. The
// tool of the turn it replaced is named nowhere.
func TestFillTool_IsNamedOnlyByTheFillRun(t *testing.T) {
	var offenders []string
	if err := filepath.WalkDir(filepath.Join("..", "..", "internal"), func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		data, err := os.ReadFile(path) // #nosec G304 -- walking this repository's own source tree
		if err != nil {
			return err
		}
		source := string(data)
		inRun := filepath.Base(filepath.Dir(path)) == "projectlibrary" && filepath.Base(path) == "sheet_run.go"
		if strings.Contains(source, "read_listed_songs") || (!inRun && (strings.Contains(source, `"fill_rows"`) && filepath.Base(path) != "sheet_columns.go" || strings.Contains(source, "FillToolName"))) {
			offenders = append(offenders, path)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if len(offenders) > 0 {
		t.Fatalf("the fill tool is named outside the fill run, so another agent could be offered it: %v", offenders)
	}
}

// A Home saved by an earlier Ori keeps its read turns' receipts: they decode, and
// nothing shows or writes one.
func TestStore_AnEarlierOrisReadReceiptsStillDecode(t *testing.T) {
	f := newReadFixture(t)
	f.scan(t, "before")
	doc, err := f.r.library.Read(f.scope)
	if err != nil {
		t.Fatal(err)
	}
	at := doc.Scans[0].StartedAt
	doc.FactsReads = []FactsReadRun{
		{ID: "a", Boot: "b", Trigger: "scan", ScanIDs: []string{doc.Scans[0].ID}, Status: "finished", Reason: "time_limit", Targets: 2, Read: 2, StartedAt: at, FinishedAt: &at},
		{ID: "c", Boot: "b", Trigger: "learn", Status: "stopped", StartedAt: at, FinishedAt: &at},
		{ID: "d", Boot: "b", Trigger: "learn", Status: "started", StartedAt: at},
	}
	encoded, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	again, err := decodeDocument(encoded, f.scope)
	if err != nil || len(again.FactsReads) != 3 || len(again.FillRequests) != 1 {
		t.Fatalf("decoded %+v %v", again.FactsReads, err)
	}
	doc.FactsReads[0].Trigger = "/tmp/a"
	if encoded, err = json.Marshal(doc); err != nil {
		t.Fatal(err)
	}
	if _, err := decodeDocument(encoded, f.scope); err == nil {
		t.Fatal("a forged receipt decoded")
	}
}
