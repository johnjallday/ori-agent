package sessionhttp

import (
	"context"
	"errors"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Existing workspaces get a read-only Files link, never a change of anchor,
// project locator, team, MCP grant, plugin or Home membership. A managed file
// connection is required so adding a reference cannot synthesize write access.
func (h *Handler) desktopTarget(ws *workspace.Workspace, owner string) bool {
	if !h.OrdinaryWorkspace(ws) || LinkedLookOwner(ws) != owner || ws.Shape() != workspace.ShapeManaged || ws.ProjectPath != "" || (ws.Status != "" && ws.Status != workspace.StatusActive) {
		return false
	}
	if project, err := workspace.GetProjectEntryLocator(ws.SharedData); err != nil || project != nil {
		return false
	}
	for _, binding := range ws.GetMCPBindings() {
		if binding.Alias == workspaceFilesMCPAlias && binding.ServerName == "filesystem" {
			return true
		}
	}
	return false
}

func (h *Handler) DesktopTargets(source string) []workspace.DesktopTarget {
	store := h.anchorStore()
	if store == nil || h.workspaceStore == nil {
		return nil
	}
	ws, err := store.Get(source)
	if err != nil || ws == nil {
		return nil
	}
	ids, err := h.workspaceStore.List()
	if err != nil {
		return nil
	}
	var out []workspace.DesktopTarget
	for _, id := range ids {
		if id == source {
			continue
		}
		candidate, err := store.Get(id)
		if err == nil && h.desktopTarget(candidate, LinkedLookOwner(ws)) {
			out = append(out, workspace.DesktopTarget{ID: id, Name: candidate.Name})
		}
	}
	return out
}

type desktopAnchorCheck struct{}

// SetUpDesktopProject runs only after a separate, signed project review. The
// source check runs under the same lock as every other anchor/attach commit.
func (h *Handler) SetUpDesktopProject(ctx context.Context, source, path string, target workspace.DesktopTarget, verify func() bool) error {
	changed := errors.New("desktop project review changed")
	store := h.anchorStore()
	if verify == nil || store == nil || h.workspaceStore == nil || target.ID == source {
		return changed
	}
	ws, err := store.Get(source)
	if err != nil || ws == nil {
		return changed
	}
	owner := LinkedLookOwner(ws)
	if h.currentUserID != nil {
		user, err := h.currentUserID(ctx)
		if err != nil || user != owner {
			return changed
		}
	}
	if target.ID == "" {
		staff := false
		ctx = context.WithValue(ctx, desktopAnchorCheck{}, verify)
		_, err := h.createFromTemplate(ctx, createWorkspaceRequest{Name: filepath.Base(path), Blank: true, CreateTemplateAgents: &staff, AnchorPath: path})
		return err
	}
	unlock := projectconnection.LockAttachCommit()
	defer unlock()
	if checked, err := h.validateAnchorPath(path, ""); err != nil || checked != path || !verify() {
		return changed
	}
	return store.Update(target.ID, func(current *workspace.Workspace) error {
		if !h.desktopTarget(current, owner) || current.Name != target.Name || current.AgentsCanChangeFolder(path) {
			return changed
		}
		for _, ref := range current.DirectoryReferences {
			if workspace.SameFolder(ref.Path, path) {
				return changed
			}
		}
		return current.AddDirectoryReference(workspace.DirectoryReference{Name: filepath.Base(path), Path: path})
	})
}
