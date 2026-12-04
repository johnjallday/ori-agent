package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
)

// askChat answers an asked read's calls in turn and anything else (a scan's
// own turn) with nothing; hold, when set, keeps the read's first call waiting.
type askChat struct {
	mu    sync.Mutex
	t     *testing.T
	hold  chan struct{}
	steps []modelStep
	read  []llm.ChatRequest
	other []llm.ChatRequest
}

func (c *askChat) chat(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
	c.mu.Lock()
	if !strings.Contains(request.SystemPrompt, "asked you just now") {
		c.other = append(c.other, request)
		c.mu.Unlock()
		return &llm.ChatResponse{Content: "Nothing to suggest.", Usage: llm.Usage{TotalTokens: 10}}, nil
	}
	step := len(c.read)
	c.read = append(c.read, request)
	hold := c.hold
	c.mu.Unlock()
	if step == 0 && hold != nil {
		<-hold
	}
	if step >= len(c.steps) {
		return &llm.ChatResponse{Content: "Nothing more.", Usage: llm.Usage{TotalTokens: 10}}, nil
	}
	return c.steps[step](ctx, request)
}

func askFixture(t *testing.T, steps ...modelStep) (*runFixture, *askChat) {
	t.Helper()
	f := readingRunFixture(t)
	chat := &askChat{t: t, steps: steps}
	f.runner.host.Model = func(context.Context, string, string) (ManagerChat, string, error) {
		return chat.chat, "test-model", nil
	}
	return f, chat
}

// askedEnded waits for the asked read's receipt to end.
func askedEnded(t *testing.T, f *runFixture) ProposalRun {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		for _, run := range f.doc(t).ProposalRuns {
			if readRun(run) && run.Status != runStarted {
				return run
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the asked read did not end")
	return ProposalRun{}
}

func keepFirst(t *testing.T) modelStep {
	return func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
		var outline Outline
		if err := json.Unmarshal([]byte(request.Messages[len(request.Messages)-1].Content), &outline); err != nil || len(outline.Nodes) == 0 {
			t.Errorf("outline to the model: %v", err)
			return &llm.ChatResponse{Content: "no outline"}, nil
		}
		return callTools(toolCall("suggest", readingSuggestTool, map[string]any{"rulings": []RulingInput{
			{ID: outline.Nodes[0].ID, Verdict: VerdictKept, Note: "Every folder here is one of the owner's."}}}))(ctx, request)
	}
}

func TestAnAskedReadIsTheReadingPhaseUnderOneReceiptAndOneAtATime(t *testing.T) {
	f, chat := askFixture(t, outlineStep(), keepFirst(t))
	chat.hold = make(chan struct{})
	run, err := f.runner.AskReading(context.Background(), f.scope.HomeID, "  Clients  is not an album folder. ")
	if err != nil || run.Status != runStarted || run.Mode != RunModeRead || !strings.HasPrefix(run.ScanID, readRunPrefix) {
		t.Fatalf("ask = %+v %v", run, err)
	}
	// A second press, while the first reads, starts nothing.
	if _, err := f.runner.AskReading(context.Background(), f.scope.HomeID, ""); !errors.Is(err, ErrReadBusy) {
		t.Fatalf("second press: %v", err)
	}
	summary, err := f.library.Summary(f.scope)
	if err != nil || summary.Reading == nil || summary.Reading.Asked == nil || summary.Reading.Asked.Status != runStarted ||
		summary.Reading.Uncovered != 4 {
		t.Fatalf("summary while reading = %+v %v", summary.Reading, err)
	}
	// A scan's own turn while the read runs does not read too.
	next := scanRoot(t, f.roots, f.scope, f.doc(t).Roots[0].ID, "scan-during-read").ID
	if _, err := f.runner.Run(context.Background(), f.scope.HomeID, next); err != nil {
		t.Fatal(err)
	}
	chat.mu.Lock()
	for _, request := range chat.other {
		if strings.Contains(request.SystemPrompt, "home_library_outline") {
			chat.mu.Unlock()
			t.Fatal("a scan's turn read while an asked read ran")
		}
	}
	chat.mu.Unlock()
	close(chat.hold)
	ended := askedEnded(t, f)
	if ended.Status != runFinished || ended.Reason != "" || ended.Tokens != 200 || ended.AgentName != "Manager" {
		t.Fatalf("receipt = %+v", ended)
	}
	first := chat.read[0]
	if !strings.HasPrefix(first.SystemPrompt, managerAskSystemPrompt+"Leave out what looks like a template.") ||
		!strings.Contains(first.Messages[0].Content, "4 listed candidates in the fed folders have no ruling yet.") ||
		!strings.Contains(first.Messages[0].Content, `in their own words: "Clients is not an album folder."`) {
		t.Fatalf("prompt: %s\n%s", first.SystemPrompt, first.Messages[0].Content)
	}
	for _, tool := range first.Tools {
		if !managerReadingTools[tool.Name] {
			t.Fatalf("the asked read carries %q", tool.Name)
		}
	}
	doc := f.doc(t)
	reading := doc.reading(doc.Roots[0].ID)
	if reading == nil || reading.Suggestion == nil || reading.Suggestion.ScanID != run.ScanID ||
		reading.Suggestion.Rulings[0].Note != "Every folder here is one of the owner's." {
		t.Fatalf("reading = %+v", reading)
	}
	if !doc.valid(f.scope) {
		t.Fatal("a document with an asked read's receipt is not valid")
	}
}

func TestAnAskedReadThatSuggestsNothingShowsWhatOriFoundAndAskingAgainIsRefusedOnceAllIsRead(t *testing.T) {
	f, _ := askFixture(t) // the model answers with no tool call
	if _, err := f.runner.AskReading(context.Background(), f.scope.HomeID, ""); err != nil {
		t.Fatal(err)
	}
	if ended := askedEnded(t, f); ended.Status != runFinished {
		t.Fatalf("receipt = %+v", ended)
	}
	view, err := f.library.Readings(f.scope)
	if err != nil || view.Asked == nil || view.Asked.Status != runFinished || len(view.Folders) != 1 || view.Folders[0].Review == nil {
		t.Fatalf("readings = %+v %v", view, err)
	}
	review := view.Folders[0].Review
	if review.SuggestionID != "" || review.Count != 4 || review.LooseDigest == "" {
		t.Fatalf("review = %+v", review)
	}
	if summary, _ := f.library.Summary(f.scope); summary.Reading == nil || summary.Reading.Waiting != 1 {
		t.Fatalf("summary = %+v", summary.Reading)
	}
	if _, _, err := f.library.SaveReview(f.scope, view.Folders[0].RootID, ReviewDecision{LooseDigest: review.LooseDigest}, "read-all"); err != nil {
		t.Fatal(err)
	}
	if view, _ := f.library.Readings(f.scope); len(view.Folders) != 0 && view.Folders[0].Review != nil {
		t.Fatalf("a saved review waits again: %+v", view.Folders[0].Review)
	}
	if _, err := f.runner.AskReading(context.Background(), f.scope.HomeID, ""); !errors.Is(err, ErrNothingToRead) {
		t.Fatalf("ask with nothing to read: %v", err)
	}
}

func TestAskingNeedsAManagerWithAModelAndItsSkillAndSomethingToRead(t *testing.T) {
	f, _ := askFixture(t)
	f.runner.host.Model = func(context.Context, string, string) (ManagerChat, string, error) {
		return nil, "", ErrNoManagerModel
	}
	if _, err := f.runner.AskReading(context.Background(), f.scope.HomeID, ""); !errors.Is(err, ErrNoManagerModel) {
		t.Fatalf("no model: %v", err)
	}
	f, _ = askFixture(t)
	f.runner.host.Guidance = func(context.Context, ManagerAuthority) string { return "" }
	if _, err := f.runner.AskReading(context.Background(), f.scope.HomeID, ""); !errors.Is(err, ErrNoGuidance) {
		t.Fatalf("no guidance: %v", err)
	}
	f, _ = askFixture(t)
	if _, err := f.runner.AskReading(context.Background(), f.scope.HomeID, strings.Repeat("x", maxAskNote+1)); !errors.Is(err, ErrConflict) {
		t.Fatalf("long note: %v", err)
	}
	f.noSheet = true
	if _, err := f.runner.AskReading(context.Background(), f.scope.HomeID, ""); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("no sheet: %v", err)
	}
	f.noSheet = false
	// The owner's clear stands: not asked again unasked, and nothing to read.
	if _, err := f.library.ClearReading(f.scope, f.doc(t).Roots[0].ID, "clear"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.runner.AskReading(context.Background(), f.scope.HomeID, ""); !errors.Is(err, ErrNothingToRead) {
		t.Fatalf("cleared: %v", err)
	}
	if summary, _ := f.library.Summary(f.scope); summary.Reading != nil && summary.Reading.Uncovered != 0 {
		t.Fatalf("a cleared reading is offered: %+v", summary.Reading)
	}
	f, _ = askFixture(t)
	bindTestManager(t, f.file, f.scope.HomeID, nil, nil)
	if _, err := f.runner.AskReading(context.Background(), f.scope.HomeID, ""); !errors.Is(err, ErrNoManager) {
		t.Fatalf("no manager: %v", err)
	}
}
