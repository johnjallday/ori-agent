package agenthttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The Agents page labels a manager whose workspace can no longer come back,
// on the list it already fetches. Only an agent nothing else lists is
// labelled, because only it can be removed.
func TestAgentsListLabelsManagersOfDeletedWorkspaces(t *testing.T) {
	tmpDir := t.TempDir()
	st, err := store.NewFileStore(filepath.Join(tmpDir, "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	for name, workspaceID := range map[string]string{
		"Gone Manager":   "ws-gone",
		"Live Manager":   "ws-live",
		"Listed Manager": "ws-gone-too",
	} {
		if err := st.CreateAgent(name, &store.CreateAgentConfig{WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: workspaceID}}); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.CreateAgent("Helper", &store.CreateAgentConfig{}); err != nil {
		t.Fatal(err)
	}
	wsPath := filepath.Join(tmpDir, "workspaces")
	if err := os.MkdirAll(wsPath, 0o750); err != nil {
		t.Fatal(err)
	}
	wsStore, err := workspace.NewFileStore(wsPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := wsStore.Save(&workspace.Workspace{
		ID: "ws-other", Name: "Other",
		AgentInstances: []workspace.AgentInstance{{ID: "listed", Name: "Listed Manager"}},
	}); err != nil {
		t.Fatal(err)
	}

	h := New(st)
	h.SetWorkspaceStore(wsStore)
	h.SetDeletedWorkspaceManagerCheck(func(_ context.Context, provenance *agent.WorkspaceManagerProvenance) bool {
		return provenance.WorkspaceID != "ws-live"
	})

	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/api/agents", nil))
	if rr.Code != http.StatusOK {
		t.Fatalf("list = %d: %s", rr.Code, rr.Body.String())
	}
	var body struct {
		Agents []struct {
			Name                    string `json:"name"`
			DeletedWorkspaceManager bool   `json:"deleted_workspace_manager"`
		} `json:"agents"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{"Gone Manager": true, "Live Manager": false, "Listed Manager": false, "Helper": false}
	for _, item := range body.Agents {
		if expected, known := want[item.Name]; known && item.DeletedWorkspaceManager != expected {
			t.Errorf("%s labelled = %v, want %v", item.Name, item.DeletedWorkspaceManager, expected)
		}
	}

	// The roster the Agents page draws reads the dashboard list: same label.
	dashboard := NewDashboardHandler(st)
	dashboard.SetWorkspaceStore(wsStore)
	dashboard.SetDeletedWorkspaceManagerCheck(func(_ context.Context, provenance *agent.WorkspaceManagerProvenance) bool {
		return provenance.WorkspaceID != "ws-live"
	})
	rr = httptest.NewRecorder()
	dashboard.ListAgentsWithStats(rr, httptest.NewRequest(http.MethodGet, "/api/agents/dashboard/list", nil))
	if rr.Code != http.StatusOK {
		t.Fatalf("dashboard list = %d: %s", rr.Code, rr.Body.String())
	}
	body.Agents = nil
	if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, item := range body.Agents {
		if expected, known := want[item.Name]; known {
			seen++
			if item.DeletedWorkspaceManager != expected {
				t.Errorf("dashboard: %s labelled = %v, want %v", item.Name, item.DeletedWorkspaceManager, expected)
			}
		}
	}
	if seen != len(want) {
		t.Fatalf("dashboard listed %d of %d agents: %s", seen, len(want), rr.Body.String())
	}
}
