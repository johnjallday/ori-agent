package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
)

func TestInterestBaseIdentityAndVisit(t *testing.T) {
	h, cleanup := createTestHandler(t)
	defer cleanup()
	h.currentUserID = func(context.Context) (string, error) { return "owner", nil }
	group := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Travel"})
	group.Kind, group.OwnerUserID = "group", "owner"
	group.SharedData = map[string]any{deferredGroupManagerKey: true, "discovery_interest": "travel", manualWorkspaceKey: true}
	if h.OwnsInterestBase(t.Context(), group) || !h.NeedsManagerSetupForVisit(group) || !h.buildWorkspaceRoster(group).ManagerSetupRequired {
		t.Fatal("an ordinary group bypassed setup")
	}
	group.SetSharedData(interestBaseKey, interestBaseIdentity(group.ID, group.OwnerUserID))
	data, err := json.Marshal(group)
	if err != nil {
		t.Fatal(err)
	}
	reload := func() *workspace.Workspace {
		ws := new(workspace.Workspace)
		if err := json.Unmarshal(data, ws); err != nil {
			t.Fatal(err)
		}
		return ws
	}
	ws := reload()
	ws.Name = "Music Production"
	if !h.OwnsInterestBase(t.Context(), ws) || h.NeedsManagerSetupForVisit(ws) || h.buildWorkspaceRoster(ws).ManagerSetupRequired || !h.NeedsManagerSetup(ws) {
		t.Fatal("rename or reload lost the distinction between a visit and work")
	}
	for name, change := range map[string]func(*workspace.Workspace){
		"copy":        func(w *workspace.Workspace) { w.ID = "another" },
		"transferred": func(w *workspace.Workspace) { w.OwnerUserID = "other" },
		"foreign": func(w *workspace.Workspace) {
			w.OwnerUserID = "other"
			w.SetSharedData(interestBaseKey, interestBaseIdentity(w.ID, "other"))
		},
		"ordinary":             func(w *workspace.Workspace) { w.Kind = "workspace" },
		"linked":               func(w *workspace.Workspace) { w.AssistantProjectLink = &workspace.AssistantProjectLink{} },
		"provider unavailable": func(w *workspace.Workspace) { w.AssistantProgramState = &workspace.AssistantProgramState{} },
		"removed provider":     func(w *workspace.Workspace) { w.SetSharedData(workspace.RemovedAssistantProgramStateKey, true) },
		"missing role policy":  func(w *workspace.Workspace) { delete(w.SharedData, deferredGroupManagerKey) },
		"inactive":             func(w *workspace.Workspace) { w.Status = "" },
	} {
		changed := reload()
		change(changed)
		if h.OwnsInterestBase(t.Context(), changed) {
			t.Errorf("%s admitted as an interest Base", name)
		}
	}
}

func newInterestBase(t *testing.T) (*Handler, *workspace.Workspace) {
	t.Helper()
	h, cleanup := createTestHandler(t)
	t.Cleanup(cleanup)
	files, root := newTestFileStore(t, h)
	h.SetWorkspaceTaskStore(workspace.NewSyncStore(session.NewWorkspaceStoreAdapter(h.store), files))
	h.currentUserID = userprofile.LocalUserProvider{}.CurrentUserID
	id, digest := reviewCreationOperation(t, h, map[string]any{"kind": "group", "interest_base": true, "name": "Travel"})
	before, err := h.workspaceTaskStore.List()
	if err != nil || len(before) != 0 {
		t.Fatal("review created a workspace")
	}
	w, result := creationOperationRequest(t, h, http.MethodPost, "/"+id+"/confirm", map[string]any{"review_digest": digest})
	if w.Code != http.StatusCreated {
		t.Fatalf("confirm: %d %s", w.Code, w.Body)
	}
	baseID := result["folder"].(map[string]any)["id"].(string)
	base, err := h.workspaceTaskStore.Get(baseID)
	if err != nil || !h.OwnsInterestBase(t.Context(), base) || base.ParentID != "" || len(base.GetAgentInstances()) != 0 || len(h.agentStore.ListAgents()) != 0 {
		t.Fatalf("expected a solo Base: %v, %v", base, err)
	}
	assertScopedGroupScaffolding(t, h, base.ID, filepath.Join(root, "travel"))
	return h, base
}

func TestInterestBaseCreatedAloneAndReopensAfterRename(t *testing.T) {
	h, base := newInterestBase(t)
	ctx := t.Context()
	for _, extra := range []string{"parent_id", "template_id", "role_staffing", "existing_agent_names", "unstaffed_group", "group_roster", "project_path", "discovery_interest", "shared_data", "owner_user_id"} {
		req := map[string]any{"name": "Extra", "interest_base": true, "kind": "group", extra: nil}
		w, _ := creationOperationRequest(t, h, http.MethodPost, "", map[string]any{"id": uuid.NewString(), "request": req})
		if w.Code != http.StatusBadRequest {
			t.Errorf("accepted %s", extra)
		}
	}
	id, digest := reviewCreationOperation(t, h, map[string]any{"kind": "group", "interest_base": true, "name": "TRAVEL"})
	w, _ := creationOperationRequest(t, h, http.MethodPost, "/"+id+"/confirm", map[string]any{"review_digest": digest})
	if w.Code != http.StatusConflict {
		t.Fatalf("collision: %d %s", w.Code, w.Body)
	}
	ws, err := h.store.GetWorkspace(ctx, base.ID)
	if err != nil || ws.Name != "Travel" {
		t.Fatal("collision changed the original")
	}
	if err := h.renameWorkspace(ctx, ws, "Writing", ""); err != nil {
		t.Fatal(err)
	}
	fresh, err := h.workspaceTaskStore.Get(base.ID)
	if err != nil || fresh.Name != "Writing" || h.NeedsManagerSetupForVisit(fresh) || h.buildWorkspaceRoster(fresh).ManagerSetupRequired ||
		h.RequireManager(base.ID) != workspacemanager.ErrManagerRequired {
		t.Fatalf("wrong admission after rename: %v", err)
	}
	if err := h.fillOrdinaryWorkspaceRole(fresh, roleStaffingInput{RoleID: groupManagerRoleID, Mode: roleStaffingModeCreate, Name: "Writing Manager"}); err != nil {
		t.Fatal(err)
	}
	if err := h.RequireManager(base.ID); err != nil {
		t.Fatal(err)
	}
}

func TestInterestBaseLeavesExistingFolderAlone(t *testing.T) {
	h, _ := newInterestBase(t)
	path := filepath.Join(h.workspaceStore.BasePath(), "writing")
	if err := os.Mkdir(path, 0750); err != nil {
		t.Fatal(err)
	}
	id, digest := reviewCreationOperation(t, h, map[string]any{"kind": "group", "interest_base": true, "name": "Writing"})
	w, _ := creationOperationRequest(t, h, http.MethodPost, "/"+id+"/confirm", map[string]any{"review_digest": digest})
	if w.Code != http.StatusConflict {
		t.Fatalf("collision: %d %s", w.Code, w.Body)
	}
	assertCreationOperationState(t, h, id, "refused")
	files, err := os.ReadDir(path)
	if err != nil || len(files) != 0 {
		t.Fatalf("adopted existing folder: %v %v", files, err)
	}
	all, err := h.workspaceTaskStore.List()
	if err != nil || len(all) != 1 {
		t.Fatalf("created another group: %v %v", all, err)
	}
}

func TestInterestBaseRefusesRacingSlugWithoutLeavingPendingReview(t *testing.T) {
	h, _ := newInterestBase(t)
	id, digest := reviewCreationOperation(t, h, map[string]any{"kind": "group", "name": "Writing", "interest_base": true})
	original := h.store
	h.store = failingWorkspaceCreateStore{HybridStore: original, err: session.ErrWorkspaceSlugConflict}
	w, _ := creationOperationRequest(t, h, http.MethodPost, "/"+id+"/confirm", map[string]any{"review_digest": digest})
	h.store = original
	if w.Code != http.StatusConflict {
		t.Fatalf("racing slug: %d %s", w.Code, w.Body)
	}
	assertCreationOperationState(t, h, id, "refused")
}
