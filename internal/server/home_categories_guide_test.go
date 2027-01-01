package server

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
)

func TestCategoryGuideRequiresFreshOneUseApproval(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(home, "Documents", "Session")
	if err := os.MkdirAll(root, 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "private-name.rpp"), []byte("personal content"), 0600); err != nil {
		t.Fatal(err)
	}
	f := newDraftServerFixtureWithHome(t, home)
	localMemoryPost(t, f, "/api/onboarding/skip", map[string]any{}, 200)
	const endpoint = "/api/personal-assistant/home-categories"
	look := map[string]any{"category": "Music"}
	data := map[string]any{"hq": f.hqID, "roots": []string{"documents"}, "look": look}
	post := func(action string, code int) map[string]any {
		t.Helper()
		data["action"] = action
		return localMemoryPost(t, f, endpoint, data, code)
	}
	data["revision"] = post("scan-discover", 200)["revision"]
	data["labels"] = []string{"Music"}
	data["revision"] = post("add-categories", 200)["revision"]
	parent := post("look-browse", 200)["choices"].([]any)[0].(map[string]any)
	look["inside"] = parent["id"]
	id := post("look-browse", 200)["choices"].([]any)[0].(map[string]any)["id"]
	look["picks"] = []any{id}
	data["revision"] = post("look-start", 200)["look_revision"]
	reader := sessionhttp.FolderNamesReader{Model: "test (local)", Pin: "endpoint"}
	calls := 0
	mode := ""
	reader.Ask = func(ctx context.Context, prompt, payload string) (*llm.ChatResponse, error) {
		calls++
		if _, ok := ctx.Deadline(); !ok || !strings.Contains(prompt, "name: category-first-look") || !strings.Contains(payload, "Session") || strings.Contains(payload, "Documents") || strings.Contains(payload, "private-name") || strings.Contains(payload, "personal content") {
			t.Fatal(prompt, payload)
		}
		switch mode {
		case "tool":
			return &llm.ChatResponse{ToolCalls: []llm.ToolCall{{Name: "read_file"}}}, nil
		case "switch":
			reader.Pin = "other"
		case "finish":
			if !strings.Contains(payload, ".rpp") {
				t.Fatal(payload)
			}
			return &llm.ChatResponse{Content: `{"action":"finish","folders":[1],"text":"A recording session."}`}, nil
		}
		if strings.Contains(payload, ".rpp") {
			t.Fatal(payload)
		}
		return &llm.ChatResponse{Content: `{"action":"inspect","folders":[1],"text":"Check for recording projects."}`}, nil
	}
	available := false
	f.builder.server.Handlers.Session.SetFolderNamesReader(func(context.Context, string) (sessionhttp.FolderNamesReader, bool) { return reader, available })
	post("look-guide-preview", 503)
	available = true
	approve := func() {
		t.Helper()
		prev := post("look-guide-preview", 200)
		if prev["model"] != reader.Model || prev["review"] == nil || strings.Contains(fmt.Sprint(prev), "endpoint") {
			t.Fatal(prev)
		}
		data["review"] = prev["review"]
		look["rows"] = []int{0}
	}
	post("look-guide", 409)
	approve()
	reader.Pin = "changed"
	post("look-guide", 409)
	approve()
	look["rows"] = []int{9}
	post("look-guide", 400)
	if calls != 0 {
		t.Fatal(calls)
	}
	approve()
	next := post("look-guide", 200)
	post("look-guide", 409)
	data["review"] = next["review"]
	delete(look, "rows")
	mode = "finish"
	out := post("look-guide", 200)
	if calls != 2 || out["review"] != nil || !strings.Contains(fmt.Sprint(out), "recording session") {
		t.Fatal(out, calls)
	}
	if strings.Contains(fmt.Sprint(post("look-open", 200)), "recording session") {
		t.Fatal("saved model answer")
	}
	mode = "tool"
	approve()
	post("look-guide", 503)
	mode = "switch"
	approve()
	post("look-guide", 409)
	approve()
	if err := os.Rename(root, root+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(root, 0750); err != nil {
		t.Fatal(err)
	}
	post("look-guide", 409)
	if calls != 4 {
		t.Fatal(calls)
	}
}
