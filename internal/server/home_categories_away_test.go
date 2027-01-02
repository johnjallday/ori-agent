package server

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/homecategories"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

func TestCategoryAwayQueueRequiresCurrentExplicitChoices(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, folder := range []string{"Documents/Photos", "Shared/Tax/secret", "Shared/Songs"} {
		if err := os.MkdirAll(filepath.Join(home, folder), 0750); err != nil {
			t.Fatal(err)
		}
	}
	f := newDraftServerFixtureWithHome(t, home)
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	const path = "/api/personal-assistant/home-categories"
	req := map[string]any{"hq": f.hqID, "roots": []string{"documents"}}
	call := func(action string, status int) map[string]any {
		t.Helper()
		req["action"] = action
		return localMemoryPost(t, f, path, req, status)
	}
	scan := call("scan", 200)
	if scan["tickets"] != nil || scan["confirmed"] != nil {
		t.Fatal(scan)
	}
	req["revision"] = scan["revision"]
	req["labels"] = []string{"Music", "Photography"}
	added := call("add-categories", 200)
	req["revision"] = added["revision"]
	look := map[string]any{"category": "Music", "depth": 2}
	req["look"] = look
	choice := func(name string) any {
		t.Helper()
		for _, raw := range call("look-browse", 200)["choices"].([]any) {
			row := raw.(map[string]any)
			if row["path"] == filepath.Join(home, name) {
				return row["id"]
			}
		}
		t.Fatal(name)
		return nil
	}
	shared := choice("Shared")
	look["inside"] = shared
	tax := choice("Shared/Tax")
	delete(look, "inside")
	call("away-queue", 409)
	look["picks"] = []any{filepath.Join(home, "Shared")}
	call("away-queue", 409)
	look["picks"] = []any{shared}
	look["exclude"] = []any{tax}
	look["category"] = "Photography"
	call("away-queue", 409)
	look["category"] = "Music"
	look["check_git"] = true
	call("away-queue", 409)
	delete(look, "check_git")
	look["depth"] = 4
	call("away-queue", 409)
	look["depth"] = 2
	result := call("away-queue", 200)
	if result["saved_looks"] != nil || strings.Contains(fmt.Sprint(result), "secret") {
		t.Fatal(result)
	}
	ticket := result["tickets"].([]any)[0].(map[string]any)
	if ticket["category"] != "Music" || ticket["depth"] != float64(2) || fmt.Sprint(ticket["excluded"]) != "["+filepath.Join(home, "Shared/Tax")+"]" {
		t.Fatal(result)
	}
	call("away-queue", 409)
	req["revision"] = result["revision"]
	call("away-queue", 409)
	look = map[string]any{"category": "Photography"}
	req["look"] = look
	look["picks"] = []any{choice("Shared")}
	foreground := call("look-start", 200)
	req["revision"] = foreground["look_revision"]
	if fmt.Sprint(call("open", 200)["tickets"]) != fmt.Sprint(result["tickets"]) {
		t.Fatal("foreground retargeted ticket")
	}
	look["category"] = "Music"
	look["goal"] = "find"
	look["picks"] = []any{choice("Documents")}
	for _, action := range []string{"look-start", "look-dismiss", "look-forget"} {
		result := call(action, 200)
		req["revision"] = result["look_revision"]
		if fmt.Sprint(result["tickets"]) != fmt.Sprint([]any{ticket}) {
			t.Fatal(action, "changed the pending ticket", result)
		}
		if action == "look-start" {
			look["finding"] = result["look"].(map[string]any)["rows"].([]any)[0].(map[string]any)["id"]
		}
	}
	look = map[string]any{"category": "Music"}
	req["look"] = look
	look["ticket"] = "forged"
	call("away-withdraw", 409)
	look["ticket"] = ticket["id"]
	if got := call("away-withdraw", 200); got["tickets"] != nil || got["saved_looks"] == nil {
		t.Fatal(got)
	}
	call("away-withdraw", 409)
}

func TestCategoryPickerRenewalPreservesExpiryAndScope(t *testing.T) {
	var choices lookChoices
	target := lookTarget{revision: "before", category: "Software"}
	other := target
	other.category = "Music"
	folders := []homecategories.Location{{Path: "one", ID: "1"}, {Path: "two", ID: "2"}}
	keys := choices.offer(target, folders)
	unrelated := choices.offer(other, folders)[0].ID
	old, stale := keys[0].ID, keys[1].ID
	expires := choices.pending[old].expires
	expired := choices.pending[stale]
	expired.expires = time.Now().Add(-time.Minute)
	choices.pending[stale] = expired
	rotated := choices.renew(target, "after", []string{old, stale, unrelated, "forged"})
	if len(rotated) != 1 || rotated[old] == "" || !choices.pending[rotated[old]].expires.Equal(expires) {
		t.Fatal(rotated)
	}
	target.revision = "after"
	if _, ok := choices.resolve(target, old); ok {
		t.Fatal("reused stale selection")
	}
	if folder, ok := choices.resolve(target, rotated[old]); !ok || folder != folders[0] {
		t.Fatal(folder, ok)
	}
	target.binding.AssistantID = "other"
	if _, ok := choices.resolve(target, rotated[old]); ok {
		t.Fatal("reused across identities")
	}
}

func TestCategoryTicketIdentitySurvivesUnrelatedPreview(t *testing.T) {
	b := personalassistant.KnowledgeBinding{UserID: "owner", AssistantID: "assistant", HQWorkspaceID: "hq", EntryAgentInstanceID: "seat", StateVersion: 5}
	expected := ticketBinding(b)
	b.StateVersion++
	if ticketBinding(b) != expected {
		t.Fatal("lost pending ticket after preview")
	}
	for _, field := range []*string{&b.UserID, &b.AssistantID, &b.HQWorkspaceID, &b.EntryAgentInstanceID} {
		old := *field
		*field = "other"
		if ticketBinding(b) == expected {
			t.Fatal("retargeted", old)
		}
		*field = old
	}
}
