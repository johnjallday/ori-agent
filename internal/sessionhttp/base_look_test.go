package sessionhttp

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestBaseLookSelectionUsesOnlySavedLabels(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		t.Fatal("model resolved during selection")
		return WelcomePlanner{}
	})
	id := uuid.NewString()
	if code, _, _ := postCollected(t, h, ws.ID, map[string]string{"id": id, "kind": "idea", "title": "Trip", "text": "private"}); code != 200 {
		t.Fatal(code)
	}
	root := testProjectFolder(t, t.TempDir(), "Atlas", "go.mod")
	if err := h.workspaceTaskStore.Update(ws.ID, func(w *workspace.Workspace) error {
		return w.AddDirectoryReference(workspace.DirectoryReference{ID: "atlas", Name: "Atlas", Path: root})
	}); err != nil {
		t.Fatal(err)
	}
	welcomePost(t, ws.ID, h.BaseGuide, guideAction{Action: "pause", Revision: g.Revision, Step: 1, Preferences: &basePreferences{Purpose: "private draft"}}, 200, &g)
	req := &lookRequest{}
	a := guideAction{Action: "look_sources", Revision: g.Revision, Look: req}
	var c lookCatalog
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &c)
	if c.Snapshot == "" || len(c.Labels) != 2 || c.folders != nil {
		t.Fatalf("%+v", c)
	}
	a.Action = "look_inspect"
	req.Snapshot = c.Snapshot
	key := "note:" + id
	for _, bad := range [][]string{nil, {key, key}, {"folder:unknown"}, {root}} {
		req.Selection = bad
		welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	}
	req.Selection = []string{key}
	var result lookCatalog
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &result)
	if len(result.Labels) != 1 || result.Labels[0].Title != "Trip" {
		t.Fatalf("%+v", result)
	}
	if saved := getGuide(t, h, ws.ID, 200); saved.Draft == nil || saved.Draft.Purpose != "private draft" || saved.Revision != g.Revision {
		t.Fatal("modified draft")
	}
	h.currentUserID = func(context.Context) (string, error) { return "other", nil }
	welcomePost(t, ws.ID, h.BaseGuide, a, 404, nil)
}
