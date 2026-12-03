package sessionhttp

import (
	"context"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestOptionalGroupManagerOnlyFillsItsOwnVacancy(t *testing.T) {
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
	if h.NeedsManagerSetup(readGroup()) || empty.FilledCount != 0 || empty.TotalCount != 1 || empty.Roles[0].Required || empty.Roles[0].ReadOnly {
		t.Fatalf("vacancy not optional: %+v", empty)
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
	if filled.FilledCount != 1 || filled.EntryAgentName != "Client Manager" {
		t.Fatalf("wrong group roster: %+v", filled)
	}
	assertScopedGroupScaffolding(t, h, group, filepath.Join(root, "client-work"))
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
