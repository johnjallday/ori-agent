package sessionhttp

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestOverviewRequiresVerifiedAnchorAndOneCurrentManager(t *testing.T) {
	h, roots := everydayFixture(t)
	row := everydaySetup(t, h, map[string]string{"downloads": everydayReview(t, h)[1].Review})[1]
	ws, err := h.workspaceStore.Get(row.WorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	payload := map[string]any{}
	h.addWorkspaceFolderPresentation(payload, session.ConvertAgentWorkspace(ws))
	ref := payload["directory_references"].([]map[string]any)[0]
	room, ok := ref["overview_room"].(map[string]string)
	if !ok || room["kind"] != "downloads" || room["manager"] != row.Manager || ref["downloads"] != nil {
		t.Fatalf("expected an interior without enabling automatic mailroom reads: %+v", ref)
	}
	anchor := ws.DirectoryReferences[0]
	reject := func(r workspace.DirectoryReference) {
		t.Helper()
		if kind, _ := h.overviewAnchor(ws, &r); kind != "" {
			t.Fatalf("unexpected %q room", kind)
		}
	}
	other := anchor
	other.ID = "incidental"
	reject(other)
	ws.Kind = "group"
	reject(anchor)
	ws.Kind = ""
	ws.Designation = "personal_hq"
	reject(anchor)
	ws.Designation = ""
	ws.AgentInstances = append(ws.AgentInstances, ws.AgentInstances[0])
	reject(anchor)
	ws.AgentInstances = ws.AgentInstances[:1]
	was := roots["desktop"]
	roots["desktop"] = roots["downloads"]
	reject(anchor)
	roots["desktop"] = was
	if err := os.Rename(anchor.Path, anchor.Path+".away"); err != nil {
		t.Fatal(err)
	}
	reject(anchor)
	if err := os.Mkdir(anchor.Path, 0o750); err != nil {
		t.Fatal(err)
	}
	reject(anchor) // a new folder at the same path cannot inherit Quick setup
	delete(ws.SharedData, everydayRootKey)
	if kind, name := h.overviewAnchor(ws, &anchor); kind != "downloads" || name != row.Manager {
		t.Fatal("an ordinary staffed Downloads anchor lost its room")
	}
	other = anchor
	other.Path = filepath.Join(t.TempDir(), "Downloads")
	if err := os.Mkdir(other.Path, 0o750); err != nil {
		t.Fatal(err)
	}
	reject(other)
}
