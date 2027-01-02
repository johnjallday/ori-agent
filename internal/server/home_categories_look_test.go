package server

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCategoryLookOnlyStartsInExactReviewedLocation(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{"Documents", "Work/Projects/ori-agent", "Work/Private/secret", "Work/Projects/Library/no", "Work/Projects/skip.icloud", "Ori Workspaces/Agents"} {
		if err := os.MkdirAll(filepath.Join(home, dir), 0750); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(home, "Work/Projects/ori-agent/go.mod"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(home, "Work/Private"), filepath.Join(home, "Work/Projects/link")); err != nil {
		t.Fatal(err)
	}
	f := newDraftServerFixtureWithHome(t, home)
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	const path = "/api/personal-assistant/home-categories"
	scan := localMemoryPost(t, f, path, map[string]any{"action": "scan-discover", "roots": []string{"documents"}, "hq": f.hqID}, 200)
	review := localMemoryPost(t, f, path, map[string]any{"action": "add-categories", "labels": []string{"Software", "Music"}, "hq": f.hqID, "revision": scan["revision"]}, 200)
	look := map[string]any{"category": "Software"}
	req := map[string]any{"hq": f.hqID, "action": "look-browse", "revision": review["revision"], "look": look}
	call := func(status int) map[string]any { t.Helper(); return localMemoryPost(t, f, path, req, status) }
	if code, _ := f.call(t, http.MethodPost, path, req); code != 403 {
		t.Fatal(code)
	}
	req["hq"] = "other"
	call(403)
	req["hq"] = f.hqID
	choice := func(path string) string {
		t.Helper()
		got := call(200)
		if strings.Contains(fmt.Sprint(got), "ori-agent") || strings.Contains(fmt.Sprint(got), "Ori Workspaces") {
			t.Fatal(got)
		}
		for _, c := range got["choices"].([]any) {
			row := c.(map[string]any)
			if row["path"] == filepath.Join(home, path) {
				return row["id"].(string)
			}
		}
		t.Fatal(path, got)
		return ""
	}
	parent := choice("Work")
	look["inside"] = parent
	key := choice("Work/Projects")
	delete(look, "inside")
	req["action"] = "look-start"
	look["picks"] = []string{filepath.Join(home, "Work/Projects")}
	call(409)
	look["picks"] = []string{parent, key}
	call(400)
	look["picks"] = []string{key}
	look["category"] = "Music"
	call(409)
	look["category"] = "Software"
	response := call(200)
	got := fmt.Sprint(response)
	call(409)
	req["revision"] = response["look_revision"]
	call(409)
	req["action"] = "look-open"
	for _, action := range []string{"navigation", "open"} {
		isolated := localMemoryPost(t, f, path, map[string]any{"action": action, "hq": f.hqID}, 200)
		if action == "open" && fmt.Sprint(isolated["saved_looks"]) != "[Software]" {
			t.Fatal("missing review state in the local sheet", isolated)
		}
		if action == "navigation" {
			if isolated["saved_looks"] != nil {
				t.Fatal("Places must not expose saved reviews", isolated)
			}
			for _, raw := range isolated["categories"].([]any) {
				entry := raw.(map[string]any)
				want := float64(0)
				if entry["name"] == "Software" {
					want = 1
				}
				if entry["findings"] != want || entry["count"] != float64(0) {
					t.Fatal("findings changed category membership", entry)
				}
			}
		}
		if strings.Contains(fmt.Sprint(isolated), "ori-agent") {
			t.Fatal(isolated)
		}
	}
	if reopened := fmt.Sprint(call(200)); !strings.Contains(reopened, "ori-agent") {
		t.Fatal(reopened)
	}
	if !strings.Contains(got, "ori-agent") || strings.Contains(got, "Private") || strings.Contains(got, "secret") || strings.Contains(got, "Library") || !strings.Contains(got, "Link skipped") || !strings.Contains(got, "Cloud item skipped") {
		t.Fatal(got)
	}
	if err := os.Rename(filepath.Join(home, "Work/Projects"), filepath.Join(home, "Work/old")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(home, "Work/Projects/replacement"), 0750); err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprint(call(200)); !strings.Contains(got, "no longer available") || strings.Contains(got, "replacement") || strings.Contains(got, "ori-agent") {
		t.Fatal(got)
	}
	req["revision"] = scan["revision"]
	call(409)
}
