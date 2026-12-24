package settingshttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/authdiscovery"
	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/plantools"
)

// planToolsHandler has a stand-in codex on PATH and reads only invented
// sign-ins, so it answers the same on every computer.
func planToolsHandler(t *testing.T, signIn *authdiscovery.CodexLoginStatus) (*Handler, string) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	tool := filepath.Join(dir, "codex")
	// #nosec G306 -- a stand-in for an installed tool has to be executable.
	if err := os.WriteFile(tool, []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	h := NewHandler(nil, config.NewManager(filepath.Join(t.TempDir(), "settings.json")), nil, llm.NewFactory())
	h.planTools = plantools.NewWithSources(plantools.Sources{
		LookPath: exec.LookPath,
		Codex: func(context.Context) (authdiscovery.CodexLoginStatus, error) {
			if signIn == nil {
				return authdiscovery.CodexLoginStatus{}, errors.New("private diagnostic " + tool)
			}
			return *signIn, nil
		},
	})
	return h, tool
}

func callPlanTools(h *Handler, method, body string) *httptest.ResponseRecorder {
	recorder := httptest.NewRecorder()
	h.PlanToolsHandler(recorder, httptest.NewRequest(method, "/api/settings/plan-tools", strings.NewReader(body)))
	return recorder
}

func TestPlanToolsLookOnlyReads(t *testing.T) {
	h, _ := planToolsHandler(t, &authdiscovery.CodexLoginStatus{SignedIn: true})
	got := callPlanTools(h, http.MethodGet, "")
	want := `{"tools":[{"provider":"codex","state":"found"},{"provider":"claude_code","state":"not_installed"}]}`
	if strings.TrimSpace(got.Body.String()) != want {
		t.Fatalf("got %s", got.Body)
	}
	if h.llmFactory.ProviderCount() != 0 {
		t.Fatal("a look connected something")
	}
}

func TestPlanToolsConnectRegistersAndSavesNothing(t *testing.T) {
	h, tool := planToolsHandler(t, &authdiscovery.CodexLoginStatus{SignedIn: true})
	got := callPlanTools(h, http.MethodPost, `{"provider":"codex"}`)
	if strings.TrimSpace(got.Body.String()) != `{"connected":true,"provider":"codex","state":"found"}` {
		t.Fatalf("got %s", got.Body)
	}
	if !h.llmFactory.HasProvider("codex") {
		t.Fatal("codex is not registered")
	}
	if provider, model := h.configManager.GetSystemModel(); provider != "" || model != "" {
		t.Fatalf("the press saved a Default model: %s %s", provider, model)
	}

	// The tool goes before Save: the refusal names it, not an API key, and the
	// providers list stops offering it.
	if err := os.Remove(tool); err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	h.SystemModelHandler(recorder, httptest.NewRequest(http.MethodPost, "/api/settings/system-model",
		strings.NewReader(`{"provider":"codex","model":"gpt-x"}`)))
	var refusal struct{ Code, Error string }
	if err := json.Unmarshal(recorder.Body.Bytes(), &refusal); err != nil {
		t.Fatal(err)
	}
	if recorder.Code != http.StatusBadRequest || refusal.Code != codePlanToolGone ||
		!strings.Contains(refusal.Error, "Codex") || strings.Contains(refusal.Error, "key") {
		t.Fatalf("got %d %+v", recorder.Code, refusal)
	}
	recorder = httptest.NewRecorder()
	h.ProvidersHandler(recorder, httptest.NewRequest(http.MethodGet, "/api/providers", nil))
	var listed struct{ Providers []ProviderInfo }
	if err := json.Unmarshal(recorder.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	for _, provider := range listed.Providers {
		if provider.Name == "codex" && provider.Available {
			t.Fatal("a tool that has gone is still offered")
		}
	}
}

func TestPlanToolsConnectRefusesWhatIsNotFound(t *testing.T) {
	for _, tt := range []struct {
		name   string
		signIn *authdiscovery.CodexLoginStatus
		want   string
	}{
		{"not signed in", &authdiscovery.CodexLoginStatus{}, "not_signed_in"},
		{"an API key", &authdiscovery.CodexLoginStatus{SignedIn: true, APIKey: true}, "api_key"},
		{"unreadable", nil, "unreadable"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			h, _ := planToolsHandler(t, tt.signIn)
			got := callPlanTools(h, http.MethodPost, `{"provider":"codex"}`)
			// The whole answer: no reason, path or output beside the state.
			if want := `{"connected":false,"provider":"codex","state":"` + tt.want + `"}`; strings.TrimSpace(got.Body.String()) != want {
				t.Fatalf("got %s, want %s", got.Body, want)
			}
			if h.llmFactory.HasProvider("codex") {
				t.Fatal("codex was registered")
			}
		})
	}
	h, _ := planToolsHandler(t, nil)
	if got := callPlanTools(h, http.MethodPost, `{"provider":"openai"}`); got.Code != http.StatusBadRequest {
		t.Fatalf("got %d", got.Code)
	}
	if got := callPlanTools(h, http.MethodDelete, ""); got.Code != http.StatusMethodNotAllowed {
		t.Fatalf("got %d", got.Code)
	}
}
