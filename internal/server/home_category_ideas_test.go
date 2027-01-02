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

func TestCategoryIdeasOnlyReviewTheChosenVisibleProject(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Documents/Software/ori-agent", "Documents/Software/other"} {
		if err = os.MkdirAll(filepath.Join(home, name), 0750); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(home, name, "go.mod"), []byte("module demo"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	f := newDraftServerFixtureWithHome(t, home)
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	b, _, err := f.builder.personalAssistantService.ActiveLocalIdentity(t.Context(), "local")
	if err != nil {
		t.Fatal(err)
	}
	call := func(query map[string]any, status int) map[string]any {
		t.Helper()
		query["hq"] = f.hqID
		return localMemoryPost(t, f, ideasPath, query, status)
	}
	if err := os.WriteFile(filepath.Join(home, "Documents/Software/ori-agent/package.json"), []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	scan := call(map[string]any{"action": "scan", "roots": []string{"documents"}}, 200)
	look := map[string]any{"category": "Software"}
	request := map[string]any{"action": "look-open", "revision": scan["revision"], "look": look}
	first := call(request, 200)
	look["picks"] = []any{first["choices"].([]any)[0].(map[string]any)["id"]}
	request["action"] = "look-start"
	call(request, 200)
	pick := map[string]any{"assistant_id": b.AssistantID}
	query := map[string]any{"action": "ideas", "idea": pick}
	data := call(query, 200)
	id := func(name string) string {
		for _, row := range data["ideas"].([]any) {
			r := row.(map[string]any)
			if p, ok := r["project"].(map[string]any); ok && p["name"] == name {
				return r["id"].(string)
			}
		}
		t.Fatal(name, data)
		return ""
	}
	query["revision"] = data["revision"]
	pick["id"] = id("ori-agent")
	before := len(f.builder.workspaceFileStore.CachedWorkspaces())
	if _, ok := call(query, 200)["project"]; !ok {
		t.Fatal("missing project")
	}
	pick["decision"] = "save"
	call(query, 200)
	delete(pick, "id")
	delete(pick, "decision")
	data = call(query, 200)
	pick["id"], pick["choices"], pick["review_project"] = id("ori-agent"), data["choices"], true
	if err := os.Remove(filepath.Join(home, "Documents/Software/ori-agent/go.mod")); err != nil {
		t.Fatal(err)
	}
	call(query, 409) // A second marker is not the one disclosed on the saved card.
	delete(pick, "id")
	delete(pick, "review_project")
	data = call(query, 200)
	query["revision"], pick["id"] = data["revision"], id("ori-agent")
	if call(query, 200)["saved"] != nil {
		t.Fatal("bookmark survived a different marker")
	}
	pick["review_project"] = true
	res := call(query, 200)
	offer, err := f.builder.personalAssistantFolderDigest.StoredOffer(t.Context(), "local", res["offer"].(string))
	if err != nil || offer.Subject.Name != "ori-agent" || len(offer.Queue) != 0 || offer.SoftwareReview == nil || len(f.builder.workspaceFileStore.CachedWorkspaces()) != before {
		t.Fatal(err, offer)
	}
	pick["id"] = id("other")
	if err = os.Rename(filepath.Join(home, "Documents/Software/other"), filepath.Join(home, "old")); err != nil {
		t.Fatal(err)
	}
	delete(pick, "review_project")
	pick["id"] = data["ideas"].([]any)[0].(map[string]any)["id"]
	call(query, 200) // No dependence on the vanished folder for a general exercise.
	pick["id"], pick["review_project"] = id("other"), true
	call(query, 409)
}

func TestCategoryIdeasChoicesAreLocalScopedAndCannotReviveDismissals(t *testing.T) {
	f := newDraftServerFixture(t)
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	b, _, err := f.builder.personalAssistantService.ActiveLocalIdentity(t.Context(), "local")
	if err != nil {
		t.Fatal(err)
	}
	pick := map[string]any{"assistant_id": b.AssistantID}
	req := map[string]any{"action": "ideas", "hq": f.hqID, "idea": pick}
	call := func(status int) map[string]any { t.Helper(); return localMemoryPost(t, f, ideasPath, req, status) }
	items := func() map[string]any {
		delete(pick, "id")
		delete(pick, "decision")
		return call(200)
	}
	id := items()["ideas"].([]any)[0].(map[string]any)["id"]
	pick["id"], pick["decision"] = id, "save"
	call(200)
	call(409)
	latest := items()
	if latest["revision"] != "" || latest["ideas"].([]any)[0].(map[string]any)["saved"] != true {
		t.Fatal(latest)
	}
	pick["id"], pick["decision"], pick["choices"] = id, "unsave", latest["choices"]
	call(200)
	pick["choices"] = items()["choices"]
	pick["id"], pick["decision"] = id, "dismiss"
	call(200)
	pick["decision"] = "save"
	call(409)
	current := items()
	if len(current["ideas"].([]any)) != 2 {
		t.Fatal(current)
	}
	pick["id"], pick["decision"], pick["choices"] = id, "save", current["choices"]
	call(409)
	pick["assistant_id"] = "someone else"
	call(403)
}

func TestCategoryIdeasOneProjectAndOneDismissalAcrossLooks(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, "Code")
	if err := os.Mkdir(path, 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path, "go.mod"), []byte("module demo"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(home, "Documents"), 0750); err != nil {
		t.Fatal(err)
	}
	f := newDraftServerFixtureWithHome(t, home)
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	b, _, err := f.builder.personalAssistantService.ActiveLocalIdentity(t.Context(), "local")
	if err != nil {
		t.Fatal(err)
	}
	var revision any
	call := func(action string, body map[string]any) map[string]any {
		t.Helper()
		body["hq"], body["action"], body["revision"] = f.hqID, action, revision
		return localMemoryPost(t, f, ideasPath, body, 200)
	}
	revision = call("scan", map[string]any{"roots": []string{"documents"}})["revision"]
	revision = call("add-categories", map[string]any{"labels": []string{"Software", "Software Development"}})["revision"]
	for _, name := range []string{"Software", "Software Development"} {
		look := map[string]any{"category": name}
		req := map[string]any{"look": look}
		for _, choice := range call("look-browse", req)["choices"].([]any) {
			c := choice.(map[string]any)
			if c["path"] == path {
				look["picks"] = []any{c["id"]}
			}
		}
		revision = call("look-start", req)["look_revision"]
	}
	pick := map[string]any{"assistant_id": b.AssistantID}
	items := func() []map[string]any {
		var projects []map[string]any
		for _, item := range call("ideas", map[string]any{"idea": pick})["ideas"].([]any) {
			row := item.(map[string]any)
			if row["project"] != nil {
				projects = append(projects, row)
			}
		}
		return projects
	}
	counts := func() map[string]any {
		t.Helper()
		r := call("ideas", map[string]any{"idea": map[string]any{"assistant_id": b.AssistantID, "counts_only": true}})
		if len(r) != 1 || len(r["counts"].(map[string]any)) != 2 {
			t.Fatal("sidebar exposed details", r)
		}
		return r["counts"].(map[string]any)
	}
	projects := items()
	if len(projects) != 1 || len(projects[0]["project"].(map[string]any)["categories"].([]any)) != 2 {
		t.Fatal(projects)
	}
	decide := func(decision string) {
		v := call("ideas", map[string]any{"idea": pick})
		call("ideas", map[string]any{"idea": map[string]any{"assistant_id": b.AssistantID, "id": projects[0]["id"], "decision": decision, "choices": v["choices"]}})
	}
	decide("save")
	for name, value := range counts() {
		row := value.(map[string]any)
		if len(row) != 2 || row["ideas"] != float64(4) || row["saved"] != float64(1) {
			t.Fatal(name, row)
		}
	}
	decide("dismiss")
	for name, value := range counts() {
		row := value.(map[string]any)
		if row["ideas"] != float64(3) || row["saved"] != float64(0) {
			t.Fatal(name, row)
		}
	}
	revision = call("look-forget", map[string]any{"look": map[string]any{"category": "Software"}})["look_revision"]
	if got := items(); len(got) != 0 {
		t.Fatal("second label revived a dismissal", got)
	}
}

func TestCategoryGoalPlansUseExistingIdeasAndRespectDismissal(t *testing.T) {
	f := newDraftServerFixtureWithHome(t, t.TempDir())
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	b, _, err := f.builder.personalAssistantService.ActiveLocalIdentity(t.Context(), "local")
	if err != nil {
		t.Fatal(err)
	}
	const production = "Music Production"
	add := localMemoryPost(t, f, ideasPath, map[string]any{"hq": f.hqID, "action": "add-categories", "labels": []string{"Music", production}}, 200)
	pick := map[string]any{"assistant_id": b.AssistantID, "plan_category": "Music"}
	query := map[string]any{"action": "ideas", "hq": f.hqID, "revision": add["revision"], "idea": pick}
	call := func(code int) map[string]any { t.Helper(); return localMemoryPost(t, f, ideasPath, query, code) }
	for _, raw := range call(200)["ideas"].([]any) {
		i := raw.(map[string]any)
		if i["music"] != nil || i["goal"] == "session" {
			t.Fatal(i)
		}
	}
	pick["plan_category"] = production
	shelf := call(200)
	for _, raw := range shelf["ideas"].([]any) {
		i := raw.(map[string]any)
		if i["goal"] == "session" {
			pick["id"] = i["id"]
		}
	}
	if pick["id"] == nil {
		t.Fatal(shelf)
	}
	pick["choices"], pick["decision"] = shelf["choices"], "save"
	call(200)
	call(409)
	id := pick["id"]
	pick = map[string]any{"assistant_id": b.AssistantID}
	query["idea"] = pick
	reopened := call(200)
	found := false
	for _, raw := range reopened["ideas"].([]any) {
		i := raw.(map[string]any)
		if i["id"] == id && i["saved"] == true && i["goal"] == "session" {
			found = true
		}
	}
	if !found {
		t.Fatal(reopened)
	}
	pick["choices"], pick["id"], pick["decision"] = reopened["choices"], id, "dismiss"
	call(200)
	query["idea"] = map[string]any{"assistant_id": b.AssistantID, "plan_category": production}
	for _, raw := range call(200)["ideas"].([]any) {
		if raw.(map[string]any)["id"] == id {
			t.Fatal("dismissed goal returned")
		}
	}
}
