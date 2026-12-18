package session

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/logger"
)

// ============================================================================
// Workspace Operations
// ============================================================================

// workspaceJSONFields holds all serialized JSON fields for workspace storage.
type workspaceJSONFields struct {
	agentInstances        []byte
	tags                  []byte
	sharedData            []byte
	layout                []byte
	messages              []byte
	tasks                 []byte
	attachments           []byte
	folders               []byte
	scheduledTasks        []byte
	storeNodes            []byte
	workflows             []byte
	directoryReferences   []byte
	mcpBindings           []byte
	agentMCPAccess        []byte
	skillBindings         []byte
	agentSkillAccess      []byte
	opportunities         []byte
	installedCapabilities []byte
	toolboxState          []byte
	missionState          []byte
	assistantProgram      []byte
	status                WorkspaceStatus
}

func parseSQLiteTime(value any) (time.Time, error) {
	switch v := value.(type) {
	case time.Time:
		return v, nil
	case string:
		return parseSQLiteTimeString(v)
	case []byte:
		return parseSQLiteTimeString(string(v))
	case nil:
		return time.Time{}, fmt.Errorf("empty timestamp")
	default:
		return time.Time{}, fmt.Errorf("unsupported timestamp type %T", value)
	}
}

func parseSQLiteTimeString(value string) (time.Time, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return time.Time{}, fmt.Errorf("empty timestamp")
	}
	if parsed, err := parseSQLiteTimeStringFormats(trimmed); err == nil {
		return parsed, nil
	}
	// Some legacy rows were persisted from time.Time.String() with a fixed
	// numeric location, e.g. "2026-04-29 09:10:12.153866 -0400 -0400".
	// Drop the duplicated final zone token and parse the timestamp normally.
	fields := strings.Fields(trimmed)
	if len(fields) >= 4 && fields[len(fields)-1] == fields[len(fields)-2] {
		if parsed, err := parseSQLiteTimeStringFormats(strings.Join(fields[:len(fields)-1], " ")); err == nil {
			return parsed, nil
		}
	}
	return time.Time{}, fmt.Errorf("unsupported timestamp format %q", value)
}

func parseSQLiteTimeStringFormats(value string) (time.Time, error) {
	formats := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999999999 -0700",
		"2006-01-02 15:04:05.999999 -0700",
		"2006-01-02 15:04:05 -0700",
		"2006-01-02 15:04:05.999999999-07:00",
		"2006-01-02 15:04:05.999999999Z07:00",
		"2006-01-02 15:04:05.999999999",
		"2006-01-02 15:04:05",
		"2006-01-02T15:04:05.999999999",
		"2006-01-02T15:04:05",
	}
	for _, format := range formats {
		if parsed, err := time.Parse(format, value); err == nil {
			return parsed, nil
		}
	}
	return time.Time{}, fmt.Errorf("unsupported timestamp format %q", value)
}

func assignWorkspaceTimes(workspace *Workspace, createdAtRaw, updatedAtRaw any) error {
	createdAt, err := parseSQLiteTime(createdAtRaw)
	if err != nil {
		return fmt.Errorf("created_at: %w", err)
	}
	updatedAt, err := parseSQLiteTime(updatedAtRaw)
	if err != nil {
		return fmt.Errorf("updated_at: %w", err)
	}
	workspace.CreatedAt = createdAt
	workspace.UpdatedAt = updatedAt
	return nil
}

// serializeWorkspaceFields converts workspace fields to JSON for database storage.
// This centralizes the serialization logic used by both Create and Update operations.
func serializeWorkspaceFields(workspace *Workspace) workspaceJSONFields {
	fields := workspaceJSONFields{}

	// Serialize agent instances array
	if workspace.AgentInstances == nil {
		fields.agentInstances = []byte("[]")
	} else if data, err := json.Marshal(workspace.AgentInstances); err != nil {
		fields.agentInstances = []byte("[]")
	} else {
		fields.agentInstances = data
	}

	// Serialize tags array
	if workspace.Tags == nil {
		fields.tags = []byte("[]")
	} else if data, err := json.Marshal(workspace.Tags); err != nil {
		fields.tags = []byte("[]")
	} else {
		fields.tags = data
	}

	// Serialize shared data map
	if workspace.SharedData == nil {
		fields.sharedData = []byte("{}")
	} else if data, err := json.Marshal(workspace.SharedData); err != nil {
		fields.sharedData = []byte("{}")
	} else {
		fields.sharedData = data
	}

	// Serialize layout (optional)
	if workspace.Layout != nil {
		if data, err := json.Marshal(workspace.Layout); err == nil {
			fields.layout = data
		}
	}

	// Use existing JSON fields or defaults
	fields.messages = workspace.MessagesJSON
	if fields.messages == nil {
		fields.messages = []byte("[]")
	}
	fields.tasks = workspace.TasksJSON
	if fields.tasks == nil {
		fields.tasks = []byte("[]")
	}
	fields.attachments = workspace.AttachmentsJSON
	if fields.attachments == nil {
		fields.attachments = []byte("[]")
	}
	fields.folders = workspace.FoldersJSON
	if fields.folders == nil {
		fields.folders = []byte("[]")
	}
	fields.scheduledTasks = workspace.ScheduledTasksJSON
	if fields.scheduledTasks == nil {
		fields.scheduledTasks = []byte("[]")
	}
	fields.storeNodes = workspace.StoreNodesJSON
	if fields.storeNodes == nil {
		fields.storeNodes = []byte("[]")
	}
	fields.workflows = workspace.WorkflowsJSON
	if fields.workflows == nil {
		fields.workflows = []byte("{}")
	}
	fields.directoryReferences = workspace.DirectoryReferencesJSON
	if fields.directoryReferences == nil {
		fields.directoryReferences = []byte("[]")
	}
	fields.mcpBindings = workspace.MCPBindingsJSON
	if fields.mcpBindings == nil {
		fields.mcpBindings = []byte("[]")
	}
	fields.agentMCPAccess = workspace.AgentMCPAccessJSON
	if fields.agentMCPAccess == nil {
		fields.agentMCPAccess = []byte("[]")
	}
	fields.skillBindings = workspace.SkillBindingsJSON
	if fields.skillBindings == nil {
		fields.skillBindings = []byte("[]")
	}
	fields.agentSkillAccess = workspace.AgentSkillAccessJSON
	if fields.agentSkillAccess == nil {
		fields.agentSkillAccess = []byte("[]")
	}
	fields.opportunities = workspace.OpportunitiesJSON
	if fields.opportunities == nil {
		fields.opportunities = []byte("[]")
	}
	fields.installedCapabilities = workspace.InstalledCapabilitiesJSON
	if fields.installedCapabilities == nil {
		fields.installedCapabilities = []byte("[]")
	}
	fields.toolboxState = workspace.ToolboxStateJSON
	if fields.toolboxState == nil {
		fields.toolboxState = []byte("{}")
	}
	// NOT defaulted: a nil envelope must stay SQL NULL, because NULL is the
	// signal "this row predates the column" that lets SyncStore heal it from
	// disk exactly once (see migration036WorkspaceMission).
	fields.missionState = workspace.MissionStateJSON
	fields.assistantProgram = workspace.AssistantProgramJSON
	if fields.assistantProgram == nil {
		fields.assistantProgram = []byte("{}")
	}

	// Default status
	fields.status = workspace.Status
	if fields.status == "" {
		fields.status = WorkspaceStatusActive
	}

	return fields
}

// nullableJSON writes a nil envelope as SQL NULL rather than an empty string.
//
// The distinction is load-bearing for mission_state_json: NULL means "this row
// predates the column", which is the one case where healing from the canonical
// workspace.json is correct. An empty string would be indistinguishable from a
// Goal the user deliberately cleared, and healing that would resurrect it.
func nullableJSON(data []byte) any {
	if len(data) == 0 {
		return nil
	}
	return string(data)
}

func normalizeOwnerUserID(ownerUserID string) string {
	ownerUserID = strings.TrimSpace(ownerUserID)
	if ownerUserID == "" {
		return "local"
	}
	return ownerUserID
}

func isWorkspaceSlugUniqueError(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "unique constraint") &&
		(strings.Contains(message, "workspaces.folder_slug") || strings.Contains(message, "idx_workspaces_folder_slug"))
}

// CreateWorkspace creates a new workspace.
func (s *SQLiteStore) CreateWorkspace(ctx context.Context, workspace *Workspace) error {
	if workspace.ID == "" {
		return ErrInvalidID
	}

	if workspace.OrderIndex == 0 {
		nextIndex, err := s.nextWorkspaceOrderIndex(ctx, workspace.ParentID)
		if err != nil {
			return err
		}
		workspace.OrderIndex = nextIndex
	}

	return s.db.InTransaction(ctx, func(tx *sql.Tx) error {
		return insertWorkspace(ctx, tx, workspace)
	})
}

// insertWorkspace preserves the caller's IDs, dates, order and version. Ordinary
// creation prepares those above; receipt-owned restoration supplies its reviewed
// projection and transaction instead, without creation callbacks/defaults.
func insertWorkspace(ctx context.Context, exec interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, workspace *Workspace) error {
	owner := normalizeOwnerUserID(workspace.OwnerUserID)
	if owner == "local" {
		// App-record reset clears users and deliberately suppresses automatic
		// profile seeding. A new registration needs the local FK owner, not
		// the old profile. Create only the empty identity in this write; never
		// overwrite existing preferences or grant a foreign owner.
		if _, err := exec.ExecContext(ctx, `INSERT INTO users (id,created_at,updated_at)
			VALUES ('local',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) ON CONFLICT(id) DO NOTHING`); err != nil {
			return fmt.Errorf("establish local workspace owner: %w", err)
		}
	}
	f := serializeWorkspaceFields(workspace)
	_, err := exec.ExecContext(ctx, `
		INSERT INTO workspaces (id, name, folder_slug, kind, description, owner_user_id, parent_id, order_index, color, session_count, created_at, updated_at,
			agent_instances, tags, shared_data, status, layout,
			messages_json, tasks_json, attachments_json, folders_json, scheduled_tasks_json, store_nodes_json, workflows_json, directory_references_json,
			mcp_bindings_json, agent_mcp_access_json, skill_bindings_json, agent_skill_access_json, opportunities_json, installed_capabilities_json, toolbox_state_json, mission_state_json, assistant_program_json,
			ticket_migration_version, ticket_sequence, version, allow_native_mcp_cli)
		VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, workspace.ID, workspace.Name, workspace.FolderSlug, NormalizeWorkspaceKind(string(workspace.Kind)), workspace.Description, owner, workspace.ParentID, workspace.OrderIndex, workspace.Color,
		workspace.SessionCount, workspace.CreatedAt, workspace.UpdatedAt,
		string(f.agentInstances), string(f.tags), string(f.sharedData), string(f.status), f.layout,
		string(f.messages), string(f.tasks), string(f.attachments), string(f.folders), string(f.scheduledTasks), string(f.storeNodes), string(f.workflows), string(f.directoryReferences),
		string(f.mcpBindings), string(f.agentMCPAccess), string(f.skillBindings), string(f.agentSkillAccess), string(f.opportunities), string(f.installedCapabilities), string(f.toolboxState), nullableJSON(f.missionState), string(f.assistantProgram),
		workspace.TicketMigrationVersion, workspace.TicketSequence, workspace.Version, workspace.AllowNativeMCPCLI)

	if err != nil {
		if isWorkspaceSlugUniqueError(err) {
			return ErrWorkspaceSlugConflict
		}
		if strings.Contains(err.Error(), "UNIQUE constraint") {
			return ErrDuplicateID
		}
		return fmt.Errorf("failed to create workspace: %w", err)
	}

	return nil
}

func (s *SQLiteStore) nextWorkspaceOrderIndex(ctx context.Context, parentID string) (int, error) {
	var maxIndex sql.NullInt64
	var err error
	if parentID == "" {
		err = s.db.QueryRowContext(ctx, "SELECT MAX(order_index) FROM workspaces WHERE parent_id IS NULL").Scan(&maxIndex)
	} else {
		err = s.db.QueryRowContext(ctx, "SELECT MAX(order_index) FROM workspaces WHERE parent_id = ?", parentID).Scan(&maxIndex)
	}
	if err != nil {
		return 0, fmt.Errorf("failed to get workspace order index: %w", err)
	}

	if !maxIndex.Valid {
		return 1, nil
	}

	return int(maxIndex.Int64) + 1, nil
}

// GetWorkspace retrieves a workspace by ID.
func (s *SQLiteStore) GetWorkspace(ctx context.Context, id string) (*Workspace, error) {
	workspace := &Workspace{}

	var parentID sql.NullString
	var color sql.NullString
	var description sql.NullString
	var ownerUserID sql.NullString
	var kind sql.NullString
	var agentInstancesJSON sql.NullString
	var tagsJSON sql.NullString
	var sharedDataJSON sql.NullString
	var status sql.NullString
	var layoutJSON sql.NullString
	var messagesJSON sql.NullString
	var tasksJSON sql.NullString
	var attachmentsJSON sql.NullString
	var foldersJSON sql.NullString
	var scheduledTasksJSON sql.NullString
	var storeNodesJSON sql.NullString
	var workflowsJSON sql.NullString
	var directoryReferencesJSON sql.NullString
	var mcpBindingsJSON sql.NullString
	var agentMCPAccessJSON sql.NullString
	var skillBindingsJSON sql.NullString
	var agentSkillAccessJSON sql.NullString
	var opportunitiesJSON sql.NullString
	var installedCapabilitiesJSON, toolboxStateJSON, missionStateJSON, assistantProgramJSON sql.NullString
	var createdAtRaw any
	var updatedAtRaw any

	err := s.db.QueryRowContext(ctx, `
		SELECT id, name, folder_slug, kind, description, owner_user_id, parent_id, order_index, color, session_count, created_at, updated_at,
			agent_instances, tags, shared_data, status, layout,
			messages_json, tasks_json, attachments_json, folders_json, scheduled_tasks_json, store_nodes_json, workflows_json, directory_references_json,
			mcp_bindings_json, agent_mcp_access_json, skill_bindings_json, agent_skill_access_json, opportunities_json, installed_capabilities_json, toolbox_state_json, mission_state_json, assistant_program_json,
			ticket_migration_version, ticket_sequence, version, allow_native_mcp_cli
		FROM workspaces WHERE id = ?
	`, id).Scan(&workspace.ID, &workspace.Name, &workspace.FolderSlug, &kind, &description, &ownerUserID, &parentID, &workspace.OrderIndex, &color,
		&workspace.SessionCount, &createdAtRaw, &updatedAtRaw,
		&agentInstancesJSON, &tagsJSON, &sharedDataJSON, &status, &layoutJSON,
		&messagesJSON, &tasksJSON, &attachmentsJSON, &foldersJSON, &scheduledTasksJSON, &storeNodesJSON, &workflowsJSON, &directoryReferencesJSON,
		&mcpBindingsJSON, &agentMCPAccessJSON, &skillBindingsJSON, &agentSkillAccessJSON, &opportunitiesJSON, &installedCapabilitiesJSON, &toolboxStateJSON, &missionStateJSON, &assistantProgramJSON,
		&workspace.TicketMigrationVersion, &workspace.TicketSequence, &workspace.Version, &workspace.AllowNativeMCPCLI)

	if err == sql.ErrNoRows {
		return nil, ErrWorkspaceNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("failed to get workspace: %w", err)
	}
	if err := assignWorkspaceTimes(workspace, createdAtRaw, updatedAtRaw); err != nil {
		return nil, fmt.Errorf("failed to parse workspace timestamps: %w", err)
	}

	workspace.Description = description.String
	workspace.Kind = NormalizeWorkspaceKind(kind.String)
	workspace.OwnerUserID = normalizeOwnerUserID(ownerUserID.String)
	workspace.ParentID = parentID.String
	workspace.Color = color.String

	if agentInstancesJSON.Valid && agentInstancesJSON.String != "" {
		_ = json.Unmarshal([]byte(agentInstancesJSON.String), &workspace.AgentInstances)
	}
	if tagsJSON.Valid && tagsJSON.String != "" {
		_ = json.Unmarshal([]byte(tagsJSON.String), &workspace.Tags)
	}
	if sharedDataJSON.Valid && sharedDataJSON.String != "" {
		_ = json.Unmarshal([]byte(sharedDataJSON.String), &workspace.SharedData)
	}
	if status.Valid && status.String != "" {
		workspace.Status = WorkspaceStatus(status.String)
	}
	if layoutJSON.Valid && layoutJSON.String != "" {
		var layout CanvasLayout
		if err := json.Unmarshal([]byte(layoutJSON.String), &layout); err == nil {
			workspace.Layout = &layout
		}
	}

	// Store raw JSON for orchestration data fields
	if messagesJSON.Valid && messagesJSON.String != "" {
		workspace.MessagesJSON = json.RawMessage(messagesJSON.String)
	}
	if tasksJSON.Valid && tasksJSON.String != "" {
		workspace.TasksJSON = json.RawMessage(tasksJSON.String)
	}
	if attachmentsJSON.Valid && attachmentsJSON.String != "" {
		workspace.AttachmentsJSON = json.RawMessage(attachmentsJSON.String)
	}
	if foldersJSON.Valid && foldersJSON.String != "" {
		workspace.FoldersJSON = json.RawMessage(foldersJSON.String)
	}
	if scheduledTasksJSON.Valid && scheduledTasksJSON.String != "" {
		workspace.ScheduledTasksJSON = json.RawMessage(scheduledTasksJSON.String)
	}
	if storeNodesJSON.Valid && storeNodesJSON.String != "" {
		workspace.StoreNodesJSON = json.RawMessage(storeNodesJSON.String)
	}
	if workflowsJSON.Valid && workflowsJSON.String != "" {
		workspace.WorkflowsJSON = json.RawMessage(workflowsJSON.String)
	}
	if directoryReferencesJSON.Valid && directoryReferencesJSON.String != "" {
		workspace.DirectoryReferencesJSON = json.RawMessage(directoryReferencesJSON.String)
	}
	if mcpBindingsJSON.Valid && mcpBindingsJSON.String != "" {
		workspace.MCPBindingsJSON = json.RawMessage(mcpBindingsJSON.String)
	}
	if agentMCPAccessJSON.Valid && agentMCPAccessJSON.String != "" {
		workspace.AgentMCPAccessJSON = json.RawMessage(agentMCPAccessJSON.String)
	}
	if skillBindingsJSON.Valid && skillBindingsJSON.String != "" {
		workspace.SkillBindingsJSON = json.RawMessage(skillBindingsJSON.String)
	}
	if agentSkillAccessJSON.Valid && agentSkillAccessJSON.String != "" {
		workspace.AgentSkillAccessJSON = json.RawMessage(agentSkillAccessJSON.String)
	}
	if opportunitiesJSON.Valid && opportunitiesJSON.String != "" {
		workspace.OpportunitiesJSON = json.RawMessage(opportunitiesJSON.String)
	}
	if installedCapabilitiesJSON.Valid && installedCapabilitiesJSON.String != "" {
		workspace.InstalledCapabilitiesJSON = json.RawMessage(installedCapabilitiesJSON.String)
	}
	if toolboxStateJSON.Valid && toolboxStateJSON.String != "" {
		workspace.ToolboxStateJSON = json.RawMessage(toolboxStateJSON.String)
	}
	if missionStateJSON.Valid && missionStateJSON.String != "" {
		workspace.MissionStateJSON = json.RawMessage(missionStateJSON.String)
	}
	if assistantProgramJSON.Valid && assistantProgramJSON.String != "" {
		workspace.AssistantProgramJSON = json.RawMessage(assistantProgramJSON.String)
	}

	if _, err := workspace.ProjectRetiredFiling(nil); err != nil {
		return nil, fmt.Errorf("project workspace grants: %w", err)
	}
	return workspace, nil
}

// GetWorkspaceBySlug resolves an active registered workspace by its persisted
// canonical folder slug. It deliberately has no ID fallback.
func (s *SQLiteStore) GetWorkspaceBySlug(ctx context.Context, slug string) (*Workspace, error) {
	var id string
	err := s.db.QueryRowContext(ctx, `
		SELECT id
		FROM workspaces
		WHERE folder_slug = ? COLLATE NOCASE
			AND TRIM(folder_slug) <> ''
			AND COALESCE(status, 'active') NOT IN ('trashed', 'missing')
	`, slug).Scan(&id)
	if err == sql.ErrNoRows {
		return nil, ErrWorkspaceNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("failed to resolve workspace slug: %w", err)
	}
	return s.GetWorkspace(ctx, id)
}

// updateWorkspaceSetSQL is the column list shared by every workspace update.
const updateWorkspaceSetSQL = `
		UPDATE workspaces
		SET name = ?, folder_slug = ?, kind = ?, description = ?, owner_user_id = ?, parent_id = NULLIF(?, ''), order_index = ?, color = ?, updated_at = ?,
			agent_instances = ?, tags = ?, shared_data = ?, status = ?, layout = ?,
			messages_json = ?, tasks_json = ?, attachments_json = ?, folders_json = ?, scheduled_tasks_json = ?, store_nodes_json = ?, workflows_json = ?, directory_references_json = ?,
			mcp_bindings_json = ?, agent_mcp_access_json = ?, skill_bindings_json = ?, agent_skill_access_json = ?, opportunities_json = ?, installed_capabilities_json = ?, toolbox_state_json = ?, mission_state_json = ?, assistant_program_json = ?,
			ticket_migration_version = ?, ticket_sequence = ?, version = ?, allow_native_mcp_cli = ?
	`

func updateWorkspaceArgs(workspace *Workspace) []any {
	f := serializeWorkspaceFields(workspace)
	return []any{
		workspace.Name, workspace.FolderSlug, NormalizeWorkspaceKind(string(workspace.Kind)), workspace.Description, normalizeOwnerUserID(workspace.OwnerUserID), workspace.ParentID, workspace.OrderIndex, workspace.Color, workspace.UpdatedAt,
		string(f.agentInstances), string(f.tags), string(f.sharedData), string(f.status), f.layout,
		string(f.messages), string(f.tasks), string(f.attachments), string(f.folders), string(f.scheduledTasks), string(f.storeNodes), string(f.workflows), string(f.directoryReferences),
		string(f.mcpBindings), string(f.agentMCPAccess), string(f.skillBindings), string(f.agentSkillAccess), string(f.opportunities), string(f.installedCapabilities), string(f.toolboxState), nullableJSON(f.missionState), string(f.assistantProgram),
		workspace.TicketMigrationVersion, workspace.TicketSequence, workspace.Version, workspace.AllowNativeMCPCLI,
	}
}

// UpdateWorkspace updates workspace metadata. When the stored row is an
// Assistant Home or a split project child the update is conditional on the
// version the caller read (workspace.Version), so a stale generic writer
// cannot overwrite a newer fenced record; it returns
// ErrWorkspaceVersionConflict instead. Ordinary rows keep the unconditional
// update they always had.
func (s *SQLiteStore) UpdateWorkspace(ctx context.Context, workspace *Workspace) error {
	return s.updateWorkspace(ctx, workspace, workspace.Version, false)
}

// UpdateWorkspaceExpecting persists workspace only while the stored version
// still equals expectedVersion. The check and the write are one statement; a
// mismatch leaves the row untouched and returns ErrWorkspaceVersionConflict.
func (s *SQLiteStore) UpdateWorkspaceExpecting(ctx context.Context, workspace *Workspace, expectedVersion int64) error {
	return s.updateWorkspace(ctx, workspace, expectedVersion, true)
}

func (s *SQLiteStore) updateWorkspace(ctx context.Context, workspace *Workspace, expectedVersion int64, strict bool) error {
	args := updateWorkspaceArgs(workspace)
	result, err := s.db.ExecContext(ctx, updateWorkspaceSetSQL+` WHERE id = ? AND version = ?`,
		append(append([]any{}, args...), workspace.ID, expectedVersion)...)
	if err != nil {
		if isWorkspaceSlugUniqueError(err) {
			return ErrWorkspaceSlugConflict
		}
		return fmt.Errorf("failed to update workspace: %w", err)
	}
	rows, rowsErr := result.RowsAffected()
	if rowsErr != nil {
		logger.Warn("Failed to get rows affected", logger.Fields{"entity": "workspace", "error": rowsErr.Error()})
		return nil
	}
	if rows > 0 {
		return nil
	}

	var storedVersion int64
	var envelope string
	err = s.db.QueryRowContext(ctx, `SELECT version, assistant_program_json FROM workspaces WHERE id = ?`, workspace.ID).
		Scan(&storedVersion, &envelope)
	if err == sql.ErrNoRows {
		return ErrWorkspaceNotFound
	}
	if err != nil {
		return fmt.Errorf("failed to check workspace version: %w", err)
	}
	if strict || assistantProgramEnvelopeProtected(envelope) {
		return fmt.Errorf("%w: workspace %s is at version %d, this write expected %d",
			ErrWorkspaceVersionConflict, workspace.ID, storedVersion, expectedVersion)
	}

	// An ordinary workspace keeps the historical unconditional update.
	result, err = s.db.ExecContext(ctx, updateWorkspaceSetSQL+` WHERE id = ?`, append(append([]any{}, args...), workspace.ID)...)
	if err != nil {
		if isWorkspaceSlugUniqueError(err) {
			return ErrWorkspaceSlugConflict
		}
		return fmt.Errorf("failed to update workspace: %w", err)
	}
	return database.CheckRowsAffectedWithError(result, "workspace", ErrWorkspaceNotFound)
}

// DeleteWorkspace removes a workspace, moving sessions and subworkspaces to root.
func (s *SQLiteStore) DeleteWorkspace(ctx context.Context, id string) error {
	return s.db.InTransaction(ctx, func(tx *sql.Tx) error {
		// Check workspace exists
		var exists bool
		err := tx.QueryRowContext(ctx, "SELECT 1 FROM workspaces WHERE id = ?", id).Scan(&exists)
		if err == sql.ErrNoRows {
			return ErrWorkspaceNotFound
		}
		if err != nil {
			return fmt.Errorf("failed to check workspace: %w", err)
		}

		// Move sessions to root
		_, err = tx.ExecContext(ctx, "UPDATE sessions SET workspace_id = NULL WHERE workspace_id = ?", id)
		if err != nil {
			return fmt.Errorf("failed to move sessions: %w", err)
		}

		// Move subworkspaces to root
		_, err = tx.ExecContext(ctx, "UPDATE workspaces SET parent_id = NULL WHERE parent_id = ?", id)
		if err != nil {
			return fmt.Errorf("failed to move subworkspaces: %w", err)
		}

		// Delete the workspace
		_, err = tx.ExecContext(ctx, "DELETE FROM workspaces WHERE id = ?", id)
		if err != nil {
			return fmt.Errorf("failed to delete workspace: %w", err)
		}

		return nil
	})
}

// DeleteSessionsByWorkspace deletes all sessions (and their messages/tool_calls) belonging to a workspace.
func (s *SQLiteStore) DeleteSessionsByWorkspace(ctx context.Context, workspaceID string) error {
	return s.db.InTransaction(ctx, func(tx *sql.Tx) error {
		// Delete tool_calls for sessions in this workspace
		_, err := tx.ExecContext(ctx,
			"DELETE FROM tool_calls WHERE session_id IN (SELECT id FROM sessions WHERE workspace_id = ?)", workspaceID)
		if err != nil {
			return fmt.Errorf("failed to delete tool calls: %w", err)
		}

		// Delete messages for sessions in this workspace
		_, err = tx.ExecContext(ctx,
			"DELETE FROM messages WHERE session_id IN (SELECT id FROM sessions WHERE workspace_id = ?)", workspaceID)
		if err != nil {
			return fmt.Errorf("failed to delete messages: %w", err)
		}

		// Delete session tags
		_, err = tx.ExecContext(ctx,
			"DELETE FROM session_tags WHERE session_id IN (SELECT id FROM sessions WHERE workspace_id = ?)", workspaceID)
		if err != nil {
			return fmt.Errorf("failed to delete session tags: %w", err)
		}

		// Delete sessions
		_, err = tx.ExecContext(ctx, "DELETE FROM sessions WHERE workspace_id = ?", workspaceID)
		if err != nil {
			return fmt.Errorf("failed to delete sessions: %w", err)
		}

		return nil
	})
}

// UnlinkSessionsFromWorkspace sets workspace_id to NULL for all sessions in a workspace.
func (s *SQLiteStore) UnlinkSessionsFromWorkspace(ctx context.Context, workspaceID string) error {
	_, err := s.db.ExecContext(ctx, "UPDATE sessions SET workspace_id = NULL WHERE workspace_id = ?", workspaceID)
	if err != nil {
		return fmt.Errorf("failed to unlink sessions: %w", err)
	}
	return nil
}

// ListWorkspaces returns all workspaces as a flat list.
//
// This is a metadata-only projection: the heavy orchestration columns (messages,
// tasks, bindings, …) are deliberately omitted. installed_capabilities_json is
// the one small exception — it is included because cross-workspace capability
// questions ("does any other workspace already manage this folder?", PRD FR-49)
// are answered by scanning this listing, and an omitted column would read back
// as "nothing installed anywhere" and silently defeat conflict detection.
func (s *SQLiteStore) ListWorkspaces(ctx context.Context) ([]Workspace, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, name, folder_slug, kind, description, owner_user_id, parent_id, order_index, color, session_count, created_at, updated_at,
			agent_instances, tags, status, installed_capabilities_json, ticket_migration_version, ticket_sequence, version,
			json_object('anchor_directory_reference_id', json_extract(shared_data, '$.anchor_directory_reference_id'),
				'folder_import', json_extract(shared_data, '$.folder_import'))
		FROM workspaces
		ORDER BY COALESCE(parent_id, ''), order_index ASC, name ASC
	`)
	if err != nil {
		return nil, fmt.Errorf("failed to list workspaces: %w", err)
	}
	defer func() { _ = rows.Close() }()

	workspaces := make([]Workspace, 0)
	for rows.Next() {
		var workspace Workspace
		var parentID, color, description, ownerUserID, kind sql.NullString
		var agentInstancesJSON, tagsJSON, status, installedCapabilitiesJSON sql.NullString
		var shapeJSON string
		var createdAtRaw any
		var updatedAtRaw any

		if err := rows.Scan(&workspace.ID, &workspace.Name, &workspace.FolderSlug, &kind, &description, &ownerUserID, &parentID, &workspace.OrderIndex, &color,
			&workspace.SessionCount, &createdAtRaw, &updatedAtRaw,
			&agentInstancesJSON, &tagsJSON, &status, &installedCapabilitiesJSON, &workspace.TicketMigrationVersion, &workspace.TicketSequence, &workspace.Version, &shapeJSON); err != nil {
			return nil, fmt.Errorf("failed to scan workspace: %w", err)
		}
		if err := assignWorkspaceTimes(&workspace, createdAtRaw, updatedAtRaw); err != nil {
			return nil, fmt.Errorf("failed to parse workspace timestamps: %w", err)
		}

		// Project only the two small shape markers, never the potentially heavy
		// shared_data payload. The result is observational, not writable state.
		var shapeRecord Workspace
		if err := json.Unmarshal([]byte(shapeJSON), &shapeRecord.SharedData); err != nil {
			return nil, fmt.Errorf("failed to read workspace shape: %w", err)
		}
		workspace.SummaryShape = shapeRecord.Shape()
		workspace.Kind = NormalizeWorkspaceKind(kind.String)
		workspace.Description = description.String
		workspace.OwnerUserID = normalizeOwnerUserID(ownerUserID.String)
		workspace.ParentID = parentID.String
		workspace.Color = color.String

		if agentInstancesJSON.Valid && agentInstancesJSON.String != "" {
			_ = json.Unmarshal([]byte(agentInstancesJSON.String), &workspace.AgentInstances)
		}
		if tagsJSON.Valid && tagsJSON.String != "" {
			_ = json.Unmarshal([]byte(tagsJSON.String), &workspace.Tags)
		}
		if status.Valid && status.String != "" {
			workspace.Status = WorkspaceStatus(status.String)
		}
		if installedCapabilitiesJSON.Valid && installedCapabilitiesJSON.String != "" {
			workspace.InstalledCapabilitiesJSON = json.RawMessage(installedCapabilitiesJSON.String)
		}
		if _, err := workspace.ProjectRetiredFiling(nil); err != nil {
			return nil, fmt.Errorf("project listed workspace grants: %w", err)
		}
		// toolbox_state_json is deliberately NOT projected here. It is heavy, and
		// no cross-workspace listing question needs it — unlike installed
		// capabilities above, which conflict detection scans. A listed workspace
		// therefore carries nil toolbox state, which SyncStore.Save treats as
		// "no data" and restores from the canonical record rather than writing
		// an erasure.

		workspaces = append(workspaces, workspace)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("failed to finish listing workspaces: %w", err)
	}
	return workspaces, nil
}

// ListWorkspacesForScheduling returns every workspace with all orchestration
// fields EXCEPT chat history (messages_json). The task scheduler scans this once
// per tick instead of doing a full Get per workspace, avoiding the deserialization
// of chat history it never reads. Every other column matches GetWorkspace exactly,
// so the result is identical to a per-workspace Get minus Messages.
func (s *SQLiteStore) ListWorkspacesForScheduling(ctx context.Context) ([]Workspace, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, name, folder_slug, kind, description, parent_id, order_index, color, session_count, created_at, updated_at,
			agent_instances, tags, shared_data, status, layout,
			tasks_json, attachments_json, folders_json, scheduled_tasks_json, store_nodes_json, workflows_json, directory_references_json,
			mcp_bindings_json, agent_mcp_access_json, skill_bindings_json, agent_skill_access_json, opportunities_json, installed_capabilities_json, toolbox_state_json, mission_state_json,
			ticket_migration_version, ticket_sequence, version
		FROM workspaces
	`)
	if err != nil {
		return nil, fmt.Errorf("failed to list workspaces for scheduling: %w", err)
	}
	defer func() { _ = rows.Close() }()

	workspaces := make([]Workspace, 0)
	for rows.Next() {
		var workspace Workspace
		var parentID, color, description, kind sql.NullString
		var agentInstancesJSON, tagsJSON, sharedDataJSON, status, layoutJSON sql.NullString
		var tasksJSON, attachmentsJSON, foldersJSON, scheduledTasksJSON, storeNodesJSON, workflowsJSON, directoryReferencesJSON sql.NullString
		var mcpBindingsJSON, agentMCPAccessJSON, skillBindingsJSON, agentSkillAccessJSON, opportunitiesJSON, installedCapabilitiesJSON, toolboxStateJSON, missionStateJSON sql.NullString
		var createdAtRaw, updatedAtRaw any

		if err := rows.Scan(&workspace.ID, &workspace.Name, &workspace.FolderSlug, &kind, &description, &parentID, &workspace.OrderIndex, &color,
			&workspace.SessionCount, &createdAtRaw, &updatedAtRaw,
			&agentInstancesJSON, &tagsJSON, &sharedDataJSON, &status, &layoutJSON,
			&tasksJSON, &attachmentsJSON, &foldersJSON, &scheduledTasksJSON, &storeNodesJSON, &workflowsJSON, &directoryReferencesJSON,
			&mcpBindingsJSON, &agentMCPAccessJSON, &skillBindingsJSON, &agentSkillAccessJSON, &opportunitiesJSON, &installedCapabilitiesJSON, &toolboxStateJSON, &missionStateJSON,
			&workspace.TicketMigrationVersion, &workspace.TicketSequence, &workspace.Version); err != nil {
			return nil, fmt.Errorf("failed to scan workspace for scheduling: %w", err)
		}
		if err := assignWorkspaceTimes(&workspace, createdAtRaw, updatedAtRaw); err != nil {
			return nil, fmt.Errorf("failed to parse workspace timestamps: %w", err)
		}

		workspace.Description = description.String
		workspace.Kind = NormalizeWorkspaceKind(kind.String)
		workspace.ParentID = parentID.String
		workspace.Color = color.String

		if agentInstancesJSON.Valid && agentInstancesJSON.String != "" {
			_ = json.Unmarshal([]byte(agentInstancesJSON.String), &workspace.AgentInstances)
		}
		if tagsJSON.Valid && tagsJSON.String != "" {
			_ = json.Unmarshal([]byte(tagsJSON.String), &workspace.Tags)
		}
		if sharedDataJSON.Valid && sharedDataJSON.String != "" {
			_ = json.Unmarshal([]byte(sharedDataJSON.String), &workspace.SharedData)
		}
		if status.Valid && status.String != "" {
			workspace.Status = WorkspaceStatus(status.String)
		}
		if layoutJSON.Valid && layoutJSON.String != "" {
			var layout CanvasLayout
			if err := json.Unmarshal([]byte(layoutJSON.String), &layout); err == nil {
				workspace.Layout = &layout
			}
		}

		// Raw JSON for orchestration fields the scheduler / conversion needs.
		// messages_json is intentionally omitted.
		if tasksJSON.Valid && tasksJSON.String != "" {
			workspace.TasksJSON = json.RawMessage(tasksJSON.String)
		}
		if attachmentsJSON.Valid && attachmentsJSON.String != "" {
			workspace.AttachmentsJSON = json.RawMessage(attachmentsJSON.String)
		}
		if foldersJSON.Valid && foldersJSON.String != "" {
			workspace.FoldersJSON = json.RawMessage(foldersJSON.String)
		}
		if scheduledTasksJSON.Valid && scheduledTasksJSON.String != "" {
			workspace.ScheduledTasksJSON = json.RawMessage(scheduledTasksJSON.String)
		}
		if storeNodesJSON.Valid && storeNodesJSON.String != "" {
			workspace.StoreNodesJSON = json.RawMessage(storeNodesJSON.String)
		}
		if workflowsJSON.Valid && workflowsJSON.String != "" {
			workspace.WorkflowsJSON = json.RawMessage(workflowsJSON.String)
		}
		if directoryReferencesJSON.Valid && directoryReferencesJSON.String != "" {
			workspace.DirectoryReferencesJSON = json.RawMessage(directoryReferencesJSON.String)
		}
		if mcpBindingsJSON.Valid && mcpBindingsJSON.String != "" {
			workspace.MCPBindingsJSON = json.RawMessage(mcpBindingsJSON.String)
		}
		if agentMCPAccessJSON.Valid && agentMCPAccessJSON.String != "" {
			workspace.AgentMCPAccessJSON = json.RawMessage(agentMCPAccessJSON.String)
		}
		if skillBindingsJSON.Valid && skillBindingsJSON.String != "" {
			workspace.SkillBindingsJSON = json.RawMessage(skillBindingsJSON.String)
		}
		if agentSkillAccessJSON.Valid && agentSkillAccessJSON.String != "" {
			workspace.AgentSkillAccessJSON = json.RawMessage(agentSkillAccessJSON.String)
		}
		if opportunitiesJSON.Valid && opportunitiesJSON.String != "" {
			workspace.OpportunitiesJSON = json.RawMessage(opportunitiesJSON.String)
		}
		if installedCapabilitiesJSON.Valid && installedCapabilitiesJSON.String != "" {
			workspace.InstalledCapabilitiesJSON = json.RawMessage(installedCapabilitiesJSON.String)
		}
		if toolboxStateJSON.Valid && toolboxStateJSON.String != "" {
			workspace.ToolboxStateJSON = json.RawMessage(toolboxStateJSON.String)
		}
		if missionStateJSON.Valid && missionStateJSON.String != "" {
			workspace.MissionStateJSON = json.RawMessage(missionStateJSON.String)
		}
		if _, err := workspace.ProjectRetiredFiling(nil); err != nil {
			return nil, fmt.Errorf("project scheduled workspace grants: %w", err)
		}

		workspaces = append(workspaces, workspace)
	}

	return workspaces, rows.Err()
}

// GetWorkspaceTree returns workspaces organized as a tree structure.
func (s *SQLiteStore) GetWorkspaceTree(ctx context.Context) ([]Workspace, error) {
	workspaces, err := s.ListWorkspaces(ctx)
	if err != nil {
		return nil, err
	}

	// Build lookup map and parent -> children map.
	workspaceMap := make(map[string]*Workspace, len(workspaces))
	childrenMap := make(map[string][]*Workspace, len(workspaces))
	roots := make([]*Workspace, 0)

	for i := range workspaces {
		ws := &workspaces[i]
		ws.Children = nil
		workspaceMap[ws.ID] = ws
	}

	for i := range workspaces {
		ws := &workspaces[i]
		if ws.ParentID == "" {
			roots = append(roots, ws)
			continue
		}
		if _, ok := workspaceMap[ws.ParentID]; ok {
			childrenMap[ws.ParentID] = append(childrenMap[ws.ParentID], ws)
			continue
		}
		// Orphaned workspace - treat as root
		roots = append(roots, ws)
	}

	var buildNode func(*Workspace) Workspace
	buildNode = func(ws *Workspace) Workspace {
		node := *ws
		children := childrenMap[ws.ID]
		if len(children) > 0 {
			node.Children = make([]Workspace, 0, len(children))
			for _, child := range children {
				node.Children = append(node.Children, buildNode(child))
			}
		} else {
			node.Children = []Workspace{}
		}
		return node
	}

	result := make([]Workspace, 0, len(roots))
	for _, root := range roots {
		result = append(result, buildNode(root))
	}

	return result, nil
}

// GetSubworkspaceIDs returns all descendant workspace IDs.
func (s *SQLiteStore) GetSubworkspaceIDs(ctx context.Context, workspaceID string) ([]string, error) {
	// Use recursive CTE to get all descendants
	rows, err := s.db.QueryContext(ctx, `
		WITH RECURSIVE descendants AS (
			SELECT id FROM workspaces WHERE parent_id = ?
			UNION ALL
			SELECT w.id FROM workspaces w
			INNER JOIN descendants d ON w.parent_id = d.id
		)
		SELECT id FROM descendants
	`, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("failed to get subworkspace IDs: %w", err)
	}
	defer func() { _ = rows.Close() }()

	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("failed to scan subworkspace ID: %w", err)
		}
		ids = append(ids, id)
	}

	return ids, nil
}
