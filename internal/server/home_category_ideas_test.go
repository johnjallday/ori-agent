package server

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

const ideasPath = "/api/personal-assistant/home-categories"

func TestCategoryIdeasBoundToCurrentLocalAssistantAndExplicitCategories(t *testing.T) {
	home := t.TempDir()
	if err := os.MkdirAll(filepath.Join(home, "Documents", "Tax Returns"), 0o750); err != nil {
		t.Fatal(err)
	}
	f := newDraftServerFixtureWithHome(t, home)
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	b, _, err := f.builder.personalAssistantService.ActiveLocalIdentity(t.Context(), "local")
	if err != nil {
		t.Fatal(err)
	}
	pick := map[string]any{"assistant_id": b.AssistantID}
	query := map[string]any{"action": "ideas", "hq": f.hqID, "idea": pick}
	if code, _ := f.call(t, http.MethodPost, ideasPath, query); code != 403 {
		t.Fatal(code)
	}
	read := func() []any { return localMemoryPost(t, f, ideasPath, query, 200)["ideas"].([]any) }
	if n := len(read()); n != 3 {
		t.Fatal(n)
	}
	scan := localMemoryPost(t, f, ideasPath, map[string]any{"hq": f.hqID, "action": "scan", "roots": []string{"documents"}}, 200)
	item := read()[3].(map[string]any)
	if item["category"] != "Tax" || item["confirmed"] != nil || item["path"] != nil {
		t.Fatal(item)
	}
	query["revision"], pick["id"] = scan["revision"], item["id"]
	localMemoryPost(t, f, ideasPath, query, 200)
	add := localMemoryPost(t, f, ideasPath, map[string]any{"hq": f.hqID, "action": "add-categories", "revision": scan["revision"], "labels": []string{"Writing"}}, 200)
	localMemoryPost(t, f, ideasPath, query, 409)
	delete(pick, "id")
	if item := read()[6].(map[string]any); item["category"] != "Writing" || item["confirmed"] != true {
		t.Fatal(item)
	}
	if got := localMemoryPost(t, f, ideasPath, map[string]any{"action": "open", "hq": f.hqID}, 200); got["revision"] != add["revision"] {
		t.Fatal(got)
	}
	pick["assistant_id"] = "replacement"
	localMemoryPost(t, f, ideasPath, query, 403)
}
