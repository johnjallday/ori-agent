package server

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/followup"
)

func TestHQReviewConversationOnlyOffersHandoffOutsidePersonalScope(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	if _, err := f.builder.followUpService.Capture(t.Context(), followup.CaptureInput{UserID: "local", WorkspaceID: f.hqID, Title: "Private renewal", Category: followup.CategoryNeedsDecision}); err != nil {
		t.Fatal(err)
	}
	for prompt, mode := range map[string]string{"What needs me?": "next", "Who’s waiting?": "waiting", "Let's clean up!": "cleanup"} {
		for _, pinned := range []bool{false, true} {
			refs := map[string]string{"origin": "personal_assistant_panel", "page_path": "/"}
			if pinned {
				refs["subject_workspace_id"] = f.project.ID
			}
			code, route := f.call(t, http.MethodPost, "/api/home-assistant/route", map[string]any{"prompt": prompt, "context": refs})
			if code != http.StatusOK || route["intent"] != "assistant_conversation" {
				t.Fatal(route)
			}
			code, reply := f.call(t, http.MethodPost, "/api/home-assistant/ask", map[string]any{"prompt": prompt, "context": refs, "conversation": map[string]string{}})
			card, _ := reply["review_next"].(map[string]any)
			if code != http.StatusOK || card["mode"] != mode || card["hq"] != f.hqID || (card["handoff"] != nil) != pinned || strings.Contains(mustJSON(t, reply), "Private renewal") {
				t.Fatalf("%s (pinned %t): %v", prompt, pinned, reply)
			}
			id := reply["conversation"].(map[string]any)["id"].(string)
			saved := mustJSON(t, reloadedConversation(t, f.draftServerFixture, id))
			if strings.Contains(saved, "review_next") || strings.Contains(saved, "Private renewal") {
				t.Fatal("live review persisted")
			}
		}
	}
	if reply := f.ask(t, "", "Who's waiting?"); reply["review_next"].(map[string]any)["handoff"] == nil || len(f.provider.requests) != 0 {
		t.Fatal(reply)
	}
}

func TestHQReviewReminderRequiresCurrentConfirmedHQDecision(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	service := f.builder.followUpService
	due := time.Now().UTC()
	item, err := service.Capture(t.Context(), followup.CaptureInput{UserID: "local", WorkspaceID: f.hqID, Title: "Renew", Category: followup.CategoryNeedsDecision, DueAt: &due})
	if err != nil {
		t.Fatal(err)
	}
	read := func() map[string]any {
		t.Helper()
		code, body := f.call(t, http.MethodGet, "/api/personal-hq/review?workspace_id="+url.QueryEscape(f.hqID), nil)
		if code != http.StatusOK {
			t.Fatalf("read: %d %v", code, body)
		}
		for _, raw := range body["rows"].([]any) {
			row := raw.(map[string]any)
			if row["id"] == item.ID {
				return row
			}
		}
		return nil
	}
	if code, _ := f.call(t, http.MethodGet, "/api/personal-hq/review?workspace_id="+url.QueryEscape(f.project.ID), nil); code != http.StatusForbidden {
		t.Fatal(code)
	}
	row := read()
	if row["snoozable"] != true {
		t.Fatalf("missing control: %v", row)
	}
	req := map[string]any{"hq": f.hqID, "key": row["key"], "revision": row["revision"], "until": due.Add(time.Hour)}
	confirm := func(want int) {
		t.Helper()
		code, body := f.call(t, http.MethodPost, "/api/personal-hq/review/reminder", req)
		if code != want {
			t.Fatalf("confirm: %d, want %d: %v", code, want, body)
		}
	}
	confirm(http.StatusBadRequest)
	req["confirmed"] = true
	if _, err := service.Edit(t.Context(), "local", item.ID, "Edited", "", &due); err != nil {
		t.Fatal(err)
	}
	confirm(http.StatusConflict)
	req["revision"] = read()["revision"]
	confirm(http.StatusOK)
	confirm(http.StatusConflict)
	got, err := service.Get(t.Context(), "local", item.ID)
	if err != nil || got.Status != followup.StatusSnoozed || !got.DueAt.Equal(due) || read() != nil || len(f.provider.requests) != 0 {
		t.Fatalf("after confirmation: %+v, %v", got, err)
	}
}
