package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/foldercontext"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/session"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacemap"
)

// Build with your assistant: the Personal Assistant fills the Create
// Workspace wizard through a conversation. These endpoints hold the session
// (personalassistant.WorkspaceBuildSession) and run its turns:
//
//	GET   /api/workspaces/build-sessions/availability
//	POST  /api/workspaces/build-sessions                 create, or resume the open one
//	POST  /api/workspaces/build-sessions/{id}/turns      one answer: text or a chip
//	PATCH /api/workspaces/build-sessions/{id}/draft      the user's own form edits
//	POST  /api/workspaces/build-sessions/{id}/abandon    Start over / Discard
//
// The pane's Add folder is in workspace_build_session_folder.go.
//
// The session's draft is the create request. The assistant proposes; the
// host validates every field (workspace_build_session_validate.go); the
// wizard renders; the user confirms with the ordinary Create.

// WorkspaceBuildStore persists build sessions.
type WorkspaceBuildStore interface {
	Read(ctx context.Context, userID string) (personalassistant.WorkspaceBuildDocument, error)
	Mutate(ctx context.Context, userID string, mutate func(*personalassistant.WorkspaceBuildDocument) error) (personalassistant.WorkspaceBuildDocument, error)
	Now() time.Time
}

// WorkspaceBuildDeps is what build sessions need from the server.
type WorkspaceBuildDeps struct {
	Store        WorkspaceBuildStore
	Placement    WorkspaceBuildPlacement
	WorkspaceMap func() *workspacemap.Service
	// Assistant reads the Personal Assistant relationship (GET
	// /api/personal-assistant's projection).
	Assistant func(ctx context.Context, userID string) (*personalassistant.Projection, error)
	// Catalog is this user's creation catalog with readiness, the same one
	// GET /api/project-templates serves.
	Catalog func(ctx context.Context, userID string) ([]WorkspaceBuildCatalogEntry, error)
	// ResolveModel resolves the assistant's own model from its global agent
	// profile, falling back to the system model (FR30).
	ResolveModel func(ctx context.Context, profileName string) (WorkspaceBuildModel, error)
	// ModelAvailable reports whether a provider/model pair a team agent names
	// can be resolved.
	ModelAvailable func(provider, model string) bool
	// ProfileModelConfigured checks saved configuration without network/model
	// discovery or credential probes. Ranking must never call ModelAvailable.
	ProfileModelConfigured func(provider, model string) bool
	CurrentUserID          func(ctx context.Context) (string, error)
	// Folders observes a folder the user attaches in the pane and resolves it
	// at Create. Nil leaves the pane without Add folder.
	Folders WorkspaceBuildFolders
	// Links observes a link the user attaches in the pane. Nil leaves the
	// pane without Add link.
	Links WorkspaceBuildLinks
	// HomeProvider installs the reviewed plugin a recognized folder's Home
	// comes from, when its plan waits on it. Nil leaves the pane saying only
	// which plugin to install.
	HomeProvider WorkspaceBuildHomeProvider
	// FileJanitor resolves the canonical compiled services at call time. The
	// optional reviewed create path is unavailable without it; ordinary builds
	// retain their existing no-grant creation behavior.
	FileJanitor func() (*filejanitor.Service, filejanitor.PreparationAutomation)
}

// SetWorkspaceBuild wires build sessions. Without it every build endpoint
// reports the assistant as unavailable and the wizard stays manual.
func (h *Handler) SetWorkspaceBuild(deps WorkspaceBuildDeps) {
	if h == nil || deps.Store == nil || deps.Assistant == nil || deps.Catalog == nil || deps.ResolveModel == nil {
		return
	}
	h.workspaceBuild = &deps
}

// WorkspaceBuildWired reports whether build sessions are wired; build wiring
// tests use it.
func (h *Handler) WorkspaceBuildWired() bool {
	return h != nil && h.workspaceBuild != nil
}

// WorkspaceBuildAvailable reports, for the current user, what the
// availability endpoint would: a hired assistant with a model it can reach.
func (h *Handler) WorkspaceBuildAvailable(ctx context.Context) bool {
	if h == nil || h.workspaceBuild == nil {
		return false
	}
	return h.workspaceBuildReadiness(ctx, h.workspaceBuildUserID(ctx)).available
}

// The openers that may start a build (FR1.3). Every other surface keeps the
// manual wizard.
var workspaceBuildEntryPoints = map[string]bool{
	"home_cockpit_create":    true,
	"workspace_map_build":    true,
	"workspace_hub_create":   true,
	"personal_assistant_ask": true,
}

// Availability reasons (FR30).
const (
	buildReasonAssistantNotReady = "assistant_not_ready"
	buildReasonNoModel           = "no_model"
)

// Fixed copy the host writes into the transcript itself.
const (
	buildCopyModelFailure = "I couldn’t reach my model just now. Keep going on the form, or try again."
	buildCopyTryAgain     = "Try again"
	buildCopySubstitute   = "Which of these is closest?"
	buildCopyFolderAsk    = "Should I link a folder you already have?"
	buildCopyChooseFolder = "Choose a folder"
	buildCopyNoFolder     = "No folder"
	buildCopyFolderLater  = "This blueprint can’t link a folder you already have — after you create it, use “Explore a folder” on Home."
)

// Chip ids the host reserves.
const (
	buildChoiceTryAgain     = "try_again"
	buildChoiceChooseFolder = "folder_choose"
	buildChoiceNoFolder     = "folder_none"
)

const workspaceBuildMaxBody = 256 * 1024

func (h *Handler) handleWorkspaceBuildSessions(w http.ResponseWriter, r *http.Request, rest string) {
	rest = strings.Trim(rest, "/")
	switch rest {
	case "from-inbox":
		if r.Method != http.MethodPost {
			_ = orihttp.RespondMethodNotAllowed(w)
			return
		}
		h.handoffInboxBuild(w, r)
	case "availability":
		if r.Method != http.MethodGet {
			_ = orihttp.RespondMethodNotAllowed(w)
			return
		}
		h.getWorkspaceBuildAvailability(w, r)
	case "folder-choices":
		if r.Method != http.MethodGet {
			_ = orihttp.RespondMethodNotAllowed(w)
			return
		}
		h.getWorkspaceBuildFolderChoices(w, r)
	case "":
		if r.Method != http.MethodPost {
			_ = orihttp.RespondMethodNotAllowed(w)
			return
		}
		h.createWorkspaceBuildSession(w, r)
	default:
		parts := strings.Split(rest, "/")
		if len(parts) == 3 && strings.TrimSpace(parts[0]) != "" && (parts[1] == "folder" || parts[1] == "link") && parts[2] == "detach" {
			if r.Method != http.MethodPost {
				_ = orihttp.RespondMethodNotAllowed(w)
				return
			}
			release, ok := h.acquirePlacementBuild(w, r, parts[0], "detach")
			if !ok {
				return
			}
			defer release()
			if parts[1] == "link" {
				h.postWorkspaceBuildLinkDetach(w, r, parts[0])
			} else {
				h.postWorkspaceBuildFolderDetach(w, r, parts[0])
			}
			return
		}
		if len(parts) == 1 && strings.TrimSpace(parts[0]) != "" {
			if r.Method != http.MethodGet {
				_ = orihttp.RespondMethodNotAllowed(w)
				return
			}
			h.getWorkspaceBuildSession(w, r, parts[0])
			return
		}
		if len(parts) != 2 || strings.TrimSpace(parts[0]) == "" {
			_ = orihttp.RespondNotFound(w, "Build session not found")
			return
		}
		id, action := parts[0], parts[1]
		// Acquire only after matching a route and method. Wrong verbs and unknown
		// paths retain their ordinary 405/404 response without reading authority.
		mutate := func(handler func(http.ResponseWriter, *http.Request, string)) {
			release, ok := h.acquirePlacementBuild(w, r, id, action)
			if !ok {
				return
			}
			defer release()
			handler(w, r, id)
		}
		// Preparation instead takes buildPreparationMu before its source lease.
		switch {
		case action == "manager-review" || action == "manager-confirm":
			if orihttp.RequireMethod(w, r, http.MethodPost) {
				h.postFolderManager(w, r, id, action == "manager-confirm")
			}
		case (action == "janitor-defer" || action == "janitor-review" || action == "janitor-prepare") && h.filingRetired():
			respondBuildPreparationError(w, "blueprint_retired", errFilingRetired.Error(), http.StatusGone, nil)
		case action == "janitor-defer" && r.Method == http.MethodPost:
			h.deferWorkspaceBuildPreparation(w, r, id)
		case action == "janitor-defer":
			_ = orihttp.RespondMethodNotAllowed(w)
		case (action == "janitor-review" || action == "janitor-prepare") && r.Method == http.MethodPost:
			h.postWorkspaceBuildPreparation(w, r, id, action == "janitor-prepare")
		case action == "janitor-review" || action == "janitor-prepare":
			_ = orihttp.RespondMethodNotAllowed(w)
		case action == "pause" && r.Method == http.MethodPost:
			mutate(h.pauseWorkspaceBuild)
		case action == "pause":
			_ = orihttp.RespondMethodNotAllowed(w)
		case action == "turns" && r.Method == http.MethodPost:
			mutate(h.postWorkspaceBuildTurn)
		case action == "draft" && r.Method == http.MethodPatch:
			mutate(h.patchWorkspaceBuildDraft)
		case action == "abandon" && r.Method == http.MethodPost:
			mutate(h.abandonWorkspaceBuildSession)
		case action == "folder" && r.Method == http.MethodPost:
			mutate(h.postWorkspaceBuildFolder)
		case action == "link" && r.Method == http.MethodPost:
			mutate(h.postWorkspaceBuildLink)
		case action == "software-review" && r.Method == http.MethodPost:
			h.postWorkspaceBuildSoftwareReview(w, r, id)
		case action == "entry" && r.Method == http.MethodPost:
			mutate(h.postWorkspaceBuildEntry)
		case action == "setup" && r.Method == http.MethodPost:
			// Setup acquires its execution lease after distinguishing a bounded
			// staffing action; recommendation must never hold it over inference.
			h.postWorkspaceBuildSetup(w, r, id)
		case action == "home-provider" && r.Method == http.MethodPost:
			mutate(h.postWorkspaceBuildHomeProvider)
		case action == "turns" || action == "draft" || action == "abandon" || action == "folder" || action == "link" || action == "setup" || action == "entry" || action == "software-review" || action == "home-provider":
			_ = orihttp.RespondMethodNotAllowed(w)
		default:
			_ = orihttp.RespondNotFound(w, "Build session not found")
		}
	}
}

func (h *Handler) workspaceBuildUserID(ctx context.Context) string {
	var resolve func(context.Context) (string, error)
	if h.workspaceBuild != nil && h.workspaceBuild.CurrentUserID != nil {
		resolve = h.workspaceBuild.CurrentUserID
	} else if h.currentUserID != nil {
		resolve = h.currentUserID
	}
	if resolve != nil {
		if id, err := resolve(ctx); err == nil && strings.TrimSpace(id) != "" {
			return strings.TrimSpace(id)
		}
	}
	return "local"
}

// buildReadiness is one availability decision: the relationship, the store
// behind it, and the model every turn will use.
type buildReadiness struct {
	available  bool
	reason     string
	projection *personalassistant.Projection
	model      WorkspaceBuildModel
}

func (h *Handler) workspaceBuildReadiness(ctx context.Context, userID string) buildReadiness {
	deps := h.workspaceBuild
	if deps == nil {
		return buildReadiness{reason: buildReasonAssistantNotReady}
	}
	projection, err := deps.Assistant(ctx, userID)
	if err != nil || projection == nil ||
		(projection.State != personalassistant.APIStateActive && projection.State != personalassistant.APIStatePaused) {
		return buildReadiness{reason: buildReasonAssistantNotReady}
	}
	// Sessions live beside the assistant's knowledge; without a readable
	// sidecar there is nowhere to keep a build.
	if _, err := deps.Store.Read(ctx, userID); err != nil {
		return buildReadiness{reason: buildReasonAssistantNotReady, projection: projection}
	}
	model, err := deps.ResolveModel(ctx, projection.GlobalAgentProfile)
	if err != nil || model.Provider == nil {
		return buildReadiness{reason: buildReasonNoModel, projection: projection}
	}
	return buildReadiness{available: true, projection: projection, model: model}
}

func (h *Handler) getWorkspaceBuildAvailability(w http.ResponseWriter, r *http.Request) {
	readiness := h.workspaceBuildReadiness(r.Context(), h.workspaceBuildUserID(r.Context()))
	body := map[string]any{"available": readiness.available}
	if !readiness.available {
		body["reason"] = readiness.reason
	} else {
		// Whether the pane may offer Add folder and Add link (each seam is
		// wired).
		body["folders"] = h.workspaceBuild.Folders != nil
		body["links"] = h.workspaceBuild.Links != nil
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, body)
}

func respondBuildUnavailable(w http.ResponseWriter, reason string) {
	_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
		"error":  "Your assistant can’t help with this right now.",
		"code":   "unavailable",
		"reason": reason,
	})
}

// buildSessionView is a session as every response carries it: the stored
// session plus what is read fresh for it, never stored with it. Plan is the
// host's setup plan for a recognized folder.
type buildSessionView struct {
	*personalassistant.WorkspaceBuildSession
	Plan *personalassistant.BuildFolderPlan `json:"plan,omitempty"`
	// SetupRun is the run Set it up started, line by line.
	SetupRun *buildSetupRunView `json:"setup_run,omitempty"`
	// SetupResult is read from the canonical source journal, never resumed.
	SetupResult *personalassistant.FolderOfferView `json:"setup_result,omitempty"`
	// FolderExpiresAt bounds an ephemeral selection, not an intact retained
	// review. A lost review uses an expired sentinel and the safe reason below.
	FolderExpiresAt       *time.Time `json:"folder_expires_at,omitempty"`
	FolderNeedsPickReason string     `json:"folder_needs_pick_reason,omitempty"`
	// FolderPath is the legacy/inbox-placement local UI hold. Ordinary review
	// paths are omitted; no path enters the session or model observation.
	FolderPath string `json:"folder_path,omitempty"`
	// GroupPrerequisite is the group the drafted blueprint must be created
	// inside (workspaceBuildGroupPrerequisite).
	GroupPrerequisite *templateGroupRequirementPlan `json:"group_prerequisite,omitempty"`
	// InstallProvider offers the Home's plugin the plan waits on, when this
	// build can install it (POST …/home-provider).
	InstallProvider *buildInstallProvider `json:"install_provider,omitempty"`
}

type buildInstallProvider struct {
	Name string `json:"name"`
}

func (h *Handler) respondBuildSession(ctx context.Context, w http.ResponseWriter, status int, session *personalassistant.WorkspaceBuildSession, extra map[string]any) {
	var view any = session
	if session != nil {
		userID := h.workspaceBuildUserID(ctx)
		public := *session
		// Surface SQL acceptance even if a process stopped before mirroring it
		// in the draft. The next status read reconciles the same operation.
		if session.PlacementSource != nil && session.ManagerCreation == nil && session.Draft.Blank {
			if id, err := h.acceptedCreationForBuild(ctx, userID, session.ID); err == nil && id != "" {
				if op, err := h.readWorkspaceCreationOperation(ctx, userID, id); err == nil {
					public.ManagerCreation = managerAcceptance(op, session)
				}
			}
		}
		public.Staffing = session.Staffing.Public()
		public.SelectedStaffing = nil // private source witnesses never leave the host
		built := buildSessionView{
			WorkspaceBuildSession: &public,
			Plan:                  h.workspaceBuildPlan(ctx, userID, nil, session),
			SetupRun:              h.readBuildSetupRun(ctx, userID, nil, session),
		}
		if session.Status == personalassistant.WorkspaceBuildCreated && session.CreatedWorkspaceID != "" && h.workspaceBuild != nil {
			if reader, ok := h.workspaceBuild.Folders.(interface {
				ReadSoftwareResult(context.Context, string, string, string) (*personalassistant.FolderOfferView, error)
			}); ok {
				if result, err := reader.ReadSoftwareResult(ctx, userID, session.ID, session.CreatedWorkspaceID); err == nil {
					built.SetupResult = result
				}
			}
		}
		if session.Folder != nil && (session.Status == personalassistant.WorkspaceBuildOpen || session.Status == personalassistant.WorkspaceBuildPreparing) {
			expires := session.Folder.Observation.ScannedAt.Add(foldercontext.SelectionTTL).UTC()
			deps := h.workspaceBuild
			if deps != nil && deps.Folders != nil && deps.Assistant != nil {
				projection, err := deps.Assistant(ctx, userID)
				if err == nil && projection != nil {
					target := buildFolderTarget(userID, projection, session.ID)
					if session.Folder.Recognition != nil && session.Folder.Recognition.OfferID != "" {
						target = personalassistant.BuildReviewTarget(target, session.ID)
					}
					root, resolveErr := deps.Folders.ResolveRoot(ctx, target, session.Folder.Observation.ID)
					if resolveErr != nil || strings.TrimSpace(root) == "" {
						// The TTL is an upper bound: restart, removal or a changed
						// assistant scope can lose the held selection sooner.
						expires = time.Unix(0, 0).UTC()
					} else {
						built.FolderPath = root
					}
					if reviews, ok := deps.Folders.(interface {
						BuildFolderReviewState(context.Context, foldercontext.Target, string) (bool, string)
					}); ok {
						// This adapter may resolve from private persistence even if
						// a second metadata read fails. Never serialize that root.
						if session.PlacementSource == nil {
							built.FolderPath = ""
						}
						if retained, reason := reviews.BuildFolderReviewState(ctx, target, session.Folder.Observation.ID); retained {
							built.FolderPath = "" // saved review paths are server-only
							built.FolderNeedsPickReason = reason
							if reason == "" {
								expires = time.Time{} // no observation TTL on review authority
							} else {
								expires = time.Unix(0, 0).UTC()
							}
						}
					}
				}
			}
			if !expires.IsZero() {
				built.FolderExpiresAt = &expires
			}
		}
		if h.workspaceBuild != nil && h.workspaceBuild.HomeProvider != nil && session.Status == personalassistant.WorkspaceBuildOpen &&
			buildWaitsOnProvider(built.Plan) && session.Folder != nil && session.Folder.Recognition.Recognized() &&
			session.Folder.Recognition.HomeProviderKey != "" {
			name := strings.TrimSpace(session.Folder.Recognition.HomeProviderName)
			if name == "" {
				name = strings.TrimSpace(built.Plan.UnavailableSubject)
			}
			built.InstallProvider = &buildInstallProvider{Name: name}
		}
		// A plan one install away sets its group up itself once installed.
		if built.InstallProvider == nil {
			built.GroupPrerequisite = h.workspaceBuildGroupPrerequisite(ctx, userID, session, built.Plan)
		}
		view = built
	}
	body := map[string]any{"session": view}
	for key, value := range extra {
		body[key] = value
	}
	_ = orihttp.RespondJSON(w, status, body)
}

func decodeBuildBody(w http.ResponseWriter, r *http.Request, target any) bool {
	if r.Body == nil {
		_ = orihttp.RespondBadRequest(w, "Request body is required")
		return false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, workspaceBuildMaxBody))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		_ = orihttp.RespondBadRequest(w, "Invalid build request")
		return false
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		_ = orihttp.RespondBadRequest(w, "Invalid build request")
		return false
	}
	return true
}

type createBuildRequest struct {
	EntryPoint   string `json:"entry_point"`
	ParentID     string `json:"parent_id,omitempty"`
	FirstMessage string `json:"first_message,omitempty"`
}

// Opening the dialog synchronizes form defaults (including the Blank roster)
// and can advance the step/version without the user doing anything. Those
// writes aren't a draft to resume. Explicit edits, even clears, and any
// conversation, attachment or in-flight setup must keep the resume choice.
func buildNeedsResume(s *personalassistant.WorkspaceBuildSession) bool {
	if s.TurnCount > 0 || s.FirstRequest != "" || len(s.Transcript) > 0 || len(s.EditedFields) > 0 {
		return true
	}
	if s.Status != personalassistant.WorkspaceBuildOpen || s.PlacementSource != nil || s.Setup != nil || s.Preparation != nil ||
		s.Folder != nil || s.Link != nil || s.InferenceID != "" || s.FolderRequestID != "" || s.LinkRequestID != "" ||
		s.Proposal != nil || s.Staffing != nil || s.TeamPatch != nil || s.PendingQuestion != nil || s.Retry != nil {
		return true
	}
	// Keep material choices in older drafts too, even without edit markers.
	d := s.Draft
	return d.Name != "" || d.TemplateID != "" || d.Description != "" || d.Mission != "" || d.Color != "" ||
		len(d.Tags) > 0 || len(d.BlueprintInputs) > 0 || len(d.WorkspaceBootstrap) > 0 || len(d.ProjectConnection) > 0 ||
		(d.WorkspacePreset != "" && d.WorkspacePreset != "general")
}

// createWorkspaceBuildSession starts a build, or returns the one already
// open: there is at most one open build per user (FR10).
func (h *Handler) createWorkspaceBuildSession(w http.ResponseWriter, r *http.Request) {
	var req createBuildRequest
	if !decodeBuildBody(w, r, &req) {
		return
	}
	entryPoint := strings.TrimSpace(req.EntryPoint)
	if !workspaceBuildEntryPoints[entryPoint] {
		_ = orihttp.RespondBadRequest(w, "This opener does not build with the assistant")
		return
	}
	message := strings.TrimSpace(req.FirstMessage)
	if utf8.RuneCountInString(message) > personalassistant.WorkspaceBuildMaxText {
		_ = orihttp.RespondBadRequest(w, "The message is too long")
		return
	}
	ctx := r.Context()
	userID := h.workspaceBuildUserID(ctx)
	readiness := h.workspaceBuildReadiness(ctx, userID)
	if !readiness.available {
		respondBuildUnavailable(w, readiness.reason)
		return
	}
	deps := h.workspaceBuild
	now := deps.Store.Now()
	groups := h.workspaceBuildGroups(ctx, userID)
	fresh := personalassistant.WorkspaceBuildSession{
		ID: uuid.NewString(), Status: personalassistant.WorkspaceBuildOpen, Version: 1,
		CreatedAt: now, UpdatedAt: now, EntryPoint: entryPoint,
		Assistant: personalassistant.BuildAssistant{
			DisplayName: strings.TrimSpace(readiness.projection.DisplayName),
			Appearance:  readiness.projection.Appearance.Clone(),
		},
		Transcript:   []personalassistant.BuildTranscriptEntry{},
		FurthestStep: 1,
	}
	// A pad or a hub inside a group opens with that group as the placement;
	// only one of the user's own groups is kept.
	for _, group := range groups {
		if group.ID == strings.TrimSpace(req.ParentID) {
			fresh.Draft.ParentID = group.ID
		}
	}
	var existing *personalassistant.WorkspaceBuildSession
	var resume bool
	_, err := deps.Store.Mutate(ctx, userID, func(doc *personalassistant.WorkspaceBuildDocument) error {
		existing = nil
		if h.filingRetired() {
			doc.RetireFilingDraft(now)
		}
		if open := doc.Open(); open != nil {
			resume = buildNeedsResume(open)
			if !resume && (open.EntryPoint != entryPoint || open.Draft.ParentID != fresh.Draft.ParentID) {
				// An untouched draft belongs to this opener, not to the map/group
				// it happened to be opened from last time. Fence other tabs' writes.
				open.EntryPoint, open.Draft.ParentID = entryPoint, fresh.Draft.ParentID
				open.Touch(now)
			}
			copied := cloneBuildSession(*open)
			copied.CreateNow = false // Resume observes state, never replays an action.
			existing = &copied
			return nil
		}
		doc.Add(fresh)
		return nil
	})
	if err != nil {
		logger.Warn("Workspace build could not start", logger.Fields{"error": err})
		respondBuildUnavailable(w, buildReasonAssistantNotReady)
		return
	}
	opened, statusOnOpen := &fresh, http.StatusCreated
	if existing != nil {
		if resume {
			h.respondBuildSession(ctx, w, http.StatusOK, existing, map[string]any{"resumed": true})
			return
		}
		opened, statusOnOpen = existing, http.StatusOK
	} else {
		logger.Info("Workspace build started", logger.Fields{"session_id": fresh.ID, "entry_point": entryPoint, "first_message": message != ""})
	}
	if message == "" {
		h.respondBuildSession(ctx, w, statusOnOpen, opened, nil)
		return
	}
	session, status, code := h.runWorkspaceBuildTurn(ctx, userID, opened.ID, buildTurnRequest{Text: message, Version: opened.Version}, readiness)
	if session == nil {
		_ = orihttp.RespondJSON(w, status, map[string]any{"error": "The build could not continue.", "code": code})
		return
	}
	h.respondBuildSession(ctx, w, statusOnOpen, session, nil)
}

type buildTurnRequest struct {
	Intent        string `json:"intent,omitempty"`
	ProposalID    string `json:"proposal_id,omitempty"`
	Attempt       int    `json:"attempt,omitempty"`
	RetryProposal bool   `json:"retry,omitempty"`
	Text          string `json:"text,omitempty"`
	ChoiceID      string `json:"choice_id,omitempty"`
	Version       int64  `json:"version"`
	// Auto marks a turn the client sends on the user's behalf (after they
	// switched the blueprint on the form); it is never their request.
	Auto bool `json:"auto,omitempty"`
}

func (h *Handler) postWorkspaceBuildTurn(w http.ResponseWriter, r *http.Request, id string) {
	var req buildTurnRequest
	if !decodeBuildBody(w, r, &req) {
		return
	}
	req.Text = strings.TrimSpace(req.Text)
	req.ChoiceID = strings.TrimSpace(req.ChoiceID)
	if !validBuildTurnRequest(req) {
		_ = orihttp.RespondBadRequest(w, "Send a message, a choice, or a current folder proposal request")
		return
	}
	if utf8.RuneCountInString(req.Text) > personalassistant.WorkspaceBuildMaxText {
		_ = orihttp.RespondBadRequest(w, "The message is too long")
		return
	}
	if req.ChoiceID == buildChoiceChooseFolder {
		_ = orihttp.RespondBadRequest(w, "Choosing a folder happens on the form")
		return
	}
	ctx := r.Context()
	userID := h.workspaceBuildUserID(ctx)
	readiness := h.workspaceBuildReadiness(ctx, userID)
	if !readiness.available {
		respondBuildUnavailable(w, readiness.reason)
		return
	}
	if req.Intent != "" {
		owner, err := h.buildPreparationOwner(ctx)
		if err != nil || owner != userID {
			respondBuildUnavailable(w, buildReasonAssistantNotReady)
			return
		}
	}
	session, status, code := h.runWorkspaceBuildTurn(ctx, userID, id, req, readiness)
	if session == nil {
		_ = orihttp.RespondJSON(w, status, map[string]any{"error": buildErrorText(code), "code": code})
		return
	}
	h.respondBuildSession(r.Context(), w, http.StatusOK, session, nil)
}

func buildErrorText(code string) string {
	switch code {
	case "version":
		return "The build changed since you last saw it."
	case "not_found":
		return "Build session not found."
	case "closed":
		return "This build is no longer open."
	case "choice":
		return "That choice is no longer offered."
	case "proposal":
		return "This suggestion is no longer current. Review the attached folder, or retry its current suggestion."
	case "selection":
		return "The folder selection expired. Attach it again; your draft is kept."
	case "staffing_review_changed":
		return errStaffingReviewChanged.Error()
	default:
		return "The build could not continue."
	}
}

// errBuildTurn carries an HTTP status and a stable code out of a store mutation.
type errBuildTurn struct {
	status int
	code   string
}

func (e errBuildTurn) Error() string { return e.code }

// runWorkspaceBuildTurn records the user's answer, asks the model, and applies
// what the host accepts (FR13). The user's turn is stored before the model is
// called, so a failed call never loses it.
func (h *Handler) runWorkspaceBuildTurn(ctx context.Context, userID, id string, req buildTurnRequest, readiness buildReadiness) (*personalassistant.WorkspaceBuildSession, int, string) {
	deps := h.workspaceBuild
	// A recognized folder's plan is read before the turn is staged: a Needs
	// line whose states changed is part of what the model hears, and a ready
	// plan fixes what the reply may set.
	var plan *personalassistant.BuildFolderPlan
	plannedFor := ""
	if doc, err := deps.Store.Read(ctx, userID); err == nil {
		if current := doc.Session(id); current != nil && current.Folder != nil {
			plan = h.workspaceBuildPlan(ctx, userID, readiness.projection, current)
			plannedFor = current.Folder.Observation.ID
		}
	}
	automatic := req.Intent == buildIntentSuggestFolder
	if automatic {
		doc, err := deps.Store.Read(ctx, userID)
		if err != nil {
			return nil, http.StatusServiceUnavailable, "unavailable"
		}
		if doc.Session(id) == nil {
			return nil, http.StatusNotFound, "not_found"
		}
		if !h.buildProposalSelectionCurrent(ctx, userID, readiness.projection, doc.Session(id)) {
			return nil, http.StatusConflict, "selection"
		}
	}
	var staged personalassistant.WorkspaceBuildSession
	inferenceID := uuid.NewString()
	admitted := false
	_, err := deps.Store.Mutate(ctx, userID, func(doc *personalassistant.WorkspaceBuildDocument) error {
		session := doc.Session(id)
		if session == nil {
			return errBuildTurn{http.StatusNotFound, "not_found"}
		}
		if session.Status != personalassistant.WorkspaceBuildOpen {
			return errBuildTurn{http.StatusConflict, "closed"}
		}
		if err := h.checkUnacceptedCreationBuild(ctx, userID, id); err != nil {
			return err
		}
		admitted = false
		now := deps.Store.Now()
		if automatic {
			var err error
			admitted, err = stageBuildProposal(session, req, now)
			if err != nil {
				return err
			}
			if !admitted {
				staged = cloneBuildSession(*session)
				staged.CreateNow = false
				return nil
			}
		} else {
			if session.Version != req.Version {
				return errBuildTurn{http.StatusConflict, "version"}
			}
			if plan != nil && session.Folder != nil && session.Folder.Observation.ID == plannedFor {
				noteBuildNeeds(session, plan, now)
			}
			// A retry retains its original authority; Auto cannot become a
			// user confirmation merely because it was retried without Auto.
			if err := stageBuildUserTurn(session, req, now); err != nil {
				return err
			}
			retry := session.Retry
			session.InvalidateBuildInference(true)
			session.Retry = retry
			admitted = true
		}
		session.InferenceID = inferenceID
		session.Touch(now)
		staged = cloneBuildSession(*session)
		return nil
	})
	if err != nil {
		var turnErr errBuildTurn
		if errors.As(err, &turnErr) {
			return nil, turnErr.status, turnErr.code
		}
		logger.Warn("Workspace build turn could not be stored", logger.Fields{"session_id": id, "error": err})
		return nil, http.StatusServiceUnavailable, "unavailable"
	}

	if !admitted {
		return &staged, http.StatusOK, ""
	}
	catalog, catalogErr := deps.Catalog(ctx, userID)
	if catalogErr != nil {
		logger.Warn("Workspace build catalog unavailable", logger.Fields{"session_id": id, "error": catalogErr})
	}
	validation := buildValidation{
		catalog:      offerableCatalog(catalog),
		groups:       h.workspaceBuildGroups(ctx, userID),
		staffing:     h.workspaceBuildStaffing(ctx, userID, &staged, offerableCatalog(catalog)),
		nameTaken:    func(name string) bool { return h.workspaceNameTaken(ctx, name) },
		modelOK:      deps.ModelAvailable,
		proposalOnly: automatic || req.Auto || (staged.Retry != nil && staged.Retry.Auto) || staged.Folder != nil,
	}
	if validation.staffing != nil {
		for _, candidate := range validation.staffing.input.Roster.Candidates {
			validation.agents = append(validation.agents, buildSavedAgent{Name: candidate.Name})
		}
	} else {
		validation.agents = h.workspaceBuildAgents(ctx, userID)
	}
	if plan != nil && plan.Ready && staged.Folder != nil && staged.Folder.Observation.ID == plannedFor {
		validation.plan = plan
	} else if buildWaitsOnProvider(plan) && deps.HomeProvider != nil && staged.Folder != nil && staged.Folder.Observation.ID == plannedFor {
		validation.waitsOn = strings.TrimSpace(plan.UnavailableSubject)
	}
	outcome := h.askWorkspaceBuildModel(ctx, readiness, &staged, validation)
	selectionCurrent := !automatic || h.buildProposalSelectionCurrent(ctx, userID, readiness.projection, &staged)

	var result personalassistant.WorkspaceBuildSession
	_, err = deps.Store.Mutate(ctx, userID, func(doc *personalassistant.WorkspaceBuildDocument) error {
		session := doc.Session(id)
		if session == nil {
			return errBuildTurn{http.StatusNotFound, "not_found"}
		}
		if session.Status != personalassistant.WorkspaceBuildOpen {
			return errBuildTurn{http.StatusConflict, "closed"}
		}
		if err := h.checkUnacceptedCreationBuild(ctx, userID, id); err != nil {
			return err
		}
		if session.InferenceID != staged.InferenceID || session.ContextVersion != staged.ContextVersion {
			result = cloneBuildSession(*session)
			result.CreateNow = false
			return nil
		}
		if !selectionCurrent {
			outcome = buildOutcome{kind: "failure"}
		}
		// Explicit edits, including empty/back-to-original values, win.
		filtered := withoutOwnedBuildFields(withoutFormEdits(outcome, staged.Draft, session.Draft), staged, *session, automatic)
		// The automatic follow-up to a manual blueprint switch re-staffs
		// only. It is not permission to replace the user's blueprint or brief.
		if staged.Retry != nil && staged.Retry.Auto && filtered.kind == "reply" {
			set := "none"
			if filtered.reply.Patch.sets(buildFieldTeam) {
				set = buildFieldTeam
			}
			filtered.reply.Patch.Set = []string{set}
		}
		finishBuildTurn(session, filtered, validation, deps.Store.Now())
		session.InferenceID = ""
		if automatic {
			session.CreateNow, session.Retry = false, nil
			switch outcome.kind {
			case "failure":
				session.Proposal.Status = "failed"
				// Proposal Retry is not an ordinary transcript choice.
				session.PendingQuestion = nil
				session.Transcript[len(session.Transcript)-1].Choices = nil
			default:
				session.Proposal.Status = "ready"
				if session.PendingQuestion != nil {
					session.Proposal.Status = "clarifying"
				}
			}
		}
		result = cloneBuildSession(*session)
		return nil
	})
	if err != nil {
		var turnErr errBuildTurn
		if errors.As(err, &turnErr) {
			return nil, turnErr.status, turnErr.code
		}
		logger.Warn("Workspace build turn could not be saved", logger.Fields{"session_id": id, "error": err})
		return nil, http.StatusServiceUnavailable, "unavailable"
	}
	logger.Info("Workspace build turn", logger.Fields{
		"session_id": id, "turn": result.TurnCount, "outcome": outcome.kind,
		"applied": len(result.Applied), "refused": len(result.Rejections), "asked": result.PendingQuestion != nil,
	})
	return &result, http.StatusOK, ""
}

// stageBuildUserTurn appends the user's answer: their text, or the label of
// the chip they chose. "Try again" replays the stored answer instead.
func stageBuildUserTurn(session *personalassistant.WorkspaceBuildSession, req buildTurnRequest, now time.Time) error {
	if req.ChoiceID == buildChoiceTryAgain {
		if session.Retry == nil {
			return errBuildTurn{http.StatusConflict, "choice"}
		}
		markBuildChoice(session, buildChoiceTryAgain)
		session.PendingQuestion = nil
		return nil
	}
	text := req.Text
	retry := &personalassistant.BuildRetry{Text: req.Text, Auto: req.Auto}
	if req.ChoiceID != "" {
		question := session.PendingQuestion
		label := ""
		if question != nil {
			for _, choice := range question.Choices {
				if choice.ID == req.ChoiceID {
					label = choice.Label
				}
			}
		}
		if label == "" {
			return errBuildTurn{http.StatusConflict, "choice"}
		}
		markBuildChoice(session, req.ChoiceID)
		text = label
		retry = &personalassistant.BuildRetry{ChoiceID: req.ChoiceID, Text: label}
	}
	if req.Auto {
		session.Append(personalassistant.BuildTranscriptEntry{Role: personalassistant.BuildRoleForm, Text: text, Host: true, At: now})
	} else {
		session.Append(personalassistant.BuildTranscriptEntry{Role: personalassistant.BuildRoleUser, Text: text, At: now})
		session.TurnCount++
	}
	session.PendingQuestion = nil
	if session.FirstRequest == "" && req.ChoiceID == "" && !req.Auto {
		session.FirstRequest = truncateRunes(text, personalassistant.WorkspaceBuildMaxFirstRequest)
	}
	session.Retry = retry
	return nil
}

// withoutFormEdits drops, from a reply, the fields the user changed on the
// form while the model was working (before is the draft the model saw, after
// the draft now). Everything else in the reply still applies.
func withoutFormEdits(outcome buildOutcome, before, after personalassistant.BuildDraft) buildOutcome {
	if outcome.kind != "reply" {
		return outcome
	}
	edited := map[string]bool{
		buildFieldBlueprint:   before.Blank != after.Blank || before.TemplateID != after.TemplateID,
		buildFieldName:        before.Name != after.Name,
		buildFieldDescription: before.Description != after.Description,
		buildFieldGoal:        before.Mission != after.Mission,
		buildFieldInputs:      !reflect.DeepEqual(before.BlueprintInputs, after.BlueprintInputs),
		buildFieldParent:      before.ParentID != after.ParentID,
		buildFieldTags:        !reflect.DeepEqual(before.Tags, after.Tags),
		buildFieldColor:       before.Color != after.Color,
		buildFieldTeam: !sameBuildTeamJSON(before.RoleStaffing, after.RoleStaffing) ||
			!reflect.DeepEqual(before.ExistingAgentNames, after.ExistingAgentNames),
	}
	patch := outcome.reply.Patch
	kept := []string{}
	dropped := false
	for _, field := range []string{
		buildFieldBlueprint, buildFieldName, buildFieldDescription, buildFieldGoal, buildFieldInputs, buildFieldParent,
		buildFieldAskFolder, buildFieldTeam, buildFieldTags, buildFieldColor,
	} {
		if !patch.sets(field) {
			continue
		}
		if edited[field] {
			dropped = true
			continue
		}
		kept = append(kept, field)
	}
	if !dropped {
		return outcome
	}
	if len(kept) == 0 {
		// An empty list reads as "whatever is filled in"; this one names
		// nothing, so the reply sets nothing.
		kept = []string{"none"}
	}
	patch.Set = kept
	outcome.reply.Patch = patch
	return outcome
}

// markBuildChoice records which chip answered the newest question.
func markBuildChoice(session *personalassistant.WorkspaceBuildSession, choiceID string) {
	for i := len(session.Transcript) - 1; i >= 0; i-- {
		entry := &session.Transcript[i]
		if entry.Role != personalassistant.BuildRoleAssistant || len(entry.Choices) == 0 {
			continue
		}
		for _, choice := range entry.Choices {
			if choice.ID == choiceID {
				entry.Chosen = choiceID
				return
			}
		}
		return
	}
}

func offerableCatalog(catalog []WorkspaceBuildCatalogEntry) []WorkspaceBuildCatalogEntry {
	out := make([]WorkspaceBuildCatalogEntry, 0, len(catalog))
	validation := buildValidation{}
	for _, entry := range catalog {
		if strings.TrimSpace(entry.Template.ID) == "" || !validation.offerable(entry) {
			continue
		}
		// Building requires a hired assistant, who already has its Personal
		// HQ; that blueprint is not something to build a second of.
		if entry.Template.ID == personalhq.PersonalHQTemplateID {
			continue
		}
		// A Home carrier makes the group a workspace lives in, not the
		// workspace. The server's build catalog leaves them out already; this
		// keeps any catalog from offering one to the model.
		if entry.Template.ProgramHomeOwner != nil {
			continue
		}
		out = append(out, entry)
	}
	return out
}

// buildOutcome is what one turn's model work produced.
type buildOutcome struct {
	kind  string // "reply", "substitute", "failure"
	reply buildReply
	// substitute holds the fixed question's blueprint choices.
	substitute []WorkspaceBuildCatalogEntry
}

// askWorkspaceBuildModel asks the model, and holds it to the rule that every
// turn patches or asks (FR22): a reply that does neither is retried once with
// a nudge, and then replaced by a fixed question with the three closest
// blueprints as chips. The first reply to a description must also set the
// blueprint, the name, and the description.
func (h *Handler) askWorkspaceBuildModel(ctx context.Context, readiness buildReadiness, session *personalassistant.WorkspaceBuildSession, validation buildValidation) buildOutcome {
	ctx, cancel := context.WithTimeout(ctx, workspaceBuildModelTimeout)
	defer cancel()
	input := buildPromptInput{
		AssistantName: session.Assistant.DisplayName,
		Session:       session,
		Catalog:       validation.catalog,
		Agents:        validation.agents,
		Groups:        validation.groups,
		Plan:          validation.plan,
		WaitsOn:       validation.waitsOn,
		ProposalOnly:  validation.proposalOnly,
		Staffing:      validation.staffing,
	}
	if readiness.model.Provider == nil || !readiness.model.Provider.Capabilities().SupportsIsolatedChat {
		// A native provider without an enforceable no-tools mode may still
		// build manually, but receives no roster ranking data or authority.
		input.Staffing = nil
	}
	messages := buildMessages(session)
	prompted := cloneBuildSession(*session)
	input.Session = &prompted
	for attempt := 0; attempt < 2; attempt++ {
		input.Nudge = attempt > 0
		reply, err := callBuildModel(ctx, readiness.model, buildSystemPrompt(input), messages, input.Staffing != nil)
		if err != nil {
			logger.Warn("Workspace build model call failed", logger.Fields{"session_id": session.ID, "attempt": attempt + 1, "reason": "provider_or_schema"})
			return buildOutcome{kind: "failure"}
		}
		if input.Staffing == nil {
			reply.Staffing.Roles = nil
		}
		if validation.proposalOnly {
			reply.CreateNow = false
		}
		works, refused := buildReplyDoesWork(session, reply, validation)
		if works {
			return buildOutcome{kind: "reply", reply: reply}
		}
		// The retry hears what the host refused, so it can fix it rather
		// than repeat it.
		prompted.Rejections = refused
	}
	return buildOutcome{kind: "substitute", substitute: closestBlueprints(validation.catalog, session, 3)}
}

// buildReplyDoesWork applies the reply to a copy of the session and reports
// whether anything was accepted or a question was asked, with what the host
// refused.
func buildReplyDoesWork(session *personalassistant.WorkspaceBuildSession, reply buildReply, validation buildValidation) (bool, []personalassistant.BuildRejection) {
	scratch := cloneBuildSession(*session)
	result := applyBuildReply(&scratch, reply.Patch, validation)
	asked := strings.TrimSpace(reply.Ask.Question) != "" || result.askFolder
	// "Create it" is work of its own once the user has seen the form: the
	// flag alone, with nothing left to set, is the user's instruction carried
	// out, not talk to be retried and replaced.
	creating := reply.CreateNow && session.TurnCount > 1 && !validation.proposalOnly
	if !result.changed() && !asked && !creating {
		return false, result.rejections
	}
	// The first answer to the user's description sets the essentials. With a
	// host plan the blueprint is the plan's, so the name and description are.
	if session.TurnCount == 1 && !session.Draft.HasBlueprint() {
		draft := scratch.Draft
		ok := (draft.HasBlueprint() || validation.plan != nil) && strings.TrimSpace(draft.Name) != "" && strings.TrimSpace(draft.Description) != ""
		return ok, result.rejections
	}
	return true, result.rejections
}

func cloneBuildSession(session personalassistant.WorkspaceBuildSession) personalassistant.WorkspaceBuildSession {
	data, err := json.Marshal(session)
	if err != nil {
		return session
	}
	var copied personalassistant.WorkspaceBuildSession
	if err := json.Unmarshal(data, &copied); err != nil {
		return session
	}
	return copied
}

// closestBlueprints ranks the catalog against what the user has said.
func closestBlueprints(catalog []WorkspaceBuildCatalogEntry, session *personalassistant.WorkspaceBuildSession, limit int) []WorkspaceBuildCatalogEntry {
	var said strings.Builder
	for _, entry := range session.Transcript {
		if entry.Role == personalassistant.BuildRoleUser {
			said.WriteString(entry.Text)
			said.WriteString(" ")
		}
	}
	ranked := relevantCatalog(catalog, said.String())
	if len(ranked) > limit {
		ranked = ranked[:limit]
	}
	return ranked
}

// finishBuildTurn writes the turn's outcome into the stored session.
func finishBuildTurn(session *personalassistant.WorkspaceBuildSession, outcome buildOutcome, validation buildValidation, now time.Time) {
	session.CreateNow = false
	session.Ready = false
	session.AskFolder = false
	session.Applied = nil
	chipPrefix := fmt.Sprintf("c%d-", session.TurnCount)
	switch outcome.kind {
	case "failure":
		finishBuildStaffing(session, outcome, validation.staffing)
		choices := []personalassistant.BuildChoice{{ID: buildChoiceTryAgain, Label: buildCopyTryAgain}}
		session.Append(personalassistant.BuildTranscriptEntry{
			Role: personalassistant.BuildRoleAssistant, Text: buildCopyModelFailure, Choices: choices, Fixed: true, At: now,
		})
		session.PendingQuestion = &personalassistant.BuildQuestion{Question: buildCopyModelFailure, Choices: choices, AllowFreeText: true}
		session.Touch(now)
		return
	case "substitute":
		choices := make([]personalassistant.BuildChoice, 0, len(outcome.substitute))
		for i, entry := range outcome.substitute {
			choices = append(choices, personalassistant.BuildChoice{ID: fmt.Sprintf("%s%d", chipPrefix, i+1), Label: truncateRunes(entry.Template.Name, 60)})
		}
		session.Append(personalassistant.BuildTranscriptEntry{
			Role: personalassistant.BuildRoleAssistant, Text: buildCopySubstitute, Choices: choices, Fixed: true, At: now,
		})
		session.PendingQuestion = &personalassistant.BuildQuestion{Question: buildCopySubstitute, Choices: choices, AllowFreeText: true}
		session.Rejections = nil
		session.Retry = nil
		session.Touch(now)
		return
	}

	reply := outcome.reply
	before := session.Draft
	result := applyBuildReply(session, reply.Patch, validation)
	session.Rejections = result.rejections
	session.Applied = result.applied
	session.AskFolder = result.askFolder
	session.Ready = reply.Ready
	// "Create it" counts only once the user has seen a filled form: never on
	// the first turn, even when that first message says to create (the Ask
	// tab's confirmation promises a check before anything is created).
	session.CreateNow = reply.CreateNow && session.TurnCount > 1 && !validation.proposalOnly
	finishBuildStaffing(session, outcome, validation.staffing)
	if result.teamPatch != nil {
		result.teamPatch = session.TeamPatch
	}
	session.Retry = nil
	mergeBuildWhy(session, before, reply.Why)
	session.Alternatives = buildAlternatives(reply.Alternatives, validation, session.Draft.TemplateID)

	question := strings.TrimSpace(reply.Ask.Question)
	var choices []personalassistant.BuildChoice
	switch {
	case result.askFolder:
		choices = []personalassistant.BuildChoice{
			{ID: buildChoiceChooseFolder, Label: buildCopyChooseFolder},
			{ID: buildChoiceNoFolder, Label: buildCopyNoFolder},
		}
		if question == "" {
			question = buildCopyFolderAsk
		}
	case question != "":
		for i, choice := range reply.Ask.Choices {
			label := truncateRunes(choice.Label, 60)
			if label == "" || len(choices) == 4 {
				continue
			}
			// The model's ids never reach the browser (FR44).
			choices = append(choices, personalassistant.BuildChoice{ID: fmt.Sprintf("%s%d", chipPrefix, i+1), Label: label})
		}
	}
	question = truncateRunes(question, personalassistant.WorkspaceBuildMaxSay)
	say := truncateRunes(reply.Say, personalassistant.WorkspaceBuildMaxSay)
	if len(session.Rejections) > buildMaxRejections {
		session.Rejections = session.Rejections[:buildMaxRejections]
	}
	// The model wrote its line before the host checked the proposal, so a
	// refused part gets a fixed note rather than standing as a claim, and a
	// team change is stated as the form now holds it.
	if note := buildRefusalNote(result.rejections); note != "" {
		say = strings.TrimSpace(say + " " + note)
	}
	if result.teamPatch != nil {
		if receipt := buildTeamReceipt(result.teamPatch, validation, session.Draft); receipt != "" {
			say = strings.TrimSpace(say + " " + receipt)
		}
	}
	text := strings.TrimSpace(say + " " + question)
	if say != "" && question != "" && strings.Contains(say, question) {
		text = say
	}
	if text == "" {
		text = "Done."
	}
	// The line, with the host's notes, must fit the store's bound for one entry.
	text = truncateRunes(text, personalassistant.WorkspaceBuildMaxText)
	session.Append(personalassistant.BuildTranscriptEntry{Role: personalassistant.BuildRoleAssistant, Text: text, Choices: choices, At: now})
	if question != "" {
		session.PendingQuestion = &personalassistant.BuildQuestion{
			Question: question, Choices: choices, AllowFreeText: reply.Ask.AllowFreeText || len(choices) == 0 || result.askFolder,
		}
	} else {
		session.PendingQuestion = nil
	}
	session.FurthestStep = max(session.FurthestStep, buildDraftStep(session))
	session.Touch(now)
}

// buildTeamReceipt states the team the host accepted, in the form's terms:
// "On the form: Briefing Editor — Luna; Researcher — a new agent, Scout added."
// It is written from the accepted patch, never from the model's sentence.
func buildTeamReceipt(team *personalassistant.BuildTeamPatch, validation buildValidation, draft personalassistant.BuildDraft) string {
	if team == nil {
		return ""
	}
	if team.Mode == "agentless" {
		return "On the form: no agents."
	}
	labels := map[string]string{}
	if template, ok := validation.currentTemplate(draft); ok {
		for _, role := range buildRoleDeclarations(template) {
			labels[role.RoleID] = role.Label
		}
	}
	parts := []string{}
	for _, role := range team.Roles {
		label := labels[role.RoleID]
		if label == "" {
			label = role.RoleID
		}
		if role.Mode == "assign" {
			parts = append(parts, fmt.Sprintf("%s — %s", label, role.AgentName))
		} else {
			parts = append(parts, fmt.Sprintf("%s — a new agent, “%s”", label, role.AgentName))
		}
	}
	for _, name := range team.SavedAgents {
		parts = append(parts, name+" added")
	}
	if len(parts) == 0 {
		return ""
	}
	return "On the form: " + strings.Join(parts, "; ") + "."
}

// buildRefusalNote names, in plain words, the parts of the form the host did
// not accept this turn: "(The form didn't take the team yet — I'll adjust it.)"
func buildRefusalNote(rejections []personalassistant.BuildRejection) string {
	parts := []string{}
	seen := map[string]bool{}
	folder := ""
	for _, rejection := range rejections {
		field := rejection.Field
		part := ""
		switch {
		case field == buildFieldAskFolder:
			// A folder this blueprint cannot link has one fixed way forward. A
			// question refused because a folder is already attached needs no
			// note: the next turn's prompt says so.
			if rejection.Reason == buildReasonNoFolder {
				folder = buildCopyFolderLater
			}
		case field == buildFieldBlueprint:
			part = "the blueprint"
		case field == buildFieldName:
			part = "the name"
		case field == buildFieldDescription:
			part = "the description"
		case strings.HasPrefix(field, buildFieldInputs):
			part = "a setting"
		case field == buildFieldParent:
			part = "the group"
		case strings.HasPrefix(field, buildFieldTeam):
			part = "the team"
		case field == buildFieldTags:
			part = "the tags"
		case field == buildFieldColor:
			part = "the color"
		}
		if part != "" && !seen[part] {
			seen[part] = true
			parts = append(parts, part)
		}
	}
	note := ""
	switch len(parts) {
	case 0:
	case 1:
		note = fmt.Sprintf("(The form didn’t take %s yet — I’ll adjust it.)", parts[0])
	default:
		note = fmt.Sprintf("(The form didn’t take %s or %s yet — I’ll adjust them.)",
			strings.Join(parts[:len(parts)-1], ", "), parts[len(parts)-1])
	}
	return strings.TrimSpace(note + " " + folder)
}

// buildDraftStep is the step the draft has reached, for resuming; the wizard's
// own gates still decide when the user can actually move on.
func buildDraftStep(session *personalassistant.WorkspaceBuildSession) int {
	draft := session.Draft
	switch {
	case !draft.HasBlueprint():
		return 1
	case strings.TrimSpace(draft.Name) == "" || strings.TrimSpace(draft.Description) == "":
		return 2
	case session.TeamPatch == nil && len(draft.RoleStaffing) == 0 && len(draft.ExistingAgentNames) == 0:
		return 3
	default:
		return 4
	}
}

var buildWhySections = map[string]bool{"blueprint": true, "details": true, "team": true, "placement": true}

func ordinaryUnattachedBuild(session *personalassistant.WorkspaceBuildSession) bool {
	return session.Folder == nil && session.Link == nil && session.PlacementSource == nil &&
		session.NeedsHome == nil && !strings.HasPrefix(session.Draft.TemplateID, "plugin:")
}

// Ordinary preview explanations are bound to one unambiguous accepted
// blueprint choice. Other section text has no field/role witness, and the
// team's actual effects are described by the roster and final receipt.
func mergeBuildWhy(session *personalassistant.WorkspaceBuildSession, before personalassistant.BuildDraft, whys []buildReplyWhy) {
	if ordinaryUnattachedBuild(session) {
		id := session.Draft.TemplateID
		changed := before.TemplateID != id || before.Blank != session.Draft.Blank
		if !changed {
			session.Why = slices.DeleteFunc(session.Why, func(why personalassistant.BuildWhy) bool {
				return why.BlueprintID == "" || why.BlueprintID != id ||
					before.Description != session.Draft.Description || before.Mission != session.Draft.Mission
			})
			return
		}
		session.Why = nil
		if id == "" || session.Draft.Blank || utf8.RuneCountInString(id) > 256 || !slices.Contains(session.Applied, "blueprint") {
			return
		}
		var reason string
		seen := false
		for _, why := range whys {
			if !strings.EqualFold(strings.TrimSpace(why.Section), "blueprint") {
				continue
			}
			if seen {
				return // Multiple explanations do not identify a single choice.
			}
			seen, reason = true, truncateRunes(why.Text, 300)
		}
		if reason != "" {
			session.Why = []personalassistant.BuildWhy{{Section: "blueprint", Text: reason, BlueprintID: id}}
		}
		return
	}
	// Leave the attachment and group owners' existing explanation behavior.
	replaced := map[string]bool{}
	incoming := []personalassistant.BuildWhy{}
	for _, why := range whys {
		section := strings.ToLower(strings.TrimSpace(why.Section))
		text := truncateRunes(why.Text, 300)
		if !buildWhySections[section] || text == "" {
			continue
		}
		replaced[section] = true
		incoming = append(incoming, personalassistant.BuildWhy{Section: section, Text: text})
	}
	kept := []personalassistant.BuildWhy{}
	for _, why := range session.Why {
		if !replaced[why.Section] {
			kept = append(kept, why)
		}
	}
	merged := append(kept, incoming...)
	if len(merged) > 8 {
		merged = merged[len(merged)-8:]
	}
	session.Why = merged
}

func buildAlternatives(proposed []buildReplyAlternate, validation buildValidation, chosen string) []personalassistant.BuildAlternative {
	out := []personalassistant.BuildAlternative{}
	for _, alternative := range proposed {
		entry, ok := validation.lookup(alternative.BlueprintID)
		if !ok || entry.Template.ID == chosen || len(out) == 2 {
			continue
		}
		out = append(out, personalassistant.BuildAlternative{
			BlueprintID: entry.Template.ID, Label: entry.Template.Name, Reason: truncateRunes(alternative.Reason, 200),
		})
	}
	return out
}

// workspaceBuildAgents are the saved agents the assistant may assign.
func (h *Handler) workspaceBuildAgents(ctx context.Context, userID string) []buildSavedAgent {
	if h.agentStore == nil {
		return nil
	}
	out := []buildSavedAgent{}
	// The same source-aware projection as ranking, never composite name
	// resolution (which can answer with a workspace-private copy).
	for _, candidate := range h.workspaceBuildRoster(ctx, userID).Candidates {
		out = append(out, buildSavedAgent{Name: candidate.Name})
	}
	return out
}

// workspaceBuildGroups are the user's active groups.
func (h *Handler) workspaceBuildGroups(ctx context.Context, userID string) []buildGroup {
	if h.store == nil {
		return nil
	}
	rows, err := h.store.ListWorkspaces(ctx)
	if err != nil {
		return nil
	}
	out := []buildGroup{}
	for i := range rows {
		ws := &rows[i]
		if !ws.IsGroup() || ws.Status == session.WorkspaceStatusTrashed || ws.Status == session.WorkspaceStatusMissing {
			continue
		}
		if ws.OwnerUserID != "" && ws.OwnerUserID != userID {
			continue
		}
		out = append(out, buildGroup{ID: ws.ID, Name: ws.Name})
		if len(out) == 50 {
			break
		}
	}
	return out
}

// createdBuildDraft is the part of a create request that "How this was set
// up" describes: what was actually created, whatever the session last heard.
func createdBuildDraft(req createWorkspaceRequest) personalassistant.BuildDraft {
	draft := personalassistant.BuildDraft{
		TemplateID:         strings.TrimSpace(req.TemplateID),
		Blank:              req.Blank,
		ParentID:           strings.TrimSpace(req.ParentID),
		ExistingAgentNames: append([]string(nil), req.ExistingAgentNames...),
	}
	if len(req.RoleStaffing) > 0 {
		if data, err := json.Marshal(req.RoleStaffing); err == nil {
			draft.RoleStaffing = data
		}
	}
	return draft
}

// finishWorkspaceBuild closes the build a create finished (FR28): the session
// is marked created with the workspace id, and the workspace's provenance
// records how it was set up, from the create request itself. A session id
// that is unknown, belongs to another user's store, or is already closed is
// logged and ignored; a create is never refused over it.
func (h *Handler) finishWorkspaceBuild(ctx context.Context, sessionID, workspaceID string, created personalassistant.BuildDraft) {
	sessionID, workspaceID = strings.TrimSpace(sessionID), strings.TrimSpace(workspaceID)
	deps := h.workspaceBuild
	if sessionID == "" || workspaceID == "" || deps == nil {
		return
	}
	var finished personalassistant.WorkspaceBuildSession
	recorded := false
	_, err := deps.Store.Mutate(ctx, h.workspaceBuildUserID(ctx), func(doc *personalassistant.WorkspaceBuildDocument) error {
		recorded = false
		session := doc.Session(sessionID)
		if session == nil {
			return errBuildTurn{http.StatusNotFound, "not_found"}
		}
		if session.Status == personalassistant.WorkspaceBuildCreated && session.CreatedWorkspaceID == workspaceID {
			// A retried create: the record was written the first time, from
			// the session before it settled.
			recorded = true
			return nil
		}
		if session.Status != personalassistant.WorkspaceBuildOpen && session.Status != personalassistant.WorkspaceBuildPreparing {
			return errBuildTurn{http.StatusConflict, "closed"}
		}
		session.Status = personalassistant.WorkspaceBuildCreated
		session.CreatedWorkspaceID = workspaceID
		session.PendingQuestion = nil
		session.CreateNow = false
		session.Touch(deps.Store.Now())
		finished = cloneBuildSession(*session)
		session.Settle()
		return nil
	})
	if err != nil {
		logger.Info("Workspace build not recorded for a create", logger.Fields{"session_id": sessionID, "workspace_id": workspaceID, "reason": err.Error()})
		return
	}
	h.closeBuildFolderReviews(ctx, sessionID)
	if recorded {
		return
	}
	logger.Info("Workspace build created", logger.Fields{"session_id": sessionID, "workspace_id": workspaceID, "turns": finished.TurnCount})
	if h.workspaceTaskStore == nil {
		return
	}
	summary := buildSummaryFor(finished, created)
	// The link goes in after every create step, then its line joins the
	// summary, which states what was actually done.
	if link := finished.Link; link != nil {
		if decision := h.recordCreateWorkspaceBuildLink(ctx, workspaceID, link.Observation, created); decision != nil {
			summary.Decisions = append(summary.Decisions, *decision)
		}
	}
	if err := h.workspaceTaskStore.Update(workspaceID, func(w *agentworkspace.Workspace) error {
		provenance := w.GetTemplateProvenance()
		if provenance == nil {
			provenance = &agentworkspace.TemplateProvenance{}
		}
		provenance.BuildSummary = summary
		w.SetTemplateProvenance(provenance)
		return nil
	}); err != nil {
		logger.Warn("Workspace build summary could not be recorded", logger.Fields{"workspace_id": workspaceID, "error": err})
	}
}

// buildSummaryFor is the "How this was set up" record: the assistant, the
// user's own request, and the reasons behind each choice, never the whole
// conversation. created is the create request: the assistant's reason for a
// blueprint or a placement the user then changed is not kept.
func buildSummaryFor(session personalassistant.WorkspaceBuildSession, created personalassistant.BuildDraft) *agentworkspace.BuildSummary {
	summary := &agentworkspace.BuildSummary{
		AssistantName: session.Assistant.DisplayName,
		SessionID:     session.ID,
		CreatedAt:     session.UpdatedAt,
		TurnCount:     session.TurnCount,
		UserRequest:   truncateRunes(session.FirstRequest, personalassistant.WorkspaceBuildMaxFirstRequest),
	}
	stale := map[string]bool{
		"blueprint": created.Blank != session.Draft.Blank || created.TemplateID != session.Draft.TemplateID,
		"placement": created.ParentID != session.Draft.ParentID,
	}
	// The team line states the team the workspace was created with, taken from
	// the create request itself; the model's own sentence about the team may
	// not match what the user finally confirmed.
	team := teamDecisionFromDraft(created)
	stale["team"] = team != ""
	for _, why := range session.Why {
		if stale[why.Section] || (ordinaryUnattachedBuild(&session) &&
			(why.Section != "blueprint" || why.BlueprintID == "" || why.BlueprintID != created.TemplateID)) {
			continue
		}
		summary.Decisions = append(summary.Decisions, agentworkspace.BuildDecision{Section: why.Section, Text: why.Text})
	}
	if team != "" {
		summary.Decisions = append(summary.Decisions, agentworkspace.BuildDecision{Section: "team", Text: team})
	}
	// The folder line states what Create linked: the folder attached in the
	// pane, which a create with a lost pick refuses rather than drops.
	if folder := session.Folder; folder != nil {
		summary.Decisions = append(summary.Decisions, agentworkspace.BuildDecision{
			Section: "folder", Text: fmt.Sprintf("Linked the folder “%s” you attached.", folder.Observation.Folder),
		})
	}
	return summary
}

// teamDecisionFromDraft says who staffs the workspace, from the role staffing
// and saved teammates the create request carried.
func teamDecisionFromDraft(draft personalassistant.BuildDraft) string {
	parts := []string{}
	var staffing []struct {
		RoleID string `json:"role_id"`
		Mode   string `json:"mode"`
		Name   string `json:"name"`
	}
	_ = json.Unmarshal(draft.RoleStaffing, &staffing)
	for _, fill := range staffing {
		role := humanizeRoleID(fill.RoleID)
		name := strings.TrimSpace(fill.Name)
		if role == "" || name == "" {
			continue
		}
		if fill.Mode == "assign" {
			parts = append(parts, fmt.Sprintf("%s: %s", role, name))
		} else {
			parts = append(parts, fmt.Sprintf("%s: a new agent, “%s”", role, name))
		}
	}
	for _, name := range draft.ExistingAgentNames {
		if name = strings.TrimSpace(name); name != "" && !strings.Contains(strings.Join(parts, "\n"), ": "+name) {
			parts = append(parts, name+" joins the team")
		}
	}
	return strings.Join(parts, "; ")
}

// humanizeRoleID reads a role id as words: "research-lead" → "Research lead".
func humanizeRoleID(id string) string {
	words := strings.ReplaceAll(strings.TrimSpace(id), "-", " ")
	if words == "" {
		return ""
	}
	return strings.ToUpper(words[:1]) + words[1:]
}

// workspaceNameTaken applies the create path's duplicate-folder rule to a
// name before it reaches the form, so the assistant can propose another.
func (h *Handler) workspaceNameTaken(ctx context.Context, name string) bool {
	return h.workspaceSlugOccupied(ctx, strings.ToLower(workspaceSlugFor(name)), "")
}
