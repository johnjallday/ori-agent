package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Only the explicit discovery read needs the original creation names. Leave
// the map, tree and ordinary workspace list independent of Personal HQ.
type discoveryGroup struct {
	Kind     string `json:"kind"`
	Interest string `json:"interest,omitempty"`
	Original string `json:"original_name,omitempty"`
	Created  bool   `json:"created,omitempty"`
}

func (h *Handler) discoveryOwner(ctx context.Context, owner, hq string) bool {
	return hq != "" && owner != "" && h.folderManager.EverydayHQ(ctx, owner) == hq
}

func (h *Handler) listDiscoveryDestinations(w http.ResponseWriter, r *http.Request, rows []session.Workspace) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx := r.Context()
	hq := r.URL.Query().Get("discovery_hq")
	owner, err := h.creationOperationOwner(ctx)
	if err != nil || !h.discoveryOwner(ctx, owner, hq) {
		_ = orihttp.RespondForbidden(w, "Reopen discovery from your current Personal HQ.")
		return
	}
	visible := h.hydrateWorkspaceListFromFileStore(pruneHiddenWorkspaces(rows))
	// A missing folder can reappear. Keep a minimal, non-navigable identity
	// for this owner so an unreadable rename never looks like a free slot.
	for _, row := range rows {
		if row.Status == session.WorkspaceStatusMissing && row.OwnerUserID == owner {
			visible = append(visible, session.Workspace{ID: row.ID, Name: row.Name, Kind: row.Kind, Status: row.Status, OwnerUserID: owner})
		}
	}
	rows = visible
	groups := make(map[string]discoveryGroup)
	for i := range rows {
		ws := &rows[i]
		if ws.Kind == session.WorkspaceKindGroup && ws.OwnerUserID == owner && ws.ID != hq {
			group := h.discoveryGroup(ctx, ws)
			if request := r.Header.Get("X-Ori-Music-Request"); group.Kind == "music" && validCreationOperationID(request) {
				live, err := h.workspaceTaskStore.Get(ws.ID)
				if err == nil && live != nil {
					if state := live.GetAssistantProgramState(); state != nil && state.GroupTemplate != nil {
						group.Created = h.groupRequirements.CreatedHome(ctx, owner, FirstStepsMusicKey(hq, request), ws.ID, state.GroupTemplate.ReviewDigest)
					}
				}
			}
			groups[ws.ID] = group
		}
	}
	orihttp.WriteJSON(w, map[string]any{
		"workspaces": rows, "hq": hq, "owner": owner, "groups": groups,
	})
}

// FirstStepsMusicKey scopes a tab's random receipt to its original HQ.
func FirstStepsMusicKey(hq, request string) string {
	return "first-steps/music/" + hq + "/" + request
}

// Compare the primary row, its folder and the listing used for navigation.
// An unreadable record is never proof that the interest has no Base.
func (h *Handler) discoveryGroup(ctx context.Context, row *session.Workspace) discoveryGroup {
	unknown := discoveryGroup{Kind: "unavailable"}
	if h.workspaceTaskStore == nil || h.workspaceStore == nil || row.FolderSlug == "" {
		return unknown
	}
	live, err := h.workspaceTaskStore.Get(row.ID)
	disk, diskErr := h.workspaceStore.Get(row.ID)
	if err != nil || diskErr != nil {
		return unknown
	}
	for _, ws := range []*workspace.Workspace{live, disk} {
		if ws == nil || ws.ID != row.ID || ws.Kind != "group" || ws.GetStatus() != workspace.StatusActive ||
			ws.Name != row.Name || ws.FolderSlug != row.FolderSlug {
			return unknown
		}
	}
	// Ordinary legacy folders omit the local owner on disk. Only the
	// primary owner can suggest a visit. Bases require both explicit owners.
	if live.OwnerUserID != row.OwnerUserID || (disk.OwnerUserID != row.OwnerUserID &&
		(disk.OwnerUserID != "" || row.OwnerUserID != "local")) {
		return unknown
	}
	if h.OwnsInterestBase(ctx, live) && isInterestBase(disk, row.OwnerUserID) {
		// A rename doesn't change the ID. Use the original review only to
		// find candidates, never to turn an ordinary group into a Base.
		id, _ := live.SharedData[creationOperationIDKey].(string)
		op, err := h.readWorkspaceCreationOperation(ctx, row.OwnerUserID, id)
		var request createWorkspaceRequest
		if err != nil || op.State != "complete" || op.WorkspaceID != row.ID ||
			op.Digest != live.SharedData[creationOperationDigestKey] ||
			json.Unmarshal([]byte(op.Request), &request) != nil || !request.InterestBase {
			return unknown
		}
		collection, err := h.readCollection(ctx, row.OwnerUserID, row.ID)
		if err != nil {
			return unknown
		}
		return discoveryGroup{Kind: "base", Original: request.Name, Interest: collection.Interest}
	}
	if _, marked := live.GetSharedData(interestBaseKey); marked {
		return unknown
	}
	if _, marked := disk.GetSharedData(interestBaseKey); marked {
		return unknown
	}
	state, saved := live.GetAssistantProgramState(), disk.GetAssistantProgramState()
	music := workspace.AssistantProgramKey{OwnerUserID: row.OwnerUserID, PluginID: "music-project-management", ProgramID: "music-producer-assistant"}
	if (state != nil && state.Key.Normalize() == music) || (saved != nil && saved.Key.Normalize() == music) {
		if disk.OwnerUserID != row.OwnerUserID || state == nil || saved == nil || state.Key.Normalize() != music || saved.Key.Normalize() != music ||
			state.HomeProvider == nil || saved.HomeProvider == nil || *state.HomeProvider != *saved.HomeProvider || !h.HasHomeExperience(live) {
			return discoveryGroup{Kind: "music-unavailable"}
		}
		return discoveryGroup{Kind: "music"}
	}
	return discoveryGroup{Kind: "group"}
}
