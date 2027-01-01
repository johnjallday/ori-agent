package server

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
)

func TestHomeCategoriesRefineRequiresCurrentApproval(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Albums", "Masters", "Private"} {
		if err := os.MkdirAll(filepath.Join(home, "Documents", name), 0o750); err != nil {
			t.Fatal(err)
		}
	}
	f := newDraftServerFixtureWithHome(t, home)
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	const endpoint = "/api/personal-assistant/home-categories"
	post := func(action string, data map[string]any, code int) map[string]any {
		t.Helper()
		data["action"], data["hq"] = action, f.hqID
		return localMemoryPost(t, f, endpoint, data, code)
	}
	reader := sessionhttp.FolderNamesReader{Model: "small (lmstudio)", Pin: "secret-endpoint"}
	available := false
	var calls int
	const reply = `{"suggestions":[{"folder":1,"category":"Music","reason":"Masters often refer to recordings."}]}`
	behavior := ""
	reader.Ask = func(ctx context.Context, prompt, payload string) (*llm.ChatResponse, error) {
		calls++
		if _, ok := ctx.Deadline(); !ok || !strings.Contains(prompt, "name: categorize-folders") || payload != `{"folders":["Masters"]}` {
			t.Fatal(prompt, payload)
		}
		switch behavior {
		case "error":
			return nil, errors.New("secret error details")
		case "tool":
			return &llm.ChatResponse{Content: reply, ToolCalls: []llm.ToolCall{{Name: "read_file"}}}, nil
		case "change":
			reader.Pin = "changed-during-call"
		case "bad":
			return &llm.ChatResponse{Content: "secret error details"}, nil
		}
		return &llm.ChatResponse{Content: reply}, nil
	}
	f.builder.server.Handlers.Session.SetFolderNamesReader(func(_ context.Context, owner string) (sessionhttp.FolderNamesReader, bool) {
		return reader, available && owner == "local"
	})
	d := post("scan", map[string]any{"roots": []string{"documents"}}, 200)
	revision := d["revision"]
	data := map[string]any{"revision": revision}
	post("refine-preview", data, 503)
	available = true
	preview := post("refine-preview", data, 200)
	if preview["model"] != reader.Model || preview["review"] == "" || preview["pin"] != nil {
		t.Fatal(preview)
	}
	var id string
	for _, entry := range preview["options"].(map[string]any)["folders"].([]any) {
		row := entry.(map[string]any)
		if row["name"] == "Masters" {
			id = row["id"].(string)
		}
	}
	if id == "" {
		t.Fatal(preview)
	}
	data["selection"] = map[string]any{"ids": []string{id}}
	post("refine", data, 409)
	data["review"] = preview["review"]
	reader.Pin = "different-destination"
	post("refine", data, 409)
	approve := func() { data["review"] = post("refine-preview", map[string]any{"revision": revision}, 200)["review"] }
	approve()
	if calls != 0 {
		t.Fatal("premature call")
	}
	rows := post("refine", data, 200)["suggestions"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["id"] != id {
		t.Fatal(rows)
	}
	post("refine", data, 409)
	if calls != 1 {
		t.Fatal("receipt reused")
	}
	for _, mode := range []string{"tool", "error", "bad", "change"} {
		approve()
		behavior = mode
		code := 503
		if mode == "change" {
			code = 409
		}
		if failure := post("refine", data, code); strings.Contains(failure["message"].(string), "secret") {
			t.Fatal(failure)
		}
	}
	if latest := post("open", map[string]any{}, 200); latest["revision"] != revision || len(latest["shared"].(map[string]any)) != 0 {
		t.Fatal("suggestion changed state", latest)
	}
	approve()
	applied := post("apply", map[string]any{"revision": revision, "assignments": []map[string]string{{"id": id, "category": "Studio"}}}, 200)
	if applied["can_undo"] != true || len(applied["shared"].(map[string]any)) != 0 {
		t.Fatal(applied)
	}
	post("refine", data, 409)
	data["revision"] = applied["revision"]
	data["selection"] = map[string]any{"ids": []string{id}}
	post("refine", data, 400)
	if calls != 5 {
		t.Fatal("stale review sent")
	}
}

func TestHomeCategoriesOneUseReview(t *testing.T) {
	var c categoryReviews
	target := categoryTarget{revision: "v1"}
	key := c.issue(target)
	c.pending[0].expires = time.Now().Add(-time.Second)
	if c.consume(key, target) {
		t.Fatal("accepted expired approval")
	}
	key = c.issue(target)
	var wg sync.WaitGroup
	var count atomic.Int32
	for range 12 {
		wg.Go(func() {
			if c.consume(key, target) {
				count.Add(1)
			}
		})
	}
	wg.Wait()
	if count.Load() != 1 {
		t.Fatal(count.Load())
	}
}
