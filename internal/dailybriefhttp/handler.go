// Package dailybriefhttp exposes the Daily Brief domain (internal/dailybrief)
// as a user-scoped HTTP API: configuration, current brief, history,
// first-open/manual generation requests, and generation status polling.
// Every endpoint resolves and authorizes against the caller's designated
// Personal HQ workspace on every call (PRD task 7.1) — there is no
// standalone "brief" identity independent of the HQ.
package dailybriefhttp

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

// generationTimeout bounds a background (first-open/manual) generation
// attempt kicked off from an HTTP request whose own context ends when the
// response is written.
const generationTimeout = 2 * time.Minute

// ErrNoValidHQ is returned by currentHQWorkspace when the caller has no
// valid designated Personal HQ.
var ErrNoValidHQ = errors.New("dailybriefhttp: no valid personal hq designated")

// Handler serves the Daily Brief API.
type Handler struct {
	admissionGate *resetstate.WorkGate
	service       *dailybrief.Service
	personalHQ    *personalhq.Service
	provider      userprofile.UserProvider

	// onBriefSeen fires each time a user's Daily Brief panel reports that it
	// is showing a brief.
	onBriefSeen func(BriefSeen)

	// weatherPlaces looks up the brief's town (weather.go). Nil means no
	// weather provider is wired.
	weatherPlaces WeatherPlaces
}

// NewHandler constructs a Daily Brief HTTP handler. provider may be nil, in
// which case requests resolve to the local single-user profile.
func NewHandler(service *dailybrief.Service, personalHQ *personalhq.Service, provider userprofile.UserProvider) *Handler {
	if provider == nil {
		provider = userprofile.LocalUserProvider{}
	}
	return &Handler{service: service, personalHQ: personalHQ, provider: provider}
}

// SetAdmissionGate is initialization-only, before serving requests.
func (h *Handler) SetAdmissionGate(gate *resetstate.WorkGate) { h.admissionGate = gate }

// BriefSeen is one report from the Daily Brief panel: whose HQ showed which
// brief. LocalDate is the day the brief is for, so one day's brief read twice
// is the same brief.
type BriefSeen struct {
	UserID      string
	WorkspaceID string
	RevisionID  string
	LocalDate   string
}

// SetOnBriefSeen installs the callback fired when the Daily Brief panel in My
// HQ reports that it is showing a brief (MarkSeen). It fires on every such
// report, outside any lock, so the consumer must be idempotent: the panel
// reports each brief it shows, and a restart forgets nothing on its behalf.
// Startup wiring only.
func (h *Handler) SetOnBriefSeen(fn func(BriefSeen)) {
	if h != nil {
		h.onBriefSeen = fn
	}
}

func (h *Handler) enterMutation(w http.ResponseWriter) (func(), bool) {
	release, err := h.admissionGate.Enter()
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		_ = orihttp.RespondError(w, http.StatusServiceUnavailable, err.Error())
		return nil, false
	}
	return release, true
}

func (h *Handler) userID(ctx context.Context) (string, error) {
	if h.provider == nil {
		return userprofile.LocalUserID, nil
	}
	userID, err := h.provider.CurrentUserID(ctx)
	if err != nil {
		return "", err
	}
	if userID == "" {
		return userprofile.LocalUserID, nil
	}
	return userID, nil
}

// currentHQWorkspace resolves (userID, workspaceID) for the request,
// enforcing user/HQ authorization on every call: the caller must have a
// valid, currently-designated Personal HQ. Returns ErrNoValidHQ otherwise
// (a stale/missing designation is the personalhq repair flow's job, not
// this handler's).
func (h *Handler) currentHQWorkspace(ctx context.Context) (userID, workspaceID string, err error) {
	userID, err = h.userID(ctx)
	if err != nil {
		return "", "", err
	}
	status, err := h.personalHQ.Status(ctx, userID)
	if err != nil {
		return "", "", err
	}
	if !status.Valid {
		return "", "", ErrNoValidHQ
	}
	return userID, status.WorkspaceID, nil
}

func respondHQError(w http.ResponseWriter, err error) {
	if errors.Is(err, ErrNoValidHQ) {
		orihttp.NotFound(w, "no personal hq is designated")
		return
	}
	orihttp.InternalError(w, "Failed to resolve personal hq: "+err.Error())
}

func (h *Handler) unavailable() bool {
	return h == nil || h.service == nil || h.personalHQ == nil
}

// GetConfig handles GET /api/personal-hq/brief/config.
func (h *Handler) GetConfig(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	if h.unavailable() {
		orihttp.ServiceUnavailable(w, "daily brief is unavailable")
		return
	}
	_, workspaceID, err := h.currentHQWorkspace(r.Context())
	if err != nil {
		respondHQError(w, err)
		return
	}
	cfg, err := h.service.GetConfig(r.Context(), workspaceID)
	if errors.Is(err, dailybrief.ErrConfigNotFound) {
		defaults, normErr := dailybrief.NormalizeConfig(dailybrief.Config{WorkspaceID: workspaceID})
		if normErr != nil {
			orihttp.InternalError(w, "Failed to build default daily brief config: "+normErr.Error())
			return
		}
		orihttp.Success(w, map[string]any{"config": defaults, "configured": false})
		return
	}
	if err != nil {
		orihttp.InternalError(w, "Failed to load daily brief config: "+err.Error())
		return
	}
	orihttp.Success(w, map[string]any{"config": cfg, "configured": true})
}

// updateConfigRequest is the PUT /api/personal-hq/brief/config body.
type updateConfigRequest struct {
	Timezone                string   `json:"timezone"`
	ScheduleDays            []string `json:"schedule_days"`
	ScheduleTime            string   `json:"schedule_time"`
	ScheduleEnabled         *bool    `json:"schedule_enabled"`
	Scope                   string   `json:"scope"`
	SelectedWorkspaceIDs    []string `json:"selected_workspace_ids"`
	IncludeFutureWorkspaces bool     `json:"include_future_workspaces"`
	NotifyOnReady           bool     `json:"notify_on_ready"`
}

// UpdateConfig handles PUT /api/personal-hq/brief/config. Source/schedule
// changes affect future generations only — the underlying Service/Store
// never rewrites prior revisions (PRD 5.4).
func (h *Handler) UpdateConfig(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPut) {
		return
	}
	release, ok := h.enterMutation(w)
	if !ok {
		return
	}
	defer release()
	if h.unavailable() {
		orihttp.ServiceUnavailable(w, "daily brief is unavailable")
		return
	}
	userID, workspaceID, err := h.currentHQWorkspace(r.Context())
	if err != nil {
		respondHQError(w, err)
		return
	}
	var req updateConfigRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	scheduleEnabled := true
	if req.ScheduleEnabled != nil {
		scheduleEnabled = *req.ScheduleEnabled
	}
	cfg, err := h.service.UpdateConfig(r.Context(), dailybrief.Config{
		WorkspaceID:             workspaceID,
		UserID:                  userID,
		Timezone:                req.Timezone,
		ScheduleDays:            req.ScheduleDays,
		ScheduleTime:            req.ScheduleTime,
		ScheduleEnabled:         scheduleEnabled,
		Scope:                   dailybrief.Scope(req.Scope),
		SelectedWorkspaceIDs:    req.SelectedWorkspaceIDs,
		IncludeFutureWorkspaces: req.IncludeFutureWorkspaces,
		NotifyOnReady:           req.NotifyOnReady,
	})
	if err != nil {
		orihttp.BadRequest(w, err.Error())
		return
	}
	orihttp.Success(w, map[string]any{"config": cfg})
}

// GetCurrent handles GET /api/personal-hq/brief/current.
func (h *Handler) GetCurrent(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	if h.unavailable() {
		orihttp.ServiceUnavailable(w, "daily brief is unavailable")
		return
	}
	_, workspaceID, err := h.currentHQWorkspace(r.Context())
	if err != nil {
		respondHQError(w, err)
		return
	}
	rev, err := h.service.GetCurrent(r.Context(), workspaceID)
	if errors.Is(err, dailybrief.ErrRevisionNotFound) {
		orihttp.Success(w, map[string]any{"revision": nil})
		return
	}
	if err != nil {
		orihttp.InternalError(w, "Failed to load current daily brief: "+err.Error())
		return
	}
	orihttp.Success(w, map[string]any{"revision": rev})
}

// MarkSeen handles POST /api/personal-hq/brief/seen: the Daily Brief panel in
// My HQ is showing the caller a brief. That panel is the one place a brief is
// read, so this is what "the user has seen a brief" means; serving a brief to
// any other surface does not count.
//
// It stores nothing about the brief. It checks that the caller's HQ really has
// a brief to show, then tells the listener. Calling it again is harmless, and
// with no brief it reports seen=false and tells no one.
func (h *Handler) MarkSeen(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	release, ok := h.enterMutation(w)
	if !ok {
		return
	}
	defer release()
	if h.unavailable() {
		orihttp.ServiceUnavailable(w, "daily brief is unavailable")
		return
	}
	userID, workspaceID, err := h.currentHQWorkspace(r.Context())
	if err != nil {
		respondHQError(w, err)
		return
	}
	rev, err := h.service.GetCurrent(r.Context(), workspaceID)
	if errors.Is(err, dailybrief.ErrRevisionNotFound) {
		orihttp.Success(w, map[string]any{"seen": false})
		return
	}
	if err != nil {
		orihttp.InternalError(w, "Failed to load current daily brief: "+err.Error())
		return
	}
	if h.onBriefSeen != nil {
		seen := BriefSeen{UserID: userID, WorkspaceID: workspaceID}
		if rev != nil {
			seen.RevisionID, seen.LocalDate = rev.ID, rev.LocalDate
		}
		h.onBriefSeen(seen)
	}
	orihttp.Success(w, map[string]any{"seen": true})
}

// GetHistory handles GET /api/personal-hq/brief/history.
func (h *Handler) GetHistory(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	if h.unavailable() {
		orihttp.ServiceUnavailable(w, "daily brief is unavailable")
		return
	}
	_, workspaceID, err := h.currentHQWorkspace(r.Context())
	if err != nil {
		respondHQError(w, err)
		return
	}
	history, err := h.service.GetHistory(r.Context(), workspaceID, dailybrief.MinRetentionDays)
	if err != nil {
		orihttp.InternalError(w, "Failed to load daily brief history: "+err.Error())
		return
	}
	orihttp.Success(w, map[string]any{"history": history})
}

// GetWorkspaceHistory handles GET /api/workspaces/{workspaceID}/daily-briefs:
// the brief history one workspace owns, read-only. It keeps the old briefs of
// a workspace that is not this installation's Personal HQ readable — above
// all one imported with its history while another HQ is designated here. It
// never generates, configures or notifies.
func (h *Handler) GetWorkspaceHistory(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	if h == nil || h.service == nil {
		orihttp.ServiceUnavailable(w, "daily brief is unavailable")
		return
	}
	workspaceID := strings.TrimSpace(r.PathValue("workspaceID"))
	if workspaceID == "" || len(workspaceID) > 200 {
		orihttp.BadRequest(w, "workspace id is required")
		return
	}
	history, err := h.service.GetHistory(r.Context(), workspaceID, dailybrief.MinRetentionDays)
	if err != nil {
		orihttp.InternalError(w, "Failed to load daily brief history: "+err.Error())
		return
	}
	if history == nil {
		history = []dailybrief.HistorySummary{}
	}
	orihttp.Success(w, map[string]any{"history": history})
}

// GetWorkspaceRevision handles GET /api/workspaces/{workspaceID}/daily-briefs/{revisionID}:
// one of that workspace's own brief revisions, read-only.
func (h *Handler) GetWorkspaceRevision(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	if h == nil || h.service == nil {
		orihttp.ServiceUnavailable(w, "daily brief is unavailable")
		return
	}
	workspaceID := strings.TrimSpace(r.PathValue("workspaceID"))
	revisionID := strings.TrimSpace(r.PathValue("revisionID"))
	if workspaceID == "" || revisionID == "" {
		orihttp.NotFound(w, "daily brief not found")
		return
	}
	rev, err := h.service.GetRevision(r.Context(), revisionID)
	if errors.Is(err, dailybrief.ErrRevisionNotFound) || err == nil && rev.WorkspaceID != workspaceID {
		orihttp.NotFound(w, "daily brief not found")
		return
	}
	if err != nil {
		orihttp.InternalError(w, "Failed to load daily brief: "+err.Error())
		return
	}
	orihttp.Success(w, map[string]any{"revision": rev})
}

// GetStatus handles GET /api/personal-hq/brief/status: lets a client poll a
// first-open/scheduled generation without blocking the request that started
// it (PRD FR56/task 7.4).
func (h *Handler) GetStatus(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	if h.unavailable() {
		orihttp.ServiceUnavailable(w, "daily brief is unavailable")
		return
	}
	_, workspaceID, err := h.currentHQWorkspace(r.Context())
	if err != nil {
		respondHQError(w, err)
		return
	}
	active, err := h.service.GetActiveGeneration(r.Context(), workspaceID)
	if err != nil || active == nil {
		orihttp.Success(w, map[string]any{"status": "idle"})
		return
	}
	orihttp.Success(w, map[string]any{"status": string(active.Status), "revision_id": active.RevisionID})
}

// RequestFirstOpen handles POST /api/personal-hq/brief/open: the first
// user-visible app open of a local day. Runs in the background so it never
// blocks Home (PRD FR56/task 7.4/7.9); the client polls GetStatus/GetCurrent.
func (h *Handler) RequestFirstOpen(w http.ResponseWriter, r *http.Request) {
	h.requestGeneration(w, r, dailybrief.TriggerFirstOpen)
}

// RequestRefresh handles POST /api/personal-hq/brief/refresh: a manual
// refresh, which always creates a new same-day revision (PRD FR58).
func (h *Handler) RequestRefresh(w http.ResponseWriter, r *http.Request) {
	h.requestGeneration(w, r, dailybrief.TriggerManual)
}

func (h *Handler) requestGeneration(w http.ResponseWriter, r *http.Request, trigger dailybrief.Trigger) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	release, ok := h.enterMutation(w)
	if !ok {
		return
	}
	defer release()
	if h.unavailable() {
		orihttp.ServiceUnavailable(w, "daily brief is unavailable")
		return
	}
	userID, workspaceID, err := h.currentHQWorkspace(r.Context())
	if err != nil {
		respondHQError(w, err)
		return
	}
	// A brand-new HQ may not have explicit brief settings yet; default them
	// rather than requiring a settings visit before the first brief can
	// generate (PRD FR21: the default path must be completable with no
	// extra steps).
	if _, err := h.service.GetConfig(r.Context(), workspaceID); errors.Is(err, dailybrief.ErrConfigNotFound) {
		if _, err := h.service.UpdateConfig(r.Context(), dailybrief.Config{WorkspaceID: workspaceID, UserID: userID}); err != nil {
			orihttp.InternalError(w, "Failed to initialize daily brief config: "+err.Error())
			return
		}
	}

	// An imported workspace keeps its saved briefs readable but generates no
	// new first-open brief until the user enables its routines here.
	if err := h.service.CheckAdmission(r.Context(), workspaceID, trigger); err != nil {
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"status": "not_enabled", "code": "routines_off",
			"error": "Background routines are off for this imported workspace. Its saved briefs are still available."})
		return
	}

	// Register the detached child before returning 202. Acquiring inside the
	// goroutine creates an unowned launch gap after the request permit ends.
	childRelease, err := h.admissionGate.Enter()
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		_ = orihttp.RespondError(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	go func() {
		defer childRelease()
		ctx, cancel := context.WithTimeout(context.Background(), generationTimeout)
		defer cancel()
		if _, err := h.service.RequestGenerationNow(ctx, workspaceID, userID, trigger); err != nil &&
			!errors.Is(err, dailybrief.ErrGenerationInProgress) {
			logger.Warn("dailybriefhttp: background generation failed", logger.Fields{
				"workspace_id": workspaceID, "trigger": string(trigger), "error": err,
			})
		}
	}()
	_ = orihttp.RespondJSON(w, http.StatusAccepted, map[string]any{"status": "pending"})
}
