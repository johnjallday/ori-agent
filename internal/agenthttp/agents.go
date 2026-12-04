package agenthttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/cliagent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/platform"
	"github.com/johnjallday/ori-agent/internal/skills"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// SessionPurger removes sessions tied to a deleted agent so the UI cannot
// resolve stale references. Implemented by the session HybridStore.
type SessionPurger interface {
	DeleteSessionsByAgent(ctx context.Context, agentName string) (int, error)
}

// MapPositionStore keeps the Agent Map's saved coordinates in step with an
// agent's lifecycle. Implemented by agentmap.SQLiteStore.
//
// It is deliberately the narrowest possible seam: two methods, both about where
// a tile sits. The map cannot be read from here, and nothing about an agent can
// be written through it (agents-page-ux FR-57, FR-58).
type MapPositionStore interface {
	DeletePositions(ctx context.Context, names ...string) error
	RenamePosition(ctx context.Context, oldName, newName string) error
}

// validAgentNameRegex defines the allowed characters for agent names
// Only alphanumeric, underscores, hyphens, and spaces are allowed
var validAgentNameRegex = regexp.MustCompile(`^[a-zA-Z0-9_\- ]+$`)

const (
	minAgentNameLength = 1
	maxAgentNameLength = 100
)

// validateAgentName validates that an agent name is safe for filesystem operations
func validateAgentName(name string) error {
	if len(name) < minAgentNameLength {
		return fmt.Errorf("agent name cannot be empty")
	}
	if len(name) > maxAgentNameLength {
		return fmt.Errorf("agent name too long (max %d characters)", maxAgentNameLength)
	}
	if !validAgentNameRegex.MatchString(name) {
		return fmt.Errorf("agent name contains invalid characters (only alphanumeric, spaces, underscores, and hyphens allowed)")
	}
	return nil
}

// isReservedAgentName reports a name a new agent may not take: one an exact
// /api/agents/<name> route already answers.
func isReservedAgentName(name string) bool {
	name = strings.TrimSpace(name)
	return strings.EqualFold(name, "catalog") || strings.EqualFold(name, "hire")
}

func cloneAgentEvolution(ag *agent.Agent) *types.AgentEvolution {
	if ag == nil || ag.Evolution == nil {
		return nil
	}
	copy := *ag.Evolution
	copy.EnsureDefaults()
	return &copy
}

func cloneRoutingProfile(profile *types.AgentRoutingProfile) *types.AgentRoutingProfile {
	if profile == nil {
		return nil
	}

	copy := *profile
	if len(profile.MatchPhrases) > 0 {
		copy.MatchPhrases = append([]string{}, profile.MatchPhrases...)
	}
	if len(profile.ExampleRequests) > 0 {
		copy.ExampleRequests = append([]string{}, profile.ExampleRequests...)
	}
	if len(profile.Domains) > 0 {
		copy.Domains = append([]string{}, profile.Domains...)
	}
	if len(profile.ExternalSystems) > 0 {
		copy.ExternalSystems = append([]string{}, profile.ExternalSystems...)
	}
	return &copy
}

type Handler struct {
	State            store.Store
	ActivityLogger   *ActivityLogger
	cliAgentRegistry *cliagent.CLIAgentRegistry
	workspaceStore   workspace.Store
	sessionPurger    SessionPurger
	mapPositions     MapPositionStore
	// claudeSync returns read-only synced ~/.claude data for the Claude Code
	// agent (or nil when disabled). Injected so agenthttp stays decoupled from
	// the externalagents package.
	claudeSync func() any
	// codexSync returns read-only synced ~/.codex data for the Codex agent (or
	// nil when disabled). Injected so agenthttp stays decoupled from the
	// externalagents package.
	codexSync func() any
	// modelCategoryStore resolves a catalog entry's model tier to a concrete
	// configured model for catalog-create. Nil is a safe no-op (falls back to
	// the store's default model).
	modelCategoryStore ModelCategoryReader
	// skillsManager enables a catalog entry's starter skills at catalog-create
	// time. Nil is a safe no-op (no starter skills applied).
	skillsManager *skills.Manager
	support       personalAssistantSupportClassifier
	// desktopOpener opens an agent's folder in Finder ("Show in Finder").
	desktopOpener platform.DesktopOpener
	// editCarrier carries a model or prompt edit into the workspace copies Ori
	// keeps in step with the agent (see carried_edits.go).
	editCarrier EditCarrier
	// hireRecords keeps hires from the Agents page (agents_hire.go); hireMu
	// runs one hire at a time so a repeated request id finds the first.
	hireRecords personalassistant.HireRecordStore
	// hireProposals keeps the assistant's conversation offers; a hire whose
	// request id is a proposal's id marks that proposal hired.
	hireProposals           personalassistant.HireProposalStore
	hireConversationAllowed func(context.Context, string, string) bool
	hireLookStarter         HireLookStarter
	runnableModel           RunnableModelChooser
	hireWorkspaces          HireWorkspaces
	hireMu                  sync.Mutex
	// systemModel is Settings → System Model, which the assistant's
	// conversations run on; a model edit on a system-model agent is mirrored
	// into it (system_model_mirror.go). providers vets the mirrored provider.
	systemModel SystemModelWriter
	providers   ProviderAvailability
	// deletedWorkspaceManager reports whether an own manager's workspace can
	// no longer come back, for the Agents page's "Manager of a deleted
	// workspace" label. Worked out on each list, by the same rule the startup
	// tidy uses. Nil labels nothing.
	deletedWorkspaceManager func(context.Context, *agent.WorkspaceManagerProvenance) bool
}

// SetDeletedWorkspaceManagerCheck wires the rule behind the "Manager of a
// deleted workspace" label.
func (h *Handler) SetDeletedWorkspaceManagerCheck(check func(context.Context, *agent.WorkspaceManagerProvenance) bool) {
	h.deletedWorkspaceManager = check
}

func New(state store.Store) *Handler {
	return &Handler{
		State:          state,
		ActivityLogger: nil, // Will be set by server initialization
	}
}

// SetCLIAgentRegistry wires the CLI agent registry so auto-detected
// CLI agents appear in the main agent list.
func (h *Handler) SetCLIAgentRegistry(r *cliagent.CLIAgentRegistry) {
	h.cliAgentRegistry = r
}

// SetWorkspaceStore wires the workspace store so workspace-scoped entry
// agents can be annotated in the /api/agents list response. Clients such as
// the sidebar use the annotation to hide agents that belong to a workspace.
func (h *Handler) SetWorkspaceStore(s workspace.Store) {
	h.workspaceStore = s
}

// SetSessionPurger wires the session store so that deleting an agent also
// removes its chat sessions (and dependent rows). Without this the UI can
// keep referring to a deleted agent through restored session state.
func (h *Handler) SetSessionPurger(p SessionPurger) {
	h.sessionPurger = p
}

// SetMapPositionStore wires the Agent Map's coordinate store so an agent's
// lifecycle keeps its saved tile position in step: a delete removes it, and a
// rename carries it across.
//
// Optional by design. Unwired, deleting an agent leaves a row the map's read
// path already ignores, and renaming one loses a position rather than moving a
// tile somewhere wrong.
func (h *Handler) SetMapPositionStore(s MapPositionStore) {
	h.mapPositions = s
}

func (h *Handler) SetPersonalAssistantSupport(reader personalAssistantSupportReader, provider userprofile.UserProvider) {
	h.support = personalAssistantSupportClassifier{reader: reader, provider: provider}
}

// SetClaudeSyncProvider wires a provider of read-only ~/.claude data, attached
// to the Claude Code agent's detail response when available.
func (h *Handler) SetClaudeSyncProvider(provider func() any) {
	h.claudeSync = provider
}

// SetCodexSyncProvider wires a provider of read-only ~/.codex data, attached
// to the Codex agent's detail response when available.
func (h *Handler) SetCodexSyncProvider(provider func() any) {
	h.codexSync = provider
}

// ServeHTTP dispatches /api/agents requests by HTTP method; each verb is
// handled by a dedicated method below.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		h.handleGet(w, r)
	case http.MethodPost:
		h.handleCreate(w, r)
	case http.MethodPut:
		orihttp.WriteJSON(w, map[string]any{
			"success":    false,
			"deprecated": true,
			"message":    "Global agent switching is deprecated. Use Assistant sessions or pin a specialist to a specific session instead.",
		})
		return
	case http.MethodPatch:
		h.handleUpdate(w, r)
	case http.MethodDelete:
		h.handleDelete(w, r)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// handleGet serves GET /api/agents (list) and GET /api/agents/{name}
// (detail, falling back to CLI agent details for auto-detected CLIs).
func (h *Handler) handleGet(w http.ResponseWriter, r *http.Request) {
	// Check if requesting a specific agent: /api/agents/{name} or /api/agents?name=...
	agentName := orihttp.GetPathParamOrQuery(r, "/api/agents/", "name")

	// If specific agent requested, return its details
	if agentName != "" {
		// Looked up exactly: the retired assistant's old names are no longer
		// redirected, so a name resolves only to an agent the person has.
		agent, resolvedName, ok := store.ResolveAgent(h.State, agentName)
		if ok && agent != nil {
			agentName = resolvedName
		}
		if !ok || agent == nil {
			// Check if it's a CLI agent
			if resp, found := h.getCLIAgentDetail(agentName); found {
				orihttp.WriteJSON(w, resp)
				return
			}
			orihttp.NotFound(w, "Agent not found")
			return
		}

		response := map[string]any{
			"name":              agentName,
			"role":              agent.Role,
			"capabilities":      agent.Capabilities,
			"status":            agent.Status,
			"model":             agent.Settings.Model,
			"temperature":       agent.Settings.Temperature,
			"provider":          agent.Settings.Provider,
			"reasoning_effort":  agent.Settings.EffectiveReasoningEffort(agent.Settings.Provider),
			"max_output_tokens": agent.Settings.MaxOutputTokens,
			"system_prompt":     agent.Settings.SystemPrompt,
			"allow_web_search":  agent.Settings.IsWebSearchAllowed(),
			"metadata":          agent.Metadata,
			"appearance":        appearanceForAgent(agent),
			"evolution":         cloneAgentEvolution(agent),
			"version":           agentConfigVersion(agent),
			"source":            "user",
		}
		// Tells an editor this model is the System Model, so it can say so
		// before the user changes it.
		if h.isSystemModelAgent(r.Context(), agentName) {
			response["system_model_linked"] = true
		}
		memberships := workspace.AgentWorkspaceMemberships(h.workspaceStore)
		if role := h.support.classify(r.Context(), agentName, memberships[strings.ToLower(agentName)].Workspaces); role != "" {
			response["presentation_role"] = role
		}
		orihttp.WriteJSON(w, response)
		return
	}

	// Otherwise, return list of all agents
	names := h.State.ListAgents()

	// Per-agent workspace membership (lowercase agent name → attached
	// workspaces), computed from the metadata-only cache. Every referenced
	// definition is annotated with workspace_count + workspaces; scope is no
	// longer used to hide workspace entry agents (PRD FR1/FR2).
	memberships := workspace.AgentWorkspaceMemberships(h.workspaceStore)

	// Build agent details list
	type AgentInfo struct {
		Name           string                   `json:"name"`
		Source         string                   `json:"source"`
		Scope          string                   `json:"scope,omitempty"`
		WorkspaceID    string                   `json:"workspace_id,omitempty"`
		WorkspaceCount int                      `json:"workspace_count"`
		Workspaces     []workspace.WorkspaceRef `json:"workspaces,omitempty"`
		Status         types.AgentStatus        `json:"status,omitempty"`
		Evolution      *types.AgentEvolution    `json:"evolution,omitempty"`
		// Appearance travels with the light-weight list too, so a picker or a
		// session header can render an agent without a second round trip per
		// row (FR-49/FR-104).
		Appearance       map[string]any `json:"appearance"`
		PresentationRole string         `json:"presentation_role,omitempty"`
		// Origin: see AgentListItem.Origin.
		Origin *store.AgentOrigin `json:"origin,omitempty"`
		// DeletedWorkspaceManager: this agent is the own manager of a
		// workspace that can no longer come back, and nothing else uses it.
		// The page labels it and offers Remove (its ordinary delete).
		DeletedWorkspaceManager bool `json:"deleted_workspace_manager,omitempty"`
	}
	annotate := func(info AgentInfo) AgentInfo {
		if m, ok := memberships[strings.ToLower(strings.TrimSpace(info.Name))]; ok {
			info.WorkspaceCount = m.Count
			info.Workspaces = m.Workspaces
			info.PresentationRole = h.support.classify(r.Context(), info.Name, m.Workspaces)
			for _, ref := range m.Workspaces {
				if ref.EntryPoint {
					info.WorkspaceID = ref.ID
					break
				}
			}
		}
		return info
	}
	agentInfos := make([]AgentInfo, 0, len(names))
	for _, name := range names {
		agent, ok := h.State.GetAgent(name)
		if ok && agent != nil {
			info := annotate(AgentInfo{
				Name:       name,
				Source:     "user",
				Status:     agent.Status,
				Evolution:  cloneAgentEvolution(agent),
				Appearance: appearanceForAgent(agent),
				Origin:     originFor(h.State, name),
			})
			// Only an agent of the user's own that nothing lists can be
			// removed, so only it is labelled; a workspace's own copy never is.
			if h.deletedWorkspaceManager != nil && agent.WorkspaceManager != nil && info.WorkspaceCount == 0 &&
				(info.Origin == nil || info.Origin.Source != store.SourceWorkspace) {
				info.DeletedWorkspaceManager = h.deletedWorkspaceManager(r.Context(), agent.WorkspaceManager)
			}
			agentInfos = append(agentInfos, info)
		} else {
			// Fallback for agents that couldn't be loaded
			agentInfos = append(agentInfos, annotate(AgentInfo{
				Name:       name,
				Source:     "user",
				Appearance: appearanceForAgent(nil),
			}))
		}
	}

	// Append auto-detected CLI agents
	if h.cliAgentRegistry != nil {
		for _, info := range h.cliAgentRegistry.List() {
			if !info.Available {
				continue
			}
			agentInfos = append(agentInfos, AgentInfo{
				Name:       cliAgentDisplayName(info.Backend),
				Source:     "cli",
				Status:     getCLIAgentOperationalStatus(info.Backend),
				Appearance: appearanceForAgent(nil),
			})
		}
	}

	orihttp.WriteJSON(w, map[string]any{
		"agents": agentInfos,
	})
}

// handleCreate serves POST /api/agents.
func (h *Handler) handleCreate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name            string                     `json:"name"`
		Role            string                     `json:"role,omitempty"`
		Model           string                     `json:"model,omitempty"`
		Temperature     float64                    `json:"temperature,omitempty"`
		SystemPrompt    string                     `json:"system_prompt,omitempty"`
		Description     string                     `json:"description,omitempty"`
		Tags            []string                   `json:"tags,omitempty"`
		Favorite        bool                       `json:"favorite,omitempty"`
		LLMProvider     string                     `json:"llm_provider,omitempty"`
		ReasoningEffort string                     `json:"reasoning_effort,omitempty"`
		MaxOutputTokens int                        `json:"max_output_tokens,omitempty"`
		AllowWebSearch  *bool                      `json:"allow_web_search,omitempty"`
		RoutingProfile  *types.AgentRoutingProfile `json:"routing_profile,omitempty"`
		// CatalogRole selects a Role Catalog entry (see internal/agentcatalog)
		// instead of the free-form fields above: role, model, and starter
		// prompt/skills come from the entry. Domain is Specialist-only.
		CatalogRole string `json:"catalog_role,omitempty"`
		Domain      string `json:"domain,omitempty"`
		// Appearance is the optional visual configuration chosen during
		// creation. Skipping it is a first-class path: the agent simply renders
		// the deterministic generated portrait until someone changes it (FR-4).
		//
		// An upload cannot be part of this request — the file has nowhere to go
		// until the agent exists — so a create-time upload is a second call to
		// the agent-scoped upload endpoint (FR-46).
		Appearance *appearanceRequest `json:"appearance,omitempty"`
	}
	if !parseAgentRequest(w, r, &req) {
		return
	}
	logger.Debug("CreateAgent request", logger.Fields{
		"name": req.Name, "model": req.Model, "temperature": req.Temperature,
		"catalog_role": req.CatalogRole,
	})

	if isReservedAgentName(req.Name) {
		orihttp.BadRequest(w, "reserved agent name")
		return
	}

	// Validate agent name
	if err := validateAgentName(req.Name); err != nil {
		logger.Error("CreateAgent error: invalid agent name", logger.Fields{"error": err})
		orihttp.BadRequest(w, err.Error())
		return
	}

	if strings.TrimSpace(req.CatalogRole) != "" {
		h.handleCatalogCreate(w, req.Name, req.CatalogRole, req.Domain)
		return
	}

	reasoningEffort, err := normalizeAgentReasoningEffort(req.LLMProvider, req.Model, req.ReasoningEffort)
	if err != nil {
		logger.Error("CreateAgent error: invalid reasoning effort", logger.Fields{"error": err})
		orihttp.BadRequest(w, err.Error())
		return
	}

	// Validate the appearance before the agent exists, so a bad selection is a
	// clean 400 rather than a half-configured agent left behind.
	createAppearance, err := applyAppearanceRequest(nil, req.Appearance)
	if err != nil {
		orihttp.BadRequest(w, err.Error())
		return
	}

	// Build config from request
	config := &store.CreateAgentConfig{
		Role:            types.AgentRole(req.Role),
		Model:           req.Model,
		Temperature:     req.Temperature,
		SystemPrompt:    req.SystemPrompt,
		LLMProvider:     req.LLMProvider,
		ReasoningEffort: reasoningEffort,
		MaxOutputTokens: req.MaxOutputTokens,
		AllowWebSearch:  req.AllowWebSearch,
	}

	logger.Debug("Creating agent", logger.Fields{"agent": req.Name})
	if err := h.State.CreateAgent(req.Name, config); err != nil {
		logger.Error("CreateAgent error", logger.Fields{"error": err})
		if errors.Is(err, store.ErrAgentRootUnavailable) {
			WriteAgentStoreError(w, "Failed to create agent", err)
			return
		}
		orihttp.BadRequest(w, err.Error())
		return
	}

	// Persist metadata and appearance in the same successful creation flow as
	// the rest of the configuration, so a chosen source is never lost between
	// creating the agent and opening it.
	//
	// Appearance is written unconditionally rather than behind the "did the user
	// supply anything?" check the metadata fields use: every agent must resolve
	// to a non-nil Appearance, and the default Generated object is exactly what a
	// request that omitted the field asked for (FR-4).
	if created, ok := h.State.GetAgent(req.Name); ok && created != nil {
		if created.Metadata == nil {
			created.Metadata = &types.AgentMetadata{}
		}
		created.Metadata.Description = req.Description
		created.Metadata.Tags = req.Tags
		created.Metadata.Favorite = req.Favorite
		created.Metadata.RoutingProfile = cloneRoutingProfile(req.RoutingProfile)
		created.Appearance = createAppearance
		if err := h.State.SetAgent(req.Name, created); err != nil {
			logger.Error("Failed to set metadata", logger.Fields{"err": err})
		}
	}

	logger.Info("Agent created successfully", logger.Fields{"agent": req.Name})

	// Log activity
	if h.ActivityLogger != nil {
		details := map[string]any{
			"model":       req.Model,
			"description": req.Description,
		}
		if err := h.ActivityLogger.LogActivity(req.Name, types.ActivityEventCreated, details, ""); err != nil {
			logger.Error("Failed to log activity", logger.Fields{"err": err})
		}
	}

	// Echoing the canonical appearance lets a create-then-upload flow stage its
	// next call without a second GET, and lets a client see the server-assigned
	// catalog version it could not choose itself (FR-49/FR-59).
	orihttp.Success(w, map[string]any{
		"success":    true,
		"message":    "Agent '" + req.Name + "' created successfully",
		"appearance": appearancePayload(createAppearance),
	})
}

// handleUpdate serves PATCH /api/agents/{name}: a partial update of core
// settings and metadata, including rename.
func (h *Handler) handleUpdate(w http.ResponseWriter, r *http.Request) {
	// PATCH /api/agents/:name - Update agent metadata
	agentName := orihttp.RequirePathParamOrQuery(w, r, "/api/agents/", "name")
	if agentName == "" {
		return
	}

	// CLI agents are read-only
	if h.isCLIAgent(agentName) {
		orihttp.BadRequest(w, "CLI agents are built-in and cannot be modified")
		return
	}

	// Existence only: every read of the definition below is of the store's
	// protected copy, never this live record.
	if existing, ok := h.State.GetAgent(agentName); !ok || existing == nil {
		orihttp.NotFound(w, "Agent not found")
		return
	}
	// Refused before anything below mutates the record: an agent only a
	// workspace holds is that workspace's copy, edited there.
	if owned := workspaceOwnedAgent(h.State, agentName); owned != nil {
		WriteAgentStoreError(w, "Failed to update agent", owned)
		return
	}

	// Parse update request
	var req struct {
		Name *string `json:"name,omitempty"`
		agentUpdateFields
		// ExpectedVersion is the optimistic-concurrency token the client received
		// from GET /api/agents/{name}. When present and no longer matching the
		// stored agent, the update is rejected as stale (PRD FR13). Omitted =
		// no concurrency check (back-compat for existing callers).
		ExpectedVersion *string `json:"expected_version,omitempty"`
		// ConfirmSharedEdit acknowledges that this edit changes a definition
		// shared by multiple workspaces (PRD FR9). Required when the agent is
		// attached to >1 workspace and a shared-definition field is being
		// changed; the server re-checks membership at write time so API callers
		// cannot bypass the UI warning.
		ConfirmSharedEdit *bool `json:"confirm_shared_edit,omitempty"`
	}
	if !parseAgentRequest(w, r, &req) {
		return
	}

	// A request that is already stale is refused first, so the user is never
	// asked to confirm a shared change that could not be applied anyway.
	if req.ExpectedVersion != nil {
		if err := checkExpectedVersion(h.State, agentName, *req.ExpectedVersion); err != nil {
			writeAgentMutationError(w, agentName, err)
			return
		}
	}

	// Workspace membership drives the shared-edit / rename guards (PRD FR9/FR10).
	// They apply to every agent, a workspace manager included. Computed once
	// from the metadata-only cache.
	membership := workspace.WorkspaceMembershipFor(h.workspaceStore, agentName)

	// Shared-edit confirmation: changing a field that lives on the shared
	// definition affects every attached workspace. When attached to more than
	// one workspace, require explicit confirmation and re-check here so a direct
	// PATCH cannot skip the warning.
	// Appearance lives on the shared definition — this project deliberately adds
	// no per-workspace override (FR-43) — so changing it is visible in every
	// workspace the agent is attached to and gets the same confirmation as a
	// prompt or model change (FR-42).
	touchesSharedDefinition := req.SystemPrompt != nil || req.Model != nil || req.LLMProvider != nil ||
		req.Role != nil || req.Tags != nil ||
		req.RoutingProfile != nil || req.Temperature != nil || req.ReasoningEffort != nil ||
		req.MaxTokens != nil || req.AllowWebSearch != nil || !req.Appearance.isEmpty()
	confirmed := req.ConfirmSharedEdit != nil && *req.ConfirmSharedEdit
	if membership.Count > 1 && touchesSharedDefinition && !confirmed {
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error":           "shared_agent_edit_requires_confirmation",
			"message":         fmt.Sprintf("%q is attached to %d workspaces — this change affects all of them. Resend with confirm_shared_edit=true to proceed.", agentName, membership.Count),
			"workspace_count": membership.Count,
			"workspaces":      membership.Workspaces,
		})
		return
	}

	// Every rename refusal is decided before anything is written, so a refused
	// rename never leaves the request's other fields half-saved.
	wantsRename := req.Name != nil && *req.Name != "" && *req.Name != agentName
	if wantsRename {
		// A hired assistant that has not built Personal HQ yet owns this profile
		// but is attached to no workspace, so the attachment guard below cannot
		// see it. Renaming it here would fork the relationship's identity.
		if h.support.protectsHiredProfile(r.Context(), agentName) {
			_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
				"error":       hiredProfileGuardCode,
				"message":     hiredProfileGuardMessage,
				"next_action": personalassistant.NextActionBuildHQ,
			})
			return
		}

		// Agent identity is still the bare name, so renaming an attached
		// definition would strand every workspace that references the old name
		// (PRD FR10). Block it; users create a new definition instead.
		if membership.Count > 0 {
			_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
				"error":           "attached_agent_rename_blocked",
				"message":         fmt.Sprintf("%q is attached to %d workspace(s) and cannot be renamed. Create a new agent and attach it instead.", agentName, membership.Count),
				"workspace_count": membership.Count,
				"workspaces":      membership.Workspaces,
			})
			return
		}

		// Validate the new agent name
		if err := validateAgentName(*req.Name); err != nil {
			orihttp.BadRequest(w, err.Error())
			return
		}

		if _, exists := h.State.GetAgent(*req.Name); exists {
			_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
				"error":   "agent_name_taken",
				"code":    "agent_name_taken",
				"message": "Agent with that name already exists",
			})
			return
		}
	}

	// The edit is applied to a private copy inside the store's protected
	// operation: the version check, every validation, and the durable write all
	// see the same authoritative record, and a refusal at any step changes
	// nothing anyone else can read (agent-reliable-editing A1/A2).
	committed, err := store.MutateDefinition(h.State, agentName, func(draft *agent.Agent) error {
		// Stale-edit guard (PRD FR13): the version the caller loaded must still be
		// the stored one. Omitted = no check (back-compat for older callers).
		if req.ExpectedVersion != nil {
			if current := agentConfigVersion(draft); *req.ExpectedVersion != current {
				return &staleAgentEditError{current: current}
			}
		}
		return applyAgentUpdate(draft, &req.agentUpdateFields)
	})
	if err != nil {
		writeAgentMutationError(w, agentName, err)
		return
	}
	committedVersion := agentConfigVersion(committed)

	newName := agentName
	if wantsRename {
		// The edit above was saved under the current name first. That write is
		// where the store notices a definition changed on disk; renaming a stale
		// copy would carry it to the new name and delete the edited file.
		var renameErr error
		if renamer, ok := h.State.(store.AgentRenamer); ok {
			// Moving the folder keeps every sidecar file (skills, MCP state).
			renameErr = renamer.RenameAgent(agentName, *req.Name)
		} else if live, ok := h.State.GetAgent(agentName); ok && live != nil {
			renameErr = h.State.SetAgent(*req.Name, live)
		} else {
			renameErr = fmt.Errorf("%w: %s", store.ErrAgentNotFound, agentName)
		}
		if renameErr != nil {
			// The other fields are already saved. Say so, rather than answering
			// as if the whole request had been refused.
			logger.Error("Failed to rename agent", logger.Fields{"from": agentName, "to": *req.Name, "error": renameErr})
			writeRenameFailed(w, agentName, *req.Name, committed, committedVersion, renameErr)
			return
		}
		// Carry the saved Agent Map coordinate BEFORE the old record is deleted
		// (agents-page-ux FR-58). Positions are keyed by agent name, so a rename
		// would otherwise orphan the tile and drop the agent back to automatic
		// placement — this save-new-then-delete-old shape is the one that has
		// twice destroyed per-agent data in this repository.
		//
		// Only library-only agents reach here: the attachment guard above
		// refuses a rename for any agent in a workspace.
		if h.mapPositions != nil {
			if err := h.mapPositions.RenamePosition(r.Context(), agentName, *req.Name); err != nil {
				logger.Error("Failed to carry agent map position across rename",
					logger.Fields{"from": agentName, "to": *req.Name, "err": err})
			}
		}
		if _, stillThere := h.State.GetAgent(agentName); stillThere {
			if err := h.State.DeleteAgent(agentName); err != nil {
				logger.Error("Failed to delete old agent record after rename", logger.Fields{"name": agentName, "err": err})
			}
		}
		newName = *req.Name
	}

	// A model or prompt edit reaches the workspaces whose copy Ori keeps in step
	// with this agent; a rename never gets here for an agent in a workspace.
	var carried *CarriedEdit
	if newName == agentName && (req.Model != nil || req.LLMProvider != nil || req.ReasoningEffort != nil ||
		req.Temperature != nil || req.MaxTokens != nil || req.SystemPrompt != nil) {
		carried = h.carryEdit(agentName)
	}

	// The assistant's conversations run on Settings → System Model, not on
	// this record. A model edit on a system-model agent is mirrored there, so
	// the card and the drawer cannot disagree about what it talks on.
	var systemModel *systemModelMirror
	if newName == agentName && (req.Model != nil || req.LLMProvider != nil || req.ReasoningEffort != nil) &&
		h.isSystemModelAgent(r.Context(), agentName) {
		systemModel = h.mirrorSystemModel(committed)
	}

	logger.Info("Agent metadata updated", logger.Fields{"agent": newName})

	// Log activity
	if h.ActivityLogger != nil {
		updatedFields := []string{}
		if req.Name != nil {
			updatedFields = append(updatedFields, "name")
		}
		if req.Role != nil {
			updatedFields = append(updatedFields, "role")
		}
		if req.Model != nil {
			updatedFields = append(updatedFields, "model")
		}
		if req.Temperature != nil {
			updatedFields = append(updatedFields, "temperature")
		}
		if req.LLMProvider != nil {
			updatedFields = append(updatedFields, "llm_provider")
		}
		if req.MaxTokens != nil {
			updatedFields = append(updatedFields, "max_output_tokens")
		}
		if req.SystemPrompt != nil {
			updatedFields = append(updatedFields, "system_prompt")
		}
		if req.Description != nil {
			updatedFields = append(updatedFields, "description")
		}
		if req.Tags != nil {
			updatedFields = append(updatedFields, "tags")
		}
		if !req.Appearance.isEmpty() {
			updatedFields = append(updatedFields, "appearance")
		}
		if req.Favorite != nil {
			updatedFields = append(updatedFields, "favorite")
		}

		details := map[string]any{
			"fields": updatedFields,
		}
		if err := h.ActivityLogger.LogActivity(newName, types.ActivityEventUpdated, details, ""); err != nil {
			logger.Error("Failed to log activity", logger.Fields{"err": err})
		}
	}

	// The complete canonical appearance comes back on every update, so an editor
	// can adopt the confirmed state — including the server-assigned catalog
	// version — instead of trusting its own staged copy (FR-41/FR-59).
	//
	// version and agent are this request's receipt: the definition exactly as
	// this request committed it, not a later read. When a follow-up step (the
	// Default model alignment) has since changed the record again, the newer
	// token is reported separately as current_version, so an editor never
	// mistakes someone else's write for its own.
	response := map[string]any{
		"success":    true,
		"name":       newName,
		"message":    "Agent updated successfully",
		"appearance": appearanceForAgent(committed),
		"version":    committedVersion,
		"agent":      definitionReceipt(newName, committed),
	}
	if live, ok := h.State.GetAgent(newName); ok && live != nil {
		if current := agentConfigVersion(live); current != committedVersion {
			response["current_version"] = current
		}
	}
	if carried != nil {
		response["carried"] = carried
	}
	if systemModel != nil {
		response["system_model"] = systemModel
	}
	orihttp.Success(w, response)
}

// handleDelete serves DELETE /api/agents?name=...: removes the agent and
// purges sessions that still reference it.
func (h *Handler) handleDelete(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("name")
	if name == "" {
		orihttp.BadRequest(w, "name required")
		return
	}
	if h.isCLIAgent(name) {
		orihttp.BadRequest(w, "CLI agents are built-in and cannot be deleted")
		return
	}

	// A hired assistant with no Personal HQ yet is attached to nothing, so the
	// attachment guard below would let it through. Deleting it would strand the
	// relationship with a profile that no longer exists.
	if h.support.protectsHiredProfile(r.Context(), name) {
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error":       hiredProfileGuardCode,
			"message":     hiredProfileGuardMessage,
			"next_action": personalassistant.NextActionBuildHQ,
		})
		return
	}

	// Deleting a definition still attached to a workspace would leave a stale
	// reference (and a restored snapshot pointing at a missing definition).
	// Only unattached/library definitions may be deleted (PRD FR11).
	if membership := workspace.WorkspaceMembershipFor(h.workspaceStore, name); membership.Count > 0 {
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error":           "attached_agent_delete_blocked",
			"message":         fmt.Sprintf("%q is attached to %d workspace(s) and cannot be deleted. Detach it from every workspace first.", name, membership.Count),
			"workspace_count": membership.Count,
			"workspaces":      membership.Workspaces,
		})
		return
	}

	// Deletion lifecycle (store delete, session purge, activity log) is shared
	// with the bulk endpoint so the two paths cannot drift (PRD FR52).
	if err := h.performAgentDeletion(r.Context(), name); err != nil {
		if errors.Is(err, store.ErrWorkspaceOwnedAgent) || errors.Is(err, store.ErrAgentRootUnavailable) || errors.Is(err, store.ErrAgentUnreadable) {
			WriteAgentStoreError(w, "Failed to delete agent", err)
			return
		}
		orihttp.BadRequest(w, err.Error())
		return
	}

	w.WriteHeader(http.StatusOK)
}

// performAgentDeletion runs the deletion lifecycle for an agent whose deletion
// guards have already passed: remove it from the store, purge any sessions that
// still reference it, and write a deletion activity event. Shared by the
// single-agent DELETE handler and the bulk delete operation (PRD FR43/FR52).
func (h *Handler) performAgentDeletion(ctx context.Context, name string) error {
	if err := h.State.DeleteAgent(name); err != nil {
		return err
	}

	// Remove any sessions still referencing this agent so the UI cannot
	// restore stale state that resolves to a 404 on /api/agents.
	if h.sessionPurger != nil {
		if n, err := h.sessionPurger.DeleteSessionsByAgent(ctx, name); err != nil {
			logger.Error("Failed to purge sessions for deleted agent", logger.Fields{"agent": name, "err": err})
		} else if n > 0 {
			logger.Info("Purged sessions for deleted agent", logger.Fields{"agent": name, "count": n})
		}
	}

	// Drop the agent's saved Agent Map coordinate alongside its sessions
	// (agents-page-ux FR-57). A failure here is logged and not returned: the
	// agent is already gone, and the map's read path ignores positions for
	// agents that no longer exist, so the worst case is a harmless orphan row
	// rather than a delete that reports failure after succeeding.
	if h.mapPositions != nil {
		if err := h.mapPositions.DeletePositions(ctx, name); err != nil {
			logger.Error("Failed to remove agent map position for deleted agent",
				logger.Fields{"agent": name, "err": err})
		}
	}

	// Log activity
	if h.ActivityLogger != nil {
		details := map[string]any{}
		if err := h.ActivityLogger.LogActivity(name, types.ActivityEventDeleted, details, ""); err != nil {
			logger.Error("Failed to log activity", logger.Fields{"err": err})
		}
	}

	return nil
}

// normalizeAgentReasoningEffort validates a requested reasoning effort against
// the agent's provider/model. An unknown word is refused; a known level for a
// provider that has no reasoning setting is dropped, as before; a level that
// provider does not accept (Codex has no "max") is refused with its levels.
func normalizeAgentReasoningEffort(providerName, modelName, reasoningEffort string) (string, error) {
	if strings.TrimSpace(reasoningEffort) == "" {
		return "", nil
	}

	normalized := types.NormalizeReasoningEffort(reasoningEffort)
	if normalized == "" {
		return "", fmt.Errorf("invalid reasoning_effort %q: must be one of [low medium high xhigh max]", reasoningEffort)
	}

	levels := types.ReasoningEffortLevels(providerName, modelName)
	if len(levels) == 0 {
		return "", nil
	}
	if types.NormalizeReasoningEffortFor(providerName, modelName, normalized) == "" {
		return "", fmt.Errorf("reasoning_effort %q is not available for this model: must be one of %v", reasoningEffort, levels)
	}
	return normalized, nil
}

// cliAgentDisplayName returns a human-friendly name for a CLI backend.
func cliAgentDisplayName(backend string) string {
	switch backend {
	case cliagent.BackendClaude:
		return "Claude Code"
	case cliagent.BackendCodex:
		return "Codex"
	case cliagent.BackendGemini:
		return "Gemini CLI"
	default:
		return backend
	}
}

// CLIAgentDisplayName is the exported form, for callers that must name a CLI
// agent exactly as the roster does.
//
// The Agent Map's existence check is one: it has to recognise every agent the
// roster draws, and the auto-detected CLI agents are not in the agent store.
// Duplicating this switch there would let the two drift, and the failure would
// be a refused drag rather than a visible mismatch.
func CLIAgentDisplayName(backend string) string { return cliAgentDisplayName(backend) }

// cliAgentBackendFromName resolves a display name or backend name to a backend key.
func cliAgentBackendFromName(name string) string {
	lower := strings.ToLower(strings.TrimSpace(name))
	switch lower {
	case "claude code", cliagent.BackendClaude:
		return cliagent.BackendClaude
	case cliagent.BackendCodex:
		return cliagent.BackendCodex
	case "gemini cli", cliagent.BackendGemini:
		return cliagent.BackendGemini
	default:
		return ""
	}
}

// isCLIAgent checks whether the given name refers to a built-in CLI agent.
func (h *Handler) isCLIAgent(name string) bool {
	if h.cliAgentRegistry == nil {
		return false
	}
	backend := cliAgentBackendFromName(name)
	return backend != "" && h.cliAgentRegistry.IsAvailable(backend)
}

// getCLIAgentDetail returns agent detail for a CLI agent, or false if not found.
func (h *Handler) getCLIAgentDetail(name string) (map[string]any, bool) {
	if h.cliAgentRegistry == nil {
		return nil, false
	}
	backend := cliAgentBackendFromName(name)
	if backend == "" {
		return nil, false
	}
	adapter, err := h.cliAgentRegistry.Get(backend)
	if err != nil || !adapter.IsAvailable() {
		return nil, false
	}
	caps := adapter.Capabilities()
	models := adapter.AvailableModels()
	defaultModel := ""
	if len(models) > 0 {
		defaultModel = models[0]
	}
	detail := map[string]any{
		"name":               cliAgentDisplayName(backend),
		"role":               types.RoleCLIAgent,
		"capabilities":       []string{"file_operations", "code_generation", "code_analysis"},
		"model":              defaultModel,
		"available_models":   models,
		"temperature":        0.0,
		"provider":           backend,
		"status":             getCLIAgentOperationalStatus(backend),
		"max_context_window": caps.MaxContextWindow,
		"source":             "cli",
	}

	// Attach read-only synced ~/.claude state for the Claude Code agent.
	if backend == cliagent.BackendClaude && h.claudeSync != nil {
		if data := h.claudeSync(); data != nil {
			detail["claude_sync"] = data
		}
	}
	// Attach read-only synced ~/.codex state for the Codex CLI agent.
	if backend == cliagent.BackendCodex && h.codexSync != nil {
		if data := h.codexSync(); data != nil {
			detail["codex_sync"] = data
		}
	}

	return detail, true
}
