package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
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
		if _, ok := ctx.Deadline(); !ok || !strings.Contains(prompt, "name: match-folders") || payload != `{"folders":["Masters"],"categories":["Music"]}` {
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
	data["selection"] = map[string]any{"ids": []string{id}, "targets": []int{0}}
	post("refine", data, 409)
	data["review"] = post("discover-preview", map[string]any{"revision": revision}, 200)["review"]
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
	data["selection"] = map[string]any{"ids": []string{id}, "targets": []int{0}}
	post("refine", data, 400)
	if calls != 5 {
		t.Fatal("stale review sent")
	}
}

func TestHomeCategoriesOneUseReview(t *testing.T) {
	var c categoryReviews
	target := categoryTarget{revision: "v1"}
	key := c.issue(target, nil)
	c.pending[0].expires = time.Now().Add(-time.Second)
	if _, ok := c.consume(key, target, false); ok {
		t.Fatal("accepted expired approval")
	}
	key = c.issue(target, nil)
	var wg sync.WaitGroup
	var count atomic.Int32
	for range 12 {
		wg.Go(func() {
			if _, ok := c.consume(key, target, false); ok {
				count.Add(1)
			}
		})
	}
	wg.Wait()
	if count.Load() != 1 {
		t.Fatal(count.Load())
	}
}

func TestHomeCategoriesApprovedBatchesCannotExpandOrChangeDestination(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for i := range 105 {
		if err := os.MkdirAll(filepath.Join(home, "Documents", fmt.Sprintf("Sample %02d", i)), 0o750); err != nil {
			t.Fatal(err)
		}
	}
	f := newDraftServerFixtureWithHome(t, home)
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	const endpoint = "/api/personal-assistant/home-categories"
	revision := localMemoryPost(t, f, endpoint, map[string]any{"action": "scan", "hq": f.hqID, "roots": []string{"documents"}}, 200)["revision"]
	var sent [][]string
	mode := ""
	reader := sessionhttp.FolderNamesReader{Model: "local", Pin: "one"}
	reader.Ask = func(_ context.Context, prompt, data string) (*llm.ChatResponse, error) {
		if !strings.Contains(prompt, "name: categorize-folders") {
			t.Fatal(prompt)
		}
		var in struct {
			Folders []string `json:"folders"`
		}
		if err := json.Unmarshal([]byte(data), &in); err != nil {
			t.Fatal(err)
		}
		sent = append(sent, in.Folders)
		switch mode {
		case "limit":
			return &llm.ChatResponse{FinishReason: llm.FinishReasonLength, Content: `{"suggestions":[]}`}, nil
		case "timeout":
			return nil, context.DeadlineExceeded
		case "context":
			return nil, llm.NewProviderError("local", llm.CategoryContextLength, nil)
		case "quota":
			return nil, llm.NewProviderError("local", llm.CategoryQuotaExhausted, nil)
		case "tool":
			return &llm.ChatResponse{FinishReason: llm.FinishReasonLength, ToolCalls: []llm.ToolCall{{Name: "read_file"}}}, nil
		case "invalid":
			return &llm.ChatResponse{Content: "invalid"}, nil
		}
		return &llm.ChatResponse{Content: `{"categories":[{"category":"Samples","reason":"Similar names."}]}`}, nil
	}
	f.builder.server.Handlers.Session.SetFolderNamesReader(func(context.Context, string) (sessionhttp.FolderNamesReader, bool) { return reader, true })
	retry := false
	post := func(action string, key any, ids []string, code int) map[string]any {
		t.Helper()
		return localMemoryPost(t, f, endpoint, map[string]any{"hq": f.hqID, "revision": revision, "action": action, "review": key, "selection": map[string]any{"ids": ids, "retry_smaller": retry && action == "discover"}}, code)
	}
	preview := post("discover-preview", "", nil, 200)
	var ids []string
	for _, item := range preview["options"].(map[string]any)["folders"].([]any) {
		ids = append(ids, item.(map[string]any)["id"].(string))
	}
	if len(ids) != 105 {
		t.Fatal(len(ids))
	}
	post("discover", preview["review"], append(ids[:46:46], ids[0]), 400)
	if len(sent) != 0 {
		t.Fatal("sent an invalid selection")
	}
	one := post("discover", preview["review"], ids[:47], 200)
	if len(sent) != 1 || len(sent[0]) != 47 || one["next"] != nil {
		t.Fatal(sent)
	}
	post("discover", preview["review"], ids, 409)
	approve := func() any { return post("discover-preview", "", nil, 200)["review"] }
	one = post("discover", approve(), ids, 200)
	post("discover-next", one["next"], ids[100:], 400)
	two := post("discover-next", one["next"], nil, 200)
	post("discover-next", one["next"], nil, 409)
	if len(sent) != 3 || len(sent[1]) != 100 || len(sent[2]) != 5 || two["next"] != nil || two["suggestions"].([]any)[0].(map[string]any)["category"] != "Samples" {
		t.Fatal(sent, two)
	}
	preview = post("discover-preview", "", nil, 200)
	one = post("discover", preview["review"], ids, 200)
	reader.Pin = "other"
	post("discover-next", one["next"], nil, 409)
	reader.Pin = "one"
	post("discover-next", one["next"], nil, 409)
	if len(sent) != 4 {
		t.Fatal("sent to unapproved endpoint")
	}
	mode = "limit"
	post("discover", approve(), ids[:47], 503)
	retry = true
	for _, failure := range []string{"quota", "invalid", "tool"} {
		mode = failure
		post("discover", approve(), ids[:47], 503)
	}
	for _, failure := range []string{"timeout", "context", "limit"} {
		mode = failure
		resp := post("discover", approve(), ids[:47], 200)
		if resp["retry_count"] != float64(3) || resp["suggestions"] != nil {
			t.Fatal(resp)
		}
		original := sent[len(sent)-1]
		mode = ""
		var retried []string
		for _, size := range []int{20, 20, 7} {
			key := resp["next"]
			resp = post("discover-next", key, nil, 200)
			post("discover-next", key, nil, 409)
			if len(sent[len(sent)-1]) != size || resp["reviewed"] != float64(size) {
				t.Fatal(resp)
			}
			retried = append(retried, sent[len(sent)-1]...)
		}
		if !slices.Equal(retried, original) || resp["next"] != nil {
			t.Fatal("retry changed the approval", retried)
		}
	}
	mode = "limit"
	first := post("discover", approve(), ids[:47], 200)
	post("discover-next", first["next"], nil, 503)
	first = post("discover", approve(), ids[:47], 200)
	reader.Pin = "changed before retry"
	post("discover-next", first["next"], nil, 409)
}
