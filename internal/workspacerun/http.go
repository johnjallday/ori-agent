package workspacerun

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
)

type Handler struct {
	admissionGate *resetstate.WorkGate
	store         Store
	service       *Service
}

func NewHandler(store Store, service *Service) *Handler {
	return &Handler{store: store, service: service}
}

// SetAdmissionGate is initialization-only, before serving requests.
func (h *Handler) SetAdmissionGate(gate *resetstate.WorkGate) { h.admissionGate = gate }

func (h *Handler) enterMutation(w http.ResponseWriter) (func(), bool) {
	release, err := h.admissionGate.Enter()
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		_ = orihttp.RespondError(w, http.StatusServiceUnavailable, err.Error())
		return nil, false
	}
	return release, true
}

func (h *Handler) CreateRun(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	release, ok := h.enterMutation(w)
	if !ok {
		return
	}
	defer release()
	childRelease, err := h.admissionGate.Enter()
	if err != nil {
		writeRunError(w, err)
		return
	}
	handedOff := false
	defer func() {
		if !handedOff {
			childRelease()
		}
	}()
	workspaceID := requireWorkspaceID(w, r)
	if workspaceID == "" {
		return
	}
	var req CreateRunRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	run, err := h.service.CreateRun(r.Context(), workspaceID, req)
	if err != nil {
		writeRunError(w, err)
		return
	}
	handedOff = true
	// Detach from the request context so the run keeps executing after the
	// response returns, while still carrying any request-scoped values.
	runCtx := context.WithoutCancel(r.Context())
	go func() {
		defer childRelease()
		_ = h.service.ExecuteRun(runCtx, workspaceID, run.ID)
	}()
	orihttp.Created(w, run)
}

func (h *Handler) ListRuns(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	workspaceID := requireWorkspaceID(w, r)
	if workspaceID == "" {
		return
	}
	runs, err := h.store.ListRuns(r.Context(), workspaceID)
	if err != nil {
		writeRunError(w, err)
		return
	}

	// `ticket_id` narrows the list to one Ticket's attempts, which is what
	// makes a Ticket's full Run history discoverable from its stable ID
	// (tasks/prd-workspace-ticket-management.md FR-27, FR-95).
	//
	// It filters rather than deletes: every attempt stays in the store with
	// its own trace, result, cost, and artifacts, so a retry can never
	// overwrite the attempt before it (FR-33).
	if ticketID := strings.TrimSpace(r.URL.Query().Get("ticket_id")); ticketID != "" {
		filtered := make([]*Run, 0, len(runs))
		for _, run := range runs {
			if run != nil && run.Scope.TargetTaskID == ticketID {
				filtered = append(filtered, run)
			}
		}
		runs = filtered
	}

	orihttp.Success(w, map[string]any{"runs": runs})
}

func (h *Handler) GetRun(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	workspaceID, runID := requireWorkspaceAndRunID(w, r)
	if workspaceID == "" || runID == "" {
		return
	}
	run, err := h.store.GetRun(r.Context(), workspaceID, runID)
	if err != nil {
		writeRunError(w, err)
		return
	}
	orihttp.Success(w, run)
}

func (h *Handler) StopRun(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	release, ok := h.enterMutation(w)
	if !ok {
		return
	}
	defer release()
	workspaceID, runID := requireWorkspaceAndRunID(w, r)
	if workspaceID == "" || runID == "" {
		return
	}
	if err := h.service.StopRun(r.Context(), workspaceID, runID); err != nil {
		writeRunError(w, err)
		return
	}
	orihttp.Success(w, map[string]string{"status": string(RunStatusCancelled), "run_id": runID})
}

func (h *Handler) ApproveRun(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	release, ok := h.enterMutation(w)
	if !ok {
		return
	}
	defer release()
	workspaceID, runID := requireWorkspaceAndRunID(w, r)
	if workspaceID == "" || runID == "" {
		return
	}
	var req struct {
		Comment string `json:"comment,omitempty"`
	}
	if r.Body != nil && r.ContentLength != 0 {
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}
	}
	if err := h.service.ApproveRun(r.Context(), workspaceID, runID); err != nil {
		writeRunError(w, err)
		return
	}
	orihttp.Success(w, map[string]string{"status": string(RunStatusSucceeded), "run_id": runID})
}

func (h *Handler) RejectRun(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	release, ok := h.enterMutation(w)
	if !ok {
		return
	}
	defer release()
	workspaceID, runID := requireWorkspaceAndRunID(w, r)
	if workspaceID == "" || runID == "" {
		return
	}
	var req struct {
		Reason string `json:"reason,omitempty"`
	}
	if r.Body != nil && r.ContentLength != 0 {
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}
	}
	if err := h.service.RejectRun(r.Context(), workspaceID, runID, req.Reason); err != nil {
		writeRunError(w, err)
		return
	}
	orihttp.Success(w, map[string]string{"status": string(RunStatusRejected), "run_id": runID})
}

func (h *Handler) ListArtifacts(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	workspaceID, runID := requireWorkspaceAndRunID(w, r)
	if workspaceID == "" || runID == "" {
		return
	}
	artifacts, err := h.store.ListArtifacts(r.Context(), workspaceID, runID)
	if err != nil {
		writeRunError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"artifacts": artifacts})
}

func (h *Handler) ListTrace(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	workspaceID, runID := requireWorkspaceAndRunID(w, r)
	if workspaceID == "" || runID == "" {
		return
	}
	since, err := ParseSince(r.URL.Query().Get("since"))
	if err != nil {
		orihttp.BadRequest(w, "invalid since")
		return
	}
	limit := DefaultTracePageLimit
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		parsed, parseErr := strconv.Atoi(raw)
		if parseErr != nil {
			orihttp.BadRequest(w, "invalid limit")
			return
		}
		limit = parsed
	}
	page, err := h.store.ListTrace(r.Context(), workspaceID, runID, since, limit)
	if err != nil {
		writeRunError(w, err)
		return
	}
	orihttp.Success(w, page)
}

func requireWorkspaceID(w http.ResponseWriter, r *http.Request) string {
	workspaceID := strings.TrimSpace(r.PathValue("workspaceID"))
	if workspaceID == "" {
		orihttp.BadRequest(w, "workspaceID is required")
	}
	return workspaceID
}

func requireWorkspaceAndRunID(w http.ResponseWriter, r *http.Request) (string, string) {
	workspaceID := requireWorkspaceID(w, r)
	if workspaceID == "" {
		return "", ""
	}
	runID := strings.TrimSpace(r.PathValue("runID"))
	if runID == "" {
		orihttp.BadRequest(w, "runID is required")
		return "", ""
	}
	return workspaceID, runID
}

func writeRunError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, workspacemanager.ErrManagerRequired):
		orihttp.Conflict(w, err.Error())
	case errors.Is(err, ErrRunNotFound):
		orihttp.NotFound(w, "Workspace run not found")
	case errors.Is(err, ErrRunExists):
		orihttp.Conflict(w, "Workspace run already exists")
	case errors.Is(err, resetstate.ErrWorkFenced), errors.Is(err, resetstate.ErrWorkUntracked):
		w.Header().Set("Cache-Control", "no-store")
		_ = orihttp.RespondError(w, http.StatusServiceUnavailable, err.Error())
	case errors.Is(err, ErrProfileNotFound), errors.Is(err, ErrExecutorNotRegistered):
		orihttp.BadRequest(w, err.Error())
	case strings.Contains(err.Error(), "reference_url"):
		orihttp.BadRequest(w, err.Error())
	default:
		orihttp.InternalError(w, err.Error())
	}
}
