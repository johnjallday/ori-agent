package server

import (
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
)

func TestHomeCategoriesNavigationOnlyListsSavedNamesAndCounts(t *testing.T) {
	home := t.TempDir()
	if err := os.MkdirAll(filepath.Join(home, "Documents", "Tax Returns"), 0o750); err != nil {
		t.Fatal(err)
	}
	f := newDraftServerFixtureWithHome(t, home)
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	const path = "/api/personal-assistant/home-categories"
	nav := map[string]any{"hq": f.hqID, "action": "navigation"}
	check := func(want []any) {
		t.Helper()
		if got := localMemoryPost(t, f, path, nav, 200); !reflect.DeepEqual(got, map[string]any{"categories": want}) {
			t.Fatalf("unexpected navigation projection: %#v", got)
		}
	}
	check([]any{})
	scan := localMemoryPost(t, f, path, map[string]any{"hq": f.hqID, "action": "scan", "roots": []string{"documents"}}, 200)
	localMemoryPost(t, f, path, map[string]any{"hq": f.hqID, "action": "add-categories", "revision": scan["revision"], "labels": []string{"Design"}}, 200)
	check([]any{
		map[string]any{"name": "Design", "count": float64(0), "findings": float64(0)},
		map[string]any{"name": "Tax", "count": float64(1), "findings": float64(0)},
	})
	if code, _ := f.call(t, http.MethodPost, path, nav); code != 403 {
		t.Fatal("nonlocal navigation request accepted", code)
	}
	nav["hq"] = "other"
	localMemoryPost(t, f, path, nav, 403)
}

func TestHomeCategoriesPrivateUntilApprovedAndRevocable(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, folder := range []string{"Tax Returns", "Albums", "Recordings"} {
		if err := os.MkdirAll(filepath.Join(home, "Documents", folder), 0o750); err != nil {
			t.Fatal(err)
		}
	}
	f := newDraftServerFixtureWithHome(t, home)
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	const path = "/api/personal-assistant/home-categories"
	before, agents := len(f.builder.workspaceFileStore.CachedWorkspaces()), len(f.builder.st.ListAgents())
	list := map[string]any{"hq": f.hqID, "action": "locations"}
	if code, _ := f.call(t, http.MethodPost, path, list); code != 403 {
		t.Fatal("nonlocal Home listing accepted", code)
	}
	if got := localMemoryPost(t, f, path, list, 200); got["home_path"] != home || got["locations"] == nil {
		t.Fatal("missing Home directory or listing", got)
	}
	if opened := localMemoryPost(t, f, path, map[string]any{"hq": f.hqID, "action": "open"}, 200); opened["revision"] != "" || opened["home_path"] != nil {
		t.Fatal("listing saved a review or exposed its path outside the chooser", opened)
	}
	req := map[string]any{"hq": f.hqID, "action": "scan", "roots": []string{"documents"}}
	if code, _ := f.call(t, http.MethodPost, path, req); code != 403 {
		t.Fatal("nonlocal request accepted", code)
	}
	req["hq"] = "other"
	localMemoryPost(t, f, path, req, 403)
	req["hq"] = f.hqID
	review := localMemoryPost(t, f, path, req, 200)
	var id string
	for _, entry := range review["folders"].([]any) {
		row := entry.(map[string]any)
		if filepath.Base(row["path"].(string)) == "Albums" {
			id = row["id"].(string)
		}
	}
	if id == "" {
		t.Fatal(review)
	}
	adapter := personalAssistantContextAdapter{workspaces: f.builder.workspaceFileStore, knowledge: f.builder.personalAssistantKnowledge}
	contextForHome := func() *agenthttp.PersonalAssistantWorkContext {
		t.Helper()
		work := &agenthttp.PersonalAssistantWorkContext{State: "active", HQWorkspaceID: f.hqID, Sources: map[string]agenthttp.PersonalAssistantContextSource{}}
		if adapter.loadMemory(t.Context(), "local", work) == nil {
			t.Fatal("projection unavailable")
		}
		return work
	}
	if work := contextForHome(); work.ApprovedMemory != "" {
		t.Fatal(work.ApprovedMemory)
	}
	choices := map[string]any{"names": []string{"Music"}, "ids": []string{id}}
	req = map[string]any{"hq": f.hqID, "action": "share", "revision": review["revision"], "choices": choices}
	saved := localMemoryPost(t, f, path, req, 200)
	localMemoryPost(t, f, path, req, 409)
	work := contextForHome()
	if !strings.Contains(work.ApprovedMemory, "Albums") || strings.Contains(work.ApprovedMemory, "Recordings") || strings.Contains(work.ApprovedMemory, "Tax") || work.AllowsMemory(t.Context(), "claude") {
		t.Fatal(work.ApprovedMemory)
	}
	preview, err := f.builder.server.memoryPreview(t.Context(), "claude")
	if err != nil || len(preview.Facts) != 2 || preview.Allowed {
		t.Fatal(preview, err)
	}
	localMemoryPost(t, f, knowledgePath+"/provider-choice", map[string]any{"provider": "claude", "allowed": true, "review": preview.Review}, 200)
	if !work.AllowsMemory(t.Context(), "claude") {
		t.Fatal("approved memory missing")
	}
	binding, _, err := f.builder.personalAssistantService.ActiveLocalIdentity(t.Context(), "local")
	if err != nil {
		t.Fatal(err)
	}
	if section, err := f.builder.personalAssistantKnowledge.Section(t.Context(), "local", f.hqID, binding.EntryAgentInstanceID); err != nil || strings.Contains(section, "Albums") {
		t.Fatal("leaked into generic workspace memory", section, err)
	}
	req["revision"] = saved["revision"]
	req["choices"] = map[string]any{}
	after := localMemoryPost(t, f, path, req, 200)
	if work.AllowsMemory(t.Context(), "claude") || contextForHome().ApprovedMemory != "" || len(after["folders"].([]any)) != 3 {
		t.Fatal("revocation did not invalidate prepared memory or removed the local review")
	}
	if len(f.builder.workspaceFileStore.CachedWorkspaces()) != before || len(f.builder.st.ListAgents()) != agents {
		t.Fatal("unexpected workspace or hire")
	}
}

func TestUnreadableCategoriesBlockNewProviderApproval(t *testing.T) {
	f := newDraftServerFixtureWithHome(t, t.TempDir())
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	s := f.builder.server
	if _, err := s.Storage.SessionStore.DB().ExecContext(t.Context(), "DROP TABLE home_categories"); err != nil {
		t.Fatal(err)
	}
	preview, err := s.memoryPreview(t.Context(), "claude")
	if err != nil || !preview.Unavailable || preview.Allowed {
		t.Fatal(preview, err)
	}
	choice := map[string]any{"provider": "claude", "allowed": true, "review": preview.Review}
	localMemoryPost(t, f, knowledgePath+"/provider-choice", choice, 409)
	if s.Core.ConfigManager.AllowsMemory("claude") {
		t.Fatal("incomplete preview enabled provider")
	}
}
