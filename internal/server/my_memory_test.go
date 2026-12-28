package server

import (
	"fmt"
	"net/http"
	"testing"
)

const knowledgePath = "/api/personal-assistant/knowledge"

func addMemory(t *testing.T, f *draftServerFixture, text string) map[string]any {
	t.Helper()
	version, items := f.memoryFacts(t)
	status, saved := f.call(t, http.MethodPost, knowledgePath+"/explicit", map[string]any{
		"state_version": version, "request_id": fmt.Sprintf("remember-%d", len(items)), "category": "projects", "text": text,
	})
	if status != http.StatusOK {
		t.Fatalf("save %d: %v", status, saved)
	}
	item := saved["item"].(map[string]any)
	return map[string]any{"id": item["id"], "version": item["version"], "revision_id": item["revision_id"]}
}

func TestMyMemorySelectionRequiresCurrentApprovals(t *testing.T) {
	f := newDraftServerFixture(t)
	trip := addMemory(t, f, "Visit Lisbon in May")
	train := addMemory(t, f, "I prefer trains")
	addMemory(t, f, "Private Friday routine")
	preview := func(want int, selected ...map[string]any) {
		t.Helper()
		status, body := f.call(t, http.MethodPost, knowledgePath+"/export", map[string]any{"selected": selected})
		if status != want || (want == 200 && (len(body) != 1 || body["text"] != "- Visit Lisbon in May\n- I prefer trains")) || (want != 200 && body["text"] != nil) {
			t.Fatalf("preview %d: %v", status, body)
		}
	}
	preview(200, trip, train)
	preview(400)
	preview(400, map[string]any{"text": "injected"})
	preview(409, trip, trip)
	preview(409, map[string]any{"id": trip["id"], "version": trip["version"], "revision_id": "stale"})
	for _, step := range []struct {
		action string
		ref    map[string]any
	}{{"edit-approved", train}, {"forget", trip}} {
		body := map[string]any{"version": step.ref["version"], "request_id": "memory-" + step.action}
		if step.action == "edit-approved" {
			body["text"] = "I prefer ferries"
		}
		code, data := f.call(t, http.MethodPost, knowledgePath+"/"+step.ref["id"].(string)+"/"+step.action, body)
		if code != 200 {
			t.Fatalf("%d: %v", code, data)
		}
		preview(409, step.ref)
		preview(409, trip, train)
	}
}
