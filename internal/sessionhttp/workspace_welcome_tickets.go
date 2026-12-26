package sessionhttp

import (
	"fmt"
	"net/http"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The manager can suggest one of these capabilities, never write the hire's
// instructions. A name, appearance and model are reviewed separately.
type welcomeSpecialty struct {
	Name string `json:"name"`
	Role string `json:"role"`
	Help string `json:"help"`
}

var welcomeSpecialists = map[string]welcomeSpecialty{
	"promotion":  {"June", "Promotion specialist", "draft outreach for review"},
	"editorial":  {"Bea", "Editorial specialist", "review copy and propose revisions"},
	"research":   {"Sage", "Research specialist", "compare sources and summarize evidence"},
	"design":     {"Ari", "Design specialist", "develop a visual brief and compare directions"},
	"production": {"Felix", "Production specialist", "plan production steps and dependencies"},
}

// Capture only the reviewed title and, optionally, a suggested specialty. The
// canonical ticket service owns retry keys, events and the execution hold.
func (h *Handler) CreateWelcomeTicket(w http.ResponseWriter, r *http.Request) {
	var body struct {
		welcomeReview
		welcomeItem
		Slot    *int   `json:"slot"`
		Manager string `json:"manager"`
	}
	if !orihttp.ParseJSONBody(w, r, &body) {
		return
	}
	ws, ok := h.welcomeWorkspace(r, body.welcomeReview)
	if !ok {
		_ = orihttp.RespondConflict(w, "Check this workspace again.")
		return
	}
	title, err := workspace.NormalizeTicketTitle(body.Title)
	if err != nil || body.Slot == nil || *body.Slot < 0 || *body.Slot >= maxWelcomeItems {
		_ = orihttp.RespondBadRequest(w, "Check this checklist item.")
		return
	}
	input := workspace.TicketCreateInput{WorkspaceID: ws.ID, SourceID: fmt.Sprintf("welcome:%s:%d", body.Operation, *body.Slot), Title: title, State: workspace.TicketStateReady, Actor: workspace.TicketActorUser}
	if body.Specialist != "" {
		if _, known := welcomeSpecialists[body.Specialist]; !known || body.Manager == "" || body.Manager != ws.EntryAgentName() || h.NeedsManagerSetup(ws) {
			_ = orihttp.RespondConflict(w, "Check the team before saving this suggestion.")
			return
		}
		input.Context = map[string]any{"welcome_specialist": body.Specialist, "welcome_lead": body.Manager, "welcome_title": title}
	}
	service := workspace.NewTicketService(h.workspaceTaskStore)
	if h.eventBus != nil {
		service.SetEventBus(h.eventBus)
	}
	ticket, created, err := service.CreateWithKey(input)
	if err != nil {
		_ = orihttp.RespondConflict(w, "Check Tickets before retrying this item.")
		return
	}
	if created {
		_ = orihttp.RespondCreated(w, ticket)
		return
	}
	_ = orihttp.RespondSuccess(w, ticket)
}

type specialistOffer struct {
	Ticket     string `json:"ticket"`
	Version    int64  `json:"version"`
	Title      string `json:"title"`
	Manager    string `json:"manager"`
	Specialist string `json:"specialist"`
	welcomeSpecialty
}

func ticketOffer(t *workspace.Task, manager, operation string) *specialistOffer {
	key, _ := t.Context["welcome_specialist"].(string)
	specialty, ok := welcomeSpecialists[key]
	if !ok || manager == "" || t.Context["welcome_lead"] != manager || t.Context["welcome_title"] != t.Description || t.SourceType != workspace.TicketSourceManual || !strings.HasPrefix(t.SourceID, "welcome:"+operation+":") {
		return nil
	}
	if t.TicketVersion != 1 || t.CanonicalState() != workspace.TicketStateReady || t.To != "" || !t.AwaitingExecutionIntent || t.ScheduleEnabled || t.Schedule != nil || t.CurrentRunID != "" {
		return nil
	}
	return &specialistOffer{Ticket: t.ID, Version: t.TicketVersion, Title: t.Description, Manager: manager, Specialist: key, welcomeSpecialty: specialty}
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
			offer = ticketOffer(t, manager, operation)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	hire, _ := ws.GetSharedData(managerReceipt)
	invite, _ := ws.GetSharedData(specialistReceipt)
	data := map[string]any{"workspace_id": id, "operation": operation, "saved": saved, "offer": offer, "manager_receipt": hire, "specialist_receipt": invite}
	if role, ok := ws.DiscoveryRole(); ok {
		data["manager"] = manager
		data["discovery_role"] = role
		data["focus"] = ws.DiscoveryFocus()
		data["focus_offer"] = focusSuggestion(ws)
		data["focus_receipt"], _ = ws.GetSharedData(focusRevision)
		data["focus-specialist_receipt"], _ = ws.GetSharedData(focusSpecialistReceipt)
	}
	_ = orihttp.RespondSuccess(w, data)
}

func (offer specialistOffer) matches(ws *workspace.Workspace) bool {
	t, err := ws.GetTask(offer.Ticket)
	if err != nil {
		return false
	}
	op, _ := ws.GetSharedData(creationOperationIDKey)
	operation, _ := op.(string)
	current := ticketOffer(t, ws.EntryAgentName(), operation)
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
	specialty := welcomeSpecialists[body.Offer.Specialist]
	h.bindWelcomeSpecialist(w, r, ws, body.welcomeReview, welcomeInvite{
		key: body.Offer.Ticket, ticket: body.Offer.Ticket, roleID: body.Offer.Specialist, role: specialty.Role,
		prompt:  "As a " + specialty.Role + ", help the user " + specialty.Help + ". Do not publish or send anything.",
		matches: body.Offer.matches,
		apply: func(fresh *workspace.Workspace, name string) error {
			fresh.SetSharedData(specialistReceipt, body.RequestID)
			return fresh.AssignWaitingTicket(body.Offer.Ticket, body.Offer.Version, name)
		},
	})
}

type welcomeInvite struct {
	key, ticket, roleID, role, prompt string
	matches                           func(*workspace.Workspace) bool
	apply                             func(*workspace.Workspace, string) error
}

func (h *Handler) bindWelcomeSpecialist(w http.ResponseWriter, r *http.Request, ws *workspace.Workspace, body welcomeReview, invite welcomeInvite) {
	item := body.Choice
	item.RoleID = invite.roleID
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
	spec := projecttemplates.AgentSpec{Role: "specialist", SystemPrompt: invite.prompt}
	config, _ := h.templateAgentCreateConfig(roleStaffedSpec(spec, choice))
	sources, err := h.prepareWelcomeProfile(r.Context(), ws, choice.Name, invite.key, config)
	if err == nil {
		err = h.updateOrdinaryRoleWithSources(r.Context(), ws.ID, sources, func(fresh *workspace.Workspace) error {
			if fresh.OwnerUserID != ws.OwnerUserID || !body.matches(fresh) || !invite.matches(fresh) || !availableSpecialistName(fresh, choice.Name) {
				return workspace.ErrTicketVersionConflict
			}
			instance := workspace.AgentInstancesFromNames(choice.Name)[0]
			instance.Role = invite.role
			fresh.AgentInstances = append(fresh.AgentInstances, instance)
			return invite.apply(fresh, choice.Name)
		})
	}
	if err != nil {
		_ = orihttp.RespondConflict(w, "Check the workspace and Agents. Retry with the same details to finish an interrupted invite, or choose an unused name.")
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"workspace_id": ws.ID, "ticket": invite.ticket, "assignee": choice.Name})
}
