package server

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A saved agent's own folder tells it from a later agent of the same name, for
// the suggestions saved for it. The page never hears of the folder.
func TestDownloadLeadNamesASavedAgentsOwnFolder(t *testing.T) {
	dataDir, root := t.TempDir(), t.TempDir()
	defaults := types.Settings{Model: "gpt-4o-mini"}
	system, err := store.NewFileStore(filepath.Join(dataDir, "agents.json"), defaults)
	if err != nil {
		t.Fatal(err)
	}
	agents, err := store.NewCompositeStore(system, root, filepath.Join(dataDir, "agent_state"), defaults)
	if err != nil {
		t.Fatal(err)
	}
	if err := agents.CreateAgent("Scout", nil); err != nil {
		t.Fatal(err)
	}
	workspaces := workspace.NewInMemoryStore()
	b := &ServerBuilder{workspaceStore: workspaces, st: agents}
	lead := b.downloadLead("any-workspace", "Scout")
	if lead == nil || lead.WorkspaceCopy || lead.Folder != filepath.Join(root, "Agents", "Scout") {
		t.Fatalf("saved agent = %+v", lead)
	}
	if info, err := os.Stat(lead.Folder); err != nil || !info.IsDir() {
		t.Fatalf("not its folder: %v", err)
	}
	// A workspace that keeps its own copy of the agent shows the copy, and
	// the agent is still the saved one, so a copy made later changes nothing.
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Post", Agents: []string{"Scout"}})
	if err := workspaces.Save(ws); err != nil {
		t.Fatal(err)
	}
	saved, _ := agents.GetAgent("Scout")
	if err := workspaces.SaveWorkspaceAgent(ws.ID, "Scout", saved); err != nil {
		t.Fatal(err)
	}
	if copied := b.downloadLead(ws.ID, "Scout"); copied == nil || !copied.WorkspaceCopy || copied.Folder != lead.Folder {
		t.Fatalf("workspace copy of a saved agent = %+v", copied)
	}
	// An agent only a workspace holds has no folder in the agent store.
	own, id := suggestionLead(t, "", "")
	if copied := own.downloadLead(id, "Avery"); copied == nil || !copied.WorkspaceCopy || copied.Folder != "" {
		t.Fatalf("workspace copy = %+v", copied)
	}
}

// The Mailroom used to learn the lead's face only from the chat check, which
// fails without a model. Who leads the workspace does not depend on one.
func TestDownloadLeadNeedsNoModelAndAGoneAgentIsNobody(t *testing.T) {
	b, id := suggestionLead(t, "", "")
	b.llmFactory = nil
	ag, ok, err := b.workspaceStore.GetWorkspaceAgent(id, "Avery")
	if err != nil || !ok {
		t.Fatal("missing agent")
	}
	ag.Status = types.AgentStatusDisabled // paused, still the lead
	ag.WorkspaceLocalConfigID = "private-id"
	ag.Appearance = types.NewAgentAppearance()
	ag.Appearance.SetUpload("own.png")
	ag.Appearance.SetCharacter("operations-keeper", 1)
	ag.Appearance.Mode = types.AppearanceModeUploaded
	lead := b.downloadLead(id, "Avery")
	if lead == nil || lead.Lead != "Avery" || !lead.WorkspaceCopy || lead.Appearance.UploadedImage() != "own.png" || lead.AppearanceWorkspaceID != id {
		t.Fatalf("the workspace's own copy: %+v", lead)
	}
	if lead.Appearance.Character != nil {
		t.Fatal("disclosed an inactive portrait choice")
	}
	if lead := b.downloadLead(id, "Somebody who left"); lead != nil {
		t.Fatalf("an agent whose record is gone: %+v", lead)
	}
	if lead := b.downloadLead(id, ""); lead != nil {
		t.Fatalf("no lead: %+v", lead)
	}
}
