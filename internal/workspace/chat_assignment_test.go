package workspace

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

func chatFixture(t *testing.T) (*InMemoryStore, *Workspace, ChatAssignment, string) {
	t.Helper()
	dir := t.TempDir()
	info, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if directoryid.Witness(info) == "" {
		t.Skip("witnessed file access is unavailable on this platform")
	}
	path := filepath.Join(dir, "Quote.txt")
	if err := os.WriteFile(path, []byte("quote text"), 0600); err != nil {
		t.Fatal(err)
	}
	ws := NewWorkspace(CreateWorkspaceParams{Name: "Offers", Agents: []string{"Mira"}})
	ws.FolderSlug = "offers"
	ws.DirectoryReferences = []DirectoryReference{{ID: "linked", Name: "Quotes", Path: dir, WorkspaceID: ws.ID}}
	store := NewInMemoryStore()
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	i := ws.AgentInstances[0]
	a := ChatAssignment{Owner: "local", Conversation: "chat", Message: "reply", Workspace: ws.ID, Instance: i.ID, Agent: i.Name, Node: i.NodeID, Directory: "linked", Files: []string{"Quote.txt"}, Executor: "model"}
	if err := a.Review(ws, "compare"); err != nil {
		t.Fatal(err)
	}
	return store, ws, a, path
}
func TestChatTicketBoundToReviewedFilesAndAgent(t *testing.T) {
	store, ws, a, path := chatFixture(t)
	service := NewTicketService(store)
	create := func(brief string) (*Ticket, bool, error) { return service.CreateChatTicket("ticket", brief, a) }
	if _, _, err := create("different"); err == nil {
		t.Fatal("accepted changed brief")
	}
	if _, created, err := create("compare"); err != nil || !created {
		t.Fatalf("not created: %v", err)
	}
	if _, created, err := create("compare"); err != nil || created {
		t.Fatalf("replay: %v", err)
	}
	fresh, _ := store.Get(ws.ID)
	task, err := fresh.GetTask("ticket")
	if err != nil {
		t.Fatal(err)
	}
	runner := ChatRunner{Store: store}
	brief, err := runner.Brief(context.Background(), *task, 0)
	if err != nil || !task.AwaitingExecutionIntent || !strings.Contains(brief.User, "quote text") || len(fresh.Tasks) != 1 {
		t.Fatalf("bad review: %v %v", brief, err)
	}
	if err := os.WriteFile(path, []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := runner.Brief(context.Background(), *task, 0); err == nil {
		t.Fatal("accepted replacement")
	}
}
func TestChatTicketRefusesChangedRosterOrGrant(t *testing.T) {
	for _, change := range []func(*Workspace){func(w *Workspace) { w.AgentInstances[0].ID = "other" }, func(w *Workspace) { w.DirectoryReferences = nil }, func(w *Workspace) { w.OwnerUserID = "other" }} {
		store, ws, a, _ := chatFixture(t)
		if err := store.Update(ws.ID, func(w *Workspace) error { change(w); return nil }); err != nil {
			t.Fatal(err)
		}
		if _, _, err := NewTicketService(store).CreateChatTicket("ticket", "compare", a); err == nil {
			t.Fatal("accepted stale review")
		}
	}
}
