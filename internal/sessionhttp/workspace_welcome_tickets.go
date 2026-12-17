package sessionhttp

import (
	"net/http"
	"regexp"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A suggestion is derived from the current ticket, not a cached checklist
// label. Editing a promotion item into an unrelated job removes the offer.
var promotionTitle = regexp.MustCompile(`(?i)\b(promotion|promote|publicity|press kit|marketing)\b`)

type specialistOffer struct {
	Ticket  string `json:"ticket"`
	Version int64  `json:"version"`
	Title   string `json:"title"`
	Manager string `json:"manager"`
}

func promotionOffer(t *workspace.Task, manager string) *specialistOffer {
	if manager == "" || t.TicketVersion < 1 || t.CanonicalState() != workspace.TicketStateReady || t.To != "" || !t.AwaitingExecutionIntent || t.ScheduleEnabled || t.Schedule != nil || t.CurrentRunID != "" || !promotionTitle.MatchString(t.Description) {
		return nil
	}
	return &specialistOffer{Ticket: t.ID, Version: t.TicketVersion, Title: t.Description, Manager: manager}
}

// Read just the first-action receipts and one current suggestion. Do not
// treat a partial, paginated ticket board as evidence an item was not saved.
func (h *Handler) WelcomeTickets(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("workspaceID")
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || ws == nil {
		_ = orihttp.RespondNotFound(w, "Workspace not found")
		return
	}
	op, _ := ws.GetSharedData(creationOperationIDKey)
	operation, _ := op.(string)
	manual, _ := ws.GetSharedData(manualWorkspaceKey)
	if manual != true || !validCreationOperationID(operation) || ws.Status == workspace.StatusTrashed || ws.Status == workspace.StatusMissing {
		_ = orihttp.RespondConflict(w, "Check this workspace again.")
		return
	}
	manager := ws.EntryAgentName()
	var offer *specialistOffer
	saved := map[string]string{}
	for i := range ws.Tasks {
		t := &ws.Tasks[i]
		if t.SourceType == workspace.TicketSourceManual && strings.HasPrefix(t.SourceID, "welcome:"+operation+":") {
			// A concurrent tab can have confirmed a different title for this slot.
			saved[t.SourceID] = t.Description
		}
		if offer == nil {
			offer = promotionOffer(t, manager)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	hire, _ := ws.GetSharedData(managerReceipt)
	invite, _ := ws.GetSharedData(specialistReceipt)
	_ = orihttp.RespondSuccess(w, map[string]any{"workspace_id": id, "operation": operation, "saved": saved, "offer": offer, "manager_receipt": hire, "specialist_receipt": invite})
}

func (offer specialistOffer) matches(ws *workspace.Workspace) bool {
	t, err := ws.GetTask(offer.Ticket)
	if err != nil {
		return false
	}
	current := promotionOffer(t, ws.EntryAgentName())
	return current != nil && *current == offer
}

// Workspace snapshots are stored by slug, not by display name.
func availableSpecialistName(ws *workspace.Workspace, name string) bool {
	slug := workspace.Slugify(name)
	for _, a := range ws.GetAgentInstances() {
		if workspace.Slugify(a.Name) == slug {
			return false
		}
	}
	return slug != "" && slug != "untitled"
}

// A ticket invite is not a general hire (which can create another workspace).
// The role and assignment commit together under the same guard as manager
// binds. A stale ticket loses the race before the workspace can change.
func (h *Handler) WelcomeSpecialist(w http.ResponseWriter, r *http.Request) {
	var body struct {
		welcomeReview
		Offer specialistOffer `json:"offer"`
	}
	if !orihttp.ParseJSONBody(w, r, &body) {
		return
	}
	ws, ok := h.welcomeWorkspace(r, body.welcomeReview)
	if !ok || !body.Offer.matches(ws) || h.NeedsManagerSetup(ws) {
		_ = orihttp.RespondConflict(w, "This ticket or team has changed. Check Overview again.")
		return
	}
	item := body.Choice
	item.RoleID = "promotion"
	rows, err := normalizeRoleStaffing([]roleStaffingInput{item})
	choice := rows[item.RoleID]
	if err != nil || item.Mode != "create" || item.SystemPrompt != "" || validateTemplateAgentOverrideName(choice.Name) != nil || !h.welcomeModel(r.Context(), choice) {
		_ = orihttp.RespondBadRequest(w, "Review the specialist’s name, appearance and model.")
		return
	}
	if !availableSpecialistName(ws, choice.Name) {
		_ = orihttp.RespondConflict(w, "Choose an unused name.")
		return
	}
	spec := projecttemplates.AgentSpec{Role: "specialist", SystemPrompt: "Help plan promotion and draft outreach for review. Do not publish or send anything."}
	config, _ := h.templateAgentCreateConfig(roleStaffedSpec(spec, choice))
	sources, err := h.prepareWelcomeProfile(r.Context(), ws, choice.Name, body.Offer.Ticket, config)
	if err == nil {
		err = h.updateOrdinaryRoleWithSources(r.Context(), ws.ID, sources, func(fresh *workspace.Workspace) error {
			if fresh.OwnerUserID != ws.OwnerUserID || !body.welcomeReview.matches(fresh) || !body.Offer.matches(fresh) || !availableSpecialistName(fresh, choice.Name) {
				return workspace.ErrTicketVersionConflict
			}
			instance := workspace.AgentInstancesFromNames(choice.Name)[0]
			instance.Role = "Promotion specialist"
			fresh.AgentInstances = append(fresh.AgentInstances, instance)
			fresh.SetSharedData(specialistReceipt, body.RequestID)
			return fresh.AssignWaitingTicket(body.Offer.Ticket, body.Offer.Version, choice.Name)
		})
	}
	if err != nil {
		_ = orihttp.RespondConflict(w, "Check Tickets and Agents. Retry with the same details to finish an interrupted invite, or choose an unused name.")
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"workspace_id": ws.ID, "ticket": body.Offer.Ticket, "assignee": choice.Name})
}
