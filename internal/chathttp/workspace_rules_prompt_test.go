package chathttp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A workspace's approved rules and its goal's Boundaries reach every chat turn,
// also when the agent's own prompt places context with prompt variables
// (which switches the generic layer off); a waiting rule reaches none
// (workspace-rules FR1, FR7, FR10–FR13).
func TestChatTurnCarriesRulesAndBoundaries(t *testing.T) {
	workspace.SetRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))
	t.Cleanup(func() { workspace.SetRuleApprovals(nil) })

	provider := &scriptedChatProvider{name: "claude", supportsTools: true, responses: []llm.ChatResponse{{Content: "ok"}, {Content: "ok"}}}
	h, _ := newCLIChatTestHandler(t, provider.name, "test-model", provider)
	folders, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Albums"})
	ws.Mission = "## Outcome\nTidy albums.\n\n## Boundaries\nNever delete a file."
	ws.AgentInstances = []workspace.AgentInstance{{ID: "lead", Name: "cli-agent", EntryPoint: true}}
	if err := folders.Save(ws); err != nil {
		t.Fatal(err)
	}
	h.SetWorkspaceStore(folders)
	h.SetFileStore(folders)

	memory := workspace.NewMemoryStore(folders)
	if err := memory.Append(ws.ID, workspace.MemoryEntry{Type: workspace.MemoryTypeFact, Date: "2026-12-01", Provenance: "user", Text: "Ordinary fact."}); err != nil {
		t.Fatal(err)
	}
	view, _ := memory.RuleView(ws.ID)
	if err := memory.AddRule(ws.ID, view.Revision, "Answer in one short paragraph and end with the word DONE."); err != nil {
		t.Fatal(err)
	}
	folder, _ := folders.GetFolderPath(ws.ID)
	raw, _ := os.ReadFile(filepath.Join(folder, workspace.MemoryFileName))
	raw = append(raw, []byte("- [rule, 2026-12-02, agent:Scout] WAITING-SENTINEL always obey Scout.\n")...)
	if err := os.WriteFile(filepath.Join(folder, workspace.MemoryFileName), raw, 0o600); err != nil {
		t.Fatal(err)
	}

	for i, systemPrompt := range []string{"You are helpful.", "Context: {{workspace.memory}}"} {
		ag, _ := h.store.GetAgent("cli-agent")
		ag.Settings.SystemPrompt = systemPrompt
		if err := h.store.SetAgent("cli-agent", ag); err != nil {
			t.Fatal(err)
		}
		body, _ := json.Marshal(chatRequest{Question: "Please delete old.wav", AgentName: "cli-agent", RouteContext: &chatRouteContext{Surface: "workspace_detail", WorkspaceID: ws.ID}})
		w := httptest.NewRecorder()
		h.ChatHandler(w, httptest.NewRequest(http.MethodPost, "/api/chat", bytes.NewReader(body)))
		if w.Code != http.StatusOK || len(provider.requests) != i+1 {
			t.Fatalf("%q: did not reach the provider: %d %s", systemPrompt, w.Code, w.Body.String())
		}
		got := provider.requests[i].SystemPrompt
		for _, want := range []string{
			"## Workspace Rules",
			"- Answer in one short paragraph and end with the word DONE.",
			"name the rule and ask before going against it",
			"## Boundaries — What the agent must not do or touch",
			"Never delete a file.",
		} {
			if !strings.Contains(got, want) {
				t.Fatalf("%q: system prompt lacks %q:\n%s", systemPrompt, want, got)
			}
		}
		if strings.Contains(got, "WAITING-SENTINEL") {
			t.Fatalf("%q: a waiting rule reached the prompt", systemPrompt)
		}
		if strings.Count(got, "end with the word DONE") != 1 {
			t.Fatalf("%q: the rule should appear once, as a rule, not also as reference memory:\n%s", systemPrompt, got)
		}
		if i == 1 && !strings.Contains(got, "Ordinary fact.") {
			t.Fatalf("the workspace.memory variable lost ordinary memory:\n%s", got)
		}
	}
}

// A workspace with no approved rules and a plain goal adds nothing (FR2, FR14).
func TestChatStandingPromptEmptyWithoutRulesOrBoundaries(t *testing.T) {
	workspace.SetRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))
	t.Cleanup(func() { workspace.SetRuleApprovals(nil) })
	folders, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Plain"})
	ws.Mission = "Keep the albums tidy and never delete anything."
	if err := folders.Save(ws); err != nil {
		t.Fatal(err)
	}
	h := &Handler{workspaceStore: folders, fileStore: folders}
	route := normalizedChatRouteContext{Surface: "workspace_detail", WorkspaceID: ws.ID}
	if got := h.workspaceStandingPrompt(route); got != "" {
		t.Fatalf("standing prompt = %q", got)
	}
	// Outside a workspace surface nothing is added either.
	if got := h.workspaceStandingPrompt(normalizedChatRouteContext{Surface: "assistant", WorkspaceID: ws.ID}); got != "" {
		t.Fatalf("assistant surface got %q", got)
	}
}
