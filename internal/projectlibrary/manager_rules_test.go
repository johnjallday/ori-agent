package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// home-manager-rules group 1: the Home's approved rules are in every model call
// of the Manager's turns after a scan.

const readingGuidance = "Leave out what looks like a template."

// homeRules is the Home's Memory, read by the runner through the reader chat
// uses, against an approval record of this test's own.
type homeRules struct {
	t      *testing.T
	homeID string
	folder string
	store  *workspace.MemoryStore
	reads  []string
}

func withHomeRules(t *testing.T, f *runFixture) *homeRules {
	t.Helper()
	folder, err := f.file.GetFolderPath(f.scope.HomeID)
	if err != nil {
		t.Fatal(err)
	}
	h := &homeRules{t: t, homeID: f.scope.HomeID, folder: folder, store: workspace.NewMemoryStore(f.file).
		WithRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))}
	f.runner.host.Rules = func(homeID string) ([]string, error) {
		h.reads = append(h.reads, homeID)
		return h.store.ApprovedRules(homeID)
	}
	return h
}

// add is the owner adding and approving rules in the Memory station.
func (h *homeRules) add(texts ...string) {
	h.t.Helper()
	for _, text := range texts {
		view, err := h.store.RuleView(h.homeID)
		if err != nil {
			h.t.Fatal(err)
		}
		if err := h.store.AddRule(h.homeID, view.Revision, text); err != nil {
			h.t.Fatalf("add %q: %v", text, err)
		}
	}
}

// waiting is a rule line approved on another computer: listed for the owner
// here, never sent.
func (h *homeRules) waiting(text string) {
	h.t.Helper()
	raw, err := h.store.ReadRaw(h.homeID)
	if err != nil {
		h.t.Fatal(err)
	}
	if raw == "" {
		raw = "# Workspace Memory\n\n"
	}
	path := filepath.Join(h.folder, workspace.MemoryFileName)
	if err := os.WriteFile(path, []byte(raw+"- [rule, 2026-12-02, owner:abcdefabcdef] "+text+"\n"), 0o600); err != nil {
		h.t.Fatal(err)
	}
	view, err := h.store.RuleView(h.homeID)
	if err != nil {
		h.t.Fatal(err)
	}
	for i, entry := range view.Entries {
		if entry.Text == text && (view.Statuses[i].Approved || view.Statuses[i].Reason != workspace.RuleWaitingNotApproved) {
			h.t.Fatalf("fixture: %q should wait for approval here, got %+v", text, view.Statuses[i])
		}
	}
}

// rulesJourneyFixture is a Home that reads song details, with a fed folder to
// read and seven rows to fill: its first turn after a scan has the reading,
// then the fill request; the brief is the second turn, when the fill ends.
func rulesJourneyFixture(t *testing.T) (*runFixture, *homeRules) {
	t.Helper()
	f, _, _ := newFillTurnFixture(t, acceptedFill)
	withFill := f.runner.host.Tools
	f.runner.host.Tools = func(authority ManagerAuthority) []toolapi.Tool {
		return append(withFill(authority), readingTools(f.library)(authority)[:2]...)
	}
	f.runner.host.Guidance = func(context.Context, ManagerAuthority) string { return readingGuidance }
	return f, withHomeRules(t, f)
}

func outlineStep() modelStep {
	return callTools(toolCall("outline", readingOutlineTool, map[string]any{}))
}

// keepTop suggests keeping the whole fed folder, by the ID the outline gave.
func keepTop(t *testing.T) modelStep {
	return func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
		var outline Outline
		if err := json.Unmarshal([]byte(request.Messages[len(request.Messages)-1].Content), &outline); err != nil || len(outline.Nodes) == 0 {
			t.Fatalf("outline to the model: %v", err)
		}
		return callTools(toolCall("suggest", readingSuggestTool, map[string]any{"rulings": []RulingInput{
			{ID: outline.Nodes[0].ID, Verdict: VerdictKept}}}))(ctx, request)
	}
}

// journey runs the first turn (reading, fill request) and the second (the
// brief after the fill) and returns every request the model was sent.
func journey(t *testing.T, f *runFixture, steps ...modelStep) []llm.ChatRequest {
	t.Helper()
	f.chat.steps = steps
	if run := f.run(t); run.Status != runFinished || run.Reason != runFilling {
		t.Fatalf("first turn = %+v", run)
	}
	f.fillEnds("fill-1")
	if after := f.receipt(t).AfterFill; after == nil || after.Status != runFinished || f.doc(t).CollectionBrief == nil {
		t.Fatalf("second turn = %+v", after)
	}
	if f.chat.calls() != 4 {
		t.Fatalf("model calls = %d", f.chat.calls())
	}
	return f.chat.requests
}

// partInstructions is each request's part, as today's turn writes it.
var partInstructions = []string{managerReadingSystemPrompt + readingGuidance, managerReadingSystemPrompt + readingGuidance,
	managerFillSystemPrompt, managerBriefSystemPrompt}

func TestManagerRules_EveryCallOfBothTurnsCarriesTheApprovedRulesWholeAndInOrder(t *testing.T) {
	f, rules := rulesJourneyFixture(t)
	rules.add("Leave the folder Live sets out of this Home's songs.", "Call a song by its folder name.")
	rules.waiting("Copied from another computer and still waiting here.")
	long := "Never group songs by year. " + strings.Repeat("Keep the owner's own folder names as they are. ", 6)
	long = strings.TrimSpace(long[:workspace.RuleMaxChars])
	rules.add(long)
	added := "Say tempos in words, not numbers."
	requests := journey(t, f, outlineStep(), keepTop(t), func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
		rules.add(added) // While the first turn runs: the next turn has it.
		if running := f.receipt(t); running.Status != runStarted || running.Rules != 0 {
			t.Errorf("a running turn's receipt = %+v", running)
		}
		return askForFill()(ctx, request)
	}, saveBrief(goodBrief))

	first := workspace.RenderUnattendedRulesPromptSection([]string{"Leave the folder Live sets out of this Home's songs.",
		"Call a song by its folder name.", long})
	second := workspace.RenderUnattendedRulesPromptSection([]string{"Leave the folder Live sets out of this Home's songs.",
		"Call a song by its folder name.", long, added})
	for i, request := range requests {
		section := first
		if i == 3 {
			section = second
		}
		if want := partInstructions[i] + "\n\n" + section; request.SystemPrompt != want {
			t.Fatalf("call %d instructions:\n%s\nwant\n%s", i, request.SystemPrompt, want)
		}
		if strings.Contains(request.SystemPrompt, "still waiting here") {
			t.Fatalf("call %d carries a rule waiting for approval", i)
		}
	}
	// The part's own instructions come first and stay whole: the package's
	// guidance is still the reading's, and the rules do not replace it.
	if !strings.Contains(requests[0].SystemPrompt, "Your guidance:\n"+readingGuidance+"\n\n## Workspace Rules") {
		t.Fatalf("reading instructions: %s", requests[0].SystemPrompt)
	}
	// Each receipt keeps how many rules its own turn was given, never their text.
	if run := f.receipt(t); run.Rules != 3 || run.AfterFill == nil || run.AfterFill.Rules != 4 {
		t.Fatalf("receipt = %+v, after fill %+v", run, run.AfterFill)
	}
	// Only the Home's own rules, read once at the start of each turn.
	if len(rules.reads) != 2 || rules.reads[0] != f.scope.HomeID || rules.reads[1] != f.scope.HomeID {
		t.Fatalf("rules were read for %v", rules.reads)
	}
	// No rule's text is written to the Home's records.
	encoded, err := json.Marshal(f.doc(t))
	if err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"Live sets", "folder name", "Never group", added} {
		if strings.Contains(string(encoded), text) {
			t.Fatalf("the Home document holds rule text %q", text)
		}
	}
}

func TestManagerRules_AHomeWithoutRulesSendsTodaysInstructionsByteForByte(t *testing.T) {
	steps := func(t *testing.T) []modelStep {
		return []modelStep{outlineStep(), keepTop(t), askForFill(), saveBrief(goodBrief)}
	}
	f, rules := rulesJourneyFixture(t)
	rules.add("Leave the folder Live sets out of this Home's songs.")
	withRules := journey(t, f, steps(t)...)
	section := workspace.RenderUnattendedRulesPromptSection([]string{"Leave the folder Live sets out of this Home's songs."})

	for name, set := range map[string]func(*runFixture, *homeRules){
		"no rules":           func(*runFixture, *homeRules) {},
		"only a waiting one": func(_ *runFixture, rules *homeRules) { rules.waiting("Leave the folder Live sets out.") },
		"memory unreadable": func(f *runFixture, _ *homeRules) {
			f.runner.host.Rules = func(string) ([]string, error) { return nil, errors.New("memory could not be read") }
		},
		"no reader": func(f *runFixture, _ *homeRules) { f.runner.host.Rules = nil },
	} {
		f, rules := rulesJourneyFixture(t)
		set(f, rules)
		without := journey(t, f, steps(t)...)
		// A turn that ran without rules, whatever the reason, says none, and its
		// receipt is shaped as before.
		run := f.receipt(t)
		if encoded, _ := json.Marshal(run); run.Rules != 0 || run.AfterFill.Rules != 0 || strings.Contains(string(encoded), `"rules"`) {
			t.Fatalf("%s: receipt = %s", name, encoded)
		}
		for i, request := range without {
			if request.SystemPrompt != partInstructions[i] {
				t.Fatalf("%s: call %d instructions changed:\n%s", name, i, request.SystemPrompt)
			}
			// Nothing else differs from the turn with a rule: the same request, the
			// same tools, and the rules only after the part's own instructions.
			if request.Messages[0].Content != withRules[i].Messages[0].Content || offeredTools(request) != offeredTools(withRules[i]) ||
				withRules[i].SystemPrompt != request.SystemPrompt+"\n\n"+section {
				t.Fatalf("%s: call %d differs from the turn with rules beyond the rules", name, i)
			}
		}
	}

	// A Home that does not read song details makes suggestions: the same holds.
	plain := newRunFixture(t)
	plain.chat.steps = []modelStep{callTools(toolCall("1", "home_library_search", map[string]any{}))}
	if _, err := plain.runner.Run(context.Background(), plain.scope.HomeID, plain.scanID); err != nil {
		t.Fatal(err)
	}
	ruled := newRunFixture(t)
	withHomeRules(t, ruled).add("Leave the folder Live sets out of this Home's songs.")
	ruled.chat.steps = plain.chat.steps
	if _, err := ruled.runner.Run(context.Background(), ruled.scope.HomeID, ruled.scanID); err != nil {
		t.Fatal(err)
	}
	if plain.chat.calls() != 2 || ruled.chat.calls() != 2 {
		t.Fatalf("suggestion turns made %d and %d calls", plain.chat.calls(), ruled.chat.calls())
	}
	for i := range 2 {
		if plain.chat.requests[i].SystemPrompt != managerRunSystemPrompt ||
			ruled.chat.requests[i].SystemPrompt != managerRunSystemPrompt+"\n\n"+section {
			t.Fatalf("suggestions call %d: %q / %q", i, plain.chat.requests[i].SystemPrompt, ruled.chat.requests[i].SystemPrompt)
		}
	}
}

// twentyRules is a Home's most: twenty different rules of 300 characters.
func twentyRules() []string {
	rules := make([]string, 0, workspace.MaxWorkspaceRules)
	for i := range workspace.MaxWorkspaceRules {
		text := fmt.Sprintf("Rule %02d: keep the songs in folder %02d together and leave its drafts out. ", i, i) +
			strings.Repeat("Name each group after the folder it came from. ", 7)
		rules = append(rules, strings.TrimSpace(text[:workspace.RuleMaxChars]))
	}
	return rules
}

// costly is a provider that counts every call at base tokens plus what the
// rules it was sent cost.
func costly(base, rulesCost int, step modelStep) modelStep {
	return func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
		response, err := step(ctx, request)
		if response != nil {
			response.Usage = llm.Usage{TotalTokens: base}
			if strings.Contains(request.SystemPrompt, "## Workspace Rules") {
				response.Usage.TotalTokens += rulesCost
			}
		}
		return response, err
	}
}

func TestManagerRules_TwentyFullLengthRulesFitTheTurnAndALoweredBudgetStillBounds(t *testing.T) {
	rules := twentyRules()
	perCall := estimateRulesTokens(workspace.RenderUnattendedRulesPromptSection(rules))
	// Claude counted 1,860 tokens a call for these (findings-home-manager-rules.md).
	if perCall < 1750 || perCall > 2000 {
		t.Fatalf("twenty full-length rules are estimated at %d tokens a call", perCall)
	}
	const base = 6000 // Three such calls fit the default budget; with the rules counted they would not.
	if 3*(base+perCall) <= DefaultManagerTokenBudget {
		t.Fatal("fixture: the rules must be what would push this turn over the budget")
	}
	firstTurn := func(t *testing.T, ruled bool, budget int) (ProposalRun, int) {
		t.Helper()
		f, home := rulesJourneyFixture(t)
		if ruled {
			home.add(rules...)
		}
		if budget > 0 {
			f.runner.host.TokenBudget = func() int { return budget }
		}
		f.chat.steps = []modelStep{costly(base, perCall, outlineStep()), costly(base, perCall, keepTop(t)),
			costly(base, perCall, askForFill())}
		return f.run(t), f.chat.calls()
	}

	without, calls := firstTurn(t, false, 0)
	if without.Status != runFinished || without.Reason != runFilling || calls != 3 || without.Tokens != 3*base {
		t.Fatalf("without rules: %+v, %d calls", without, calls)
	}
	with, calls := firstTurn(t, true, 0)
	if with.Status != runFinished || with.Reason != runFilling || calls != 3 {
		t.Fatalf("a turn that finished without rules did not finish with twenty: %+v, %d calls", with, calls)
	}
	// The receipt keeps the provider's true total, rules included.
	if with.Tokens != 3*(base+perCall) {
		t.Fatalf("tokens = %d, want %d", with.Tokens, 3*(base+perCall))
	}
	// An owner who lowered the budget: the turn ends where it ended without rules.
	lowered, loweredCalls := firstTurn(t, false, 10_000)
	ruled, ruledCalls := firstTurn(t, true, 10_000)
	if lowered.Reason != "token_limit" || ruled.Reason != "token_limit" || loweredCalls != 2 || ruledCalls != 2 {
		t.Fatalf("lowered budget: without %+v (%d calls), with %+v (%d calls)", lowered, loweredCalls, ruled, ruledCalls)
	}
}

// A call that reported no usage (a CLI provider may report none) banks no
// headroom for the calls after it: the rules are taken out of what a call
// reported, never more.
func TestManagerRules_ACallThatReportedNothingBanksNoHeadroom(t *testing.T) {
	rules := twentyRules()
	perCall := estimateRulesTokens(workspace.RenderUnattendedRulesPromptSection(rules))
	f, home := rulesJourneyFixture(t)
	home.add(rules...)
	f.runner.host.TokenBudget = func() int { return 1000 }
	f.chat.steps = []modelStep{costly(0, 0, outlineStep()), costly(0, 0, keepTop(t)), costly(1001+perCall, 0, askForFill())}
	if run := f.run(t); run.Reason != "token_limit" || f.chat.calls() != 3 || run.Tokens != 1001+perCall {
		t.Fatalf("run = %+v, %d calls", run, f.chat.calls())
	}
	if doc := f.doc(t); doc.reading(doc.Digest.RootID) == nil {
		t.Fatal("fixture: the reading should have been saved before the fill call")
	}
}

func TestManagerRules_AManagerWithNoModelIsSkippedWithoutReadingRules(t *testing.T) {
	f := newRunFixture(t)
	rules := withHomeRules(t, f)
	rules.add("Leave the folder Live sets out of this Home's songs.")
	f.runner.host.Model = func(context.Context, string, string) (ManagerChat, string, error) { return nil, "", ErrNoManagerModel }
	run, err := f.runner.Run(context.Background(), f.scope.HomeID, f.scanID)
	if err != nil || run.Status != runSkipped || run.Reason != "no_model" || f.chat.calls() != 0 || len(rules.reads) != 0 || run.Rules != 0 {
		t.Fatalf("run = %+v %v, reads %v", run, err, rules.reads)
	}
}

// A turn that a newer scan replaced before any model call was given no rules,
// and says so; the newer scan's turn counts its own.
func TestManagerRules_ATurnSupersededBeforeAnyCallWasGivenNone(t *testing.T) {
	f, fills, _ := newFillTurnFixture(t, acceptedFill)
	withHomeRules(t, f).add("Leave the folder Live sets out of this Home's songs.")
	f.chat.steps = []modelStep{askForFill()}
	var newer Scan
	fills.during = func() { newer = scanRoot(t, f.roots, f.scope, f.doc(t).Roots[0].ID, "newer-scan") }
	if run := f.run(t); run.Status != runSkipped || run.Reason != "superseded" || run.Rules != 0 || f.chat.calls() != 0 {
		t.Fatalf("superseded turn = %+v", run)
	}
	run, err := f.runner.Run(context.Background(), f.scope.HomeID, newer.ID)
	if err != nil || run.Reason != runFilling || run.Rules != 1 {
		t.Fatalf("newer scan = %+v, %v", run, err)
	}
}

func TestEstimateRulesTokens_CountsOtherScriptsByCharacter(t *testing.T) {
	if got := estimateRulesTokens(strings.Repeat("a", 700)); got != 200 {
		t.Fatalf("ascii = %d", got)
	}
	if got := estimateRulesTokens(strings.Repeat("曲", 300)); got != 375 {
		t.Fatalf("other script = %d", got)
	}
}
