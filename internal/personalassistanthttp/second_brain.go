package personalassistanthttp

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/secondbrain"
)

// SecondBrainService is the "connect your second brain" boundary. A folder is
// named by a detected vault's id or by a selection token the folder-picker
// endpoint issued; no handler here accepts a path (FR41).
type SecondBrainService interface {
	Status(ctx context.Context, userID string) (personalassistant.SecondBrainView, error)
	ConnectionStatus(ctx context.Context, userID string) (personalassistant.SecondBrainView, error)
	MarkPrompted(ctx context.Context, userID, requestID string) (personalassistant.SecondBrainView, error)
	DecideAsk(ctx context.Context, userID, decision, requestID string) (personalassistant.SecondBrainView, error)
	Connect(ctx context.Context, userID string, input personalassistant.SecondBrainConnectInput) (personalassistant.SecondBrainView, error)
	Create(ctx context.Context, userID string, input personalassistant.SecondBrainCreateInput) (personalassistant.SecondBrainView, error)
	UpdateCapture(context.Context, string, personalassistant.CaptureEdit) error
	DecideInbox(context.Context, string, personalassistant.InboxDecision) (secondbrain.InboxAction, error)
	CaptureForSource(ctx context.Context, userID, text, requestID, sourceRef string) (personalassistant.SecondBrainCaptureView, error)
	Look(ctx context.Context, userID string) (personalassistant.SecondBrainLookView, error)
	LookAgain(ctx context.Context, userID, requestID string) (personalassistant.SecondBrainLookView, error)
	AcceptFollowUps(ctx context.Context, userID, lookID string, input personalassistant.SecondBrainAcceptInput) (personalassistant.SecondBrainAcceptView, error)
	DismissLook(ctx context.Context, userID, lookID, requestID string) (personalassistant.SecondBrainLookView, error)
	ActOnItem(ctx context.Context, userID, lookID, itemID, action, requestID string) (personalassistant.SecondBrainLookView, error)
	Inbox(ctx context.Context, userID string) (personalassistant.SecondBrainInboxView, error)
	Disconnect(ctx context.Context, userID, requestID string, ifVersion int64) (personalassistant.SecondBrainView, error)
	FillInDecision(ctx context.Context, userID, decision, requestID string) (personalassistant.SecondBrainView, error)
	WriteProject(ctx context.Context, userID string, input personalassistant.SecondBrainProjectInput) (personalassistant.SecondBrainProjectNote, error)
	SkipProject(ctx context.Context, userID, requestID string) (personalassistant.SecondBrainView, error)
	DismissWeek(ctx context.Context, userID, requestID string) (personalassistant.SecondBrainView, error)
	DismissNudge(ctx context.Context, userID, requestID string) (personalassistant.SecondBrainView, error)
	OpenFolder(ctx context.Context, userID, requestID string) error
	Preview(ctx context.Context, userID, kind, name string, browseRef ...string) (personalassistant.SecondBrainPreviewView, error)
	Browse(ctx context.Context, userID, ref string, parts []string) (personalassistant.SecondBrainDirectory, error)
	People(ctx context.Context, userID string) (personalassistant.SecondBrainPeopleView, error)
	// RetrySetup re-runs the recorded notes setup from a Personal HQ build, exactly
	// as it was reviewed. It never touches HQ (assistant-hq-onboarding 3.4).
	RetrySetup(ctx context.Context, userID string) (personalassistant.SecondBrainSetupResult, error)
}

// SetSecondBrain adds the second-brain boundary. origin refuses a request that
// did not come from Ori's own page; every route checks it before anything
// else, reads included, since a status names the folder.
func (h *Handler) SetSecondBrain(service SecondBrainService, origin func(*http.Request) error) {
	if h != nil {
		h.secondBrain, h.secondBrainOrigin = service, origin
	}
}

const (
	// maxSecondBrainBodyBytes bounds every second-brain body but one.
	maxSecondBrainBodyBytes = 4 * 1024
	// maxSecondBrainItemsBodyBytes fits every item id a look keeps.
	maxSecondBrainItemsBodyBytes = 64 * 1024
	// maxSecondBrainCaptureBodyBytes fits 4,000 characters of any script, with
	// the JSON around them.
	maxSecondBrainCaptureBodyBytes = 24 * 1024
)

// secondBrainReady answers for an unavailable service or a foreign origin.
func (h *Handler) secondBrainReady(w http.ResponseWriter, r *http.Request) (string, bool) {
	if h == nil || h.secondBrain == nil || h.secondBrainOrigin == nil {
		orihttp.ServiceUnavailable(w, "Notes are unavailable")
		return "", false
	}
	if err := h.secondBrainOrigin(r); err != nil {
		orihttp.Forbidden(w, "This request did not come from Ori's own page")
		return "", false
	}
	return h.currentUserID(w, r)
}

// GetSecondBrain returns the connection, the detected vaults and the ask.
func (h *Handler) GetSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	status := h.secondBrain.Status
	if r.URL.Query().Get("view") == "connection" {
		status = h.secondBrain.ConnectionStatus
	}
	view, err := status(r.Context(), userID)
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"second_brain": view})
}

type secondBrainRequestOnly struct {
	RequestID string `json:"request_id"`
}

// PromptedSecondBrain records that the ask was shown.
func (h *Handler) PromptedSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainRequestOnly
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "request_id") {
		return
	}
	view, err := h.secondBrain.MarkPrompted(r.Context(), userID, strings.TrimSpace(req.RequestID))
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"second_brain": view})
}

type secondBrainAskRequest struct {
	Decision  string `json:"decision"`
	RequestID string `json:"request_id"`
}

// AskSecondBrain records Not now ("later") or I don't keep notes ("none").
func (h *Handler) AskSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainAskRequest
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "decision", "request_id") {
		return
	}
	view, err := h.secondBrain.DecideAsk(r.Context(), userID, strings.TrimSpace(req.Decision), strings.TrimSpace(req.RequestID))
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"second_brain": view})
}

type secondBrainFillInRequest struct {
	Decision  string `json:"decision"`
	RequestID string `json:"request_id"`
}

type secondBrainProjectRequest struct {
	Name      string `json:"name"`
	Answer    string `json:"answer"`
	RequestID string `json:"request_id"`
}

// ProjectSecondBrain handles POST …/second-brain/project: the drawer's answer to
// "What's the main thing you're working on right now?" becomes
// Projects/<name>/README.md. It names a project, never a folder: the body has a
// name and the user's own words, and the note's place is Ori's to choose.
func (h *Handler) ProjectSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainProjectRequest
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "name", "answer", "request_id") {
		return
	}
	note, err := h.secondBrain.WriteProject(r.Context(), userID, personalassistant.SecondBrainProjectInput{
		Name: req.Name, Answer: req.Answer, RequestID: strings.TrimSpace(req.RequestID),
	})
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"project": note})
}

// SkipProjectSecondBrain handles POST …/second-brain/project/skip: the drawer
// stops asking, and the Profile page's interview is untouched.
func (h *Handler) SkipProjectSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainRequestOnly
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "request_id") {
		return
	}
	view, err := h.secondBrain.SkipProject(r.Context(), userID, strings.TrimSpace(req.RequestID))
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"second_brain": view})
}

// DismissWeekSecondBrain handles POST …/second-brain/week/dismiss: the first-week
// recap row's one control. The row is shown once; this records that it was put
// away.
func (h *Handler) DismissWeekSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainRequestOnly
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "request_id") {
		return
	}
	view, err := h.secondBrain.DismissWeek(r.Context(), userID, strings.TrimSpace(req.RequestID))
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"second_brain": view})
}

// DismissNudgeSecondBrain handles POST …/second-brain/nudge/dismiss: the
// stale-notes nudge's "Not now". It stays away until the next finished look.
func (h *Handler) DismissNudgeSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainRequestOnly
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "request_id") {
		return
	}
	view, err := h.secondBrain.DismissNudge(r.Context(), userID, strings.TrimSpace(req.RequestID))
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"second_brain": view})
}

// FillInSecondBrain records the answer to the consent card: "allow" or "later".
func (h *Handler) FillInSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainFillInRequest
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "decision", "request_id") {
		return
	}
	view, err := h.secondBrain.FillInDecision(r.Context(), userID, strings.TrimSpace(req.Decision), strings.TrimSpace(req.RequestID))
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"second_brain": view})
}

type secondBrainConnectRequest struct {
	DetectedID     string `json:"detected_id"`
	SelectionToken string `json:"selection_token"`
	RequestID      string `json:"request_id"`
	Replace        bool   `json:"replace"`
}

// ConnectSecondBrain connects a detected vault or a picked folder and starts
// the first look.
func (h *Handler) ConnectSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainConnectRequest
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "detected_id", "selection_token", "request_id", "replace") {
		return
	}
	req.DetectedID, req.SelectionToken = strings.TrimSpace(req.DetectedID), strings.TrimSpace(req.SelectionToken)
	if (req.DetectedID == "") == (req.SelectionToken == "") {
		orihttp.BadRequest(w, "Choose one detected vault or one picked folder")
		return
	}
	view, err := h.secondBrain.Connect(r.Context(), userID, personalassistant.SecondBrainConnectInput{
		DetectedID: req.DetectedID, SelectionToken: req.SelectionToken, RequestID: strings.TrimSpace(req.RequestID), Replace: req.Replace,
	})
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"second_brain": view, "look_id": view.LookID})
}

type secondBrainCreateRequest struct {
	// SelectionToken names the parent the folder picker returned; Name is the
	// new folder's own name, one path segment the service validates. Without a
	// token the folder goes in the default place under its default name.
	SelectionToken string `json:"selection_token"`
	Name           string `json:"name"`
	RequestID      string `json:"request_id"`
	// Project is the setup turn's project answer, a closed object of its own:
	// name (one folder name) and answer (Issue 776 FR6). Absent means not
	// asked, unless project_skipped says the user skipped it.
	Project        json.RawMessage `json:"project"`
	ProjectSkipped bool            `json:"project_skipped,omitempty"`
}

type secondBrainCreateProject struct {
	Name   string `json:"name"`
	Answer string `json:"answer"`
}

// decodeCreateProject reads the optional project object, refusing any field
// but name and answer, so no path can ride along inside it.
func decodeCreateProject(raw json.RawMessage) (*personalassistant.SecondBrainCreateProject, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, true
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, false
	}
	for key := range fields {
		if key != "name" && key != "answer" {
			return nil, false
		}
	}
	var project secondBrainCreateProject
	if err := json.Unmarshal(raw, &project); err != nil {
		return nil, false
	}
	return &personalassistant.SecondBrainCreateProject{Name: strings.TrimSpace(project.Name), Answer: project.Answer}, true
}

// CreateSecondBrain sets up a second brain inside the picked parent or the
// default place, connects it as created by Ori, and starts the first look.
func (h *Handler) CreateSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainCreateRequest
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "selection_token", "name", "request_id", "project", "project_skipped") {
		return
	}
	project, ok := decodeCreateProject(req.Project)
	if !ok {
		orihttp.BadRequest(w, "project takes only a name and an answer")
		return
	}
	req.SelectionToken = strings.TrimSpace(req.SelectionToken)
	view, err := h.secondBrain.Create(r.Context(), userID, personalassistant.SecondBrainCreateInput{
		SelectionToken: req.SelectionToken, Name: strings.TrimSpace(req.Name), RequestID: strings.TrimSpace(req.RequestID),
		Project:        project,
		ProjectSkipped: req.ProjectSkipped && project == nil,
	})
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"second_brain": view, "look_id": view.LookID})
}

// RetrySecondBrainSetup handles POST …/second-brain/setup/retry: the notes-only
// retry after a Personal HQ build whose notes did not finish. It takes no
// folder: the operation's reviewed folder is the only one it can make, and it
// never rebuilds HQ, its schedule or the assistant.
func (h *Handler) RetrySecondBrainSetup(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req struct{}
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req) {
		return
	}
	result, err := h.secondBrain.RetrySetup(r.Context(), userID)
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"notes_setup": result})
}

type secondBrainCaptureRequest struct {
	Text      string  `json:"text"`
	RequestID string  `json:"request_id"`
	SourceRef *string `json:"source_ref,omitempty"`
}

// CaptureSecondBrain writes one note to Inbox in a second brain Ori set up,
// for the Notes station's capture box. The chat tool calls the service
// directly.
func (h *Handler) CaptureSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainCaptureRequest
	if !decodeClosedBody(w, r, maxSecondBrainCaptureBodyBytes, &req, "text", "request_id", "source_ref") {
		return
	}
	var ref string
	if req.SourceRef != nil {
		ref = *req.SourceRef
		if len(ref) != 64 {
			orihttp.BadRequest(w, "The notes connection reference is invalid")
			return
		}
	}
	view, err := h.secondBrain.CaptureForSource(r.Context(), userID, req.Text, strings.TrimSpace(req.RequestID), ref)
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"capture": view})
}

// UpdateCapture edits a selected Inbox capture, never creating a note.
func (h *Handler) UpdateCapture(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPut) {
		return
	}
	user, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var in personalassistant.CaptureEdit
	if !decodeClosedBody(w, r, maxSecondBrainCaptureBodyBytes, &in, "name", "source_ref", "revision", "text") {
		return
	}
	if err := h.secondBrain.UpdateCapture(r.Context(), user, in); err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"saved": true})
}

// DecideInbox accepts only reviewed identifiers, never client-chosen prose,
// title, state or execution parameters. As with capture the origin is guarded.
func (h *Handler) DecideInbox(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	user, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var in personalassistant.InboxDecision
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &in, "source_ref", "name", "action_id", "revision", "decision", "workspace_id") {
		return
	}
	item, err := h.secondBrain.DecideInbox(r.Context(), user, in)
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"suggestion": item})
}

// GetSecondBrainLook reports the current look.
func (h *Handler) GetSecondBrainLook(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	view, err := h.secondBrain.Look(r.Context(), userID)
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"look": view})
}

// LookSecondBrainAgain starts Look again.
func (h *Handler) LookSecondBrainAgain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainRequestOnly
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "request_id") {
		return
	}
	view, err := h.secondBrain.LookAgain(r.Context(), userID, strings.TrimSpace(req.RequestID))
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"look": view})
}

type secondBrainFollowUpsRequest struct {
	// Items is the string "suggested" or a list of item ids.
	Items     json.RawMessage `json:"items"`
	RequestID string          `json:"request_id"`
}

// AcceptSecondBrainFollowUps adds a look's items as HQ follow-ups.
func (h *Handler) AcceptSecondBrainFollowUps(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	lookID := strings.TrimSpace(r.PathValue("lookID"))
	if lookID == "" {
		orihttp.BadRequest(w, "Look id is required")
		return
	}
	var req secondBrainFollowUpsRequest
	if !decodeClosedBody(w, r, maxSecondBrainItemsBodyBytes, &req, "items", "request_id") {
		return
	}
	input := personalassistant.SecondBrainAcceptInput{RequestID: strings.TrimSpace(req.RequestID)}
	var word string
	if err := json.Unmarshal(req.Items, &word); err == nil {
		if word != "suggested" {
			orihttp.BadRequest(w, `Items must be "suggested" or a list of item ids`)
			return
		}
		input.Suggested = true
	} else if err := json.Unmarshal(req.Items, &input.ItemIDs); err != nil || len(input.ItemIDs) == 0 || len(input.ItemIDs) > secondbrain.MaxLookItems {
		orihttp.BadRequest(w, `Items must be "suggested" or a list of item ids`)
		return
	}
	view, err := h.secondBrain.AcceptFollowUps(r.Context(), userID, lookID, input)
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"follow_ups": view})
}

// DismissSecondBrainLook takes a finished result off Needs you.
func (h *Handler) DismissSecondBrainLook(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	lookID := strings.TrimSpace(r.PathValue("lookID"))
	if lookID == "" {
		orihttp.BadRequest(w, "Look id is required")
		return
	}
	var req secondBrainRequestOnly
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "request_id") {
		return
	}
	view, err := h.secondBrain.DismissLook(r.Context(), userID, lookID, strings.TrimSpace(req.RequestID))
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"look": view})
}

type secondBrainItemRequest struct {
	Action    string `json:"action"`
	RequestID string `json:"request_id"`
}

// ActOnSecondBrainItem makes one open item a follow-up, marks it done, or
// dismisses it until the next look. It never edits a note.
func (h *Handler) ActOnSecondBrainItem(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	lookID, itemID := strings.TrimSpace(r.PathValue("lookID")), strings.TrimSpace(r.PathValue("itemID"))
	if lookID == "" || itemID == "" {
		orihttp.BadRequest(w, "Look id and item id are required")
		return
	}
	var req secondBrainItemRequest
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "action", "request_id") {
		return
	}
	view, err := h.secondBrain.ActOnItem(r.Context(), userID, lookID, itemID, strings.TrimSpace(req.Action), strings.TrimSpace(req.RequestID))
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"look": view})
}

// GetSecondBrainInbox lists the notes directly under Inbox in a second brain Ori
// set up. It reads on request only.
func (h *Handler) GetSecondBrainInbox(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	view, err := h.secondBrain.Inbox(r.Context(), userID)
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"inbox": view})
}

type secondBrainOpenFolderRequest struct {
	RequestID string `json:"request_id"`
}

// OpenSecondBrainFolder opens the connected notes folder in the file manager
// (Issue 776 FR15). The body names nothing but the request: the folder is the
// one connected.
func (h *Handler) OpenSecondBrainFolder(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainOpenFolderRequest
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "request_id") {
		return
	}
	if err := h.secondBrain.OpenFolder(r.Context(), userID, strings.TrimSpace(req.RequestID)); err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"opened": true})
}

// BrowseSecondBrain lists immediate child names of one approved folder.
func (h *Handler) BrowseSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	if len(r.URL.RawQuery) > 8192 {
		orihttp.BadRequest(w, "That folder path is too long")
		return
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	ref, parts := query["ref"], query["part"]
	delete(query, "ref")
	delete(query, "part")
	if err != nil || len(ref) != 1 || len(query) != 0 {
		orihttp.BadRequest(w, "Choose a directory in your connected notes folder")
		return
	}
	view, err := h.secondBrain.Browse(r.Context(), userID, ref[0], parts)
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	orihttp.Success(w, map[string]any{"directory": view})
}

// GetSecondBrainPreview shows one note Ori wrote, inline (FR16). kind and name
// are checked before anything is read: name is one component, never a path.
func (h *Handler) GetSecondBrainPreview(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	kind, name := r.PathValue("kind"), r.PathValue("name")
	query, queryErr := url.ParseQuery(r.URL.RawQuery)
	ref := query["ref"]
	if _, err := secondbrain.PreviewRel(kind, name); err != nil || queryErr != nil ||
		(len(query) > 0 && (len(query) != 1 || len(ref) != 1 || len(ref[0]) != 64)) {
		orihttp.BadRequest(w, "Name one note: inbox, daily or project, and one file or folder name")
		return
	}
	view, err := h.secondBrain.Preview(r.Context(), userID, kind, name, ref...)
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	orihttp.Success(w, map[string]any{"preview": view})
}

// GetSecondBrainPeople lists People/*.md in a folder Ori set up (FR22).
func (h *Handler) GetSecondBrainPeople(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	view, err := h.secondBrain.People(r.Context(), userID)
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"people": view})
}

type secondBrainDisconnectRequest struct {
	RequestID string `json:"request_id"`
	IfVersion *int64 `json:"if_version"`
}

// DisconnectSecondBrain removes the connection; the follow-ups stay.
func (h *Handler) DisconnectSecondBrain(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, ok := h.secondBrainReady(w, r)
	if !ok {
		return
	}
	var req secondBrainDisconnectRequest
	if !decodeClosedBody(w, r, maxSecondBrainBodyBytes, &req, "request_id", "if_version") {
		return
	}
	if req.IfVersion == nil {
		orihttp.BadRequest(w, "if_version is required")
		return
	}
	view, err := h.secondBrain.Disconnect(r.Context(), userID, strings.TrimSpace(req.RequestID), *req.IfVersion)
	if err != nil {
		writeSecondBrainError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"second_brain": view})
}

func writeSecondBrainError(w http.ResponseWriter, err error) {
	var folderErr *personalassistant.SecondBrainFolderError
	var tooSoon *personalassistant.SecondBrainTooSoonError
	switch {
	case errors.As(err, &folderErr):
		_ = orihttp.RespondJSON(w, http.StatusBadRequest, map[string]any{"error": folderErr.Message, "repair": "choose_folder", "no_notes": folderErr.NoNotes})
	case errors.As(err, &tooSoon):
		seconds := int(math.Ceil(tooSoon.RetryAfter.Seconds()))
		w.Header().Set("Retry-After", strconv.Itoa(seconds))
		_ = orihttp.RespondJSON(w, http.StatusTooManyRequests, map[string]any{"error": "Ori looked a moment ago. Look again in a few minutes.", "retry_after_seconds": seconds})
	case errors.Is(err, secondbrain.ErrReplaceNeedsConfirm):
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"error": "Another notes folder is connected. Confirm to replace it.", "needs_confirm": true})
	case errors.Is(err, secondbrain.ErrRequestReused):
		orihttp.Conflict(w, "That request id was already used for something else")
	case errors.Is(err, personalassistant.ErrSecondBrainUnknownVault):
		orihttp.NotFound(w, "That vault is no longer in Obsidian's list. Choose it again")
	case errors.Is(err, personalassistant.ErrSecondBrainSelection):
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"error": "Ori no longer has that folder open. Pick it again", "needs_pick": true, "needs_pick_reason": personalassistant.FolderPickReason(err)})
	case errors.Is(err, secondbrain.ErrCaptureChanged):
		orihttp.Conflict(w, "This note changed or is no longer available. Reopen it to see the current version.")
	case errors.Is(err, secondbrain.ErrReviewConflict):
		orihttp.Conflict(w, "Could not confirm this decision. Reopen the note to check its current suggestion and workspace.")
	case errors.Is(err, personalassistant.ErrSecondBrainBrowseStale):
		orihttp.Conflict(w, "Your notes connection changed. Reopen the notebook")
	case errors.Is(err, personalassistant.ErrSecondBrainBrowseMissing):
		orihttp.NotFound(w, "That folder is no longer available")
	case errors.Is(err, personalassistant.ErrSecondBrainNotConnected):
		orihttp.Conflict(w, "No notes folder is connected")
	case errors.Is(err, secondbrain.ErrNotOwned):
		orihttp.Conflict(w, "Ori only writes notes to a notes folder it set up")
	case errors.Is(err, secondbrain.ErrCaptureSecretLike):
		orihttp.BadRequest(w, "That looks like a secret, so Ori did not save it")
	case errors.Is(err, secondbrain.ErrCaptureInvalid):
		orihttp.BadRequest(w, "A note is 1 to 4,000 characters")
	case errors.Is(err, secondbrain.ErrOutsideOwnedFolders), errors.Is(err, secondbrain.ErrUserModified),
		errors.Is(err, secondbrain.ErrNoteTooLarge), errors.Is(err, secondbrain.ErrNoteExists):
		orihttp.Conflict(w, "Ori could not write that note in your notes folder")
	case errors.Is(err, personalassistant.ErrSecondBrainAlreadyConnected):
		orihttp.Conflict(w, "A notes folder is already connected. Disconnect it before setting one up")
	case errors.Is(err, personalassistant.ErrSecondBrainLookNotFound):
		orihttp.NotFound(w, "That look is no longer here")
	case errors.Is(err, personalassistant.ErrSecondBrainItemNotFound):
		orihttp.NotFound(w, "That item is no longer here")
	case errors.Is(err, personalassistant.ErrSecondBrainNoteIsYours):
		orihttp.Forbidden(w, "That note is yours; open it in your editor.")
	case errors.Is(err, personalassistant.ErrSecondBrainNoteNotFound):
		orihttp.NotFound(w, "That note is no longer there")
	case errors.Is(err, personalassistant.ErrSecondBrainNoInbox):
		orihttp.NotFound(w, "Only notes Ori set up have an Inbox here")
	case errors.Is(err, personalassistant.ErrSecondBrainProjectName):
		orihttp.BadRequest(w, "Choose a simple project name, without slashes.")
	case errors.Is(err, personalassistant.ErrSecondBrainFillInNotAllowed):
		orihttp.Conflict(w, "Let Ori keep project notes in your notes folder first")
	case errors.Is(err, personalassistant.ErrSecondBrainSeededItem):
		orihttp.Conflict(w, "That item came from a follow-up you already have")
	case errors.Is(err, personalassistant.ErrSecondBrainNoSetup):
		orihttp.Conflict(w, "There is no notes setup to retry")
	case errors.Is(err, personalassistant.ErrValidation):
		orihttp.BadRequest(w, "The request is not valid")
	case errors.Is(err, personalassistant.ErrNeedsHQ):
		orihttp.Conflict(w, "Build Personal HQ before connecting your notes")
	case errors.Is(err, personalassistant.ErrRepairNeeded), errors.Is(err, personalassistant.ErrConflict), errors.Is(err, personalassistant.ErrNotFound):
		orihttp.Conflict(w, "The assistant relationship changed. Refresh and try again")
	default:
		orihttp.ServiceUnavailable(w, "Notes are temporarily unavailable")
	}
}
