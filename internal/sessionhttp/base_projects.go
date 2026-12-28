package sessionhttp

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type projectFolderChoice struct {
	Token      string `json:"selection_token"`
	Individual bool   `json:"individual"`
	Name       string `json:"name"`
	Marker     string `json:"marker"`
	Access     string `json:"access"`
	Existing   bool   `json:"existing"`
	Key        string `json:"key"`
	Review     string `json:"review"`
}

func (h *Handler) selectedProjectRoot(token, id string) string {
	resolver, ok := h.pathSelections.(interface {
		ResolveFor(string, string) (string, error)
	})
	if !ok || token == "" {
		return ""
	}
	root, err := resolver.ResolveFor(token, id)
	if err != nil {
		return ""
	}
	checked, err := folderpath.Check(root, h.everydayGuards())
	if err != nil || checked.Path != root {
		return ""
	}
	return root
}

func (h *Handler) codeCollection(ctx context.Context, ws *workspace.Workspace, owner string) (baseCollection, error) {
	if h.workspaceStore == nil || h.store == nil || !isInterestBase(ws, owner) {
		return baseCollection{}, sql.ErrNoRows
	}
	disk, err := h.workspaceStore.Get(ws.ID)
	if err != nil || !isInterestBase(disk, owner) || disk.ID != ws.ID {
		return baseCollection{}, sql.ErrNoRows
	}
	c, err := h.readCollection(ctx, owner, ws.ID)
	if err != nil || c.Interest != "code" {
		return baseCollection{}, sql.ErrNoRows
	}
	return c, nil
}

// Bind both ends of the selection, including a link already granting access.
// Do not disclose physical identifiers to the page or accept paths from it.
func (h *Handler) projectChoice(ws *workspace.Workspace, c baseCollection, root, parentID string, pick projectFolderChoice, identity string) (projectFolderChoice, *workspace.DirectoryReference, error) {
	if identity == "" || parentID == "" || !welcomeText(pick.Name, 255) || strings.ContainsAny(pick.Name, "/\\") || pick.Name == "." || pick.Name == ".." {
		return pick, nil, workspace.ErrSourceChanged
	}
	path := root
	if pick.Individual {
		if pick.Name != filepath.Base(root) {
			return pick, nil, workspace.ErrSourceChanged
		}
	} else {
		path = filepath.Join(root, pick.Name)
	}
	checked, err := folderpath.Check(path, h.everydayGuards())
	if err != nil || checked.Path != path || directoryid.At(path) != identity {
		return pick, nil, workspace.ErrSourceChanged
	}
	ref, err := ws.ExistingBaseLink(path)
	if err != nil {
		return pick, nil, err
	}
	pick.Existing = ref != nil
	if ref == nil {
		ref = &workspace.DirectoryReference{Path: path, Name: pick.Name}
	}
	own, err := h.workspaceStore.GetFolderPath(ws.ID)
	if err != nil || own == "" {
		return pick, nil, workspace.ErrSourceChanged
	}
	view := ws.ViewLinkedFolder(*ref, own)
	if view.Internal || view.Missing || directoryid.At(ref.Path) != identity {
		return pick, nil, workspace.ErrSourceChanged
	}
	pick.Key = baseProof("project", ws.ID, identity)
	pick.Access = view.Access
	pick.Review = ""
	pick.Review = baseProof("link", ws.OwnerUserID, ws.ID, ws.Version, c.Revision, ref.ID, parentID, pick)
	return pick, ref, nil
}

func (h *Handler) reviewProjects(w http.ResponseWriter, r *http.Request, ws *workspace.Workspace, c baseCollection, token string, individual bool) {
	root := h.selectedProjectRoot(token, ws.ID)
	projects, parent, partial, err := workspace.DiscoverBaseProjects(r.Context(), root, individual)
	if err != nil {
		_ = orihttp.RespondConflict(w, "That folder is unavailable. Choose a readable projects folder on this device.")
		return
	}
	options := make([]projectFolderChoice, 0, len(projects))
	for _, project := range projects {
		pick, _, err := h.projectChoice(ws, c, root, parent, projectFolderChoice{Token: token, Individual: individual, Name: project.Name, Marker: project.Marker}, project.Identity)
		if err != nil {
			partial = true
			continue
		}
		options = append(options, pick)
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"projects": options, "partial": partial})
}

// Stage the batch on the store's private snapshot. A changed or unavailable
// choice aborts the whole update before anything is saved. Rechecking uses
// only the chosen projects, never the parent's other children.
func (h *Handler) linkBaseProjects(ctx context.Context, id, owner string, picks []projectFolderChoice) error {
	ctx, cancel := context.WithTimeout(ctx, folderdigest.DefaultBudget)
	defer cancel()
	return h.workspaceTaskStore.Update(id, func(ws *workspace.Workspace) error {
		c, err := h.codeCollection(ctx, ws, owner)
		if err != nil || ws.ID != id {
			return workspace.ErrSourceChanged
		}
		paths := map[string]string{}
		for _, pick := range picks {
			root := h.selectedProjectRoot(pick.Token, id)
			if root == "" || pick.Review == "" || ctx.Err() != nil || filepath.Base(pick.Name) != pick.Name || pick.Name == "." || pick.Name == ".." || pick.Name == "" {
				return workspace.ErrSourceChanged
			}
			path := root
			if !pick.Individual {
				path = filepath.Join(root, pick.Name)
			}
			identity := directoryid.At(path)
			current, ref, err := h.projectChoice(ws, c, root, directoryid.At(root), pick, identity)
			if err != nil || pick != current || paths[identity] != "" {
				return workspace.ErrSourceChanged
			}
			projects, checked, _, err := workspace.DiscoverBaseProjects(ctx, path, true)
			if err != nil || len(projects) != 1 || checked != identity || projects[0].Marker != pick.Marker {
				return workspace.ErrSourceChanged
			}
			paths[identity] = path
			ref.BaseProjectMarker = pick.Marker
			if pick.Existing {
				err = ws.UpdateDirectoryReference(*ref)
			} else {
				ref.ID = uuid.NewString()
				err = ws.AddDirectoryReference(*ref)
			}
			if err != nil || (ws.AgentsCanChangeFolder(path) != (pick.Access == workspace.LinkedFolderWrite)) {
				return workspace.ErrSourceChanged
			}
		}
		for identity, path := range paths {
			checked, err := folderpath.Check(path, h.everydayGuards())
			if err != nil || checked.Path != path || directoryid.At(path) != identity {
				return workspace.ErrSourceChanged
			}
		}
		latest, err := h.codeCollection(ctx, ws, owner)
		if err != nil || latest.Revision != c.Revision {
			return workspace.ErrSourceChanged
		}
		return ctx.Err()
	})
}

// BaseProjects is local even for a managerless Base. Discovery cannot create
// a workspace, call a model, or change the filesystem or any link.
func (h *Handler) BaseProjects(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if !h.localBasePage(r) {
		_ = orihttp.RespondForbidden(w, "Choose projects in Ori on this device.")
		return
	}
	ws, owner, ok := h.ownedWorkspace(w, r)
	if !ok {
		return
	}
	c, err := h.codeCollection(r.Context(), ws, owner)
	if err != nil {
		_ = orihttp.RespondNotFound(w, "Choose Software Development in this Base first.")
		return
	}
	var input struct {
		Token      string                `json:"selection_token"`
		Individual bool                  `json:"individual"`
		Link       []projectFolderChoice `json:"link"`
	}
	if !decodeStrictActionUpTo(w, r, &input, "Check the selected projects.", 64<<10) {
		return
	}
	if input.Token != "" && input.Link == nil {
		h.reviewProjects(w, r, ws, c, input.Token, input.Individual)
		return
	}
	if input.Token != "" || input.Individual || len(input.Link) < 1 || len(input.Link) > workspace.BaseProjectLimit {
		_ = orihttp.RespondBadRequest(w, "Review up to 64 projects at a time.")
		return
	}
	err = h.linkBaseProjects(r.Context(), ws.ID, owner, input.Link)
	if errors.Is(err, workspace.ErrSourceChanged) {
		_ = orihttp.RespondConflict(w, "A folder, its access or this Base changed. Choose the folders again to review the current list.")
	} else if err != nil {
		_ = orihttp.RespondInternalError(w, "Couldn’t confirm the links. Check Files before trying again.")
	} else {
		_ = orihttp.RespondSuccess(w, map[string]int{"linked": len(input.Link)})
	}
}
