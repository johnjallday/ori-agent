package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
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

func TestMyMemoryFolderBoundToDirectoryAndRevision(t *testing.T) {
	f := newDraftServerFixture(t)
	trip := addMemory(t, f, "May trip to Lisbon")
	addMemory(t, f, "Other facts")
	call := func(action string, body any, want int) map[string]any {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "http://localhost"+knowledgePath+"/folder-"+action, bytes.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://localhost")
		req.RemoteAddr = "127.0.0.1:1234"
		rec := httptest.NewRecorder()
		f.handler.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("got %d want %d: %s", rec.Code, want, rec.Body.String())
		}
		var reply map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &reply); err != nil {
			t.Fatal(err)
		}
		return reply
	}
	path := filepath.Join(t.TempDir(), "chosen")
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	preview := map[string]any{"selected": []any{trip}, "path": path}
	code, _ := f.call(t, http.MethodPost, knowledgePath+"/folder-preview", preview)
	if code != 403 {
		t.Fatalf("non-local preview status = %d", code)
	}
	first := call("preview", preview, 200)
	confirm := map[string]any{"token": first["token"]}
	file := filepath.Join(path, "Ori Memory", "About me.md")
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("wrote before confirmation")
	}
	call("save", map[string]any{"path": path}, 400)
	if err := os.Rename(path, path+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	call("save", confirm, 500)
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("wrote to replacement")
	}
	reply := call("preview", preview, 200)
	confirm["token"] = reply["token"]
	call("save", confirm, 200)
	call("save", confirm, 409)
	saved, err := os.ReadFile(file)
	if err != nil || string(saved) != reply["markdown"] || string(saved) != "# About me\n\n- May trip to Lisbon\n" {
		t.Fatalf("file = %q %v", saved, err)
	}
	call("save", map[string]any{"token": call("preview", preview, 200)["token"]}, 400)
	preview["path"] = path + "-old"
	stale := call("preview", preview, 200)
	status, _ := f.call(t, http.MethodPost, knowledgePath+"/"+trip["id"].(string)+"/forget", map[string]any{"version": trip["version"], "request_id": "forget-lisbon"})
	if status != 200 {
		t.Fatal(status)
	}
	call("save", map[string]any{"token": stale["token"]}, 409)
	if entries, err := os.ReadDir(path + "-old"); err != nil || len(entries) != 0 {
		t.Fatal("wrote stale file")
	}
	if current, err := os.ReadFile(file); err != nil || !bytes.Equal(saved, current) {
		t.Fatal("modified earlier copy")
	}
}

type memoryRecipient struct {
	capturingChatProvider
	name string
}

func (p *memoryRecipient) Name() string { return p.name }

func TestMyMemoryPreviewMatchesOrdinaryRequest(t *testing.T) {
	f := newDraftServerFixture(t)
	provider := &memoryRecipient{name: "claude"}
	f.builder.llmFactory.Register(provider.name, provider)
	if code, body := f.call(t, http.MethodPost, "/api/settings/system-model", map[string]string{"provider": provider.name, "model": "sonnet"}); code != 200 {
		t.Fatal(code, body)
	}
	preview := func() map[string]any {
		t.Helper()
		status, body := f.call(t, http.MethodGet, knowledgePath+"/provider-preview?provider=claude", nil)
		if status != 200 || body["provider"] != "claude" {
			t.Fatal(status, body)
		}
		return body
	}
	empty := preview()
	if len(empty["facts"].([]any)) != 0 {
		t.Fatal(empty)
	}
	for i := 0; i < 10; i++ {
		addMemory(t, f, fmt.Sprintf("Memory %02d %s", i, strings.Repeat("Lisbon ", 60)+"May"))
	}
	addMemory(t, f, "Train preference")
	memory := workspace.NewMemoryStore(f.builder.workspaceFileStore)
	if err := memory.Append(f.hqID, workspace.MemoryEntry{Type: workspace.MemoryTypeFact, Date: "2026-12-01", Provenance: "user", Text: "Ordinary HQ entry " + strings.Repeat("日", 80)}); err != nil {
		t.Fatal(err)
	}
	current := preview()
	if current["review"] == empty["review"] || len(provider.requests) != 0 {
		t.Fatal("preview stale or sent a request")
	}
	code, body := f.call(t, http.MethodPost, "/api/home-assistant/ask", map[string]any{"prompt": "Help me think through my week.", "intent": "assistant_conversation"})
	if code != 200 || len(provider.requests) != 1 {
		t.Fatal(code, body, len(provider.requests))
	}
	prompt := provider.requests[0].Messages[0].Content
	if !strings.Contains(prompt, "Ordinary HQ entry") {
		t.Fatalf("ordinary HQ missing: %.500s", prompt)
	}
	shown, omitted := 0, 0
	for _, entry := range current["facts"].([]any) {
		fact := entry.(map[string]any)
		value := fact["text"].(string)
		if fact["omitted"] == "space" {
			omitted++
			if strings.Contains(prompt, value[:10]) {
				t.Fatal("partial fact", value)
			}
		} else {
			shown++
			if !strings.Contains(prompt, value) {
				t.Fatal("missing previewed fact", value)
			}
		}
	}
	if shown == 0 || omitted == 0 || shown+omitted != 11 {
		t.Fatal(shown, omitted)
	}
}
