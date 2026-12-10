package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// home-sheet group 3: one fill request, one bounded run, against a fixture
// filler.

func fillLimit(value float64) *float64 { return &value }
func fillCount(value int) *int         { return &value }

func fixtureSheet() *homesheet.Declaration {
	return &homesheet.Declaration{SchemaVersion: 1, Columns: []homesheet.Column{
		{ID: columnTempo, Type: homesheet.TypeNumber, ConsentGroup: homesheet.GroupDetails, Limits: &homesheet.Limits{Min: fillLimit(1), Max: fillLimit(960)}},
		{ID: columnVaries, Type: homesheet.TypeFlag, ConsentGroup: homesheet.GroupDetails},
		{ID: columnLength, Type: homesheet.TypeNumber, ConsentGroup: homesheet.GroupDetails, Limits: &homesheet.Limits{Min: fillLimit(0), Max: fillLimit(360000)}},
		{ID: columnTracks, Type: homesheet.TypeInteger, ConsentGroup: homesheet.GroupDetails, Limits: &homesheet.Limits{Min: fillLimit(0), Max: fillLimit(10000)}},
		{ID: columnNames, Type: homesheet.TypeTextList, ConsentGroup: homesheet.GroupNames, Limits: &homesheet.Limits{MaxItems: fillCount(128), MaxChars: fillCount(80)}},
		{ID: columnMarkers, Type: homesheet.TypeTimedTextList, ConsentGroup: homesheet.GroupNames,
			Limits: &homesheet.Limits{MaxItems: fillCount(128), MaxChars: fillCount(80), MaxSeconds: fillLimit(360000)}},
	}}
}

func fillerPlugin(name string, scope Scope, columns []string, formats ...string) plugin.InstalledPlugin {
	return plugin.InstalledPlugin{Name: name, Enabled: true, WorkspaceSurfaces: &plugin.SurfaceContribution{
		Services: []plugin.ContributedService{{ID: "svc", Operations: []plugin.ContributedOperation{{
			ID: "sheet.fill", Policy: "read_only", TimeoutClass: "long", MaxOutputBytes: 262144}}}},
		SheetFill: &plugin.SheetFillRef{SchemaVersion: 1, ServiceID: "svc", Operation: "sheet.fill", Formats: formats, Skill: "fill-skill",
			Home:    plugin.SheetFillHome{ProviderPluginID: scope.ProviderID, ProgramID: scope.ProgramID, SheetSchemaVersion: 1},
			Columns: columns},
	}}
}

// fixtureFiller answers every file with fixed cells, or with the result a test
// set for its folder, and records each call's input.
type fixtureFiller struct {
	mu      sync.Mutex
	calls   []fillInput
	results map[string][]string // folder name -> results, one a call, last repeats
	during  func(call int, input fillInput)
	fail    func(call int) error
	raw     func(input fillInput) string
	used    []string // plugin names called
}

func (f *fixtureFiller) call(ctx context.Context, installed plugin.InstalledPlugin, raw json.RawMessage) (json.RawMessage, error) {
	var input fillInput
	if err := json.Unmarshal(raw, &input); err != nil {
		return nil, err
	}
	f.mu.Lock()
	f.calls = append(f.calls, input)
	f.used = append(f.used, installed.Name)
	n, during, fail, custom := len(f.calls), f.during, f.fail, f.raw
	f.mu.Unlock()
	if during != nil {
		during(n, input)
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if fail != nil {
		if err := fail(n); err != nil {
			return nil, err
		}
	}
	if custom != nil {
		return json.RawMessage(custom(input)), nil
	}
	var parts []string
	for _, file := range input.Files {
		result := f.result(filepath.Base(filepath.Dir(file.Path)))
		if result == "nothing" { // A real project with nothing in it yet.
			parts = append(parts, fmt.Sprintf(`{"id":%d,"result":"read","cells":{"tempo_varies":false,"track_count":0,`+
				`"track_names":{"items":[],"left_out":0},"markers":{"items":[],"left_out":0}}}`, file.ID))
			continue
		}
		if result != "read" {
			parts = append(parts, fmt.Sprintf(`{"id":%d,"result":%q}`, file.ID, result))
			continue
		}
		parts = append(parts, fmt.Sprintf(`{"id":%d,"result":"read","cells":{"tempo_bpm":120.04,"tempo_varies":true,"length_seconds":60.5,"track_count":4,`+
			`"track_names":{"items":["Kick","  Bass "],"left_out":1},"markers":{"items":[{"text":"Chorus","at":10,"end":20}],"left_out":0}}}`, file.ID))
	}
	return json.RawMessage(`{"schema_version":1,"files":[` + strings.Join(parts, ",") + `]}`), nil
}

func (f *fixtureFiller) result(folder string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	results := f.results[folder]
	if len(results) == 0 {
		return "read"
	}
	if len(results) > 1 {
		f.results[folder] = results[1:]
	}
	return results[0]
}

func (f *fixtureFiller) folders() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var folders []string
	for _, call := range f.calls {
		for _, file := range call.Files {
			folders = append(folders, filepath.Base(filepath.Dir(file.Path)))
		}
	}
	return folders
}

type fillFixture struct {
	r         *Roots
	scope     Scope
	root      Root
	file      workspace.Store
	tree      musicTree
	chat      *fakeAssistantChat
	filler    *fixtureFiller
	runner    *FillRunner
	sheet     *homesheet.Declaration
	assistant string
	model     bool
	skill     string
	skills    []string
	ended     chan FillRequest
}

// newFillFixture is a Home with a sheet, a names consent, a fixture filler and
// n listed songs.
func newFillFixture(t *testing.T, n int) *fillFixture {
	t.Helper()
	r, scope, file, tree, root := connectedMusicRoot(t)
	// Up to a hundred song folders, walked under the race detector on a busy
	// CI runner, can outlast the three seconds a person waits for a scan; the
	// scan then stops early and the fill sees fewer rows than were written.
	r.scanBudget = time.Minute
	for _, dir := range []string{tree.single, tree.alternate} {
		if err := os.RemoveAll(dir); err != nil {
			t.Fatal(err)
		}
	}
	saved := time.Date(2026, time.September, 1, 10, 0, 0, 0, time.UTC)
	for i := range n {
		writeRow(t, tree, fmt.Sprintf("Row %03d", i), saved.Add(-time.Duration(i)*time.Minute))
	}
	grantNames(t, file, scope)
	f := &fillFixture{r: r, scope: scope, root: root, file: file, tree: tree, chat: &fakeAssistantChat{}, filler: &fixtureFiller{results: map[string][]string{}},
		sheet: fixtureSheet(), model: true, skill: "Read the files.", skills: []string{"fill-skill"}, ended: make(chan FillRequest, 8)}
	f.install(fillerPlugin(reviewedPluginID(t), scope, f.sheet.IDs(), "reaper"))
	f.runner = NewFillRunner(r, FillHost{
		Sheet: func(Scope) *homesheet.Declaration { return f.sheet },
		Team: func(Scope) (FillTeam, bool) {
			return FillTeam{PluginID: reviewedPluginID(t), BlueprintID: "blueprint", Label: "App Assistant", Skills: f.skills}, true
		},
		Assistant: func(string, FillTeam) (string, string) {
			if f.assistant != "" {
				return "", f.assistant
			}
			return "App Assistant", ""
		},
		Model: func(context.Context, string, string) (ManagerChat, string, error) {
			if !f.model {
				return nil, "", errors.New("no model")
			}
			return f.chat.chat, "test-model", nil
		},
		Skill: func(string, string) (string, bool) { return f.skill, f.skill != "" },
		Call:  f.filler.call,
	})
	f.runner.Ended = func(_ Scope, request FillRequest) { f.ended <- request }
	scanRoot(t, r, scope, root.ID, "first-scan")
	return f
}

func writeRow(t *testing.T, tree musicTree, name string, saved time.Time) {
	t.Helper()
	dir := filepath.Join(tree.root, name)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	writeSongProject(t, filepath.Join(dir, "Song.rpp"), rppProject("92", nil, nil), saved)
}

func (f *fillFixture) install(plugins ...plugin.InstalledPlugin) {
	f.r.library.WithInstalledPlugins(installedList(plugins))
}

func (f *fillFixture) doc(t *testing.T) Document {
	t.Helper()
	doc, err := f.r.library.Read(f.scope)
	if err != nil {
		t.Fatal(err)
	}
	return doc
}

// row is the entry ID of a listed folder.
func (f *fillFixture) row(t *testing.T, folder string) string {
	t.Helper()
	entry, _, ok := observationAt(f.doc(t), f.root.ID, folder)
	if !ok {
		t.Fatalf("no row %q", folder)
	}
	return entry.ID
}

func (f *fillFixture) facts(t *testing.T, folder string) *ObservedFacts {
	t.Helper()
	return factsAt(t, f.r, f.scope, f.root.ID, folder)
}

func (f *fillFixture) stored(t *testing.T) int { return storedFacts(t, f.file, f.scope) }

func fills(row string) *llm.ChatResponse {
	arguments := "{}"
	if row != "" {
		arguments = `{"row":"` + row + `"}`
	}
	return &llm.ChatResponse{ToolCalls: []llm.ToolCall{{ID: "c1", Name: FillToolName, Arguments: arguments}}, Usage: llm.Usage{TotalTokens: 600}}
}

func (f *fillFixture) ask(t *testing.T, ask FillAsk) FillRequest {
	t.Helper()
	if ask.RequestKey == "" {
		ask.RequestKey = "key-" + newID()
	}
	if ask.StartedBy == "" {
		ask.StartedBy = FillByOwner
	}
	request, err := f.runner.RequestAndWait(context.Background(), f.scope, ask)
	if err != nil {
		t.Fatal(err)
	}
	return request
}

// runs asks for every row with a model that calls the tool once.
func (f *fillFixture) runs(t *testing.T) FillRequest {
	t.Helper()
	f.chat.responses = append(f.chat.responses, fills(""))
	return f.ask(t, FillAsk{})
}

func TestFill_OneModelCallFillsEveryRowAndTheRunNeverSeesANameAPathOrAValue(t *testing.T) {
	f := newFillFixture(t, 20)
	request := f.runs(t)
	if request.State != FillCompleted || request.Reason != "" || request.Counts != (FillCounts{Filled: 20}) || request.Rows != 20 ||
		request.FillerName != "App Assistant" || request.StartedAt == nil || request.EndedAt == nil || len(request.FailedRows) != 0 ||
		!reflect.DeepEqual(request.Columns, f.sheet.IDs()) {
		t.Fatalf("receipt = %+v", request)
	}
	if stored := f.doc(t).FillRequests; len(stored) != 1 || stored[0].ID != request.ID || stored[0].State != FillCompleted {
		t.Fatalf("stored receipts = %+v", stored)
	}
	// The saved shape and its rounding are today's.
	facts := f.facts(t, "Row 003")
	if facts == nil || facts.SongFacts != (SongFacts{TempoBPM: 120, TempoVaries: true, LengthSeconds: 60.5, TrackCount: 4}) ||
		!reflect.DeepEqual(facts.Names, &SongNames{Tracks: []string{"Kick", "Bass"}, TracksLeftOut: 1,
			Markers: []SongMarker{{Name: "Chorus", At: 10, End: 20}}}) || facts.ReadFrom.File != "Song.rpp" {
		t.Fatalf("saved facts = %+v names %+v", facts, facts.Names)
	}
	if len(f.chat.requests) != 1 {
		t.Fatalf("a clean fill made %d model calls", len(f.chat.requests))
	}
	// Eight files a call at most, newest first, one call after another.
	if len(f.filler.calls) != 3 || len(f.filler.calls[0].Files) != 8 || f.filler.folders()[0] != "Row 000" || f.filler.folders()[19] != "Row 019" ||
		f.filler.calls[0].MaxFileBytes != maxSongFileBytes {
		t.Fatalf("calls = %d %v", len(f.filler.calls), f.filler.folders())
	}
	call := f.chat.requests[0]
	text := call.SystemPrompt + call.Messages[0].Content
	if len(call.Tools) != 1 || call.Tools[0].Name != FillToolName || call.MaxTokens != 256 || !strings.Contains(text, "Read the files.") {
		t.Fatalf("request = %+v", call)
	}
	for _, leaked := range []string{"Row 0", "Song.rpp", f.tree.root, "Kick", "120"} {
		if strings.Contains(text, leaked) {
			t.Fatalf("the run was given %q", leaked)
		}
	}
	// The receipt holds no name, path or value either.
	encoded, _ := json.Marshal(f.doc(t).FillRequests)
	for _, leaked := range []string{"Row 0", "Song.rpp", f.tree.root, "Kick", "Chorus"} {
		if strings.Contains(string(encoded), leaked) {
			t.Fatalf("the receipt holds %q", leaked)
		}
	}
	// Nothing is wanted again, and asking leaves no second receipt.
	if again := f.ask(t, FillAsk{}); again.State != FillCompleted || again.ID != "" || len(f.doc(t).FillRequests) != 1 || len(f.filler.calls) != 3 {
		t.Fatalf("asked again: %+v", again)
	}
}

// A clean run is one model call of one size, however many rows there are.
func TestFill_AFileWithNothingInItIsReadAndCountedAsEmpty(t *testing.T) {
	f := newFillFixture(t, 3)
	f.filler.results = map[string][]string{"Row 001": {"nothing"}, "Row 002": {"nothing"}}
	request := f.runs(t)
	if request.State != FillCompleted || request.Counts != (FillCounts{Filled: 3, Empty: 2}) || len(request.FailedRows) != 0 {
		t.Fatalf("receipt = %+v", request)
	}
	if stored := f.doc(t).FillRequests; len(stored) != 1 || stored[0].Counts != request.Counts {
		t.Fatalf("stored receipt = %+v", stored)
	}
	// It is read, so it is not wanted again, and nothing of it is retried.
	if facts := f.facts(t, "Row 001"); facts == nil || !facts.empty() || facts.Names == nil || !facts.Names.empty() || facts.NotRead != "" {
		t.Fatalf("saved facts = %+v", facts)
	}
	if status := f.runner.Status(f.scope); status.Unfilled != 0 || len(f.chat.requests) != 1 {
		t.Fatalf("status = %+v after %d model calls", status, len(f.chat.requests))
	}
	songs, err := f.r.library.LearnedSongsInRoot(f.scope, f.root.ID)
	if err != nil {
		t.Fatal(err)
	}
	empty := 0
	for _, song := range songs {
		if song.Empty() {
			empty++
		}
	}
	// The fixture folder's other songs are of formats nothing reads: never empty.
	if len(songs) <= 3 || empty != 2 {
		t.Fatalf("%d of %d songs are empty", empty, len(songs))
	}
	bad := request
	bad.Counts = FillCounts{Filled: 1, Empty: 2}
	if bad.valid() {
		t.Fatal("more empty rows than rows read")
	}
}

func TestFill_CostsTheSameModelWorkAtSixAndFiveHundredRows(t *testing.T) {
	requests := func(n int) []llm.ChatRequest {
		f := newFillFixture(t, n)
		if request := f.runs(t); request.Counts.Filled != n {
			t.Fatalf("%d rows: %+v", n, request)
		}
		return f.chat.requests
	}
	count := regexp.MustCompile(`Rows: \d+`)
	six, many := requests(6), requests(100)
	for _, set := range [][]llm.ChatRequest{six, many} {
		for i := range set {
			set[i].Messages[0].Content = count.ReplaceAllString(set[i].Messages[0].Content, "Rows: N")
		}
	}
	if len(six) != 1 || !reflect.DeepEqual(six, many) {
		t.Fatalf("requests differ: %d vs %d", len(six), len(many))
	}
	// And the prompt and the tool's answer are the same size at 500 rows, even
	// when every row failed (rows built here: a listing of 500 is slow to make).
	size := func(n int) (prompt, answer int) {
		f := newFillFixture(t, 1)
		job := &fillJob{runner: f.runner, scope: f.scope, plan: fillPlan{sheet: f.sheet, columns: f.sheet.IDs(), skill: "Read."}, status: map[string]string{}}
		for i := range n {
			id := fmt.Sprintf("row-%04d", i)
			job.plan.rows = append(job.plan.rows, fillRow{EntryID: id})
			job.status[id] = RowFailed
		}
		system, user := job.prompt()
		encoded, err := json.Marshal(job.failures())
		if err != nil {
			t.Fatal(err)
		}
		return len(system) + len(user), len(encoded)
	}
	smallPrompt, _ := size(6)
	twenty, twentyAnswer := size(20)
	large, largeAnswer := size(500)
	if large-smallPrompt > len("500") || twenty-smallPrompt > len("20") || largeAnswer != twentyAnswer {
		t.Fatalf("sizes: prompts %d %d %d, answers %d %d", smallPrompt, twenty, large, twentyAnswer, largeAnswer)
	}
}

func TestFill_ABadFileOrAFailedCallDoesNotStopTheOthers(t *testing.T) {
	f := newFillFixture(t, 20)
	f.filler.results["Row 001"] = []string{"unreadable"}
	f.filler.results["Row 002"] = []string{"too_large"}
	f.filler.results["Row 003"] = []string{"failed", "read"}
	f.filler.results["Row 004"] = []string{"failed"}
	f.filler.fail = func(call int) error { // the second batch's call fails once
		if call == 2 {
			return errors.New("service exited")
		}
		return nil
	}
	second := f.row(t, "Row 008")
	f.chat.responses = []*llm.ChatResponse{fills(""), fills(f.row(t, "Row 003")), fills(f.row(t, "Row 004")), fills(f.row(t, "Row 004")),
		fills(f.row(t, "Row 004")), fills(second), {Content: "done"}}
	request := f.ask(t, FillAsk{})
	if request.State != FillCompleted || request.Counts != (FillCounts{Filled: 10, TooLarge: 1, Unreadable: 1, Failed: 8}) {
		t.Fatalf("receipt = %+v", request)
	}
	if f.facts(t, "Row 003") == nil || f.facts(t, "Row 008") == nil || f.facts(t, "Row 019") == nil || f.facts(t, "Row 004") != nil || f.facts(t, "Row 009") != nil {
		t.Fatal("the wrong rows were filled")
	}
	if facts := f.facts(t, "Row 001"); facts == nil || facts.NotRead != NotReadUnreadable {
		t.Fatalf("a damaged file is recorded as %+v", facts)
	}
	// Row 004 was tried three times in all: the fourth was refused.
	tried := 0
	for _, folder := range f.filler.folders() {
		if folder == "Row 004" {
			tried++
		}
	}
	if tried != 3 {
		t.Fatalf("Row 004 was tried %d times", tried)
	}
	// A retry's answer is that row and the counts, never the list again.
	if got := lastToolResult(f.chat.requests, 2); !strings.HasPrefix(got, `{"row":"`+f.row(t, "Row 003")+`","result":"filled","filled":`) || strings.Contains(got, "failed_rows") {
		t.Fatalf("a retry was answered %q", got)
	}
	if got := lastToolResult(f.chat.requests, 3); !strings.Contains(got, `"result":"failed"`) {
		t.Fatalf("a failed retry was answered %q", got)
	}
	if !strings.Contains(lastToolResult(f.chat.requests, 5), "already tried") {
		t.Fatalf("the fourth try was answered %q", lastToolResult(f.chat.requests, 5))
	}
	// Failed rows a retry may help come first, by ID.
	if len(request.FailedRows) == 0 || request.FailedRows[0].Reason != RowFailed || request.FailedRows[0].Row != f.row(t, "Row 004") {
		t.Fatalf("failed rows = %+v", request.FailedRows)
	}
	// Only the failed rows need a fill now: not the damaged or the too large one.
	if status := f.runner.Status(f.scope); status == nil || status.Reason != "" || status.Unfilled != request.Counts.Failed || status.Request.ID != request.ID {
		t.Fatalf("status = %+v", status)
	}
}

// lastToolResult is the tool result the model was given before its nth call.
func lastToolResult(requests []llm.ChatRequest, n int) string {
	if n >= len(requests) {
		return ""
	}
	messages := requests[n].Messages
	return messages[len(messages)-1].Content
}

func TestFill_TheToolRefusesWhatTheRunDidNotIssue(t *testing.T) {
	f := newFillFixture(t, 2)
	f.filler.results["Row 001"] = []string{"failed"}
	answers := []string{}
	job := func(call llm.ToolCall) *llm.ChatResponse { return &llm.ChatResponse{ToolCalls: []llm.ToolCall{call}} }
	f.chat.responses = []*llm.ChatResponse{
		job(llm.ToolCall{ID: "a", Name: "read_listed_songs", Arguments: "{}"}),
		job(llm.ToolCall{ID: "b", Name: FillToolName, Arguments: `{"path":"/etc/passwd"}`}),
		fills(""),
		fills(f.row(t, "Row 000")),
		fills("made-up"),
		fills(""),
		fills(""),
	}
	request := f.ask(t, FillAsk{})
	for i := 1; i < len(f.chat.requests); i++ {
		answers = append(answers, lastToolResult(f.chat.requests, i))
	}
	want := []string{"not available", "give no argument", `"failed_rows":[{"row":`, "did not fail", "not a row of this fill", `"failed":1`, "already tried"}
	for i, part := range want {
		if i < len(answers) && !strings.Contains(answers[i], part) {
			t.Errorf("answer %d = %q, want %q", i, answers[i], part)
		}
	}
	if len(answers) < 6 || request.State != FillCompleted || request.Counts != (FillCounts{Filled: 1, Failed: 1}) {
		t.Fatalf("answers %d receipt %+v", len(answers), request)
	}
	for _, answer := range answers {
		if strings.Contains(answer, "Row 0") || strings.Contains(answer, "Song.rpp") {
			t.Fatalf("a tool result names a file: %q", answer)
		}
	}
}

func TestFill_DetailsSwitchedOffCancelsAndKeepsNothingOfTheCallInFlight(t *testing.T) {
	for name, off := range map[string]func(f *fillFixture){
		"consent revoked":  func(f *fillFixture) { switchSongDetailsOff(t, f.file, f.scope) },
		"stopped mid-call": func(f *fillFixture) { f.runner.Stop(f.scope.HomeID) },
	} {
		t.Run(name, func(t *testing.T) {
			f := newFillFixture(t, 80)
			f.filler.during = func(call int, _ fillInput) {
				if call == 9 { // 64 rows are saved, then 8 more are in flight
					off(f)
				}
			}
			request := f.runs(t)
			if request.State != FillCanceled || request.Reason != FillDetailsOff || request.Counts != (FillCounts{Filled: 64, Left: 16}) {
				t.Fatalf("receipt = %+v", request)
			}
			if len(f.filler.calls) != 9 || f.stored(t) != 64 {
				t.Fatalf("calls %d, stored %d", len(f.filler.calls), f.stored(t))
			}
		})
	}
	// Switched off before: refused, with no receipt and no call.
	f := newFillFixture(t, 1)
	switchSongDetailsOff(t, f.file, f.scope)
	if _, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByManager, RequestKey: "k"}); !errors.Is(err, ErrFillRefused) ||
		len(f.doc(t).FillRequests) != 0 || len(f.filler.calls) != 0 {
		t.Fatalf("a request without the consent: %v", err)
	}
	if f.runner.Status(f.scope) != nil {
		t.Fatal("a status was given without the consent")
	}
}

func TestFill_RevokedCallCannotBecomeCurrentOrSaveItsLateValues(t *testing.T) {
	f := newFillFixture(t, 7)
	// The grants and receipts must stay distinct even at a single clock tick.
	now := time.Now().UTC()
	f.r.library.now = func() time.Time { return now }
	entered := make(chan context.Context, 1)
	release := make(chan struct{})
	resume := sync.OnceFunc(func() { close(release) })
	defer resume()
	f.runner.host.Call = func(ctx context.Context, installed plugin.InstalledPlugin, raw json.RawMessage) (json.RawMessage, error) {
		// Hold a successful plugin response, even if its context is canceled.
		result, err := f.filler.call(ctx, installed, raw)
		entered <- ctx
		<-release
		return result, err
	}
	f.chat.responses = []*llm.ChatResponse{fills("")}
	old, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByOwner, RequestKey: "old"})
	if err != nil {
		t.Fatal(err)
	}
	var call context.Context
	select {
	case call = <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("old request did not reach the plugin")
	}
	if _, err := f.r.library.SetSongDetails(f.scope, false, false); err != nil {
		t.Fatal(err)
	}
	f.runner.Stop(f.scope.HomeID) // The off-switch hook, not just a visibility change.
	select {
	case <-call.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("the off switch did not cancel the call")
	}
	if _, err := f.r.library.SetSongDetails(f.scope, true, true); err != nil {
		t.Fatal(err)
	}
	waiting := func() {
		t.Helper()
		if status := f.runner.Status(f.scope); status == nil || *status != (FillStatus{Unfilled: 7}) {
			t.Fatalf("status = %+v", status)
		}
		if glance := f.runner.Glance(f.scope); glance != (FillGlance{State: GlanceWaiting, Rows: 7}) {
			t.Fatalf("glance = %+v", glance)
		}
	}
	waiting()
	// Hidden is not gone: a different key must not spawn a competing job.
	also, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByOwner, RequestKey: "new"})
	if err != nil || also.ID != old.ID {
		t.Fatalf("overlapping request = %+v, %v", also, err)
	}
	resume()
	select {
	case <-f.ended:
	case <-time.After(5 * time.Second):
		t.Fatal("the released call did not finish")
	}
	waiting()
	if stored := f.doc(t).FillRequests; len(stored) != 1 || stored[0].ID != old.ID || stored[0].State != FillCanceled ||
		stored[0].Reason != FillDetailsOff || stored[0].Counts != (FillCounts{Left: 7}) || f.stored(t) != 0 || len(f.chat.requests) != 1 {
		t.Fatalf("expected one canceled receipt and no late facts: %+v", stored)
	}
	f.runner.host.Call = f.filler.call
	f.chat.responses = append(f.chat.responses, fills(""))
	fresh := f.ask(t, FillAsk{RequestKey: "new", Progress: func(FillProgress) {
		if got := f.runner.Glance(f.scope); got != (FillGlance{State: GlanceRunning, Rows: 7}) {
			t.Errorf("fresh progress = %+v", got)
		}
	}})
	status := f.runner.Status(f.scope)
	if fresh.ID == old.ID || fresh.State != FillCompleted || fresh.Counts.Filled != 7 || status == nil ||
		status.Request == nil || status.Request.ID != fresh.ID || status.Unfilled != 0 || f.stored(t) != 7 {
		t.Fatalf("fresh receipt = %+v, status = %+v", fresh, status)
	}
}

func TestFill_ConsentChangingDuringPreflightRefusesTheStaleClaim(t *testing.T) {
	f := newFillFixture(t, 1)
	model := f.runner.host.Model
	f.runner.host.Model = func(ctx context.Context, home, name string) (ManagerChat, string, error) {
		for _, enabled := range []bool{false, true} {
			if _, err := f.r.library.SetSongDetails(f.scope, enabled, enabled); err != nil {
				t.Fatal(err)
			}
		}
		return model(ctx, home, name)
	}
	_, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByOwner, RequestKey: "surveyed-before"})
	if !errors.Is(err, ErrUnavailable) || len(f.doc(t).FillRequests) != 0 {
		t.Fatalf("stale claim: %v", err)
	}
}

func TestFill_NeedsTheOwnerSaysWhyOnce(t *testing.T) {
	for reason, set := range map[string]func(f *fillFixture){
		FillNoModel:          func(f *fillFixture) { f.model = false },
		FillNoAssistant:      func(f *fillFixture) { f.assistant = FillNoAssistant },
		FillAssistantMissing: func(f *fillFixture) { f.assistant = FillAssistantMissing },
		FillPackageUpdate:    func(f *fillFixture) { f.sheet = nil },
		FillPluginUpdate:     func(f *fillFixture) { f.install(plugin.InstalledPlugin{Name: reviewedPluginID(t), Enabled: true}) },
		"plugin_update role": func(f *fillFixture) { f.skills = []string{"another"} },
		"plugin_update text": func(f *fillFixture) { f.skill = "" },
	} {
		t.Run(reason, func(t *testing.T) {
			f := newFillFixture(t, 2)
			set(f)
			request := f.runs(t)
			reason = strings.Fields(reason)[0]
			if request.State != FillNeedsOwner || request.Reason != reason || request.EndedAt == nil || !request.Ended() {
				t.Fatalf("receipt = %+v", request)
			}
			// The Home shows it, and what to update when that is the action.
			status := f.runner.Status(f.scope)
			if status == nil || status.Request == nil || status.Request.Reason != reason ||
				(status.Update != "") != (reason == FillPluginUpdate || reason == FillPackageUpdate) {
				t.Fatalf("status = %+v", status)
			}
			if len(f.filler.calls) != 0 || len(f.chat.requests) != 0 || f.stored(t) != 0 || len(f.doc(t).FillRequests) != 1 {
				t.Fatal("something was read, or the model was called")
			}
		})
	}
}

// A Home whose package is behind is told which one, by its reviewed name; a
// package that is not on the list has none to show.
func TestFill_APackageToUpdateIsNamedAsItsOwnListNamesIt(t *testing.T) {
	f := newFillFixture(t, 1)
	providers := reviewedintegration.HomeProviders()
	if len(providers) == 0 {
		t.Fatal("no reviewed Home package")
	}
	for _, provider := range providers {
		scope := f.scope
		scope.ProviderID = provider.PluginID
		if got := f.runner.updateName(scope, FillPackageUpdate); got == "" || got != provider.DisplayName {
			t.Errorf("%s is named %q", provider.PluginID, got)
		}
	}
	unlisted := f.scope
	unlisted.ProviderID = "someone-elses-package"
	if got := f.runner.updateName(unlisted, FillPackageUpdate); got != "" {
		t.Errorf("an unlisted package is named %q", got)
	}
}

func TestFill_OnlyAReviewedPluginsFillerForThisHomeIsCalled(t *testing.T) {
	f := newFillFixture(t, 1)
	elsewhere := fillerPlugin(reviewedPluginID(t), f.scope, f.sheet.IDs(), "reaper")
	elsewhere.WorkspaceSurfaces.SheetFill.Home.ProgramID = "another-program"
	newer := fillerPlugin(reviewedPluginID(t), f.scope, f.sheet.IDs(), "reaper")
	newer.WorkspaceSurfaces.SheetFill.Home.SheetSchemaVersion = 2
	disabled := fillerPlugin(reviewedPluginID(t), f.scope, f.sheet.IDs(), "reaper")
	disabled.Enabled = false
	old := readerPlugin(reviewedPluginID(t), true, 262144, "reaper")
	for name, test := range map[string]struct {
		installed plugin.InstalledPlugin
		reason    string // "" : the hand-off does not reach this Home at all
	}{
		"unreviewed":     {fillerPlugin("someone-elses-plugin", f.scope, f.sheet.IDs(), "reaper"), ""},
		"another Home":   {elsewhere, ""},
		"disabled":       {disabled, ""},
		"an old reader":  {old, FillPluginUpdate},
		"another sheet":  {newer, FillPackageUpdate},
		"unknown column": {fillerPlugin(reviewedPluginID(t), f.scope, []string{"not_a_column"}, "reaper"), FillPluginUpdate},
	} {
		f.install(test.installed)
		if got := fillersFrom([]plugin.InstalledPlugin{test.installed}, f.scope, f.sheet); len(got) != 0 {
			t.Errorf("%s: a filler was chosen", name)
		}
		request, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByOwner, RequestKey: "ask " + name})
		if test.reason == "" && (!errors.Is(err, ErrFillRefused) || f.runner.Offered(f.scope) || f.runner.Status(f.scope) != nil) {
			t.Errorf("%s: %+v, %v", name, request, err)
		}
		if test.reason != "" && (err != nil || request.Reason != test.reason || !f.runner.Offered(f.scope)) {
			t.Errorf("%s: %+v, %v", name, request, err)
		}
	}
	if len(f.filler.calls) != 0 {
		t.Fatal("a filler was called")
	}
	// A Home with no sheet, and no filler that names it: nothing at all.
	f.sheet = nil
	f.install(elsewhere)
	if f.runner.Offered(f.scope) || f.runner.Status(f.scope) != nil {
		t.Fatal("a Home the hand-off does not reach has a status")
	}
}

func TestFill_OneFillAHomeAndAKeyAnswersWithTheRequestItMade(t *testing.T) {
	f := newFillFixture(t, 2)
	release, inside := make(chan struct{}), make(chan struct{})
	f.filler.during = func(call int, _ fillInput) {
		if call == 1 {
			close(inside)
			<-release
		}
	}
	f.chat.responses = []*llm.ChatResponse{fills("")}
	first, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByManager, StarterName: "Manager", RequestKey: "one"})
	if err != nil || first.State != FillSubmitted || first.Rows != 2 || first.StarterName != "Manager" {
		t.Fatalf("first = %+v, %v", first, err)
	}
	<-inside
	second, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByOwner, RequestKey: "two"})
	if err != nil || second.ID != first.ID || second.State != FillWorking {
		t.Fatalf("a request while one works = %+v, %v", second, err)
	}
	if status := f.runner.Status(f.scope); status.Request.State != FillWorking || status.Unfilled != 2 {
		t.Fatalf("status while one works = %+v", status)
	}
	// A caller that waits gets the working one's end.
	waited := make(chan FillRequest, 1)
	go func() {
		request, waitErr := f.runner.RequestAndWait(context.Background(), f.scope, FillAsk{StartedBy: FillByOwner, RequestKey: "three"})
		if waitErr != nil {
			t.Error(waitErr)
		}
		waited <- request
	}()
	replayed, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByManager, RequestKey: "one"})
	if err != nil || replayed.ID != first.ID {
		t.Fatalf("replayed while working = %+v, %v", replayed, err)
	}
	close(release)
	ended := <-f.ended
	if ended.ID != first.ID || ended.State != FillCompleted || ended.Counts.Filled != 2 || len(f.doc(t).FillRequests) != 1 {
		t.Fatalf("ended = %+v", ended)
	}
	if request := <-waited; request.State != FillCompleted || (request.ID != first.ID && request.ID != "") {
		t.Fatalf("waited = %+v", request)
	}
	// The key still answers with it, and nothing runs again.
	replayed, err = f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByManager, RequestKey: "one"})
	if err != nil || replayed.ID != first.ID || replayed.State != FillCompleted || len(f.filler.calls) != 1 {
		t.Fatalf("replayed = %+v, %v", replayed, err)
	}
	// The same key for something else is a conflict, when there is work to do.
	writeRow(t, f.tree, "Row new", time.Date(2026, time.September, 2, 10, 0, 0, 0, time.UTC))
	scanRoot(t, f.r, f.scope, f.root.ID, "second-scan")
	if _, err = f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByManager, RequestKey: "one", Columns: []string{columnTempo}}); !errors.Is(err, ErrConflict) {
		t.Fatalf("a reused key = %v", err)
	}
}

func TestFill_ARestartIsShownThenSweptAndNeverRerun(t *testing.T) {
	f := newFillFixture(t, 3)
	left := FillRequest{SchemaVersion: 1, ID: "left", RequestKey: "left", Boot: "another-process", StartedBy: FillByManager, Rows: 3,
		State: FillSubmitted, CreatedAt: f.r.library.now().UTC()}
	if _, created, err := f.r.library.claimFill(f.scope, left, "digest", fixtureGrant(t, f.r, f.scope)); err != nil || !created {
		t.Fatal(err)
	}
	if err := f.r.library.startFill(f.scope, "left"); err != nil {
		t.Fatal(err)
	}
	if shown := f.doc(t).FillRequests[0].presented(f.runner.boot, time.Now().UTC()); shown.State != FillStopped || shown.Reason != FillRestarted || shown.Counts.Left != 3 {
		t.Fatalf("shown = %+v", shown)
	}
	if closed := f.runner.Sweep(); closed != 1 {
		t.Fatalf("swept %d", closed)
	}
	if stored := f.doc(t).FillRequests[0]; stored.State != FillStopped || stored.Reason != FillRestarted || len(f.filler.calls) != 0 {
		t.Fatalf("stored = %+v", stored)
	}
	// It does not hold the Home: the next request runs.
	if request := f.runs(t); request.Counts.Filled != 3 {
		t.Fatalf("after a restart: %+v", request)
	}
}

func TestFill_LeftOutCandidatesAreNotFilled(t *testing.T) {
	f := newFillFixture(t, 3)
	saved := suggestReading(t, f.r, f.scope, f.root, "suggest", leaveOut("Row 001", "template"))
	confirmAll(t, f.r, f.scope, f.root, saved, "confirm")
	request := f.runs(t)
	if request.Rows != 2 || request.Counts.Filled != 2 || slices.Contains(f.filler.folders(), "Row 001") {
		t.Fatalf("receipt = %+v, called for %v", request, f.filler.folders())
	}
	if _, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByManager, RequestKey: "k", Rows: []string{f.leftOutID(t, "Row 001")}}); !errors.Is(err, ErrFillRefused) {
		t.Fatalf("a left-out row was asked for: %v", err)
	}
}

func (f *fillFixture) leftOutID(t *testing.T, folder string) string {
	t.Helper()
	for _, entry := range f.doc(t).Entries {
		for _, observed := range entry.Observations {
			if observed.RelativeFolder == folder {
				return entry.ID
			}
		}
	}
	t.Fatalf("no entry at %q", folder)
	return ""
}

func TestFill_AConsentForNumbersAsksForAndKeepsNoNames(t *testing.T) {
	f := newFillFixture(t, 1)
	if err := f.file.Update(f.scope.HomeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.SongDetailsConsent = nil
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	grantNumbers(t, f.file, f.scope)
	if request := f.runs(t); request.Counts.Filled != 1 || slices.Contains(request.Columns, columnNames) {
		t.Fatalf("receipt = %+v", request)
	}
	if slices.Contains(f.filler.calls[0].Columns, columnNames) || slices.Contains(f.filler.calls[0].Columns, columnMarkers) {
		t.Fatalf("a names column was asked for: %v", f.filler.calls[0].Columns)
	}
	// The fixture returned names anyway: they are dropped.
	if facts := f.facts(t, "Row 000"); facts == nil || facts.TempoBPM != 120 || facts.Names != nil {
		t.Fatalf("saved = %+v", facts)
	}
	for _, ask := range []FillAsk{{Columns: []string{columnNames}}, {Columns: []string{"not_a_column"}}, {Rows: []string{"not-a-row"}}} {
		ask.StartedBy, ask.RequestKey = FillByManager, "refused"
		if _, err := f.runner.Request(context.Background(), f.scope, ask); !errors.Is(err, ErrFillRefused) {
			t.Fatalf("%+v: %v", ask, err)
		}
	}
	// The consent widens: the same unchanged file is read once more, for names.
	grantNames(t, f.file, f.scope)
	f.chat.responses = []*llm.ChatResponse{fills("")}
	if request := f.ask(t, FillAsk{Columns: []string{columnMarkers}}); request.Counts.Filled != 1 || f.facts(t, "Row 000").Names == nil {
		t.Fatalf("widened = %+v", request)
	}
}

func TestFill_AFillerOfSomeColumnsNeverBlanksTheOthers(t *testing.T) {
	f := newFillFixture(t, 1)
	// Saved under numbers first, then a plugin that fills only length and names.
	if err := f.file.Update(f.scope.HomeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.SongDetailsConsent = nil
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	grantNumbers(t, f.file, f.scope)
	f.runs(t)
	grantNames(t, f.file, f.scope)
	f.install(fillerPlugin(reviewedPluginID(t), f.scope, []string{columnLength, columnNames}, "reaper"))
	f.filler.raw = func(input fillInput) string {
		return `{"schema_version":1,"files":[{"id":0,"result":"read","cells":{"length_seconds":99,"track_names":{"items":["Vocal"],"left_out":0}}}]}`
	}
	if request := f.runs(t); request.Counts.Filled != 1 || !reflect.DeepEqual(request.Columns, []string{columnLength, columnNames}) {
		t.Fatalf("receipt = %+v", request)
	}
	facts := f.facts(t, "Row 000")
	if facts.SongFacts != (SongFacts{TempoBPM: 120, TempoVaries: true, LengthSeconds: 99, TrackCount: 4}) || !reflect.DeepEqual(facts.Names.Tracks, []string{"Vocal"}) {
		t.Fatalf("saved = %+v names %+v", facts.SongFacts, facts.Names)
	}
	// A filler with no names column does not leave a row wanted for ever.
	f.install(fillerPlugin(reviewedPluginID(t), f.scope, []string{columnTempo}, "reaper"))
	if status := f.runner.Status(f.scope); status == nil || status.Unfilled != 0 {
		t.Fatalf("status = %+v", status)
	}
}

func TestFill_AFileThatChangesIsNotKept(t *testing.T) {
	f := newFillFixture(t, 3)
	// Before the call the folder no longer holds what the listing saw.
	writeRow(t, f.tree, "Row 001", time.Date(2026, time.September, 5, 10, 0, 0, 0, time.UTC))
	// During the call a file is replaced.
	f.filler.during = func(call int, _ fillInput) {
		path := filepath.Join(f.tree.root, "Row 002", "Song.rpp")
		if err := os.Remove(path); err != nil {
			t.Error(err)
		}
		writeRow(t, f.tree, "Row 002", time.Date(2026, time.September, 1, 9, 58, 0, 0, time.UTC))
	}
	request := f.runs(t)
	if request.State != FillCompleted || request.Counts != (FillCounts{Filled: 1, Changed: 2}) {
		t.Fatalf("receipt = %+v", request)
	}
	if slices.Contains(f.filler.folders(), "Row 001") || f.facts(t, "Row 002") != nil || f.facts(t, "Row 000") == nil {
		t.Fatal("a changed file was read or kept")
	}
	// A folder that went away is not called for.
	g := newFillFixture(t, 1)
	if err := os.RemoveAll(filepath.Join(g.tree.root, "Row 000")); err != nil {
		t.Fatal(err)
	}
	if request := g.runs(t); request.Counts != (FillCounts{Changed: 1}) || len(g.filler.calls) != 0 {
		t.Fatalf("a folder that went away = %+v", request)
	}
	// Nor is what was read kept when a listing moves on before it is saved.
	g = newFillFixture(t, 2)
	g.chat.responses = []*llm.ChatResponse{fills("")}
	request = g.ask(t, FillAsk{Progress: func(FillProgress) {
		writeRow(t, g.tree, "Row 001", time.Date(2026, time.September, 9, 10, 0, 0, 0, time.UTC))
		scanRoot(t, g.r, g.scope, g.root.ID, "moved-on")
	}})
	if request.State != FillCompleted || request.Counts != (FillCounts{Filled: 1, Changed: 1}) || g.facts(t, "Row 001") != nil || g.facts(t, "Row 000") == nil {
		t.Fatalf("a listing that moved on = %+v", request)
	}
}

// A file over the cap is never sent, and is remembered so the next request does
// not ask for it again.
func TestFill_AFileOverTheCapIsNeverSent(t *testing.T) {
	f := newFillFixture(t, 2)
	if err := os.Truncate(filepath.Join(f.tree.root, "Row 001", "Song.rpp"), maxFillFileBytes+1); err != nil {
		t.Fatal(err)
	}
	scanRoot(t, f.r, f.scope, f.root.ID, "grown")
	if request := f.runs(t); request.State != FillCompleted || request.Counts != (FillCounts{Filled: 1, TooLarge: 1}) || slices.Contains(f.filler.folders(), "Row 001") {
		t.Fatalf("receipt = %+v, sent %v", request, f.filler.folders())
	}
	if kept := f.facts(t, "Row 001"); kept == nil || kept.NotRead != NotReadTooLarge || kept.TrackCount != 0 || f.facts(t, "Row 000") == nil {
		t.Fatalf("a file that was not sent is stored as %+v", kept)
	}
	if status := f.runner.Status(f.scope); status.Unfilled != 0 {
		t.Fatalf("a file over the cap is wanted again: %+v", status)
	}
}

// A file re-saved in place, or a file or folder swapped for a link, gives nothing:
// before the call it is not sent, and during it what came back is not kept.
func TestFill_ALinkOrAReSavedFileGivesNothing(t *testing.T) {
	outside := t.TempDir()
	row := func(f *fillFixture, name string) string { return filepath.Join(f.tree.root, name, "Song.rpp") }
	swap := func(t *testing.T, path, target string) {
		t.Helper()
		if err := os.RemoveAll(path); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, path); err != nil {
			t.Fatal(err)
		}
	}
	for name, change := range map[string]func(t *testing.T, f *fillFixture){
		"re-saved in place": func(t *testing.T, f *fillFixture) {
			if err := os.WriteFile(row(f, "Row 001"), []byte("<PROJECT longer than it was, now\n>\n"), 0o600); err != nil {
				t.Fatal(err)
			}
		},
		"a file swapped for a link": func(t *testing.T, f *fillFixture) {
			swap(t, row(f, "Row 001"), row(f, "Row 000"))
		},
		"a file swapped for a link out of the folder": func(t *testing.T, f *fillFixture) {
			secret := filepath.Join(outside, "Song.rpp")
			if err := os.WriteFile(secret, []byte("<PROJECT elsewhere\n>\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			swap(t, row(f, "Row 001"), secret)
		},
		"a folder swapped for a link": func(t *testing.T, f *fillFixture) {
			swap(t, filepath.Join(f.tree.root, "Row 001"), filepath.Join(f.tree.root, "Row 000"))
		},
	} {
		t.Run(name, func(t *testing.T) {
			during := newFillFixture(t, 2)
			during.filler.during = func(call int, _ fillInput) {
				if call == 1 {
					change(t, during)
				}
			}
			if request := during.runs(t); request.Counts != (FillCounts{Filled: 1, Changed: 1}) || during.facts(t, "Row 001") != nil || during.facts(t, "Row 000") == nil {
				t.Fatalf("during the call: %+v", request)
			}
			before := newFillFixture(t, 2)
			change(t, before)
			request := before.runs(t)
			if request.Counts != (FillCounts{Filled: 1, Changed: 1}) || slices.Contains(before.filler.folders(), "Row 001") || before.facts(t, "Row 001") != nil {
				t.Fatalf("before the call: %+v, sent %v", request, before.filler.folders())
			}
		})
	}
}

// The consent is checked on what came back too, and a cell of a group it does
// not cover is dropped whatever was asked for.
func TestFill_WhatACallReturnsIsCheckedAgainstTheConsentBeforeItIsHeld(t *testing.T) {
	f := newFillFixture(t, 1)
	reported := false
	f.filler.during = func(int, fillInput) { switchSongDetailsOff(t, f.file, f.scope) }
	f.chat.responses = []*llm.ChatResponse{fills("")}
	request := f.ask(t, FillAsk{Progress: func(FillProgress) {
		reported = true
		grantNames(t, f.file, f.scope) // On again before the save: still not kept.
	}})
	if request.State != FillCanceled || reported || f.stored(t) != 0 {
		t.Fatalf("receipt = %+v, reported %v", request, reported)
	}

	// Off after the last call and before its save.
	f = newFillFixture(t, 1)
	f.chat.responses = []*llm.ChatResponse{fills("")}
	request = f.ask(t, FillAsk{Progress: func(FillProgress) { switchSongDetailsOff(t, f.file, f.scope) }})
	if request.State != FillCanceled || request.Counts != (FillCounts{Left: 1}) || f.stored(t) != 0 {
		t.Fatalf("off before the save = %+v, stored %d", request, f.stored(t))
	}

	f = newFillFixture(t, 1)
	doc := f.doc(t)
	rows := rowsToFill(doc, nil, fillersFrom([]plugin.InstalledPlugin{fillerPlugin(reviewedPluginID(t), f.scope, f.sheet.IDs(), "reaper")}, f.scope, f.sheet),
		f.sheet, []string{homesheet.GroupDetails, homesheet.GroupNames})
	if len(rows) != 1 || !resolveRowNoGate(context.Background(), doc.Roots[0], &rows[0]) {
		t.Fatalf("rows = %+v", rows)
	}
	outcomes, err := fillBatch(context.Background(), doc.Roots[0], rows, filler{}, f.sheet, f.sheet.IDs(), fillGrant{}, f.filler.call)
	if err != nil || len(outcomes) != 1 || outcomes[0].read == nil || outcomes[0].read.Names {
		t.Fatalf("outcomes = %+v, %v", outcomes, err)
	}
	if cells := outcomes[0].read.Cells; len(cells) != 4 || cells[columnTempo].Number == 0 {
		t.Fatalf("cells kept under a details consent = %+v", cells)
	}
	if saved := outcomes[0].read.savedRead(); saved.Names != nil {
		t.Fatalf("names were kept: %+v", saved.Names)
	}
}

func TestFill_AReplyOutsideTheContractFailsItsRowsAndKeepsNothing(t *testing.T) {
	for name, raw := range map[string]string{
		"not JSON":     `{`,
		"schema":       `{"schema_version":2,"files":[{"id":0,"result":"read","cells":{}}]}`,
		"too few":      `{"schema_version":1,"files":[]}`,
		"another file": `{"schema_version":1,"files":[{"id":7,"result":"read","cells":{}}]}`,
	} {
		f := newFillFixture(t, 1)
		f.filler.raw = func(fillInput) string { return raw }
		if request := f.runs(t); request.State != FillStopped || request.Reason != FillPluginFailed || request.Counts != (FillCounts{Failed: 1}) || f.stored(t) != 0 {
			t.Errorf("%s: %+v", name, request)
		}
	}
	// A cell outside its column's type or limits is dropped; the rest is kept.
	f := newFillFixture(t, 1)
	f.filler.raw = func(fillInput) string {
		return `{"schema_version":1,"files":[{"id":0,"result":"read","cells":{"tempo_bpm":4000,"length_seconds":"long","track_count":3,"extra":1,` +
			`"track_names":{"items":["/Users/me/secret.wav","Pad"],"left_out":0},"markers":{"items":[],"left_out":0}}}]}`
	}
	request := f.runs(t)
	facts := f.facts(t, "Row 000")
	if request.Counts.Filled != 1 || facts.SongFacts != (SongFacts{TrackCount: 3}) || !reflect.DeepEqual(facts.Names.Tracks, []string{"Pad"}) {
		t.Fatalf("saved = %+v names %+v", facts.SongFacts, facts.Names)
	}
	// A read that leaves out, or breaks, a list column it was asked for is not a
	// read: "no names" and "not read" would be the same.
	for name, markers := range map[string]string{"left out": ``, "not a list": `,"markers":"none"`} {
		f := newFillFixture(t, 1)
		f.filler.raw = func(fillInput) string {
			return `{"schema_version":1,"files":[{"id":0,"result":"read","cells":{"track_count":3,"track_names":{"items":[],"left_out":0}` + markers + `}}]}`
		}
		if request := f.runs(t); request.Counts != (FillCounts{Failed: 1}) || f.stored(t) != 0 {
			t.Errorf("a list column %s: %+v", name, request)
		}
	}
}

func TestFill_WhyARunStopped(t *testing.T) {
	// Every call fails, and the plugin is never called for rows it already failed.
	f := newFillFixture(t, 20)
	f.filler.fail = func(int) error { return errors.New("service exited") }
	if request := f.runs(t); request.State != FillStopped || request.Reason != FillPluginFailed || request.Counts.Failed != 20 || len(f.filler.calls) != 3 {
		t.Fatalf("every call fails: %+v after %d calls", request, len(f.filler.calls))
	}
	// The plugin cannot be called at all: it is not asked again.
	f = newFillFixture(t, 20)
	f.filler.fail = func(int) error { return plugin.ErrSheetFillUnavailable }
	if request := f.runs(t); request.Reason != FillPluginFailed || len(f.filler.calls) != 1 || request.Counts != (FillCounts{Failed: 8, Left: 12}) {
		t.Fatalf("unavailable: %+v", request)
	}
	// The assistant says nothing, twice.
	f = newFillFixture(t, 1)
	f.chat.responses = []*llm.ChatResponse{saysNothing(), saysNothing()}
	if request := f.ask(t, FillAsk{}); request.State != FillStopped || request.Reason != FillNoCall || request.Counts.Left != 1 || len(f.filler.calls) != 0 {
		t.Fatalf("no call: %+v", request)
	}
	// Once is nudged.
	f = newFillFixture(t, 1)
	f.chat.responses = []*llm.ChatResponse{saysNothing(), fills("")}
	if request := f.ask(t, FillAsk{}); request.State != FillCompleted || request.Counts.Filled != 1 {
		t.Fatalf("nudged: %+v", request)
	}
	// The model fails.
	f = newFillFixture(t, 1)
	f.chat.responses = []*llm.ChatResponse{nil}
	if request := f.ask(t, FillAsk{}); request.State != FillStopped || request.Reason != FillModelError {
		t.Fatalf("model error: %+v", request)
	}
	// The assistant goes away between the request and the tool.
	f = newFillFixture(t, 1)
	calls := 0
	f.runner.host.Assistant = func(string, FillTeam) (string, string) {
		if calls++; calls > 1 {
			return "", FillAssistantMissing
		}
		return "App Assistant", ""
	}
	if request := f.runs(t); request.State != FillNeedsOwner || request.Reason != FillAssistantMissing || len(f.filler.calls) != 0 {
		t.Fatalf("assistant gone: %+v", request)
	}
}

func TestFill_LimitsStopItAndKeepWhatWasRead(t *testing.T) {
	// Time.
	budget := fillBudget
	defer func() { fillBudget = budget }()
	f := newFillFixture(t, 20)
	fillBudget = 400 * time.Millisecond
	f.filler.during = func(call int, _ fillInput) {
		if call == 2 {
			time.Sleep(time.Second)
		}
	}
	if request := f.runs(t); request.State != FillStopped || request.Reason != FillTimeLimit || request.Counts != (FillCounts{Filled: 8, Left: 12}) || f.stored(t) != 8 {
		t.Fatalf("time: %+v stored %d", request, f.stored(t))
	}
	fillBudget = budget
	// Size: the first call fits and the second would pass the limit.
	limit := maxFillBytes
	defer func() { maxFillBytes = limit }()
	f = newFillFixture(t, 20)
	info, err := os.Stat(filepath.Join(f.tree.root, "Row 000", "Song.rpp"))
	if err != nil {
		t.Fatal(err)
	}
	maxFillBytes = info.Size()*8 + 1
	if request := f.runs(t); request.State != FillStopped || request.Reason != FillTimeLimit || request.Counts != (FillCounts{Filled: 8, Left: 12}) {
		t.Fatalf("size: %+v", request)
	}
}

func TestFill_ProgressNamesTheRowForTheOwnersPageOnly(t *testing.T) {
	f := newFillFixture(t, 10)
	var seen []FillProgress
	f.chat.responses = []*llm.ChatResponse{fills("")}
	f.ask(t, FillAsk{Progress: func(p FillProgress) { seen = append(seen, p) }})
	want := []FillProgress{{RootID: f.root.ID, Row: "Row 007", Done: 8, Total: 10, Filled: 8, Filler: "App Assistant"}, {RootID: f.root.ID, Row: "Row 009", Done: 10, Total: 10, Filled: 10, Filler: "App Assistant"}}
	if !reflect.DeepEqual(seen, want) {
		t.Fatalf("progress = %+v", seen)
	}
}

func TestFill_ReceiptsAreBoundedAndAWorkingOneIsNeverPruned(t *testing.T) {
	f := newFillFixture(t, 1)
	f.model = false
	for range maxFillRequests + 3 {
		f.ask(t, FillAsk{})
	}
	doc := f.doc(t)
	if len(doc.FillRequests) != maxFillRequests {
		t.Fatalf("%d receipts", len(doc.FillRequests))
	}
	working := doc
	working.FillRequests[0].State, working.FillRequests[0].Reason, working.FillRequests[0].EndedAt = FillWorking, "", nil
	first := working.FillRequests[0].ID
	pruneFills(&working)
	if len(working.FillRequests) != maxFillRequests-1 || working.FillRequests[0].ID != first {
		t.Fatal("a working request was pruned")
	}
	for name, change := range map[string]func(*FillRequest){
		"a state with another's reason": func(r *FillRequest) { r.Reason = FillDetailsOff },
		"a path as a failed row reason": func(r *FillRequest) { r.FailedRows = []FillFailure{{Row: "x", Reason: "/tmp/a"}} },
		"a column that is not an ID":    func(r *FillRequest) { r.Columns = []string{"../x"} },
		"an ended one with no end":      func(r *FillRequest) { r.EndedAt = nil },
		"a negative count":              func(r *FillRequest) { r.Counts.Left = -1 },
	} {
		bad := f.doc(t).FillRequests[0]
		change(&bad)
		if bad.valid() {
			t.Errorf("%s is valid", name)
		}
	}
}

// An installed plugin with a filler counts as reading its formats, and is never
// called the old way.
func TestFill_AFillerCountsAsAReaderAndIsNeverAnOldOne(t *testing.T) {
	name := reviewedPluginID(t)
	both := fillerPlugin(name, Scope{ProviderID: "p", ProgramID: "q"}, []string{columnTempo}, "reaper")
	both.WorkspaceSurfaces.ProjectFacts = &plugin.ProjectFactsRef{ServiceID: "svc", Operation: "sheet.fill", Formats: []string{"reaper"}}
	installed := []plugin.InstalledPlugin{both}
	if ReaderStatus(installed, "reaper") != ReaderReady || ReaderDisplayName(installed) == "" || ReaderUpdateName(installed) != "" {
		t.Fatalf("status %q name %q update %q", ReaderStatus(installed, "reaper"), ReaderDisplayName(installed), ReaderUpdateName(installed))
	}
	both.Name = "someone-elses-plugin"
	if ReaderStatus([]plugin.InstalledPlugin{both}, "reaper") == ReaderReady {
		t.Fatal("an unreviewed filler counts as a reader")
	}
}

// The hand-off is generic: no file but sheet_columns.go names an application, a
// file extension, a column or a noun for a project (requirement 49).
func TestFillCodeNamesNoApplicationFormatColumnOrProjectNoun(t *testing.T) {
	forbidden := []string{"reaper", ".rpp", "ableton", "logic pro", "tempo", "bpm", "track", "marker", "region",
		"length_seconds", "song", "album", "music"}
	for _, file := range []string{"sheet_request.go", "sheet_run.go", "sheet_call.go", "sheet_status.go", "sheet_turn.go", "sheet_glance.go",
		"../sessionhttp/assistant_library_fill.go", "../server/sheet_fill_host.go", "../plugin/sheet_fill.go",
		"../chathttp/workspace_library_fill_tool.go"} {
		source, err := os.ReadFile(file) // #nosec G304 -- package sources
		if err != nil {
			t.Fatal(err)
		}
		lower := strings.ToLower(string(source))
		for _, word := range forbidden {
			if strings.Contains(lower, word) {
				t.Errorf("%s names %q", file, word)
			}
		}
	}
}

// The plugin of a run is the one it started with: turned off, updated or removed
// during the fill, it is asked for nothing more, and what it read before stays.
func TestFill_APluginChangedDuringTheFillEndsIt(t *testing.T) {
	for name, change := range map[string]func(f *fillFixture, filler plugin.InstalledPlugin){
		"turned off": func(f *fillFixture, filler plugin.InstalledPlugin) { filler.Enabled = false; f.install(filler) },
		"updated":    func(f *fillFixture, filler plugin.InstalledPlugin) { filler.Generation++; f.install(filler) },
		"removed":    func(f *fillFixture, _ plugin.InstalledPlugin) { f.install() },
	} {
		t.Run(name, func(t *testing.T) {
			f := newFillFixture(t, 20)
			f.filler.during = func(call int, _ fillInput) {
				if call == 2 {
					change(f, fillerPlugin(reviewedPluginID(t), f.scope, f.sheet.IDs(), "reaper"))
				}
			}
			f.filler.fail = func(call int) error {
				if call == 2 {
					return errors.New("its service was stopped")
				}
				return nil
			}
			request := f.runs(t)
			if request.State != FillStopped || request.Reason != FillPluginFailed || request.Counts != (FillCounts{Filled: 8, Left: 12}) {
				t.Fatalf("receipt = %+v", request)
			}
			if len(f.filler.calls) != 2 || f.stored(t) != 8 {
				t.Fatalf("%d calls, %d stored", len(f.filler.calls), f.stored(t))
			}
		})
	}
	// A call that only failed does not end it.
	f := newFillFixture(t, 20)
	f.filler.fail = func(call int) error {
		if call == 2 {
			return errors.New("it crashed")
		}
		return nil
	}
	if request := f.runs(t); request.State != FillCompleted || request.Counts != (FillCounts{Filled: 12, Failed: 8}) {
		t.Fatalf("a failed call: %+v", request)
	}
}

// A receipt that could not be closed is shown as it ended, not as working, and the
// next request closes it and runs.
func TestFill_AReceiptThatCouldNotBeClosedDoesNotBlockTheHome(t *testing.T) {
	f := newFillFixture(t, 2)
	owner := func(id string) {
		if err := f.file.Update(f.scope.HomeID, func(home *workspace.Workspace) error {
			home.OwnerUserID = id
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	// The Home is away from the call on, so neither the rows nor the end is written.
	f.filler.during = func(call int, _ fillInput) {
		if call == 1 {
			owner("someone-else")
		}
	}
	first := f.runs(t)
	if !first.Ended() {
		t.Fatalf("the run reported %+v", first)
	}
	owner(f.scope.OwnerUserID)
	if stored, _ := latestFill(f.doc(t)); stored.Ended() {
		t.Fatalf("setup: the receipt was written: %+v", stored)
	}
	status := f.runner.Status(f.scope)
	if status == nil || status.Request == nil || status.Request.ID != first.ID || !status.Request.Ended() || status.Unfilled != 2 {
		t.Fatalf("status = %+v", status)
	}
	f.filler.during = nil
	f.chat.responses = []*llm.ChatResponse{fills("")}
	second := f.ask(t, FillAsk{RequestKey: "again"})
	if second.ID == first.ID || second.State != FillCompleted || second.Counts.Filled != 2 {
		t.Fatalf("the next request = %+v", second)
	}
	for _, request := range f.doc(t).FillRequests {
		if !request.Ended() {
			t.Fatalf("a receipt was left working: %+v", request)
		}
	}
}

// A request is recorded a moment before its run is: in between, nobody makes
// another or takes it for one that is not running.
func TestFill_ARequestBeingMadeIsWaitedFor(t *testing.T) {
	f := newFillFixture(t, 1)
	at := f.r.library.now().UTC()
	f.runner.claiming.Lock() // Another caller's request is being made.
	made, created, err := f.r.library.claimFill(f.scope, FillRequest{SchemaVersion: fillSchemaVersion, ID: newID(), RequestKey: "theirs",
		Boot: f.runner.boot, StartedBy: FillByOwner, Rows: 1, State: FillSubmitted, CreatedAt: at}, "digest", fixtureGrant(t, f.r, f.scope))
	if err != nil || !created {
		t.Fatalf("claim: %v %v", created, err)
	}
	waited, asked, answered := make(chan FillRequest, 1), make(chan FillRequest, 1), make(chan FillRequest, 1)
	go func() { waited <- f.runner.wait(context.Background(), f.scope, made) }()
	go func() {
		request, err := f.runner.RequestAndWait(context.Background(), f.scope, FillAsk{RequestKey: "ours", StartedBy: FillByOwner})
		if err != nil {
			t.Error(err)
		}
		asked <- request
	}()
	go func() {
		request, err := f.runner.Request(context.Background(), f.scope, FillAsk{RequestKey: "also-ours", StartedBy: FillByOwner})
		if err != nil {
			t.Error(err)
		}
		answered <- request
	}()
	select {
	case request := <-waited:
		t.Fatalf("a waiter was given %+v", request)
	case request := <-asked:
		t.Fatalf("a caller was given %+v", request)
	case request := <-answered:
		t.Fatalf("a request was answered with %+v", request)
	case <-time.After(300 * time.Millisecond):
	}
	ended := made
	ended.close(FillCompleted, "", at)
	job := &fillJob{id: made.ID, done: make(chan struct{}), final: ended}
	close(job.done)
	f.runner.mu.Lock()
	f.runner.running[f.scope.HomeID] = job
	f.runner.mu.Unlock()
	f.runner.claiming.Unlock()
	for name, result := range map[string]chan FillRequest{"waiter": waited, "caller": asked} {
		if request := <-result; request.ID != made.ID || !request.Ended() {
			t.Fatalf("the %s was given %+v", name, request)
		}
	}
	if request := <-answered; request.ID != made.ID {
		t.Fatalf("the request was answered with %+v", request)
	}
}

// Whoever asks while another caller's request is being made sees that one's end.
func TestFill_TwoCallersAtOnceBothSeeTheEnd(t *testing.T) {
	for range 12 {
		f := newFillFixture(t, 3)
		f.chat.responses = []*llm.ChatResponse{fills("")}
		results := make(chan FillRequest, 2)
		for caller := range 2 {
			go func() {
				request, err := f.runner.RequestAndWait(context.Background(), f.scope,
					FillAsk{RequestKey: fmt.Sprintf("caller-%d", caller), StartedBy: FillByOwner})
				if err != nil {
					t.Error(err)
				}
				results <- request
			}()
		}
		for range 2 {
			if request := <-results; !request.Ended() || request.State != FillCompleted {
				t.Fatalf("a caller was given %+v", request)
			}
		}
		if len(f.doc(t).FillRequests) != 1 {
			t.Fatalf("receipts = %+v", f.doc(t).FillRequests)
		}
	}
}

// A request surveyed while a fill works, and recorded after that fill ended, is
// surveyed again: it is not made over the rows the fill has just filled.
func TestFill_ARequestSurveyedBeforeAFillEndedIsNotMadeOverItsRows(t *testing.T) {
	f := newFillFixture(t, 2)
	f.chat.responses = []*llm.ChatResponse{fills("")}
	inside, release := make(chan struct{}), make(chan struct{})
	f.filler.during = func(call int, _ fillInput) {
		if call == 1 {
			close(inside)
			<-release
		}
	}
	// A request asks for its model after its survey and before it is recorded:
	// the second one is held there until the first fill has ended.
	armed, surveyed, ended := make(chan struct{}), make(chan struct{}), make(chan struct{})
	var once sync.Once
	model := f.runner.host.Model
	f.runner.host.Model = func(ctx context.Context, homeID, name string) (ManagerChat, string, error) {
		select {
		case <-armed:
			once.Do(func() {
				close(surveyed)
				<-ended
			})
		default:
		}
		return model(ctx, homeID, name)
	}
	first, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByOwner, RequestKey: "one"})
	if err != nil || first.State != FillSubmitted || first.Rows != 2 {
		t.Fatalf("first = %+v, %v", first, err)
	}
	<-inside
	close(armed)
	second := make(chan FillRequest, 1)
	go func() {
		request, err := f.runner.RequestAndWait(context.Background(), f.scope, FillAsk{StartedBy: FillByOwner, RequestKey: "two"})
		if err != nil {
			t.Error(err)
		}
		second <- request
	}()
	<-surveyed
	close(release)
	if request := <-f.ended; request.ID != first.ID || request.Counts.Filled != 2 {
		t.Fatalf("the fill ended as %+v", request)
	}
	close(ended)
	if request := <-second; request.ID != "" || request.State != FillCompleted {
		t.Fatalf("the second request = %+v", request)
	}
	if receipts := f.doc(t).FillRequests; len(receipts) != 1 || len(f.filler.calls) != 1 || len(f.chat.requests) != 1 {
		t.Fatalf("%d receipts, %d filler calls, %d model calls", len(receipts), len(f.filler.calls), len(f.chat.requests))
	}
}

// writesFirst is a Home store where another write lands before each update, as a
// working fill's saves do to a request made beside it.
type writesFirst struct {
	workspace.Store
	write func()
}

func (s *writesFirst) Update(id string, fn func(*workspace.Workspace) error) error {
	if write := s.write; write != nil {
		s.write = nil // The other write is an update too.
		write()
		s.write = write
	}
	return s.Store.Update(id, fn)
}

// A request made while a fill works is answered with it and writes nothing, so it
// cannot lose to the Home being written under it.
func TestFill_ARequestWhileOneWorksIsAnsweredWithoutAWrite(t *testing.T) {
	f := newFillFixture(t, 2)
	f.chat.responses = []*llm.ChatResponse{fills("")}
	inside, release := make(chan struct{}), make(chan struct{})
	f.filler.during = func(call int, _ fillInput) {
		if call == 1 {
			close(inside)
			<-release
		}
	}
	first, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByManager, RequestKey: "one"})
	if err != nil || first.State != FillSubmitted {
		t.Fatalf("first = %+v, %v", first, err)
	}
	<-inside
	// The fill is in its call and writes nothing: every write from here is the
	// second request's, and each would find the document moved.
	plain, writes := NewStore(f.file), 0
	f.r.library.workspaces = &writesFirst{Store: f.file, write: func() {
		writes++
		if err := plain.writeFill(f.scope, fmt.Sprintf("another-write:%d", writes), "fill_start", first.ID, func(*FillRequest) {}); err != nil {
			t.Error(err)
		}
	}}
	second, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByOwner, RequestKey: "two"})
	if err != nil || second.ID != first.ID || second.State != FillWorking || writes != 0 {
		t.Fatalf("a request while one works = %+v, %v, after %d writes", second, err, writes)
	}
	// Its own key still answers with it, and a key used for something else is
	// still a conflict.
	if replayed, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByManager, RequestKey: "one"}); err != nil || replayed.ID != first.ID {
		t.Fatalf("replayed while working = %+v, %v", replayed, err)
	}
	if _, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByManager, RequestKey: "one", Columns: []string{columnTempo}}); !errors.Is(err, ErrConflict) {
		t.Fatalf("a reused key while working = %v", err)
	}
	f.r.library.workspaces = f.file
	close(release)
	if ended := <-f.ended; ended.ID != first.ID || ended.State != FillCompleted || ended.Counts.Filled != 2 || len(f.doc(t).FillRequests) != 1 {
		t.Fatalf("ended = %+v", ended)
	}
}

// A song whose numbers were kept, and that gives no names, is not asked for again;
// its numbers stay.
func TestFill_ARefusalUnderNamesKeepsTheNumbersAndIsNotAskedAgain(t *testing.T) {
	f := newFillFixture(t, 1)
	if err := f.file.Update(f.scope.HomeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.SongDetailsConsent = nil
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	grantNumbers(t, f.file, f.scope)
	if request := f.runs(t); request.Counts.Filled != 1 {
		t.Fatalf("numbers: %+v", request)
	}
	grantNames(t, f.file, f.scope)
	if status := f.runner.Status(f.scope); status.Unfilled != 1 {
		t.Fatalf("setup: %+v", status)
	}
	f.filler.results["Row 000"] = []string{"unreadable"}
	f.chat.responses = []*llm.ChatResponse{fills("")}
	if request := f.ask(t, FillAsk{RequestKey: "names"}); request.Counts != (FillCounts{Unreadable: 1}) {
		t.Fatalf("names: %+v", request)
	}
	facts := f.facts(t, "Row 000")
	if facts == nil || facts.TempoBPM != 120 || facts.NotRead != "" || facts.Names == nil || len(facts.Names.Tracks) != 0 {
		t.Fatalf("facts = %+v", facts)
	}
	if status := f.runner.Status(f.scope); status.Unfilled != 0 {
		t.Fatalf("asked for again: %+v", status)
	}
}
