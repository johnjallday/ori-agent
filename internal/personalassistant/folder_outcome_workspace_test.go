package personalassistant

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// outcomeWorkspaceHost is the host's read of where a workspace stands now, as
// a test sets it.
type outcomeWorkspaceHost struct {
	now   FolderOutcomeWorkspace
	read  bool
	asked []string
}

func (h *outcomeWorkspaceHost) lookup(_ context.Context, workspaceID string) (FolderOutcomeWorkspace, bool) {
	h.asked = append(h.asked, workspaceID)
	return h.now, h.read
}

// namedOffer reads one offer the way the drawer polls it.
func namedOffer(t *testing.T, f *folderDigestFixture, offerID string) FolderOfferView {
	t.Helper()
	view, err := f.service.CurrentOffer(context.Background(), "local", offerID)
	if err != nil || view.Offer == nil {
		t.Fatalf("read %s = %+v, %v", offerID, view, err)
	}
	return *view.Offer
}

// Only links to the receipt's own workspace move: a parent Home's library and
// a workspace whose slug merely starts the same way are kept, and the outcome
// it was copied from is not touched.
func TestOutcomeOnWorkspace_MovesOnlyItsOwnWorkspaceLinks(t *testing.T) {
	recorded := FolderOutcome{
		Kind: FolderChoiceProject, WorkspaceID: "ws-desktop", Route: "/workspaces/desktop",
		HomeRoute: "/workspaces/music-home/assistant#projectLibraryPanel",
		Receipt: []FolderReceiptRow{
			{Kind: "workspace", Name: "Desktop", Route: "/workspaces/desktop/"},
			{Kind: "workspace", Name: "Desktop 2", Route: "/workspaces/desktop-2"},
			{Kind: "folder", Name: "Desktop"},
		},
	}
	gone := outcomeOnWorkspace(recorded, "desktop", "")
	if gone.Route != "" || gone.HomeRoute != recorded.HomeRoute || gone.Receipt[0].Route != "" ||
		gone.Receipt[1].Route != "/workspaces/desktop-2" || gone.Receipt[2].Route != "" {
		t.Fatalf("gone = %+v", gone)
	}
	moved := outcomeOnWorkspace(recorded, "desktop", "desk")
	if moved.Route != "/workspaces/desk" || moved.Receipt[0].Route != "/workspaces/desk/" || moved.Receipt[1].Route != "/workspaces/desktop-2" {
		t.Fatalf("moved = %+v", moved)
	}
	if recorded.Route != "/workspaces/desktop" || recorded.Receipt[0].Route != "/workspaces/desktop/" {
		t.Fatalf("the recorded outcome was changed: %+v", recorded)
	}
	for _, route := range []string{"", "/agents/desktop", "https://example.com/workspaces/desktop"} {
		if got := rerouteWorkspace(route, "desktop", "desk"); got != route {
			t.Fatalf("rerouteWorkspace(%q) = %q", route, got)
		}
	}
}

// A folder workspace the user deleted is not listed on Today: it has no page
// to open.
func TestToday_DeletedFolderWorkspaceIsNotListed(t *testing.T) {
	now := time.Date(2026, 10, 6, 12, 0, 0, 0, time.UTC)
	for _, status := range []workspace.WorkspaceStatus{workspace.StatusActive, workspace.StatusTrashed} {
		store, _ := newTodayWorkspace(t, now)
		folder := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Thesis"})
		folder.ID, folder.FolderSlug, folder.Status = "project-1", "thesis", status
		if err := store.Save(folder); err != nil {
			t.Fatal(err)
		}
		setUp := now.Add(-2 * time.Hour)
		receipts := &stubFolderReceipts{offers: []FolderOffer{{
			ID: "project", ResolvedAt: &setUp, Subject: FolderCandidateRecord{Name: "thesis-draft"},
			Outcome: &FolderOutcome{Kind: FolderChoiceProject, WorkspaceID: "project-1"},
		}}}
		service := NewTodayService(stubTodayRelationship{projection: baseTodayProjection()}, stubTodayBrief{}, store, stubTodayFollowUps{})
		service.SetFolderReceiptReader(receipts)
		service.now = func() time.Time { return now }
		got, err := service.Get(context.Background(), "local")
		if err != nil {
			t.Fatal(err)
		}
		listed := findKind(got.WorkingOn.Items, "folder_workspace") != nil
		if listed != (status == workspace.StatusActive) {
			t.Fatalf("%s: folder workspace listed = %t", status, listed)
		}
		setUpListed := findKind(got.Done.Items, "folder_setup") != nil
		if setUpListed != (status == workspace.StatusActive) {
			t.Fatalf("%s: folder setup listed under Done = %t", status, setUpListed)
		}
		if status != workspace.StatusTrashed {
			continue
		}
		for _, items := range [][]TodayItem{got.NeedsYou.Items, got.WorkingOn.Items, got.Done.Items} {
			for _, item := range items {
				if strings.HasPrefix(item.Route, "/workspaces/thesis") {
					t.Fatalf("Today links to the deleted workspace: %+v", item)
				}
			}
		}
	}
}
