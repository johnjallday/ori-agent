package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func suggestionLead(t *testing.T, provider, model string) (*ServerBuilder, string) {
	t.Helper()
	return suggestionLeadWith(t, types.Settings{Provider: provider, Model: model})
}

func suggestionLeadWith(t *testing.T, settings types.Settings) (*ServerBuilder, string) {
	t.Helper()
	store := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Private workspace", Agents: []string{"Avery"}})
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	settings.SystemPrompt = "private agent instructions"
	lead := &agent.Agent{Settings: settings}
	if err := store.SaveWorkspaceAgent(ws.ID, "Avery", lead); err != nil {
		t.Fatal(err)
	}
	return &ServerBuilder{workspaceStore: store, st: &journeyAgentStore{}, llmFactory: llm.NewFactory()}, ws.ID
}

var brandSelection = workspace.FolderSuggestionInput{Files: []workspace.FolderSuggestionFile{{Name: "plan.pdf", Type: ".pdf"}}, Folders: []string{"Brand"}}

func TestFolderSuggestionSkillUsesWorkspaceLeadOnLocalChatProviders(t *testing.T) {
	const model = "claude-looking-local-alias"
	for _, provider := range []string{"ollama", "lmstudio", "mlx_lm"} {
		t.Run(provider, func(t *testing.T) {
			var calls atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				var req struct {
					Model    string
					Messages []struct{ Role, Content string }
					Tools    []json.RawMessage
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Model != model || len(req.Tools) != 0 || len(req.Messages) != 2 {
					t.Errorf("unexpected turn: %+v, %v", req, err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				want, _ := json.Marshal(brandSelection)
				if req.Messages[0].Role != "system" || !strings.Contains(req.Messages[0].Content, "name: suggest-folders") || strings.Contains(req.Messages[0].Content, "private agent instructions") || req.Messages[1].Role != "user" || req.Messages[1].Content != string(want) {
					t.Errorf("skill or metadata boundary changed: %+v", req.Messages)
				}
				w.Header().Set("Content-Type", "application/json")
				message := `{"role":"assistant","content":"{\"plan.pdf\":\"Brand\"}"}`
				if provider == "ollama" {
					_, _ = fmt.Fprintf(w, `{"message":%s,"done":true}`, message)
				} else {
					_, _ = fmt.Fprintf(w, `{"choices":[{"message":%s,"finish_reason":"stop"}]}`, message)
				}
			}))
			defer srv.Close()
			b, id := suggestionLead(t, provider, model)
			config := llm.ProviderConfig{BaseURL: srv.URL}
			var p llm.Provider
			switch provider {
			case "ollama":
				p = llm.NewOllamaProvider(config)
			case "lmstudio":
				p = llm.NewLMStudioProvider(config)
			default:
				p = llm.NewMLXLMProvider(config)
			}
			b.llmFactory.Register(provider, p)
			answer, err := b.suggestDownloadFolders(t.Context(), id, "Avery", brandSelection)
			if err != nil || answer.Lead != "Avery" || answer.Choices["plan.pdf"] != "Brand" || calls.Load() != 1 {
				t.Fatalf("%+v, %v (%d calls)", answer, err, calls.Load())
			}
		})
	}
}

type suggestionTextProvider struct {
	capturingChatProvider
	response llm.ChatResponse
}

func (*suggestionTextProvider) Capabilities() llm.ProviderCapabilities {
	return llm.ProviderCapabilities{SupportsIsolatedChat: true}
}
func (*suggestionTextProvider) BoundedTextConfiguration() string { return "test-endpoint" }
func (p *suggestionTextProvider) Chat(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
	p.requests = append(p.requests, req)
	return &p.response, nil
}

func TestFolderSuggestionSkillDistinguishesNoDecisionFromStay(t *testing.T) {
	for _, tc := range []struct {
		text  string
		valid bool
	}{
		{`{}`, false}, {`null`, false}, {`{"plan.pdf":null}`, false}, {`{"other.pdf":"Brand"}`, false},
		{`{"plan.pdf":""}`, true}, {"```json\n{\"plan.pdf\":\"\"}\n```", true},
	} {
		// A newly registered local adapter need not be on Files' list. The
		// reviewed endpoint, isolation and bounded call are still mandatory.
		b, id := suggestionLead(t, "custom-local", "not-catalogued")
		p := &suggestionTextProvider{response: llm.ChatResponse{Content: tc.text}}
		b.llmFactory.Register("custom-local", p)
		a, err := b.suggestDownloadFolders(t.Context(), id, "Avery", brandSelection)
		if (tc.valid && (err != nil || len(a.Choices) != 1 || a.Choices["plan.pdf"] != "")) || (!tc.valid && !errors.Is(err, workspace.ErrFolderSuggestionReply)) {
			t.Fatalf("%q: got %+v, %v", tc.text, a, err)
		}
		if len(p.requests) != 1 || !p.requests[0].Isolated || !p.requests[0].SingleAttempt || p.requests[0].ProviderConfiguration != "test-endpoint" || p.requests[0].MaxTokens != 4096 || llm.CheckIsolatedRequest(p.requests[0]) != nil {
			t.Fatalf("unexpected skill call: %+v", p.requests)
		}
	}
}

// A reply to the proposal is one more names-only turn: the same selection,
// the current draft and the person's words, without the conversation, the
// lead's own instructions or tools.
func TestFolderSuggestionRevisionSendsOnlyTheDraftAndTheReply(t *testing.T) {
	b, id := suggestionLead(t, "custom-local", "m")
	p := &suggestionTextProvider{response: llm.ChatResponse{Content: `{"plan.pdf":""}`}}
	b.llmFactory.Register("custom-local", p)
	revision := brandSelection
	revision.Current = map[string]string{"plan.pdf": "Brand"}
	revision.Instruction = "Only use existing folders"
	if _, err := b.suggestDownloadFolders(t.Context(), id, "Avery", revision); err != nil {
		t.Fatal(err)
	}
	req := p.requests[0]
	want := `{"files":[{"name":"plan.pdf","type":".pdf"}],"existing_folders":["Brand"],"current_proposal":{"plan.pdf":"Brand"},"instruction":"Only use existing folders"}`
	if len(req.Messages) != 1 || req.Messages[0].Content != want || req.SystemPrompt != folderSuggestionSkill || len(req.Tools) != 0 || strings.Contains(req.SystemPrompt, "private agent instructions") {
		t.Fatalf("revision turn: %+v", req)
	}
	if !strings.Contains(folderSuggestionSkill, "current_proposal") || !strings.Contains(folderSuggestionSkill, "Only use existing folders") {
		t.Fatal("the skill does not explain a revision")
	}
	// A chosen folder's folders belong to it and are written with one "/".
	if !strings.Contains(folderSuggestionSkill, "`chosen_folder`") || !strings.Contains(folderSuggestionSkill, "`Music/Demos`") || !strings.Contains(folderSuggestionSkill, "never a catch-all") && !strings.Contains(folderSuggestionSkill, "Never use a catch-all") {
		t.Fatal("the skill does not explain a chosen folder, or lost a rule")
	}
}

// The lead answers with choices and one short reason per destination. Reasons
// are plain text, one line, capped; a reply without them (the older plain
// map) still works; a reply that misses a file is still unusable.
func TestFolderSuggestionReplyCarriesShortPlainReasons(t *testing.T) {
	input := workspace.FolderSuggestionInput{Files: []workspace.FolderSuggestionFile{{Name: "plan.pdf", Type: ".pdf"}, {Name: "scan-008.pdf", Type: ".pdf"}}, Folders: []string{"Brand"}}
	long := strings.Repeat("word ", 60)
	reply := `{"choices":{"plan.pdf":"Brand","scan-008.pdf":""},"reasons":{"Brand":"The plan\nis brand work.","":"No clue in the name.","Other":` + `"` + long + `","Bad":7}}`
	answer, err := parseFolderSuggestion(reply, input)
	if err != nil || answer.Choices["plan.pdf"] != "Brand" || answer.Choices["scan-008.pdf"] != "" {
		t.Fatalf("%+v, %v", answer, err)
	}
	if answer.Reasons["Brand"] != "The plan is brand work." || answer.Reasons[""] != "No clue in the name." {
		t.Fatalf("reasons: %#v", answer.Reasons)
	}
	if other := []rune(answer.Reasons["Other"]); len(other) != folderReasonMax || other[len(other)-1] != '…' {
		t.Fatalf("a long reason is not capped: %q", answer.Reasons["Other"])
	}
	if _, ok := answer.Reasons["Bad"]; ok {
		t.Fatal("a reason that is not text was kept")
	}
	plain, err := parseFolderSuggestion("```json\n{\"plan.pdf\":\"Brand\",\"scan-008.pdf\":\"\"}\n```", input)
	if err != nil || plain.Choices["plan.pdf"] != "Brand" || plain.Reasons != nil {
		t.Fatalf("the plain map: %+v, %v", plain, err)
	}
	for _, bad := range []string{`{"choices":{"plan.pdf":"Brand"},"reasons":{}}`, `{"choices":{"plan.pdf":"Brand","scan-008.pdf":null}}`, `{"reasons":{"":"x"}}`, `[]`, `null`} {
		if _, err := parseFolderSuggestion(bad, input); !errors.Is(err, workspace.ErrFolderSuggestionReply) {
			t.Fatalf("%s => %v", bad, err)
		}
	}
}

func TestFolderSuggestionSkillNeverStartsAnOrdinaryCLISession(t *testing.T) {
	// Claude Code has no tool-free posture; a Codex provider whose CLI cannot
	// take the isolated posture reports no isolated chat at all.
	for _, p := range []llm.Provider{&llm.CodexProvider{}, &llm.ClaudeCodeProvider{}} {
		b, id := suggestionLead(t, p.Name(), "my-model")
		b.llmFactory.Register(p.Name(), p)
		answer, err := b.suggestDownloadFolders(t.Context(), id, "Avery", brandSelection)
		if !errors.Is(err, workspace.ErrFolderSuggestionUnsupported) || answer.Provider == "" || answer.Lead != "Avery" || answer.Choices != nil {
			t.Fatalf("%s: %+v, %v", p.Name(), answer, err)
		}
	}
}

// isolatedCLIProvider stands in for a CLI provider that can take the isolated
// posture but enforces no token cap: it is not a BoundedTextProvider.
type isolatedCLIProvider struct {
	capturingChatProvider
	content string
	err     error
}

func (*isolatedCLIProvider) Capabilities() llm.ProviderCapabilities {
	return llm.ProviderCapabilities{SupportsIsolatedChat: true}
}
func (p *isolatedCLIProvider) Chat(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
	p.requests = append(p.requests, req)
	if p.err != nil {
		return nil, p.err
	}
	return &llm.ChatResponse{Content: p.content}, nil
}

// Codex is accepted for this names-only call on its narrower promise: one
// isolated, single-attempt call, the lead's own model, no pinned destination
// and no token cap it could not enforce.
func TestFolderSuggestionSkillAcceptsCodexOnlyOnTheNamesOnlyPromise(t *testing.T) {
	b, id := suggestionLeadWith(t, types.Settings{Provider: "codex", Model: "gpt-6-luna", ReasoningEffort: "low"})
	p := &isolatedCLIProvider{content: `{"plan.pdf":"Brand"}`}
	b.llmFactory.Register("codex", p)
	answer, err := b.suggestDownloadFolders(t.Context(), id, "Avery", brandSelection)
	if err != nil || answer.Provider != "Codex" || answer.Choices["plan.pdf"] != "Brand" {
		t.Fatalf("%+v, %v", answer, err)
	}
	want, _ := json.Marshal(brandSelection)
	if len(p.requests) != 1 {
		t.Fatalf("%d calls", len(p.requests))
	}
	req := p.requests[0]
	if !req.Isolated || !req.SingleAttempt || req.Model != "gpt-6-luna" || req.ReasoningEffort != "low" || req.ProviderConfiguration != "" || req.MaxTokens != 0 ||
		req.SystemPrompt != folderSuggestionSkill || len(req.Messages) != 1 || req.Messages[0].Content != string(want) || llm.CheckIsolatedRequest(req) != nil {
		t.Fatalf("unexpected call: %+v", req)
	}

	// A configured output limit cannot be enforced: declined before sending.
	b, id = suggestionLeadWith(t, types.Settings{Provider: "codex", Model: "gpt-6-luna", MaxOutputTokens: 500})
	p = &isolatedCLIProvider{content: `{"plan.pdf":"Brand"}`}
	b.llmFactory.Register("codex", p)
	if answer, err := b.suggestDownloadFolders(t.Context(), id, "Avery", brandSelection); !errors.Is(err, workspace.ErrFolderSuggestionCap) || answer.Choices != nil || len(p.requests) != 0 {
		t.Fatalf("capped lead: %+v, %v, %d calls", answer, err, len(p.requests))
	}

	// The CLI's refusal over the user's own instructions keeps its reason.
	b, id = suggestionLead(t, "codex", "gpt-6-luna")
	p = &isolatedCLIProvider{err: fmt.Errorf("%w: %w", llm.ErrIsolationUnsupported, llm.ErrCodexUserInstructions)}
	b.llmFactory.Register("codex", p)
	if _, err := b.suggestDownloadFolders(t.Context(), id, "Avery", brandSelection); !errors.Is(err, workspace.ErrFolderSuggestionUserInstructions) {
		t.Fatalf("global instructions: %v", err)
	}

	// The same narrower promise is not extended to any other CLI provider.
	b, id = suggestionLead(t, "claude_code", "my-model")
	p = &isolatedCLIProvider{content: `{"plan.pdf":"Brand"}`}
	b.llmFactory.Register("claude_code", p)
	if _, err := b.suggestDownloadFolders(t.Context(), id, "Avery", brandSelection); !errors.Is(err, workspace.ErrFolderSuggestionUnsupported) || len(p.requests) != 0 {
		t.Fatalf("another CLI: %v, %d calls", err, len(p.requests))
	}
}
