// Package server provides the HTTP server for the Ori Agent application.
// This file contains initialization helper functions used by the ServerBuilder
// to construct and configure server components.
package server

import (
	"context"
	"encoding/json"
	"fmt"

	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/johnjallday/ori-agent/internal/authdiscovery"
	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/location"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/plantools"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// loadDefaultSettings returns the settings an agent is created with before its
// own are applied. It names no model: an agent created without one has none of
// its own and runs on Ori's default model (types.Settings.WithDefaultModel).
// It used to name "gpt-5-nano" with no provider, which nobody had chosen and
// which no provider resolved (types.LegacyPlaceholderModel).
func loadDefaultSettings() types.Settings {
	return types.Settings{
		Temperature:  1,
		SystemPrompt: "You are a helpful assistant with access to various tools. When a user request can be fulfilled by using an available tool, use the tool instead of providing general information. Be concise and direct in your responses.",
	}
}

var keychainNoticeOnce sync.Once

// keychainReadersNotice is what the start log says about who else can read
// Ori's stored keys, and why, or "" when it does not store them in the macOS
// Keychain.
func keychainReadersNotice(status vault.StoreStatus) string {
	if status.Backend != vault.BackendDarwinKeychain || !status.Available {
		return ""
	}
	return "Ori stores keys in the macOS Keychain. Other programs run by this Mac user can read them, and macOS does not ask: an entry only Ori could read would stop answering Ori after every update."
}

// createConfigManager initializes and loads the configuration manager.
func createConfigManager(configPath string) (*config.Manager, error) {
	absolutePath, err := filepath.Abs(configPath)
	if err != nil {
		return nil, fmt.Errorf("resolve configuration path: %w", err)
	}
	canonicalSecrets := vault.NewDefaultSecretStoreForNamespace(absolutePath)
	if configPath != absolutePath {
		legacySecrets := vault.NewDefaultSecretStoreForNamespace(configPath)
		if err := config.MigrateInstallationSecretNamespace(legacySecrets, canonicalSecrets); err != nil {
			logger.Warn("Failed to migrate installation credential namespace", logger.Fields{"error": err})
		}
	}
	if notice := keychainReadersNotice(canonicalSecrets.Status()); notice != "" {
		keychainNoticeOnce.Do(func() { logger.Info(notice, logger.Fields{}) })
	}
	mgr := config.NewManagerWithSecretStore(absolutePath, canonicalSecrets)
	if err := mgr.Load(); err != nil {
		return nil, fmt.Errorf("failed to load configuration: %w", err)
	}
	return mgr, nil
}

// createLLMFactory creates a new LLM factory instance.
func createLLMFactory() *llm.Factory {
	return llm.NewFactory()
}

// registerLLMProviders registers all available LLM providers.
func registerLLMProviders(factory *llm.Factory, configMgr *config.Manager) error {
	verbose := os.Getenv("ORI_VERBOSE") == "true"

	// Register OpenAI provider.
	apiKey := configMgr.GetAPIKey()
	if apiKey != "" {
		openaiProvider := llm.NewOpenAIProvider(llm.ProviderConfig{
			APIKey: apiKey,
		})
		factory.Register("openai", openaiProvider)
		if verbose {
			logger.Info("OpenAI provider registered", logger.Fields{})
		}
	} else {
		logger.Warn("OPENAI_API_KEY not set - OpenAI provider will be unavailable", logger.Fields{})
		logger.Debug("You can configure it later in the Settings page", logger.Fields{})
	}

	// Keep an expired Codex sign-in fresh. The tools themselves are registered
	// after it, by the rule the hire form's look uses too.
	creds, source, codexStatus, err := authdiscovery.DiscoverCodexAtStart()
	if err != nil {
		if verbose {
			logger.Debug("Codex credentials not found", logger.Fields{"error": err})
		}
	} else {
		if authdiscovery.CodexRefreshCanBeSaved(source, creds) {
			refreshed, refreshErr := creds.RefreshIfNeeded()
			if refreshErr != nil {
				logger.Warn("Codex token refresh failed", logger.Fields{"error": refreshErr})
			} else if refreshed {
				if err := authdiscovery.PersistCodexCredentials(source, creds); err != nil {
					logger.Warn("Codex token refresh persisted failed", logger.Fields{"error": err})
				}
			}
		}
	}
	registerPlanTools(factory, plantools.NewAtStart(codexStatus), verbose)

	// Register Claude provider if API key is available
	claudeAPIKey := configMgr.GetAnthropicAPIKey()
	if verbose {
		logger.Debug("Checking for Claude API key", logger.Fields{"hasKey": claudeAPIKey != "", "keyLength": len(claudeAPIKey)})
	}
	if claudeAPIKey != "" {
		claudeProvider := llm.NewClaudeProvider(llm.ClaudeProviderConfig(claudeAPIKey, configMgr.GetAnthropicWorkspaceID()))
		factory.Register("claude", claudeProvider)
		if verbose {
			logger.Debug("Claude provider registered", logger.Fields{})
		}
	} else if verbose {
		logger.Debug("Claude provider NOT registered (no key)", logger.Fields{})
	}

	// Register Gemini provider if API key is available
	geminiAPIKey := configMgr.GetGeminiAPIKey()
	if geminiAPIKey != "" {
		geminiProvider := llm.NewGeminiProvider(llm.ProviderConfig{
			APIKey: geminiAPIKey,
		})
		factory.Register("gemini", geminiProvider)
		if verbose {
			logger.Debug("Gemini provider registered", logger.Fields{})
		}
	}

	// Register Ollama provider (always available, no API key required)
	ollamaBaseURL := os.Getenv("OLLAMA_BASE_URL")
	if ollamaBaseURL == "" {
		ollamaBaseURL = "http://localhost:11434"
	}
	ollamaProvider := llm.NewOllamaProvider(llm.ProviderConfig{
		BaseURL: ollamaBaseURL,
		Options: localProviderContextOptions("OLLAMA"),
	})
	factory.Register("ollama", ollamaProvider)
	if verbose {
		logger.Debug("Ollama provider registered", logger.Fields{"base_url": ollamaBaseURL})
	}

	// Register LM Studio provider (OpenAI-compatible local server)
	lmStudioBaseURL := os.Getenv("LM_STUDIO_BASE_URL")
	lmStudioModel := os.Getenv("LM_STUDIO_MODEL")
	lmStudioProvider := llm.NewLMStudioProvider(llm.ProviderConfig{
		BaseURL: lmStudioBaseURL,
		Model:   lmStudioModel,
		Options: localProviderContextOptions("LM_STUDIO"),
	})
	factory.Register("lmstudio", lmStudioProvider)
	if verbose {
		logger.Debug("LM Studio provider registered", logger.Fields{
			"lmStudioBaseURL": lmStudioBaseURL,
			"lmStudioModel":   lmStudioModel,
		})
	}

	// Register MLX-LM provider (mlx_lm.server OpenAI-compatible endpoint)
	mlxLMBaseURL := os.Getenv("MLX_LM_BASE_URL")
	mlxLMModel := os.Getenv("MLX_LM_MODEL")
	mlxLMProvider := llm.NewMLXLMProvider(llm.ProviderConfig{
		BaseURL: mlxLMBaseURL,
		Model:   mlxLMModel,
		Options: localProviderContextOptions("MLX_LM"),
	})
	factory.Register("mlx_lm", mlxLMProvider)
	if verbose {
		logger.Debug("MLX-LM provider registered", logger.Fields{
			"mlxLMBaseURL": mlxLMBaseURL,
			"mlxLMModel":   mlxLMModel,
		})
	}

	return nil
}

// registerPlanTools registers Codex and Claude Code when they are installed and
// signed in on a plan. This is independent of the "External Agents > Codex"
// toggle, which only controls reading external Codex agents/skills into Ori.
func registerPlanTools(factory *llm.Factory, finder *plantools.Finder, verbose bool) {
	for _, tool := range finder.Look(context.Background()) {
		fields := logger.Fields{"provider": tool.Provider, "state": string(tool.State)}
		if tool.State != plantools.Found {
			// These two leave out a tool the person may expect to see.
			if tool.State == plantools.APIKey || tool.State == plantools.Unreadable {
				logger.Warn("Plan tool not registered", fields)
			} else if verbose {
				logger.Debug("Plan tool not registered", fields)
			}
			continue
		}
		if err := plantools.Register(factory, tool.Provider); err != nil {
			logger.Warn("Plan tool unavailable", fields)
		} else if verbose {
			logger.Info("Plan tool registered", fields)
		}
	}
}

// localProviderContextOptions builds a ProviderConfig.Options map for a local
// provider from environment variables, using the given prefix (e.g. "OLLAMA").
// Recognized vars:
//
//	<PREFIX>_CONTEXT_WINDOW    provider-level default context window (tokens)
//	<PREFIX>_MAX_NUM_CTX       ceiling for the requested num_ctx (Ollama)
//	<PREFIX>_CONTEXT_WINDOWS   JSON object of per-model overrides, e.g.
//	                          '{"llama3.1:8b":8192,"qwen2.5:7b":16384}'
//
// Returns nil when nothing is configured, so zero-config behavior is unchanged.
// Long-term this config should move to provider settings (PRD Open Question 5);
// env keeps parity with how local providers are configured today.
func localProviderContextOptions(prefix string) map[string]any {
	opts := map[string]any{}
	if v := os.Getenv(prefix + "_CONTEXT_WINDOW"); v != "" {
		opts["context_window"] = v
	}
	if v := os.Getenv(prefix + "_MAX_NUM_CTX"); v != "" {
		opts["max_num_ctx"] = v
	}
	if v := os.Getenv(prefix + "_CONTEXT_WINDOWS"); v != "" {
		var perModel map[string]any
		if err := json.Unmarshal([]byte(v), &perModel); err == nil {
			opts["context_windows"] = perModel
		} else {
			logger.Warn("Ignoring malformed per-model context window config", logger.Fields{
				"env":   prefix + "_CONTEXT_WINDOWS",
				"error": err.Error(),
			})
		}
	}
	if len(opts) == 0 {
		return nil
	}
	return opts
}

// resolveAgentStorePath determines the agent store path from environment or default.
//
// The default anchors the store to a stable data directory (see
// config.DefaultAgentStorePath) rather than the current working directory, so
// agents created under one launch method (e.g. the menu-bar app) remain visible
// after a restart under a different working directory (e.g. a terminal launch).
// AGENT_STORE_PATH still takes precedence for explicit overrides.
func resolveAgentStorePath() string {
	agentStorePath := config.DefaultAgentStorePath()
	if p := strings.TrimSpace(os.Getenv("AGENT_STORE_PATH")); p != "" {
		if abs, err := filepath.Abs(p); err == nil {
			agentStorePath = abs
		} else {
			agentStorePath = p
		}
	}

	verbose := os.Getenv("ORI_VERBOSE") == "true"
	if verbose {
		logger.Debug("Using agent store", logger.Fields{"path": agentStorePath})
	}

	return agentStorePath
}

// resolveAllowlistPath determines the per-data-dir workspace allowlist path.
//
// Like the agent store, this is anchored to the stable data directory rather
// than the current working directory. The allowlist gates which workspaces'
// agent snapshots hydrate into the global store on startup; resolving it
// against CWD meant the gate silently emptied whenever the server was launched
// from a different directory, dropping every workspace's agents from /agents.
func resolveAllowlistPath() string {
	return filepath.Join(config.DefaultDataDir(), workspace.DefaultAllowlistFilename)
}

// createAgentStore builds the agent store for this data dir.
//
// With AGENT_STORE_PATH set it is the single store at that path, exactly as
// before agents moved into the workspace root. Otherwise it is a composite:
// the built-in assistant in the data dir, the user's agents in
// <workspace root>/Agents. Before either is opened, agents still in the data
// dir move into a root this data dir has confirmed.
//
// suppressLegacyAdoption means a reset of agents is pending: nothing may be
// adopted or migrated, or the reset would be undone.
func createAgentStore(agentStorePath string, defaultConf types.Settings, configManager *config.Manager, suppressLegacyAdoption bool) (store.Store, error) {
	if strings.TrimSpace(os.Getenv("AGENT_STORE_PATH")) != "" {
		return createFileStoreWithPolicy(agentStorePath, defaultConf, suppressLegacyAdoption)
	}
	if !suppressLegacyAdoption {
		if err := migrateLegacyAgentStore(agentStorePath); err != nil {
			logger.Verbosef("Warning: legacy agent store migration failed: %v", err)
		}
	}

	dataDir := filepath.Dir(agentStorePath)
	root := resolveWorkspaceRoot(configManager)
	if root == config.UnconfirmedWorkspaceRoot() {
		// The staging root is app-owned, so it may be created; a user's root
		// never is (an unmounted drive must stay visibly missing).
		if err := os.MkdirAll(root, 0o750); err != nil {
			logger.Warn("Could not create the workspace staging folder", logger.Fields{"error": err.Error()})
		}
	}

	var report *store.RootMigrationReport
	if !suppressLegacyAdoption && shouldRunWorkspaceStartupMaintenance(configManager) {
		report = store.RootMigration{DataDir: dataDir, Root: root}.Run()
		logRootMigration(report)
	}

	system, err := store.NewSystemFileStore(agentStorePath, defaultConf)
	if err != nil {
		return nil, fmt.Errorf("failed to create file store: %w", err)
	}
	composite, err := store.NewCompositeStore(system, root, filepath.Join(dataDir, config.AgentStateDirName), defaultConf)
	if err != nil {
		return nil, err
	}
	composite.SetMigrationReport(report)
	if report != nil {
		adoptLegacyAvatars(composite)
	}
	return composite, nil
}

// adoptLegacyAvatars moves the root agents' uploaded images out of the shared
// data-dir folder and into their own folders. It runs at every start, after
// the agent migration, and does nothing once every image has moved.
func adoptLegacyAvatars(composite *store.CompositeStore) {
	adopted, err := composite.AdoptLegacyAvatars(config.DefaultAgentAvatarsDir())
	if len(adopted) > 0 {
		sort.Strings(adopted)
		logger.Info("Agent images moved into their agent folders", logger.Fields{"agents": strings.Join(adopted, ", ")})
	}
	if err != nil {
		logger.Warn("Some agent images could not be moved into their agent folders; they are still shown from the shared folder", logger.Fields{"error": err.Error()})
	}
}

// logRootMigration records what the startup migration did.
func logRootMigration(report *store.RootMigrationReport) {
	if report == nil {
		return
	}
	fields := logger.Fields{"status": report.Status, "root": report.Root}
	switch report.Status {
	case store.MigrationNotNeeded:
		return
	case store.MigrationDone:
		if len(report.Migrated) == 0 && report.Backup == "" {
			return // finished on an earlier start
		}
		fields["migrated"] = strings.Join(report.Migrated, ", ")
		fields["skipped"] = strings.Join(report.Skipped, ", ")
		fields["backup"] = report.Backup
		logger.Info("Agents moved into the workspace root", fields)
	default:
		fields["error"] = report.Error
		logger.Warn("Agents could not be moved into the workspace root; they stay in the data dir for now", fields)
	}
}

// createFileStore creates a new file-based storage system for agents.
func createFileStore(agentStorePath string, defaultConf types.Settings) (store.Store, error) {
	return createFileStoreWithPolicy(agentStorePath, defaultConf, false)
}

func createFileStoreWithPolicy(agentStorePath string, defaultConf types.Settings, suppressLegacyAdoption bool) (store.Store, error) {
	if !suppressLegacyAdoption {
		if err := migrateLegacyAgentStore(agentStorePath); err != nil {
			logger.Verbosef("Warning: legacy agent store migration failed: %v", err)
		}
	}

	st, err := store.NewFileStore(agentStorePath, defaultConf)
	if err != nil {
		return nil, fmt.Errorf("failed to create file store: %w", err)
	}
	return st, nil
}

// migrateLegacyAgentStore performs a one-time adoption of agents that were
// previously written next to the current working directory (the old
// CWD-relative "<cwd>/agents/" location) into the resolved stable store.
//
// It is a no-op when the destination already contains agents, when the legacy
// location resolves to the same directory as the destination, or when there is
// nothing to adopt. Existing agents in the destination are never overwritten.
func migrateLegacyAgentStore(agentStorePath string) error {
	destAgentsDir := filepath.Join(filepath.Dir(agentStorePath), "agents")

	cwd, err := os.Getwd()
	if err != nil {
		return nil // can't locate a legacy dir; nothing to do
	}
	legacyAgentsDir := filepath.Join(cwd, "agents")

	// Same directory (e.g. CWD already is the data dir): nothing to migrate.
	if absEqual(legacyAgentsDir, destAgentsDir) {
		return nil
	}

	legacyAgents := agentDirNames(legacyAgentsDir)
	if len(legacyAgents) == 0 {
		return nil // nothing to adopt
	}

	// Only adopt when the destination has no agents yet, so we never clobber a
	// populated stable store.
	if len(agentDirNames(destAgentsDir)) > 0 {
		return nil
	}

	if err := os.MkdirAll(destAgentsDir, 0o755); err != nil {
		return err
	}

	adopted := 0
	for _, name := range legacyAgents {
		src := filepath.Join(legacyAgentsDir, name)
		dst := filepath.Join(destAgentsDir, name)
		if _, statErr := os.Stat(dst); statErr == nil {
			continue // never overwrite an existing agent
		}
		if err := copyDir(src, dst); err != nil {
			logger.Verbosef("Warning: failed to migrate agent %q: %v", name, err)
			continue
		}
		adopted++
	}

	if adopted > 0 {
		logger.Info("Adopted legacy agents into stable data dir", logger.Fields{
			"count": adopted,
			"from":  legacyAgentsDir,
			"to":    destAgentsDir,
		})
	}
	return nil
}

// agentDirNames returns the names of immediate subdirectories of dir, which for
// the agent store correspond to individual agents. Returns nil when dir is
// missing or unreadable.
func agentDirNames(dir string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var names []string
	for _, e := range entries {
		if e.IsDir() {
			names = append(names, e.Name())
		}
	}
	return names
}

// absEqual reports whether two paths resolve to the same absolute location.
func absEqual(a, b string) bool {
	aa, aerr := filepath.Abs(a)
	bb, berr := filepath.Abs(b)
	if aerr != nil || berr != nil {
		return a == b
	}
	return aa == bb
}

// copyDir recursively copies the directory tree at src to dst.
func copyDir(src, dst string) error {
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dst, info.Mode().Perm()); err != nil {
		return err
	}
	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		srcPath := filepath.Join(src, entry.Name())
		dstPath := filepath.Join(dst, entry.Name())
		if entry.IsDir() {
			if err := copyDir(srcPath, dstPath); err != nil {
				return err
			}
			continue
		}
		if err := copyFile(srcPath, dstPath); err != nil {
			return err
		}
	}
	return nil
}

// copyFile copies a single file from src to dst, preserving its permissions.
func copyFile(src, dst string) error {
	data, err := os.ReadFile(src) //nolint:gosec // paths derived from local agent store dirs
	if err != nil {
		return err
	}
	mode := os.FileMode(0o644)
	if info, statErr := os.Stat(src); statErr == nil {
		mode = info.Mode().Perm()
	}
	return os.WriteFile(dst, data, mode)
}

// loadLocationZones loads location zones from the specified file path.
func loadLocationZones(zonesPath string) []location.Zone {
	verbose := os.Getenv("ORI_VERBOSE") == "true"

	zones, err := location.LoadZones(zonesPath)
	if err != nil {
		if verbose {
			logger.Error("failed to load location zones", logger.Fields{"err": err})
		}
		return []location.Zone{}
	}

	if verbose {
		logger.Debug("📍 Loaded location zones", logger.Fields{"zone_count": len(zones)})
	}

	return zones
}

// createLocationManager creates and starts the location manager with detectors.
func createLocationManager(zones []location.Zone, zonesFilePath string) *location.Manager {
	verbose := os.Getenv("ORI_VERBOSE") == "true"

	// Create detectors
	manualDetector := location.NewManualDetector()
	wifiDetector := location.NewWiFiDetector()
	detectors := []location.Detector{manualDetector, wifiDetector}

	// Initialize location manager
	mgr := location.NewManager(detectors, zones)

	// Set zones file path for persistence
	mgr.SetZonesFilePath(zonesFilePath)

	if verbose {
		logger.Debug("📍 Location manager initialized and detection started", logger.Fields{})
	}

	return mgr
}

// resolveWorkspaceDir determines the workspace directory from environment or default.
func resolveWorkspaceDir() string {
	workspaceDir := "workspaces"
	if p := os.Getenv("WORKSPACE_DIR"); p != "" {
		workspaceDir = p
	} else if abs, err := filepath.Abs(workspaceDir); err == nil {
		workspaceDir = abs
	}

	verbose := os.Getenv("ORI_VERBOSE") == "true"
	if verbose {
		logger.Debug("Using workspace directory", logger.Fields{"path": workspaceDir})
	}

	return workspaceDir
}

// resolveWorkspaceRoot determines the root directory for workspace folders.
// Priority: 1) confirmed settings workspace_root, 2) WORKSPACE_DIR env,
// 3) confirmed built-in default, 4) app-owned staging while first-run consent
// is still pending. The staging fallback is deliberately outside the user's
// conventional ~/Ori Workspaces tree so startup cannot silently adopt it.
func resolveWorkspaceRoot(configManager *config.Manager) string {
	if configManager != nil {
		if root := configManager.GetWorkspaceRoot(); root != "" {
			return root
		}
		if configManager.IsWorkspaceRootConfirmed() {
			return config.ResolveWorkspaceRoot("")
		}
	}

	if strings.TrimSpace(os.Getenv("WORKSPACE_DIR")) != "" || configManager == nil {
		return config.ResolveWorkspaceRoot("")
	}

	return config.UnconfirmedWorkspaceRoot()
}

// workspaceSkillsDir is <current Workspace Directory>/Skills, where installed
// skills live: the staging folder's until a root is confirmed. It is resolved
// at call time, so a root switch takes effect at once.
func workspaceSkillsDir(configManager *config.Manager) string {
	return config.RootSkillsDir(resolveWorkspaceRoot(configManager))
}

// shouldRunWorkspaceStartupMaintenance reports whether startup may reconcile
// or mutate the folder-backed workspace tree. A configured WORKSPACE_DIR is an
// explicit operator decision; otherwise first-run staging stays inert until the
// user confirms a root through onboarding. A nil manager preserves the legacy
// fallback used by narrowly constructed tests and alternate callers.
func shouldRunWorkspaceStartupMaintenance(configManager *config.Manager) bool {
	if strings.TrimSpace(os.Getenv("WORKSPACE_DIR")) != "" {
		return true
	}
	if configManager == nil {
		return true
	}
	return configManager.IsWorkspaceRootConfirmed()
}

// resolveVaultRoot determines the root directory for new managed vault files.
// Priority: 1) settings vault_root, 2) ORI_VAULT_DIR env, 3) current data dir + /vaults
func resolveVaultRoot(configManager *config.Manager) string {
	if configManager != nil {
		if root := configManager.GetVaultRoot(); root != "" {
			return root
		}
	}

	return config.ResolveVaultRoot("")
}

// resolveTemplatesRoot determines the directory holding project template folders.
// Priority: 1) settings templates_root, 2) ORI_TEMPLATES_DIR env, 3) current data dir + /templates
func resolveTemplatesRoot(configManager *config.Manager) string {
	if configManager != nil {
		if root := configManager.GetTemplatesRoot(); root != "" {
			return root
		}
	}

	return config.ResolveTemplatesRoot("")
}

// createWorkspaceStore creates a new file-based workspace storage system.
func createWorkspaceStore(workspaceDir string) (workspace.Store, error) {
	ws, err := workspace.NewFileStore(workspaceDir)
	if err != nil {
		return nil, fmt.Errorf("failed to create workspace store: %w", err)
	}
	return ws, nil
}

// resolveCostTrackerDir determines the cost tracker data directory.
func resolveCostTrackerDir() string {
	return filepath.Join(config.DefaultDataDir(), "usage_data")
}

// resolveActivityLogDir determines the activity log directory.
func resolveActivityLogDir() string {
	activityLogDir := "activity_logs"
	if abs, err := filepath.Abs(activityLogDir); err == nil {
		activityLogDir = abs
	}
	return activityLogDir
}

// resolveLocationZonesPath determines the location zones file path.
func resolveLocationZonesPath() string {
	locationZonesPath := "locations.json"
	if abs, err := filepath.Abs(locationZonesPath); err == nil {
		locationZonesPath = abs
	}

	verbose := os.Getenv("ORI_VERBOSE") == "true"
	if verbose {
		logger.Debug("Using location zones file", logger.Fields{"locationZonesPath": locationZonesPath})
	}

	return locationZonesPath
}

// resolveWorkflowTemplatesDir determines the workflow templates directory.
func resolveWorkflowTemplatesDir() string {
	dataDir := config.DefaultDataDir()
	if configured := strings.TrimSpace(os.Getenv("WORKFLOW_TEMPLATES_DIR")); configured != "" {
		if filepath.IsAbs(configured) {
			return filepath.Clean(configured)
		}
		return filepath.Join(dataDir, configured)
	}
	return filepath.Join(dataDir, "workflow_templates")
}
