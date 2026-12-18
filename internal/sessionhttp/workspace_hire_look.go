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

// hireLook is one hire's look request, decided before its role is saved.
type hireLook struct {
	h      *Handler
	r      *http.Request
	before *agentworkspace.Workspace
	end    func()
}

// SeparateFirstLook applies before and after hiring, including older Team,
// Files and Map controls, without changing non-journey workspaces.
func SeparateFirstLook(ws *agentworkspace.Workspace) bool {
	operation, _ := ws.GetSharedData(creationOperationIDKey)
	id, _ := operation.(string)
	manual, _ := ws.GetSharedData(manualWorkspaceKey)
	return manual == true && validCreationOperationID(id)
}

// beginHireLook decides whether this hire starts looks: it asked, it passed
// the page check, and the workspace has no lead yet. When it does, the
// workspace's welcome is held until the looks have started, so the welcome is
// written with them in it (PRD 28). nil when it starts none.
func (h *Handler) beginHireLook(r *http.Request, before *agentworkspace.Workspace, asked bool) *hireLook {
	if !asked || before == nil || h.folderManager == nil || workspaceHasLead(before) || SeparateFirstLook(before) {
		return nil
	}
	if h.hireLookAllowed == nil || !h.hireLookAllowed(r) {
		logger.Info("A hire asked for a look from outside Ori's page; the role is filled and no look started",
			logger.Fields{"workspace_id": before.ID})
		return nil
	}
	return &hireLook{h: h, r: r, before: before, end: h.folderManager.BeginHire(before.ID)}
}

// start starts the looks once the role is saved, and releases the welcome. It
// never fails the hire and returns how many looks started.
func (l *hireLook) start() int {
	if l == nil {
		return 0
	}
	defer l.end()
	// The look outlives the request that filled the role.
	return l.h.folderManager.StartHired(context.WithoutCancel(l.r.Context()), LinkedLookOwner(l.before), l.before.ID)
}

// cancel releases the welcome when the role was not filled.
func (l *hireLook) cancel() {
	if l != nil {
		l.end()
	}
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
		if !SeparateFirstLook(ws) {
			payload["hire_look"] = folders
		}
	case h.folderManager.WillLookLinked(owner, ws.ID):
		payload["look_around"] = folders
	}
}
