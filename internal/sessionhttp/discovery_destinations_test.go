package sessionhttp

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
)

func TestDiscoveryBaseRequiresLiveOwnerAndOriginalReceipt(t *testing.T) {
	h, base := newInterestBase(t)
	ctx := t.Context()
	row, err := h.store.GetWorkspace(ctx, base.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := h.renameWorkspace(ctx, row, "New name", ""); err != nil {
		t.Fatal(err)
	}
	if got := h.discoveryGroup(ctx, row); got.Kind != "base" || got.Original != "Travel" {
		t.Fatalf("lost verified Base after rename: %+v", got)
	}
	stale := *row
	stale.FolderSlug = "old"
	if got := h.discoveryGroup(ctx, &stale); got.Kind != "unavailable" {
		t.Fatalf("accepted stale route: %+v", got)
	}
	h.currentUserID = func(context.Context) (string, error) { return "someone-else", nil }
	if got := h.discoveryGroup(ctx, row); got.Kind != "unavailable" {
		t.Fatalf("reused another owner's Base: %+v", got)
	}
	h.SetFolderManagerService(folderagent.NewService(folderagent.Deps{
		ActiveHQ: func(context.Context, string) string { return "another-hq" },
	}))
	w := httptest.NewRecorder()
	h.listWorkspaces(w, httptest.NewRequest(http.MethodGet, "/api/workspaces?discovery_hq=previous", nil))
	if w.Code != http.StatusForbidden {
		t.Fatalf("old HQ list: %d", w.Code)
	}
	r := httptest.NewRequest(http.MethodPost, "/api/workspaces/create-operations", nil)
	r.Header.Set("X-Ori-Discovery-HQ", "previous")
	w = httptest.NewRecorder()
	h.handleWorkspaceCreationOperations(w, r, "")
	if w.Code != http.StatusConflict {
		t.Fatalf("old HQ review: %d", w.Code)
	}
}
