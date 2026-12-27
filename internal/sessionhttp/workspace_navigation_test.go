package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

func navigationRow(t *testing.T, h *Handler, id string) session.Workspace {
	t.Helper()
	w := httptest.NewRecorder()
	h.listWorkspaces(w, httptest.NewRequest("GET", "/api/workspaces?tree=true", nil))
	var body struct{ Folders []session.Workspace }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &body) != nil || w.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("tree response: %d", w.Code)
	}
	for _, row := range body.Folders {
		if row.ID == id {
			return row
		}
	}
	t.Fatalf("missing destination %s", id)
	return session.Workspace{}
}

func TestNavigationBaseWithoutHQ(t *testing.T) {
	h, base := newInterestBase(t)
	row := navigationRow(t, h, base.ID)
	if row.NavigationKind != "base" || len(row.Children) != 0 {
		t.Fatalf("empty Base: %q, %d children", row.NavigationKind, len(row.Children))
	}
	row.FolderSlug = "stale"
	if h.navigationKind(base.OwnerUserID, &row, base) != "" {
		t.Fatal("classified a stale route")
	}
	h.currentUserID = func(context.Context) (string, error) { return "another", nil }
	if got := navigationRow(t, h, base.ID); got.NavigationKind != "" || got.FolderSlug != base.FolderSlug {
		t.Fatal("foreign Base should retain only its ordinary link")
	}
	h.currentUserID = nil
	if navigationRow(t, h, base.ID).NavigationKind != "" {
		t.Fatal("classified without a viewer")
	}
}

func TestNavigationLinkedDesktopBeforeHire(t *testing.T) {
	h, roots := everydayFixture(t)
	h.currentUserID = userprofile.LocalUserProvider{}.CurrentUserID
	row := everydaySetup(t, h, map[string]string{"desktop": everydayReview(t, h)[2].Review})[2]
	if got := navigationRow(t, h, row.WorkspaceID); got.NavigationKind != "desktop" || got.QuickSetupReadyFolder != "" {
		t.Fatalf("unfilled Desktop: %q, ready %q", got.NavigationKind, got.QuickSetupReadyFolder)
	}
	if err := os.Rename(roots["desktop"], roots["desktop"]+".away"); err != nil {
		t.Fatal(err)
	}
	if navigationRow(t, h, row.WorkspaceID).NavigationKind != "" {
		t.Fatal("classified a missing anchor")
	}
}
