package sessionhttp

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestDesktopProjectSetupRechecksReviewAndLeavesTheProjectInPlace(t *testing.T) {
	h, _, _, cleanup := templateTestEnv(t)
	defer cleanup()
	create := func(name string) string {
		out, payload := postCreateWorkspace(t, h, `{"name":"`+name+`"}`)
		if out.Code != http.StatusCreated {
			t.Fatal(out.Body)
		}
		return payload["folder"].(map[string]any)["id"].(string)
	}
	source := create("Desk")
	target := create("Record")
	choices := h.DesktopTargets(source)
	if len(choices) != 1 || choices[0].ID != target {
		t.Fatalf("choices: %+v", choices)
	}
	path := canonicalAnchorTestDir(t)
	project := filepath.Join(path, "Test.RPP")
	if err := os.WriteFile(project, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, choice := range []workspace.DesktopTarget{{}, choices[0]} {
		if err := h.SetUpDesktopProject(context.Background(), source, path, choice, func() bool { return false }); err == nil {
			t.Fatal("stale review accepted")
		}
	}
	if err := h.SetUpDesktopProject(context.Background(), source, path, choices[0], func() bool { return true }); err != nil {
		t.Fatal(err)
	}
	ws, err := h.anchorStore().Get(target)
	if err != nil || ws.IsAnchored() || ws.AgentsCanChangeFolder(path) {
		t.Fatalf("connection changed authority: %v", err)
	}
	if _, err := os.Stat(project); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(canonicalAnchorTestDir(t), "New Song")
	if err := os.Mkdir(other, 0700); err != nil {
		t.Fatal(err)
	}
	if err := h.SetUpDesktopProject(context.Background(), source, other, workspace.DesktopTarget{}, func() bool { return true }); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(other, "workspace.json")); !os.IsNotExist(err) {
		t.Fatal("wrote a record into the project")
	}
}
