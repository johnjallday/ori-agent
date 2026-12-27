package types

import (
	"strings"
	"time"
)

// Settings represents LLM configuration shared across agents
type Settings struct {
	Model           string  `json:"model"`
	Temperature     float64 `json:"temperature"`
	APIKey          string  `json:"api_key,omitempty"`           // OpenAI API key (optional, falls back to env var)
	SystemPrompt    string  `json:"system_prompt,omitempty"`     // Custom system prompt for the agent
	Provider        string  `json:"provider,omitempty"`          // LLM provider backing the model (e.g., openai, anthropic)
	ReasoningEffort string  `json:"reasoning_effort,omitempty"`  // Optional reasoning depth for providers that support it (Codex, Claude Code); see ReasoningEffortLevels
	MaxOutputTokens int     `json:"max_output_tokens,omitempty"` // Optional max tokens for responses
	AllowWebSearch  *bool   `json:"allow_web_search,omitempty"`  // Nil defaults to true for backward compatibility
	// AllowNativeMCPTools opts a CLI-provider agent (Claude Code / Codex) into
	// running the workspace's MCP + built-in tools natively, without ori-agent's
	// per-tool confirmation gate. Security-sensitive, so it defaults OFF (nil or
	// false). Requires the workspace to also opt in.
	AllowNativeMCPTools *bool `json:"allow_native_mcp_tools,omitempty"`

	// FallbackProvider/FallbackModel opt a task into an alternative provider when
	// the primary is unreachable (WS8.32). Empty = no fallback. FallbackModel
	// falls back to Model when empty.
	FallbackProvider string `json:"fallback_provider,omitempty"`
	FallbackModel    string `json:"fallback_model,omitempty"`
	// FallbackAllowCloud permits a local->cloud fallback to run without a one-time
	// confirmation (spend guard). Nil/false = confirm first (WS8.33b).
	FallbackAllowCloud *bool `json:"fallback_allow_cloud,omitempty"`
}

// IsNativeMCPToolsAllowed reports whether this agent may run native-MCP CLI
// tooling. Defaults to false (opt-in security gate); nil means off.
func (s Settings) IsNativeMCPToolsAllowed() bool {
	return s.AllowNativeMCPTools != nil && *s.AllowNativeMCPTools
}

// IsWebSearchAllowed returns whether this agent can use native web tools.
// Nil means legacy/default behavior (allowed).
func (s Settings) IsWebSearchAllowed() bool {
	if s.AllowWebSearch == nil {
		return true
	}
	return *s.AllowWebSearch
}

// Reasoning effort is configurable only for the CLI providers whose runtime
// accepts it: Codex (`model_reasoning_effort`) and Claude Code (`--effort`).
// Every other provider ignores the setting. The browser mirrors this table in
// internal/web/static/js/modules/reasoning-effort.js; keep the two in step.
var (
	codexReasoningEffortLevels      = []string{"low", "medium", "high", "xhigh"}
	claudeCodeReasoningEffortLevels = []string{"low", "medium", "high", "xhigh", "max"}
)

// NormalizeReasoningEffort normalizes a reasoning effort word from the shared
// vocabulary (low, medium, high, xhigh, max). Returns an empty string when the
// input is unset or not a known level. Whether a provider accepts the level is
// decided by NormalizeReasoningEffortFor.
func NormalizeReasoningEffort(effort string) string {
	switch normalized := strings.ToLower(strings.TrimSpace(effort)); normalized {
	case "low", "medium", "high", "xhigh", "max":
		return normalized
	default:
		return ""
	}
}

// ReasoningEffortLevels returns the reasoning effort levels a provider/model
// accepts, in ascending order, or nil when reasoning effort is not configurable
// for it. A model named for Codex counts as Codex under any provider label.
func ReasoningEffortLevels(providerName, modelName string) []string {
	provider := strings.ToLower(strings.TrimSpace(providerName))
	model := strings.ToLower(strings.TrimSpace(modelName))
	switch {
	case provider == "codex" || strings.Contains(model, "codex"):
		return append([]string(nil), codexReasoningEffortLevels...)
	case provider == "claude_code":
		return append([]string(nil), claudeCodeReasoningEffortLevels...)
	default:
		return nil
	}
}

// SupportsReasoningEffort reports whether a provider/model accepts a reasoning
// effort setting at all.
func SupportsReasoningEffort(providerName, modelName string) bool {
	return len(ReasoningEffortLevels(providerName, modelName)) > 0
}

// NormalizeReasoningEffortFor returns effort normalized when the provider/model
// accepts that level, and an empty string otherwise.
func NormalizeReasoningEffortFor(providerName, modelName, effort string) string {
	normalized := NormalizeReasoningEffort(effort)
	if normalized == "" {
		return ""
	}
	for _, level := range ReasoningEffortLevels(providerName, modelName) {
		if level == normalized {
			return normalized
		}
	}
	return ""
}

// EffectiveReasoningEffort returns the reasoning effort that should be used for
// the configured provider/model. Codex defaults to medium when unset. Claude
// Code has no default here: an unset effort sends no flag, so the CLI's own
// default (or the user's Claude Code settings) applies.
func (s Settings) EffectiveReasoningEffort(providerName string) string {
	if normalized := NormalizeReasoningEffortFor(providerName, s.Model, s.ReasoningEffort); normalized != "" {
		return normalized
	}
	provider := strings.ToLower(strings.TrimSpace(providerName))
	model := strings.ToLower(strings.TrimSpace(s.Model))
	if provider == "codex" || strings.Contains(model, "codex") {
		return "medium"
	}
	return ""
}

// OnboardingState tracks user's onboarding progress
type OnboardingState struct {
	// Replay distinguishes an explicit request to repeat Welcome from a new
	// first run, even after Set Up Later left the workspace root unconfirmed.
	Replay         bool      `json:"replay,omitempty"`
	Completed      bool      `json:"completed"`
	CurrentStep    int       `json:"current_step"`
	StepsCompleted []string  `json:"steps_completed"`
	StepsSkipped   []string  `json:"steps_skipped,omitempty"`
	SkippedAt      time.Time `json:"skipped_at,omitempty"`
	CompletedAt    time.Time `json:"completed_at,omitempty"`
}

// GPUInfo contains GPU/graphics hardware information
type GPUInfo struct {
	Name           string `json:"name"`             // GPU name (e.g., "Apple M2 Pro", "NVIDIA GeForce RTX 4090")
	Vendor         string `json:"vendor"`           // GPU vendor (e.g., "Apple", "NVIDIA", "AMD", "Intel")
	VRAM           int64  `json:"vram"`             // Dedicated VRAM in bytes (0 for integrated/unified memory)
	IsDiscrete     bool   `json:"is_discrete"`      // True if discrete GPU, false if integrated
	IsAppleSilicon bool   `json:"is_apple_silicon"` // True if Apple Silicon (M1/M2/M3/etc.)
}

// DeviceInfo tracks information about the user's device
type DeviceInfo struct {
	Type           string   `json:"type"`                       // "desktop", "server", "laptop", "unknown"
	OS             string   `json:"os"`                         // Operating system (darwin, linux, windows)
	Arch           string   `json:"arch"`                       // Architecture (amd64, arm64, etc.)
	Detected       bool     `json:"detected"`                   // Whether device detection has been completed
	UserSet        bool     `json:"user_set"`                   // Whether user manually set device type
	GPU            *GPUInfo `json:"gpu,omitempty"`              // GPU information (nil if not detected)
	TotalRAMBytes  int64    `json:"total_ram_bytes,omitempty"`  // Total system RAM in bytes
	MaxModelParams string   `json:"max_model_params,omitempty"` // Maximum model parameter size (e.g., "7B", "13B", "70B")
	MemoryTier     string   `json:"memory_tier,omitempty"`      // Memory tier classification (e.g., "Basic", "Standard", "Advanced", "Professional")
	MachineName    string   `json:"machine_name,omitempty"`     // Machine/model name (e.g., "MacBook Pro", "iMac", "Dell XPS")
	ChipType       string   `json:"chip_type,omitempty"`        // Chip/processor type (e.g., "Apple M5", "Intel Core i9")
}

// MenuBarSettings tracks menu bar app preferences
type MenuBarSettings struct {
	AutoStartOnLogin bool `json:"auto_start_on_login"` // Launch Ori Agent menu bar on system startup
	Port             int  `json:"port,omitempty"`      // Server port (defaults to 8765 if not set)
}

// InferredProfile represents the user's inferred or described profile from
// onboarding. Named to disambiguate from userprofile.UserProfile, which is a
// separate, unrelated profile type.
type InferredProfile struct {
	PrimaryCategory     string    `json:"primary_category"`               // developer, devops, designer, data_scientist, writer, project_manager, general
	SecondaryCategories []string  `json:"secondary_categories,omitempty"` // Additional relevant categories
	Specializations     []string  `json:"specializations,omitempty"`      // e.g., "Go developer", "iOS developer"
	Summary             string    `json:"summary"`                        // Natural language description
	Confidence          float64   `json:"confidence"`                     // AI confidence (0-1)
	DetectedApps        []string  `json:"detected_apps,omitempty"`        // Apps that influenced this profile
	Description         string    `json:"description,omitempty"`          // User's self-description (if provided)
	InferredAt          time.Time `json:"inferred_at,omitempty"`          // When the profile was created
	Interests           []string  `json:"interests,omitempty"`            // e.g., "coding", "data-science", "devops"
	PreferredTools      []string  `json:"preferred_tools,omitempty"`      // e.g., "Go", "Docker", "PostgreSQL"
	WorkStyle           string    `json:"work_style,omitempty"`           // "detailed", "concise", "formal", "casual"
	PersonalizedAt      time.Time `json:"personalized_at,omitempty"`      // Non-zero = personalization completed
}

// AssistantProgress tracks global assistant progression across all agents.
type AssistantProgress struct {
	Level      int       `json:"level"`
	Experience int64     `json:"experience"`
	Rank       string    `json:"rank,omitempty"`
	Unlocks    []string  `json:"unlocks,omitempty"`
	UpdatedAt  time.Time `json:"updated_at"`
}

// NewAssistantProgress creates a default AssistantProgress object.
func NewAssistantProgress() *AssistantProgress {
	now := time.Now()
	return &AssistantProgress{
		Level:      0,
		Experience: 0,
		Rank:       "novice",
		Unlocks:    []string{},
		UpdatedAt:  now,
	}
}

// EnsureDefaults applies migration-safe defaults for assistant progress.
func (p *AssistantProgress) EnsureDefaults() {
	if p == nil {
		return
	}
	if p.Level < 0 {
		p.Level = 0
	}
	if p.Experience < 0 {
		p.Experience = 0
	}
	if p.Rank == "" {
		p.Rank = "novice"
	}
	if p.Unlocks == nil {
		p.Unlocks = []string{}
	}
	if p.UpdatedAt.IsZero() {
		p.UpdatedAt = time.Now()
	}
}

// ProgressionState tracks onboarding quest-log progression for a single
// install. Only quest completions are persisted as ground truth; per-quest
// status and the current tier are derived from the quest graph at read time.
type ProgressionState struct {
	// CompletedQuests maps a stable quest ID to the time it was completed.
	CompletedQuests map[string]time.Time `json:"completed_quests,omitempty"`
	// SkippedQuests maps a stable *optional* quest ID to the time it was
	// skipped. Distinct from CompletedQuests (the underlying action was never
	// observed) and from Dismissed (a skip is per-quest, not whole-widget). A
	// later real completion removes the quest's entry here and adds it to
	// CompletedQuests instead — the two maps are never both set for one ID.
	SkippedQuests map[string]time.Time `json:"skipped_quests,omitempty"`
	// Dismissed is true when the user has hidden the quest-log widget.
	Dismissed bool `json:"dismissed,omitempty"`
	// BackfilledAt is non-zero once the startup backfill scan has run, so it
	// never re-runs (and never re-fires "grandfathering" completions).
	BackfilledAt time.Time `json:"backfilled_at,omitempty"`
	// Reconciled records, by key, each one-time grandfathering pass for quests
	// added after an install's backfill already ran (for example the starter
	// missions), so each pass runs at most once. A reset keeps it.
	Reconciled map[string]time.Time `json:"reconciled,omitempty"`
	// WeeklyActs records, by "quest|week|act", when each act toward a weekly
	// quest was done: a ticket finished by hand, a brief read. The same act in
	// the same week is one key, so it counts once. Only the current week is ever
	// counted; old weeks are pruned. A reset keeps it.
	WeeklyActs map[string]time.Time `json:"weekly_acts,omitempty"`
	UpdatedAt  time.Time            `json:"updated_at,omitempty"`
}

// AppState tracks application-level state (persisted separately from agent data)
type AppState struct {
	Onboarding        OnboardingState    `json:"onboarding"`
	Device            DeviceInfo         `json:"device"`
	UserProfile       *InferredProfile   `json:"user_profile,omitempty"`       // User's inferred profile from onboarding
	AssistantProgress *AssistantProgress `json:"assistant_progress,omitempty"` // Global progression state for evolution features
	Progression       *ProgressionState  `json:"progression,omitempty"`        // Onboarding quest-log progression
	UserName          string             `json:"user_name,omitempty"`          // Optional user-provided display name
	AssistantName     string             `json:"assistant_name,omitempty"`     // Optional assistant name chosen during onboarding
	Timezone          string             `json:"timezone,omitempty"`           // User's preferred IANA timezone
	Version           string             `json:"version"`
	Theme             string             `json:"theme,omitempty"`   // "light" or "dark", defaults to "light"
	MenuBar           *MenuBarSettings   `json:"menubar,omitempty"` // Menu bar app settings
	// NotesOpenBehavior controls how clicking a note in the UI opens it.
	// "modal" (default) preserves the v1 behavior; "page" navigates to the
	// focused note page; "page-new-tab" opens it in a new browser tab.
	NotesOpenBehavior string `json:"notes_open_behavior,omitempty"`
}

// AgentRole represents the role of an agent in collaborative workflows
type AgentRole string

const (
	RoleOrchestrator AgentRole = "orchestrator" // Coordinates multi-agent workflows
	RoleResearcher   AgentRole = "researcher"   // Gathers information and data
	RoleAnalyzer     AgentRole = "analyzer"     // Processes and analyzes data
	RoleSynthesizer  AgentRole = "synthesizer"  // Combines findings into reports
	RoleValidator    AgentRole = "validator"    // Fact-checks and validates results
	RoleSpecialist   AgentRole = "specialist"   // Domain-specific specialist
	RoleGeneral      AgentRole = "general"      // General-purpose agent (default)
	RoleCLIAgent     AgentRole = "cli_agent"    // External CLI agent (Claude CLI, Codex CLI)
)

// Capability constants for agent capabilities
const (
	CapabilityWebSearch      = "web_search"      // Can search the web
	CapabilityCodeAnalysis   = "code_analysis"   // Can analyze code
	CapabilityDataProcessing = "data_processing" // Can process and analyze data
	CapabilityFileOperations = "file_operations" // Can perform file operations
	CapabilityAPIIntegration = "api_integration" // Can integrate with external APIs
	CapabilityResearch       = "research"        // Research and information gathering
	CapabilitySynthesis      = "synthesis"       // Can synthesize information
	CapabilityValidation     = "validation"      // Can validate and fact-check
)
