package workspacerun

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A goal run's suggestion keeps its move on the Backlog ticket, whether or not
// Ori can run it, and the run moves nothing.
func TestMissionBridge_StoresASuggestedMove(t *testing.T) {
	folder := t.TempDir()
	if err := os.Mkdir(filepath.Join(folder, "Song A"), 0o700); err != nil {
		t.Fatal(err)
	}
	wsStore := workspace.NewInMemoryStore()
	ws := makeMissionWorkspace(t, wsStore)
	if err := wsStore.Update(ws.ID, func(w *workspace.Workspace) error {
		if w.SharedData == nil {
			w.SharedData = map[string]any{}
		}
		w.SharedData["primary_directory_id"] = "songs"
		return w.AddDirectoryReference(workspace.DirectoryReference{ID: "songs", WorkspaceID: ws.ID, Name: "Songs", Path: folder})
	}); err != nil {
		t.Fatal(err)
	}
	evidence := workspace.BackupEvidence{}
	bridge, runner := bridgeWithRunner(t, wsStore, `{"items": [
		{"kind": "task", "title": "Sort", "why": "w", "move": {"moves": [{"into": "Done", "items": ["Song A"]}]}},
		{"kind": "task", "title": "Out", "why": "the manager's words", "move": {"moves": [{"into": "../Out", "items": ["Song A"]}]}},
		{"kind": "task", "title": "Plain"}]}`, &evidence)
	if _, err := bridge.TriggerMissionRun(context.Background(), ws.ID, 2); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(runner.lastTask.Description, `own work folder is "Songs"`) || strings.Contains(runner.lastTask.Description, folder) {
		t.Fatal("the prompt does not name the folder, or names its path")
	}
	fresh, _ := wsStore.Get(ws.ID)
	tickets := map[string]workspace.Task{}
	for _, task := range suggestedTickets(fresh) {
		tickets[task.Description] = task
	}
	sort, out, plain := tickets["Sort"], tickets["Out"], tickets["Plain"]
	if len(tickets) != 3 || !workspace.IsMoveTicket(&sort) || !workspace.IsMoveTicket(&out) || workspace.IsMoveTicket(&plain) {
		t.Fatalf("tickets = %+v", tickets)
	}
	move, _ := sort.Context[workspace.TicketMoveContextKey].(map[string]any)
	if at, _ := move["folder"].(map[string]any); at["dir_id"] != "songs" || at["workspace_id"] != ws.ID || move["cannot"] != nil {
		t.Fatalf("move = %+v", move)
	}
	cannot, _ := out.Context[workspace.TicketMoveContextKey].(map[string]any)
	if text, _ := cannot["cannot"].(string); !strings.Contains(text, "outside the work folder") || cannot["moves"] != nil {
		t.Fatalf("cannot = %+v", cannot)
	}
	for _, task := range []workspace.Task{sort, out} {
		ticket := workspace.NewTicket(&task, ws.ID, ws.Name)
		if ticket.Suggestion == nil || ticket.Suggestion.DetailsEdited || strings.Contains(ticket.Description, "Done") {
			t.Fatalf("suggestion = %+v", ticket.Suggestion)
		}
	}
	if _, err := os.Stat(filepath.Join(folder, "Song A")); err != nil {
		t.Fatal("the run moved something")
	}
}
