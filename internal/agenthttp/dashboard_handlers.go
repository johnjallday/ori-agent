package agenthttp

import (
	"context"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/cliagent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// DashboardHandler handles dashboard-specific API endpoints
type DashboardHandler struct {
	State            store.Store
	ActivityLogger   *ActivityLogger
	cliAgentRegistry *cliagent.CLIAgentRegistry
	workspaceStore   workspace.Store
	// claudeSync returns read-only synced ~/.claude data for the Claude Code
	// agent (or nil when disabled). Injected to keep agenthttp decoupled from
	// the externalagents package.
	claudeSync func() any
	// codexSync returns read-only synced ~/.codex data for the Codex agent (or
	// nil when disabled). Injected to keep agenthttp decoupled from the
	// externalagents package.
	codexSync func() any
	support   personalAssistantSupportClassifier
	// xpPerLevel reports the flat XP-per-level threshold, so the roster can draw
	// each card's progress ring without a request per agent. It is a global
	// constant, not per-agent data, which is why it belongs on the list response
	// rather than in each row (agents-page-ux FR-75).
	xpPerLevel func() int64
	// copySteps names the workspace copies kept in step with an agent, which
	// are not customisations of it (see carried_edits.go).
	copySteps CopyStepReader
	// copyTracking reports a workspace copy's tracking state for the
	// read-only settings-ownership inspection (settings_ownership.go).
	copyTracking CopyTrackingReader
	// skillInventory lists an agent's skill collection for the same view.
	skillInventory func(agentName string) (map[string]bool, error)
	// deletedWorkspaceManager: see Handler.deletedWorkspaceManager.
	deletedWorkspaceManager func(context.Context, *agent.WorkspaceManagerProvenance) bool
	// defaultModel is Ori's default model, which an agent with no model of its
	// own runs on (SetDefaultModel).
	defaultModel func() (provider, model string)
}

// SetDefaultModel lets the list and detail say which model an agent with no
// model of its own runs on: Ori's default (default_provider/default_model).
// Without it they report the agent's own (empty) model only.
func (h *DashboardHandler) SetDefaultModel(defaultModel func() (provider, model string)) {
	h.defaultModel = defaultModel
}

// runsOnDefault is Ori's default provider and model when the agent has no
// model of its own and so runs on it; empty otherwise, and empty while Ori
// has no default.
func (h *DashboardHandler) runsOnDefault(settings types.Settings) (provider, model string) {
	if h == nil || h.defaultModel == nil || !settings.UsesDefaultModel() {
		return "", ""
	}
	applied := settings.WithDefaultModel(h.defaultModel())
	if applied == settings {
		return "", ""
	}
	return applied.Provider, applied.Model
}

// XPPerLevelReporter is the one thing the dashboard needs from the evolution
// service: the flat per-level threshold. Narrow by design — the dashboard
// cannot award XP, only divide by the threshold.
type XPPerLevelReporter interface {
	XPPerLevel() int64
}

// SetXPPerLevelReporter wires the threshold used to render progress rings.
//
// Optional: without it the list simply omits xp_per_level and the roster draws
// no ring, which is the same outcome as an agent with no progression record.
func (h *DashboardHandler) SetXPPerLevelReporter(r XPPerLevelReporter) {
	if r == nil {
		return
	}
	h.xpPerLevel = r.XPPerLevel
}

// NewDashboardHandler creates a new dashboard handler
func NewDashboardHandler(state store.Store) *DashboardHandler {
	return &DashboardHandler{State: state}
}

// SetCLIAgentRegistry wires the CLI agent registry so auto-detected
// CLI agents appear in the dashboard agent list.
func (h *DashboardHandler) SetCLIAgentRegistry(r *cliagent.CLIAgentRegistry) {
	h.cliAgentRegistry = r
}

// SetWorkspaceStore wires the workspace store so the dashboard can annotate
// each agent with the workspaces it is attached to (workspace_count +
// workspaces).
func (h *DashboardHandler) SetWorkspaceStore(s workspace.Store) {
	h.workspaceStore = s
}

func (h *DashboardHandler) SetPersonalAssistantSupport(reader personalAssistantSupportReader, provider userprofile.UserProvider) {
	h.support = personalAssistantSupportClassifier{reader: reader, provider: provider}
}

// SetClaudeSyncProvider wires a provider of read-only ~/.claude data, attached
// to the Claude Code agent's detail response when available.
func (h *DashboardHandler) SetClaudeSyncProvider(provider func() any) {
	h.claudeSync = provider
}

// SetCodexSyncProvider wires a provider of read-only ~/.codex data, attached
// to the Codex agent's detail response when available.
func (h *DashboardHandler) SetCodexSyncProvider(provider func() any) {
	h.codexSync = provider
}

// AgentListItem represents an agent in the dashboard list view
type AgentListItem struct {
	Name           string                   `json:"name"`
	Role           types.AgentRole          `json:"role"`
	Source         string                   `json:"source"`
	Scope          string                   `json:"scope,omitempty"`
	WorkspaceID    string                   `json:"workspace_id,omitempty"`
	WorkspaceCount int                      `json:"workspace_count"`
	Workspaces     []workspace.WorkspaceRef `json:"workspaces,omitempty"`
	Capabilities   []string                 `json:"capabilities,omitempty"`
	Status         types.AgentStatus        `json:"status"`
	Statistics     *types.AgentStatistics   `json:"statistics,omitempty"`
	Metadata       *types.AgentMetadata     `json:"metadata,omitempty"`
	Evolution      *types.AgentEvolution    `json:"evolution,omitempty"`
	AllowWebSearch bool                     `json:"allow_web_search"`
	Model          string                   `json:"model"`
	// DefaultProvider and DefaultModel name Ori's default model when the agent
	// has no model of its own and runs on it ("Use app default"); empty
	// otherwise. Model stays the agent's own, so an edit never saves them.
	DefaultProvider string `json:"default_provider,omitempty"`
	DefaultModel    string `json:"default_model,omitempty"`
	// Appearance is the complete canonical object, always present. The shared
	// client renderer consumes it directly, so a list row and a detail page
	// cannot disagree about what an agent looks like (FR-49/FR-80).
	Appearance       map[string]any `json:"appearance"`
	PresentationRole string         `json:"presentation_role,omitempty"`
	// Origin says where the entry comes from: the built-in assistant, the
	// user's own agents, or a workspace's copy read in place. Kept apart from
	// Source, which also seeds the generated appearance.
	Origin *store.AgentOrigin `json:"origin,omitempty"`
	// State is "unreadable" for an agent whose definition file is not valid
	// JSON; File names that file so the user can fix it. Ori never touches it.
	State string `json:"state,omitempty"`
	File  string `json:"file,omitempty"`
	// DeletedWorkspaceManager: this agent is the own manager of a workspace
	// that can no longer come back, and nothing else uses it. The Agents page
	// labels it and offers Remove (its ordinary delete).
	DeletedWorkspaceManager bool `json:"deleted_workspace_manager,omitempty"`
}

// SetDeletedWorkspaceManagerCheck wires the rule behind the "Manager of a
// deleted workspace" label on the roster the Agents page draws.
func (h *DashboardHandler) SetDeletedWorkspaceManagerCheck(check func(context.Context, *agent.WorkspaceManagerProvenance) bool) {
	h.deletedWorkspaceManager = check
}

// labelDeletedWorkspaceManager applies the label's one condition, shared by
// both agent lists: an own manager of the user's (not a workspace's copy)
// that no workspace lists, whose workspace the check says is gone.
func labelDeletedWorkspaceManager(ctx context.Context, check func(context.Context, *agent.WorkspaceManagerProvenance) bool,
	ag *agent.Agent, workspaceCount int, origin *store.AgentOrigin) bool {
	if check == nil || ag == nil || ag.WorkspaceManager == nil || workspaceCount != 0 {
		return false
	}
	if origin != nil && origin.Source == store.SourceWorkspace {
		return false
	}
	return check(ctx, ag.WorkspaceManager)
}

// AgentDetailResponse represents detailed agent information
type AgentDetailResponse struct {
	Name            string                 `json:"name"`
	Role            types.AgentRole        `json:"role"`
	Capabilities    []string               `json:"capabilities"`
	Status          types.AgentStatus      `json:"status"`
	Statistics      *types.AgentStatistics `json:"statistics,omitempty"`
	Metadata        *types.AgentMetadata   `json:"metadata,omitempty"`
	Evolution       *types.AgentEvolution  `json:"evolution,omitempty"`
	Model           string                 `json:"model"`
	Temperature     float64                `json:"temperature"`
	Provider        string                 `json:"provider,omitempty"`
	ReasoningEffort string                 `json:"reasoning_effort,omitempty"`
	MaxOutputTokens int                    `json:"max_output_tokens,omitempty"`
	SystemPrompt    string                 `json:"system_prompt"`
	AllowWebSearch  bool                   `json:"allow_web_search"`
	// DefaultProvider and DefaultModel: see AgentListItem.
	DefaultProvider string `json:"default_provider,omitempty"`
	DefaultModel    string `json:"default_model,omitempty"`
	// Appearance is the complete canonical object, always present — including
	// for read-only CLI/system agents, which render through the same resolver
	// but expose no mutation controls (FR-44/FR-49).
	Appearance       map[string]any `json:"appearance"`
	PresentationRole string         `json:"presentation_role,omitempty"`
	// Version is an optimistic-concurrency token over the editable definition.
	// The Agents page echoes it back on update so the server can reject stale
	// edits (PRD FR13). Empty for CLI agents, which are read-only.
	Version string `json:"version,omitempty"`
	// SystemModelLinked marks an agent whose conversations run on Settings →
	// System Model (the system assistant, the hired personal assistant), so an
	// editor can say a model change here is a System Model change.
	SystemModelLinked bool `json:"system_model_linked,omitempty"`
	// ClaudeSync carries read-only ~/.claude state for the Claude Code agent.
	ClaudeSync any `json:"claude_sync,omitempty"`
	// CodexSync carries read-only ~/.codex state for the Codex CLI agent.
	CodexSync any `json:"codex_sync,omitempty"`
	// Origin: see AgentListItem.Origin.
	Origin *store.AgentOrigin `json:"origin,omitempty"`
	// WorkspaceCount and Workspaces are the workspaces the agent works in, so
	// the page can say so before a delete the server would refuse.
	WorkspaceCount int                      `json:"workspace_count"`
	Workspaces     []workspace.WorkspaceRef `json:"workspaces"`
}

// originFor returns an agent's origin for a response, or nil when the store
// does not track one.
func originFor(st store.Store, name string) *store.AgentOrigin {
	origin, ok := agentOrigin(st, name)
	if !ok {
		return nil
	}
	return &origin
}

// ListAgentsWithStats handles GET /api/agents/dashboard/list
// Returns list of agents with their statistics for the dashboard
func (h *DashboardHandler) ListAgentsWithStats(w http.ResponseWriter, r *http.Request) {
	// Get query parameters for filtering and sorting
	sortBy := r.URL.Query().Get("sort_by") // name, created_at, last_active
	order := r.URL.Query().Get("order")    // asc, desc
	statusFilter := r.URL.Query().Get("status")
	tagFilter := r.URL.Query().Get("tag")
	favoriteOnly := r.URL.Query().Get("favorite") == "true"

	// Per-agent workspace membership (lowercase agent name → attached
	// workspaces), computed from the metadata-only cache. Every referenced
	// definition is annotated with workspace_count + workspaces; scope is no
	// longer used to hide workspace entry agents (PRD FR1/FR2).
	memberships := workspace.AgentWorkspaceMemberships(h.workspaceStore)

	// Get all agents
	names := h.State.ListAgents()
	agents := make([]AgentListItem, 0, len(names))

	for _, name := range names {
		ag, ok := h.State.GetAgent(name)
		if !ok || ag == nil {
			continue
		}

		// Set default status for agents that don't have one (migration for existing agents)
		if ag.Status == "" {
			ag.Status = types.AgentStatusIdle
		}

		// Initialize statistics for agents that don't have them (migration for existing agents)
		if ag.Statistics == nil {
			ag.InitializeStatistics()
		}

		// Apply status filter
		if statusFilter != "" && string(ag.Status) != statusFilter {
			continue
		}

		// Apply favorite filter
		if favoriteOnly && (ag.Metadata == nil || !ag.Metadata.Favorite) {
			continue
		}

		// Apply tag filter
		if tagFilter != "" {
			if ag.Metadata == nil || !containsTag(ag.Metadata.Tags, tagFilter) {
				continue
			}
		}

		item := AgentListItem{
			Name:           name,
			Role:           ag.Role,
			Source:         "user",
			Capabilities:   append([]string{}, ag.Capabilities...),
			Status:         ag.Status,
			Statistics:     ag.Statistics,
			Metadata:       ag.Metadata,
			Evolution:      cloneAgentEvolution(ag),
			AllowWebSearch: ag.Settings.IsWebSearchAllowed(),
			Model:          ag.Settings.Model,
			Appearance:     appearanceForAgent(ag),
			Origin:         originFor(h.State, name),
		}
		item.DefaultProvider, item.DefaultModel = h.runsOnDefault(ag.Settings)

		// Annotate workspace membership so the UI can group definitions by the
		// workspaces they're attached to (PRD FR1). The entry-agent workspace,
		// when present, is carried as workspace_id for backward compatibility.
		if m, ok := memberships[strings.ToLower(strings.TrimSpace(name))]; ok {
			item.WorkspaceCount = m.Count
			item.Workspaces = m.Workspaces
			item.PresentationRole = h.support.classify(r.Context(), name, m.Workspaces)
			for _, ref := range m.Workspaces {
				if ref.EntryPoint {
					item.WorkspaceID = ref.ID
					break
				}
			}
		}
		item.DeletedWorkspaceManager = labelDeletedWorkspaceManager(r.Context(), h.deletedWorkspaceManager, ag, item.WorkspaceCount, item.Origin)

		agents = append(agents, item)
	}

	// Agents whose definition file could not be read are listed too, so the
	// page can say which file needs fixing instead of silently dropping them.
	if lister, ok := h.State.(interface {
		UnreadableAgents() []store.UnreadableAgent
	}); ok && statusFilter == "" && !favoriteOnly && tagFilter == "" {
		for _, broken := range lister.UnreadableAgents() {
			agents = append(agents, AgentListItem{
				Name:       broken.Name,
				Source:     "user",
				Status:     types.AgentStatusError,
				Appearance: appearanceForAgent(nil),
				State:      "unreadable",
				File:       broken.File,
			})
		}
	}

	// Append auto-detected CLI agents
	if h.cliAgentRegistry != nil {
		for _, info := range h.cliAgentRegistry.List() {
			if !info.Available {
				continue
			}
			defaultModel := ""
			if len(info.Models) > 0 {
				defaultModel = info.Models[0]
			}
			status := getCLIAgentOperationalStatus(info.Backend)
			if statusFilter != "" && string(status) != statusFilter {
				continue
			}
			agents = append(agents, AgentListItem{
				Name:         cliAgentDisplayName(info.Backend),
				Role:         types.RoleCLIAgent,
				Source:       "cli",
				Capabilities: []string{"file_operations", "code_generation", "code_analysis"},
				Status:       status,
				Model:        defaultModel,
				// A built-in agent has no stored definition to hold an
				// appearance, but it still renders through the same resolver.
				// Handing it the resolved Generated default is what keeps the
				// client free of a "some agents have no appearance" branch
				// (FR-44).
				Appearance: appearanceForAgent(nil),
			})
		}
	}

	// Sort agents
	sortAgents(agents, sortBy, order)

	// Return JSON response
	w.Header().Set("Content-Type", "application/json")
	response := map[string]any{
		"agents": agents,
		"total":  len(agents),
	}
	// One global constant on the list, rather than one request per card: the
	// roster draws a progress ring on every portrait, and fetching the
	// threshold per agent would turn a single list request into N+1.
	if h.xpPerLevel != nil {
		response["xp_per_level"] = h.xpPerLevel()
	}
	// Where the user's agents live and whether Ori can reach them, carried on
	// the list the page already loads rather than a request of its own.
	if reporter, ok := h.State.(interface{ RootStatus() store.AgentRootStatus }); ok {
		response["agent_root"] = reporter.RootStatus()
	}
	orihttp.WriteJSON(w, response)
}

// GetAgentDetail handles GET /api/agents/:id/detail
// Returns detailed information for a specific agent
func (h *DashboardHandler) GetAgentDetail(w http.ResponseWriter, r *http.Request) {
	// Extract agent name from URL path
	path := r.URL.Path
	var agentName string

	// Try multiple patterns
	if strings.HasPrefix(path, "/api/agents/") {
		parts := strings.Split(strings.TrimPrefix(path, "/api/agents/"), "/")
		if len(parts) > 0 {
			agentName = parts[0]
		}
	}
	if decodedName, err := url.PathUnescape(agentName); err == nil {
		agentName = decodedName
	}

	// Also check query parameter as fallback
	if agentName == "" {
		agentName = r.URL.Query().Get("name")
	}

	if agentName == "" {
		orihttp.BadRequest(w, "Agent name is required")
		// Get agent
		return
	}

	// Resolved rather than looked up exactly, so a bookmark, a stored workspace
	// reference, or a client that has not reloaded since the rename still finds
	// the system assistant instead of a 404 (FR57).
	ag, resolvedName, ok := store.ResolveAgent(h.State, agentName)
	if ok && ag != nil {
		agentName = resolvedName
	}
	if !ok || ag == nil {
		// Check if it's a CLI agent
		if h.cliAgentRegistry != nil {
			backend := cliAgentBackendFromName(agentName)
			if backend != "" {
				adapter, err := h.cliAgentRegistry.Get(backend)
				if err == nil && adapter.IsAvailable() {
					caps := adapter.Capabilities()
					models := adapter.AvailableModels()
					defaultModel := ""
					if len(models) > 0 {
						defaultModel = models[0]
					}
					response := AgentDetailResponse{
						Name:         cliAgentDisplayName(backend),
						Role:         types.RoleCLIAgent,
						Capabilities: []string{"file_operations", "code_generation", "code_analysis"},
						Status:       getCLIAgentOperationalStatus(backend),
						Model:        defaultModel,
						Provider:     backend,
						Appearance:   appearanceForAgent(nil),
					}
					// Attach read-only synced ~/.claude state for the Claude Code agent.
					if backend == cliagent.BackendClaude && h.claudeSync != nil {
						response.ClaudeSync = h.claudeSync()
					}
					// Attach read-only synced ~/.codex state for the Codex CLI agent.
					if backend == cliagent.BackendCodex && h.codexSync != nil {
						response.CodexSync = h.codexSync()
					}
					_ = caps // context window info available via /api/cli-agents
					w.Header().Set("Content-Type", "application/json")
					orihttp.WriteJSON(w, response)
					return
				}
			}
		}
		orihttp.NotFound(w, "Agent not found")
		return
	}

	// Set default status for agents that don't have one (migration for existing agents)
	if ag.Status == "" {
		ag.Status = types.AgentStatusIdle
	}

	// Initialize statistics for agents that don't have them (migration for existing agents)
	if ag.Statistics == nil {
		ag.InitializeStatistics()
	}

	// Build response
	response := AgentDetailResponse{
		Name:            agentName,
		Role:            ag.Role,
		Capabilities:    ag.Capabilities,
		Status:          ag.Status,
		Statistics:      ag.Statistics,
		Metadata:        ag.Metadata,
		Evolution:       cloneAgentEvolution(ag),
		Model:           ag.Settings.Model,
		Temperature:     ag.Settings.Temperature,
		Provider:        ag.Settings.Provider,
		ReasoningEffort: ag.Settings.EffectiveReasoningEffort(ag.Settings.Provider),
		MaxOutputTokens: ag.Settings.MaxOutputTokens,
		SystemPrompt:    ag.Settings.SystemPrompt,
		AllowWebSearch:  ag.Settings.IsWebSearchAllowed(),
		Version:         agentConfigVersion(ag),
		Appearance:      appearanceForAgent(ag),
		Origin:          h.withoutCopiesInStep(agentName, originFor(h.State, agentName)),
	}
	response.DefaultProvider, response.DefaultModel = h.runsOnDefault(ag.Settings)
	memberships := workspace.AgentWorkspaceMemberships(h.workspaceStore)
	membership := memberships[strings.ToLower(agentName)]
	response.PresentationRole = h.support.classify(r.Context(), agentName, membership.Workspaces)
	response.SystemModelLinked = systemModelLinkedAgent(r.Context(), h.support, agentName)
	response.WorkspaceCount = membership.Count
	response.Workspaces = membership.Workspaces
	if response.Workspaces == nil {
		response.Workspaces = []workspace.WorkspaceRef{}
	}

	// Return JSON response
	w.Header().Set("Content-Type", "application/json")
	orihttp.WriteJSON(w, response)
}

// Helper functions

func containsTag(tags []string, tag string) bool {
	for _, t := range tags {
		if strings.EqualFold(t, tag) {
			return true
		}
	}
	return false
}

func sortAgents(agents []AgentListItem, sortBy, order string) {
	// Default to ascending order
	ascending := order != "desc"

	switch sortBy {
	case "name":
		sort.Slice(agents, func(i, j int) bool {
			if ascending {
				return strings.ToLower(agents[i].Name) < strings.ToLower(agents[j].Name)
			}
			return strings.ToLower(agents[i].Name) > strings.ToLower(agents[j].Name)
		})

	case "created_at":
		sort.Slice(agents, func(i, j int) bool {
			iTime := getCreatedAt(agents[i].Statistics)
			jTime := getCreatedAt(agents[j].Statistics)
			if ascending {
				return iTime.Before(jTime)
			}
			return iTime.After(jTime)
		})

	case "last_active":
		sort.Slice(agents, func(i, j int) bool {
			iTime := getLastActive(agents[i].Statistics)
			jTime := getLastActive(agents[j].Statistics)
			if ascending {
				return iTime.Before(jTime)
			}
			return iTime.After(jTime)
		})

	default:
		// Default sort by name
		sort.Slice(agents, func(i, j int) bool {
			return strings.ToLower(agents[i].Name) < strings.ToLower(agents[j].Name)
		})
	}
}

func getCreatedAt(stats *types.AgentStatistics) time.Time {
	if stats != nil && !stats.CreatedAt.IsZero() {
		return stats.CreatedAt
	}
	return time.Time{} // Return zero time
}

func getLastActive(stats *types.AgentStatistics) time.Time {
	if stats != nil && !stats.LastActive.IsZero() {
		return stats.LastActive
	}
	return time.Time{} // Return zero time
}

// GetDashboardStats handles GET /api/agents/dashboard/stats
// Returns aggregate statistics across all agents
func (h *DashboardHandler) GetDashboardStats(w http.ResponseWriter, r *http.Request) {
	// Get all agents
	names := h.State.ListAgents()
	agentsMap := make(map[string]*agent.Agent)

	for _, name := range names {
		ag, ok := h.State.GetAgent(name)
		if ok && ag != nil {
			agentsMap[name] = ag
		}
	}

	// Compute aggregate statistics
	stats := ComputeOverallStatistics(agentsMap)

	// Return JSON response
	w.Header().Set("Content-Type", "application/json")
	orihttp.WriteJSON(w, stats)
}

// UpdateAgentStatus handles POST /api/agents/:id/status
// Updates the operational status of an agent
func (h *DashboardHandler) UpdateAgentStatus(w http.ResponseWriter, r *http.Request) {
	// Extract agent name from URL path
	path := r.URL.Path
	var agentName string

	if strings.HasPrefix(path, "/api/agents/") {
		parts := strings.Split(strings.TrimPrefix(path, "/api/agents/"), "/")
		if len(parts) > 0 {
			agentName = parts[0]
		}
	}
	if decodedName, err := url.PathUnescape(agentName); err == nil {
		agentName = decodedName
	}

	if agentName == "" {
		orihttp.BadRequest(w, "Agent name is required")
		// Parse request
		return
	}

	var req struct {
		Status string `json:"status"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	// Validate status
	validStatuses := map[string]bool{
		string(types.AgentStatusActive):   true,
		string(types.AgentStatusIdle):     true,
		string(types.AgentStatusError):    true,
		string(types.AgentStatusDisabled): true,
	}
	if !validStatuses[req.Status] {
		orihttp.BadRequest(w, "Invalid status. Must be one of: active, idle, error, disabled")
		// Get agent
		return
	}

	agent, ok := h.State.GetAgent(agentName)
	if !ok || agent == nil {
		if h.cliAgentRegistry != nil {
			backend := cliAgentBackendFromName(agentName)
			if backend != "" && h.cliAgentRegistry.IsAvailable(backend) {
				oldStatus := string(getCLIAgentOperationalStatus(backend))
				setCLIAgentOperationalStatus(backend, types.AgentStatus(req.Status))

				if h.ActivityLogger != nil {
					details := map[string]any{
						"old_status": oldStatus,
						"new_status": req.Status,
						"source":     "cli",
					}
					if err := h.ActivityLogger.LogActivity(cliAgentDisplayName(backend), types.ActivityEventStatusChanged, details, ""); err != nil {
						logger.Error("Failed to log CLI status change activity", logger.Fields{"error": err})
					}
				}

				w.Header().Set("Content-Type", "application/json")
				orihttp.WriteJSON(w, map[string]any{
					"success": true,
					"message": "Agent status updated successfully",
					"status":  req.Status,
				})
				return
			}
		}
		orihttp.NotFound(w, "Agent not found")
		// Store old status for logging
		return
	}

	if owned := workspaceOwnedAgent(h.State, agentName); owned != nil {
		WriteAgentStoreError(w, "Failed to update agent status", owned)
		return
	}

	oldStatus := string(agent.Status)

	// Update status
	agent.Status = types.AgentStatus(req.Status)

	// Update timestamp if statistics exist
	if agent.Statistics != nil {
		agent.Statistics.UpdatedAt = time.Now()
	}

	// Save agent
	if err := h.State.SetAgent(agentName, agent); err != nil {
		WriteAgentStoreError(w, "Failed to update agent status", err)
		return
	}

	// Log activity
	if h.ActivityLogger != nil {
		details := map[string]any{
			"old_status": oldStatus,
			"new_status": req.Status,
		}
		if err := h.ActivityLogger.LogActivity(agentName, types.ActivityEventStatusChanged, details, ""); err != nil {
			// Log error but don't fail the request
			logger.Error("Failed to log status change activity", logger.Fields{"error": err})
		}
	}

	// Return success
	w.Header().Set("Content-Type", "application/json")
	orihttp.WriteJSON(w, map[string]any{
		"success": true,
		"message": "Agent status updated successfully",
		"status":  req.Status,
	})
}

// GetAgentActivity handles GET /api/agents/:name/activity
// Returns activity log for a specific agent with pagination and filtering
func (h *DashboardHandler) GetAgentActivity(w http.ResponseWriter, r *http.Request) {
	if h.ActivityLogger == nil {
		orihttp.ServiceUnavailable(w, "Activity logging not enabled")
		// Extract agent name from URL path
		return
	}

	path := r.URL.Path
	var agentName string

	if strings.HasPrefix(path, "/api/agents/") {
		parts := strings.Split(strings.TrimPrefix(path, "/api/agents/"), "/")
		if len(parts) > 0 {
			agentName = parts[0]
		}
	}

	if agentName == "" {
		orihttp.BadRequest(w, "Agent name is required")
		// Parse query parameters
		return
	}

	query := r.URL.Query()
	limit := 50 // Default limit
	offset := 0

	if limitStr := query.Get("limit"); limitStr != "" {
		if n, err := strconv.Atoi(limitStr); err == nil && n > 0 {
			limit = n
		}
	}

	if offsetStr := query.Get("offset"); offsetStr != "" {
		if n, err := strconv.Atoi(offsetStr); err == nil && n >= 0 {
			offset = n
		}
	}

	// Parse event type filter
	var eventType types.ActivityEventType
	if eventTypeStr := query.Get("event_type"); eventTypeStr != "" {
		eventType = types.ActivityEventType(eventTypeStr)
	}

	// Parse date range filters
	var startDate, endDate time.Time
	if startStr := query.Get("start_date"); startStr != "" {
		if t, err := time.Parse(time.RFC3339, startStr); err == nil {
			startDate = t
		}
	}

	if endStr := query.Get("end_date"); endStr != "" {
		if t, err := time.Parse(time.RFC3339, endStr); err == nil {
			endDate = t
		}
	}

	// Get activity logs
	logs, total, err := h.ActivityLogger.GetActivityLog(agentName, limit, offset, eventType, startDate, endDate)
	if err != nil {
		orihttp.InternalError(w, "Failed to retrieve activity log: "+err.Error())
		return
	}

	// Format logs for UI rendering
	formattedLogs := make([]types.ActivityLogEntry, len(logs))
	for i, log := range logs {
		formattedLogs[i] = FormatLogEntry(log)
	}

	// Return response
	w.Header().Set("Content-Type", "application/json")
	orihttp.WriteJSON(w, map[string]any{
		"logs":   formattedLogs,
		"total":  total,
		"limit":  limit,
		"offset": offset,
	})
}
