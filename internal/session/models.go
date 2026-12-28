// Package session provides session management with hybrid memory + SQLite storage.
//
// Architecture Overview:
//
// The session system uses a hybrid storage approach combining in-memory caching
// with SQLite persistence. This provides fast access to active sessions while
// maintaining durability for all data.
//
// Key Components:
//   - Session: Represents a chat conversation with an agent
//   - Message: Individual messages within a session (user or assistant)
//   - Workspace: Hierarchical organization for sessions
//   - Tag: Labels for categorizing and filtering sessions
//
// Storage Strategy:
//   - Active sessions are kept in an LRU memory cache (default 50 sessions)
//   - When cache is full, least recently used sessions are evicted to SQLite
//   - On-demand loading brings sessions back to memory when accessed
//   - All writes are persisted to SQLite for durability
//
// Multi-Tab Support:
//   - Each browser tab gets a unique session automatically
//   - Session ID is passed via X-Session-ID header
//   - Multiple tabs can have different active sessions
package session

import (
	"encoding/json"

	"github.com/johnjallday/ori-agent/internal/assistantcontext"
	"github.com/johnjallday/ori-agent/internal/foldercontext"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/vaultref"
)

// MessageRole indicates whether a message is from the user or assistant.
type MessageRole string

const (
	RoleUser      MessageRole = "user"
	RoleAssistant MessageRole = "assistant"
	RoleSystem    MessageRole = "system"
)

// Session represents a chat conversation with an agent.
// Sessions contain messages and can be organized into folders with tags.
type Session struct {
	// ID is a unique identifier for the session (UUID format).
	ID string `json:"id"`

	// Title is a human-readable name for the session.
	// Auto-generated from the first message if not explicitly set.
	Title string `json:"title"`

	// AgentName is the name of the agent this session is associated with.
	AgentName string `json:"agent_name"`

	// FolderID is the optional folder this session belongs to.
	// Empty string means the session is in the root (uncategorized).
	FolderID string `json:"folder_id,omitempty"`

	// Tags are labels assigned to this session for filtering.
	Tags []string `json:"tags,omitempty"`

	// MessageCount is the total number of messages in the session.
	// This is denormalized for efficient listing without loading messages.
	MessageCount int `json:"message_count"`

	// ContextEpoch is canonical mutation metadata, never portable history.
	ContextEpoch int64 `json:"-"`

	// CreatedAt is when the session was first created.
	CreatedAt time.Time `json:"created_at"`

	// UpdatedAt is when the session was last modified.
	// Updated on each new message or metadata change.
	UpdatedAt time.Time `json:"updated_at"`

	// Messages contains all messages in this session.
	// Only populated when the full session is loaded.
	Messages []Message `json:"messages,omitempty"`
}

// ToolCall represents a tool/function call made during a conversation.
// Tool calls are stored separately from messages to enable analysis of tool usage patterns.
type ToolCall struct {
	// ID is a unique identifier for the tool call (UUID format).
	ID string `json:"id"`

	// MessageID is the message that triggered this tool call.
	MessageID string `json:"message_id"`

	// SessionID is the session this tool call belongs to.
	SessionID string `json:"session_id"`

	// ToolName is the name of the tool/function that was called.
	ToolName string `json:"tool_name"`

	// Arguments is the JSON-encoded arguments passed to the tool.
	Arguments string `json:"arguments,omitempty"`

	// Result is the output returned by the tool (if successful).
	Result string `json:"result,omitempty"`

	// Error is the error message if the tool call failed.
	Error string `json:"error,omitempty"`

	// DurationMs is how long the tool execution took in milliseconds.
	DurationMs int `json:"duration_ms,omitempty"`

	// CreatedAt is when the tool call was made.
	CreatedAt time.Time `json:"created_at"`
}

// Message represents a single message in a session.
type Message struct {
	// ID is a unique identifier for the message (UUID format).
	ID string `json:"id"`

	// SessionID is the session this message belongs to.
	SessionID string `json:"session_id"`

	// Role indicates whether this is a user, assistant, or system message.
	Role MessageRole `json:"role"`

	// Content is the text content of the message.
	Content string `json:"content"`

	// ServerReads is only loaded for the validated assistant display, never model history.
	ServerReads []ServerRead `json:"-"`

	// WriteCard is host-generated display data; it never grants permission to run a call.
	WriteCard *WriteCard `json:"write_card,omitempty"`

	// ContentTruncated marks a bounded read projection, never stored/exported.
	ContentTruncated bool `json:"-"`

	// Model is the LLM model used for assistant responses (empty for user messages).
	Model string `json:"model,omitempty"`

	// TokensUsed is the number of tokens consumed by this message.
	// Useful for cost tracking and analytics.
	TokensUsed int `json:"tokens_used,omitempty"`

	// CreatedAt is when the message was created.
	CreatedAt time.Time `json:"created_at"`

	// Imported marks receipt-owned historical content when loaded from SQLite.
	// It is not user-authored data or a portable permission. In particular an
	// imported system-role message is never a fresh system instruction.
	Imported bool `json:"-"`

	// FolderContext is host-authored metadata evidence. Ordinary HTTP message
	// input, session JSON and continuity exports cannot carry this field.
	FolderContext *foldercontext.Event `json:"-"`
	// WorkspaceContext is server-authored attribution, never ordinary input,
	// portable authorization or a duplicated source body.
	WorkspaceContext *assistantcontext.Attribution `json:"-"`
}

// ServerRead records exactly what a directly executed HQ call sent, not what
// it returned. It is display metadata, not a tool request.
type ServerRead struct {
	Connection string `json:"connection"`
	Tool       string `json:"tool"`
	Arguments  string `json:"arguments"`
}

// WorkspaceStatus represents the current state of a workspace.
type WorkspaceStatus string

const (
	WorkspaceStatusActive    WorkspaceStatus = "active"
	WorkspaceStatusCompleted WorkspaceStatus = "completed"
	WorkspaceStatusFailed    WorkspaceStatus = "failed"
	WorkspaceStatusCancelled WorkspaceStatus = "cancelled"
	// WorkspaceStatusTrashed marks a workspace whose folder has been moved to the
	// system trash. It is hidden from listings but can be restored.
	WorkspaceStatusTrashed WorkspaceStatus = "trashed"
	// WorkspaceStatusMissing marks a workspace whose folder disappeared from disk
	// outside this app (deleted in Finder, removed by another instance, or
	// superseded by a recreated folder with a different ID). It is hidden from
	// listings; the status clears automatically if the folder reappears, or the
	// row can be cleaned up via the workspace sync flow.
	WorkspaceStatusMissing WorkspaceStatus = "missing"
)

// WorkspaceKind describes whether a record is a concrete workspace or a
// group: a full workspace that can additionally contain member workspaces.
type WorkspaceKind string

const (
	WorkspaceKindWorkspace WorkspaceKind = "workspace"
	WorkspaceKindGroup     WorkspaceKind = "group"
)

// NormalizeWorkspaceKind returns a supported workspace kind, defaulting to a
// real workspace when the input is empty or unknown.
func NormalizeWorkspaceKind(value string) WorkspaceKind {
	switch WorkspaceKind(strings.TrimSpace(value)) {
	case WorkspaceKindGroup:
		return WorkspaceKindGroup
	case WorkspaceKindWorkspace:
		return WorkspaceKindWorkspace
	default:
		return WorkspaceKindWorkspace
	}
}

// IsGroup reports whether the workspace is a group (a full workspace that can
// also contain member workspaces).
func (w Workspace) IsGroup() bool {
	return NormalizeWorkspaceKind(string(w.Kind)) == WorkspaceKindGroup
}

// WorkspaceDesignation is a synced projection of the personalhq designation
// records (internal/personalhq), not the source of truth itself. The
// per-user designation record — "who has designated which workspace" — lives
// in the personalhq store; this field mirrors that onto the workspace API
// payload so UI code can branch on the workspace directly instead of
// correlating a separate designation endpoint.
type WorkspaceDesignation string

const (
	// WorkspaceDesignationPersonalHQ marks the workspace currently designated
	// as the user's Personal HQ. The only supported non-empty value in v1.
	WorkspaceDesignationPersonalHQ WorkspaceDesignation = "personal_hq"
)

// NormalizeWorkspaceDesignation returns a supported workspace designation,
// defaulting to empty (no designation) when the input is empty or unknown.
func NormalizeWorkspaceDesignation(value string) WorkspaceDesignation {
	switch WorkspaceDesignation(strings.TrimSpace(value)) {
	case WorkspaceDesignationPersonalHQ:
		return WorkspaceDesignationPersonalHQ
	default:
		return ""
	}
}

// IsPersonalHQ reports whether the workspace is currently designated as the
// user's Personal HQ.
func (w Workspace) IsPersonalHQ() bool {
	return NormalizeWorkspaceDesignation(string(w.Designation)) == WorkspaceDesignationPersonalHQ
}

// AgentInstance represents a specific instance of an agent in a workspace.
// This allows multiple instances of the same agent type with stable IDs.
type AgentInstance struct {
	// ID is a stable UUID for this agent instance.
	ID string `json:"id"`

	// Name is the agent type name (e.g., "default", "writer").
	Name string `json:"name"`

	// InstanceNumber is the sequential number for display (e.g., 1, 2, 3).
	InstanceNumber int `json:"instance_number"`

	// NodeID is a stable node ID (e.g., "default-node-1").
	NodeID string `json:"node_id"`

	// Role is a workspace-specific responsibility label for the instance.
	Role string `json:"role,omitempty"`

	// Description is optional guidance about this instance's responsibility.
	Description string `json:"description,omitempty"`

	// CustomInstructions is the workspace owner's per-attachment refinement of a
	// shared agent definition, layered onto the shared base prompt for this
	// workspace only (never mutates the global definition). PRD FR16/FR17.
	CustomInstructions string `json:"custom_instructions,omitempty"`

	// RoleID names the declared blueprint role this attachment fills, when it
	// fills one. Empty means the agent is in the workspace without holding a
	// role. Mirrors workspace.AgentInstance.RoleID.
	RoleID string `json:"role_id,omitempty"`

	// RoleSource records how the role was filled ("created" or "assigned").
	// Mirrors workspace.AgentInstance.RoleSource.
	RoleSource    string `json:"role_source,omitempty"`
	CatalogOnly   bool   `json:"catalog_only,omitempty"`
	CatalogHireID string `json:"catalog_hire_id,omitempty"`

	// EntryPoint marks the instance as the default workspace entry node.
	EntryPoint bool `json:"entry_point,omitempty"`

	// CreatedAt is when this instance was added.
	CreatedAt time.Time `json:"created_at"`
}

// Position represents a 2D position on the canvas.
type Position struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// WorkflowConnectionLayout represents a connection between nodes on the canvas.
type WorkflowConnectionLayout struct {
	ID       string `json:"id"`
	From     string `json:"from"`
	FromPort string `json:"from_port,omitempty"`
	To       string `json:"to"`
	ToPort   string `json:"to_port,omitempty"`
	Color    string `json:"color,omitempty"`
	Animated bool   `json:"animated,omitempty"`
}

// CanvasLayout stores the visual arrangement of workspace elements.
type CanvasLayout struct {
	TaskPositions       map[string]Position `json:"task_positions,omitempty"`
	AgentPositions      map[string]Position `json:"agent_positions,omitempty"`
	AttachmentPositions map[string]Position `json:"attachment_positions,omitempty"`
	SchedulerPositions  map[string]Position `json:"scheduler_positions,omitempty"`
	StorePositions      map[string]Position `json:"store_positions,omitempty"`
	DirectoryPositions  map[string]Position `json:"directory_positions,omitempty"`
	FolderPositions     map[string]Position `json:"folder_positions,omitempty"`
	// StationPositions holds HQ command-map station positions, keyed by HQ
	// station registry key (e.g. "email"). Values are FRACTIONAL coordinates
	// in [0,1] relative to the command map's field, not canvas pixels —
	// unlike every other position map here. Written only by the scoped
	// station-layout save path; the canvas layout save path must never touch
	// this field.
	StationPositions    map[string]Position        `json:"station_positions,omitempty"`
	WorkflowConnections []WorkflowConnectionLayout `json:"workflow_connections,omitempty"`
	Scale               float64                    `json:"scale,omitempty"`
	OffsetX             float64                    `json:"offset_x,omitempty"`
	OffsetY             float64                    `json:"offset_y,omitempty"`
}

// WorkspaceTicketCounts mirrors workspace.TicketCounts: how many of a
// workspace's tickets sit in each canonical state. It is a mirror because this
// package does not import internal/workspace.
type WorkspaceTicketCounts struct {
	Backlog    int `json:"backlog"`
	Ready      int `json:"ready"`
	InProgress int `json:"in_progress"`
	Review     int `json:"review"`
	Done       int `json:"done"`
	Cancelled  int `json:"cancelled"`
}

// Workspace represents a hierarchical workspace for organizing sessions.
// Workspaces can be nested to create a tree structure.
// Workspaces also serve as unified containers for multi-agent orchestration.
type Workspace struct {
	// ID is a unique identifier for the workspace (UUID format).
	ID string `json:"id"`

	// Name is the display name of the workspace.
	Name string `json:"name"`

	// Kind indicates whether this record is a concrete workspace or a group
	// (a full workspace that can also contain member workspaces).
	Kind WorkspaceKind `json:"kind,omitempty"`

	// Designation is a synced projection of the personalhq designation records
	// (internal/personalhq), not the source of truth itself — see
	// WorkspaceDesignation doc comment. Hydrated at read time from the
	// folder-store workspace (no SQLite column); see hydrateWorkspaceMetadataInto.
	Designation WorkspaceDesignation `json:"designation,omitempty"`

	// Description is an optional short description of the workspace's purpose.
	Description string `json:"description,omitempty"`

	// FolderSlug is the filesystem folder name for this workspace.
	FolderSlug string `json:"folder_slug,omitempty"`

	// ProjectPath is an optional relative path to the associated project code directory.
	ProjectPath string `json:"project_path,omitempty"`

	// AllowNativeMCPCLI opts the workspace into letting CLI-provider agents run
	// MCP/built-in tools natively (mirrors workspace.json; persisted column).
	AllowNativeMCPCLI bool `json:"allow_native_mcp_cli,omitempty"`

	// Tags are normalized labels used for workspace organization and filtering.
	Tags []string `json:"tags,omitempty"`

	// OwnerUserID links this workspace to the user profile that should be used
	// for background task runs.
	OwnerUserID string `json:"owner_user_id,omitempty"`

	// ParentID is the ID of the parent workspace, or empty for root-level workspaces.
	ParentID string `json:"parent_id,omitempty"`

	// OrderIndex controls manual ordering within a parent workspace.
	OrderIndex int `json:"order_index,omitempty"`

	// Color is an optional hex color code for the workspace icon.
	Color string `json:"color,omitempty"`

	// SessionCount is the number of sessions in this workspace (not including subworkspaces).
	// This is denormalized for efficient display.
	SessionCount int `json:"session_count"`

	// Map-view summary fields: computed at read time from the folder-store
	// workspace by hydrateWorkspaceMetadataInto (sessionhttp), mirroring
	// workspace.ComputeMapSummaryFields. No SQLite column backs these; they
	// are display-only, same precedent as SessionCount above.
	EntryAgentName string   `json:"entry_agent_name,omitempty"`
	Agents         []string `json:"agents,omitempty"`
	AgentCount     int      `json:"agent_count"`
	OpenTaskCount  int      `json:"open_task_count"`
	// BacklogCount is this workspace's own Backlog item count (PRD
	// workspace-backlog FR40, 49, 58) — separate from OpenTaskCount, which
	// stays Ready-and-later only.
	BacklogCount int `json:"backlog_count"`
	// TicketCounts is the canonical per-state ticket count (PRD 760 FR-6),
	// mirroring workspace.TicketCounts. It is the one number every surface
	// shows; OpenTaskCount is the older legacy-status projection.
	TicketCounts         WorkspaceTicketCounts `json:"ticket_counts"`
	TaskSummaryAvailable bool                  `json:"task_summary_available"`
	UnknownTaskCount     int                   `json:"unknown_task_count"`
	NeedsAttentionCount  int                   `json:"needs_attention_count"`
	MCPCount             int                   `json:"mcp_count"`
	SkillCount           int                   `json:"skill_count"`
	OpsMode              string                `json:"ops_mode,omitempty"`
	Active               bool                  `json:"active"`

	// BlueprintID and BlueprintBuiltin are inert template provenance projected
	// from workspace.json for visual identity in the Build Catalog and Workspace
	// Map. They grant no tools, connections, setup state, or runtime behavior.
	BlueprintID      string `json:"blueprint_id,omitempty"`
	BlueprintBuiltin bool   `json:"blueprint_builtin,omitempty"`

	// NavigationKind is a viewer-specific tree label only. It never grants access,
	// starts a setup flow or selects a folder for an agent.
	NavigationKind string `json:"navigation_kind,omitempty"`
	// HomePins is a projection for this viewer, never writable workspace metadata.
	HomePins            *BaseHomePins `json:"home_pins,omitempty"`
	HomePinsUnavailable bool          `json:"home_pins_unavailable,omitempty"`

	// GroupTemplate is a bounded display summary for a program Home, derived at
	// read time from its canonical Assistant Program state. It carries no
	// declaration, prompt, program key, or authority, and no SQLite column backs
	// it. Ordinary groups and non-group workspaces omit it.
	GroupTemplate *WorkspaceGroupTemplateSummary `json:"group_template,omitempty"`

	// CreatedAt is when the workspace was created.
	CreatedAt time.Time `json:"created_at"`

	// UpdatedAt is when the workspace was last modified.
	UpdatedAt time.Time `json:"updated_at"`

	// Children contains nested subworkspaces.
	// Only populated when building a tree structure for display.
	Children []Workspace `json:"children,omitempty"`

	// ==========================================================================
	// Orchestration Fields (for unified workspace functionality)
	// ==========================================================================

	// AgentInstances contains stable agent instances with persistent IDs.
	AgentInstances []AgentInstance `json:"agent_instances,omitempty"`

	// SharedData is a key-value store for inter-agent data sharing.
	SharedData map[string]any `json:"shared_data,omitempty"`

	// SummaryShape is a read-only listing projection, never a database column
	// or writable JSON field. Full records derive Shape from SharedData.
	SummaryShape string `json:"-"`
	// DownloadsDirectoryID is set only on a verified Downloads anchor at read time.
	DownloadsDirectoryID string `json:"downloads_directory_id,omitempty"`
	// EverydayFolder selects inert Home artwork only, never a Files surface.
	EverydayFolder string `json:"everyday_folder,omitempty"`
	// QuickSetupReadyFolder is a Home display hint for a completed folder,
	// including an existing workspace reused without a Quick setup hire.
	QuickSetupReadyFolder string `json:"quick_setup_ready_folder,omitempty"`
	// Match an open review to this hire, even when a replacement has the same name.
	QuickSetupManagerID string `json:"quick_setup_manager_id,omitempty"`
	// QuickSetupOpenRole marks a place Quick setup added beside the three
	// folders that has no manager yet, so Home keeps the way back in.
	QuickSetupOpenRole bool `json:"quick_setup_open_role,omitempty"`
	// QuickSetupLooksHQ is the Personal HQ whose team still has to look around
	// this place, or is doing so, so Home keeps the way back to that line.
	QuickSetupLooksHQ string `json:"quick_setup_looks_hq,omitempty"`

	// Status is the current state of the workspace.
	Status WorkspaceStatus `json:"status,omitempty"`

	// Version is a monotonic counter bumped on every save; used to detect lost writes.
	Version int64 `json:"version,omitempty"`

	// TicketMigrationVersion makes the in-place Task-to-Ticket migration
	// restart-safe. TicketSequence is the workspace-local Ticket number high-water
	// mark; both mirror their canonical workspace.Workspace fields.
	TicketMigrationVersion int   `json:"ticket_migration_version,omitempty"`
	TicketSequence         int64 `json:"ticket_sequence,omitempty"`

	// Layout stores the visual arrangement of workspace elements on the canvas.
	Layout *CanvasLayout `json:"layout,omitempty"`

	// ==========================================================================
	// Orchestration Data (stored as JSON in SQLite)
	// These fields store raw JSON that is deserialized by the adapter to
	// workspace types. This avoids circular imports and type duplication.
	// ==========================================================================

	// MessagesJSON contains serialized inter-agent messages.
	MessagesJSON json.RawMessage `json:"messages,omitempty"`

	// TasksJSON contains serialized orchestration tasks.
	TasksJSON json.RawMessage `json:"tasks,omitempty"`

	// AttachmentsJSON contains serialized attachments.
	AttachmentsJSON json.RawMessage `json:"attachments,omitempty"`

	// FoldersJSON contains serialized managed workspace file folders.
	FoldersJSON json.RawMessage `json:"folders,omitempty"`

	// ScheduledTasksJSON contains serialized scheduled task templates.
	ScheduledTasksJSON json.RawMessage `json:"scheduled_tasks,omitempty"`

	// StoreNodesJSON is the legacy store_nodes_json column: the retired canvas
	// store nodes of a row written before they were removed. It is read, never
	// written with content (new rows hold "[]").
	StoreNodesJSON json.RawMessage `json:"store_nodes,omitempty"`

	// WorkflowsJSON contains serialized workflow definitions.
	WorkflowsJSON json.RawMessage `json:"workflows,omitempty"`

	// DirectoryReferencesJSON contains serialized directory references.
	DirectoryReferencesJSON json.RawMessage `json:"directory_references,omitempty"`

	// MCPBindingsJSON contains serialized workspace-owned MCP bindings.
	MCPBindingsJSON json.RawMessage `json:"mcp_bindings,omitempty"`

	// AgentMCPAccessJSON contains serialized per-agent-instance MCP access rules.
	AgentMCPAccessJSON json.RawMessage `json:"agent_mcp_access,omitempty"`

	// SkillBindingsJSON contains serialized workspace-owned skill bindings.
	SkillBindingsJSON json.RawMessage `json:"skill_bindings,omitempty"`

	// AgentSkillAccessJSON contains serialized per-agent-instance skill access rules.
	AgentSkillAccessJSON json.RawMessage `json:"agent_skill_access,omitempty"`

	// OpportunitiesJSON contains serialized mission findings (Action Center opportunities).
	OpportunitiesJSON json.RawMessage `json:"opportunities,omitempty"`

	// InstalledCapabilitiesJSON contains serialized built-in Workspace Capability
	// install records (workspace.InstalledCapability). Mirrors workspace.json's
	// installed_capabilities; workspace.json stays canonical, and SyncStore.Save
	// restores this from disk when a stale record would otherwise clear it.
	InstalledCapabilitiesJSON json.RawMessage `json:"installed_capabilities,omitempty"`

	// ToolboxStateJSON contains the workspace's named Toolboxes, their
	// per-instance assignments, and its Toolbox migration state, serialized
	// together as one envelope (see WorkspaceToolboxState).
	//
	// They travel as one value because they are only meaningful together: a
	// Toolbox with no assignment grants nothing, and an assignment naming a
	// Toolbox this store did not carry is an unreadable pin that fails the
	// agent closed. Mirrors workspace.json, which stays canonical.
	ToolboxStateJSON json.RawMessage `json:"toolbox_state,omitempty"`

	// MissionStateJSON carries the workspace Goal: its text, cadence, autonomy
	// policy, notification policy, enabled flag, and run counters, serialized
	// together (see WorkspaceMissionState).
	//
	// NIL means this record predates the column and never loaded a Goal —
	// which is what lets SyncStore heal it from the canonical workspace.json.
	// A Goal the user deliberately cleared is a real, non-nil envelope with
	// empty values, so healing can never resurrect it.
	MissionStateJSON json.RawMessage `json:"mission_state,omitempty"`

	// AssistantProgramJSON carries the generic station state or project link as
	// one mirrored envelope so primary-store reads cannot erase portable state.
	AssistantProgramJSON json.RawMessage `json:"assistant_program,omitempty"`
}

// WorkspaceGroupTemplateSummary names a program Home's template type and
// provider for list and Map displays. It is derived, never persisted, and
// never an identity or lookup authority.
type WorkspaceGroupTemplateSummary struct {
	ProgramID    string `json:"program_id,omitempty"`
	Kind         string `json:"kind"`
	Name         string `json:"name"`
	ProviderKind string `json:"provider_kind,omitempty"`
	PluginID     string `json:"plugin_id,omitempty"`
}

// Tag represents a unique tag used across sessions.
// Tags are stored normalized (lowercase, trimmed) for consistent matching.
type Tag struct {
	// Name is the normalized tag name.
	Name string `json:"name"`

	// UsageCount is how many sessions use this tag.
	// Useful for displaying popular tags and cleanup of unused tags.
	UsageCount int `json:"usage_count"`
}

// WorkspaceNote represents a markdown note attached to a workspace.
// Notes provide context and documentation that can be accessed
// by all sessions within the workspace.
type WorkspaceNote struct {
	// ID is a unique identifier for the note (UUID format).
	ID string `json:"id"`

	// WorkspaceID is the workspace this note belongs to.
	WorkspaceID string `json:"workspace_id"`

	// Name is the display name of the note.
	Name string `json:"name"`

	// Content is the markdown content of the note.
	Content string `json:"content"`

	// Tags are normalized labels used for note organization and filtering.
	Tags []string `json:"tags,omitempty"`

	// VaultRef records the private vault source when this note was imported.
	VaultRef *vaultref.Reference `json:"vault_reference,omitempty"`

	// CreatedAt is when the note was created.
	CreatedAt time.Time `json:"created_at"`

	// UpdatedAt is when the note was last modified.
	UpdatedAt time.Time `json:"updated_at"`
}

// WorkspaceNoteListItem is a lightweight representation of a note for list views.
// It omits the full content to reduce payload size.
type WorkspaceNoteListItem struct {
	ID          string              `json:"id"`
	WorkspaceID string              `json:"workspace_id"`
	Name        string              `json:"name"`
	Preview     string              `json:"preview,omitempty"`
	Tags        []string            `json:"tags,omitempty"`
	VaultRef    *vaultref.Reference `json:"vault_reference,omitempty"`
	CreatedAt   time.Time           `json:"created_at"`
	UpdatedAt   time.Time           `json:"updated_at"`
}

// NoteSearchResult contains a note with search match context.
type NoteSearchResult struct {
	WorkspaceNoteListItem

	// WorkspaceName is the name of the workspace containing this note.
	WorkspaceName string `json:"workspace_name,omitempty"`

	// Snippets are text excerpts showing where the search matched.
	Snippets []string `json:"snippets,omitempty"`
}

// BacklinkResult is one note that links TO the queried note via a wikilink.
type BacklinkResult struct {
	SourceNoteID   string `json:"source_note_id"`
	SourceNoteName string `json:"source_note_name"`
	WorkspaceID    string `json:"workspace_id"`
	WorkspaceName  string `json:"workspace_name,omitempty"`
	TargetText     string `json:"target_text"`
	DisplayText    string `json:"display_text,omitempty"`
	Position       int    `json:"position"`
	ContextSnippet string `json:"context_snippet,omitempty"`
}

// HeadingSearchResult is one matching heading from full-text search across notes.
type HeadingSearchResult struct {
	NoteID        string `json:"note_id"`
	NoteName      string `json:"note_name"`
	WorkspaceID   string `json:"workspace_id"`
	WorkspaceName string `json:"workspace_name,omitempty"`
	Level         int    `json:"level"`
	Text          string `json:"text"`
	Position      int    `json:"position"`
	Snippet       string `json:"snippet,omitempty"`
}

// SessionListItem is a lightweight representation of a session for list views.
// It omits the full message content to reduce payload size.
type SessionListItem struct {
	ID           string    `json:"id"`
	Title        string    `json:"title"`
	AgentName    string    `json:"agent_name"`
	FolderID     string    `json:"folder_id,omitempty"`
	Tags         []string  `json:"tags,omitempty"`
	MessageCount int       `json:"message_count"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`

	// Preview is a snippet from the first message for display.
	Preview string `json:"preview,omitempty"`
}

// SessionFilter defines criteria for filtering and searching sessions.
type SessionFilter struct {
	// Query is a full-text search query matching title and message content.
	Query string `json:"query,omitempty"`

	// AgentName filters sessions by agent.
	AgentName string `json:"agent_name,omitempty"`

	// FolderID filters sessions by folder.
	// Use empty string for root sessions, or a specific folder ID.
	FolderID *string `json:"folder_id,omitempty"`

	// IncludeSubfolders when true includes sessions from nested folders.
	IncludeSubfolders bool `json:"include_subfolders,omitempty"`

	// Tags filters sessions that have ALL of the specified tags (AND logic).
	Tags []string `json:"tags,omitempty"`

	// AnyTags filters sessions that have ANY of the specified tags (OR logic).
	AnyTags []string `json:"any_tags,omitempty"`

	// CreatedAfter filters sessions created after this time.
	CreatedAfter *time.Time `json:"created_after,omitempty"`

	// CreatedBefore filters sessions created before this time.
	CreatedBefore *time.Time `json:"created_before,omitempty"`

	// UpdatedAfter filters sessions updated after this time.
	UpdatedAfter *time.Time `json:"updated_after,omitempty"`

	// UpdatedBefore filters sessions updated before this time.
	UpdatedBefore *time.Time `json:"updated_before,omitempty"`
}

// SessionSort defines sorting options for session lists.
type SessionSort string

const (
	SortByUpdatedDesc SessionSort = "updated_desc" // Most recently updated first (default)
	SortByUpdatedAsc  SessionSort = "updated_asc"  // Oldest updated first
	SortByCreatedDesc SessionSort = "created_desc" // Most recently created first
	SortByCreatedAsc  SessionSort = "created_asc"  // Oldest created first
	SortByTitleAsc    SessionSort = "title_asc"    // Alphabetical A-Z
	SortByTitleDesc   SessionSort = "title_desc"   // Alphabetical Z-A
)

// ListOptions defines pagination and sorting for list operations.
type ListOptions struct {
	// Limit is the maximum number of results to return.
	// Default is 50, max is 100.
	Limit int `json:"limit,omitempty"`

	// Offset is the number of results to skip for pagination.
	Offset int `json:"offset,omitempty"`

	// Sort defines the sort order.
	Sort SessionSort `json:"sort,omitempty"`
}

// ListResult contains paginated results with metadata.
type ListResult struct {
	// Sessions is the list of sessions matching the filter.
	Sessions []SessionListItem `json:"sessions"`

	// Total is the total number of sessions matching the filter (before pagination).
	Total int `json:"total"`

	// HasMore indicates if there are more results after this page.
	HasMore bool `json:"has_more"`
}

// SearchResult contains a session with search match context.
type SearchResult struct {
	SessionListItem

	// Snippets are text excerpts showing where the search matched.
	Snippets []string `json:"snippets,omitempty"`
}

// StorageStats contains statistics about session storage.
type StorageStats struct {
	// TotalSessions is the total number of sessions in storage.
	TotalSessions int `json:"total_sessions"`

	// TotalMessages is the total number of messages across all sessions.
	TotalMessages int `json:"total_messages"`

	// InactiveSessions30Days is the number of sessions not updated in 30+ days.
	InactiveSessions30Days int `json:"inactive_sessions_30_days"`

	// OldestSessionDate is when the oldest session was last updated.
	OldestSessionDate time.Time `json:"oldest_session_date,omitempty"`

	// DatabaseSizeBytes is the approximate size of the SQLite database.
	DatabaseSizeBytes int64 `json:"database_size_bytes"`

	// CachedSessions is the number of sessions currently in memory cache.
	CachedSessions int `json:"cached_sessions"`
}

// =============================================================================
// Scheduled Task Reminders
// =============================================================================

// ReminderScheduleType represents the type of schedule for a reminder.
type ReminderScheduleType string

const (
	ReminderOnce   ReminderScheduleType = "once"   // Execute once at specific time
	ReminderDaily  ReminderScheduleType = "daily"  // Every day at specific time
	ReminderWeekly ReminderScheduleType = "weekly" // Every week on specific day/time
)

// ScheduledTaskReminder represents a recurring or one-time reminder.
// Unlike workspace scheduled tasks, these are reminders only (no agent execution).
type ScheduledTaskReminder struct {
	// ID is a unique identifier for the reminder (UUID format).
	ID string `json:"id"`

	// WorkspaceID is the workspace this reminder belongs to.
	WorkspaceID string `json:"workspace_id"`

	// Name is a short title for the reminder.
	Name string `json:"name"`

	// Description is additional details about the reminder.
	Description string `json:"description,omitempty"`

	// ScheduleType defines how the reminder repeats.
	ScheduleType ReminderScheduleType `json:"schedule_type"`

	// ExecuteAt is for "once" type - when to trigger the reminder.
	ExecuteAt *time.Time `json:"execute_at,omitempty"`

	// TimeOfDay is for "daily" type - time to trigger (e.g., "09:00").
	TimeOfDay string `json:"time_of_day,omitempty"`

	// DayOfWeek is for "weekly" type - 0=Sunday, 1=Monday, ..., 6=Saturday.
	DayOfWeek int `json:"day_of_week,omitempty"`

	// NextRun is the calculated next trigger time.
	NextRun *time.Time `json:"next_run,omitempty"`

	// LastRun is when the reminder last triggered.
	LastRun *time.Time `json:"last_run,omitempty"`

	// Enabled indicates if the reminder is active.
	Enabled bool `json:"enabled"`

	// CreatedAt is when the reminder was created.
	CreatedAt time.Time `json:"created_at"`

	// UpdatedAt is when the reminder was last modified.
	UpdatedAt time.Time `json:"updated_at"`
}
