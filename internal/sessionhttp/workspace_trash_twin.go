package sessionhttp

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// Creating a workspace whose name matches a restorable one in the Trash stops
// and asks the owner: bring the old one back, or start fresh. The server
// decides: a create is refused with a trash_twin conflict unless it states
// trash_twin: "start_fresh". "Bring it back" is the ordinary restore of the
// twin, so it never creates anything.
//
// A flow that creates a workspace with nobody naming it at that moment (the
// assistant, the hire flow, setup journeys, template installs) states
// "start fresh" in its request. No flow restores a workspace on its own.

// trashTwinStartFresh is the only accepted trash_twin decision.
const trashTwinStartFresh = "start_fresh"

// trashTwinConflictType is the conflict type beside folder_slug in a create's
// 409 body.
const trashTwinConflictType = "trash_twin"

// trashTwin is the restorable workspace in the Trash a create would shadow.
type trashTwin struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	// FolderSlug is the folder name it comes back under, which is how its
	// page is addressed after "Bring it back".
	FolderSlug string `json:"folder_slug,omitempty"`
	DeletedAt  string `json:"deleted_at,omitempty"`
	// Anchored: the workspace worked in a folder outside the Workspace
	// Directory. Deleting it removed it from Ori; that folder never moved and
	// is still on the Mac, so "is in Trash" is the wrong phrase for it.
	Anchored bool `json:"anchored"`
}

// refuseTrashTwin answers 409 when the request has a twin and did not choose
// to start fresh, and 400 for an unknown decision. It reports whether the
// create may go on. A twin that cannot be checked does not block the create:
// the question is only asked about a workspace that can really come back.
func (h *Handler) refuseTrashTwin(w http.ResponseWriter, ctx context.Context, req createWorkspaceRequest, kind session.WorkspaceKind) bool {
	switch strings.TrimSpace(req.TrashTwin) {
	case trashTwinStartFresh:
		return true
	case "":
	default:
		_ = orihttp.RespondBadRequest(w, `trash_twin must be "start_fresh"`)
		return false
	}
	twin := h.findTrashTwin(ctx, req.Name, firstNonEmptyString(req.FolderSlug, req.Name), kind)
	if twin == nil {
		return true
	}
	writeTrashTwinConflict(w, req.Name, twin)
	return false
}

// findTrashTwin returns the most recently deleted restorable workspace of the
// same kind whose name matches (ignoring case and spaces at the ends) or whose
// folder name would be the same, or nil.
func (h *Handler) findTrashTwin(ctx context.Context, name, folderName string, kind session.WorkspaceKind) *trashTwin {
	name = strings.TrimSpace(name)
	slug := agentworkspace.Slugify(strings.TrimSpace(folderName))
	if name == "" || h.store == nil {
		return nil
	}
	rows, err := h.store.ListWorkspaces(ctx)
	if err != nil {
		logger.Warn("Could not look for a workspace in the Trash with the same name", logger.Fields{"error": err.Error()})
		return nil
	}
	var best *trashTwin
	var bestAt time.Time
	for _, row := range rows {
		if row.Status != session.WorkspaceStatusTrashed || normalizedKind(row.Kind) != normalizedKind(kind) {
			continue
		}
		if !strings.EqualFold(strings.TrimSpace(row.Name), name) && (slug == "" || row.FolderSlug != slug) {
			continue
		}
		full, err := h.store.GetWorkspace(ctx, row.ID)
		if err != nil || full == nil || !workspaceRestorable(full) {
			continue
		}
		deletedAt := workspaceTrashDeletedAt(full)
		if best != nil && !deletedAt.After(bestAt) {
			continue
		}
		_, trashedPath := workspaceTrashPaths(full)
		best = &trashTwin{
			ID: full.ID, Name: full.Name, Kind: string(normalizedKind(full.Kind)), FolderSlug: full.FolderSlug,
			Anchored: trashedPath == "" || agentworkspace.ShapeFromSharedData(full.SharedData) == agentworkspace.ShapeAnchored,
		}
		if !deletedAt.IsZero() {
			best.DeletedAt = deletedAt.UTC().Format(time.RFC3339)
		}
		bestAt = deletedAt
	}
	return best
}

// workspaceRestorable reports whether a restore would find the trashed
// workspace's folder where its record says: in the Trash, or (for a folder
// that was only unregistered) still at its original place. A member trashed
// with its group has no restore record of its own and is never offered.
func workspaceRestorable(ws *session.Workspace) bool {
	originalPath, trashedPath := workspaceTrashPaths(ws)
	if strings.TrimSpace(originalPath) == "" {
		return false
	}
	location := trashedPath
	if location == "" {
		location = originalPath
	}
	info, err := os.Stat(location)
	return err == nil && info.IsDir()
}

func workspaceTrashDeletedAt(ws *session.Workspace) time.Time {
	if ws == nil || ws.SharedData == nil {
		return time.Time{}
	}
	raw, _ := ws.SharedData[workspaceTrashSharedDataKey].(map[string]any)
	text, _ := raw["deleted_at"].(string)
	at, err := time.Parse(time.RFC3339, text)
	if err != nil {
		return time.Time{}
	}
	return at
}

func normalizedKind(kind session.WorkspaceKind) session.WorkspaceKind {
	if kind == session.WorkspaceKindGroup {
		return session.WorkspaceKindGroup
	}
	return session.WorkspaceKindWorkspace
}

// handleTrashTwinCheck serves GET /api/workspaces/trash-twin?name=&kind=&folder_slug=.
// A create screen asks before it submits, so the choice appears before any
// review is saved. It is a read: the create still refuses on its own.
func (h *Handler) handleTrashTwinCheck(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	query := r.URL.Query()
	name := strings.TrimSpace(query.Get("name"))
	if name == "" {
		_ = orihttp.RespondBadRequest(w, "name is required")
		return
	}
	kind, err := parseWorkspaceKind(query.Get("kind"))
	if err != nil {
		_ = orihttp.RespondBadRequest(w, err.Error())
		return
	}
	orihttp.WriteJSON(w, map[string]any{"twin": h.findTrashTwin(r.Context(), name, firstNonEmptyString(query.Get("folder_slug"), name), kind)})
}

func writeTrashTwinConflict(w http.ResponseWriter, workspaceName string, twin *trashTwin) {
	message := fmt.Sprintf("%q is in the Trash. Bring it back, or start fresh.", twin.Name)
	if twin.Anchored {
		message = fmt.Sprintf("%q was removed from Ori; its folder is still on your Mac. Bring it back, or start fresh.", twin.Name)
	}
	_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
		"success": false,
		"error":   message,
		"code":    trashTwinConflictType,
		"conflict": map[string]any{
			"type": trashTwinConflictType,
			"twin": twin,
		},
		"workspace_name": workspaceName,
	})
}
