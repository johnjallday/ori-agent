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

func localMemoryPost(t *testing.T, f *draftServerFixture, path string, body any, want int) map[string]any {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "http://localhost"+path, bytes.NewReader(data))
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

func TestMyMemoryFolderBoundToDirectoryAndRevision(t *testing.T) {
	f := newDraftServerFixture(t)
	trip := addMemory(t, f, "May trip to Lisbon")
	addMemory(t, f, "Other facts")
	call := func(action string, body any, want int) map[string]any {
		t.Helper()
		return localMemoryPost(t, f, knowledgePath+"/folder-"+action, body, want)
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
	for _, check := range []struct {
		review any
		status int
	}{{empty["review"], 409}, {current["review"], 200}, {current["review"], 409}} {
		localMemoryPost(t, f, knowledgePath+"/provider-choice", map[string]any{"provider": "claude", "allowed": true, "review": check.review}, check.status)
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

func TestMyMemorySwitchAndRestart(t *testing.T) {
	root := newServerFixtureRoot(t)
	const fact = "I prefer trains to flights"
	const ordinary = "The blue book is here"
	// The two subtests drain and reopen the whole application over the
	// same data. Neither phase has keys or a live model.
	for _, phase := range []string{"choose", "restart"} {
		t.Run(phase, func(t *testing.T) {
			t.Chdir(root)
			isolateBuilderPaths(t, root, root)
			b, err := NewServerBuilder()
			if err != nil {
				t.Fatal(err)
			}
			b.WithDesktopOpener(discardDesktopOpener{})
			b.integrationReleases = noReviewedTestReleases{}
			handler := buildFixtureServer(t, b).Handler()
			f := &draftServerFixture{builder: b, handler: handler}
			if phase == "choose" {
				f = seedDraftServerFixture(t, b, handler)
				addMemory(t, f, fact)
				err := workspace.NewMemoryStore(b.workspaceFileStore).Append(f.hqID, workspace.MemoryEntry{Type: workspace.MemoryTypeFact, Date: "2026-12-01", Provenance: "user", Text: ordinary})
				if err != nil {
					t.Fatal(err)
				}
			}
			claude, other := &memoryRecipient{name: "claude"}, &memoryRecipient{name: "openai"}
			for _, p := range []*memoryRecipient{claude, other} {
				b.llmFactory.Register(p.name, p)
			}
			preview := func(p *memoryRecipient) map[string]any {
				t.Helper()
				code, data := f.call(t, http.MethodGet, knowledgePath+"/provider-preview?provider="+p.name, nil)
				if code != 200 || len(data["facts"].([]any)) != 1 {
					t.Fatal(code, data)
				}
				return data
			}
			change := func(p *memoryRecipient, allowed bool) {
				t.Helper()
				localMemoryPost(t, f, "/api/settings/system-model", map[string]any{"provider": p.name, "model": "sonnet", "memory": map[string]any{"review": preview(p)["review"], "allowed": allowed}}, 200)
			}
			ask := func(p *memoryRecipient, allowed bool) {
				t.Helper()
				before := len(p.requests)
				code, body := f.call(t, http.MethodPost, "/api/home-assistant/ask", map[string]any{"prompt": "Help me think through my week.", "intent": "assistant_conversation"})
				if code != 200 || len(p.requests) != before+1 {
					t.Fatal(code, body)
				}
				prompt := p.requests[before].Messages[0].Content
				if !strings.Contains(prompt, ordinary) || strings.Contains(prompt, fact) != allowed || strings.Contains(prompt, "Global memory (Personal HQ") != allowed {
					t.Fatalf("%s approved section present=%t, ordinary=%t", p.name, strings.Contains(prompt, fact), strings.Contains(prompt, ordinary))
				}
			}
			if phase == "choose" {
				change(claude, true)
				ask(claude, true)
				change(claude, false)
				ask(claude, false)
				change(other, true)
				ask(other, true)
				// A model change from an older client leaves permissions alone.
				localMemoryPost(t, f, "/api/settings/system-model", map[string]any{"provider": "claude", "model": "sonnet"}, 200)
			}
			if preview(claude)["allowed"] != false || preview(other)["allowed"] != true {
				t.Fatal("provider choices lost")
			}
			ask(claude, false)
			// A provider registered under another name gets only its own choice.
			b.llmFactory.Register("claude", other)
			ask(other, true)
			unknown := &memoryRecipient{name: "unknown"}
			b.llmFactory.Register("claude", unknown)
			ask(unknown, false)
			localMemoryPost(t, f, "/api/settings/system-model", map[string]any{"provider": "claude", "model": "sonnet", "memory": map[string]any{"review": preview(claude)["review"], "allowed": true}}, 400)
			if b.configManager.AllowsMemory("claude") {
				t.Fatal("mismatched save granted access")
			}
		})
	}
}

func TestMyMemoryCanRevokeWhenApprovalLedgerIsMissing(t *testing.T) {
	f := newDraftServerFixture(t)
	addMemory(t, f, "I prefer trains")
	const provider = "claude"
	read := func() map[string]any {
		t.Helper()
		code, data := f.call(t, http.MethodGet, knowledgePath+"/provider-preview?provider="+provider, nil)
		if code != 200 {
			t.Fatal(code, data)
		}
		return data
	}
	save := func(allowed bool, want int) {
		t.Helper()
		localMemoryPost(t, f, knowledgePath+"/provider-choice", map[string]any{"provider": provider, "review": read()["review"], "allowed": allowed}, want)
	}
	save(true, 200)
	path, err := f.builder.workspaceFileStore.GetFolderPath(f.hqID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(path, ".ori", "personal-assistant-knowledge.json"), filepath.Join(path, "ledger-backup")); err != nil {
		t.Fatal(err)
	}
	if code, data := f.call(t, http.MethodGet, knowledgePath, nil); code == 200 {
		t.Fatalf("shelf treated missing approval records as healthy: %v", data)
	}
	if data := read(); data["unavailable"] != true || data["allowed"] != true || len(data["facts"].([]any)) != 0 {
		t.Fatal(data)
	}
	save(false, 200)
	save(true, 409)
	if f.builder.configManager.AllowsMemory(provider) {
		t.Fatal("could not revoke")
	}
}
