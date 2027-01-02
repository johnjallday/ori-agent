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
		if mode == "goal" && !strings.Contains(payload, `"goal":"Surprise me"`) {
			t.Fatal(payload)
		}
		switch mode {
		case "tool":
			return &llm.ChatResponse{ToolCalls: []llm.ToolCall{{Name: "read_file"}}}, nil
		case "switch":
			reader.Pin = "other"
		case "finish":
			if !strings.Contains(payload, `"answer":"My own music"`) {
				t.Fatal(payload)
			}
			return &llm.ChatResponse{Content: `{"action":"finish","folders":[1],"text":"A recording session."}`}, nil
		}
		if !strings.Contains(payload, ".rpp") {
			t.Fatal(payload)
		}
		return &llm.ChatResponse{Content: `{"action":"focus","folders":[1],"text":""}`}, nil
	}
	available := false
	f.builder.server.Handlers.Session.SetFolderNamesReader(func(context.Context, string) (sessionhttp.FolderNamesReader, bool) { return reader, available })
	if got := post("look-open", 200)["guide"]; got != nil {
		t.Fatal("offered unavailable model", got)
	}
	post("look-guide", 503)
	available = true
	approve := func() {
		t.Helper()
		prev := post("look-open", 200)["guide"].(map[string]any)
		if prev["model"] != reader.Model || prev["review"] == nil || strings.Contains(fmt.Sprint(prev), "endpoint") || prev["approved"] != false {
			t.Fatal(prev)
		}
		data["review"] = prev["review"]
	}
	post("look-guide", 409)
	approve()
	reader.Pin = "changed"
	post("look-guide", 409)
	approve()
	// Old checklist clients cannot implicitly opt into sharing the tree.
	look["rows"] = []int{0}
	post("look-guide", 400)
	delete(look, "rows")
	if calls != 0 {
		t.Fatal(calls)
	}
	// A changed destination between the picker and a new scan must not
	// send the scan to a different provider, even with the same model name.
	rescan := func(change bool) {
		t.Helper()
		opened := post("look-open", 200)
		look["explore"] = opened["guide"].(map[string]any)["review"]
		look["picks"] = []any{opened["picked"].([]any)[0].(map[string]any)["id"]}
		if change {
			reader.Pin = "other-host"
		}
		scanned := post("look-start", 200)
		delete(look, "explore")
		data["revision"] = scanned["look_revision"]
		guide := scanned["guide"].(map[string]any)
		if guide["approved"] != !change || calls != 0 {
			t.Fatal(guide, calls)
		}
		data["review"] = guide["review"]
	}
	rescan(true)
	rescan(false)
	next := post("look-guide", 200)
	post("look-guide", 409)
	data["review"] = next["review"]
	look["answer"] = "My own music"
	mode = "finish"
	out := post("look-guide", 200)
	post("look-guide", 409)
	delete(look, "answer")
	if calls != 2 || out["review"] != nil || !strings.Contains(fmt.Sprint(out), "recording session") {
		t.Fatal(out, calls)
	}
	if strings.Contains(fmt.Sprint(post("look-open", 200)), "recording session") {
		t.Fatal("saved model answer")
	}
	look["goal"] = "surprise"
	approve()
	look["goal"] = "find"
	post("look-guide", 409)
	look["goal"] = "my private draft"
	post("look-open", 400)
	look["goal"] = "track" // Music alone is not production intent.
	post("look-open", 400)
	look["goal"] = "surprise"
	mode = "goal"
	approve()
	post("look-guide", 200)
	if calls != 3 {
		t.Fatal(calls)
	}
	delete(look, "goal")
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
	if calls != 5 {
		t.Fatal(calls)
	}
}
