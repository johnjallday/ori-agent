package server

import (
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/testutil/testdb"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestLibraryDeadlineConfirmationReusesTicket(t *testing.T) {
	db := testdb.Open(t)
	defer func() { _ = db.Close() }()
	ctx := t.Context()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "HQ"})
	ws.Status = workspace.StatusActive
	ws.OwnerUserID = "local"
	store := workspace.NewInMemoryStore()
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	sessions := session.NewSQLiteStore(db)
	if err := sessions.CreateWorkspace(ctx, &session.Workspace{ID: ws.ID, Name: "HQ", OwnerUserID: "local", Status: session.WorkspaceStatusActive, Kind: session.WorkspaceKindWorkspace, CreatedAt: time.Now(), UpdatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	b := ServerBuilder{workspaceStore: store, personalHQService: personalhq.NewService(userprofile.NewSQLiteStore(db), sessions), followUpService: followup.NewService(followup.NewSQLiteStore(db))}
	decision := filesearch.LibraryDeadline{ID: "invoice-decision", Date: "2027-02-14", Title: "Review due date"}
	if _, err := b.libraryTicket(ctx, "local", ws.ID, decision); err == nil {
		t.Fatal("undesignated target")
	}
	if _, err := b.personalHQService.Designate(ctx, "local", ws.ID); err != nil {
		t.Fatal(err)
	}
	id, err := b.libraryTicket(ctx, "local", ws.ID, decision)
	if err != nil || id == "" {
		t.Fatal(id, err)
	}
	again, err := b.libraryTicket(ctx, "local", ws.ID, decision)
	if err != nil || id != again {
		t.Fatal(again, err)
	}
	saved, err := store.Get(ws.ID)
	if err != nil || len(saved.Tasks) != 1 {
		t.Fatal(saved, err)
	}
	item, err := b.followUpService.FindBySource(ctx, "local", "document_deadline", decision.ID)
	if err != nil || item.RelatedTask == nil || item.RelatedTask.TaskID != id || item.DueAt == nil {
		t.Fatal(item, err)
	}
}
