package session

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/testutil/testdb"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestReviewedHomeTrashRollsBackMismatchedMembership(t *testing.T) {
	db := testdb.Open(t)
	store := NewHybridStoreWithDB(db, 50)
	t.Cleanup(func() { _ = store.Close() })
	ctx := t.Context()
	for _, ws := range []*Workspace{
		{ID: "home", Name: "Home", FolderSlug: "home", Status: WorkspaceStatusActive},
		{ID: "folder", Name: "Folder", FolderSlug: "folder", ParentID: "home", Status: WorkspaceStatusActive},
		{ID: "late", Name: "Late member", FolderSlug: "late-member", ParentID: "folder", Status: WorkspaceStatusActive},
	} {
		if err := store.CreateWorkspace(ctx, ws); err != nil {
			t.Fatal(err)
		}
	}
	home, err := store.GetWorkspace(ctx, "home")
	if err != nil {
		t.Fatal(err)
	}
	a := NewWorkspaceStoreAdapter(store)
	check := func(status WorkspaceStatus) {
		t.Helper()
		for _, id := range []string{"home", "folder", "late"} {
			ws, err := store.GetWorkspace(ctx, id)
			if err != nil || ws.Status != status {
				t.Fatalf("%s: want %s, got %+v (%v)", id, status, ws, err)
			}
		}
	}
	if err := a.RecordHomeTrash(home.ID, home.Version, []string{"folder"}, "original", "trashed"); !errors.Is(err, workspace.ErrAssistantTopologyConflict) {
		t.Fatalf("unreviewed member: %v", err)
	}
	check(WorkspaceStatusActive)
	if err := a.RecordHomeTrash(home.ID, home.Version, []string{"folder", "late"}, "original", "trashed"); err != nil {
		t.Fatal(err)
	}
	check(WorkspaceStatusTrashed)
	folder, err := store.GetWorkspace(ctx, "folder")
	if err != nil {
		t.Fatal(err)
	}
	late, err := store.GetWorkspace(ctx, "late")
	if err != nil {
		t.Fatal(err)
	}
	late.ParentID = "different-folder"
	if err := NewSQLiteStore(db).RestoreReviewedHomeRows(ctx, home, []*Workspace{folder, late}); !errors.Is(err, workspace.ErrAssistantTopologyConflict) {
		t.Fatalf("reparented member: %v", err)
	}
	check(WorkspaceStatusTrashed)
}
