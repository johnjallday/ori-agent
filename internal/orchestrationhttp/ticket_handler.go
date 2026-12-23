package orchestrationhttp

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// TicketHandler serves the canonical, owner-scoped Ticket API over
// workspace.TicketService (tasks/prd-workspace-ticket-management.md FR-85
// through FR-94).
//
// Two shape rules distinguish it from the legacy task/backlog handlers it
// eventually replaces:
//
//   - Ownership is in the path, never in a body field or query parameter. The
//     route IS the mutation authority, so a parent workspace rolling up a
//     descendant's Tickets physically cannot mutate one under its own
//     identity (FR-12, FR-87, FR-90).
//   - State changes use an explicit transition operation, never a generic
//     context patch (FR-88). PATCH edits content; POST .../transition moves
//     lifecycle. There is deliberately no way to write `state` through PATCH.
//
// Every success response carries a canonical Ticket envelope rather than a
// legacy task/backlog shape (FR-92).
type TicketHandler struct {
	service    *workspace.TicketService
	noteReview NoteReviewTransition
	// starter begins one run of a ticket through the manual execution path. Nil
	// means a start intent reports that starting is unavailable.
	starter func(workspaceID, ticketID string) error
	// startClaims holds tickets a create request has started. The run begins
	// asynchronously, so a fast retry can still read Ready; this keeps that retry
	// from starting a second run.
	startClaims sync.Map
	// startThisClaims holds when each ticket was last started by Start this.
	startThisClaims sync.Map
	// reviewStart checks the request before any lifecycle mutation and returns
	// a commit closure, called only by the winning start claim. Duplicate clicks
	// must not refresh an already consumed execution approval.
	reviewStart func(*http.Request, string, string, string, string) (func() error, error)
	// backupEvidence reads stored backup evidence. Nil means Ori sees none.
	backupEvidence workspace.BackupEvidenceReader
	// goalRunning says whether a workspace's goal run is in flight. Nil: never.
	goalRunning func(workspaceID string) bool
}

// SetStarter wires how a create request's start intent begins a run.
func (th *TicketHandler) SetStarter(starter func(workspaceID, ticketID string) error) {
	if th == nil {
		return
	}
	th.starter = starter
}

// SetStartReview installs the compiled recipe execution-review boundary.
func (th *TicketHandler) SetStartReview(review func(*http.Request, string, string, string, string) (func() error, error)) {
	th.reviewStart = review
}

// NewTicketHandler constructs a TicketHandler over the given service.
func NewTicketHandler(service *workspace.TicketService) *TicketHandler {
	return &TicketHandler{service: service}
}

// SetNoteLookup wires Note validation into the underlying service.
func (th *TicketHandler) SetNoteLookup(lookup workspace.TicketNoteLookup) {
	if th == nil || th.service == nil {
		return
	}
	th.service.SetNoteLookup(lookup)
}

// newTicketService builds the canonical service the handler serves.
// TicketService is a stateless holder of its store/bus references, so
// constructing one per handler is safe — the store it wraps is the shared
// source of truth.
func newTicketService(store workspace.Store, bus *workspace.EventBus) *workspace.TicketService {
	service := workspace.NewTicketService(store)
	if bus != nil {
		service.SetEventBus(bus)
	}
	return service
}

// --- Wire types -----------------------------------------------------------

// ticketCreateRequest is the POST body. State is required and explicit:
// FR-19 makes the Backlog/Ready choice a user decision, so the server does
// not fill it in.
type ticketCreateRequest struct {
	State         string     `json:"state"`
	Title         string     `json:"title"`
	Description   string     `json:"description"`
	Tags          []string   `json:"tags"`
	Priority      int        `json:"priority"`
	DueDate       *time.Time `json:"due_date"`
	ReferenceURL  string     `json:"reference_url"`
	Source        string     `json:"source"`
	SourceID      string     `json:"source_id"`
	LinkedNoteIDs []string   `json:"linked_note_ids"`
	// Assignee names the workspace agent who will do the work. Only Ready can
	// have one (PRD 760 FR-13).
	Assignee string `json:"assignee"`
	// Start asks for one run as soon as the ticket exists. It needs Ready and an
	// assignee. A start that fails leaves the ticket Ready and says why in the
	// response; it is never a failed create (FR-14).
	Start bool `json:"start"`
	// IdempotencyKey makes a repeated request return the same ticket, and start
	// it only if it has not started yet (FR-14).
	IdempotencyKey string `json:"idempotency_key"`
}

// ticketStartOutcome reports what a create request's start intent did.
type ticketStartOutcome struct {
	Started bool `json:"started"`
	// Error is why it did not start, in words a person can act on.
	Error string `json:"error,omitempty"`
}

// ticketCreateResponse is the canonical Ticket envelope, plus the start outcome
// when the request asked for a start.
type ticketCreateResponse struct {
	*workspace.Ticket
	Start *ticketStartOutcome `json:"start,omitempty"`
}

// ticketUpdateRequest is the PATCH body. Every field is a pointer so the
// handler can distinguish "absent" (leave untouched) from "sent as empty"
// (clear it) — a distinction a plain struct would collapse, silently wiping
// fields the client never mentioned.
//
// There is no `state` field by design; see the type comment on TicketHandler.
type ticketUpdateRequest struct {
	Title         *string    `json:"title"`
	Description   *string    `json:"description"`
	Tags          *[]string  `json:"tags"`
	Priority      *int       `json:"priority"`
	DueDate       *time.Time `json:"due_date"`
	ReferenceURL  *string    `json:"reference_url"`
	LinkedNoteIDs *[]string  `json:"linked_note_ids"`
	Version       *int64     `json:"version"`
}

type ticketTransitionRequest struct {
	NoteReviewRunID string   `json:"note_review_run_id"`
	RestoredNoteIDs []string `json:"restored_note_ids"`
	To              string   `json:"to"`
	Reason          string   `json:"reason"`
	Actor           string   `json:"actor"`
	ActorID         string   `json:"actor_id"`
	RunID           string   `json:"run_id"`
	Version         *int64   `json:"version"`
}

type ticketReorderRequest struct {
	State      string   `json:"state"`
	OrderedIDs []string `json:"ordered_ids"`
}

type ticketListResponse struct {
	Tickets []workspace.Ticket `json:"tickets"`
	Count   int                `json:"count"`
	// Total is how many Tickets matched before the limit was applied, so a
	// client can distinguish "that is all of them" from "there are more".
	Total     int  `json:"total"`
	Truncated bool `json:"truncated,omitempty"`
	// Counts is the workspace's own tickets by state, whatever the filters, so a
	// one-row request refreshes the count line (PRD 760 FR-11).
	Counts workspace.TicketCounts `json:"counts"`
	// WaitingSuggestions counts the workspace's own Backlog tickets a goal run
	// suggested, whatever the filters, for the Goal card.
	WaitingSuggestions int `json:"waiting_suggestions"`
	// AnswersToPlan counts the workspace's own answers that wait for a goal run,
	// 0 while a question is open. GoalRunInFlight says a run is looking now,
	// whoever started it. The page says the manager can plan the next step on both.
	AnswersToPlan   int  `json:"answers_to_plan"`
	GoalRunInFlight bool `json:"goal_run_in_flight"`
	// PartialOwners names descendant workspaces that could not be read during
	// a roll-up, so the UI can say the list is incomplete rather than present
	// it as whole (FR-133).
	PartialOwners      []string `json:"partial_owners,omitempty"`
	StudioID           string   `json:"studio_id"`
	IncludeDescendants bool     `json:"include_descendants"`
}

type ticketReorderResponse struct {
	Tickets  []workspace.Ticket `json:"tickets"`
	State    string             `json:"state"`
	StudioID string             `json:"studio_id"`
}

// --- Collection routes ----------------------------------------------------

// TicketCollectionHandler serves GET (list) and POST (create) on
// /api/workspaces/{studio_id}/tickets (FR-86).
func (th *TicketHandler) TicketCollectionHandler(w http.ResponseWriter, r *http.Request) {
	studioID := strings.TrimSpace(r.PathValue("studioID"))
	if studioID == "" {
		orihttp.BadRequest(w, "studio_id is required")
		return
	}

	switch r.Method {
	case http.MethodGet:
		th.handleList(w, r, studioID)
	case http.MethodPost:
		th.handleCreate(w, r, studioID)
	default:
		orihttp.MethodNotAllowed(w)
	}
}

func (th *TicketHandler) handleList(w http.ResponseWriter, r *http.Request, studioID string) {
	query := workspace.TicketQuery{WorkspaceID: studioID}

	includeDescendants, err := parseOptionalBool(r.URL.Query().Get("include_descendants"))
	if err != nil {
		orihttp.BadRequest(w, "include_descendants must be a boolean")
		return
	}
	query.IncludeDescendants = includeDescendants

	includeSubtickets, err := parseOptionalBool(r.URL.Query().Get("include_subtickets"))
	if err != nil {
		orihttp.BadRequest(w, "include_subtickets must be a boolean")
		return
	}
	query.IncludeSubtickets = includeSubtickets

	// Multi-valued params may repeat or be comma-separated; both forms are
	// accepted so a client can build the query either way.
	for _, value := range multiValueParam(r, "state") {
		state, err := workspace.ParseTicketState(value)
		if err != nil {
			orihttp.BadRequest(w, err.Error())
			return
		}
		query.States = append(query.States, state)
	}
	query.Tags = multiValueParam(r, "tag")
	query.Assignees = multiValueParam(r, "assignee")
	query.Sources = multiValueParam(r, "source")
	query.OwnerIDs = multiValueParam(r, "owner")

	for _, value := range multiValueParam(r, "priority") {
		priority, err := strconv.Atoi(value)
		if err != nil {
			orihttp.BadRequest(w, "priority must be an integer between 1 and 5")
			return
		}
		query.Priorities = append(query.Priorities, priority)
	}

	if raw := r.URL.Query().Get("due"); strings.TrimSpace(raw) != "" {
		due, err := workspace.ParseTicketDueFilter(raw)
		if err != nil {
			orihttp.BadRequest(w, err.Error())
			return
		}
		query.Due = due
	}
	if raw := r.URL.Query().Get("archive"); strings.TrimSpace(raw) != "" {
		archive, err := workspace.ParseTicketArchiveFilter(raw)
		if err != nil {
			orihttp.BadRequest(w, err.Error())
			return
		}
		query.Archive = archive
	}
	if raw := r.URL.Query().Get("sort"); strings.TrimSpace(raw) != "" {
		field, err := workspace.ParseTicketSortField(raw)
		if err != nil {
			orihttp.BadRequest(w, err.Error())
			return
		}
		query.Sort = field
	}

	descending, err := parseOptionalBool(r.URL.Query().Get("desc"))
	if err != nil {
		orihttp.BadRequest(w, "desc must be a boolean")
		return
	}
	query.SortDescending = descending
	query.Search = r.URL.Query().Get("search")

	if raw := r.URL.Query().Get("limit"); strings.TrimSpace(raw) != "" {
		limit, err := strconv.Atoi(strings.TrimSpace(raw))
		if err != nil {
			orihttp.BadRequest(w, "limit must be an integer")
			return
		}
		query.Limit = limit
	}

	// Read before the tickets: a run that ends in between is then still in flight
	// here, never ended with its answers still waiting.
	goalRunInFlight := th.goalRunning != nil && th.goalRunning(studioID)
	page, err := th.service.Search(query)
	if err != nil {
		// A bad filter value is the client's problem, not a missing workspace;
		// only fall through to 404 when the workspace itself cannot be read.
		if validationErr, ok := workspace.IsTicketValidationError(err); ok {
			_ = orihttp.RespondAPIError(w, http.StatusBadRequest,
				orihttp.NewAPIError(orihttp.ErrCodeValidation, validationErr.Message).
					WithDetails(map[string]string{"field": validationErr.Field}))
			return
		}
		logger.Error("Failed to list tickets", logger.Fields{"error": err, "studio_id": studioID})
		orihttp.RespondErrorWithErr(w, http.StatusNotFound, "Workspace not found", err)
		return
	}

	// One read of a workspace's evidence at most, however many tickets it has.
	holds := th.service.MoveHolds(r.Context(), th.backupEvidence)
	for i := range page.Tickets {
		holds.Mark(&page.Tickets[i])
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, ticketListResponse{
		Tickets:            page.Tickets,
		Count:              len(page.Tickets),
		Total:              page.Total,
		Truncated:          page.Truncated,
		Counts:             page.Counts,
		WaitingSuggestions: page.WaitingSuggestions,
		AnswersToPlan:      page.AnswersToPlan,
		GoalRunInFlight:    goalRunInFlight,
		PartialOwners:      page.PartialOwners,
		StudioID:           studioID,
		IncludeDescendants: query.IncludeDescendants,
	})
}

// multiValueParam collects a repeated and/or comma-separated query parameter
// into a trimmed, non-empty list.
func multiValueParam(r *http.Request, name string) []string {
	var out []string
	for _, raw := range r.URL.Query()[name] {
		for value := range strings.SplitSeq(raw, ",") {
			if trimmed := strings.TrimSpace(value); trimmed != "" {
				out = append(out, trimmed)
			}
		}
	}
	return out
}

func (th *TicketHandler) handleCreate(w http.ResponseWriter, r *http.Request, studioID string) {
	var req ticketCreateRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.State) == "" {
		orihttp.BadRequest(w, "state is required and must be 'backlog' or 'ready'")
		return
	}
	state, err := workspace.ParseTicketState(req.State)
	if err != nil {
		orihttp.BadRequest(w, err.Error())
		return
	}

	assignee := strings.TrimSpace(req.Assignee)
	if req.Start && assignee == "" {
		respondTicketFieldError(w, "assignee", "Choose who should start this")
		return
	}
	if req.Start && state != workspace.TicketStateReady {
		respondTicketFieldError(w, "state", "Only a ready ticket can start")
		return
	}

	input := workspace.TicketCreateInput{
		WorkspaceID:   studioID,
		State:         state,
		Title:         req.Title,
		Description:   req.Description,
		Tags:          req.Tags,
		Priority:      req.Priority,
		DueDate:       req.DueDate,
		ReferenceURL:  req.ReferenceURL,
		Source:        req.Source,
		SourceID:      req.SourceID,
		LinkedNoteIDs: req.LinkedNoteIDs,
		Assignee:      assignee,
		Actor:         workspace.TicketActorUser,
	}

	var ticket *workspace.Ticket
	created := true
	if key := strings.TrimSpace(req.IdempotencyKey); key != "" {
		if input.SourceID == "" {
			input.SourceID = key
		}
		ticket, created, err = th.service.CreateWithKey(input)
	} else {
		ticket, err = th.service.Create(input)
	}
	if err != nil {
		th.respondTicketError(w, "create ticket", studioID, "", err)
		return
	}

	response := ticketCreateResponse{Ticket: ticket}
	if req.Start {
		response.Start = th.startCreatedTicket(studioID, ticket)
	}
	status := http.StatusCreated
	if !created {
		status = http.StatusOK
	}
	_ = orihttp.RespondJSON(w, status, response)
}

// TicketStartHandler serves POST /api/workspaces/{studio_id}/tickets/{ticket_id}/start:
// Start this (PRD 760 FR-27). It records each legal move and starts one run. With
// no agent set and none named, the error's field asks who.
func (th *TicketHandler) TicketStartHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		orihttp.MethodNotAllowed(w)
		return
	}
	studioID := strings.TrimSpace(r.PathValue("studioID"))
	ticketID := strings.TrimSpace(r.PathValue("ticketID"))
	if studioID == "" || ticketID == "" {
		orihttp.BadRequest(w, "studio_id and ticket_id are required")
		return
	}
	var req struct {
		Assignee       string `json:"assignee"`
		ExecutorDigest string `json:"executor_digest,omitempty"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	var approve func() error
	if th.reviewStart != nil {
		var err error
		approve, err = th.reviewStart(r, studioID, ticketID, req.Assignee, req.ExecutorDigest)
		if err != nil {
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "Ticket execution review unavailable or changed", http.StatusConflict)
			return
		}
	}
	ticket, err := th.service.PrepareStart(studioID, ticketID, workspace.TicketStartInput{
		Assignee: req.Assignee,
		Actor:    workspace.TicketActorUser,
	})
	if err != nil {
		th.respondTicketError(w, "start ticket", studioID, ticketID, err)
		return
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, ticketCreateResponse{Ticket: ticket, Start: th.startThis(studioID, ticket, approve)})
}

// startThisWindow is how long a Start this answers a repeat without starting
// again. A run begins asynchronously, so for a moment a started ticket still
// reads Ready, and a double click must not make a second run (FR-27). A ticket
// that comes back to Ready later can be started again.
const startThisWindow = 30 * time.Second

func (th *TicketHandler) startThis(studioID string, ticket *workspace.Ticket, approve func() error) *ticketStartOutcome {
	if th.starter == nil {
		return &ticketStartOutcome{Error: "Starting work is not available right now."}
	}
	ticketID := ticket.ID
	now := time.Now()
	if previous, claimed := th.startThisClaims.LoadOrStore(ticketID, now); claimed {
		// A claim only covers the same moment: once the ticket has moved since (its
		// run started and was stopped, say), this is a new start, not a repeat.
		claimedAt := previous.(time.Time)
		fresh := now.Sub(claimedAt) < startThisWindow && !movedSince(ticket, claimedAt)
		if fresh || !th.startThisClaims.CompareAndSwap(ticketID, previous, now) {
			return &ticketStartOutcome{Started: true}
		}
	}
	if approve != nil {
		if err := approve(); err != nil {
			th.startThisClaims.Delete(ticketID)
			return &ticketStartOutcome{Error: "Review the current Ticket executor and input before starting."}
		}
	}
	if err := th.starter(studioID, ticketID); err != nil {
		th.startThisClaims.Delete(ticketID)
		logger.Warn("Start this was refused", logger.Fields{"ticket_id": ticketID, "error": err})
		return &ticketStartOutcome{Error: err.Error()}
	}
	return &ticketStartOutcome{Started: true}
}

// movedSince reports whether the ticket's state changed after the given moment.
func movedSince(ticket *workspace.Ticket, at time.Time) bool {
	history := ticket.StateHistory
	return len(history) > 0 && history[len(history)-1].Timestamp.After(at)
}

// startCreatedTicket begins the one run a create request asked for. A ticket that
// has already started, or that this server already started, is not started again,
// so a repeated request cannot produce a second run. A refusal releases the claim
// so the same request can try again once its cause is fixed.
func (th *TicketHandler) startCreatedTicket(studioID string, ticket *workspace.Ticket) *ticketStartOutcome {
	if ticket.State != workspace.TicketStateReady || strings.TrimSpace(ticket.CurrentRunID) != "" {
		return &ticketStartOutcome{Started: ticket.State != workspace.TicketStateBacklog}
	}
	if _, claimed := th.startClaims.LoadOrStore(ticket.ID, struct{}{}); claimed {
		return &ticketStartOutcome{Started: true}
	}
	if th.starter == nil {
		th.startClaims.Delete(ticket.ID)
		return &ticketStartOutcome{Error: "Starting work is not available right now."}
	}
	if err := th.starter(studioID, ticket.ID); err != nil {
		th.startClaims.Delete(ticket.ID)
		logger.Warn("Ticket created but its start was refused", logger.Fields{"ticket_id": ticket.ID, "error": err})
		return &ticketStartOutcome{Error: err.Error()}
	}
	return &ticketStartOutcome{Started: true}
}

func respondTicketFieldError(w http.ResponseWriter, field, message string) {
	_ = orihttp.RespondAPIError(w, http.StatusBadRequest,
		orihttp.NewAPIError(orihttp.ErrCodeValidation, message).
			WithDetails(map[string]string{"field": field}))
}

// TicketReorderHandler serves POST
// /api/workspaces/{studio_id}/tickets/reorder (FR-91). It is a collection
// operation, not an item one: the whole ordering succeeds or nothing changes.
func (th *TicketHandler) TicketReorderHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		orihttp.MethodNotAllowed(w)
		return
	}
	studioID := strings.TrimSpace(r.PathValue("studioID"))
	if studioID == "" {
		orihttp.BadRequest(w, "studio_id is required")
		return
	}

	var req ticketReorderRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	state, err := workspace.ParseTicketState(req.State)
	if err != nil {
		orihttp.BadRequest(w, err.Error())
		return
	}

	tickets, err := th.service.Reorder(studioID, state, req.OrderedIDs)
	if err != nil {
		th.respondTicketError(w, "reorder tickets", studioID, "", err)
		return
	}

	holds := th.service.MoveHolds(r.Context(), th.backupEvidence)
	for i := range tickets {
		holds.Mark(&tickets[i])
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, ticketReorderResponse{
		Tickets:  tickets,
		State:    string(state),
		StudioID: studioID,
	})
}

// --- Item routes ----------------------------------------------------------

// TicketItemHandler serves GET, PATCH, and DELETE on
// /api/workspaces/{studio_id}/tickets/{ticket_id} (FR-87).
func (th *TicketHandler) TicketItemHandler(w http.ResponseWriter, r *http.Request) {
	studioID := strings.TrimSpace(r.PathValue("studioID"))
	ticketID := strings.TrimSpace(r.PathValue("ticketID"))
	if studioID == "" || ticketID == "" {
		orihttp.BadRequest(w, "studio_id and ticket_id are required")
		return
	}

	switch r.Method {
	case http.MethodGet:
		th.handleGet(w, r, studioID, ticketID)
	case http.MethodPatch:
		th.handleUpdate(w, r, studioID, ticketID)
	case http.MethodDelete:
		th.handleDelete(w, r, studioID, ticketID)
	default:
		orihttp.MethodNotAllowed(w)
	}
}

func (th *TicketHandler) handleGet(w http.ResponseWriter, r *http.Request, studioID, ticketID string) {
	ticket, err := th.service.Get(studioID, ticketID)
	if err != nil {
		th.respondTicketError(w, "get ticket", studioID, ticketID, err)
		return
	}
	th.markHold(r, ticket)
	_ = orihttp.RespondJSON(w, http.StatusOK, ticket)
}

func (th *TicketHandler) handleUpdate(w http.ResponseWriter, r *http.Request, studioID, ticketID string) {
	// The body is decoded twice on purpose: once into the typed request and
	// once into a generic map. Only the map can tell "due_date": null (clear
	// it) apart from an omitted key (leave it), because both decode to a nil
	// pointer in the typed struct.
	body, err := readRequestBody(w, r)
	if err != nil {
		orihttp.BadRequest(w, "Invalid request body")
		return
	}

	var req ticketUpdateRequest
	if err := json.Unmarshal(body, &req); err != nil {
		orihttp.BadRequest(w, "Invalid JSON body")
		return
	}
	var present map[string]json.RawMessage
	if err := json.Unmarshal(body, &present); err != nil {
		orihttp.BadRequest(w, "Invalid JSON body")
		return
	}

	input := workspace.TicketUpdateInput{
		Title:         req.Title,
		Description:   req.Description,
		Tags:          req.Tags,
		Priority:      req.Priority,
		ReferenceURL:  req.ReferenceURL,
		LinkedNoteIDs: req.LinkedNoteIDs,
	}
	if req.Version != nil {
		input.IfVersion = *req.Version
	}
	if _, sent := present["due_date"]; sent {
		due := req.DueDate
		input.DueDate = &due
	}

	ticket, err := th.service.Update(studioID, ticketID, input)
	if err != nil {
		th.respondTicketError(w, "update ticket", studioID, ticketID, err)
		return
	}
	th.markHold(r, ticket)
	_ = orihttp.RespondJSON(w, http.StatusOK, ticket)
}

func (th *TicketHandler) handleDelete(w http.ResponseWriter, r *http.Request, studioID, ticketID string) {
	version, err := parseOptionalVersion(r.URL.Query().Get("version"))
	if err != nil {
		orihttp.BadRequest(w, "version must be an integer")
		return
	}

	if err := th.service.Delete(studioID, ticketID, version); err != nil {
		th.respondTicketError(w, "delete ticket", studioID, ticketID, err)
		return
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, map[string]any{
		"deleted":   true,
		"ticket_id": ticketID,
		"studio_id": studioID,
	})
}

// TicketTransitionHandler serves POST
// /api/workspaces/{studio_id}/tickets/{ticket_id}/transition — the ONLY way
// to change Ticket state (FR-88).
func (th *TicketHandler) TicketTransitionHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		orihttp.MethodNotAllowed(w)
		return
	}
	studioID := strings.TrimSpace(r.PathValue("studioID"))
	ticketID := strings.TrimSpace(r.PathValue("ticketID"))
	if studioID == "" || ticketID == "" {
		orihttp.BadRequest(w, "studio_id and ticket_id are required")
		return
	}

	var req ticketTransitionRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	to, err := workspace.ParseTicketState(req.To)
	if err != nil {
		orihttp.BadRequest(w, err.Error())
		return
	}

	input := workspace.TicketTransitionInput{
		To:      to,
		Reason:  req.Reason,
		Actor:   req.Actor,
		ActorID: req.ActorID,
		RunID:   req.RunID,
	}
	// The body's actor is a claim, so it can only take a person's press away: a
	// caller that names an agent, a run or a review speaks for itself. Agents,
	// runs and the scheduler inside Ori call the service and never get here.
	input.Person = declaresPerson(req.Actor, req.ActorID, req.RunID, req.NoteReviewRunID)
	if strings.TrimSpace(input.Actor) == "" {
		// A transition arriving on this route is a user action by
		// construction; background callers use the service directly.
		input.Actor = workspace.TicketActorUser
	}
	if req.Version != nil {
		input.IfVersion = *req.Version
	}

	var ticket *workspace.Ticket
	if req.NoteReviewRunID == "" {
		ticket, err = th.service.Transition(studioID, ticketID, input)
	} else if th.noteReview == nil {
		err = workspace.ErrTicketVersionConflict
	} else {
		ticket, err = th.noteReview(r.Context(), th.service, studioID, ticketID, req.NoteReviewRunID, req.RestoredNoteIDs, input)
	}
	if err != nil {
		th.respondTicketError(w, "transition ticket", studioID, ticketID, err)
		return
	}
	th.markHold(r, ticket)
	_ = orihttp.RespondJSON(w, http.StatusOK, ticket)
}

// declaresPerson reports a request that names no agent, run or review as its
// author. A caller that says nothing cannot be told from a person.
func declaresPerson(actor string, ids ...string) bool {
	return workspace.DeclaresPerson(actor, ids...)
}

// SetGoalRunReader wires whether a workspace's goal run is in flight now.
func (th *TicketHandler) SetGoalRunReader(running func(workspaceID string) bool) {
	if th != nil {
		th.goalRunning = running
	}
}

// SetBackupEvidenceReader wires the stored evidence a press on Ori's backup check
// is decided on.
func (th *TicketHandler) SetBackupEvidenceReader(read workspace.BackupEvidenceReader) {
	if th != nil {
		th.backupEvidence = read
	}
}

// TicketBackupCheckHandler serves POST
// /api/workspaces/{studio_id}/tickets/{ticket_id}/backup-check: a person closes
// Ori's backup check, by their own word ("own_word") or because Ori sees a fresh
// backup ("observed"). For the second the server reads the evidence itself and
// refuses when there is none; the page's word is never taken. Every other ticket
// is refused.
func (th *TicketHandler) TicketBackupCheckHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		orihttp.MethodNotAllowed(w)
		return
	}
	studioID := strings.TrimSpace(r.PathValue("studioID"))
	ticketID := strings.TrimSpace(r.PathValue("ticketID"))
	if studioID == "" || ticketID == "" {
		orihttp.BadRequest(w, "studio_id and ticket_id are required")
		return
	}
	var req struct {
		How     string `json:"how"`
		Version int64  `json:"version"`
		Actor   string `json:"actor"`
		ActorID string `json:"actor_id"`
		RunID   string `json:"run_id"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if !declaresPerson(req.Actor, req.ActorID, req.RunID) {
		_ = orihttp.RespondAPIError(w, http.StatusForbidden, orihttp.NewAPIError("person_only", "Only you can settle Ori's backup check."))
		return
	}
	input := workspace.BackupCheckSettleInput{How: req.How, IfVersion: req.Version}
	if req.How == workspace.BackupSettledObserved && th.backupEvidence != nil {
		// A failed read leaves no evidence, which is refused below like any other.
		evidence, err := th.backupEvidence(r.Context(), studioID)
		if err != nil {
			logger.Warn("Backup evidence unavailable at a press", logger.Fields{"studio_id": studioID, "error": err})
			evidence = workspace.BackupEvidence{}
		}
		input.Evidence = evidence
	}
	ticket, err := th.service.SettleBackupCheck(studioID, ticketID, input)
	switch {
	case errors.Is(err, workspace.ErrNotBackupCheck):
		_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError("not_backup_check", "Only Ori's backup check can be settled this way."))
	case errors.Is(err, workspace.ErrNoFreshBackup):
		_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError("no_fresh_backup", "Ori sees no fresh backup of this folder now, so this ticket stays open."))
	case err != nil:
		th.respondTicketError(w, "settle backup check", studioID, ticketID, err)
	default:
		th.markHold(r, ticket)
		_ = orihttp.RespondJSON(w, http.StatusOK, ticket)
	}
}

// TicketAnswerHandler serves POST
// /api/workspaces/{studio_id}/tickets/{ticket_id}/answer: a person answers a
// question a goal run asked, with one of the ticket's own choices (its place in the
// list; the server takes the words from the ticket) or a line of their own. Every
// other ticket is refused.
func (th *TicketHandler) TicketAnswerHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		orihttp.MethodNotAllowed(w)
		return
	}
	studioID := strings.TrimSpace(r.PathValue("studioID"))
	ticketID := strings.TrimSpace(r.PathValue("ticketID"))
	if studioID == "" || ticketID == "" {
		orihttp.BadRequest(w, "studio_id and ticket_id are required")
		return
	}
	var req struct {
		Choice  *int   `json:"choice"`
		Text    string `json:"text"`
		Version int64  `json:"version"`
		Actor   string `json:"actor"`
		ActorID string `json:"actor_id"`
		RunID   string `json:"run_id"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if !declaresPerson(req.Actor, req.ActorID, req.RunID) {
		_ = orihttp.RespondAPIError(w, http.StatusForbidden, orihttp.NewAPIError("person_only", "Only you can answer a question a goal run asked."))
		return
	}
	ticket, err := th.service.AnswerQuestion(studioID, ticketID, workspace.TicketAnswerInput{Choice: req.Choice, Text: req.Text, IfVersion: req.Version})
	switch {
	case errors.Is(err, workspace.ErrNotQuestion):
		_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError("not_question", "Only a question a goal run asked can be answered this way."))
	case err != nil:
		th.respondTicketError(w, "answer question", studioID, ticketID, err)
	default:
		_ = orihttp.RespondJSON(w, http.StatusOK, ticket)
	}
}

// markHold writes on one ticket answer what the list would say of it: the hold on
// its move, or that it is the check holding one (workspace.MoveHolds).
func (th *TicketHandler) markHold(r *http.Request, ticket *workspace.Ticket) {
	th.service.MoveHolds(r.Context(), th.backupEvidence).Mark(ticket)
}

// --- Note links -----------------------------------------------------------

type ticketNoteLinkRequest struct {
	NoteID  string `json:"note_id"`
	Version *int64 `json:"version"`
}

// TicketNoteLinkHandler serves POST and DELETE on
// /api/workspaces/{studio_id}/tickets/{ticket_id}/notes (FR-77).
//
// Both directions are idempotent, which is what makes a double-click or a
// retried request harmless.
func (th *TicketHandler) TicketNoteLinkHandler(w http.ResponseWriter, r *http.Request) {
	studioID := strings.TrimSpace(r.PathValue("studioID"))
	ticketID := strings.TrimSpace(r.PathValue("ticketID"))
	if studioID == "" || ticketID == "" {
		orihttp.BadRequest(w, "studio_id and ticket_id are required")
		return
	}

	switch r.Method {
	case http.MethodGet:
		notes, err := th.service.LinkedNotes(r.Context(), studioID, ticketID)
		if err != nil {
			th.respondTicketError(w, "list linked notes", studioID, ticketID, err)
			return
		}
		_ = orihttp.RespondJSON(w, http.StatusOK, map[string]any{
			"notes":     notes,
			"count":     len(notes),
			"ticket_id": ticketID,
			"studio_id": studioID,
		})

	case http.MethodPost, http.MethodDelete:
		var req ticketNoteLinkRequest
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}
		var version int64
		if req.Version != nil {
			version = *req.Version
		}

		var (
			ticket *workspace.Ticket
			err    error
		)
		if r.Method == http.MethodPost {
			ticket, err = th.service.LinkNote(r.Context(), studioID, ticketID, req.NoteID, version)
		} else {
			ticket, err = th.service.UnlinkNote(r.Context(), studioID, ticketID, req.NoteID, version)
		}
		if err != nil {
			th.respondTicketError(w, "link note", studioID, ticketID, err)
			return
		}
		th.markHold(r, ticket)
		_ = orihttp.RespondJSON(w, http.StatusOK, ticket)

	default:
		orihttp.MethodNotAllowed(w)
	}
}

// TicketsForNoteHandler serves GET
// /api/workspaces/{studio_id}/notes/{note_id}/tickets — the reverse direction
// of the same relationship (FR-75, FR-78).
//
// It returns compact summaries on purpose: the Note surface displays and
// navigates to Tickets, it is never a second place to mutate them.
func (th *TicketHandler) TicketsForNoteHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		orihttp.MethodNotAllowed(w)
		return
	}
	studioID := strings.TrimSpace(r.PathValue("studioID"))
	noteID := strings.TrimSpace(r.PathValue("noteID"))
	if studioID == "" || noteID == "" {
		orihttp.BadRequest(w, "studio_id and note_id are required")
		return
	}

	tickets, err := th.service.TicketsLinkedToNote(studioID, noteID)
	if err != nil {
		th.respondTicketError(w, "list tickets for note", studioID, "", err)
		return
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, map[string]any{
		"tickets":   tickets,
		"count":     len(tickets),
		"note_id":   noteID,
		"studio_id": studioID,
	})
}

// TicketFromNoteHandler serves POST
// /api/workspaces/{studio_id}/notes/{note_id}/tickets — create a Ticket seeded
// from a Note (FR-73 through FR-76).
//
// The body carries the REVIEWED values, so the user edits the prefill before
// anything is created. The Note is preserved untouched.
func (th *TicketHandler) TicketFromNoteHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		orihttp.MethodNotAllowed(w)
		return
	}
	studioID := strings.TrimSpace(r.PathValue("studioID"))
	noteID := strings.TrimSpace(r.PathValue("noteID"))
	if studioID == "" || noteID == "" {
		orihttp.BadRequest(w, "studio_id and note_id are required")
		return
	}

	var req ticketCreateRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	state, err := workspace.ParseTicketState(req.State)
	if err != nil {
		orihttp.BadRequest(w, "state is required and must be 'backlog' or 'ready'")
		return
	}

	ticket, err := th.service.CreateTicketFromNote(r.Context(), studioID, noteID, workspace.TicketCreateInput{
		State:        state,
		Title:        req.Title,
		Description:  req.Description,
		Tags:         req.Tags,
		Priority:     req.Priority,
		DueDate:      req.DueDate,
		ReferenceURL: req.ReferenceURL,
		Actor:        workspace.TicketActorUser,
	})
	if err != nil {
		th.respondTicketError(w, "create ticket from note", studioID, "", err)
		return
	}
	_ = orihttp.RespondJSON(w, http.StatusCreated, ticket)
}

// --- Error mapping --------------------------------------------------------

// respondTicketError maps a service error onto the actionable 4xx the PRD
// requires (FR-94). Each case tells the client what to do next: fix a field,
// stop asking, reload, or pick a legal destination.
func (th *TicketHandler) respondTicketError(w http.ResponseWriter, action, studioID, ticketID string, err error) {
	switch {
	case workspace.IsNoteNotFound(err):
		// Unknown and foreign Note IDs are reported identically, for the same
		// reason Ticket IDs are.
		_ = orihttp.RespondAPIError(w, http.StatusNotFound,
			orihttp.NewAPIError(orihttp.ErrCodeNotFound, "Note not found in this workspace").
				WithDetails(map[string]string{"studio_id": studioID, "ticket_id": ticketID}))

	case workspace.IsTicketNotFound(err):
		// Unknown and foreign IDs are reported identically so this route
		// cannot be used to probe another workspace's records.
		_ = orihttp.RespondAPIError(w, http.StatusNotFound,
			orihttp.NewAPIError(orihttp.ErrCodeNotFound, "Ticket not found in this workspace").
				WithDetails(map[string]string{"studio_id": studioID, "ticket_id": ticketID}))

	case workspace.IsTicketVersionConflict(err):
		// 409 plus the current record, so the client can show the other
		// editor's version instead of a dead end.
		details := map[string]any{"studio_id": studioID, "ticket_id": ticketID}
		if current, getErr := th.service.Get(studioID, ticketID); getErr == nil {
			details["current"] = current
		}
		_ = orihttp.RespondAPIError(w, http.StatusConflict,
			orihttp.NewAPIError(orihttp.ErrCodeConflict, err.Error()).WithDetails(details))

	default:
		if transitionErr, ok := workspace.IsIllegalTicketTransition(err); ok {
			legal := workspace.LegalTicketTransitions(transitionErr.From)
			_ = orihttp.RespondAPIError(w, http.StatusConflict,
				orihttp.NewAPIError(orihttp.ErrCodeConflict, err.Error()).
					WithDetails(map[string]any{
						"studio_id":         studioID,
						"ticket_id":         ticketID,
						"current_state":     string(transitionErr.From),
						"requested_state":   string(transitionErr.To),
						"legal_transitions": legal,
					}))
			return
		}
		if validationErr, ok := workspace.IsTicketValidationError(err); ok {
			_ = orihttp.RespondAPIError(w, http.StatusBadRequest,
				orihttp.NewAPIError(orihttp.ErrCodeValidation, validationErr.Message).
					WithDetails(map[string]string{"field": validationErr.Field}))
			return
		}

		logger.Error("Ticket operation failed", logger.Fields{
			"error": err, "action": action, "studio_id": studioID, "ticket_id": ticketID,
		})
		// Anything unclassified is still a client-actionable request problem
		// far more often than a server fault (an unknown workspace, a
		// malformed value the service rejected), so it stays a 400 rather
		// than masquerading as a 500.
		orihttp.BadRequest(w, err.Error())
	}
}

// --- Small parsing helpers ------------------------------------------------

func parseOptionalBool(raw string) (bool, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false, nil
	}
	return strconv.ParseBool(trimmed)
}

func parseOptionalVersion(raw string) (int64, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0, nil
	}
	return strconv.ParseInt(trimmed, 10, 64)
}

// readRequestBody reads a bounded request body so PATCH can decode it twice —
// once into the typed request and once into a presence map. It applies the
// same size guard as orihttp.ParseJSONBody, which reads the body itself and
// so cannot be reused here.
func readRequestBody(w http.ResponseWriter, r *http.Request) ([]byte, error) {
	if r.Body == nil {
		return nil, errEmptyRequestBody
	}
	r.Body = http.MaxBytesReader(w, r.Body, orihttp.MaxJSONBodySize)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		return nil, err
	}
	if len(body) == 0 {
		return nil, errEmptyRequestBody
	}
	return body, nil
}

var errEmptyRequestBody = errors.New("request body is required")
