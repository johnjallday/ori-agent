// Package folderagenthttp serves "Hire an agent for <folder>": choosing the
// folder, Start, the report and its actions. No request carries a path: the
// folder is chosen on the server (dialog, known folder, or a typed path's
// selection token) and Start names only the server's choice token.
package folderagenthttp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/johnjallday/ori-agent/internal/connectionshttp"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

const maxBodyBytes = 8 << 10

const unavailableSentence = "Starting an agent on a folder is unavailable"

// fail writes {"error": sentence}: the card shows the sentence as it is.
func fail(w http.ResponseWriter, status int, sentence string) {
	_ = orihttp.RespondError(w, status, sentence)
}

// Handler serves the folder agent endpoints.
type Handler struct {
	homeChoices HomeChoices
	service     *folderagent.Service
	currentUser func(ctx context.Context) (string, error)
	unreadTeam  func(ctx context.Context, owner string) string
}

// SetUnreadTeamReport wires which Personal HQ has a team's report to read, so
// Home learns of it with the list it already follows.
func (h *Handler) SetUnreadTeamReport(find func(ctx context.Context, owner string) string) {
	h.unreadTeam = find
}

// New builds the handler.
func New(service *folderagent.Service, currentUser func(ctx context.Context) (string, error)) *Handler {
	return &Handler{service: service, currentUser: currentUser}
}

func (h *Handler) user(w http.ResponseWriter, r *http.Request) (string, bool) {
	if h == nil || h.service == nil || h.currentUser == nil {
		fail(w, http.StatusServiceUnavailable, unavailableSentence)
		return "", false
	}
	userID, err := h.currentUser(r.Context())
	if err != nil || strings.TrimSpace(userID) == "" {
		fail(w, http.StatusInternalServerError, "Failed to resolve current user")
		return "", false
	}
	return userID, true
}

func decode(w http.ResponseWriter, r *http.Request, target any) bool {
	if r.Body == nil {
		fail(w, http.StatusBadRequest, "Missing request")
		return false
	}
	decoder := json.NewDecoder(io.LimitReader(r.Body, maxBodyBytes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil && !errors.Is(err, io.EOF) {
		fail(w, http.StatusBadRequest, "The request is not valid")
		return false
	}
	return true
}

type chooseRequest struct {
	Chip           string `json:"chip"`
	Picker         bool   `json:"picker"`
	SelectionToken string `json:"selection_token"`
	// FromWorkspaceID names the workspace page the folder is fed from; the
	// server decides whether it is one of the owner's Homes.
	FromWorkspaceID string `json:"from_workspace_id"`
	InHome          bool   `json:"in_home"` // require containment, not just a drawer origin hint
	GuidedHQ        string `json:"guided_hq"`
	GuidedAttempt   string `json:"guided_attempt"`
}

// Choose resolves the folder and returns the card ({chip}, {picker:true} or
// {selection_token}); a path is refused as an unknown field.
func (h *Handler) Choose(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var req chooseRequest
	if !decode(w, r, &req) {
		return
	}
	if !req.Picker && strings.TrimSpace(req.Chip) == "" && strings.TrimSpace(req.SelectionToken) == "" {
		fail(w, http.StatusBadRequest, "Choose a folder")
		return
	}
	choice := personalassistant.FolderChoice{Chip: req.Chip, Picker: req.Picker, SelectionToken: req.SelectionToken}
	var chosen *folderagent.Chosen
	var err error
	if req.InHome {
		chosen, err = h.service.ChooseInHome(r.Context(), userID, choice, req.FromWorkspaceID)
	} else {
		chosen, err = h.service.ChooseForReturn(r.Context(), userID, choice, req.FromWorkspaceID, req.GuidedHQ, req.GuidedAttempt)
	}
	if err != nil {
		writeError(w, err)
		return
	}
	if chosen == nil {
		orihttp.Success(w, map[string]any{"cancelled": true})
		return
	}
	orihttp.Success(w, map[string]any{"card": chosen})
}

type projectHolderRequest struct {
	ReportKey   string `json:"report_key"`
	FolderIndex *int   `json:"folder_index"`
}

// ProjectHolder accepts only a saved walk position, never a relative or absolute
// path. The service checks ownership and that exact report before issuing a card.
func (h *Handler) ProjectHolder(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var req projectHolderRequest
	if !decode(w, r, &req) {
		return
	}
	if req.FolderIndex == nil || *req.FolderIndex < 0 || req.ReportKey == "" {
		fail(w, http.StatusBadRequest, "Choose a project folder from this report")
		return
	}
	card, err := h.service.ChooseProjectHolderAt(r.Context(), userID, key(r), req.ReportKey, *req.FolderIndex)
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"card": card})
}

// LookAround starts the lead's look at a folder linked earlier that has had
// none (a link made before this feature, or by a setup flow, plugin or script;
// link-folder-look PRD 20). The press on Ori's own page is the person's
// choice; a request from anywhere else is refused.
func (h *Handler) LookAround(w http.ResponseWriter, r *http.Request) {
	if connectionshttp.NewOriginGuard().Check(r) != nil {
		fail(w, http.StatusForbidden, "Local access required")
		return
	}
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var body struct {
		Review string `json:"review"`
	}
	if r.ContentLength != 0 && !decode(w, r, &body) {
		return
	}
	k := key(r)
	started, err := h.service.StartReviewedLink(userID, k.WorkspaceID, k.Link, body.Review)
	if errors.Is(err, folderagent.ErrLinkUnverified) {
		fail(w, http.StatusConflict, "The folder or manager changed. Reload and review the first look again.")
		return
	}
	if err != nil {
		writeError(w, err)
		return
	}
	if !started {
		fail(w, http.StatusConflict, "There is no look to start for this folder here. Reload to see where it stands.")
		return
	}
	view, err := h.service.ViewAt(r.Context(), userID, k)
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"folder_agent": view})
}

// Place opens the existing hire card for a linked folder of many projects
// (link-folder-look): a place of its own. The request names only the report;
// nothing is created until the card's Hire & build.
func (h *Handler) Place(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	card, err := h.service.ChooseLinkedPlace(r.Context(), userID, key(r))
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"card": card})
}

type becomeRequest struct {
	// Rename is the rename tick under the become step. The new names are the
	// host's; the browser names only the report and whether to rename.
	Rename bool `json:"rename"`
	// Then is the plan the card showed for the workspace once the folder is its
	// work folder (PlanView.After): the digest it showed, the steps left ticked
	// and the planned agents as edited. When set, Set it up starts at once on the
	// workspace's own report; a plan that no longer matches, or a step that may
	// not start, leaves the folder the work folder and the plan to confirm.
	Then *setUpRequest `json:"then"`
}

// Become makes the workspace the linked folder's place (linked-folder-becomes-
// place PRD 7): the folder becomes its anchored folder, and the report becomes
// the workspace's own. A workspace that can no longer become the place (a
// second folder was linked) changes nothing and gets its report back, redrawn
// with the hand-off (PRD 5).
func (h *Handler) Become(w http.ResponseWriter, r *http.Request) {
	if connectionshttp.NewOriginGuard().Check(r) != nil {
		fail(w, http.StatusForbidden, "Local access required")
		return
	}
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var req becomeRequest
	if !decode(w, r, &req) {
		return
	}
	var view folderagent.View
	var err error
	if req.Then != nil {
		view, err = h.service.BecomeThenSetUp(r.Context(), userID, key(r), req.Rename, setUpOf(*req.Then))
	} else {
		view, err = h.service.BecomeLinkedPlace(r.Context(), userID, key(r), req.Rename)
	}
	if errors.Is(err, personalassistant.ErrFolderPlanChanged) {
		// The plan after it is no longer the one the card showed: nothing was
		// changed, and the report comes back with the plan as it is now.
		current, _ := h.service.ViewAt(r.Context(), userID, key(r))
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error": "The plan changed since it was shown. Review it again. Nothing was changed.", "plan_changed": true, "folder_agent": current,
		})
		return
	}
	if errors.Is(err, folderagent.ErrBecomeChanged) {
		current, _ := h.service.ViewAt(r.Context(), userID, key(r))
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error":        "This workspace links other folders now, so " + current.FolderName + " gets a workspace of its own instead. Nothing was changed.",
			"code":         "become_changed",
			"folder_agent": current,
		})
		return
	}
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"folder_agent": view})
}

type startRequest struct {
	ChoiceToken string       `json:"choice_token"`
	Brief       string       `json:"brief"`
	Hire        *hireRequest `json:"hire"`
}

// hireRequest is the card's Hire section: {existing} reuses one of the owner's
// agents; otherwise a new agent with {name, provider, model, mandate, character}.
type hireRequest struct {
	Existing  string `json:"existing"`
	Name      string `json:"name"`
	Provider  string `json:"provider"`
	Model     string `json:"model"`
	Mandate   string `json:"mandate"`
	Character string `json:"character"`
	// Write is the hand-off card's write line (linked-folder-becomes-place).
	Write bool `json:"write"`
}

// Start hires the agent the card names, creates the workspace with it and its
// first ticket, and starts the walk.
func (h *Handler) Start(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var req startRequest
	if !decode(w, r, &req) {
		return
	}
	var hire folderagent.Hire
	if req.Hire != nil {
		hire = folderagent.Hire{Existing: req.Hire.Existing, Name: req.Hire.Name, Provider: req.Hire.Provider,
			Model: req.Hire.Model, Mandate: req.Hire.Mandate, Character: req.Hire.Character, Write: req.Hire.Write}
	}
	view, err := h.service.Start(r.Context(), userID, req.ChoiceToken, req.Brief, hire)
	if err != nil {
		writeError(w, err)
		return
	}
	_ = orihttp.RespondJSON(w, http.StatusCreated, map[string]any{"success": true, "folder_agent": view})
}

// List returns every folder agent the user has (the map's tile lines).
func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	views := h.service.List(r.Context(), userID)
	if views == nil {
		views = []folderagent.View{}
	}
	answer := map[string]any{"folder_agents": views}
	if h.service.TeamLineRunning() {
		answer["team_looking"] = true
	}
	if h.unreadTeam != nil {
		if hq := h.unreadTeam(r.Context(), userID); hq != "" {
			answer["team_report_hq"] = hq
		}
	}
	orihttp.Success(w, answer)
}

// key is the record a request addresses: the workspace's own, or under
// /links/{linkID} the report for one linked folder. Only the routes registered
// under /links serve a linked record (keep, look further, plan, set up).
func key(r *http.Request) folderagent.RecordKey {
	return folderagent.RecordKey{WorkspaceID: r.PathValue("workspaceID"), Link: r.PathValue("linkID")}
}

// RegisterLinked serves a linked folder's report under
// <base>/{workspaceID}/links: the list, one report, and keep, look further,
// plan, set up, the hire card for one of the projects inside, the hire card
// for a place of its own, becoming that place, and Look around for a link that
// has had no look. No premise, goal, songs, first ticket or chat route exists
// for a linked folder, so none is registered.
func (h *Handler) RegisterLinked(mux *http.ServeMux, base string) {
	links := base + "/{workspaceID}/links"
	mux.HandleFunc("GET "+links, h.Linked)
	mux.HandleFunc("GET "+links+"/{linkID}", h.Get)
	mux.HandleFunc("POST "+links+"/{linkID}/keep", h.Keep)
	mux.HandleFunc("POST "+links+"/{linkID}/look-further", h.LookFurther)
	mux.HandleFunc("POST "+links+"/{linkID}/plan", h.Plan)
	mux.HandleFunc("POST "+links+"/{linkID}/setup", h.SetUp)
	mux.HandleFunc("POST "+links+"/{linkID}/project-holder", h.ProjectHolder)
	mux.HandleFunc("POST "+links+"/{linkID}/place", h.Place)
	mux.HandleFunc("POST "+links+"/{linkID}/become", h.Become)
	mux.HandleFunc("POST "+links+"/{linkID}/look", h.LookAround)
}

// Linked returns the reports for the folders linked to one workspace, oldest
// first (link-folder-look).
func (h *Handler) Linked(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	views := h.service.Linked(r.Context(), userID, r.PathValue("workspaceID"))
	if views == nil {
		views = []folderagent.View{}
	}
	orihttp.Success(w, map[string]any{"folder_agents": views})
}

// Get returns one workspace's report, or one linked folder's.
func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	view, err := h.service.ViewAt(r.Context(), userID, key(r))
	if errors.Is(err, folderagent.ErrNoRecord) {
		// Any workspace page asks; one not started from a folder simply
		// has no report.
		orihttp.Success(w, map[string]any{"folder_agent": nil})
		return
	}
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"folder_agent": view})
}

// OrganizationPreview is a direct workspace visit, not an HQ-guided return.
func (h *Handler) OrganizationPreview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if connectionshttp.NewOriginGuard().Check(r) != nil {
		fail(w, http.StatusForbidden, "Local access required")
		return
	}
	owner, ok := h.user(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	p, err := h.service.PreviewOrganization(r.Context(), owner, r.PathValue("workspaceID"), folderagent.ReviewSelection{Examples: q["example"], Exclude: q["exclude"]})
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"preview": p})
}

// DocumentsOffer returns only the eligible member labels and opaque references.
func (h *Handler) DocumentsOffer(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if connectionshttp.NewOriginGuard().Check(r) != nil {
		fail(w, http.StatusForbidden, "Local access required")
		return
	}
	owner, ok := h.user(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	offer, err := h.service.DocumentsOffer(r.Context(), owner, q.Get("hq"), q.Get("attempt"), r.PathValue("workspaceID"))
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"offer": offer})
}

// Keep puts the report aside.
func (h *Handler) Keep(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	view, err := h.service.KeepAt(r.Context(), userID, key(r))
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"folder_agent": view})
}

type lookFurtherRequest struct {
	Folders []string `json:"folders"`
	// Hint is the owner's typed answer to the agent's question.
	Hint string `json:"hint"`
}

// LookFurther continues the walk, the named folders (from the report) first.
func (h *Handler) LookFurther(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var req lookFurtherRequest
	if !decode(w, r, &req) {
		return
	}
	view, err := h.service.LookFurtherAt(r.Context(), userID, key(r), req.Folders, req.Hint)
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"folder_agent": view})
}

type setUpRequest struct {
	PlanDigest string                          `json:"plan_digest"`
	Selected   []string                        `json:"selected"`
	HireFaces  map[string]string               `json:"hire_faces"`
	HireEdits  map[string]folderagent.HireEdit `json:"hire_edits"`
	// UseGoal and Goal are what an older card sent with Set it up. They are
	// accepted and ignored: Set it up writes no goal; the goal is offered
	// once the run is done (Goal).
	UseGoal bool   `json:"use_goal"`
	Goal    string `json:"goal"`
}

// SetUp confirms the plan the card showed and runs it.
func (h *Handler) SetUp(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var req setUpRequest
	if !decode(w, r, &req) {
		return
	}
	view, err := h.service.SetUpAt(r.Context(), userID, key(r), setUpOf(req))
	if err != nil {
		if errors.Is(err, personalassistant.ErrFolderPlanChanged) {
			current, _ := h.service.ViewAt(r.Context(), userID, key(r))
			_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
				"error": "The plan changed since it was shown. Review it again.", "plan_changed": true, "folder_agent": current,
			})
			return
		}
		if errors.Is(err, folderagent.ErrPremiseOwed) {
			current, _ := h.service.ViewAt(r.Context(), userID, key(r))
			_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
				"error": "Confirm what this folder is first.", "code": "premise_owed", "folder_agent": current,
			})
			return
		}
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"folder_agent": view})
}

func setUpOf(req setUpRequest) folderagent.SetUpRequest {
	return folderagent.SetUpRequest{PlanDigest: req.PlanDigest, Selected: req.Selected, HireFaces: req.HireFaces, HireEdits: req.HireEdits}
}

type premiseRequest struct {
	// Answer is "confirmed" (Yes, show me the plan) or "something_else".
	Answer string `json:"answer"`
}

// Premise records the owner's answer to "This looks like a <kind> folder".
func (h *Handler) Premise(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var req premiseRequest
	if !decode(w, r, &req) {
		return
	}
	view, err := h.service.AnswerPremise(r.Context(), userID, r.PathValue("workspaceID"), req.Answer)
	if folderagent.ErrPremiseAnswer(err) {
		fail(w, http.StatusBadRequest, "Answer confirmed or something_else")
		return
	}
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"folder_agent": view})
}

type goalRequest struct {
	// Answer is "use" (Use this goal, or Save after Edit) or "dismiss" (Not
	// now). Goal is the edited sentence; empty keeps the suggested one.
	Answer string `json:"answer"`
	Goal   string `json:"goal"`
}

// Goal answers the suggested-goal offer the done run shows.
func (h *Handler) Goal(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var req goalRequest
	if !decode(w, r, &req) {
		return
	}
	var edited *string
	switch req.Answer {
	case "use":
		if strings.TrimSpace(req.Goal) != "" {
			goal := req.Goal
			edited = &goal
		}
	case "dismiss":
	default:
		fail(w, http.StatusBadRequest, "Answer use or dismiss")
		return
	}
	view, err := h.service.AnswerGoal(r.Context(), userID, r.PathValue("workspaceID"), req.Answer == "use", edited)
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"folder_agent": view})
}

type songsRequest struct {
	// Answer is "learn" (Learn them), "dismiss" (Not now) or "retry" (Try again
	// on a reading that stopped; the owner already said yes).
	Answer string `json:"answer"`
}

// Songs answers the offer to learn the songs the done run makes. Learn them
// grants the Home's song-details consent and reads the folder's songs in the
// background; Not now reads nothing. Nothing is read before this call.
func (h *Handler) Songs(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var req songsRequest
	if !decode(w, r, &req) {
		return
	}
	if req.Answer != "learn" && req.Answer != "dismiss" && req.Answer != "retry" {
		fail(w, http.StatusBadRequest, "Answer learn, dismiss or retry")
		return
	}
	var view folderagent.View
	var err error
	if req.Answer == "retry" {
		view, err = h.service.RetryLearning(r.Context(), userID, r.PathValue("workspaceID"))
	} else {
		view, err = h.service.AnswerSongs(r.Context(), userID, r.PathValue("workspaceID"), req.Answer == "learn")
	}
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"folder_agent": view})
}

type planRequest struct {
	Selected  []string                        `json:"selected"`
	HireEdits map[string]folderagent.HireEdit `json:"hire_edits"`
	// After asks, on a linked folder's report, for the plan Set it up runs once
	// the folder is the workspace's work folder; Rename is the rename tick, whose
	// names that plan's lines use.
	After  bool `json:"after"`
	Rename bool `json:"rename"`
}

// Plan returns the plan card for the optional candidates the owner left
// selected, with the digest Set it up must confirm.
func (h *Handler) Plan(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var req planRequest
	if !decode(w, r, &req) {
		return
	}
	if req.Selected == nil {
		req.Selected = []string{}
	}
	var plan folderagent.PlanView
	var err error
	if req.After {
		plan, err = h.service.PlanAfterBecomeAt(r.Context(), userID, key(r), req.Selected, req.HireEdits, req.Rename)
	} else {
		plan, err = h.service.PlanWithHiresAt(r.Context(), userID, key(r), req.Selected, req.HireEdits)
	}
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"plan": plan})
}

// StartNext starts the agent's first ticket from the receipt (Start this).
func (h *Handler) StartNext(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	view, err := h.service.StartNext(r.Context(), userID, r.PathValue("workspaceID"))
	if err != nil {
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"folder_agent": view})
}

type chatSeenRequest struct {
	MessageID string `json:"message_id"`
}

// ChatSeen marks the report's message in the Commander's conversation seen,
// once the drawer has shown it (workspace chat sync).
func (h *Handler) ChatSeen(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.user(w, r)
	if !ok {
		return
	}
	var req chatSeenRequest
	if !decode(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.MessageID) == "" {
		fail(w, http.StatusBadRequest, "The request is not valid")
		return
	}
	if err := h.service.ChatSeen(r.Context(), userID, r.PathValue("workspaceID"), req.MessageID); err != nil {
		if errors.Is(err, folderagent.ErrChatUnavailable) {
			fail(w, http.StatusNotFound, "That message is no longer in the conversation")
			return
		}
		writeError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"seen": true})
}

func writeError(w http.ResponseWriter, err error) {
	var refusal *folderagent.Refusal
	var rootErr *personalassistant.FolderRootError
	switch {
	case errors.As(err, &refusal):
		status := refusal.Status
		if status == 0 {
			status = http.StatusBadRequest
		}
		_ = orihttp.RespondJSON(w, status, map[string]any{"error": refusal.Message, "code": refusal.Code, "duplicate": refusal.Duplicate})
	case errors.As(err, &rootErr):
		_ = orihttp.RespondJSON(w, http.StatusBadRequest, map[string]any{"error": rootErr.Message, "repair": "choose_folder"})
	case errors.Is(err, folderagent.ErrChoiceLost):
		_ = orihttp.RespondJSON(w, http.StatusGone, map[string]any{"error": "That folder choice expired. Choose the folder again.", "repair": "choose_folder"})
	case errors.Is(err, personalassistant.ErrFolderChipUnknown):
		fail(w, http.StatusBadRequest, "That is not one of the folders Ori can look at")
	case errors.Is(err, personalassistant.ErrFolderChipMissing):
		fail(w, http.StatusBadRequest, "That folder is not on this computer")
	case errors.Is(err, personalassistant.ErrFolderPickerUnavailable):
		fail(w, http.StatusServiceUnavailable, "The folder dialog is unavailable here. Paste the folder's path instead")
	case errors.Is(err, personalassistant.ErrValidation):
		fail(w, http.StatusBadRequest, "Keep it to one line, without paths, under 300 characters")
	case errors.Is(err, folderagent.ErrNoRecord), errors.Is(err, folderagent.ErrNotOwner):
		fail(w, http.StatusNotFound, "That folder workspace is no longer here")
	case errors.Is(err, folderagent.ErrWrongState):
		fail(w, http.StatusConflict, "The report has moved on. Reload to see where it stands")
	case errors.Is(err, folderagent.ErrStageNotYet):
		fail(w, http.StatusConflict, "Setting up this stage is not available yet")
	case errors.Is(err, folderagent.ErrNothingToSet):
		fail(w, http.StatusConflict, "There is nothing to set up yet")
	case errors.Is(err, folderagent.ErrUnavailable), errors.Is(err, personalassistant.ErrRepairNeeded):
		fail(w, http.StatusServiceUnavailable, unavailableSentence)
	default:
		fail(w, http.StatusInternalServerError, "Something went wrong. Nothing else was changed")
	}
}
