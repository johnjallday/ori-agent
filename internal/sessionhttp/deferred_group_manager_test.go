package sessionhttp

import (
	"context"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestDeferredGroupManagerOnlyFillsItsOwnVacancy(t *testing.T) {
	h, cleanup := createTestHandler(t)
	defer cleanup()
	files, root := newTestFileStore(t, h)
	h.SetWorkspaceTaskStore(workspace.NewSyncStore(session.NewWorkspaceStoreAdapter(h.store), files))
	group, err := h.createFromTemplate(context.Background(), createWorkspaceRequest{Kind: "group", Name: "Client work", UnstaffedGroup: true})
	if err != nil {
		t.Fatal(err)
	}
	readGroup := func() *workspace.Workspace {
		t.Helper()
		ws, err := h.workspaceTaskStore.Get(group)
		if err != nil {
			t.Fatal(err)
		}
		return ws
	}
	empty := h.buildWorkspaceRoster(readGroup())
	if !h.NeedsManagerSetup(readGroup()) || !empty.ManagerSetupRequired || empty.FilledCount != 0 || empty.TotalCount != 1 || !empty.Roles[0].Required || empty.Roles[0].ReadOnly {
		t.Fatalf("missing manager must require setup: %+v", empty)
	}
	// Even an attached agent with the role's display name is not a manager
	// without the explicit role binding. It must not prevent a subsequent hire.
	if err := h.agentStore.CreateAgent("Group manager", nil); err != nil {
		t.Fatal(err)
	}
	if err := h.workspaceTaskStore.Update(group, func(ws *workspace.Workspace) error {
		ws.AgentInstances = workspace.AgentInstancesFromNames("Group manager")
		return ws.SetEntryAgentName("Group manager")
	}); err != nil {
		t.Fatal(err)
	}
	if !h.NeedsManagerSetup(readGroup()) || !h.buildWorkspaceRoster(readGroup()).ManagerSetupRequired {
		t.Fatal("unbound entry agent bypassed setup")
	}
	request := roleStaffingInput{RoleID: "group-manager", Mode: roleStaffingModeCreate, Name: "Client Manager"}
	stale := readGroup()
	if err := h.fillOrdinaryWorkspaceRole(stale, request); err != nil {
		t.Fatal(err)
	}
	manager, ok := h.agentStore.GetAgent(request.Name)
	if !ok || !manager.WorkspaceManager.ManagesWorkspace(group) {
		t.Fatal("manager not bound to this group")
	}
	request.Name = "Second candidate"
	if err := h.fillOrdinaryWorkspaceRole(stale, request); err == nil {
		t.Fatal("a stale vacancy accepted another manager")
	}
	if _, exists := h.agentStore.GetAgent(request.Name); exists {
		t.Fatal("stale hire left an agent")
	}
	filled := h.buildWorkspaceRoster(readGroup())
	if filled.FilledCount != 1 || filled.EntryAgentName != "Client Manager" || filled.ManagerSetupRequired || h.NeedsManagerSetup(readGroup()) {
		t.Fatalf("wrong group roster: %+v", filled)
	}
	assertScopedGroupScaffolding(t, h, group, filepath.Join(root, "client-work"))
	if err := h.agentStore.DeleteAgent(filled.EntryAgentName); err != nil {
		t.Fatal(err)
	}
	missing := h.buildWorkspaceRoster(readGroup())
	if !h.NeedsManagerSetup(readGroup()) || !missing.ManagerSetupRequired || !missing.Roles[0].NeedsClear {
		t.Fatal("a deleted manager should reopen setup, not admit a specialist")
	}
	if err := h.clearOrdinaryWorkspaceRole(readGroup(), groupManagerRoleID, true); err != nil {
		t.Fatalf("clear missing group manager: %v", err)
	}
	if err := h.fillOrdinaryWorkspaceRole(readGroup(), request); err != nil {
		t.Fatalf("hire replacement: %v", err)
	}
	child := createTestWorkspace(t, h, "Existing project")
	patchWorkspaceParent(t, h, child, group, http.StatusOK)
	member, err := h.workspaceTaskStore.Get(child)
	if err != nil {
		t.Fatal(err)
	}
	if err := h.fillOrdinaryWorkspaceRole(member, request); err == nil {
		t.Fatal("group role available on a member")
	}
}
