package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/toolapi"
)

// home-sheet group 4: the turn after a scan asks for the fill, and the brief
// waits for it to end.

// turnFills is a fill runner a test sets.
type turnFills struct {
	status *FillStatus
	// during, when set, runs once when the turn first asks.
	during func()
}

func (f *turnFills) Status(Scope) *FillStatus {
	if during := f.during; during != nil {
		f.during = nil
		during()
	}
	return f.status
}

// ended is a fill that ran and has just ended.
func (f *turnFills) ended(fixture *runFixture, id string) {
	at := fixture.library.now().UTC()
	f.status = &FillStatus{Request: &FillRequest{ID: id, State: FillCompleted, CreatedAt: at, StartedAt: &at, EndedAt: &at}}
}

type modelStep = func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error)

// newFillTurnFixture is a Home whose latest scan left seven unfilled rows; the fill
// tool answers reply and counts its calls.
func newFillTurnFixture(t *testing.T, reply string) (*runFixture, *turnFills, *int) {
	t.Helper()
	f := newBriefFixture(t)
	f.runner.settle = 0
	fills, asked := &turnFills{status: &FillStatus{Unfilled: 7}}, 0
	f.runner.host.Fills = fills
	brief := f.runner.host.Tools
	f.runner.host.Tools = func(authority ManagerAuthority) []toolapi.Tool {
		return append(brief(authority), runTestTool{fillRequestTool, func(context.Context, string) (string, error) {
			if _, err := f.library.SheetScope(authority); err != nil {
				return "", err
			}
			asked++
			return reply, nil
		}})
	}
	return f, fills, &asked
}

const acceptedFill = `{"fill_id":"fill-1","state":"submitted","reason":"","rows":7}`

func askForFill() modelStep {
	return callTools(toolCall("fill", fillRequestTool, map[string]any{"request_key": "k"}))
}

func (f *runFixture) run(t *testing.T) ProposalRun {
	t.Helper()
	run, err := f.runner.Run(context.Background(), f.scope.HomeID, f.scanID)
	if err != nil {
		t.Fatal(err)
	}
	return run
}

// fillEnds is a fill's end, run to the end of what it starts.
func (f *runFixture) fillEnds(fillID string) {
	f.runner.briefAfterFill(context.Background(), f.scope, fillID)
}

func (f *runFixture) receipt(t *testing.T) ProposalRun {
	t.Helper()
	run, found := findProposalRun(f.doc(t), f.scanID)
	if !found {
		t.Fatal("no receipt")
	}
	return run
}

func offeredTools(request llm.ChatRequest) string {
	var names []string
	for _, tool := range request.Tools {
		names = append(names, tool.Name)
	}
	return strings.Join(names, ",")
}

func TestFillTurn_TheManagerAsksAndItsBriefWaitsForTheFill(t *testing.T) {
	f, _, asked := newFillTurnFixture(t, acceptedFill)
	f.chat.steps = []modelStep{askForFill(), saveBrief(goodBrief)}
	run := f.run(t)
	if run.Status != runFinished || run.Reason != runFilling || run.AfterFill != nil || f.doc(t).CollectionBrief != nil || *asked != 1 || f.chat.calls() != 1 {
		t.Fatalf("first turn = %+v, asked %d, calls %d", run, *asked, f.chat.calls())
	}
	// One tool, a count, and no name.
	first := f.chat.requests[0]
	if offeredTools(first) != fillRequestTool || !strings.HasPrefix(first.Messages[0].Content, "7 of what this Base lists") ||
		strings.Contains(first.SystemPrompt+first.Messages[0].Content, "Single") || strings.Contains(first.SystemPrompt, f.tree.root) {
		t.Fatalf("first request = %s %+v", offeredTools(first), first.Messages)
	}
	// The fill ends: today's brief turn, in a conversation of its own.
	f.fillEnds("fill-1")
	second := f.chat.requests[1]
	if second.SystemPrompt != managerBriefSystemPrompt || len(second.Messages) != 1 || !strings.Contains(offeredTools(second), "home_library_save_brief") ||
		strings.Contains(offeredTools(second), fillRequestTool) {
		t.Fatalf("second request = %s", offeredTools(second))
	}
	after := f.receipt(t).AfterFill
	if brief := f.doc(t).CollectionBrief; brief == nil || brief.ScanID != f.scanID || brief.Text != goodBrief || after == nil ||
		after.Status != runFinished || after.Reason != "" || after.FillID != "fill-1" || after.Model != "test-model" || after.Tokens != 100 {
		t.Fatalf("brief %+v after %+v", brief, after)
	}
	// One brief a scan: another fill's end writes none.
	f.fillEnds("fill-2")
	if f.chat.calls() != 2 || f.receipt(t).AfterFill.FillID != "fill-1" {
		t.Fatalf("a second brief turn ran: %d calls", f.chat.calls())
	}
}

func TestFillTurn_AFillThatEndedFirstStillGetsItsBriefOnce(t *testing.T) {
	f, fills, _ := newFillTurnFixture(t, acceptedFill)
	f.chat.steps = []modelStep{func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
		// It ends while the first turn is still running: nothing starts yet.
		fills.ended(f, "fill-1")
		f.fillEnds("fill-1")
		return askForFill()(ctx, request)
	}, saveBrief(goodBrief)}
	run := f.run(t)
	if run.Reason != runFilling || f.doc(t).CollectionBrief == nil || f.receipt(t).AfterFill.Status != runFinished || f.chat.calls() != 2 {
		t.Fatalf("run = %+v after %+v", run, f.receipt(t).AfterFill)
	}
}

func TestFillTurn_WhenTheManagerDoesNotAskThereIsNoBriefUntilSomeoneDoes(t *testing.T) {
	f, _, asked := newFillTurnFixture(t, acceptedFill)
	f.chat.steps = []modelStep{func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
		return &llm.ChatResponse{Content: "Not now.", Usage: llm.Usage{TotalTokens: 50}}, nil
	}, saveBrief(goodBrief)}
	run := f.run(t)
	if run.Status != runFinished || run.Reason != runNotFilled || f.doc(t).CollectionBrief != nil || *asked != 0 {
		t.Fatalf("run = %+v", run)
	}
	// The owner's own fill ends in the brief, by the same rule.
	f.fillEnds("owners-fill")
	if f.doc(t).CollectionBrief == nil || f.receipt(t).AfterFill.FillID != "owners-fill" {
		t.Fatal("the owner's fill left no brief")
	}
}

func TestFillTurn_NothingToWaitForWritesTheBriefNow(t *testing.T) {
	// The request needs the owner after all.
	f, _, asked := newFillTurnFixture(t, `{"fill_id":"x","state":"needs_owner","reason":"no_model","rows":7}`)
	f.chat.steps = []modelStep{askForFill(), func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
		return &llm.ChatResponse{Content: "It needs the owner.", Usage: llm.Usage{TotalTokens: 10}}, nil
	}, saveBrief(goodBrief)}
	if run := f.run(t); run.Reason != "" || f.doc(t).CollectionBrief == nil || *asked != 1 {
		t.Fatalf("needs the owner: %+v", run)
	}
	// Nothing needs filling, or none can be filled now, or there is no runner, or
	// the package declares no sheet: today's turn, with no fill tool.
	for name, set := range map[string]func(f *runFixture, fills *turnFills){
		"nothing":   func(_ *runFixture, fills *turnFills) { fills.status.Unfilled = 0 },
		"blocked":   func(_ *runFixture, fills *turnFills) { fills.status.Reason = FillPluginUpdate },
		"no status": func(_ *runFixture, fills *turnFills) { fills.status = nil },
		"no runner": func(f *runFixture, _ *turnFills) { f.runner.host.Fills = nil },
		"no sheet":  func(f *runFixture, _ *turnFills) { f.noSheet = true },
	} {
		f, fills, asked := newFillTurnFixture(t, acceptedFill)
		set(f, fills)
		f.chat.steps = []modelStep{saveBrief(goodBrief)}
		run := f.run(t)
		if run.Reason != "" || f.doc(t).CollectionBrief == nil || *asked != 0 || strings.Contains(offeredTools(f.chat.requests[0]), fillRequestTool) {
			t.Errorf("%s: %+v, offered %s", name, run, offeredTools(f.chat.requests[0]))
		}
	}
}

func TestFillTurn_OnlyTheLastScanOfABatchAsks(t *testing.T) {
	f, fills, asked := newFillTurnFixture(t, acceptedFill)
	f.chat.steps = []modelStep{askForFill()}
	var newer Scan
	fills.during = func() { newer = scanRoot(t, f.roots, f.scope, f.doc(t).Roots[0].ID, "newer-scan") }
	if run := f.run(t); run.Status != runSkipped || run.Reason != "superseded" || *asked != 0 {
		t.Fatalf("older scan = %+v", run)
	}
	// The older scan never gets a brief of its own.
	run, err := f.runner.Run(context.Background(), f.scope.HomeID, newer.ID)
	if err != nil || run.Reason != runFilling || *asked != 1 {
		t.Fatalf("newer scan = %+v, %v", run, err)
	}
	f.chat.steps = append(f.chat.steps, saveBrief(goodBrief))
	f.fillEnds("fill-1")
	if brief := f.doc(t).CollectionBrief; brief == nil || brief.ScanID != newer.ID {
		t.Fatalf("brief = %+v", brief)
	}
}

func TestFillTurn_NoBriefAfterAFillWhenItShouldNotBe(t *testing.T) {
	start := func() *runFixture {
		f, _, _ := newFillTurnFixture(t, acceptedFill)
		f.chat.steps = []modelStep{askForFill(), saveBrief(goodBrief)}
		f.run(t)
		return f
	}
	none := func(name string, f *runFixture) {
		t.Helper()
		f.fillEnds("fill-1")
		if f.doc(t).CollectionBrief != nil || f.chat.calls() != 1 {
			t.Errorf("%s: a brief turn ran", name)
		}
	}
	f := start()
	switchSongDetailsOff(t, f.file, f.scope)
	none("details off", f)

	f = start()
	f.runner.host.Model = func(context.Context, string, string) (ManagerChat, string, error) { return nil, "", ErrNoManagerModel }
	none("no model", f)
	if f.receipt(t).AfterFill != nil {
		t.Error("a turn that could not run left a receipt")
	}

	f = start()
	f.available.Store(false)
	none("provider gone", f)

	// A request with no receipt is not a fill that ended.
	f = start()
	f.runner.HandleFillEnded(f.scope, FillRequest{State: FillCompleted})
	(*ManagerRunner)(nil).HandleFillEnded(f.scope, FillRequest{ID: "fill-1"})
	if f.chat.calls() != 1 {
		t.Error("an unnamed fill started a turn")
	}
}

func TestFillTurn_ASecondTurnThatFailsIsRecordedAndNotRerun(t *testing.T) {
	f, _, _ := newFillTurnFixture(t, acceptedFill)
	f.chat.steps = []modelStep{askForFill(), func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
		return nil, errors.New("no answer")
	}}
	f.run(t)
	f.fillEnds("fill-1")
	if after := f.receipt(t).AfterFill; after.Status != runSkipped || after.Reason != "model_error" || after.FinishedAt == nil {
		t.Fatalf("after = %+v", after)
	}
	f.fillEnds("fill-2")
	if f.chat.calls() != 2 {
		t.Fatal("the second turn ran again")
	}
	// Outside a running turn no brief can be filed.
	authority := ManagerAuthority{HomeID: f.scope.HomeID, AgentInstanceID: "local-manager", AgentName: "Manager",
		Run: ManagerRunContext{ScanID: f.scanID, Model: "test-model", Brief: true}}
	if _, _, err := f.library.SaveCollectionBrief(authority, goodBrief); err == nil {
		t.Fatal("a brief was filed after its turn")
	}
	if _, err := f.library.SheetScope(authority); err == nil {
		t.Fatal("a turn that is over could still ask for a fill")
	}
}

func TestFillTurn_ASecondTurnCutOffByARestartIsShownAndSwept(t *testing.T) {
	f, _, _ := newFillTurnFixture(t, acceptedFill)
	f.chat.steps = []modelStep{askForFill()}
	f.run(t)
	if claimed, err := f.library.claimBriefAfterFill(f.scope, f.scanID, "fill-1", "test-model"); err != nil || !claimed {
		t.Fatal(claimed, err)
	}
	if claimed, err := f.library.claimBriefAfterFill(f.scope, f.scanID, "fill-2", "test-model"); err != nil || claimed {
		t.Fatalf("claimed twice: %v %v", claimed, err)
	}
	f.library.now = func() time.Time { return time.Now().Add(time.Hour) }
	shown := f.library.presentRun(f.receipt(t))
	if shown.AfterFill.Status != runSkipped || shown.AfterFill.Reason != "interrupted" {
		t.Fatalf("shown = %+v", shown.AfterFill)
	}
	if closed, err := f.library.CloseInterruptedProposalRuns(f.scope); err != nil || closed != 1 {
		t.Fatalf("swept %d %v", closed, err)
	}
	after := f.receipt(t).AfterFill
	if after.Status != runSkipped || after.Reason != "interrupted" || after.FinishedAt == nil || !after.valid() {
		t.Fatalf("stored = %+v", after)
	}
	for name, change := range map[string]func(*BriefAfterFill){
		"no fill":           func(b *BriefAfterFill) { b.FillID = "" },
		"started and ended": func(b *BriefAfterFill) { b.Status, b.Reason = runStarted, "" },
		"another's reason":  func(b *BriefAfterFill) { b.Reason = "/tmp/a" },
		"negative tokens":   func(b *BriefAfterFill) { b.Tokens = -1 },
	} {
		bad := *after
		change(&bad)
		if bad.valid() {
			t.Errorf("%s is valid", name)
		}
	}
}

func TestFillTurn_ReplyIsReadForItsStateOnly(t *testing.T) {
	for reply, accepted := range map[string]bool{
		acceptedFill:                            true,
		`{"fill_id":"a","state":"working"}`:     true,
		`{"fill_id":"a","state":"needs_owner"}`: false,
		`{"fill_id":"","state":"completed"}`:    false,
		`{"error":"no"}`:                        false,
		`not json`:                              false,
	} {
		if fillAccepted(reply) != accepted {
			t.Errorf("%s accepted = %v", reply, !accepted)
		}
	}
	encoded, _ := json.Marshal(FillStatus{Unfilled: 3})
	if string(encoded) != `{"unfilled":3}` {
		t.Fatal(string(encoded))
	}
}

// A fill that ends while the first turn runs finds it running. However that turn
// ends, the scan still gets its brief.
func TestFillTurn_AFillThatEndsDuringATurnThatDoesNotAskStillGetsItsBrief(t *testing.T) {
	for name, end := range map[string]modelStep{
		"does not ask": func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
			return &llm.ChatResponse{Content: "Not now.", Usage: llm.Usage{TotalTokens: 50}}, nil
		},
		"model error": func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) { return nil, errors.New("busy") },
	} {
		t.Run(name, func(t *testing.T) {
			f, fills, _ := newFillTurnFixture(t, acceptedFill)
			f.chat.steps = []modelStep{func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
				fills.ended(f, "owners-fill")
				f.fillEnds("owners-fill")
				return end(ctx, request)
			}, saveBrief(goodBrief)}
			f.run(t)
			if f.doc(t).CollectionBrief == nil || f.receipt(t).AfterFill == nil || f.receipt(t).AfterFill.FillID != "owners-fill" {
				t.Fatalf("receipt = %+v", f.receipt(t))
			}
		})
	}
	// A request that never ran, or a fill from before this scan, is not one.
	f, fills, _ := newFillTurnFixture(t, acceptedFill)
	old := f.library.now().UTC().Add(-time.Hour)
	fills.status.Request = &FillRequest{ID: "old", State: FillCompleted, CreatedAt: old, StartedAt: &old, EndedAt: &old}
	f.chat.steps = []modelStep{func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
		return &llm.ChatResponse{Content: "Not now.", Usage: llm.Usage{TotalTokens: 50}}, nil
	}}
	if f.run(t); f.doc(t).CollectionBrief != nil || f.receipt(t).AfterFill != nil {
		t.Fatalf("an old fill was taken for a new one: %+v", f.receipt(t))
	}
}

// A brief written in the first turn is of the library as it is then, not as it was
// before the fill that made the request unnecessary.
func TestFillTurn_ABriefInTheFirstTurnReadsTheLibraryAgain(t *testing.T) {
	f, _, asked := newFillTurnFixture(t, `{"fill_id":"","state":"completed","reason":"","rows":0}`)
	f.chat.steps = []modelStep{func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
		// A fill saves its values while the manager is being asked.
		doc := f.doc(t)
		if _, _, err := f.library.mutate(f.scope, doc.Revision, operation{key: "a-fill", action: "seed", digest: "fixture"},
			func(current *Document) (string, error) {
				for i := range current.Entries {
					for j := range current.Entries[i].Observations {
						if facts := current.Entries[i].Observations[j].Facts; facts != nil && facts.TempoBPM > 0 {
							facts.TempoBPM = 177
						}
					}
				}
				return "a-fill", nil
			}); err != nil {
			t.Error(err)
		}
		return askForFill()(ctx, request)
	}, func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
		return &llm.ChatResponse{Content: "Nothing to fill in.", Usage: llm.Usage{TotalTokens: 10}}, nil
	}, saveBrief(goodBrief)}
	run := f.run(t)
	if run.Reason != "" || f.doc(t).CollectionBrief == nil || *asked != 1 || f.chat.calls() != 3 {
		t.Fatalf("run = %+v, asked %d, calls %d", run, *asked, f.chat.calls())
	}
	if prompt := f.chat.requests[2]; prompt.SystemPrompt != managerBriefSystemPrompt || !strings.Contains(prompt.Messages[0].Content, "177") {
		t.Fatalf("the brief was asked for with %s", prompt.Messages[0].Content)
	}
}

// A first turn a restart cut off is over, also before the sweep would say so.
func TestFillTurn_AFirstTurnCutOffByARestartDoesNotLoseTheBrief(t *testing.T) {
	f, _, _ := newFillTurnFixture(t, acceptedFill)
	if _, claimed, err := f.library.claimProposalRun(f.scope, ProposalRun{ScanID: f.scanID, Status: runStarted, Mode: RunModeBrief,
		AgentName: "Manager", Model: "test-model", StartedAt: f.library.now().UTC()}); err != nil || !claimed {
		t.Fatalf("claim: %v %v", claimed, err)
	}
	// While it runs here, it is left alone.
	over := f.runner.liveTurn(f.scope, f.scanID)
	f.fillEnds("early")
	if f.receipt(t).AfterFill != nil || f.chat.calls() != 0 {
		t.Fatalf("a running turn was taken for cut off: %+v", f.receipt(t))
	}
	over()
	f.chat.steps = []modelStep{saveBrief(goodBrief)}
	f.fillEnds("owners-fill")
	run := f.receipt(t)
	if f.doc(t).CollectionBrief == nil || run.Status != runSkipped || run.Reason != "interrupted" || run.FinishedAt == nil ||
		run.AfterFill == nil || run.AfterFill.Status != runFinished {
		t.Fatalf("receipt = %+v after %+v", run, run.AfterFill)
	}
}
