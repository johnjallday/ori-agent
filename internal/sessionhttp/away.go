package sessionhttp

import (
	"context"
	"slices"

	"github.com/johnjallday/ori-agent/internal/awayreview"
	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// AwayManager checks the current seat, not a First look, search grant or
// historic hire. It neither lists the folder nor changes the agent's tools.
func (h *Handler) AwayManager(ctx context.Context, owner, key string) (awayreview.Scope, error) {
	var no awayreview.Scope
	if h == nil || h.folderManager == nil || h.folderSearch == nil || h.workspaceStore == nil || owner == "" || !slices.Contains(everydayKeys[:], key) {
		return no, filesearch.ErrUnavailable
	}
	path, err := h.folderManager.EverydayRoot(key)
	if err != nil {
		return no, filesearch.ErrRoot
	}
	row := everydayFolder{Key: key, Path: path, identity: directoryid.At(path)}
	if row.identity == "" || h.checkEverydayOwner(&row, owner, "", "") != "" || row.Manager == "" {
		return no, filesearch.ErrLink
	}
	ws, err := h.anchorStore().Get(row.WorkspaceID)
	if err != nil || ws == nil || ws.OwnerUserID != owner || ws.ID != row.WorkspaceID || ws.GetStatus() != workspace.StatusActive {
		return no, filesearch.ErrLink
	}
	ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
	if err != nil || ref == nil || ref.Path != path || h.knownAnchorKind(ws, ref) != key {
		return no, filesearch.ErrLink
	}
	kind, manager := h.anchorManager(ws, ref)
	if key == "documents" {
		kind, manager = key, h.DocumentsLibrarian(ctx, owner, ws.ID)
	}
	lead, ok := ws.FindUniqueAgentInstance(manager, "")
	if kind != key || manager != row.Manager || !ok || lead == nil || !lead.EntryPoint || lead.ID == "" {
		return no, filesearch.ErrLink
	}
	// Legacy anchors without a saved physical identity need independent
	// verification. Never infer it from the current spelling alone.
	if ws.SharedData[everydayRootKey] == nil && ws.SharedData[guidedPurposeKey] != documentsPurpose {
		if k, valid := h.folderSearch.StaffingFolderKind(ctx, owner, path, filesearch.WorkspaceMatch{ID: ws.ID, Link: ref.ID}); !valid || k != key {
			return no, filesearch.ErrLink
		}
	}
	other, err := awayBoundaries(ws.ID, manager, lead.ID, h.anchorStore(), h.workspaceStore)
	if err != nil {
		return no, err
	}
	root, err := h.folderSearch.AwayRoot(ctx, owner, key, other)
	if err != nil || root.Path != path || directoryid.At(path) != row.identity {
		return no, filesearch.ErrRoot
	}
	return awayreview.Scope{Workspace: ws.ID, WorkspaceName: ws.Name, Reference: ref.ID, Manager: manager, Instance: lead.ID, Root: root, Slug: ws.FolderSlug}, nil
}

// ChosenScanRoot has no seat. Every registered workspace, including its
// entire subtree, is a denial in both stores.
func (h *Handler) ChosenScanRoot(ctx context.Context, owner, path string) (filesearch.AwayRoot, error) {
	if h == nil || h.folderSearch == nil || h.workspaceStore == nil {
		return filesearch.AwayRoot{}, filesearch.ErrUnavailable
	}
	other, err := awayBoundaries("", "", "", h.anchorStore(), h.workspaceStore)
	if err != nil {
		return filesearch.AwayRoot{}, err
	}
	return h.folderSearch.ChosenRoot(ctx, owner, path, other)
}

// Compare instance IDs, not just names. Take the union of denials: the
// primary can have registrations which have not reached the disk mirror.
func awayBoundaries(id, manager, instance string, stores ...workspace.Store) ([]string, error) {
	var other []string
	for _, store := range stores {
		ids, err := store.List()
		if err != nil || (id != "" && !slices.Contains(ids, id)) {
			return nil, filesearch.ErrUnavailable
		}
		for _, candidate := range ids {
			ws, err := store.Get(candidate)
			if err != nil || candidate == "" || ws == nil || ws.ID != candidate {
				return nil, filesearch.ErrUnavailable
			}
			if candidate == id {
				lead, unique := ws.FindUniqueAgentInstance(manager, "")
				if !unique || lead == nil || !lead.EntryPoint || lead.ID != instance || ws.EntryAgentName() != manager {
					return nil, filesearch.ErrLink
				}
				continue
			}
			for _, ref := range ws.DirectoryReferences {
				if ref.Path != "" {
					other = append(other, ref.Path)
				}
			}
		}
	}
	return other, nil
}
