package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

type taskReviewedReader struct {
	calls      int
	workspaces []string
}

func (*taskReviewedReader) AllowsMemory(provider string) bool { return provider == "claude" }

func (s *taskReviewedReader) Section(_ context.Context, userID, workspaceID, instanceID string) (string, error) {
	s.calls++
	s.workspaces = append(s.workspaces, workspaceID)
	if userID == userprofile.LocalUserID && workspaceID == "hq" && instanceID == "entry" {
		return "## Global memory (Personal HQ, user-approved)\n\n- user approved: \"trusted\"", nil
	}
	return "", nil
}

func TestTaskReviewedMemoryUsesResolvedAssigneeAndRawVariableWithoutDuplicate(t *testing.T) {
	folders, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := NewWorkspace(CreateWorkspaceParams{Name: "Home"})
	ws.ID = "hq"
	ws.OwnerUserID = userprofile.LocalUserID
	ws.AgentInstances = []AgentInstance{{ID: "entry", Name: "Atlas", EntryPoint: true}, {ID: "other", Name: "Helper"}}
	if err := folders.Save(ws); err != nil {
		t.Fatal(err)
	}
	spy := &taskReviewedReader{}
	h := &LLMTaskHandler{workspaceStore: folders, reviewedMemory: spy}
	task := Task{ID: "task-1", WorkspaceID: ws.ID, To: "Atlas", Description: "Read the workspace."}
	ctx, recipient := WithMemoryRecipient(context.Background(), "claude", "Atlas", spy)
	denied, _ := WithMemoryRecipient(context.Background(), "openai", "Atlas", spy)
	for _, unauthorized := range []context.Context{context.Background(), denied} {
		base := &resolvedTaskAgent{Agent: &agent.Agent{Settings: types.Settings{SystemPrompt: "Data: {{workspace.memory}}"}}}
		text, _ := h.resolveTaskAgentBasePrompt(unauthorized, base, "Atlas", task)
		if strings.Contains(text+h.buildTaskMemorySection(unauthorized, task, false), "trusted") || spy.calls != 0 {
			t.Fatal("unapproved ticket recipient read reviewed memory")
		}
	}
	if section := h.buildTaskMemorySection(ctx, task, false); strings.Count(section, `user approved: "trusted"`) != 1 {
		t.Fatalf("task reviewed memory missing/duplicated: %q", section)
	}
	ag := &resolvedTaskAgent{Agent: &agent.Agent{Settings: types.Settings{SystemPrompt: "Data: {{workspace.memory}}"}}}
	raw, hadVars := h.resolveTaskAgentBasePrompt(ctx, ag, "Atlas", task)
	if !hadVars || strings.Count(raw, `user approved: "trusted"`) != 1 {
		t.Fatalf("raw task variable missing approved fact: %q", raw)
	}
	if section := h.buildTaskMemorySection(ctx, task, true); strings.Contains(section, "trusted") {
		t.Fatalf("raw variable and structured section would duplicate: %q", section)
	}
	if recipient.Check(ctx, "openai") == nil || recipient.Check(ctx, "claude") != nil {
		t.Fatal("prepared memory allowed a different recipient")
	}
	untrusted := task
	untrusted.To = "Helper"
	if section := h.buildTaskMemorySection(ctx, untrusted, false); strings.Contains(section, "trusted") {
		t.Fatalf("other HQ agent received reviewed memory: %q", section)
	}
	untrusted.To = "Atlas"
	untrusted.AssignedNodeID = "missing-node"
	before := spy.calls
	if section := h.buildTaskMemorySection(ctx, untrusted, false); strings.Contains(section, "trusted") || spy.calls != before {
		t.Fatalf("unresolved assignment reached reader: %q calls=%d", section, spy.calls-before)
	}
}

// Global memory is read by the personal assistant only (global-memory FR 3).
// A project workspace's task prompt never asks for the HQ's reviewed facts and
// never renders a managed ori-hq line, even one copied into its own MEMORY.md.
func TestProjectWorkspaceTaskPromptNeverCarriesGlobalMemory(t *testing.T) {
	folders, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	hq := NewWorkspace(CreateWorkspaceParams{Name: "Home"})
	hq.ID = "hq"
	hq.OwnerUserID = userprofile.LocalUserID
	hq.AgentInstances = []AgentInstance{{ID: "entry", Name: "Atlas", EntryPoint: true}}
	album := NewWorkspace(CreateWorkspaceParams{Name: "Album 3"})
	album.ID = "album"
	album.OwnerUserID = userprofile.LocalUserID
	album.AgentInstances = []AgentInstance{{ID: "scout", Name: "Scout", EntryPoint: true}, {ID: "atlas-copy", Name: "Atlas"}}
	for _, ws := range []*Workspace{hq, album} {
		if err := folders.Save(ws); err != nil {
			t.Fatal(err)
		}
	}
	if err := NewMemoryStore(folders).Append(album.ID, MemoryEntry{
		Type: MemoryTypeFact, Date: "2026-10-17", Provenance: "agent:Scout", Text: "Album masters at -14 LUFS.",
	}); err != nil {
		t.Fatal(err)
	}
	folder, err := folders.GetFolderPath(album.ID)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(folder, MemoryFileName)
	existing, err := os.ReadFile(path) // #nosec G304 -- disposable test workspace
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, append(existing, "- [fact, 2026-10-17, ori-hq:item-1:rev-1] COPIED-MANAGED-LINE\n"...), 0o600); err != nil {
		t.Fatal(err)
	}
	spy := &taskReviewedReader{}
	h := &LLMTaskHandler{workspaceStore: folders, reviewedMemory: spy}
	for _, assignee := range []string{"Scout", "Atlas"} {
		ctx, _ := WithMemoryRecipient(context.Background(), "claude", assignee, spy)
		task := Task{ID: "task-1", WorkspaceID: album.ID, To: assignee, Description: "Plan the mix."}
		structured := h.buildTaskMemorySection(ctx, task, false)
		ag := &resolvedTaskAgent{Agent: &agent.Agent{Settings: types.Settings{SystemPrompt: "Data: {{workspace.memory}}"}}}
		raw, _ := h.resolveTaskAgentBasePrompt(ctx, ag, assignee, task)
		for _, text := range []string{structured, raw} {
			if !strings.Contains(text, "-14 LUFS") {
				t.Fatalf("%s lost its own workspace memory: %q", assignee, text)
			}
			for _, leaked := range []string{"trusted", "reviewed facts", "Global memory", "ori-hq:", "COPIED-MANAGED-LINE"} {
				if strings.Contains(text, leaked) {
					t.Fatalf("%s in a project workspace received %q: %q", assignee, leaked, text)
				}
			}
		}
	}
	for _, asked := range spy.workspaces {
		if asked == hq.ID {
			t.Fatalf("a project workspace task asked for the HQ's reviewed facts: %v", spy.workspaces)
		}
	}
}

type reviewedTicketCapture struct {
	fakeLocalProvider
	prompt string
}

func (p *reviewedTicketCapture) Chat(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
	p.prompt = req.SystemPrompt + "\n" + req.Messages[0].Content
	return &llm.ChatResponse{Content: "done"}, p.err
}

func TestReviewedMemoryIsRebuiltOnTicketFallback(t *testing.T) {
	folders, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := NewWorkspace(CreateWorkspaceParams{Name: "Home"})
	ws.ID = "hq"
	ws.OwnerUserID = userprofile.LocalUserID
	ws.AgentInstances = []AgentInstance{{ID: "entry", Name: "Atlas", EntryPoint: true}}
	if err := folders.Save(ws); err != nil {
		t.Fatal(err)
	}
	if err := NewMemoryStore(folders).Append(ws.ID, MemoryEntry{Type: MemoryTypeFact, Date: "2026-12-01", Provenance: "user", Text: "Ordinary workspace note"}); err != nil {
		t.Fatal(err)
	}
	for _, base := range []string{"", "Use {{workspace.memory}}"} {
		for _, allowed := range []bool{true, false} {
			settings := types.Settings{Provider: "lmstudio", Model: "local-first", FallbackProvider: "mlx_lm", FallbackModel: "local-second", SystemPrompt: base}
			if err := folders.SaveWorkspaceAgent(ws.ID, "Atlas", &agent.Agent{Settings: settings}); err != nil {
				t.Fatal(err)
			}
			primary, alternate := &reviewedTicketCapture{}, &reviewedTicketCapture{}
			primary.name, alternate.name = "claude", "openai"
			if !allowed {
				primary.name, alternate.name = alternate.name, primary.name
			}
			primary.err = errors.New("dial tcp 127.0.0.1:11434: connect: connection refused")
			factory := llm.NewFactory()
			factory.Register("lmstudio", primary)
			factory.Register("mlx_lm", alternate)
			h := &LLMTaskHandler{workspaceStore: folders, reviewedMemory: &taskReviewedReader{}, llmFactory: factory}
			task := Task{ID: "ticket", WorkspaceID: ws.ID, To: "Atlas", Description: "Plan the week.", DisableTools: true}
			if _, err := h.ExecuteTask(context.Background(), "Atlas", task); err != nil {
				t.Fatal(err)
			}
			for _, p := range []*reviewedTicketCapture{primary, alternate} {
				if !strings.Contains(p.prompt, "Ordinary workspace note") || strings.Contains(p.prompt, "trusted") != (p.name == "claude") {
					t.Fatalf("base %q recipient %s saw ordinary=%v approved=%v", base, p.name, strings.Contains(p.prompt, "Ordinary workspace note"), strings.Contains(p.prompt, "trusted"))
				}
			}
		}
	}
}
