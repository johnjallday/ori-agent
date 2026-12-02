package filejanitor

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Filing taking over a folder linked earlier for agents to change ends that
// access in the same step: approved moves are the service's own, and no agent
// holds a tool that changes the folder.
func TestConfirmSetupNarrowsAnEarlierWritableLink(t *testing.T) {
	service, store := newTestService(t)
	root := inboxFixture(t)
	ws := store.workspaces["ws-1"]
	ws.DirectoryReferences = []workspace.DirectoryReference{{ID: "inbox", WorkspaceID: ws.ID, Name: "Inbox", Path: root}}
	ws.MCPBindings = []workspace.MCPBinding{{ID: "files", ServerName: "filesystem", Alias: workspace.WorkspaceFilesBindingAlias, Enabled: true,
		Config: map[string]any{"roots": []string{"/somewhere/else"}, "linked_folders": map[string]any{"inbox": map[string]any{"path": root}}}}}
	if !ws.AgentsCanChangeFolder(root) {
		t.Fatal("fixture: the folder was not writable")
	}
	if _, err := service.ConfirmSetup(SetupRequest{WorkspaceID: ws.ID, Path: root}); err != nil {
		t.Fatal(err)
	}
	ws = store.workspaces["ws-1"]
	if ws.AgentsCanChangeFolder(root) {
		t.Fatalf("agents can still change the folder Filing manages: %+v", ws.MCPBindings)
	}
	if len(ws.DirectoryReferences) != 1 || len(ws.MCPBindings) != 2 {
		t.Fatalf("refs=%+v bindings=%+v", ws.DirectoryReferences, ws.MCPBindings)
	}
}
