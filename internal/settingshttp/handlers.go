package settingshttp

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/client"
	"github.com/johnjallday/ori-agent/internal/config"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/macwake"
	"github.com/johnjallday/ori-agent/internal/modelinfo"
	"github.com/johnjallday/ori-agent/internal/plantools"
	"github.com/johnjallday/ori-agent/internal/platform"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
)

var settingsLog = logger.New("settings")

type macWakeService interface {
	Status() macwake.Status
	UpdateSettings(enabled *bool, leadMinutes *int, fallbackPolicy *string) (macwake.Status, error)
	RequestAdminApproval() (macwake.Status, error)
}

type Handler struct {
	ReviewMemoryDecision    func(*http.Request, string, string, bool) (*config.MemoryDecision, error)
	store                   store.Store
	configManager           *config.Manager
	clientFactory           *client.Factory
	llmFactory              *llm.Factory
	utilitySettingsReloader func()
	vaultRootUpdater        func(string) error
	vaultIdleMu             sync.Mutex
	vaultIdleUpdater        func(time.Duration)
	workspaceRootUpdater    func(string) (WorkspaceRootRefresh, error)
	stagedContentMover      func(staging, root string) []string
	macWakeService          macWakeService
	// checkKey asks a provider about a key before it is saved.
	checkKey keyChecker
	// planTools looks for Codex and Claude Code signed in on a plan.
	planTools *plantools.Finder
}

// WorkspaceRootRefresh reports what applying a saved Workspace Directory to the
// running process actually changed, so callers can describe the refresh instead
// of guessing. The counts mirror the existing disk-reconcile vocabulary used by
// the Rescan endpoint.
type WorkspaceRootRefresh struct {
	// Imported counts workspaces found under the new root and newly recorded.
	Imported int `json:"imported"`
	// Reparented counts workspaces whose grouping changed to match disk.
	Reparented int `json:"reparented"`
	// Orphaned counts workspaces hidden because they do not exist under the
	// active root (their folders are left untouched).
	Orphaned int `json:"orphaned"`
	// Restored counts previously hidden workspaces that the active root brings
	// back into view.
	Restored int `json:"restored"`
	// Warnings holds non-fatal problems encountered while refreshing.
	Warnings []string `json:"warnings"`
}

func NewHandler(store store.Store, configManager *config.Manager, clientFactory *client.Factory, llmFactory *llm.Factory) *Handler {
	return &Handler{
		store:         store,
		configManager: configManager,
		clientFactory: clientFactory,
		llmFactory:    llmFactory,
		checkKey:      checkProviderKey,
		planTools:     plantools.New(),
	}
}

// SetUtilitySettingsReloader sets a callback invoked after utility settings are saved.
func (h *Handler) SetUtilitySettingsReloader(fn func()) {
	h.utilitySettingsReloader = fn
}

// SetVaultRootUpdater sets a callback invoked after vault root settings are saved.
func (h *Handler) SetVaultRootUpdater(fn func(string) error) {
	h.vaultRootUpdater = fn
}

// SetWorkspaceRootUpdater sets the callback that applies a saved Workspace
// Directory to the running process, mirroring SetVaultRootUpdater. The full
// server always wires it; when it is unset (focused tests, builds without a
// folder store) the save still persists and simply reports no refresh.
func (h *Handler) SetWorkspaceRootUpdater(fn func(string) (WorkspaceRootRefresh, error)) {
	h.workspaceRootUpdater = fn
}

// SetStagedContentMover wires the first-confirmation move: the agents and
// workspaces created before any Workspace Directory was chosen, which live in
// the app's staging folder until then, move into the directory the user
// confirms. It returns warnings for what stayed behind.
func (h *Handler) SetStagedContentMover(fn func(staging, root string) []string) {
	h.stagedContentMover = fn
}

// SetMacWakeService wires the macOS wake scheduling service used by settings.
func (h *Handler) SetMacWakeService(service macWakeService) {
	h.macWakeService = service
}

// resolveAssistantDefaultAgentName picks whose settings a request without an
// explicit agent reads. There is no built-in assistant to prefer, so it is the
// first saved agent; it never routes a chat.
func resolveAssistantDefaultAgentName(st store.Store) string {
	if st == nil {
		return ""
	}
	return store.FirstAgentName(st)
}

func (h *Handler) resolveSettingsAgentName(r *http.Request) string {
	agentName := strings.TrimSpace(r.URL.Query().Get("agent"))
	if agentName != "" {
		return agentName
	}
	return resolveAssistantDefaultAgentName(h.store)
}

// SettingsHandler handles agent settings operations
func (h *Handler) SettingsHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		agentName := h.resolveSettingsAgentName(r)

		ag, ok := h.store.GetAgent(agentName)
		if !ok {
			orihttp.NotFound(w, "agent not found")
			return
		}
		// SECURITY: never expose the raw per-agent API key. Mirror APIKeyHandler
		// by stripping the key from the serialized settings and surfacing only a
		// has_api_key flag plus a masked preview for display.
		sanitized := ag.Settings
		hasAPIKey := sanitized.APIKey != ""
		maskedAPIKey := maskAPIKey(sanitized.APIKey)
		sanitized.APIKey = ""
		// Wrap settings in the expected format for frontend compatibility
		response := struct {
			Settings     types.Settings `json:"Settings"`
			HasAPIKey    bool           `json:"has_api_key"`
			MaskedAPIKey string         `json:"masked_api_key,omitempty"`
		}{
			Settings:     sanitized,
			HasAPIKey:    hasAPIKey,
			MaskedAPIKey: maskedAPIKey,
		}
		orihttp.WriteJSON(w, response)

	case http.MethodPost:
		var s types.Settings
		if !orihttp.ParseJSONBody(w, r, &s) {
			return
		}

		agentName := h.resolveSettingsAgentName(r)

		ag, ok := h.store.GetAgent(agentName)
		if !ok {
			orihttp.NotFound(w, "agent not found")
			return
		}
		ag.Settings = s
		if err := h.store.SetAgent(agentName, ag); err != nil {
			agenthttp.WriteAgentStoreError(w, "Failed to save agent settings", err)
			return
		}
		w.WriteHeader(http.StatusOK)

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// SessionSettingsHandler handles session cleanup configuration operations.
func (h *Handler) SessionSettingsHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		orihttp.WriteJSON(w, map[string]any{
			"session_cleanup_enabled": h.configManager.GetSessionCleanupEnabled(),
			"session_cleanup_days":    h.configManager.GetSessionCleanupDays(),
			"session_max_count":       h.configManager.GetSessionMaxCount(),
		})

	case http.MethodPost:
		var req struct {
			SessionCleanupEnabled *bool `json:"session_cleanup_enabled"`
			SessionCleanupDays    *int  `json:"session_cleanup_days"`
			SessionMaxCount       *int  `json:"session_max_count"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		enabled := h.configManager.GetSessionCleanupEnabled()
		days := h.configManager.GetSessionCleanupDays()
		maxCount := h.configManager.GetSessionMaxCount()

		if req.SessionCleanupEnabled != nil {
			enabled = *req.SessionCleanupEnabled
		}
		if req.SessionCleanupDays != nil {
			days = *req.SessionCleanupDays
		}
		if req.SessionMaxCount != nil {
			maxCount = *req.SessionMaxCount
		}

		h.configManager.SetSessionCleanupSettings(enabled, days, maxCount)
		if err := h.configManager.Save(); err != nil {
			orihttp.InternalError(w, err.Error())
			return
		}

		orihttp.WriteJSON(w, map[string]any{
			"success":                 true,
			"session_cleanup_enabled": enabled,
			"session_cleanup_days":    days,
			"session_max_count":       maxCount,
		})

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// EconomySettingsHandler reads and writes the City Economy's two settings
// (city-economy FR43): whether every cost is waived, and the daily token figure
// the Home Energy bar fills against.
//
// The figure is reported raw — zero means "never set" — because the default
// belongs to internal/economy/tuning.go, which is the one file the feature's
// numbers live in. The client renders the default when it sees zero.
func (h *Handler) EconomySettingsHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		creativeMode, dailyEnergyTokens := h.configManager.GetEconomySettings()
		orihttp.WriteJSON(w, map[string]any{
			"economy_creative_mode":       creativeMode,
			"economy_daily_energy_tokens": dailyEnergyTokens,
		})

	case http.MethodPost:
		var req struct {
			EconomyCreativeMode      *bool  `json:"economy_creative_mode"`
			EconomyDailyEnergyTokens *int64 `json:"economy_daily_energy_tokens"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		// Partial updates: a request that names one setting must not reset the
		// other, which is how every sibling settings endpoint here behaves.
		creativeMode, dailyEnergyTokens := h.configManager.GetEconomySettings()
		if req.EconomyCreativeMode != nil {
			creativeMode = *req.EconomyCreativeMode
		}
		if req.EconomyDailyEnergyTokens != nil {
			dailyEnergyTokens = *req.EconomyDailyEnergyTokens
		}

		h.configManager.SetEconomySettings(creativeMode, dailyEnergyTokens)
		if err := h.configManager.Save(); err != nil {
			orihttp.InternalError(w, err.Error())
			return
		}

		orihttp.WriteJSON(w, map[string]any{
			"success":                     true,
			"economy_creative_mode":       creativeMode,
			"economy_daily_energy_tokens": dailyEnergyTokens,
		})

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// WorkspaceRootResponse describes the configured and effective workspace directory.
type WorkspaceRootResponse struct {
	WorkspaceRoot          string `json:"workspace_root,omitempty"`
	EffectiveWorkspaceRoot string `json:"effective_workspace_root"`
	DefaultWorkspaceRoot   string `json:"default_workspace_root"`
	Source                 string `json:"source"`
	Confirmed              bool   `json:"confirmed"`
}

// VaultRootResponse describes the configured and effective vault directory.
type VaultRootResponse struct {
	VaultRoot          string `json:"vault_root,omitempty"`
	EffectiveVaultRoot string `json:"effective_vault_root"`
	DefaultVaultRoot   string `json:"default_vault_root"`
	Source             string `json:"source"`
}

// WorkspaceRootSettingsHandler handles default workspace directory persistence.
func (h *Handler) WorkspaceRootSettingsHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		configured := h.configManager.GetWorkspaceRoot()
		confirmed := h.configManager.IsWorkspaceRootConfirmed() || strings.TrimSpace(os.Getenv("WORKSPACE_DIR")) != ""
		effective := ""
		source := "unconfirmed"
		if confirmed {
			effective = config.ResolveWorkspaceRoot(configured)
			source = config.WorkspaceRootSource(configured)
		}
		orihttp.WriteJSON(w, WorkspaceRootResponse{
			WorkspaceRoot:          configured,
			EffectiveWorkspaceRoot: effective,
			DefaultWorkspaceRoot:   config.DefaultWorkspaceRoot(),
			Source:                 source,
			Confirmed:              confirmed,
		})

	case http.MethodPost:
		var req struct {
			WorkspaceRoot string `json:"workspace_root"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		configured, err := config.NormalizeWorkspaceRoot(req.WorkspaceRoot)
		if err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid workspace directory", err)
			return
		}

		effectiveRoot := config.ResolveWorkspaceRoot(configured)
		if err := os.MkdirAll(effectiveRoot, 0755); err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Unable to use workspace directory", err)
			return
		}

		// Recorded before the save below confirms it: only the first
		// confirmation moves what was created in the staging folder.
		firstConfirmation := !h.configManager.IsWorkspaceRootConfirmed() && strings.TrimSpace(os.Getenv("WORKSPACE_DIR")) == ""

		if err := h.configManager.SetWorkspaceRoot(configured); err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid workspace directory", err)
			return
		}

		if err := h.configManager.Save(); err != nil {
			orihttp.InternalError(w, err.Error())
			return
		}

		// Apply the directory to the running process before reporting success,
		// the same ordering VaultRootSettingsHandler uses. Without this the
		// setting persists but the live workspace store keeps serving the root
		// the process booted with, which is exactly the restart-required bug.
		refresh := WorkspaceRootRefresh{Warnings: []string{}}
		// The move goes first, so applying the root below finds the moved
		// workspaces at their new paths. Later changes move nothing.
		var moveWarnings []string
		if firstConfirmation && h.stagedContentMover != nil {
			moveWarnings = h.stagedContentMover(config.UnconfirmedWorkspaceRoot(), effectiveRoot)
		}
		if h.workspaceRootUpdater != nil {
			applied, err := h.workspaceRootUpdater(effectiveRoot)
			if err != nil {
				// The path is already persisted; a restart would pick it up.
				// Say so rather than claiming a rollback that did not happen.
				settingsLog.Warn("Failed to apply workspace directory to the running process", logger.Fields{"error": err.Error()})
				orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Workspace directory was saved but could not be applied without a restart", err)
				return
			}
			refresh = applied
			if refresh.Warnings == nil {
				refresh.Warnings = []string{}
			}
		}
		if len(moveWarnings) > 0 {
			refresh.Warnings = append(moveWarnings, refresh.Warnings...)
		}

		orihttp.WriteJSON(w, map[string]any{
			"success":                  true,
			"workspace_root":           configured,
			"effective_workspace_root": effectiveRoot,
			"default_workspace_root":   config.DefaultWorkspaceRoot(),
			"source":                   config.WorkspaceRootSource(configured),
			"confirmed":                true,
			"refresh":                  refresh,
		})

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// VaultRootSettingsHandler handles default vault directory persistence.
func (h *Handler) VaultRootSettingsHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		configured := h.configManager.GetVaultRoot()
		orihttp.WriteJSON(w, VaultRootResponse{
			VaultRoot:          configured,
			EffectiveVaultRoot: config.ResolveVaultRoot(configured),
			DefaultVaultRoot:   config.DefaultVaultRoot(),
			Source:             config.VaultRootSource(configured),
		})

	case http.MethodPost:
		var req struct {
			VaultRoot string `json:"vault_root"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		configured, err := config.NormalizeVaultRoot(req.VaultRoot)
		if err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid vault directory", err)
			return
		}

		effectiveRoot := config.ResolveVaultRoot(configured)
		if err := os.MkdirAll(effectiveRoot, 0755); err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Unable to use vault directory", err)
			return
		}

		if err := h.configManager.SetVaultRoot(configured); err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid vault directory", err)
			return
		}

		if err := h.configManager.Save(); err != nil {
			orihttp.InternalError(w, err.Error())
			return
		}
		if h.vaultRootUpdater != nil {
			if err := h.vaultRootUpdater(effectiveRoot); err != nil {
				orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Unable to apply vault directory", err)
				return
			}
		}

		orihttp.WriteJSON(w, map[string]any{
			"success":              true,
			"vault_root":           configured,
			"effective_vault_root": effectiveRoot,
			"default_vault_root":   config.DefaultVaultRoot(),
			"source":               config.VaultRootSource(configured),
		})

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// TemplatesRootResponse describes the configured and effective project
// templates directory.
type TemplatesRootResponse struct {
	TemplatesRoot          string `json:"templates_root,omitempty"`
	EffectiveTemplatesRoot string `json:"effective_templates_root"`
	DefaultTemplatesRoot   string `json:"default_templates_root"`
	Source                 string `json:"source"`
}

// TemplatesRootSettingsHandler handles project templates directory persistence.
func (h *Handler) TemplatesRootSettingsHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		configured := h.configManager.GetTemplatesRoot()
		orihttp.WriteJSON(w, TemplatesRootResponse{
			TemplatesRoot:          configured,
			EffectiveTemplatesRoot: config.ResolveTemplatesRoot(configured),
			DefaultTemplatesRoot:   config.DefaultTemplatesRoot(),
			Source:                 config.TemplatesRootSource(configured),
		})

	case http.MethodPost:
		var req struct {
			TemplatesRoot string `json:"templates_root"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		configured, err := config.NormalizeTemplatesRoot(req.TemplatesRoot)
		if err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid templates directory", err)
			return
		}

		effectiveRoot := config.ResolveTemplatesRoot(configured)
		// Materialize the library (dir + absent starter templates) in the new
		// location, matching startup behavior.
		if err := projecttemplates.EnsureLibrary(effectiveRoot); err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Unable to use templates directory", err)
			return
		}

		if err := h.configManager.SetTemplatesRoot(configured); err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid templates directory", err)
			return
		}

		if err := h.configManager.Save(); err != nil {
			orihttp.InternalError(w, err.Error())
			return
		}

		orihttp.WriteJSON(w, map[string]any{
			"success":                  true,
			"templates_root":           configured,
			"effective_templates_root": effectiveRoot,
			"default_templates_root":   config.DefaultTemplatesRoot(),
			"source":                   config.TemplatesRootSource(configured),
		})

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// APIKeyHandler handles API key management
func (h *Handler) APIKeyHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		// Return API key status (masked only - never expose raw keys)
		response := struct {
			OpenAIMasked    string `json:"openai_masked"`
			AnthropicMasked string `json:"anthropic_masked"`
			GeminiMasked    string `json:"gemini_masked"`
			HasOpenAI       bool   `json:"has_openai"`
			HasAnthropic    bool   `json:"has_anthropic"`
			HasGemini       bool   `json:"has_gemini"`
			Masked          string `json:"masked,omitempty"`
			// Not a secret: it names a workspace and grants nothing.
			AnthropicWorkspaceID string `json:"anthropic_workspace_id"`
		}{
			OpenAIMasked:         h.configManager.MaskAPIKey(),
			AnthropicMasked:      maskAnthropicAPIKey(h.configManager.GetAnthropicAPIKey()),
			GeminiMasked:         maskGeminiAPIKey(h.configManager.GetGeminiAPIKey()),
			HasOpenAI:            h.configManager.GetAPIKey() != "",
			HasAnthropic:         h.configManager.GetAnthropicAPIKey() != "",
			HasGemini:            h.configManager.GetGeminiAPIKey() != "",
			Masked:               h.configManager.MaskAPIKey(),
			AnthropicWorkspaceID: h.configManager.GetAnthropicWorkspaceID(),
		}
		orihttp.WriteJSON(w, response)

	case http.MethodPost:
		var req struct {
			OpenAIAPIKey    string `json:"openai_api_key,omitempty"`
			AnthropicAPIKey string `json:"anthropic_api_key,omitempty"`
			GeminiAPIKey    string `json:"gemini_api_key,omitempty"`
			APIKey          string `json:"api_key,omitempty"`
			// Absent leaves the workspace as it is; "" clears it.
			AnthropicWorkspaceID *string `json:"anthropic_workspace_id,omitempty"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}
		if req.AnthropicWorkspaceID != nil {
			id := strings.TrimSpace(*req.AnthropicWorkspaceID)
			if err := config.ValidateAnthropicWorkspaceID(id); err != nil {
				orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid Anthropic workspace ID", err)
				return
			}
			req.AnthropicWorkspaceID = &id
		}

		// Backwards compatibility: accept api_key as OpenAI API key
		if req.OpenAIAPIKey == "" && req.APIKey != "" {
			req.OpenAIAPIKey = req.APIKey
		}

		// A key its provider refuses is not saved: a stored wrong key reads as a
		// connected provider, and the first message fails instead.
		workspaceID := h.configManager.GetAnthropicWorkspaceID()
		if req.AnthropicWorkspaceID != nil {
			workspaceID = *req.AnthropicWorkspaceID
		}
		unchecked, ok := h.checkSubmittedKeys(w, r, req.OpenAIAPIKey, req.AnthropicAPIKey, req.GeminiAPIKey, workspaceID)
		if !ok {
			return
		}

		// Get current settings
		cfg := h.configManager.Get()

		// Update OpenAI API key if provided
		if req.OpenAIAPIKey != "" {
			if err := h.configManager.SetAPIKey(req.OpenAIAPIKey); err != nil {
				orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid OpenAI API key", err)
				return
			}
			cfg.OpenAIAPIKey = req.OpenAIAPIKey
			// Update global client with new API key
			h.clientFactory.UpdateDefaultClient(req.OpenAIAPIKey)

			// Register/update OpenAI provider in LLM factory
			openaiProvider := llm.NewOpenAIProvider(llm.ProviderConfig{
				APIKey: req.OpenAIAPIKey,
			})
			h.llmFactory.Register("openai", openaiProvider)
			settingsLog.Info("OpenAI API key updated")
		}

		// Update Anthropic API key if provided
		var setupTokenExchanged bool
		if req.AnthropicAPIKey != "" {
			req.AnthropicAPIKey = strings.TrimSpace(req.AnthropicAPIKey)

			// Setup tokens (sk-ant-oat01-) are scoped to Claude Code only.
			// Exchange for a permanent API key before saving.
			if strings.HasPrefix(req.AnthropicAPIKey, "sk-ant-oat01-") {
				settingsLog.Info("Exchanging Claude setup token for permanent API key")
				permanentKey, err := exchangeSetupTokenForAPIKey(req.AnthropicAPIKey)
				if err != nil {
					settingsLog.Error("Setup token exchange failed", logger.Fields{"error": err})
					orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Failed to exchange setup token: "+err.Error(), err)
					return
				}
				req.AnthropicAPIKey = permanentKey
				setupTokenExchanged = true
				settingsLog.Info("Setup token exchanged for permanent API key")
			}

			cfg.AnthropicAPIKey = req.AnthropicAPIKey
			settingsLog.Info("Anthropic API key updated", logger.Fields{
				"setup_token_exchanged": setupTokenExchanged,
			})
		}
		if req.AnthropicWorkspaceID != nil {
			cfg.AnthropicWorkspaceID = *req.AnthropicWorkspaceID
		}

		// Update Gemini API key if provided
		if req.GeminiAPIKey != "" {
			cfg.GeminiAPIKey = req.GeminiAPIKey

			// Register/update Gemini provider in LLM factory
			geminiProvider := llm.NewGeminiProvider(llm.ProviderConfig{
				APIKey: req.GeminiAPIKey,
			})
			h.llmFactory.Register("gemini", geminiProvider)
			settingsLog.Info("Gemini API key updated")
		}

		if req.AnthropicAPIKey != "" || req.GeminiAPIKey != "" || req.AnthropicWorkspaceID != nil {
			if err := h.configManager.Update(cfg); err != nil {
				orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid API key", err)
				return
			}
		}

		// Register/update Claude provider in LLM factory with the key and
		// workspace the update leaves in place.
		if req.AnthropicAPIKey != "" || req.AnthropicWorkspaceID != nil {
			if apiKey := h.configManager.GetAnthropicAPIKey(); apiKey != "" {
				h.llmFactory.Register("claude", llm.NewClaudeProvider(
					llm.ClaudeProviderConfig(apiKey, h.configManager.GetAnthropicWorkspaceID())))
			}
		}

		// Save configuration
		if err := h.configManager.Save(); err != nil {
			orihttp.InternalError(w, err.Error())
			return
		}

		orihttp.WriteJSON(w, map[string]any{
			"success":               true,
			"setup_token_exchanged": setupTokenExchanged,
			// Saved, but the provider could not be asked about the key.
			"unchecked": unchecked,
		})

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// exchangeSetupTokenForAPIKey exchanges a Claude Code setup token for a permanent API key.
// Setup tokens (sk-ant-oat01-) are scoped to Claude Code only; they must be exchanged
// via Anthropic's create_api_key endpoint to obtain a standard key for the Messages API.
func exchangeSetupTokenForAPIKey(setupToken string) (string, error) {
	httpClient := &http.Client{Timeout: 30 * time.Second}

	req, err := http.NewRequest(http.MethodPost, "https://api.anthropic.com/api/oauth/claude_cli/create_api_key", strings.NewReader("{}"))
	if err != nil {
		return "", fmt.Errorf("failed to create exchange request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+setupToken)
	req.Header.Set("Content-Type", "application/json")

	resp, err := httpClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("token exchange request failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", fmt.Errorf("failed to read exchange response: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("token exchange failed (HTTP %d): %s", resp.StatusCode, string(body))
	}

	var result struct {
		RawKey string `json:"raw_key"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return "", fmt.Errorf("failed to parse exchange response: %w", err)
	}
	if result.RawKey == "" {
		return "", fmt.Errorf("empty API key in exchange response")
	}

	return result.RawKey, nil
}

// SpeechSettingsHandler handles speech settings persistence
func (h *Handler) SpeechSettingsHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		cfg := h.configManager.Get()
		response := struct {
			SpeechProvider string `json:"speech_provider"`
			SpeechModel    string `json:"speech_model,omitempty"`
			SpeechLanguage string `json:"speech_language"`
		}{
			SpeechProvider: cfg.SpeechProvider,
			SpeechModel:    cfg.SpeechModel,
			SpeechLanguage: cfg.SpeechLanguage,
		}
		orihttp.WriteJSON(w, response)

	case http.MethodPost:
		var req struct {
			SpeechProvider string `json:"speech_provider"`
			SpeechModel    string `json:"speech_model"`
			SpeechLanguage string `json:"speech_language"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		cfg := h.configManager.Get()
		cfg.SpeechProvider = strings.TrimSpace(req.SpeechProvider)
		cfg.SpeechModel = strings.TrimSpace(req.SpeechModel)
		cfg.SpeechLanguage = strings.TrimSpace(req.SpeechLanguage)

		if err := h.configManager.Update(cfg); err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid speech settings", err)
			return
		}
		if err := h.configManager.Save(); err != nil {
			orihttp.InternalError(w, err.Error())
			return
		}

		w.WriteHeader(http.StatusOK)

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

type utilitySettingsResponse struct {
	Enabled                 bool     `json:"enabled"`
	TimeoutMs               int      `json:"timeout_ms"`
	RetryAttempts           int      `json:"retry_attempts"`
	RetryDelayMs            int      `json:"retry_delay_ms"`
	SearchProvider          string   `json:"search_provider"`
	BrowserControlProvider  string   `json:"browser_control_provider"`
	PlaywrightBrowser       string   `json:"playwright_browser"`
	PlaywrightExecutable    string   `json:"playwright_executable_path"`
	WeatherProvider         string   `json:"weather_provider"`
	WeatherGeocodingURL     string   `json:"weather_geocoding_url,omitempty"`
	WeatherForecastURL      string   `json:"weather_forecast_url,omitempty"`
	WebFetchMaxResponseSize int64    `json:"web_fetch_max_response_size"`
	BrowserMaxResponseSize  int64    `json:"browser_max_response_size"`
	BrowserAllowedDomains   []string `json:"browser_allowed_domains,omitempty"`
	BlockPrivateHosts       bool     `json:"block_private_hosts"`
	UserAgent               string   `json:"user_agent,omitempty"`
	HasBraveAPIKey          bool     `json:"has_brave_api_key"`
	BraveAPIKeyMasked       string   `json:"brave_api_key_masked,omitempty"`
}

type utilitySettingsUpdateRequest struct {
	Enabled                 *bool     `json:"enabled,omitempty"`
	TimeoutMs               *int      `json:"timeout_ms,omitempty"`
	RetryAttempts           *int      `json:"retry_attempts,omitempty"`
	RetryDelayMs            *int      `json:"retry_delay_ms,omitempty"`
	SearchProvider          *string   `json:"search_provider,omitempty"`
	BrowserControlProvider  *string   `json:"browser_control_provider,omitempty"`
	PlaywrightBrowser       *string   `json:"playwright_browser,omitempty"`
	PlaywrightExecutable    *string   `json:"playwright_executable_path,omitempty"`
	BraveAPIKey             *string   `json:"brave_api_key,omitempty"`
	WeatherProvider         *string   `json:"weather_provider,omitempty"`
	WeatherGeocodingURL     *string   `json:"weather_geocoding_url,omitempty"`
	WeatherForecastURL      *string   `json:"weather_forecast_url,omitempty"`
	WebFetchMaxResponseSize *int64    `json:"web_fetch_max_response_size,omitempty"`
	BrowserMaxResponseSize  *int64    `json:"browser_max_response_size,omitempty"`
	BrowserAllowedDomains   *[]string `json:"browser_allowed_domains,omitempty"`
	BlockPrivateHosts       *bool     `json:"block_private_hosts,omitempty"`
	UserAgent               *string   `json:"user_agent,omitempty"`
}

// UtilitySettingsHandler handles utility provider/runtime settings.
func (h *Handler) UtilitySettingsHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		cfg := h.configManager.Get()
		orihttp.WriteJSON(w, map[string]any{
			"utility": toUtilitySettingsResponse(cfg.Utility),
		})

	case http.MethodPost:
		var req utilitySettingsUpdateRequest
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		cfg := h.configManager.Get()
		next := cfg.Utility
		if req.Enabled != nil {
			next.Enabled = *req.Enabled
		}
		if req.TimeoutMs != nil {
			next.TimeoutMs = *req.TimeoutMs
		}
		if req.RetryAttempts != nil {
			next.RetryAttempts = *req.RetryAttempts
		}
		if req.RetryDelayMs != nil {
			next.RetryDelayMs = *req.RetryDelayMs
		}
		if req.SearchProvider != nil {
			next.SearchProvider = strings.TrimSpace(*req.SearchProvider)
		}
		if req.BrowserControlProvider != nil {
			next.BrowserControlProvider = strings.TrimSpace(*req.BrowserControlProvider)
		}
		if req.PlaywrightBrowser != nil {
			next.PlaywrightBrowser = strings.TrimSpace(*req.PlaywrightBrowser)
		}
		if req.PlaywrightExecutable != nil {
			next.PlaywrightExecutable = strings.TrimSpace(*req.PlaywrightExecutable)
		}
		if req.BraveAPIKey != nil {
			next.BraveAPIKey = strings.TrimSpace(*req.BraveAPIKey)
		}
		if req.WeatherProvider != nil {
			next.WeatherProvider = strings.TrimSpace(*req.WeatherProvider)
		}
		if req.WeatherGeocodingURL != nil {
			next.WeatherGeocodingURL = strings.TrimSpace(*req.WeatherGeocodingURL)
		}
		if req.WeatherForecastURL != nil {
			next.WeatherForecastURL = strings.TrimSpace(*req.WeatherForecastURL)
		}
		if req.WebFetchMaxResponseSize != nil {
			next.WebFetchMaxResponseSize = *req.WebFetchMaxResponseSize
		}
		if req.BrowserMaxResponseSize != nil {
			next.BrowserMaxResponseSize = *req.BrowserMaxResponseSize
		}
		if req.BrowserAllowedDomains != nil {
			next.BrowserAllowedDomains = append([]string{}, (*req.BrowserAllowedDomains)...)
		}
		if req.BlockPrivateHosts != nil {
			next.BlockPrivateHosts = *req.BlockPrivateHosts
		}
		if req.UserAgent != nil {
			next.UserAgent = strings.TrimSpace(*req.UserAgent)
		}

		cfg.Utility = next
		if err := h.configManager.Update(cfg); err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid utility settings", err)
			return
		}
		if err := h.configManager.Save(); err != nil {
			orihttp.InternalError(w, err.Error())
			return
		}

		if h.utilitySettingsReloader != nil {
			h.utilitySettingsReloader()
		}

		saved := h.configManager.Get()
		orihttp.WriteJSON(w, map[string]any{
			"success": true,
			"utility": toUtilitySettingsResponse(saved.Utility),
		})

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// MacWakeSettingsHandler handles global macOS wake scheduling settings.
func (h *Handler) MacWakeSettingsHandler(w http.ResponseWriter, r *http.Request) {
	if h.macWakeService == nil {
		orihttp.InternalError(w, "Mac wake service is not available")
		return
	}

	switch r.Method {
	case http.MethodGet:
		orihttp.WriteJSON(w, map[string]any{
			"mac_wake": h.macWakeService.Status(),
		})

	case http.MethodPost:
		var req struct {
			Enabled            *bool   `json:"enabled,omitempty"`
			DefaultLeadMinutes *int    `json:"default_lead_minutes,omitempty"`
			FallbackPolicy     *string `json:"fallback_policy,omitempty"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		status, err := h.macWakeService.UpdateSettings(req.Enabled, req.DefaultLeadMinutes, req.FallbackPolicy)
		if err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Invalid Mac wake settings", err)
			return
		}
		orihttp.WriteJSON(w, map[string]any{
			"success":  true,
			"mac_wake": status,
		})

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// MacWakePermissionHandler asks macOS for admin approval to program wake events.
func (h *Handler) MacWakePermissionHandler(w http.ResponseWriter, r *http.Request) {
	if h.macWakeService == nil {
		orihttp.InternalError(w, "Mac wake service is not available")
		return
	}
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}

	status, err := h.macWakeService.RequestAdminApproval()
	if err != nil {
		orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Mac wake permission was not granted", err)
		return
	}
	orihttp.WriteJSON(w, map[string]any{
		"success":  true,
		"mac_wake": status,
	})
}

func toUtilitySettingsResponse(settings config.UtilitySettings) utilitySettingsResponse {
	return utilitySettingsResponse{
		Enabled:                 settings.Enabled,
		TimeoutMs:               settings.TimeoutMs,
		RetryAttempts:           settings.RetryAttempts,
		RetryDelayMs:            settings.RetryDelayMs,
		SearchProvider:          settings.SearchProvider,
		BrowserControlProvider:  settings.BrowserControlProvider,
		PlaywrightBrowser:       settings.PlaywrightBrowser,
		PlaywrightExecutable:    settings.PlaywrightExecutable,
		WeatherProvider:         settings.WeatherProvider,
		WeatherGeocodingURL:     settings.WeatherGeocodingURL,
		WeatherForecastURL:      settings.WeatherForecastURL,
		WebFetchMaxResponseSize: settings.WebFetchMaxResponseSize,
		BrowserMaxResponseSize:  settings.BrowserMaxResponseSize,
		BrowserAllowedDomains:   append([]string{}, settings.BrowserAllowedDomains...),
		BlockPrivateHosts:       settings.BlockPrivateHosts,
		UserAgent:               settings.UserAgent,
		HasBraveAPIKey:          strings.TrimSpace(settings.BraveAPIKey) != "",
		BraveAPIKeyMasked:       maskUtilityAPIKey(settings.BraveAPIKey),
	}
}

func maskUtilityAPIKey(apiKey string) string {
	apiKey = strings.TrimSpace(apiKey)
	if apiKey == "" {
		return ""
	}
	if len(apiKey) < 20 {
		return "***"
	}
	return apiKey[:6] + "***..." + apiKey[len(apiKey)-4:]
}

// maskAnthropicAPIKey returns a masked version of the Anthropic API key
func maskAnthropicAPIKey(apiKey string) string {
	if apiKey == "" {
		return ""
	}

	if len(apiKey) < 24 {
		return "***"
	}
	return apiKey[:8] + "***..." + apiKey[len(apiKey)-4:]
}

func maskGeminiAPIKey(apiKey string) string {
	if apiKey == "" {
		return ""
	}
	if len(apiKey) < 20 {
		return "***"
	}
	return apiKey[:6] + "***..." + apiKey[len(apiKey)-4:]
}

// maskAPIKey returns a masked preview of an arbitrary API key, revealing only a
// short prefix and suffix so callers can confirm a key is configured without
// exposing it. Empty input yields an empty string.
func maskAPIKey(apiKey string) string {
	if apiKey == "" {
		return ""
	}
	if len(apiKey) < 20 {
		return "***"
	}
	return apiKey[:6] + "***..." + apiKey[len(apiKey)-4:]
}

// ProviderModel represents a model for a specific provider
type ProviderModel struct {
	Value           string   `json:"value"`
	Label           string   `json:"label"`
	Provider        string   `json:"provider"`
	GoodFor         []string `json:"good_for"`                   // use-case recommendations
	Pricing         string   `json:"pricing,omitempty"`          // pricing info (e.g., "$2.50 in / $10 out")
	DeprecationDate string   `json:"deprecation_date,omitempty"` // when the model will be deprecated (YYYY-MM-DD)
	IsLegacy        bool     `json:"is_legacy,omitempty"`        // true if model is past deprecation date
}

// ProviderInfo represents information about an LLM provider
type ProviderInfo struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	Type        string `json:"type"` // cloud, local, hybrid
	Available   bool   `json:"available"`
	// Ready is false for a local server that does not answer or has no model.
	// Available stays true for it: it is registered whether or not it runs.
	Ready       bool            `json:"ready"`
	RequiresKey bool            `json:"requires_key"`
	Models      []ProviderModel `json:"models"`
}

// ProvidersHandler returns information about available LLM providers and their models
func (h *Handler) ProvidersHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	providers := []ProviderInfo{}

	// Get all registered providers from the factory
	providerNames := []string{"openai", "codex", "claude_code", "claude", "gemini", "ollama", "lmstudio", "mlx_lm"}

	for _, name := range providerNames {
		provider, err := h.llmFactory.GetProvider(name)

		var providerModels []ProviderModel
		var displayName string
		var providerType string
		var requiresKey bool
		var available, ready bool

		if err != nil || llm.ToolMissing(provider) {
			// Provider not registered (likely missing credentials or CLI), or
			// its CLI has gone since
			// Mark as unavailable and return empty models list
			available = false
			displayName = getProviderDisplayName(name)
			providerType = defaultProviderType(name)
			requiresKey = providerRequiresKey(name)
			providerModels = []ProviderModel{} // Empty list - no models shown without API key
		} else {
			// Provider is registered
			available = true
			caps := provider.Capabilities()
			var models []string
			models, ready = llm.ListModels(provider)
			displayName = getProviderDisplayName(name)
			providerType = string(provider.Type())
			requiresKey = caps.RequiresAPIKey

			// Convert models to ProviderModel format, one row per model
			providerModels = make([]ProviderModel, 0, len(models))
			for _, modelName := range models {
				goodFor := modelinfo.GetGoodFor(modelName)
				pricingInfo := modelinfo.GetPricing(modelName)
				pricing := ""
				if name == "codex" {
					// Codex (CLI) usage is billed through the CLI integration path,
					// so we intentionally hide per-model API pricing on the models page.
					pricing = ""
				} else if pricingInfo != nil {
					pricing = modelinfo.FormatPricing(pricingInfo)
				} else if provider.Type() == llm.ProviderTypeLocal {
					pricing = modelinfo.FormatPricing(nil)
				}
				var deprecationDate string
				var isLegacy bool
				if pricingInfo != nil {
					deprecationDate = pricingInfo.DeprecationDate
					isLegacy = pricingInfo.IsLegacy()
				}
				providerModels = append(providerModels, ProviderModel{
					Value:           modelName,
					Label:           modelName,
					Provider:        name,
					GoodFor:         goodFor,
					Pricing:         pricing,
					DeprecationDate: deprecationDate,
					IsLegacy:        isLegacy,
				})
			}
		}

		providers = append(providers, ProviderInfo{
			Name:        name,
			DisplayName: displayName,
			Type:        providerType,
			Available:   available,
			Ready:       ready,
			RequiresKey: requiresKey,
			Models:      providerModels,
		})
	}

	orihttp.WriteJSON(w, map[string]any{
		"providers": providers,
	})
}

// getProviderDisplayName returns a human-readable name for the provider
func getProviderDisplayName(name string) string {
	switch name {
	case "openai":
		return "OpenAI"
	case "codex":
		return "OpenAI Codex (CLI)"
	case "claude_code":
		return "Claude Code (CLI)"
	case "claude":
		return "Anthropic Claude"
	case "ollama":
		return "Ollama (Local)"
	case "lmstudio":
		return "LM Studio (Local)"
	case "mlx_lm":
		return "MLX-LM (Local)"
	case "gemini":
		return "Google Gemini"
	default:
		return name
	}
}

func defaultProviderType(name string) string {
	switch name {
	case "ollama", "lmstudio", "mlx_lm":
		return "local"
	default:
		return "cloud"
	}
}

func providerRequiresKey(name string) bool {
	switch name {
	case "openai", "claude", "gemini":
		return true
	default:
		return false
	}
}

// SystemModelRequest represents a request to update the system model
type SystemModelRequest struct {
	Memory *struct {
		Review  string `json:"review"`
		Allowed *bool  `json:"allowed"`
	} `json:"memory,omitempty"`
	Provider        string `json:"provider"`
	Model           string `json:"model"`
	ReasoningEffort string `json:"reasoning_effort,omitempty"`
}

// SystemModelResponse represents the system model configuration
type SystemModelResponse struct {
	Provider        string `json:"provider"`
	Model           string `json:"model"`
	ReasoningEffort string `json:"reasoning_effort,omitempty"`
	Configured      bool   `json:"configured"`
}

// AvailableModelOption represents UI metadata for a model option.
// The model ID remains the source of truth for API requests.
type AvailableModelOption struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	Recommended bool   `json:"recommended,omitempty"`
}

// SystemModelHandler handles system model configuration
func (h *Handler) SystemModelHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		provider, model := h.configManager.GetSystemModel()
		reasoningEffort := ""
		if strings.EqualFold(provider, "codex") && model != "" {
			reasoningEffort = h.configManager.GetSystemReasoningEffort()
		}
		response := SystemModelResponse{
			Provider:        provider,
			Model:           model,
			ReasoningEffort: reasoningEffort,
			Configured:      h.configManager.IsSystemModelConfigured(),
		}
		orihttp.WriteJSON(w, response)

	case http.MethodPost:
		var req SystemModelRequest
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		// Normalize provider name to lowercase
		provider := strings.ToLower(strings.TrimSpace(req.Provider))
		model := strings.TrimSpace(req.Model)
		reasoningEffort := strings.ToLower(strings.TrimSpace(req.ReasoningEffort))

		// If clearing the system model (both empty), allow it
		if provider == "" && model == "" {
			if err := h.configManager.SaveDefaultModel("", "", "", nil); err != nil {
				orihttp.InternalError(w, "Could not clear the Default model.")
				return
			}
			orihttp.WriteJSON(w, SystemModelResponse{
				Provider:   "",
				Model:      "",
				Configured: false,
			})
			return
		}

		// Validate that the provider exists and is available
		registered, err := h.llmFactory.GetProvider(provider)
		if err != nil || llm.ToolMissing(registered) {
			if message := plantools.GoneMessage(provider); message != "" {
				respondPlanToolGone(w, message)
				return
			}
			orihttp.RespondErrorWithErr(w, http.StatusBadRequest, "Provider not available. Please configure the API key first.", err)
			return
		}

		var decision *config.MemoryDecision
		if req.Memory != nil {
			if h.ReviewMemoryDecision == nil || req.Memory.Allowed == nil || config.MemoryProvider(registered.Name()) != config.MemoryProvider(provider) {
				orihttp.BadRequest(w, "Could not verify the memory recipient.")
				return
			}
			decision, err = h.ReviewMemoryDecision(r, provider, req.Memory.Review, *req.Memory.Allowed)
			if err != nil {
				orihttp.Conflict(w, "Memory changed. Review the model again.")
				return
			}
		}
		if err := h.configManager.SaveDefaultModel(provider, model, reasoningEffort, decision); err != nil {
			switch {
			case errors.Is(err, config.ErrMemoryDecisionChanged):
				orihttp.Conflict(w, "Memory changed. Review the model again.")
			case errors.Is(err, config.ErrModelSave):
				orihttp.InternalError(w, "Could not save the Default model and memory settings.")
			default:
				orihttp.BadRequest(w, "Check the Default model and reasoning level.")
			}
			return
		}

		savedReasoning := ""
		if provider == "codex" {
			savedReasoning = h.configManager.GetSystemReasoningEffort()
		}
		orihttp.WriteJSON(w, SystemModelResponse{
			Provider:        provider,
			Model:           model,
			ReasoningEffort: savedReasoning,
			Configured:      true,
		})

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// AvailableModelsHandler returns models available for a specific provider (for system model dropdown)
func (h *Handler) AvailableModelsHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	providerName := r.URL.Query().Get("provider")
	if providerName == "" {
		orihttp.BadRequest(w, "provider query parameter is required")
		return
	}

	providerName = strings.ToLower(strings.TrimSpace(providerName))

	// The first hire can show the saved choice before Personal HQ exists.
	// Reading the permission does not load facts or grant access.
	w.Header().Set("Cache-Control", "no-store")
	memoryAllowed := h.configManager.AllowsMemory(providerName)
	provider, err := h.llmFactory.GetProvider(providerName)
	if err != nil {
		// Provider not available - return empty models list with available=false
		orihttp.WriteJSON(w, map[string]any{
			"approved_memory_allowed": memoryAllowed,
			"provider":                providerName,
			"available":               false,
			"models":                  []string{},
			"model_options":           []AvailableModelOption{},
			"message":                 "Provider not configured. Please add credentials first.",
		})
		return
	}

	models := provider.DefaultModels()
	orihttp.WriteJSON(w, map[string]any{
		"approved_memory_allowed": memoryAllowed,
		"provider":                providerName,
		"available":               true,
		"models":                  models,
		"model_options":           buildAvailableModelOptions(providerName, models),
	})
}

func buildAvailableModelOptions(providerName string, models []string) []AvailableModelOption {
	options := make([]AvailableModelOption, 0, len(models))

	switch providerName {
	case "claude_code":
		metadata := map[string]AvailableModelOption{
			"opus": {
				Label:       "Opus",
				Description: "Most capable for complex work",
			},
			"sonnet": {
				Label:       "Sonnet",
				Description: "Best for everyday tasks",
			},
			"haiku": {
				Label:       "Haiku",
				Description: "Fastest for quick answers",
				Recommended: true,
			},
		}

		for _, modelName := range models {
			key := strings.ToLower(strings.TrimSpace(modelName))
			option := AvailableModelOption{
				ID:    modelName,
				Label: modelName,
			}
			if meta, ok := metadata[key]; ok {
				option.Label = meta.Label
				option.Description = meta.Description
				option.Recommended = meta.Recommended
			}
			options = append(options, option)
		}
	default:
		for _, modelName := range models {
			options = append(options, AvailableModelOption{
				ID:    modelName,
				Label: modelName,
			})
		}
	}

	return options
}

// SystemPathsResponse represents system paths information
type SystemPathsResponse struct {
	DefaultOutputDir string `json:"default_output_dir"`
	HomeDir          string `json:"home_dir"`
}

// SystemPathsHandler returns system paths including default output directory
func (h *Handler) SystemPathsHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	// Get default output directory
	defaultOutputDir, err := platform.GetDefaultOutputDir()
	if err != nil {
		orihttp.InternalError(w, "Failed to get default output directory: "+err.Error())
		return
	}

	// Get home directory
	homeDir, err := platform.GetHomeDir()
	if err != nil {
		homeDir = "" // Non-fatal, just return empty
	}

	orihttp.WriteJSON(w, SystemPathsResponse{
		DefaultOutputDir: defaultOutputDir,
		HomeDir:          homeDir,
	})
}

// ExternalAgentsSettingsHandler handles external agents enabled settings
func (h *Handler) ExternalAgentsSettingsHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		orihttp.WriteJSON(w, map[string]bool{
			"claude_enabled":  h.configManager.GetExternalAgentsClaudeEnabled(),
			"claude_disabled": h.configManager.GetExternalAgentsClaudeDisabled(),
			"codex_enabled":   h.configManager.GetExternalAgentsCodexEnabled(),
			"codex_disabled":  h.configManager.GetExternalAgentsCodexDisabled(),
		})

	case http.MethodPost:
		var req struct {
			ClaudeEnabled *bool `json:"claude_enabled,omitempty"`
			CodexEnabled  *bool `json:"codex_enabled,omitempty"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		// Update only the settings that were provided
		if req.ClaudeEnabled != nil {
			h.configManager.SetExternalAgentsClaudeEnabled(*req.ClaudeEnabled)
			// Toggling off records an explicit opt-out so it overrides
			// auto-enable-on-CLI-detection; toggling on clears the opt-out.
			h.configManager.SetExternalAgentsClaudeDisabled(!*req.ClaudeEnabled)
			if *req.ClaudeEnabled {
				// Register Claude provider if discovery works
				apiKey := h.configManager.GetAnthropicAPIKey()
				if apiKey != "" {
					claudeProvider := llm.NewClaudeProvider(llm.ClaudeProviderConfig(apiKey, h.configManager.GetAnthropicWorkspaceID()))
					h.llmFactory.Register("claude", claudeProvider)
				}
			}
		}
		var codexExchangeStatus string // legacy response field used by the settings UI
		if req.CodexEnabled != nil {
			// This toggle controls external Codex agent/skills visibility only.
			// Codex model-provider availability is handled independently at startup.
			h.configManager.SetExternalAgentsCodexEnabled(*req.CodexEnabled)
			// Toggling off records an explicit opt-out so it overrides
			// auto-enable-on-CLI-detection; toggling on clears the opt-out.
			h.configManager.SetExternalAgentsCodexDisabled(!*req.CodexEnabled)
		}

		if err := h.configManager.Save(); err != nil {
			orihttp.InternalError(w, err.Error())
			return
		}

		orihttp.WriteJSON(w, map[string]any{
			"claude_enabled":        h.configManager.GetExternalAgentsClaudeEnabled(),
			"claude_disabled":       h.configManager.GetExternalAgentsClaudeDisabled(),
			"codex_enabled":         h.configManager.GetExternalAgentsCodexEnabled(),
			"codex_disabled":        h.configManager.GetExternalAgentsCodexDisabled(),
			"codex_exchange_status": codexExchangeStatus,
		})

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}
