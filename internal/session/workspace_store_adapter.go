// Package session provides the WorkspaceStoreAdapter that implements workspace.Store
// using the session.HybridStore as the underlying storage. This allows orchestration
// handlers to use SQLite storage through a unified interface.
package session

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecontinuity"
)

// WorkspaceStoreAdapter implements workspace.Store using session.HybridStore.
// This adapter bridges the session storage system with the orchestration system,
// allowing both to share the same SQLite-backed workspace data.
type WorkspaceStoreAdapter struct {
	store          HybridStore
	agentSnapshots workspace.Store // set during composition, before concurrent use
}

// SetWorkspaceAgentStore selects the canonical snapshot owner. A private-aware
// SyncStore calls this during construction so direct adapter consumers cannot
// bypass local configuration or create a plaintext WORKSPACE_DIR shadow copy.
func (a *WorkspaceStoreAdapter) SetWorkspaceAgentStore(owner workspace.Store) {
	a.agentSnapshots = owner
}

// NewWorkspaceStoreAdapter creates a new adapter wrapping the given HybridStore.
func NewWorkspaceStoreAdapter(store HybridStore) *WorkspaceStoreAdapter {
	return &WorkspaceStoreAdapter{store: store}
}

// ConvertAgentWorkspace converts a workspace.Workspace into a session.Workspace
// without requiring a backing store. This is used by HTTP handlers that need to
// preserve workspace.json metadata when importing from the file store.
func ConvertAgentWorkspace(ws *workspace.Workspace) *Workspace {
	adapter := &WorkspaceStoreAdapter{}
	return adapter.toSessionWorkspace(ws)
}

// Save persists a workspace to storage by converting from workspace.Workspace to session.Workspace.
// For an Assistant Home or split project child the SQLite update is
// conditional on ws.Version; a stale write returns workspace.ErrStaleWorkspaceVersion.
func (a *WorkspaceStoreAdapter) Save(ws *workspace.Workspace) error {
	return a.save(ws, ws.Version, false)
}

// SaveExpecting implements workspace.VersionedSaver: the row is updated only
// while its stored version still equals expectedVersion, in one conditional
// statement. SyncStore passes the version the writer read before the folder
// mirror bumped it.
func (a *WorkspaceStoreAdapter) SaveExpecting(ws *workspace.Workspace, expectedVersion int64) error {
	return a.save(ws, expectedVersion, true)
}

func (a *WorkspaceStoreAdapter) save(ws *workspace.Workspace, expectedVersion int64, strict bool) error {
	ctx := context.Background()

	// Convert workspace.Workspace to session.Workspace
	sessionWS := a.toSessionWorkspace(ws)

	// Check if workspace exists
	existing, err := a.store.GetWorkspace(ctx, ws.ID)
	if err == ErrWorkspaceNotFound {
		// Create new workspace
		return a.store.CreateWorkspace(ctx, sessionWS)
	}
	if err != nil {
		return fmt.Errorf("failed to check existing workspace: %w", err)
	}

	// Update existing workspace
	sessionWS.SessionCount = existing.SessionCount // Preserve session count
	sessionWS.ParentID = existing.ParentID         // Preserve parent relationship
	sessionWS.Color = existing.Color               // Preserve color
	if a.agentSnapshots != nil {
		// The private-aware SyncStore has already published this exact version
		// and timestamp to workspace.json. HybridStore.UpdateWorkspace would
		// stamp a later time, making every otherwise consistent capture fail.
		direct := NewSQLiteStore(a.store.DB())
		if strict {
			return translateWorkspaceVersionConflict(direct.UpdateWorkspaceExpecting(ctx, sessionWS, expectedVersion))
		}
		return translateWorkspaceVersionConflict(direct.UpdateWorkspace(ctx, sessionWS))
	}
	if strict {
		if cas, ok := a.store.(workspaceVersionUpdater); ok {
			return translateWorkspaceVersionConflict(cas.UpdateWorkspaceExpecting(ctx, sessionWS, expectedVersion))
		}
	}
	return translateWorkspaceVersionConflict(a.store.UpdateWorkspace(ctx, sessionWS))
}

func translateWorkspaceVersionConflict(err error) error {
	if errors.Is(err, ErrWorkspaceVersionConflict) {
		return fmt.Errorf("%w: %w", workspace.ErrStaleWorkspaceVersion, err)
	}
	return err
}

// SetWorkspaceParent updates the explicit hierarchy column without routing
// through Save's protection for partial workspace projections. SyncStore uses
// this after the canonical folder move succeeds.
func (a *WorkspaceStoreAdapter) SetWorkspaceParent(workspaceID, parentID string) error {
	ctx := context.Background()
	current, err := a.store.GetWorkspace(ctx, workspaceID)
	if err != nil {
		return err
	}
	current.ParentID = strings.TrimSpace(parentID)
	return a.store.UpdateWorkspace(ctx, current)
}

// Get retrieves a workspace by ID and converts to workspace.Workspace.
func (a *WorkspaceStoreAdapter) Get(id string) (*workspace.Workspace, error) {
	ctx := context.Background()

	sessionWS, err := a.store.GetWorkspace(ctx, id)
	if err == ErrWorkspaceNotFound {
		return nil, fmt.Errorf("workspace %s not found", id)
	}
	if err != nil {
		return nil, err
	}

	return a.toAgentWorkspace(sessionWS), nil
}

// ResolveSlug resolves only a canonical current folder slug. Production
// HybridStore values provide an indexed SQLite lookup; the listing fallback
// keeps lightweight test stores compatible without ever consulting Get(id).
func (a *WorkspaceStoreAdapter) ResolveSlug(slug string) (*workspace.Workspace, error) {
	if !workspace.IsCanonicalWorkspaceSlug(slug) {
		return nil, workspace.ErrWorkspaceSlugNotFound
	}
	ctx := context.Background()
	type slugStore interface {
		GetWorkspaceBySlug(context.Context, string) (*Workspace, error)
	}
	if indexed, ok := a.store.(slugStore); ok {
		ws, err := indexed.GetWorkspaceBySlug(ctx, slug)
		if err == ErrWorkspaceNotFound {
			return nil, workspace.ErrWorkspaceSlugNotFound
		}
		if err != nil {
			return nil, err
		}
		return a.toAgentWorkspace(ws), nil
	}

	workspaces, err := a.store.ListWorkspaces(ctx)
	if err != nil {
		return nil, err
	}
	for i := range workspaces {
		candidate := &workspaces[i]
		if candidate.Status == WorkspaceStatusTrashed || candidate.Status == WorkspaceStatusMissing {
			continue
		}
		if strings.EqualFold(candidate.FolderSlug, slug) {
			return a.toAgentWorkspace(candidate), nil
		}
	}
	return nil, workspace.ErrWorkspaceSlugNotFound
}

// List returns all workspace IDs.
func (a *WorkspaceStoreAdapter) List() ([]string, error) {
	ctx := context.Background()

	workspaces, err := a.store.ListWorkspaces(ctx)
	if err != nil {
		return nil, err
	}

	ids := make([]string, len(workspaces))
	for i, ws := range workspaces {
		ids[i] = ws.ID
	}
	return ids, nil
}

// Delete removes a workspace from storage.
func (a *WorkspaceStoreAdapter) Delete(id string) error {
	ctx := context.Background()
	return a.store.DeleteWorkspace(ctx, id)
}

// ListActive returns metadata-only projections for compatibility. New listing
// consumers should use ListActiveSummaries; mutate through Update, not these
// partial Workspace values.
func (a *WorkspaceStoreAdapter) ListActive() ([]*workspace.Workspace, error) {
	ctx := context.Background()

	workspaces, err := a.store.ListWorkspaces(ctx)
	if err != nil {
		return nil, err
	}

	active := make([]*workspace.Workspace, 0)
	for _, ws := range workspaces {
		if ws.Status == WorkspaceStatusActive || ws.Status == "" {
			active = append(active, a.toAgentWorkspace(&ws))
		}
	}
	return active, nil
}

// ListActiveSummaries returns metadata without constructing a writable
// Workspace or decoding its orchestration and capability state.
func (a *WorkspaceStoreAdapter) ListActiveSummaries() ([]workspace.WorkspaceSummary, error) {
	listed, err := a.store.ListWorkspaces(context.Background())
	if err != nil {
		return nil, err
	}
	summaries := make([]workspace.WorkspaceSummary, 0, len(listed))
	for _, ws := range listed {
		if ws.Status != WorkspaceStatusActive && ws.Status != "" {
			continue
		}
		summaries = append(summaries, workspace.WorkspaceSummary{
			ID: ws.ID, Name: ws.Name, Kind: string(NormalizeWorkspaceKind(string(ws.Kind))),
			Description: ws.Description, FolderSlug: ws.FolderSlug,
			Shape:       ws.Shape(),
			OwnerUserID: normalizeOwnerUserID(ws.OwnerUserID), ParentID: ws.ParentID, OrderIndex: ws.OrderIndex,
			Status: workspace.StatusActive, Version: ws.Version, CreatedAt: ws.CreatedAt, UpdatedAt: ws.UpdatedAt,
		})
	}
	return summaries, nil
}

// ListActiveForScheduling returns active workspaces for the task scheduler with
// chat history omitted. The scheduler reads only scheduling state (tasks, scheduled
// tasks, mission fields, status) and routes writes through Update (which re-fetches
// the full record), so dropping Messages avoids deserializing chat history for every
// workspace each tick. Falls back to the full ListActive when the backing store does
// not support the lighter query.
func (a *WorkspaceStoreAdapter) ListActiveForScheduling() ([]*workspace.Workspace, error) {
	ctx := context.Background()

	type schedulingStore interface {
		ListWorkspacesForScheduling(ctx context.Context) ([]Workspace, error)
	}
	ss, ok := a.store.(schedulingStore)
	if !ok {
		return a.ListActive()
	}

	workspaces, err := ss.ListWorkspacesForScheduling(ctx)
	if err != nil {
		return nil, err
	}

	active := make([]*workspace.Workspace, 0, len(workspaces))
	for i := range workspaces {
		ws := workspaces[i]
		if ws.Status != WorkspaceStatusActive && ws.Status != "" {
			continue
		}
		active = append(active, a.toAgentWorkspace(&ws))
	}
	return active, nil
}

// toSessionWorkspace converts workspace.Workspace to session.Workspace.
func (a *WorkspaceStoreAdapter) toSessionWorkspace(ws *workspace.Workspace) *Workspace {
	sessionWS := &Workspace{
		ID:                     ws.ID,
		Name:                   ws.Name,
		Kind:                   NormalizeWorkspaceKind(ws.Kind),
		Description:            ws.Description,
		FolderSlug:             ws.FolderSlug,
		ProjectPath:            ws.ProjectPath,
		Designation:            NormalizeWorkspaceDesignation(ws.Designation),
		AllowNativeMCPCLI:      ws.AllowNativeMCPCLI,
		Tags:                   append([]string(nil), ws.Tags...),
		OwnerUserID:            normalizeOwnerUserID(ws.OwnerUserID),
		ParentID:               ws.ParentID,
		OrderIndex:             ws.OrderIndex,
		CreatedAt:              ws.CreatedAt,
		UpdatedAt:              ws.UpdatedAt,
		SharedData:             ws.SharedData,
		Status:                 WorkspaceStatus(ws.Status),
		Version:                ws.Version,
		TicketMigrationVersion: ws.TicketMigrationVersion,
		TicketSequence:         ws.TicketSequence,
	}

	// Convert AgentInstances
	if len(ws.AgentInstances) > 0 {
		sessionWS.AgentInstances = make([]AgentInstance, len(ws.AgentInstances))
		for i, ai := range ws.AgentInstances {
			sessionWS.AgentInstances[i] = AgentInstance{
				CatalogHireID:      ai.CatalogHireID,
				CatalogOnly:        ai.CatalogOnly,
				ID:                 ai.ID,
				Name:               ai.Name,
				InstanceNumber:     ai.InstanceNumber,
				NodeID:             ai.NodeID,
				Role:               ai.Role,
				Description:        ai.Description,
				CustomInstructions: ai.CustomInstructions,
				RoleID:             ai.RoleID,
				RoleSource:         ai.RoleSource,
				EntryPoint:         ai.EntryPoint,
				CreatedAt:          ai.CreatedAt,
			}
		}
	}

	// Convert Layout
	if ws.Layout != nil {
		sessionWS.Layout = convertToSessionLayout(ws.Layout)
	}

	// Serialize orchestration data as JSON with error logging
	if len(ws.Messages) > 0 {
		if data, err := json.Marshal(ws.Messages); err != nil {
			logger.Warn("Failed to marshal workspace messages", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.MessagesJSON = data
		}
	}
	if len(ws.Tasks) > 0 {
		if data, err := json.Marshal(ws.Tasks); err != nil {
			logger.Warn("Failed to marshal workspace tasks", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.TasksJSON = data
		}
	}
	if len(ws.Attachments) > 0 {
		if data, err := json.Marshal(ws.Attachments); err != nil {
			logger.Warn("Failed to marshal workspace attachments", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.AttachmentsJSON = data
		}
	}
	if len(ws.Folders) > 0 {
		if data, err := json.Marshal(ws.Folders); err != nil {
			logger.Warn("Failed to marshal workspace folders", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.FoldersJSON = data
		}
	}
	if len(ws.ScheduledTasks) > 0 {
		if data, err := json.Marshal(ws.ScheduledTasks); err != nil {
			logger.Warn("Failed to marshal workspace scheduled tasks", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.ScheduledTasksJSON = data
		}
	}
	// Store nodes are retired: tickets carry their own targets, and a legacy row's
	// nodes are migrated when it is read (toAgentWorkspace), so none are written.
	// The store_nodes_json column stays as a legacy read-only column.
	if len(ws.Workflows) > 0 {
		if data, err := json.Marshal(ws.Workflows); err != nil {
			logger.Warn("Failed to marshal workspace workflows", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.WorkflowsJSON = data
		}
	}
	if len(ws.DirectoryReferences) > 0 {
		if data, err := json.Marshal(ws.DirectoryReferences); err != nil {
			logger.Warn("Failed to marshal workspace directory references", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.DirectoryReferencesJSON = data
		}
	}
	if len(ws.MCPBindings) > 0 {
		if data, err := json.Marshal(ws.MCPBindings); err != nil {
			logger.Warn("Failed to marshal workspace MCP bindings", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.MCPBindingsJSON = data
		}
	}
	if len(ws.AgentMCPAccess) > 0 {
		if data, err := json.Marshal(ws.AgentMCPAccess); err != nil {
			logger.Warn("Failed to marshal workspace agent MCP access", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.AgentMCPAccessJSON = data
		}
	}
	if len(ws.SkillBindings) > 0 {
		if data, err := json.Marshal(ws.SkillBindings); err != nil {
			logger.Warn("Failed to marshal workspace skill bindings", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.SkillBindingsJSON = data
		}
	}
	if len(ws.AgentSkillAccess) > 0 {
		if data, err := json.Marshal(ws.AgentSkillAccess); err != nil {
			logger.Warn("Failed to marshal workspace agent skill access", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.AgentSkillAccessJSON = data
		}
	}
	if len(ws.Opportunities) > 0 {
		if data, err := json.Marshal(ws.Opportunities); err != nil {
			logger.Warn("Failed to marshal workspace opportunities", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.OpportunitiesJSON = data
		}
	}
	if len(ws.InstalledCapabilities) > 0 {
		if data, err := json.Marshal(ws.InstalledCapabilities); err != nil {
			logger.Warn("Failed to marshal workspace installed capabilities", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.InstalledCapabilitiesJSON = data
		}
	}
	// Toolboxes, assignments, and migration state travel together: a Toolbox
	// this store dropped would turn its assignment into an unreadable pin, and
	// the runtime fails an agent closed rather than guessing (see
	// toolboxAssignmentForInstance).
	if len(ws.Toolboxes) > 0 || len(ws.ToolboxAssignments) > 0 || ws.ToolboxMigration != nil ||
		ws.GoalBrief != nil || ws.GoalToolboxPolicy != nil {
		state := workspaceToolboxState{
			Toolboxes:         ws.Toolboxes,
			Assignments:       ws.ToolboxAssignments,
			Migration:         ws.ToolboxMigration,
			GoalBrief:         ws.GoalBrief,
			GoalToolboxPolicy: ws.GoalToolboxPolicy,
		}
		if data, err := json.Marshal(state); err != nil {
			logger.Warn("Failed to marshal workspace toolboxes", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			sessionWS.ToolboxStateJSON = data
		}
	}

	// The Goal envelope is written UNCONDITIONALLY, even when every field is
	// empty. That is what makes "no envelope" mean "this record predates the
	// column" rather than "this workspace has no Goal" — the distinction
	// SyncStore relies on to heal a legacy row without resurrecting a Goal the
	// user cleared.
	if data, err := json.Marshal(workspaceMissionState{
		Mission:                 ws.Mission,
		MissionEnabled:          ws.MissionEnabled,
		AutonomyPolicy:          ws.AutonomyPolicy,
		Cadence:                 ws.Cadence,
		LastMissionRunAt:        ws.LastMissionRunAt,
		NextMissionRunAt:        ws.NextMissionRunAt,
		MissionExecutionCount:   ws.MissionExecutionCount,
		MissionFailureCount:     ws.MissionFailureCount,
		MissionCadenceHeartbeat: ws.MissionCadenceHeartbeat,
		MissionRuns:             ws.MissionRuns,
		DismissedSuggestions:    ws.DismissedSuggestions,
		BackupCheck:             ws.BackupCheck,
		GoalFirstRunPending:     ws.GoalFirstRunPending,
		GoalFirstRunState:       ws.GoalFirstRunState,
	}); err != nil {
		logger.Warn("Failed to marshal workspace goal", logger.Fields{"workspace_id": ws.ID, "error": err})
	} else {
		sessionWS.MissionStateJSON = data
	}

	if data, err := json.Marshal(workspaceAssistantProgramEnvelope{
		State: ws.GetAssistantProgramState(),
		Link:  ws.GetAssistantProjectLink(),
	}); err != nil {
		logger.Warn("Failed to marshal assistant program state", logger.Fields{"workspace_id": ws.ID, "error": err})
	} else {
		sessionWS.AssistantProgramJSON = data
	}

	return sessionWS
}

// workspaceMissionState is the envelope carried in MissionStateJSON.
//
// Config and counters travel together because they are only meaningful
// together: a cadence with no NextMissionRunAt reads as permanently due, and
// counters without their cadence cannot be interpreted at all.
type workspaceAssistantProgramEnvelope struct {
	State *workspace.AssistantProgramState `json:"state,omitempty"`
	Link  *workspace.AssistantProjectLink  `json:"link,omitempty"`
}

type workspaceMissionState struct {
	Mission                 string                           `json:"mission,omitempty"`
	MissionEnabled          bool                             `json:"mission_enabled,omitempty"`
	AutonomyPolicy          workspace.AutonomyPolicy         `json:"autonomy_policy,omitempty"`
	Cadence                 *workspace.ScheduleConfig        `json:"cadence,omitempty"`
	LastMissionRunAt        *time.Time                       `json:"last_mission_run_at,omitempty"`
	NextMissionRunAt        *time.Time                       `json:"next_mission_run_at,omitempty"`
	MissionExecutionCount   int                              `json:"mission_execution_count,omitempty"`
	MissionFailureCount     int                              `json:"mission_failure_count,omitempty"`
	MissionCadenceHeartbeat bool                             `json:"mission_cadence_heartbeat,omitempty"`
	MissionRuns             []workspace.MissionRunRecord     `json:"mission_runs,omitempty"`
	DismissedSuggestions    []workspace.DismissedSuggestion  `json:"dismissed_suggestions,omitempty"`
	BackupCheck             *workspace.BackupCheckSettlement `json:"backup_check,omitempty"`
	GoalFirstRunPending     bool                             `json:"goal_first_run_pending,omitempty"`
	GoalFirstRunState       string                           `json:"goal_first_run_state,omitempty"`
}

// workspaceToolboxState is the envelope carried in ToolboxStateJSON.
//
// The Goal brief and policy ride along because they are read and written with
// the toolboxes they reference: a pinned policy naming a toolbox this store did
// not carry would be an unresolvable pin that stops the goal at preflight.
type workspaceToolboxState struct {
	Toolboxes         []workspace.ToolboxDefinition      `json:"toolboxes,omitempty"`
	Assignments       []workspace.AgentToolboxAssignment `json:"toolbox_assignments,omitempty"`
	Migration         *workspace.ToolboxMigrationState   `json:"toolbox_migration,omitempty"`
	GoalBrief         *workspace.GoalBrief               `json:"goal_brief,omitempty"`
	GoalToolboxPolicy *workspace.GoalToolboxPolicy       `json:"goal_toolbox_policy,omitempty"`
}

// toAgentWorkspace converts session.Workspace to workspace.Workspace.
func (a *WorkspaceStoreAdapter) toAgentWorkspace(ws *Workspace) *workspace.Workspace {
	agentWS := &workspace.Workspace{
		ID:                     ws.ID,
		Name:                   ws.Name,
		Kind:                   string(NormalizeWorkspaceKind(string(ws.Kind))),
		Description:            ws.Description,
		FolderSlug:             ws.FolderSlug,
		ProjectPath:            ws.ProjectPath,
		Designation:            string(NormalizeWorkspaceDesignation(string(ws.Designation))),
		AllowNativeMCPCLI:      ws.AllowNativeMCPCLI,
		Tags:                   append([]string(nil), ws.Tags...),
		OwnerUserID:            normalizeOwnerUserID(ws.OwnerUserID),
		ParentID:               ws.ParentID,
		OrderIndex:             ws.OrderIndex,
		CreatedAt:              ws.CreatedAt,
		UpdatedAt:              ws.UpdatedAt,
		SharedData:             ws.SharedData,
		Status:                 workspace.WorkspaceStatus(ws.Status),
		Version:                ws.Version,
		TicketMigrationVersion: ws.TicketMigrationVersion,
		TicketSequence:         ws.TicketSequence,
	}

	// Default status to active if not set
	if agentWS.Status == "" {
		agentWS.Status = workspace.StatusActive
	}

	// Convert AgentInstances
	if len(ws.AgentInstances) > 0 {
		agentWS.AgentInstances = make([]workspace.AgentInstance, len(ws.AgentInstances))
		for i, ai := range ws.AgentInstances {
			agentWS.AgentInstances[i] = workspace.AgentInstance{
				CatalogHireID:      ai.CatalogHireID,
				CatalogOnly:        ai.CatalogOnly,
				ID:                 ai.ID,
				Name:               ai.Name,
				InstanceNumber:     ai.InstanceNumber,
				NodeID:             ai.NodeID,
				Role:               ai.Role,
				Description:        ai.Description,
				CustomInstructions: ai.CustomInstructions,
				RoleID:             ai.RoleID,
				RoleSource:         ai.RoleSource,
				EntryPoint:         ai.EntryPoint,
				CreatedAt:          ai.CreatedAt,
			}
		}
	}

	// Convert Layout
	if ws.Layout != nil {
		agentWS.Layout = convertToAgentWorkspaceLayout(ws.Layout)
	}

	// Deserialize orchestration data from JSON with error logging
	if len(ws.MessagesJSON) > 0 {
		if err := json.Unmarshal(ws.MessagesJSON, &agentWS.Messages); err != nil {
			logger.Warn("Failed to unmarshal workspace messages", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}
	if agentWS.Messages == nil {
		agentWS.Messages = []workspace.AgentMessage{}
	}

	if len(ws.TasksJSON) > 0 {
		if err := json.Unmarshal(ws.TasksJSON, &agentWS.Tasks); err != nil {
			logger.Warn("Failed to unmarshal workspace tasks", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}
	if agentWS.Tasks == nil {
		agentWS.Tasks = []workspace.Task{}
	}

	if len(ws.AttachmentsJSON) > 0 {
		if err := json.Unmarshal(ws.AttachmentsJSON, &agentWS.Attachments); err != nil {
			logger.Warn("Failed to unmarshal workspace attachments", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}

	if len(ws.FoldersJSON) > 0 {
		if err := json.Unmarshal(ws.FoldersJSON, &agentWS.Folders); err != nil {
			logger.Warn("Failed to unmarshal workspace folders", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}
	if agentWS.Folders == nil {
		agentWS.Folders = []workspace.Folder{}
	}

	if len(ws.ScheduledTasksJSON) > 0 {
		if err := json.Unmarshal(ws.ScheduledTasksJSON, &agentWS.ScheduledTasks); err != nil {
			logger.Warn("Failed to unmarshal workspace scheduled tasks", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}

	if len(ws.StoreNodesJSON) > 0 {
		if err := json.Unmarshal(ws.StoreNodesJSON, &agentWS.LegacyStoreNodes); err != nil {
			logger.Warn("Failed to unmarshal workspace store nodes", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}

	if len(ws.WorkflowsJSON) > 0 {
		if err := json.Unmarshal(ws.WorkflowsJSON, &agentWS.Workflows); err != nil {
			logger.Warn("Failed to unmarshal workspace workflows", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}
	if agentWS.Workflows == nil {
		agentWS.Workflows = make(map[string]workspace.Workflow)
	}

	if len(ws.DirectoryReferencesJSON) > 0 {
		if err := json.Unmarshal(ws.DirectoryReferencesJSON, &agentWS.DirectoryReferences); err != nil {
			logger.Warn("Failed to unmarshal workspace directory references", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}
	if agentWS.DirectoryReferences == nil {
		agentWS.DirectoryReferences = []workspace.DirectoryReference{}
	}

	if len(ws.MCPBindingsJSON) > 0 {
		if err := json.Unmarshal(ws.MCPBindingsJSON, &agentWS.MCPBindings); err != nil {
			logger.Warn("Failed to unmarshal workspace MCP bindings", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}
	if agentWS.MCPBindings == nil {
		agentWS.MCPBindings = []workspace.MCPBinding{}
	}

	if len(ws.AgentMCPAccessJSON) > 0 {
		if err := json.Unmarshal(ws.AgentMCPAccessJSON, &agentWS.AgentMCPAccess); err != nil {
			logger.Warn("Failed to unmarshal workspace agent MCP access", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}
	if agentWS.AgentMCPAccess == nil {
		agentWS.AgentMCPAccess = []workspace.AgentMCPAccess{}
	}

	if len(ws.SkillBindingsJSON) > 0 {
		if err := json.Unmarshal(ws.SkillBindingsJSON, &agentWS.SkillBindings); err != nil {
			logger.Warn("Failed to unmarshal workspace skill bindings", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}
	if agentWS.SkillBindings == nil {
		agentWS.SkillBindings = []workspace.SkillBinding{}
	}

	if len(ws.AgentSkillAccessJSON) > 0 {
		if err := json.Unmarshal(ws.AgentSkillAccessJSON, &agentWS.AgentSkillAccess); err != nil {
			logger.Warn("Failed to unmarshal workspace agent skill access", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}
	if agentWS.AgentSkillAccess == nil {
		agentWS.AgentSkillAccess = []workspace.AgentSkillAccess{}
	}

	if len(ws.OpportunitiesJSON) > 0 {
		if err := json.Unmarshal(ws.OpportunitiesJSON, &agentWS.Opportunities); err != nil {
			logger.Warn("Failed to unmarshal workspace opportunities", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}

	if len(ws.InstalledCapabilitiesJSON) > 0 {
		if err := json.Unmarshal(ws.InstalledCapabilitiesJSON, &agentWS.InstalledCapabilities); err != nil {
			logger.Warn("Failed to unmarshal workspace installed capabilities", logger.Fields{"workspace_id": ws.ID, "error": err})
		}
	}
	// Deliberately left nil (not an empty slice) when absent: nil means "this
	// record carried no capability data", which is what lets SyncStore.Save
	// restore the canonical collection instead of writing an erasure. Contrast
	// with MCPBindings above, where an empty slice is the intended zero value.
	if len(ws.ToolboxStateJSON) > 0 {
		var state workspaceToolboxState
		if err := json.Unmarshal(ws.ToolboxStateJSON, &state); err != nil {
			logger.Warn("Failed to unmarshal workspace toolboxes", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			agentWS.Toolboxes = state.Toolboxes
			agentWS.ToolboxAssignments = state.Assignments
			agentWS.ToolboxMigration = state.Migration
			agentWS.GoalBrief = state.GoalBrief
			agentWS.GoalToolboxPolicy = state.GoalToolboxPolicy
		}
	}

	agentWS.RetireFiling()
	agentWS.InstalledCapabilities = workspace.NormalizeInstalledCapabilities(agentWS.InstalledCapabilities)

	if len(ws.AssistantProgramJSON) > 0 {
		var envelope workspaceAssistantProgramEnvelope
		if err := json.Unmarshal(ws.AssistantProgramJSON, &envelope); err != nil {
			logger.Warn("Failed to unmarshal assistant program state", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			agentWS.AssistantProgramState = workspace.CloneAssistantProgramState(envelope.State)
			agentWS.AssistantProjectLink = workspace.CloneAssistantProjectLink(envelope.Link)
		}
	}

	if len(ws.MissionStateJSON) > 0 {
		var mission workspaceMissionState
		if err := json.Unmarshal(ws.MissionStateJSON, &mission); err != nil {
			logger.Warn("Failed to unmarshal workspace goal", logger.Fields{"workspace_id": ws.ID, "error": err})
		} else {
			// An envelope was present, so whatever it says — including a Goal
			// the user cleared — is the truth and must not be healed away.
			agentWS.MarkMissionLoaded()
			agentWS.Mission = mission.Mission
			agentWS.MissionEnabled = mission.MissionEnabled
			agentWS.AutonomyPolicy = mission.AutonomyPolicy
			agentWS.Cadence = mission.Cadence
			agentWS.LastMissionRunAt = mission.LastMissionRunAt
			agentWS.NextMissionRunAt = mission.NextMissionRunAt
			agentWS.MissionExecutionCount = mission.MissionExecutionCount
			agentWS.MissionFailureCount = mission.MissionFailureCount
			agentWS.MissionCadenceHeartbeat = mission.MissionCadenceHeartbeat
			agentWS.MissionRuns = mission.MissionRuns
			agentWS.DismissedSuggestions = mission.DismissedSuggestions
			agentWS.BackupCheck = mission.BackupCheck
			agentWS.GoalFirstRunPending = mission.GoalFirstRunPending
			agentWS.GoalFirstRunState = mission.GoalFirstRunState
		}
	}

	if agentWS.SharedData == nil {
		agentWS.SharedData = make(map[string]any)
	}

	// A row written before store nodes were retired still holds them. They are
	// read here, with the tickets that name them, and become plain ticket targets,
	// so nothing downstream ever sees a store node. The row itself is rewritten
	// by the startup pass (with a backup), never by a read.
	workspace.MigrateLegacyStoreNodes(agentWS)

	return agentWS
}

// convertToSessionLayout converts workspace.CanvasLayout to session.CanvasLayout.
func convertToSessionLayout(layout *workspace.CanvasLayout) *CanvasLayout {
	if layout == nil {
		return nil
	}

	sessionLayout := &CanvasLayout{
		Scale:   layout.Scale,
		OffsetX: layout.OffsetX,
		OffsetY: layout.OffsetY,
	}

	if layout.TaskPositions != nil {
		sessionLayout.TaskPositions = make(map[string]Position)
		for k, v := range layout.TaskPositions {
			sessionLayout.TaskPositions[k] = Position{X: v.X, Y: v.Y}
		}
	}

	if layout.AgentPositions != nil {
		sessionLayout.AgentPositions = make(map[string]Position)
		for k, v := range layout.AgentPositions {
			sessionLayout.AgentPositions[k] = Position{X: v.X, Y: v.Y}
		}
	}

	if layout.AttachmentPositions != nil {
		sessionLayout.AttachmentPositions = make(map[string]Position)
		for k, v := range layout.AttachmentPositions {
			sessionLayout.AttachmentPositions[k] = Position{X: v.X, Y: v.Y}
		}
	}

	if layout.SchedulerPositions != nil {
		sessionLayout.SchedulerPositions = make(map[string]Position)
		for k, v := range layout.SchedulerPositions {
			sessionLayout.SchedulerPositions[k] = Position{X: v.X, Y: v.Y}
		}
	}

	if layout.StorePositions != nil {
		sessionLayout.StorePositions = make(map[string]Position)
		for k, v := range layout.StorePositions {
			sessionLayout.StorePositions[k] = Position{X: v.X, Y: v.Y}
		}
	}

	if layout.DirectoryPositions != nil {
		sessionLayout.DirectoryPositions = make(map[string]Position)
		for k, v := range layout.DirectoryPositions {
			sessionLayout.DirectoryPositions[k] = Position{X: v.X, Y: v.Y}
		}
	}

	if layout.FolderPositions != nil {
		sessionLayout.FolderPositions = make(map[string]Position)
		for k, v := range layout.FolderPositions {
			sessionLayout.FolderPositions[k] = Position{X: v.X, Y: v.Y}
		}
	}

	if layout.StationPositions != nil {
		sessionLayout.StationPositions = make(map[string]Position)
		for k, v := range layout.StationPositions {
			sessionLayout.StationPositions[k] = Position{X: v.X, Y: v.Y}
		}
	}

	if len(layout.WorkflowConnections) > 0 {
		sessionLayout.WorkflowConnections = make([]WorkflowConnectionLayout, len(layout.WorkflowConnections))
		for i, conn := range layout.WorkflowConnections {
			sessionLayout.WorkflowConnections[i] = WorkflowConnectionLayout{
				ID:       conn.ID,
				From:     conn.From,
				FromPort: conn.FromPort,
				To:       conn.To,
				ToPort:   conn.ToPort,
				Color:    conn.Color,
				Animated: conn.Animated,
			}
		}
	}

	return sessionLayout
}

// convertToAgentWorkspaceLayout converts session.CanvasLayout to workspace.CanvasLayout.
func convertToAgentWorkspaceLayout(layout *CanvasLayout) *workspace.CanvasLayout {
	if layout == nil {
		return nil
	}

	agentLayout := &workspace.CanvasLayout{
		Scale:   layout.Scale,
		OffsetX: layout.OffsetX,
		OffsetY: layout.OffsetY,
	}

	if layout.TaskPositions != nil {
		agentLayout.TaskPositions = make(map[string]workspace.Position)
		for k, v := range layout.TaskPositions {
			agentLayout.TaskPositions[k] = workspace.Position{X: v.X, Y: v.Y}
		}
	}

	if layout.AgentPositions != nil {
		agentLayout.AgentPositions = make(map[string]workspace.Position)
		for k, v := range layout.AgentPositions {
			agentLayout.AgentPositions[k] = workspace.Position{X: v.X, Y: v.Y}
		}
	}

	if layout.AttachmentPositions != nil {
		agentLayout.AttachmentPositions = make(map[string]workspace.Position)
		for k, v := range layout.AttachmentPositions {
			agentLayout.AttachmentPositions[k] = workspace.Position{X: v.X, Y: v.Y}
		}
	}

	if layout.SchedulerPositions != nil {
		agentLayout.SchedulerPositions = make(map[string]workspace.Position)
		for k, v := range layout.SchedulerPositions {
			agentLayout.SchedulerPositions[k] = workspace.Position{X: v.X, Y: v.Y}
		}
	}

	if layout.StorePositions != nil {
		agentLayout.StorePositions = make(map[string]workspace.Position)
		for k, v := range layout.StorePositions {
			agentLayout.StorePositions[k] = workspace.Position{X: v.X, Y: v.Y}
		}
	}

	if layout.DirectoryPositions != nil {
		agentLayout.DirectoryPositions = make(map[string]workspace.Position)
		for k, v := range layout.DirectoryPositions {
			agentLayout.DirectoryPositions[k] = workspace.Position{X: v.X, Y: v.Y}
		}
	}

	if layout.FolderPositions != nil {
		agentLayout.FolderPositions = make(map[string]workspace.Position)
		for k, v := range layout.FolderPositions {
			agentLayout.FolderPositions[k] = workspace.Position{X: v.X, Y: v.Y}
		}
	}

	if layout.StationPositions != nil {
		agentLayout.StationPositions = make(map[string]workspace.Position)
		for k, v := range layout.StationPositions {
			agentLayout.StationPositions[k] = workspace.Position{X: v.X, Y: v.Y}
		}
	}

	if len(layout.WorkflowConnections) > 0 {
		agentLayout.WorkflowConnections = make([]workspace.WorkflowConnectionLayout, len(layout.WorkflowConnections))
		for i, conn := range layout.WorkflowConnections {
			agentLayout.WorkflowConnections[i] = workspace.WorkflowConnectionLayout{
				ID:       conn.ID,
				From:     conn.From,
				FromPort: conn.FromPort,
				To:       conn.To,
				ToPort:   conn.ToPort,
				Color:    conn.Color,
				Animated: conn.Animated,
			}
		}
	}

	return agentLayout
}

// Ensure WorkspaceStoreAdapter implements workspace.Store
var _ workspace.Store = (*WorkspaceStoreAdapter)(nil)

// adapterLocks serializes Update calls per workspace inside a single
// adapter instance. The session-backed store has its own concurrency
// strategy at the SQL layer; the lock here protects the
// load → mutate → save read-modify-write window inside this process.
var adapterLocks workspace.LockTable

// Lock acquires the per-workspace mutex used by Update. Save itself does not
// acquire the lock — callers that bypass Update can still race.
func (a *WorkspaceStoreAdapter) Lock(wsID string) func() {
	return adapterLocks.Lock(wsID)
}

// Update applies fn to the workspace and persists the result, atomic against
// other Update calls on the same workspace within this process.
func (a *WorkspaceStoreAdapter) Update(wsID string, fn func(*workspace.Workspace) error) error {
	return workspace.CanonicalUpdate(a, wsID, fn)
}

// CreateWorkspaceViaAdapter creates a new workspace through the adapter interface.
// This is a helper for creating workspaces with proper defaults.
func (a *WorkspaceStoreAdapter) CreateWorkspaceViaAdapter(name, description string, agents []string) (*workspace.Workspace, error) {
	now := time.Now()
	ws := &workspace.Workspace{
		ID:          generateID(),
		Name:        name,
		Description: description,
		Status:      workspace.StatusActive,
		SharedData:  make(map[string]any),
		Messages:    []workspace.AgentMessage{},
		Tasks:       []workspace.Task{},
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	for _, agentName := range agents {
		if err := ws.AddAgent(agentName); err != nil {
			return nil, err
		}
	}

	if err := a.Save(ws); err != nil {
		return nil, err
	}

	return ws, nil
}

// GetFilesPath returns the path for storing files for a workspace.
// Uses a workspaces directory under the current working directory.
func (a *WorkspaceStoreAdapter) GetFilesPath(workspaceID string) string {
	// Default to "workspaces" directory, similar to FileStore
	baseDir := "workspaces"
	if p := os.Getenv("WORKSPACE_DIR"); p != "" {
		baseDir = p
	}
	return filepath.Join(baseDir, workspaceID, "files")
}

// GetOutputsPath returns the path for auto-saved task results for a workspace.
// Uses a workspaces directory under the current working directory.
func (a *WorkspaceStoreAdapter) GetOutputsPath(workspaceID string) string {
	// Default to "workspaces" directory, similar to FileStore
	baseDir := "workspaces"
	if p := os.Getenv("WORKSPACE_DIR"); p != "" {
		baseDir = p
	}
	return filepath.Join(baseDir, workspaceID, "outputs")
}

// GetWorkspaceAgent returns a workspace-local agent snapshot from disk.
// The session-backed adapter does not store snapshots itself; it reads from
// the workspace folder when one is available via WORKSPACE_DIR.
func (a *WorkspaceStoreAdapter) GetWorkspaceAgent(workspaceID, agentName string) (*agent.Agent, bool, error) {
	if a.agentSnapshots != nil {
		return a.agentSnapshots.GetWorkspaceAgent(workspaceID, agentName)
	}
	folder := workspaceFolderForAdapter(workspaceID)
	if folder == "" {
		return nil, false, nil
	}
	return workspace.ReadWorkspaceAgentFromFolder(folder, agentName)
}

// SaveWorkspaceAgent writes a workspace-local agent snapshot to disk.
func (a *WorkspaceStoreAdapter) SaveWorkspaceAgent(workspaceID, agentName string, ag *agent.Agent) error {
	if a.agentSnapshots != nil {
		return a.agentSnapshots.SaveWorkspaceAgent(workspaceID, agentName, ag)
	}
	folder := workspaceFolderForAdapter(workspaceID)
	if folder == "" {
		return fmt.Errorf("workspace folder for %s not found", workspaceID)
	}
	return workspace.WriteWorkspaceAgentToFolder(folder, agentName, ag)
}

func workspaceFolderForAdapter(workspaceID string) string {
	if !workspacecontinuity.ValidID(workspaceID) {
		return ""
	}
	baseDir := "workspaces"
	if p := os.Getenv("WORKSPACE_DIR"); p != "" {
		baseDir = p
	}
	return filepath.Join(baseDir, workspaceID)
}

// generateID creates a new UUID for workspaces.
func generateID() string {
	return uuid.New().String()
}
