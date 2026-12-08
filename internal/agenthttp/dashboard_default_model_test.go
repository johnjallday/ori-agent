package agenthttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
)

// The Agents page says which model an agent with none of its own runs on:
// Ori's default, beside its own empty model, never instead of it.
func TestDashboard_AnAgentWithoutAModelShowsOrisDefault(t *testing.T) {
	st, err := store.NewFileStore(filepath.Join(t.TempDir(), "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	for name, cfg := range map[string]*store.CreateAgentConfig{
		"Album Manager": {},
		"Coder":         {Model: "gemini-x", LLMProvider: "gemini"},
	} {
		if err := st.CreateAgent(name, cfg); err != nil {
			t.Fatal(err)
		}
	}
	dashboard := NewDashboardHandler(st)
	provider, model := "", ""
	dashboard.SetDefaultModel(func() (string, string) { return provider, model })

	list := func() map[string]AgentListItem {
		rr := httptest.NewRecorder()
		dashboard.ListAgentsWithStats(rr, httptest.NewRequest(http.MethodGet, "/api/agents/dashboard/list", nil))
		var body struct {
			Agents []AgentListItem `json:"agents"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode list: %v (%s)", err, rr.Body.String())
		}
		out := map[string]AgentListItem{}
		for _, item := range body.Agents {
			out[item.Name] = item
		}
		return out
	}

	// No default: nothing to show; the agent needs a model.
	if got := list()["Album Manager"]; got.Model != "" || got.DefaultModel != "" {
		t.Fatalf("with no default: %+v", got)
	}

	provider, model = "claude", "claude-sonnet-5-5"
	items := list()
	if got := items["Album Manager"]; got.Model != "" || got.DefaultProvider != "claude" || got.DefaultModel != "claude-sonnet-5-5" {
		t.Fatalf("hired without a model: %+v", got)
	}
	if got := items["Coder"]; got.Model != "gemini-x" || got.DefaultModel != "" {
		t.Fatalf("a model of its own: %+v", got)
	}

	rr := httptest.NewRecorder()
	dashboard.GetAgentDetail(rr, httptest.NewRequest(http.MethodGet, "/api/agents/Album%20Manager/detail", nil))
	var detail AgentDetailResponse
	if err := json.Unmarshal(rr.Body.Bytes(), &detail); err != nil {
		t.Fatalf("decode detail: %v (%s)", err, rr.Body.String())
	}
	if detail.Model != "" || detail.Provider != "" || detail.DefaultProvider != "claude" || detail.DefaultModel != "claude-sonnet-5-5" {
		t.Fatalf("detail = model %q provider %q default %s/%s", detail.Model, detail.Provider, detail.DefaultProvider, detail.DefaultModel)
	}
}
