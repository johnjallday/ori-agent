package sessionhttp

// Hiring a manager starts the look at linked folders (hire-starts-look). The
// hire request asks for it with `look: true`; it is honoured only from Ori's
// own page, and only when the hire gave the workspace a lead it did not have.
// The request never names a folder: the folder agent chooses from the saved
// links, and the workspace payload says beforehand which ones it would choose.

import (
	"context"
	"net/http"
	"strings"

	"github.com/johnjallday/ori-agent/internal/logger"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// SetHireLookCheck wires the proof a hire's look request needs beyond asking:
// that it came from Ori's own page. The server passes the same origin check
// Look around uses. Unset, no hire starts a look.
func (h *Handler) SetHireLookCheck(allowed func(*http.Request) bool) {
	h.hireLookAllowed = allowed
}

// hireLookRequested is the role request's own field. It sits beside the shared
// staffing input, not in it, so workspace creation's staffing never carries it.
type hireLookRequested struct {
	roleStaffingInput
	// Look asks for the lead's look at the workspace's linked folders that have
	// had none, once this fill has given the workspace its lead. The page sends
	// it only where the workspace said a hire would look (hire_look).
	Look bool `json:"look,omitempty"`
}

// workspaceHasLead says whether the workspace has an entry agent: anyone at
// all, since the first attached agent becomes the lead.
func workspaceHasLead(ws *agentworkspace.Workspace) bool {
	return ws != nil && strings.TrimSpace(ws.EntryAgentName()) != ""
}

// startHireLooks starts the looks after a fill that is already saved. It never
// fails the hire and returns how many looks started: none when the request did
// not ask, failed the page check, or the workspace already had a lead.
func (h *Handler) startHireLooks(r *http.Request, before *agentworkspace.Workspace, asked bool) int {
	if !asked || before == nil || h.folderManager == nil || workspaceHasLead(before) {
		return 0
	}
	if h.hireLookAllowed == nil || !h.hireLookAllowed(r) {
		logger.Info("A hire asked for a look from outside Ori's page; the role is filled and no look started",
			logger.Fields{"workspace_id": before.ID})
		return 0
	}
	// The look outlives the request that filled the role.
	return h.folderManager.StartHired(context.WithoutCancel(r.Context()), LinkedLookOwner(before), before.ID)
}

// addLinkedLookOffer puts the one answer for which linked folders have had no
// look on the workspace payload: as hire_look while nobody leads it (the empty
// state, the hire dialog and its look request read it), as look_around once
// someone does (the Map's Look around). Never both, and neither for a
// workspace that is not ordinary.
func (h *Handler) addLinkedLookOffer(payload map[string]any, ws *agentworkspace.Workspace) {
	if h.folderManager == nil || ws == nil || !h.OrdinaryWorkspace(ws) {
		return
	}
	owner := LinkedLookOwner(ws)
	folders := h.folderManager.Unlooked(owner, ws.ID)
	if len(folders) == 0 {
		return
	}
	switch {
	case !workspaceHasLead(ws):
		payload["hire_look"] = folders
	case h.folderManager.WillLookLinked(owner, ws.ID):
		payload["look_around"] = folders
	}
}
