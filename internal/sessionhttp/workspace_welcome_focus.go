package sessionhttp

import (
	"net/http"
	"slices"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const (
	focusRevision          = "workspace_focus_revision"
	focusSpecialistReceipt = "workspace_focus_specialist_receipt"
)

type focusReview struct {
	welcomeReview
	Manager  string `json:"manager"`
	Interest string `json:"interest"`
}

func (v focusReview) current(ws *workspace.Workspace) bool {
	revision, _ := ws.GetSharedData(focusRevision)
	saved, _ := revision.(string)
	interest, _ := ws.GetSharedData("discovery_interest")
	return v.matches(ws) && interest == v.Interest && saved == v.Revision && v.Manager != "" && v.Manager == ws.EntryAgentName() && currentRoleHolder(ws, blankManagerRoleID) == v.Manager
}

// Reserve the workspace before reading its revision. A simultaneous focus
// save cannot invalidate an invitation between profile creation and binding.
// Keep the ordinary workspace write checks for changes from other sources.
func (h *Handler) beginFocusWrite(w http.ResponseWriter, r *http.Request) func() {
	id := r.PathValue("workspaceID")
	if _, busy := h.focusWrites.LoadOrStore(id, true); busy {
		_ = orihttp.RespondConflict(w, "A focus change or invitation is in progress. Check Overview again.")
		return nil
	}
	return func() { h.focusWrites.Delete(id) }
}

// Focus changes only the current workspace. Keeping a separate revision lets
// a second tab detect an edit even if the manager hasn't changed.
func (h *Handler) WelcomeFocus(w http.ResponseWriter, r *http.Request) {
	release := h.beginFocusWrite(w, r)
	if release == nil {
		return
	}
	defer release()
	var body struct {
		focusReview
		Focus []string `json:"focus"`
	}
	if !orihttp.ParseJSONBody(w, r, &body) {
		return
	}
	ws, ok := h.welcomeWorkspace(r, body.welcomeReview)
	if !ok || !body.current(ws) || h.NeedsManagerSetup(ws) || body.RequestID == body.Revision {
		_ = orihttp.RespondConflict(w, "Your team or focus changed. Reload this workspace.")
		return
	}
	role, ok := ws.DiscoveryRole()
	if !ok || !role.ValidFocus(body.Focus) {
		_ = orihttp.RespondBadRequest(w, "Choose one or more of the listed focus areas.")
		return
	}
	err := h.workspaceTaskStore.Update(ws.ID, func(fresh *workspace.Workspace) error {
		if fresh.OwnerUserID != ws.OwnerUserID || !body.current(fresh) {
			return workspace.ErrTicketVersionConflict
		}
		fresh.SetSharedData(workspace.FocusKey, body.Focus)
		fresh.SetSharedData(focusRevision, body.RequestID)
		return nil
	})
	if err != nil {
		_ = orihttp.RespondConflict(w, "Check the current focus before saving again.")
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"workspace_id": ws.ID, "focus": body.Focus})
}

// One invitation for a workspace, anchored to the first selected focus.
// The client cannot supply a role or instructions.
func focusSuggestion(ws *workspace.Workspace) *workspace.FocusSpecialist {
	if _, hired := ws.GetSharedData(focusSpecialistReceipt); hired {
		return nil
	}
	role, ok := ws.DiscoveryRole()
	focus := ws.DiscoveryFocus()
	if !ok || len(focus) == 0 || len(role.Specialists) == 0 {
		return nil
	}
	index := 0
	if len(role.Specialists) > 1 {
		index = slices.Index(role.Choices, focus[0])
	}
	if index < 0 || index >= len(role.Specialists) {
		return nil
	}
	return &role.Specialists[index]
}

func (h *Handler) WelcomeFocusSpecialist(w http.ResponseWriter, r *http.Request) {
	release := h.beginFocusWrite(w, r)
	if release == nil {
		return
	}
	defer release()
	var body struct {
		focusReview
		Offer workspace.FocusSpecialist `json:"offer"`
	}
	if !orihttp.ParseJSONBody(w, r, &body) {
		return
	}
	matches := func(ws *workspace.Workspace) bool {
		offer := focusSuggestion(ws)
		return body.Revision != "" && body.current(ws) && offer != nil && *offer == body.Offer
	}
	ws, ok := h.welcomeWorkspace(r, body.welcomeReview)
	if !ok || !matches(ws) || h.NeedsManagerSetup(ws) {
		_ = orihttp.RespondConflict(w, "This focus or team changed. Check Overview again.")
		return
	}
	h.bindWelcomeSpecialist(w, r, ws, body.welcomeReview, welcomeInvite{
		key: "focus:" + body.Revision, roleID: "focus-specialist", role: body.Offer.Role,
		prompt:  "As a " + body.Offer.Role + ", help the user when asked. " + body.Offer.Pitch + " Do not publish or send anything.",
		matches: matches,
		apply: func(fresh *workspace.Workspace, name string) error {
			fresh.SetSharedData(focusSpecialistReceipt, body.RequestID)
			return nil
		},
	})
}
