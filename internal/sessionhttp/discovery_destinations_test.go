package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/session"
)

func TestDiscoveryBaseMissingIsNotAnEmptySlot(t *testing.T) {
	h, base := newInterestBase(t)
	h.SetFolderManagerService(folderagent.NewService(folderagent.Deps{ActiveHQ: func(context.Context, string) string { return "hq" }}))
	row, err := h.store.GetWorkspace(t.Context(), base.ID)
	if err != nil {
		t.Fatal(err)
	}
	row.Status = session.WorkspaceStatusMissing
	if err := h.store.UpdateWorkspace(t.Context(), row); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	h.listWorkspaces(w, httptest.NewRequest(http.MethodGet, "/api/workspaces?discovery_hq=hq", nil))
	var list struct{ Groups map[string]discoveryGroup }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &list) != nil || list.Groups[base.ID].Kind != "unavailable" {
		t.Fatalf("missing Base was not protected: %s", w.Body)
	}
}

func TestDiscoveryBaseManagerRejectsUnavailableModel(t *testing.T) {
	h, base := newInterestBase(t)
	h.SetFolderManagerService(folderagent.NewService(folderagent.Deps{ActiveHQ: func(context.Context, string) string { return "hq" }}))
	h.SetJourneyModels(func(context.Context) []folderagent.HireModel { return nil })
	r := httptest.NewRequest(http.MethodPut, "/", strings.NewReader(`{"mode":"create","name":"Iris","provider":"local","model":"gone"}`))
	r.SetPathValue("workspaceID", base.ID)
	r.SetPathValue("roleID", groupManagerRoleID)
	r.Header.Set("X-Ori-Discovery-HQ", "hq")
	r.Header.Set("X-Ori-Base-Operation", base.SharedData[creationOperationIDKey].(string))
	w := httptest.NewRecorder()
	h.PutWorkspaceRole(w, r)
	if w.Code != 409 || !strings.Contains(w.Body.String(), "model is unavailable") || len(h.agentStore.ListAgents()) > 0 {
		t.Fatalf("unavailable model: %d %s", w.Code, w.Body)
	}
}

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
