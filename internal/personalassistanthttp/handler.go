// Package personalassistanthttp exposes the bounded user-scoped personal
// assistant read and mutation API.
package personalassistanthttp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/assistantsetup"
	"github.com/johnjallday/ori-agent/internal/backuprecovery"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const maxHireBodyBytes = 64 << 10

// StateReader is the read-only service contract used by the HTTP layer.
type StateReader interface {
	Get(ctx context.Context, userID string) (*personalassistant.Projection, error)
}

// HQSetupService is the sole consequential Personal HQ boundary used by this
// package. It is separate from HireService because the two consequences now
// happen at different times and under different confirmations.
type HQSetupService interface {
	Setup(ctx context.Context, userID string, request personalassistant.HQSetupRequest) (*personalassistant.HQSetupResult, error)
}

type hqSetupResumer interface {
	Resume(ctx context.Context, userID string) (*personalassistant.HQSetupResult, error)
}

type hqFolderReviewer interface {
	ReviewFolder(ctx context.Context, userID string) (*personalassistant.State, *personalhq.FolderConflict, error)
}

type hqFolderChanger interface {
	ChangeFolder(ctx context.Context, userID string, change personalassistant.HQFolderChange) (*personalassistant.HQSetupResult, error)
}

// HireService is the sole consequential hire boundary used by this package.
type HireService interface {
	Hire(ctx context.Context, userID string, request personalassistant.HireRequest) (*personalassistant.HireResult, error)
}

// RecoveryService reconnects a server-validated orphan identity. The request
// carries no profile, assistant, workspace, or instance ID.
type RecoveryService interface {
	Repair(ctx context.Context, userID string, ifVersion int64) (*personalassistant.State, error)
}

// AssignmentPreviewService persists deterministic first-assignment previews.
type AssignmentPreviewService interface {
	Current(ctx context.Context, userID string) (*personalassistant.AssignmentCurrentResult, error)
	Preview(ctx context.Context, userID string, ifVersion int64, input personalassistant.AssignmentInput) (*personalassistant.AssignmentPreviewResult, error)
	Apply(ctx context.Context, userID string, request personalassistant.AssignmentApplyRequest) (*personalassistant.AssignmentApplyResult, error)
}

// TodayReader builds the bounded server-owned Home projection.
type TodayReader interface {
	Get(ctx context.Context, userID string) (*personalassistant.TodayProjection, error)
}

// ContinuityService owns working-agreement and pause/resume writes.
type ContinuityService interface {
	UpdateWorkingAgreement(ctx context.Context, userID string, request personalassistant.WorkingAgreementUpdate) (*personalassistant.Projection, error)
	Pause(ctx context.Context, userID string, ifVersion int64) (*personalassistant.Projection, error)
	Resume(ctx context.Context, userID string, ifVersion int64) (*personalassistant.Projection, error)
}

type RenameService interface {
	Rename(ctx context.Context, userID, newName string, ifVersion int64) (*personalassistant.Projection, error)
}

type CapabilityReader interface {
	Get(ctx context.Context, userID string) (*personalassistant.CapabilityProjection, error)
}

// SpecialistOfferService records the post-hire domain offer's answer.
type SpecialistOfferService interface {
	Answer(ctx context.Context, userID string, request personalassistant.SpecialistOfferRequest) (*personalassistant.State, error)
}

// AssistantSetupService is the owner-scoped File Janitor setup coordinator.
// Owner identity is supplied separately by this HTTP handler and never appears
// in a request body.
type AssistantSetupService interface {
	Get(ctx context.Context, ownerUserID, selectedWorkspaceID string) (*assistantsetup.Projection, error)
	Accept(ctx context.Context, ownerUserID, proposalRevision, selectedWorkspaceID string) (*assistantsetup.Projection, bool, error)
	DeferRecommendation(ctx context.Context, ownerUserID, proposalRevision string) (*assistantsetup.Projection, error)
	DeferRun(ctx context.Context, ownerUserID, runID string, ifVersion int64) (*assistantsetup.Projection, error)
	ResumeRun(ctx context.Context, ownerUserID, runID string, ifVersion int64) (*assistantsetup.Projection, error)
	BeginFolderIntent(ctx context.Context, ownerUserID, runID string, ifVersion int64) (*assistantsetup.Projection, string, error)
	PrepareReview(ctx context.Context, ownerUserID, runID string, ifVersion int64, reviewRevision string) (*assistantsetup.Projection, error)
}

// Handler serves /api/personal-assistant.
type Handler struct {
	service                    StateReader
	hirer                      HireService
	recovery                   RecoveryService
	hqSetup                    HQSetupService
	assignments                AssignmentPreviewService
	today                      TodayReader
	firstLook                  FirstLookActioner
	hireLook                   HireLookActioner
	firstBatch                 FirstBatchActioner
	continuity                 ContinuityService
	renamer                    RenameService
	capabilities               CapabilityReader
	specialistOffers           SpecialistOfferService
	assistantSetup             AssistantSetupService
	savedAppSuggestions        SavedAppSuggestions
	janitorSuggestions         SavedAppSuggestions
	knowledgeReview            *personalassistant.KnowledgeLearningService
	knowledgeSources           KnowledgeSourceReader
	workspaces                 GlobalMemoryWorkspaces
	interviewOffer             InterviewOffer
	interview                  *personalassistant.KnowledgeInterviewService
	folderDigest               FolderDigestService
	secondBrain                SecondBrainService
	secondBrainOrigin          func(*http.Request) error
	setupLearning              SetupLearningService
	folderHomeProvider         FolderHomeProviderSetup
	folderProjectSelections    FolderProjectSelectionIssuer
	provider                   userprofile.UserProvider
	onFirstAssignmentCompleted func()
	onHired                    func()
	operations                 func() personalassistant.SourceAvailability
	defaultModel               DefaultModelWriter
	defaultModelProviders      agenthttp.ProviderAvailability
	defaultModelAgents         store.Store
}

// NewHandler constructs a personal-assistant HTTP handler.
func NewHandler(service StateReader, provider userprofile.UserProvider) *Handler {
	if provider == nil {
		provider = userprofile.LocalUserProvider{}
	}
	return &Handler{service: service, provider: provider}
}

// SetHireService adds the mutation boundary after its setup dependencies exist.
func (h *Handler) SetHireService(hirer HireService) {
	if h != nil {
		h.hirer = hirer
	}
}

// SetRecoveryService adds the explicit orphan-reconnection boundary.
func (h *Handler) SetRecoveryService(recovery RecoveryService) {
	if h != nil {
		h.recovery = recovery
	}
}

// SetHQSetupService adds the post-hire Personal HQ mutation boundary.
func (h *Handler) SetHQSetupService(hqSetup HQSetupService) {
	if h != nil {
		h.hqSetup = hqSetup
	}
}

// SetAssignmentService adds the first-value mutation boundary.
func (h *Handler) SetAssignmentService(assignments AssignmentPreviewService) {
	if h != nil {
		h.assignments = assignments
	}
}

// SetOnFirstAssignmentCompleted connects a successful, durable apply to the
// optional progression presentation without making progression part of the
// assignment transaction.
func (h *Handler) SetOnFirstAssignmentCompleted(fn func()) {
	if h != nil {
		h.onFirstAssignmentCompleted = fn
	}
}

// SetOnHired connects a durable hire to the progression presentation (Meet
// your assistant) without making progression part of the hire transaction. It
// is called once for the request that made the hire durable, never for a
// replay of a hire that already was, and once for a repair that leaves the
// relationship hired.
func (h *Handler) SetOnHired(fn func()) {
	if h != nil {
		h.onHired = fn
	}
}

// SetTodayService adds the read-only Home projection after canonical stores are wired.
func (h *Handler) SetTodayService(today TodayReader) {
	if h != nil {
		h.today = today
	}
}

func (h *Handler) SetContinuityService(service ContinuityService) {
	if h != nil {
		h.continuity = service
	}
}

func (h *Handler) SetRenameService(service RenameService) {
	if h != nil {
		h.renamer = service
	}
}

func (h *Handler) SetCapabilityService(service CapabilityReader) {
	if h != nil {
		h.capabilities = service
	}
}

func (h *Handler) SetSpecialistOfferService(service SpecialistOfferService) {
	if h != nil {
		h.specialistOffers = service
	}
}

func (h *Handler) SetAssistantSetupService(service AssistantSetupService) {
	if h != nil {
		h.assistantSetup = service
	}
}

// GetState handles GET /api/personal-assistant.
func (h *Handler) GetState(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	if h == nil || h.service == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant service is unavailable")
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	projection, err := h.service.Get(r.Context(), userID)
	if err != nil {
		orihttp.ServiceUnavailable(w, "personal assistant state is temporarily unavailable")
		return
	}
	personalassistant.RecordStateViewed(projection)
	if h.operations != nil && projection != nil &&
		(projection.State == personalassistant.APIStateActive || projection.State == personalassistant.APIStatePaused) {
		operations := h.operations()
		projection.Availability.Operations = &operations
	}
	orihttp.Success(w, map[string]any{"personal_assistant": projection})
}

// SetOperationsAvailability wires the host's answer to "can the assistant
// operate the app right now". The drawer already reads this status, so the
// answer costs no extra request. It reports a capability and grants nothing.
func (h *Handler) SetOperationsAvailability(fn func() personalassistant.SourceAvailability) {
	if h != nil {
		h.operations = fn
	}
}

// GetToday handles GET /api/personal-assistant/today.
func (h *Handler) GetToday(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	if h == nil || h.today == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant Today is unavailable")
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	projection, err := h.today.Get(r.Context(), userID)
	if err != nil {
		orihttp.ServiceUnavailable(w, "personal assistant Today is temporarily unavailable")
		return
	}
	orihttp.Success(w, map[string]any{"today": projection})
}

// GetReview reads decisions only for the current user's designated HQ.
func (h *Handler) GetReview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	reader, ok := h.today.(interface {
		Review(context.Context, string, string, bool) (*personalassistant.Review, error)
	})
	if !ok || h.provider == nil {
		orihttp.ServiceUnavailable(w, "Personal review is unavailable")
		return
	}
	user, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	review, err := reader.Review(r.Context(), user, query.Get("workspace_id"), query.Get("mode") == "cleanup")
	if err != nil {
		orihttp.Forbidden(w, "Open this review in your Personal HQ")
		return
	}
	if query.Has("open") {
		// Re-resolve on arrival, not when the originating list was painted.
		// Accept neither a path nor a destination ID from the browser.
		for _, d := range review.Rows {
			if d.Key != query.Get("open") || d.Revision != query.Get("revision") || d.ReadOnly {
				continue
			}
			params := url.Values{"from_review": {"1"}}
			switch d.Kind {
			case "ticket":
				if d.Waiting {
					if d.Question == "" {
						continue
					}
					params.Set("blocked_task", d.ID)
					params.Set("question_revision", d.Question)
				} else {
					params.Set("ticket", d.ID)
				}
			case "follow_up":
				params.Set("mode", "details")
				params.Set("follow_up", d.ID)
			case "filing":
				params.Set("panel", "file-janitor")
				params.Set("batch_id", d.ID)
			case "schedule":
				params.Set("review_schedule", d.ID)
			case "desktop":
				if len(query.Get("screenshots")) != 64 {
					continue
				}
				params.Set("review_desktop", d.ID)
				params.Set("screenshots", query.Get("screenshots"))
			default:
				continue
			}
			http.Redirect(w, r, "/workspaces/"+d.Slug+"?"+params.Encode(), http.StatusSeeOther)
			return
		}
		http.Error(w, "This decision changed or its source is unavailable. Close this tab to return to your review.", http.StatusConflict)
		return
	}
	orihttp.Success(w, review)
}

// ConfirmReminder is the direct HQ control, not a conversation command.
func (h *Handler) ConfirmReminder(w http.ResponseWriter, r *http.Request) {
	writer, ok := h.today.(interface {
		ConfirmReminder(context.Context, string, string, string, string, time.Time) error
	})
	if !ok || h.provider == nil {
		orihttp.ServiceUnavailable(w, "Personal review is unavailable")
		return
	}
	user, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	var req struct {
		HQ        string    `json:"hq"`
		Key       string    `json:"key"`
		Revision  string    `json:"revision"`
		Until     time.Time `json:"until"`
		Confirmed bool      `json:"confirmed"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if !req.Confirmed || req.Until.IsZero() || req.Key == "" || req.Revision == "" {
		orihttp.BadRequest(w, "Confirm a current reminder first")
		return
	}
	if err := writer.ConfirmReminder(r.Context(), user, req.HQ, req.Key, req.Revision, req.Until); err != nil {
		_ = orihttp.RespondError(w, http.StatusConflict, "Could not verify this reminder. Check the current follow-up.")
		return
	}
	orihttp.Success(w, map[string]bool{"saved": true})
}

// WorkspaceProtectionReader is one workspace's read-only Protection fact.
type WorkspaceProtectionReader interface {
	WorkspaceProtection(ctx context.Context, userID, workspaceID string) (*dailybrief.ProtectionFact, error)
}

// GetWorkspaceProtection serves the stored-only Protection fact for the
// workspace Command view. It performs no backup read and carries no path; a
// workspace with no adopted folder answers null.
func (h *Handler) GetWorkspaceProtection(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	var reader WorkspaceProtectionReader
	if h != nil {
		reader, _ = h.today.(WorkspaceProtectionReader)
	}
	if reader == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "Workspace protection is unavailable")
		return
	}
	workspaceID := strings.TrimSpace(r.PathValue("workspaceID"))
	if workspaceID == "" || len(workspaceID) > 128 {
		orihttp.BadRequest(w, "workspace id is required")
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	fact, err := reader.WorkspaceProtection(r.Context(), userID, workspaceID)
	if errors.Is(err, personalassistant.ErrProtectionWorkspaceNotFound) {
		orihttp.NotFound(w, "Workspace not found")
		return
	}
	if err != nil {
		orihttp.ServiceUnavailable(w, "Workspace protection is temporarily unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	orihttp.Success(w, map[string]any{"protection": fact})
}

// GetProtectionOptions serves the "Protect your folders" chooser its fixed
// provider options: build facts only, no drive, folder or OS query.
func (h *Handler) GetProtectionOptions(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	orihttp.Success(w, map[string]any{"protection_options": map[string]any{
		"time_machine": map[string]any{"platform_supported": backuprecovery.TimeMachinePlatformSupported()},
		"restic":       map[string]any{"platform_supported": true},
	}})
}

// BackupCoverageDecliner records "Not now" on Today's protection line.
type BackupCoverageDecliner interface {
	DeclineBackupCoverage(ctx context.Context, userID string) error
}

// DeclineBackupCoverage takes no request data: the decline's evidence is the
// server's own current coverage count, and it names no folder or path.
func (h *Handler) DeclineBackupCoverage(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	var decliner BackupCoverageDecliner
	if h != nil {
		decliner, _ = h.today.(BackupCoverageDecliner)
	}
	if decliner == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "The protection line is unavailable")
		return
	}
	if r.Body != nil {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32))
		if trimmed := strings.TrimSpace(string(body)); err != nil || trimmed != "" && trimmed != "{}" {
			orihttp.BadRequest(w, "Not now does not accept request data")
			return
		}
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	if err := decliner.DeclineBackupCoverage(r.Context(), userID); err != nil {
		orihttp.ServiceUnavailable(w, "The protection line could not be dismissed just now")
		return
	}
	orihttp.Success(w, map[string]any{"declined": true})
}

type hireRequest struct {
	RequestID   string                 `json:"request_id"`
	IfVersion   int64                  `json:"if_version"`
	DisplayName string                 `json:"display_name"`
	Appearance  *types.AgentAppearance `json:"appearance"`
	Mandate     string                 `json:"mandate"`
	FocusAreas  []string               `json:"focus_areas"`
	// Model is the model the hire preset chose. It is saved as Ori's Default
	// model before the assistant is provisioned; see applyHireModel.
	Model *hireModelRequest `json:"model,omitempty"`

	// Deprecated: a fresh hire collects no Daily Brief rhythm — the Map's HQ
	// build form owns it, where it can be written against a real workspace ID.
	// These fields are still decoded so a stale client's request is accepted and
	// ignored rather than rejected outright; the coordinator drops them.
	Timezone      string   `json:"timezone,omitempty"`
	ScheduleDays  []string `json:"schedule_days,omitempty"`
	ScheduleTime  string   `json:"schedule_time,omitempty"`
	NotifyOnReady bool     `json:"notify_on_ready,omitempty"`
}

// hireResponse reports the durable identity a hire produced. HQ and Daily Brief
// fields are omitted when empty: a fresh hire has neither, and claiming an empty
// HQ would be exactly the fabrication the needs_hq state exists to avoid.
type hireResponse struct {
	Status                 personalassistant.RelationshipStatus    `json:"status"`
	State                  personalassistant.APIState              `json:"state"`
	NextAction             string                                  `json:"next_action"`
	AssistantID            string                                  `json:"assistant_id"`
	DisplayName            string                                  `json:"display_name"`
	Appearance             *types.AgentAppearance                  `json:"appearance,omitempty"`
	HQWorkspaceID          string                                  `json:"hq_workspace_id,omitempty"`
	HQEntryAgentInstanceID string                                  `json:"hq_entry_agent_instance_id,omitempty"`
	GlobalAgentProfileName string                                  `json:"global_agent_profile_name"`
	StateVersion           int64                                   `json:"state_version"`
	FirstAssignmentStatus  personalassistant.FirstAssignmentStatus `json:"first_assignment_status"`
	SpecialistSlug         string                                  `json:"specialist_slug,omitempty"`
	HiredAt                *time.Time                              `json:"hired_at,omitempty"`
	DailyBrief             *dailybrief.Config                      `json:"daily_brief,omitempty"`
	Resumed                bool                                    `json:"resumed"`
	// DefaultModel is Settings → Default model after a hire: the model the
	// assistant now thinks with. Only the hire response carries it.
	DefaultModel *defaultModelResponse `json:"default_model,omitempty"`
}

type hireErrorResponse struct {
	Error         string                       `json:"error"`
	Code          string                       `json:"code"`
	Retryable     bool                         `json:"retryable"`
	RepairStep    personalassistant.RepairStep `json:"repair_step,omitempty"`
	DurableResult *hireResponse                `json:"durable_result,omitempty"`
}

// Hire handles POST /api/personal-assistant/hire.
func (h *Handler) Hire(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h == nil || h.hirer == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant hire service is unavailable")
		return
	}
	var body hireRequest
	if err := decodeBoundedRequest(w, r, &body); err != nil {
		writeHireError(w, http.StatusBadRequest, "invalid_hire_request", "The hire request is invalid.", false, nil)
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	if !h.applyHireModel(w, r, userID, body) {
		return
	}
	result, err := h.hirer.Hire(r.Context(), userID, personalassistant.HireRequest{
		RequestID: body.RequestID, IfVersion: body.IfVersion,
		DisplayName: body.DisplayName, Appearance: body.Appearance,
		Mandate: body.Mandate, FocusAreas: body.FocusAreas,
		Timezone: body.Timezone, ScheduleDays: body.ScheduleDays,
		ScheduleTime: body.ScheduleTime, NotifyOnReady: body.NotifyOnReady,
	})
	if err != nil {
		switch {
		case errors.Is(err, personalassistant.ErrValidation):
			writeHireError(w, http.StatusBadRequest, "invalid_hire_request", "Check the assistant name, working agreement, and appearance.", false, nil)
		case errors.Is(err, personalassistant.ErrConflict), errors.Is(err, personalhq.ErrAssistantNameConflict):
			writeHireError(w, http.StatusConflict, "hire_conflict", "This hire conflicts with the current assistant relationship. Refresh and try again.", false, nil)
		default:
			var partial *personalassistant.PartialHireError
			if errors.As(err, &partial) {
				writeHireError(w, http.StatusServiceUnavailable, "hire_partial", "Part of the hire is already saved. Retry to finish setup.", true, partial)
				return
			}
			writeHireError(w, http.StatusServiceUnavailable, "hire_unavailable", "Personal assistant hiring is temporarily unavailable. Retry this same request.", true, nil)
		}
		return
	}
	if result.NewlyHired && h.onHired != nil {
		h.onHired()
	}
	response := responseFromResult(result)
	if response != nil {
		response.DefaultModel = h.currentDefaultModel()
	}
	if result.Resumed {
		orihttp.Success(w, map[string]any{"personal_assistant": response})
		return
	}
	orihttp.Created(w, map[string]any{"personal_assistant": response})
}

// hireModelRequest is the Default model the hire preset chose: the same three
// values a Settings → Default model save sends.
type hireModelRequest struct {
	Provider        string `json:"provider"`
	Model           string `json:"model"`
	ReasoningEffort string `json:"reasoning_effort,omitempty"`
}

type defaultModelResponse struct {
	Provider        string `json:"provider"`
	Model           string `json:"model"`
	ReasoningEffort string `json:"reasoning_effort"`
}

// DefaultModelWriter is the slice of the configuration manager the hire needs
// to save and report Settings → Default model. *config.Manager satisfies it.
type DefaultModelWriter interface {
	agenthttp.SystemModelWriter
	IsSystemModelConfigured() bool
	GetSystemReasoningEffort() string
}

// SetDefaultModelWriter wires the settings the Default model lives in, the
// provider registry that vets a chosen provider, and the agent store whose
// built-in assistant follows the Default model. Without a writer, a hire
// neither saves nor requires a model, as before the hire carried one.
func (h *Handler) SetDefaultModelWriter(writer DefaultModelWriter, providers agenthttp.ProviderAvailability, agents store.Store) {
	if h != nil {
		h.defaultModel = writer
		h.defaultModelProviders = providers
		h.defaultModelAgents = agents
	}
}

// applyHireModel saves the model the hire preset chose as Ori's Default model
// before the assistant is provisioned (PRD FR9). It writes the refusal and
// returns false when the hire must not go ahead.
//
// The preset enforces decision 1A: it will not send a hire without a model. The
// server does not, so a client that sends no model still hires.
//
//   - A request whose id is not the relationship's stored hire is a new hire:
//     a model it carries is saved, and a request with none hires on the
//     Default model in place, if any.
//   - A replay of the stored hire only fills in a missing Default model. The
//     first attempt already saved its choice, and a model changed in Settings
//     since then must survive the replay. A replay with no model (the preset's
//     resume view) finishes the hire it started.
//   - A request that conflicts with a different stored hire changes nothing
//     here; the hirer refuses it.
func (h *Handler) applyHireModel(w http.ResponseWriter, r *http.Request, userID string, body hireRequest) bool {
	if h.defaultModel == nil {
		return true
	}
	stored := ""
	if h.service != nil {
		projection, err := h.service.Get(r.Context(), userID)
		if err != nil {
			writeHireError(w, http.StatusServiceUnavailable, "hire_unavailable", "Personal assistant hiring is temporarily unavailable. Retry this same request.", true, nil)
			return false
		}
		if projection != nil {
			stored = strings.TrimSpace(projection.HireRequestID)
		}
	}
	switch requestID := strings.TrimSpace(body.RequestID); {
	case stored != "" && stored != requestID:
		return true
	case stored != "":
		if body.Model == nil || h.defaultModel.IsSystemModelConfigured() {
			return true
		}
	case body.Model == nil:
		// A request that names no model hires on whatever Default model is in
		// place, or on none: the legacy no-model hire, which Home's Choose a
		// model action covers. The preset is where a person must choose; it
		// keeps Hire assistant disabled until they have, so a new user cannot
		// finish without a model, while older API clients keep working.
		return true
	}
	err := agenthttp.ApplySystemModel(h.defaultModel, h.defaultModelProviders, h.defaultModelAgents,
		body.Model.Provider, body.Model.Model, body.Model.ReasoningEffort)
	if err == nil {
		return true
	}
	var unavailable *agenthttp.UnavailableProviderError
	var saveFailure *agenthttp.SystemModelSaveError
	switch {
	case errors.Is(err, agenthttp.ErrSystemModelIncomplete):
		writeHireError(w, http.StatusBadRequest, "model_required", hireModelRequiredMessage, false, nil)
	case errors.As(err, &unavailable):
		writeHireError(w, http.StatusBadRequest, "invalid_model",
			unavailable.Provider+" is not available on this server. Choose another provider, or add its API key.", false, nil)
	case errors.As(err, &saveFailure):
		writeHireError(w, http.StatusServiceUnavailable, "model_save_failed",
			"Ori could not save the Default model, so nothing was hired. Retry this same request.", true, nil)
	default:
		writeHireError(w, http.StatusBadRequest, "invalid_model",
			"Ori cannot use that model: "+err.Error()+".", false, nil)
	}
	return false
}

const hireModelRequiredMessage = "Choose the model your assistant thinks with."

func (h *Handler) currentDefaultModel() *defaultModelResponse {
	if h.defaultModel == nil || !h.defaultModel.IsSystemModelConfigured() {
		return nil
	}
	provider, model := h.defaultModel.GetSystemModel()
	out := &defaultModelResponse{Provider: provider, Model: model}
	if strings.EqualFold(provider, "codex") {
		out.ReasoningEffort = h.defaultModel.GetSystemReasoningEffort()
	}
	return out
}

type recoveryRequest struct {
	IfVersion *int64 `json:"if_version"`
}

type recoveryErrorResponse struct {
	Error string `json:"error"`
	Code  string `json:"code"`
}

// Repair reconnects one independently validated orphan profile/HQ identity.
// Identity fields are intentionally absent from recoveryRequest: the server
// re-runs the complete inspection immediately before inserting the missing row.
func (h *Handler) Repair(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h == nil || h.recovery == nil || h.service == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant recovery is unavailable")
		return
	}
	var body recoveryRequest
	if err := decodeBoundedRequest(w, r, &body); err != nil || body.IfVersion == nil {
		writeRecoveryError(w, http.StatusBadRequest, "invalid_recovery_request",
			"The recovery request is invalid.")
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	repaired, err := h.recovery.Repair(r.Context(), userID, *body.IfVersion)
	if err != nil {
		switch {
		case errors.Is(err, personalassistant.ErrValidation):
			writeRecoveryError(w, http.StatusBadRequest, "invalid_recovery_request",
				"The recovery request is invalid.")
		case errors.Is(err, personalassistant.ErrNotFound):
			writeRecoveryError(w, http.StatusConflict, "recovery_not_available",
				"No existing assistant relationship can be safely recovered.")
		case errors.Is(err, personalassistant.ErrConflict):
			writeRecoveryError(w, http.StatusConflict, "recovery_conflict",
				"The assistant relationship changed. Refresh before trying again.")
		case errors.Is(err, personalassistant.ErrRepairNeeded):
			writeRecoveryError(w, http.StatusConflict, "recovery_blocked",
				"Existing assistant records do not agree, so nothing was reconnected.")
		default:
			orihttp.ServiceUnavailable(w, "personal assistant recovery is temporarily unavailable")
		}
		return
	}
	if repaired != nil && repaired.Status.HasOwnedProfile() && h.onHired != nil {
		h.onHired()
	}
	projection, err := h.service.Get(r.Context(), userID)
	if err != nil {
		orihttp.ServiceUnavailable(w, "personal assistant recovery was saved; reload to verify it")
		return
	}
	orihttp.Success(w, map[string]any{"personal_assistant": projection})
}

func writeRecoveryError(w http.ResponseWriter, status int, code, message string) {
	_ = orihttp.RespondJSON(w, status, recoveryErrorResponse{Error: message, Code: code})
}

// hqSetupRequest is the bounded Build My HQ submission.
//
// Note what it cannot say: there is no assistant, profile, workspace, or
// instance field. Those come from the server's own relationship record, so a
// client cannot aim this operation at records it does not own.
type hqSetupRequest struct {
	Mode      string `json:"mode,omitempty"`
	RequestID string `json:"request_id"`
	IfVersion int64  `json:"if_version"`

	Name                    string   `json:"name"`
	Timezone                string   `json:"timezone"`
	ScheduleDays            []string `json:"schedule_days"`
	ScheduleTime            string   `json:"schedule_time"`
	ScheduleEnabled         *bool    `json:"schedule_enabled,omitempty"`
	Scope                   string   `json:"scope"`
	SelectedWorkspaceIDs    []string `json:"selected_workspace_ids"`
	IncludeFutureWorkspaces bool     `json:"include_future_workspaces"`
	NotifyOnReady           bool     `json:"notify_on_ready"`
	// Notes is the reviewed notes choice; absent (every older client) means no
	// notes are authorized. A folder is named by the review witness or a
	// picker selection token, never by a raw path the server trusts.
	Notes *hqSetupNotesRequest `json:"notes,omitempty"`
}

type hqSetupNotesRequest struct {
	Include        bool   `json:"include"`
	Witness        string `json:"witness,omitempty"`
	SelectionToken string `json:"selection_token,omitempty"`
	Name           string `json:"name,omitempty"`
}

type hqSetupErrorResponse struct {
	Error          string                       `json:"error"`
	Code           string                       `json:"code"`
	Retryable      bool                         `json:"retryable"`
	RepairStep     personalassistant.RepairStep `json:"repair_step,omitempty"`
	DurableResult  *hireResponse                `json:"durable_result,omitempty"`
	FolderConflict *hqFolderConflictReview      `json:"folder_conflict,omitempty"`
}

type hqFolderConflictReview struct {
	personalhq.FolderConflict
	RequestID string `json:"request_id,omitempty"`
	IfVersion int64  `json:"if_version,omitempty"`
	Review    string `json:"review,omitempty"`
}

// SetupHQ handles POST /api/personal-assistant/hq: the one confirmed
// consequence of the guided Map walkthrough.
func (h *Handler) SetupHQ(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h == nil || h.hqSetup == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant hq setup is unavailable")
		return
	}
	var body hqSetupRequest
	if err := decodeBoundedRequest(w, r, &body); err != nil {
		writeHQSetupError(w, http.StatusBadRequest, "invalid_hq_setup_request",
			"The Personal HQ request is invalid.", false, nil)
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}

	var result *personalassistant.HQSetupResult
	var err error
	resumeMode := body.Mode == "resume"
	if resumeMode {
		resumer, ok := h.hqSetup.(hqSetupResumer)
		if !ok {
			orihttp.ServiceUnavailable(w, "Personal HQ recovery is temporarily unavailable.")
			return
		}
		result, err = resumer.Resume(r.Context(), userID)
	} else if body.Mode != "" {
		writeHQSetupError(w, http.StatusBadRequest, "invalid_hq_setup_request",
			"The Personal HQ recovery request is invalid.", false, nil)
		return
	} else {
		result, err = h.hqSetup.Setup(r.Context(), userID, personalassistant.HQSetupRequest{
			RequestID: body.RequestID, IfVersion: body.IfVersion,
			HQName: body.Name, Timezone: body.Timezone,
			ScheduleDays: body.ScheduleDays, ScheduleTime: body.ScheduleTime,
			ScheduleEnabled: body.ScheduleEnabled,
			Scope:           body.Scope, SelectedIDs: body.SelectedWorkspaceIDs,
			IncludeFuture: body.IncludeFutureWorkspaces, NotifyOnReady: body.NotifyOnReady,
			Notes: body.Notes.choice(),
		})
	}
	h.respondHQSetup(w, r, userID, result, err, resumeMode)
}

// ReviewHQFolder reports a fresh, read-only conflict for a durable paused HQ
// setup. A reload does not need to retry creation or recover a browser draft.
func (h *Handler) ReviewHQFolder(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	if h == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "Personal HQ recovery is temporarily unavailable.")
		return
	}
	reviewer, ok := h.hqSetup.(hqFolderReviewer)
	if !ok {
		orihttp.ServiceUnavailable(w, "Personal HQ recovery is temporarily unavailable.")
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	state, conflict, err := reviewer.ReviewFolder(r.Context(), userID)
	if errors.Is(err, personalassistant.ErrHQFolderDirectoryChanged) {
		writeHQSetupError(w, http.StatusConflict, "hq_folder_directory_changed", "Restore the workspace directory you reviewed before resuming setup.", true, nil)
		return
	}
	if err != nil {
		orihttp.ServiceUnavailable(w, "Personal HQ folder review is temporarily unavailable.")
		return
	}
	orihttp.Success(w, map[string]any{"folder_conflict": projectHQFolderReview(state, conflict)})
}

// ChangeHQFolder handles POST /api/personal-assistant/hq/folder. Its request
// shape does not accept any field from a build or a plain resume.
func (h *Handler) ChangeHQFolder(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "Personal HQ recovery is temporarily unavailable.")
		return
	}
	changer, ok := h.hqSetup.(hqFolderChanger)
	if !ok {
		orihttp.ServiceUnavailable(w, "Personal HQ recovery is temporarily unavailable.")
		return
	}
	var body personalassistant.HQFolderChange
	if err := decodeBoundedRequest(w, r, &body); err != nil {
		writeHQSetupError(w, http.StatusBadRequest, "invalid_hq_folder_change", "Confirm the suggested workspace folder only.", false, nil)
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	result, err := changer.ChangeFolder(r.Context(), userID, body)
	if errors.Is(err, personalassistant.ErrValidation) {
		writeHQSetupError(w, http.StatusBadRequest, "invalid_hq_folder_change", "Confirm the suggested workspace folder only.", false, nil)
		return
	}
	h.respondHQSetup(w, r, userID, result, err, false)
}

func (h *Handler) respondHQSetup(w http.ResponseWriter, r *http.Request, userID string, result *personalassistant.HQSetupResult, err error, resumeMode bool) {
	if err != nil {
		if writeHQNotesError(w, err) {
			return
		}
		var partial *personalassistant.PartialHQSetupError
		if errors.As(err, &partial) && writeHQFolderConflict(w, partial) {
			return
		}
		if partial != nil && (errors.Is(err, personalassistant.ErrConflict) || errors.Is(err, personalassistant.ErrRepairNeeded) || errors.Is(err, personalhq.ErrAssistantNameConflict)) {
			writeHQSetupError(w, http.StatusConflict, "hq_setup_resume_blocked",
				"Your saved Personal HQ setup cannot continue safely. Existing workspace data was left unchanged. Contact your Ori administrator before starting another HQ build.", false, nil)
			return
		}
		switch {
		case errors.Is(err, personalassistant.ErrHQFolderAvailable):
			writeHQSetupError(w, http.StatusConflict, "hq_folder_available", "The saved folder name is available again. Resume setup to use it.", true, nil)
		case errors.Is(err, personalassistant.ErrHQFolderDirectoryChanged):
			writeHQSetupError(w, http.StatusConflict, "hq_folder_directory_changed", "Restore the workspace directory you reviewed before resuming setup.", true, partial)
		case errors.Is(err, personalassistant.ErrValidation):
			writeHQSetupError(w, http.StatusBadRequest, "invalid_hq_setup_request",
				"Check the Personal HQ name and the daily rhythm.", false, nil)
		case resumeMode && errors.Is(err, personalassistant.ErrNotFound):
			writeHQSetupError(w, http.StatusConflict, "hq_setup_resume_blocked",
				"There is no saved Personal HQ setup to resume. Existing workspace data was left unchanged. Contact your Ori administrator before starting another HQ build.", false, nil)
		case errors.Is(err, personalassistant.ErrConflict), errors.Is(err, personalhq.ErrAssistantNameConflict):
			if resumeMode {
				writeHQSetupError(w, http.StatusConflict, "hq_setup_resume_blocked",
					"This confirmed setup is no longer available to resume. Existing workspace data was left unchanged. Contact your Ori administrator before starting another HQ build.", false, nil)
				return
			}
			writeHQSetupError(w, http.StatusConflict, "hq_setup_conflict",
				"This request conflicts with your current Personal HQ setup. Refresh and try again.", false, nil)
		case errors.Is(err, personalassistant.ErrRepairNeeded):
			if resumeMode {
				writeHQSetupError(w, http.StatusConflict, "hq_setup_resume_blocked",
					"Your saved Personal HQ setup cannot be resumed safely. Existing workspace data was left unchanged. Contact your Ori administrator before starting another HQ build.", false, nil)
			} else {
				writeHQSetupError(w, http.StatusConflict, "hq_setup_repair_needed",
					"Your Personal HQ setup needs repair before it can continue.", false, nil)
			}
		default:
			if errors.As(err, &partial) {
				// Durable partial: some canonical records exist. Retrying the SAME
				// request finishes it, so this must never read as "start over".
				writeHQSetupError(w, http.StatusServiceUnavailable, "hq_setup_partial",
					"Part of your Personal HQ is already saved. Retry to finish setup.", true, partial)
				return
			}
			writeHQSetupError(w, http.StatusServiceUnavailable, "hq_setup_unavailable",
				"Building Personal HQ is temporarily unavailable. Retry this same request.", true, nil)
		}
		return
	}

	// The interview is an optional, idempotent offer after canonical HQ
	// activation. An unavailable review sidecar must never roll back or conceal
	// a successfully built HQ; subsequent offers may safely retry.
	if h.interviewOffer != nil {
		_, _ = h.interviewOffer.Offer(r.Context(), userID)
	}
	if h.savedAppSuggestions != nil {
		// HQ activation may follow a previously saved observation. Reconcile
		// that existing evidence without rescanning; a source gap or full
		// queue cannot roll back successful HQ creation.
		checkCtx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		_, _ = h.savedAppSuggestions.Check(checkCtx, userID)
		cancel()
	}
	response := responseFromResult(&personalassistant.HireResult{
		State: result.State, BriefConfig: result.BriefConfig, Resumed: result.Resumed,
	})
	payload := map[string]any{"personal_assistant": response}
	if result.Notes != nil {
		// The notes half, independent of HQ: HQ is active whatever this says.
		payload["notes_setup"] = result.Notes
	}
	if result.Resumed {
		orihttp.Success(w, payload)
		return
	}
	orihttp.Created(w, payload)
}

func (n *hqSetupNotesRequest) choice() *personalassistant.HQNotesChoice {
	if n == nil {
		return nil
	}
	return &personalassistant.HQNotesChoice{
		Include: n.Include, Witness: n.Witness, SelectionToken: n.SelectionToken, Name: n.Name,
	}
}

// writeHQNotesError answers a refusal about the reviewed notes, which happens
// before any HQ effect. It reports whether it wrote a response.
func writeHQNotesError(w http.ResponseWriter, err error) bool {
	var folder *personalassistant.SecondBrainFolderError
	switch {
	case errors.Is(err, personalassistant.ErrSecondBrainDestinationChanged):
		writeHQSetupError(w, http.StatusConflict, "notes_destination_changed",
			"Where your notes would go has changed since you reviewed it. Review the new location, then build again. Nothing was created.", false, nil)
	case errors.Is(err, personalassistant.ErrSecondBrainSelection):
		writeHQSetupError(w, http.StatusConflict, "notes_selection_unavailable",
			"The notes location you chose is no longer available. Choose it again, then build. Nothing was created.", false, nil)
	case errors.As(err, &folder):
		writeHQSetupError(w, http.StatusBadRequest, "notes_folder_invalid", folder.Message, false, nil)
	case errors.Is(err, personalassistant.ErrSecondBrainUnavailable):
		writeHQSetupError(w, http.StatusServiceUnavailable, "notes_unavailable",
			"Notes can't be set up right now. Build without notes, or try again. Nothing was created.", true, nil)
	default:
		return false
	}
	return true
}

func writeHQFolderConflict(w http.ResponseWriter, partial *personalassistant.PartialHQSetupError) bool {
	var conflict *personalhq.FolderConflict
	if partial.Step != personalassistant.RepairHQCreation || !errors.As(partial.Err, &conflict) {
		return false
	}
	review := projectHQFolderReview(partial.State, conflict)
	if review == nil {
		return false
	}
	message := "That workspace folder name is already in use. Existing folders were left untouched. Free the name, then resume setup."
	if review.Review != "" {
		message = "That workspace folder name is already in use. Existing folders were left untouched. Confirm the suggested folder or free the saved name and resume."
	}
	_ = orihttp.RespondJSON(w, http.StatusConflict, hqSetupErrorResponse{
		Error: message, Code: "hq_folder_conflict", Retryable: true, RepairStep: partial.Step,
		DurableResult:  responseFromResult(&personalassistant.HireResult{State: partial.State, Resumed: true}),
		FolderConflict: review,
	})
	return true
}

func projectHQFolderReview(state *personalassistant.State, conflict *personalhq.FolderConflict) *hqFolderConflictReview {
	if state == nil || state.Status != personalassistant.StatusProvisioningHQ ||
		state.HQWorkspaceID != "" || state.HQEntryAgentInstanceID != "" ||
		conflict == nil || !workspace.IsCanonicalWorkspaceSlug(conflict.RequestedSlug) {
		return nil
	}
	safe := *conflict
	if !workspace.IsCanonicalWorkspaceSlug(safe.SuggestedSlug) || safe.SuggestedSlug == safe.RequestedSlug || workspace.IsReservedTopLevelSlug(safe.SuggestedSlug) {
		safe.SuggestedSlug = ""
	}
	review := &hqFolderConflictReview{FolderConflict: safe}
	if safe.SuggestedSlug != "" && safe.RootWitness != "" && state.LastHQRequestID != "" && state.StateVersion > 0 {
		review.RequestID, review.IfVersion, review.Review = state.LastHQRequestID, state.StateVersion, safe.RootWitness
	}
	return review
}

func writeHQSetupError(
	w http.ResponseWriter, status int, code, message string,
	retryable bool, partial *personalassistant.PartialHQSetupError,
) {
	response := hqSetupErrorResponse{Error: message, Code: code, Retryable: retryable}
	if partial != nil {
		response.RepairStep = partial.Step
		response.DurableResult = responseFromResult(
			&personalassistant.HireResult{State: partial.State, Resumed: true})
	}
	_ = orihttp.RespondJSON(w, status, response)
}

type assignmentPreviewRequest struct {
	IfVersion int64                                  `json:"if_version"`
	Rows      []personalassistant.AssignmentInputRow `json:"rows"`
}

type assignmentConflictResponse struct {
	Error        string                               `json:"error"`
	Code         string                               `json:"code"`
	StateVersion int64                                `json:"state_version,omitempty"`
	Preview      *personalassistant.AssignmentPreview `json:"current_preview,omitempty"`
}

// GetFirstAssignment returns restart-safe current preview/apply state.
func (h *Handler) GetFirstAssignment(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	if h == nil || h.assignments == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant assignment service is unavailable")
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	result, err := h.assignments.Current(r.Context(), userID)
	if errors.Is(err, personalassistant.ErrNotFound) {
		_ = orihttp.RespondJSON(w, http.StatusConflict, assignmentConflictResponse{
			Error: "An active assistant relationship is required.", Code: "assignment_conflict",
		})
		return
	}
	if err != nil {
		orihttp.ServiceUnavailable(w, "first-assignment state is temporarily unavailable")
		return
	}
	orihttp.Success(w, map[string]any{"first_assignment": result})
}

// PreviewFirstAssignment handles
// POST /api/personal-assistant/first-assignment/preview.
func (h *Handler) PreviewFirstAssignment(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h == nil || h.assignments == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant assignment service is unavailable")
		return
	}
	var body assignmentPreviewRequest
	if err := decodeBoundedRequest(w, r, &body); err != nil {
		_ = orihttp.RespondJSON(w, http.StatusBadRequest, assignmentConflictResponse{
			Error: "The first-assignment preview request is invalid.", Code: "invalid_assignment",
		})
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	result, err := h.assignments.Preview(r.Context(), userID, body.IfVersion, personalassistant.AssignmentInput{Rows: body.Rows})
	if err != nil {
		if errors.Is(err, personalassistant.ErrValidation) {
			_ = orihttp.RespondJSON(w, http.StatusBadRequest, assignmentConflictResponse{
				Error: "Check each assignment row and try again.", Code: "invalid_assignment",
			})
			return
		}
		var conflict *personalassistant.AssignmentPreviewConflictError
		if errors.As(err, &conflict) || errors.Is(err, personalassistant.ErrConflict) || errors.Is(err, personalassistant.ErrNotFound) {
			response := assignmentConflictResponse{
				Error: "The assistant relationship or preview changed. Refresh before continuing.",
				Code:  "assignment_conflict",
			}
			if conflict != nil {
				response.StateVersion = conflict.StateVersion
				response.Preview = conflict.Preview
			}
			_ = orihttp.RespondJSON(w, http.StatusConflict, response)
			return
		}
		orihttp.ServiceUnavailable(w, "first-assignment preview is temporarily unavailable")
		return
	}
	orihttp.Success(w, map[string]any{"first_assignment": result})
}

type assignmentPartialResponse struct {
	Error           string                                   `json:"error"`
	Code            string                                   `json:"code"`
	FirstAssignment *personalassistant.AssignmentApplyResult `json:"first_assignment,omitempty"`
}

// ApplyFirstAssignment handles
// POST /api/personal-assistant/first-assignment/apply.
func (h *Handler) ApplyFirstAssignment(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h == nil || h.assignments == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant assignment service is unavailable")
		return
	}
	var body personalassistant.AssignmentApplyRequest
	if err := decodeBoundedRequest(w, r, &body); err != nil {
		_ = orihttp.RespondJSON(w, http.StatusBadRequest, assignmentPartialResponse{
			Error: "The first-assignment apply request is invalid.", Code: "invalid_assignment_apply",
		})
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	result, err := h.assignments.Apply(r.Context(), userID, body)
	if err != nil {
		if errors.Is(err, personalassistant.ErrValidation) {
			_ = orihttp.RespondJSON(w, http.StatusBadRequest, assignmentPartialResponse{
				Error: "The first-assignment apply request is invalid.", Code: "invalid_assignment_apply",
			})
			return
		}
		var partial *personalassistant.PartialAssignmentError
		if errors.As(err, &partial) {
			_ = orihttp.RespondJSON(w, http.StatusServiceUnavailable, assignmentPartialResponse{
				Error: "Some first-assignment records were saved. Retry to continue safely.",
				Code:  "assignment_partial", FirstAssignment: partial.Result,
			})
			return
		}
		var conflict *personalassistant.AssignmentPreviewConflictError
		if errors.As(err, &conflict) || errors.Is(err, personalassistant.ErrConflict) || errors.Is(err, personalassistant.ErrNotFound) {
			response := assignmentConflictResponse{
				Error: "The assistant relationship or preview changed. Refresh before continuing.",
				Code:  "assignment_conflict",
			}
			if conflict != nil {
				response.StateVersion = conflict.StateVersion
				response.Preview = conflict.Preview
			}
			_ = orihttp.RespondJSON(w, http.StatusConflict, response)
			return
		}
		orihttp.ServiceUnavailable(w, "first-assignment apply is temporarily unavailable")
		return
	}
	if result != nil && result.Status == personalassistant.AssignmentCompleted && h.onFirstAssignmentCompleted != nil {
		h.onFirstAssignmentCompleted()
	}
	orihttp.Success(w, map[string]any{"first_assignment": result})
}

type workingAgreementRequest struct {
	IfVersion               int64             `json:"if_version"`
	IfConfigRevision        int               `json:"if_config_revision,omitempty"`
	Mandate                 *string           `json:"mandate,omitempty"`
	FocusAreas              *[]string         `json:"focus_areas,omitempty"`
	Timezone                *string           `json:"timezone,omitempty"`
	ScheduleDays            *[]string         `json:"schedule_days,omitempty"`
	ScheduleTime            *string           `json:"schedule_time,omitempty"`
	ScheduleEnabled         *bool             `json:"schedule_enabled,omitempty"`
	Scope                   *dailybrief.Scope `json:"scope,omitempty"`
	SelectedWorkspaceIDs    *[]string         `json:"selected_workspace_ids,omitempty"`
	IncludeFutureWorkspaces *bool             `json:"include_future_workspaces,omitempty"`
	NotifyOnReady           *bool             `json:"notify_on_ready,omitempty"`
}

type versionedRequest struct {
	IfVersion int64 `json:"if_version"`
}

type renameRequest struct {
	IfVersion int64  `json:"if_version"`
	Name      string `json:"name"`
}

type specialistOfferRequest struct {
	IfVersion int64  `json:"if_version"`
	Decision  string `json:"decision"`
	Slug      string `json:"slug"`
}

// AnswerSpecialistOffer handles POST /api/personal-assistant/specialist.
//
// This is the post-hire domain offer's only write. It records an accept or a
// decline on the existing relationship; it never creates a workspace, runs a
// setup wizard, or changes anything about the hire itself.
func (h *Handler) AnswerSpecialistOffer(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h == nil || h.specialistOffers == nil || h.service == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant specialist offer is unavailable")
		return
	}
	var body specialistOfferRequest
	if err := decodeBoundedRequest(w, r, &body); err != nil {
		orihttp.BadRequest(w, "The specialist answer is invalid.")
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	before, _ := h.service.Get(r.Context(), userID)
	if _, err := h.specialistOffers.Answer(r.Context(), userID, personalassistant.SpecialistOfferRequest{
		IfVersion: body.IfVersion, Decision: body.Decision, Slug: body.Slug,
	}); err != nil {
		switch {
		case errors.Is(err, personalassistant.ErrValidation):
			orihttp.BadRequest(w, "Check the specialist answer and try again.")
		case errors.Is(err, personalassistant.ErrConflict):
			orihttp.Conflict(w, "This answer conflicts with the current relationship. Refresh and try again.")
		case errors.Is(err, personalassistant.ErrNotFound):
			orihttp.BadRequest(w, "No assistant has been hired yet.")
		default:
			orihttp.ServiceUnavailable(w, "The specialist answer could not be saved. Try again.")
		}
		return
	}
	// Re-read rather than projecting the returned state, so the client gets the
	// same shape every other personal-assistant read returns.
	projection, err := h.service.Get(r.Context(), userID)
	if err != nil {
		orihttp.ServiceUnavailable(w, "personal assistant state is temporarily unavailable")
		return
	}
	newlyAccepted := strings.EqualFold(strings.TrimSpace(body.Decision), string(personalassistant.SpecialistOfferAccepted)) &&
		before != nil && before.SpecialistOffer == personalassistant.SpecialistOfferUnanswered &&
		(before.State == personalassistant.APIStateActive || before.State == personalassistant.APIStatePaused)
	orihttp.Success(w, map[string]any{
		"personal_assistant": projection,
		"open_setup_journey": newlyAccepted,
	})
}

func (h *Handler) UpdateWorkingAgreement(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPatch) {
		return
	}
	if h == nil || h.continuity == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant working agreement is unavailable")
		return
	}
	var body workingAgreementRequest
	if err := decodeBoundedRequest(w, r, &body); err != nil {
		writeContinuityError(w, http.StatusBadRequest, "invalid_working_agreement", "Check the working agreement fields and try again.", nil)
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	projection, err := h.continuity.UpdateWorkingAgreement(r.Context(), userID, personalassistant.WorkingAgreementUpdate{
		IfVersion: body.IfVersion, IfConfigRevision: body.IfConfigRevision,
		Mandate: body.Mandate, FocusAreas: body.FocusAreas, Timezone: body.Timezone,
		ScheduleDays: body.ScheduleDays, ScheduleTime: body.ScheduleTime, ScheduleEnabled: body.ScheduleEnabled,
		Scope: body.Scope, SelectedWorkspaceIDs: body.SelectedWorkspaceIDs,
		IncludeFutureWorkspaces: body.IncludeFutureWorkspaces, NotifyOnReady: body.NotifyOnReady,
	})
	if err != nil {
		h.writeContinuityServiceError(w, r, userID, err)
		return
	}
	orihttp.Success(w, map[string]any{"personal_assistant": projection})
}

func (h *Handler) Pause(w http.ResponseWriter, r *http.Request) {
	h.setPaused(w, r, true)
}

func (h *Handler) Resume(w http.ResponseWriter, r *http.Request) {
	h.setPaused(w, r, false)
}

func (h *Handler) setPaused(w http.ResponseWriter, r *http.Request, paused bool) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h == nil || h.continuity == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant routine control is unavailable")
		return
	}
	var body versionedRequest
	if err := decodeBoundedRequest(w, r, &body); err != nil {
		writeContinuityError(w, http.StatusBadRequest, "invalid_state_change", "A current state version is required.", nil)
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	var projection *personalassistant.Projection
	var err error
	if paused {
		projection, err = h.continuity.Pause(r.Context(), userID, body.IfVersion)
	} else {
		projection, err = h.continuity.Resume(r.Context(), userID, body.IfVersion)
	}
	if err != nil {
		h.writeContinuityServiceError(w, r, userID, err)
		return
	}
	orihttp.Success(w, map[string]any{"personal_assistant": projection})
}

func (h *Handler) Rename(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h == nil || h.renamer == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant rename is unavailable")
		return
	}
	var body renameRequest
	if err := decodeBoundedRequest(w, r, &body); err != nil {
		writeContinuityError(w, http.StatusBadRequest, "invalid_rename", "Check the assistant name and try again.", nil)
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	projection, err := h.renamer.Rename(r.Context(), userID, body.Name, body.IfVersion)
	if err != nil {
		h.writeContinuityServiceError(w, r, userID, err)
		return
	}
	orihttp.Success(w, map[string]any{"personal_assistant": projection})
}

func (h *Handler) GetCapabilities(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	if h == nil || h.capabilities == nil || h.provider == nil {
		orihttp.ServiceUnavailable(w, "personal assistant capabilities are unavailable")
		return
	}
	userID, ok := h.currentUserID(w, r)
	if !ok {
		return
	}
	projection, err := h.capabilities.Get(r.Context(), userID)
	if err != nil {
		orihttp.ServiceUnavailable(w, "personal assistant capabilities are temporarily unavailable")
		return
	}
	orihttp.Success(w, map[string]any{"capabilities": projection})
}

type continuityErrorResponse struct {
	Error   string                        `json:"error"`
	Code    string                        `json:"code"`
	Current *personalassistant.Projection `json:"current,omitempty"`
}

func (h *Handler) writeContinuityServiceError(w http.ResponseWriter, r *http.Request, userID string, err error) {
	switch {
	case errors.Is(err, personalassistant.ErrValidation):
		writeContinuityError(w, http.StatusBadRequest, "invalid_working_agreement", "Check the values and try again.", nil)
	case errors.Is(err, personalassistant.ErrConflict):
		var current *personalassistant.Projection
		if h.service != nil {
			current, _ = h.service.Get(r.Context(), userID)
		}
		writeContinuityError(w, http.StatusConflict, "state_conflict", "The assistant changed. Review the current values before applying your edit again.", current)
	case errors.Is(err, personalassistant.ErrNeedsHQ):
		// An expected setup stage, not corruption: never reuse repair language
		// for a relationship that just has no Personal HQ yet.
		writeContinuityError(w, http.StatusConflict, "personal_hq_required", "Build Personal HQ before changing this setting.", nil)
	case errors.Is(err, personalassistant.ErrImportedRenameUnsupported):
		writeContinuityError(w, http.StatusConflict, "imported_rename_unavailable",
			"This assistant came from an imported workspace. Renaming it here is not available yet; its name and history are unchanged.", nil)
	case errors.Is(err, personalassistant.ErrRepairNeeded), errors.Is(err, personalassistant.ErrNotFound):
		writeContinuityError(w, http.StatusConflict, "repair_required", "The assistant relationship needs repair before this change can continue.", nil)
	default:
		orihttp.ServiceUnavailable(w, "personal assistant continuity change is temporarily unavailable")
	}
}

func writeContinuityError(w http.ResponseWriter, status int, code, message string, current *personalassistant.Projection) {
	_ = orihttp.RespondJSON(w, status, continuityErrorResponse{Error: message, Code: code, Current: current})
}

func (h *Handler) currentUserID(w http.ResponseWriter, r *http.Request) (string, bool) {
	userID, err := h.provider.CurrentUserID(r.Context())
	if err != nil {
		orihttp.InternalError(w, "Failed to resolve current user")
		return "", false
	}
	if strings.TrimSpace(userID) == "" {
		userID = userprofile.LocalUserID
	}
	return userID, true
}

func decodeBoundedRequest(w http.ResponseWriter, r *http.Request, target any) error {
	if r.Body == nil {
		return errors.New("missing body")
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxHireBodyBytes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		return errors.New("request must contain one JSON object")
	}
	return nil
}

func responseFromResult(result *personalassistant.HireResult) *hireResponse {
	if result == nil || result.State == nil {
		return nil
	}
	state := result.State
	return &hireResponse{
		Status: state.Status, State: hireAPIState(state.Status),
		NextAction:  hireNextAction(state.Status),
		AssistantID: state.AssistantID,
		DisplayName: state.DisplayName, Appearance: state.Appearance.Clone(),
		HQWorkspaceID:          state.HQWorkspaceID,
		HQEntryAgentInstanceID: state.HQEntryAgentInstanceID,
		GlobalAgentProfileName: state.GlobalAgentProfileName,
		StateVersion:           state.StateVersion,
		FirstAssignmentStatus:  state.FirstAssignmentStatus,
		SpecialistSlug:         state.SpecialistSlug,
		HiredAt:                state.HiredAt, DailyBrief: result.BriefConfig, Resumed: result.Resumed,
	}
}

// hireAPIState maps the durable status to the same public vocabulary
// GET /api/personal-assistant uses, so a client never has to learn two names
// for one stage.
func hireAPIState(status personalassistant.RelationshipStatus) personalassistant.APIState {
	switch status {
	case personalassistant.StatusAwaitingHQ:
		return personalassistant.APIStateNeedsHQ
	case personalassistant.StatusProvisioningHQ:
		return personalassistant.APIStateProvisioningHQ
	case personalassistant.StatusActive:
		return personalassistant.APIStateActive
	case personalassistant.StatusPaused:
		return personalassistant.APIStatePaused
	case personalassistant.StatusRepairNeeded:
		return personalassistant.APIStateRepairNeeded
	case personalassistant.StatusNotHired:
		return personalassistant.APIStateNeedsHire
	default:
		return personalassistant.APIStateHiring
	}
}

func hireNextAction(status personalassistant.RelationshipStatus) string {
	switch status {
	case personalassistant.StatusAwaitingHQ:
		return personalassistant.NextActionBuildHQ
	case personalassistant.StatusProvisioningHQ:
		return personalassistant.NextActionResumeHQ
	case personalassistant.StatusActive:
		return personalassistant.NextActionAsk
	case personalassistant.StatusPaused:
		return personalassistant.NextActionResume
	case personalassistant.StatusRepairNeeded:
		return personalassistant.NextActionRepair
	case personalassistant.StatusNotHired:
		return personalassistant.NextActionHire
	default:
		return personalassistant.NextActionResumeHire
	}
}

func writeHireError(w http.ResponseWriter, status int, code, message string, retryable bool, partial *personalassistant.PartialHireError) {
	response := hireErrorResponse{Error: message, Code: code, Retryable: retryable}
	if partial != nil {
		response.RepairStep = partial.Step
		response.DurableResult = responseFromResult(&personalassistant.HireResult{State: partial.State, Resumed: true})
	}
	_ = orihttp.RespondJSON(w, status, response)
}
