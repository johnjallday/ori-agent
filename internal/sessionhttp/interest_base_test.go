package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/store"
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

func baseRequest(name string) map[string]any {
	return map[string]any{"kind": "group", "name": name, "interest_base": true,
		"base_manager": BaseManagerChoice{Mode: "create", Name: name + " Manager", Provider: "test", Model: "ready"}}
}

func baseHandler(t *testing.T) (*Handler, string) {
	t.Helper()
	h, cleanup := createTestHandler(t)
	t.Cleanup(cleanup)
	files, root := newTestFileStore(t, h)
	h.SetWorkspaceTaskStore(workspace.NewSyncStore(session.NewWorkspaceStoreAdapter(h.store), files))
	h.currentUserID = userprofile.LocalUserProvider{}.CurrentUserID
	h.SetJourneyModels(func(context.Context) []folderagent.HireModel {
		return []folderagent.HireModel{{Provider: "test", Model: "ready"}}
	})
	h.workspaceBuild = &WorkspaceBuildDeps{ModelAvailable: func(provider, model string) bool { return provider == "test" && model == "ready" }}
	return h, root
}

// Reconstruct the persisted solo Base and completed receipt from before
// manager review was required. No production create path can opt into it.
func newInterestBase(t *testing.T) (*Handler, *workspace.Workspace) {
	t.Helper()
	h, root := baseHandler(t)
	id, digest := reviewCreationOperation(t, h, map[string]any{"kind": "group", "unstaffed_group": true, "name": "Travel"})
	before, err := h.workspaceTaskStore.List()
	if err != nil || len(before) != 0 {
		t.Fatal("review created a workspace")
	}
	w, result := creationOperationRequest(t, h, http.MethodPost, "/"+id+"/confirm", map[string]any{"review_digest": digest})
	if w.Code != http.StatusCreated {
		t.Fatalf("confirm: %d %s", w.Code, w.Body)
	}
	baseID := result["folder"].(map[string]any)["id"].(string)
	if err := h.workspaceTaskStore.Update(baseID, func(ws *workspace.Workspace) error {
		ws.SharedData[interestBaseKey] = interestBaseIdentity(ws.ID, ws.OwnerUserID)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.DB().ExecContext(t.Context(), `UPDATE workspace_creation_operations SET request_json=? WHERE id=?`, `{"kind":"group","interest_base":true,"name":"Travel"}`, id); err != nil {
		t.Fatal(err)
	}
	base, err := h.workspaceTaskStore.Get(baseID)
	if err != nil || !h.OwnsInterestBase(t.Context(), base) || base.ParentID != "" || len(base.GetAgentInstances()) != 0 || len(h.agentStore.ListAgents()) != 0 {
		t.Fatalf("expected a solo Base: %v, %v", base, err)
	}
	assertScopedGroupScaffolding(t, h, base.ID, filepath.Join(root, "travel"))
	return h, base
}

func TestInterestBaseLegacySoloReopensAfterRename(t *testing.T) {
	h, base := newInterestBase(t)
	ctx := t.Context()
	for _, extra := range []string{"parent_id", "template_id", "role_staffing", "existing_agent_names", "unstaffed_group", "group_roster", "project_path", "discovery_interest", "shared_data", "owner_user_id"} {
		req := map[string]any{"name": "Extra", "interest_base": true, "kind": "group", extra: nil}
		w, _ := creationOperationRequest(t, h, http.MethodPost, "", map[string]any{"id": uuid.NewString(), "request": req})
		if w.Code != http.StatusBadRequest {
			t.Errorf("accepted %s", extra)
		}
	}
	id, digest := reviewCreationOperation(t, h, baseRequest("TRAVEL"))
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
	id, digest := reviewCreationOperation(t, h, baseRequest("Writing"))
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
	id, digest := reviewCreationOperation(t, h, baseRequest("Writing"))
	original := h.store
	h.store = failingWorkspaceCreateStore{HybridStore: original, err: session.ErrWorkspaceSlugConflict}
	w, _ := creationOperationRequest(t, h, http.MethodPost, "/"+id+"/confirm", map[string]any{"review_digest": digest})
	h.store = original
	if w.Code != http.StatusConflict {
		t.Fatalf("racing slug: %d %s", w.Code, w.Body)
	}
	assertCreationOperationState(t, h, id, "refused")
	if len(h.agentStore.ListAgents()) != 0 {
		t.Fatal("left a manager after refusing the Base")
	}
}

func TestInterestBaseRequiresReviewedManager(t *testing.T) {
	h, root := baseHandler(t)
	for _, manager := range []any{nil, map[string]any{}, map[string]any{"mode": "assign", "name": "Unknown"}, map[string]any{"mode": "create", "name": "Lee", "provider": "test", "model": "gone"}, map[string]any{"mode": "create", "name": "Lee", "model": "ready", "provider": "test", "system_prompt": "extra"}} {
		req := baseRequest("Travel")
		if manager == nil {
			delete(req, "base_manager")
		} else {
			req["base_manager"] = manager
		}
		w, _ := creationOperationRequest(t, h, "POST", "", map[string]any{"id": uuid.NewString(), "request": req})
		if w.Code != 400 && w.Code != 409 {
			t.Fatalf("admitted %+v: %d", manager, w.Code)
		}
	}
	id, digest := reviewCreationOperation(t, h, baseRequest("Travel"))
	if list, err := h.workspaceTaskStore.List(); err != nil || len(list) != 0 || len(h.agentStore.ListAgents()) != 0 {
		t.Fatal("review created a Base or manager")
	}
	w, result := creationOperationRequest(t, h, "POST", "/"+id+"/confirm", map[string]any{"review_digest": digest})
	if w.Code != 201 {
		t.Fatalf("confirm: %d %s", w.Code, w.Body)
	}
	baseID := result["folder"].(map[string]any)["id"].(string)
	base, err := h.workspaceTaskStore.Get(baseID)
	if err != nil || !h.OwnsInterestBase(t.Context(), base) || h.RequireManager(baseID) != nil || len(base.GetAgentInstances()) != 1 || base.GetAgentInstances()[0].RoleID != groupManagerRoleID {
		t.Fatalf("missing Base manager: %v %v", base, err)
	}
	if g, err := h.readBaseGuide(t.Context(), base, base.OwnerUserID); err != nil || g.Manager != "Travel Manager" {
		t.Fatalf("guide not ready at creation: %v", err)
	}
	profile, ok := h.agentStore.GetAgent("Travel Manager")
	if !ok || profile.WorkspaceManager == nil || !profile.WorkspaceManager.ManagesWorkspace(baseID) {
		t.Fatal("hire not scoped to Base")
	}
	assertScopedGroupScaffolding(t, h, baseID, filepath.Join(root, "travel"))
	assertCreationOperationState(t, h, id, "complete")
	creationOperationRequest(t, h, "POST", "/"+id+"/confirm", map[string]any{"review_digest": digest})
	if list, err := h.workspaceTaskStore.List(); err != nil || len(list) != 1 || len(h.agentStore.ListAgents()) != 1 {
		t.Fatal("duplicate creation on replay")
	}
}

func TestInterestBaseSavedManagerKeepsDefinitionAndRejectsChanges(t *testing.T) {
	h, _ := baseHandler(t)
	if err := h.agentStore.CreateAgent("Alex", &store.CreateAgentConfig{LLMProvider: "test", Model: "ready", SystemPrompt: "Personal instructions"}); err != nil {
		t.Fatal(err)
	}
	saved, _ := h.welcomeAgents(t.Context(), store.ReadStaffingSnapshot(t.Context(), h.agentStore).Profiles)
	if len(saved) != 1 {
		t.Fatal(saved)
	}
	req := baseRequest("Travel")
	req["base_manager"] = BaseManagerChoice{Mode: "assign", Name: saved[0].Name, Revision: saved[0].Revision}
	id, digest := reviewCreationOperation(t, h, req)
	w, result := creationOperationRequest(t, h, "POST", "/"+id+"/confirm", map[string]any{"review_digest": digest})
	if w.Code != 201 {
		t.Fatalf("confirm: %d %s", w.Code, w.Body)
	}
	if err := h.RequireManager(result["folder"].(map[string]any)["id"].(string)); err != nil {
		t.Fatal(err)
	}
	current, _ := h.welcomeAgents(t.Context(), store.ReadStaffingSnapshot(t.Context(), h.agentStore).Profiles)
	if len(current) != 1 || current[0].Revision != saved[0].Revision {
		t.Fatal("assignment edited the saved agent")
	}
	req["name"] = "Writing"
	id, digest = reviewCreationOperation(t, h, req)
	h.workspaceBuild.ModelAvailable = func(string, string) bool { return false }
	w, _ = creationOperationRequest(t, h, "POST", "/"+id+"/confirm", map[string]any{"review_digest": digest})
	if w.Code != 409 {
		t.Fatal("stale agent accepted", w.Code)
	}
	assertCreationOperationState(t, h, id, "refused")
}

func TestBaseInterestExplicitChoiceOnly(t *testing.T) {
	h, _ := baseHandler(t)
	for _, interest := range []string{"audio", "Code", "unknown"} {
		req := baseRequest("Software Development")
		req["base_interest"] = interest
		w, _ := creationOperationRequest(t, h, "POST", "", map[string]any{"id": uuid.NewString(), "request": req})
		if w.Code != 400 {
			t.Fatalf("accepted invalid interest %q: %d", interest, w.Code)
		}
	}
	for _, tt := range []struct{ name, choice string }{{"Software Development", ""}, {"Lab", "code"}} {
		req := baseRequest(tt.name)
		if tt.choice != "" {
			req["base_interest"] = tt.choice
		}
		id, digest := reviewCreationOperation(t, h, req)
		w, result := creationOperationRequest(t, h, "POST", "/"+id+"/confirm", map[string]any{"review_digest": digest})
		if w.Code != 201 {
			t.Fatalf("confirm: %d %s", w.Code, w.Body)
		}
		base := result["folder"].(map[string]any)["id"].(string)
		if err := h.workspaceTaskStore.Update(base, func(ws *workspace.Workspace) error {
			ws.Name = tt.name + " renamed"
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		ws, err := h.workspaceTaskStore.Get(base)
		if err != nil {
			t.Fatal(err)
		}
		c, err := h.readCollection(t.Context(), ws.OwnerUserID, base)
		if err != nil || c.Interest != tt.choice {
			t.Fatalf("interest after rename: %+v %v", c, err)
		}
		if tt.choice == "" {
			changeRoom(t, h, base, `{"appearance":"travel"}`, 200)
			changeRoom(t, h, base, `{"interest":"audio"}`, 400)
			changeRoom(t, h, base, `{"interest":"code"}`, 200)
			changeRoom(t, h, base, `{"interest":"travel"}`, 409)
			again, err := h.readCollection(t.Context(), ws.OwnerUserID, base)
			if err != nil || again.Interest != "code" {
				t.Fatal("lost opt-in")
			}
			other, err := h.readCollection(t.Context(), "another", base)
			if err != nil || other.Interest != "" {
				t.Fatal("leaked interest")
			}
		}
	}
}
