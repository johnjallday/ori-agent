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
	store := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Private workspace", Agents: []string{"Avery"}})
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	lead := &agent.Agent{Settings: types.Settings{Provider: provider, Model: model, SystemPrompt: "private agent instructions"}}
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
			answer, err := b.suggestDownloadFolders(t.Context(), id, brandSelection)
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
		a, err := b.suggestDownloadFolders(t.Context(), id, brandSelection)
		if (tc.valid && (err != nil || len(a.Choices) != 1 || a.Choices["plan.pdf"] != "")) || (!tc.valid && !errors.Is(err, workspace.ErrFolderSuggestionReply)) {
			t.Fatalf("%q: got %+v, %v", tc.text, a, err)
		}
		if len(p.requests) != 1 || !p.requests[0].Isolated || !p.requests[0].SingleAttempt || p.requests[0].ProviderConfiguration != "test-endpoint" || p.requests[0].MaxTokens != 4096 || llm.CheckIsolatedRequest(p.requests[0]) != nil {
			t.Fatalf("unexpected skill call: %+v", p.requests)
		}
	}
}

func TestFolderSuggestionSkillNeverStartsAnOrdinaryCLISession(t *testing.T) {
	for _, p := range []llm.Provider{&llm.CodexProvider{}, &llm.ClaudeCodeProvider{}} {
		b, id := suggestionLead(t, p.Name(), "my-model")
		b.llmFactory.Register(p.Name(), p)
		answer, err := b.suggestDownloadFolders(t.Context(), id, brandSelection)
		if !errors.Is(err, workspace.ErrFolderSuggestionUnsupported) || answer.Provider == "" || answer.Lead != "Avery" || answer.Choices != nil {
			t.Fatalf("%s: %+v, %v", p.Name(), answer, err)
		}
	}
}
