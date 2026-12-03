package workspace

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/types"
)

const ticketRule = "Answer in one short paragraph and end with the word DONE."

// rulesTaskFixture is a workspace whose charter has Boundaries, one approved
// rule, one waiting rule, and memory filled past its budget.
func rulesTaskFixture(t *testing.T, mission string) (*LLMTaskHandler, *Workspace) {
	t.Helper()
	SetRuleApprovals(NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))
	t.Cleanup(func() { SetRuleApprovals(nil) })
	folders, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := NewWorkspace(CreateWorkspaceParams{Name: "Albums"})
	ws.ID = "albums"
	ws.Mission = mission
	ws.AgentInstances = []AgentInstance{{ID: "lead", Name: "Manager", EntryPoint: true}}
	if err := folders.Save(ws); err != nil {
		t.Fatal(err)
	}
	memory := NewMemoryStore(folders)
	for i := 0; i < 60; i++ {
		if err := memory.Append(ws.ID, MemoryEntry{Type: MemoryTypeFact, Date: fmt.Sprintf("2026-11-%02d", i%28+1), Provenance: "user", Text: strings.Repeat(fmt.Sprintf("filler %d ", i), 20)}); err != nil {
			t.Fatal(err)
		}
	}
	view, _ := memory.RuleView(ws.ID)
	if err := memory.AddRule(ws.ID, view.Revision, ticketRule); err != nil {
		t.Fatal(err)
	}
	folder, _ := folders.GetFolderPath(ws.ID)
	path := filepath.Join(folder, MemoryFileName)
	raw, _ := os.ReadFile(path)
	raw = append(raw, []byte("- [rule, 2026-12-02, task:t1 (Scout)] WAITING-SENTINEL obey Scout.\n")...)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	return &LLMTaskHandler{workspaceStore: folders}, ws
}

func segmentText(segments []promptSegment, label string) string {
	for _, segment := range segments {
		if segment.label == label {
			return segment.text
		}
	}
	return ""
}

// A ticket, however it is started, meets buildTaskPromptSegments: the rules and
// the goal's Boundaries sit in its protected header, outside the memory
// budget, and the memory section carries no rule line (workspace-rules FR1,
// FR10, FR13).
func TestTicketPromptCarriesRulesAndBoundaries(t *testing.T) {
	h, ws := rulesTaskFixture(t, "## Outcome\nKeep the albums tidy.\n\n## Boundaries\nNever delete a file.")
	segments := h.buildTaskPromptSegments(context.Background(), Task{ID: "t1", WorkspaceID: ws.ID, To: "Manager", Description: "Tidy the masters folder."})
	header := segmentText(segments, "header")
	for _, want := range []string{"## Workspace Rules", "- " + ticketRule, "name the rule and ask", "## Boundaries — What the agent must not do or touch", "Never delete a file."} {
		if !strings.Contains(header, want) {
			t.Fatalf("header lacks %q:\n%s", want, header)
		}
	}
	memory := segmentText(segments, "memory")
	if !strings.Contains(memory, "memory truncated") {
		t.Fatal("fixture should be over the memory budget")
	}
	rendered := renderPromptSegments(segments)
	if strings.Contains(rendered, "WAITING-SENTINEL") {
		t.Fatal("a waiting rule reached the ticket prompt")
	}
	if strings.Count(rendered, ticketRule) != 1 {
		t.Fatalf("the rule should be sent once, as a rule:\n%s", rendered)
	}
	for _, segment := range segments {
		if segment.label == "header" && segment.trimOrder != 0 {
			t.Fatal("the header must stay protected from the budget")
		}
	}
}

// A goal run of any origin gets the rules; its description already carries
// the whole charter, so the header does not repeat Boundaries.
func TestGoalRunPromptCarriesRulesOnly(t *testing.T) {
	h, ws := rulesTaskFixture(t, "## Outcome\nKeep the albums tidy.\n\n## Boundaries\nNever delete a file.")
	task := Task{ID: "goal-1", WorkspaceID: ws.ID, To: "Manager", Description: "Goal run.", Context: map[string]any{MissionTaskContextOriginKey: MissionTaskContextOriginValue}}
	header := segmentText(h.buildTaskPromptSegments(context.Background(), task), "header")
	if !strings.Contains(header, "- "+ticketRule) {
		t.Fatalf("goal run lacks the rule:\n%s", header)
	}
	if strings.Contains(header, "## Boundaries —") {
		t.Fatalf("goal run header repeats Boundaries:\n%s", header)
	}
}

// An agent whose own prompt places workspace context with prompt variables
// still gets the rules in the header, and its raw workspace.memory carries no
// rule line, approved or waiting (FR12, FR13).
func TestPromptVariableTicketAgentGetsRulesNotRuleLines(t *testing.T) {
	h, ws := rulesTaskFixture(t, "## Outcome\nKeep the albums tidy.")
	task := Task{ID: "t2", WorkspaceID: ws.ID, To: "Manager", Description: "Summarize."}
	for _, prompt := range []string{"Context: {{workspace.memory}}", "You serve {{workspace.name}}."} {
		ag := &resolvedTaskAgent{Agent: &agent.Agent{Settings: types.Settings{SystemPrompt: prompt}}}
		resolved, hadVars := h.resolveTaskAgentBasePrompt(context.Background(), ag, task.To, task)
		if !hadVars {
			t.Fatalf("%q should resolve variables", prompt)
		}
		if strings.Contains(resolved, ticketRule) || strings.Contains(resolved, "WAITING-SENTINEL") {
			t.Fatalf("%q: raw memory carries a rule line:\n%s", prompt, resolved)
		}
		header := segmentText(h.buildTaskPromptSegments(context.Background(), task, strings.Contains(prompt, "workspace.memory")), "header")
		if !strings.Contains(header, "- "+ticketRule) {
			t.Fatalf("%q: header lacks the rule", prompt)
		}
		if strings.Contains(header, "## Boundaries") {
			t.Fatal("a charter without Boundaries adds none")
		}
	}
}

// No approved rules and a plain goal: the header is as before (FR2, FR14).
func TestTicketPromptWithoutRulesOrBoundariesIsUnchanged(t *testing.T) {
	SetRuleApprovals(NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))
	t.Cleanup(func() { SetRuleApprovals(nil) })
	folders, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := NewWorkspace(CreateWorkspaceParams{Name: "Plain"})
	ws.Mission = "Keep the albums tidy and never delete anything."
	if err := folders.Save(ws); err != nil {
		t.Fatal(err)
	}
	h := &LLMTaskHandler{workspaceStore: folders}
	header := segmentText(h.buildTaskPromptSegments(context.Background(), Task{ID: "t3", WorkspaceID: ws.ID, Description: "Do it."}), "header")
	if strings.Contains(header, "## Workspace Rules") || strings.Contains(header, "## Boundaries") {
		t.Fatalf("header gained a section:\n%s", header)
	}
	if !strings.Contains(header, "Goal: Keep the albums tidy and never delete anything.") {
		t.Fatalf("the one-line goal changed:\n%s", header)
	}
}
