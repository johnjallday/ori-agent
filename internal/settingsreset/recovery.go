package settingsreset

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/connections"
	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/onboarding"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/sessionfiles"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

var ErrRecoveryIncomplete = errors.New("reset recovery is blocked or incomplete; preserve recovery metadata and relaunch to retry")

// RecoveryOptions are independently resolved by the process host before any
// long-lived application owner is constructed. OpenSecretStore is lazy so an
// absent, corrupt, blocked, or non-Settings receipt never touches native
// credentials. Its result must use the same installation-specific namespace
// as the later config owner.
type RecoveryOptions struct {
	DataDir         string
	SecretStore     vault.SecretStore
	OpenSecretStore func() (vault.SecretStore, error)
	Now             func() time.Time
	archiveHooks    archiveMoveHooks
}

// ProductionRecoveryOptions resolves and migrates the canonical Settings
// namespace only if a validated operation actually selected Settings. It does
// not contact a provider or inspect external CLI authentication.
func ProductionRecoveryOptions(dataDir string) RecoveryOptions {
	return RecoveryOptions{
		DataDir: dataDir,
		OpenSecretStore: func() (vault.SecretStore, error) {
			settingsPath := filepath.Join(dataDir, "settings.json")
			canonical := vault.NewDefaultSecretStoreForNamespace(settingsPath)
			legacy := vault.NewDefaultSecretStoreForNamespace("settings.json")
			if err := config.MigrateInstallationSecretNamespace(legacy, canonical); err != nil {
				return nil, err
			}
			return canonical, nil
		},
		Now: time.Now,
	}
}

// RecoverBeforeStores validates the private receipt against independently
// resolved startup paths, applies pending categories idempotently, and records
// named verification before normal constructors are allowed. Invalid evidence
// is never repaired or interpreted as an empty installation.
func RecoverBeforeStores(ctx context.Context, lease *resetstate.Lease, options RecoveryOptions) error {
	if lease == nil {
		return ErrLifecycleUnavailable
	}
	if options.Now == nil {
		options.Now = time.Now
	}
	root, err := resolvePath(options.DataDir)
	if err != nil || root != lease.Path() {
		return ErrJournalInvalid
	}
	policy, err := ReadStartupPolicy(lease)
	if err != nil {
		return err
	}
	data, err := lease.Read(resetstate.OperationRecord)
	if err != nil {
		return ErrJournalInvalid
	}
	if data == nil {
		if policy.SchemaVersion != 0 {
			return ErrJournalInvalid
		}
		return nil
	}
	j, err := decodeJournal(data)
	if err != nil || j.Plan.Installation != root {
		return ErrJournalInvalid
	}
	lease.ExpectOperation()
	if (j.Archive != nil || j.Trash != nil) && j.AcceptedBy == lease.Identity() {
		return ErrRecoveryIncomplete // Never move a folder in the accepting process.
	}

	switch j.Operation.State {
	case StateCompleted:
		return lease.AuthorizeRecoveredRuntime()
	case StateCanceled:
		// A strictly validated canceled receipt is terminal evidence that this
		// operation applied nothing. Like a completed one it is retained, never
		// re-run, and never re-checked against the (now irrelevant) reviewed
		// scope; unlike a completed one it claims no category verified.
		return lease.AuthorizeRecoveredRuntime()
	case StateBlocked:
		// A pending Trash review can be checked again if access returns or
		// the original files are restored. Keep the first block's revision
		// while the review still fails so cancellation remains provable.
		if (j.Archive == nil || j.Operation.Blockers[0].Code != "hq_archive_recovery") &&
			(j.Trash == nil || (j.Operation.Blockers[0].Code != "workspace_trash_recovery" && receiptProvesPreApply(j) != CancelEligible)) {
			return ErrRecoveryIncomplete
		}
		// A clean new launch may recheck the same archive. This is not a
		// new scope, and a blocked destination must never be overwritten.
	case StatePreparing:
		blockRecovery(j, "recovery_unavailable", options.Now(), "Reset admission was interrupted before writer drain completed; no category was applied.")
		return finishRecovery(lease, j)
	case StateAwaitingRestart, StateApplying, StateVerifying, StatePartialFailure:
		// Continue pending/failed categories below; completed categories are
		// immutable evidence and are never applied again.
	default:
		return ErrJournalInvalid
	}

	targets, configManager, pluginPaths, err := validateRecoveryScope(ctx, lease, j, options)
	if err != nil {
		if j.Trash != nil && j.Trash.Stage == archivePending && j.Operation.State == StateAwaitingRestart {
			blockRecovery(j, "recovery_scope_changed", options.Now(), "Ori could not verify the reviewed workspace folders. No folder moved and no reset category ran.")
			j.Operation.Blockers[0].Recovery = "Restore access to the Workspace Directory and Trash and undo changes to the reviewed folders, then fully relaunch Ori to retry."
		} else if j.Trash != nil && receiptProvesPreApply(j) == CancelEligible {
			return ErrRecoveryIncomplete
		} else if j.Trash != nil && j.Trash.Stage != archiveVerified {
			blockTrashRecovery(j, options.Now())
		} else if j.Archive != nil && j.Archive.Stage != archiveVerified && allResultsPending(j.Operation.Results) {
			blockArchiveRecovery(j, options.Now())
		} else if allResultsPending(j.Operation.Results) {
			blockRecovery(j, "recovery_scope_changed", options.Now(), "Reset scope changed before pre-start application; no pending category was applied.")
		} else {
			markPendingUnknown(j, "Scope changed while recovering this operation.")
			j.Operation.State = StatePartialFailure
			j.Operation.Revision++
			j.Operation.UpdatedAt = options.Now().UTC()
		}
		return finishRecovery(lease, j)
	}
	if err := writeStartupPolicy(lease, j.Operation.ID, j.Plan.Preview.Selected, options.Now()); err != nil {
		if allResultsPending(j.Operation.Results) {
			blockRecovery(j, "recovery_unavailable", options.Now(), "Import-suppression policy could not be made durable; no pending category was applied.")
		} else {
			markPendingUnknown(j, "Import-suppression policy could not be verified.")
			j.Operation.State = StatePartialFailure
			j.Operation.Revision++
			j.Operation.UpdatedAt = options.Now().UTC()
		}
		return finishRecovery(lease, j)
	}
	if noUnresolvedResults(j.Operation.Results) {
		if allResultsCompleted(j.Operation.Results) {
			j.Operation.State = StateCompleted
		} else {
			j.Operation.State = StatePartialFailure
		}
		j.Operation.Revision++
		j.Operation.UpdatedAt = options.Now().UTC()
		return finishRecovery(lease, j)
	}

	j.Operation.State = StateApplying
	j.Operation.Blockers = []Blocker{}
	if j.Trash != nil && j.Trash.Stage != archiveVerified {
		j.Operation.WorkspaceTrash.Outcome = OutcomePending
	}
	if j.Archive != nil && j.Archive.Stage != archiveVerified {
		j.Operation.HQArchive = publicArchiveResult(j, OutcomePending)
	}
	j.Operation.Revision++
	j.Operation.UpdatedAt = options.Now().UTC()
	if err := persistRecoveryJournal(lease, j); err != nil {
		return err
	}
	if err := applyWorkspaceTrash(ctx, lease, j, options.Now, options.archiveHooks); err != nil {
		if errors.Is(err, ErrAdmissionUncertain) {
			return err
		}
		blockTrashRecovery(j, options.Now())
		return finishRecovery(lease, j)
	}
	if err := applyHQArchive(ctx, lease, j, options.Now, options.archiveHooks); err != nil {
		if errors.Is(err, ErrAdmissionUncertain) {
			return err
		}
		blockArchiveRecovery(j, options.Now())
		return finishRecovery(lease, j)
	}
	for i := range j.Operation.Results {
		if !resultUnresolved(j.Operation.Results[i]) {
			continue
		}
		j.Operation.Results[i] = applyRecoveryCategory(
			ctx, j.Operation.Results[i], j.Plan.Preview.Selected, j.Plan.Evidence,
			targets, configManager, pluginPaths, lease,
		)
		if i == len(j.Operation.Results)-1 || noUnresolvedResults(j.Operation.Results) {
			j.Operation.State = StateVerifying
		}
		j.Operation.Revision++
		j.Operation.UpdatedAt = options.Now().UTC()
		if err := persistRecoveryJournal(lease, j); err != nil {
			return err
		}
	}
	if noUnresolvedResults(j.Operation.Results) {
		if allResultsCompleted(j.Operation.Results) {
			j.Operation.State = StateCompleted
		} else {
			j.Operation.State = StatePartialFailure
		}
	} else {
		markPendingUnknown(j, "Recovery stopped before this category could be verified.")
		j.Operation.State = StatePartialFailure
	}
	j.Operation.Revision++
	j.Operation.UpdatedAt = options.Now().UTC()
	return finishRecovery(lease, j)
}

func finishRecovery(lease *resetstate.Lease, j *journal) error {
	if err := persistRecoveryJournal(lease, j); err != nil {
		return err
	}
	if j.Operation.State != StateCompleted {
		return ErrRecoveryIncomplete
	}
	return lease.AuthorizeRecoveredRuntime()
}

func validateRecoveryScope(ctx context.Context, lease *resetstate.Lease, j *journal, options RecoveryOptions) (map[string]string, *config.Manager, plugin.ResetPaths, error) {
	var noPlugins plugin.ResetPaths
	if err := ctx.Err(); err != nil {
		return nil, nil, noPlugins, err
	}
	root := lease.Path()
	expected, err := independentlyResolvedTargets(root)
	if err != nil {
		return nil, nil, noPlugins, err
	}
	actual := make(map[string]string, len(j.Plan.Targets))
	for _, target := range j.Plan.Targets {
		want, ok := expected[target.Kind]
		if !ok {
			return nil, nil, noPlugins, ErrJournalInvalid
		}
		resolved, err := resolvePath(want)
		if err != nil || resolved != target.Path {
			return nil, nil, noPlugins, ErrScopeChanged
		}
		for _, kept := range j.Plan.Evidence.ProtectedPaths {
			if pathsOverlap(resolved, kept) {
				return nil, nil, noPlugins, ErrScopeChanged
			}
		}
		actual[target.Kind] = resolved
	}
	for kind := range expectedKinds(j.Plan.Preview.Selected) {
		if _, ok := actual[kind]; !ok {
			return nil, nil, noPlugins, ErrJournalInvalid
		}
	}
	if folder := j.Plan.Evidence.AgentsFolder; folder != "" {
		if !slices.Contains(independentAgentsFolders(root), folder) {
			return nil, nil, noPlugins, ErrScopeChanged
		}
	}
	resolvedDatabase, err := resolvePath(expected["database_records"])
	if err != nil || resolvedDatabase != j.Plan.Evidence.DatabasePath {
		return nil, nil, noPlugins, ErrScopeChanged
	}
	report, err := database.InspectResetFile(ctx, resolvedDatabase)
	if err != nil || len(report.Problems) != 0 || report.SchemaDigest != j.Plan.Evidence.DatabaseSchema || report.Version != j.Plan.Evidence.DatabaseSchemaVersion {
		return nil, nil, noPlugins, ErrScopeChanged
	}
	if err := validateTrashRecoveryScope(ctx, j, expected["settings_fields"], report); err != nil {
		return nil, nil, noPlugins, err
	}
	if err := validateArchiveRecoveryScope(ctx, j, expected, report); err != nil {
		return nil, nil, noPlugins, err
	}
	if !protectedDigestsUnchanged(ctx, j.Plan.Evidence) {
		return nil, nil, noPlugins, ErrScopeChanged
	}
	pluginPaths, err := validatePluginRecoveryScope(root, j, options)
	if err != nil {
		return nil, nil, noPlugins, err
	}
	secretStore := options.SecretStore
	if slices.Contains(j.Plan.Preview.Selected, CategorySettings) && secretStore == nil {
		if options.OpenSecretStore == nil {
			return nil, nil, noPlugins, ErrScopeChanged
		}
		secretStore, err = options.OpenSecretStore()
		if err != nil || secretStore == nil {
			return nil, nil, noPlugins, ErrScopeChanged
		}
	}
	settingsPath := expected["settings_fields"]
	manager := config.NewManagerWithSecretStore(settingsPath, secretStore)
	if err := manager.Load(); err != nil {
		return nil, nil, noPlugins, ErrScopeChanged
	}
	if !slices.Contains(j.Plan.Preview.Selected, CategoryAppRecords) && manager.IsWorkspaceRootConfirmed() != j.Plan.Evidence.WorkspaceRootConfirmed {
		return nil, nil, noPlugins, ErrScopeChanged
	}
	return actual, manager, pluginPaths, nil
}

// validatePluginRecoveryScope re-resolves the plugin roots independently and
// confirms the reviewed inventory is still the one on disk.
//
// The registry digest is required to match only while nothing has been applied.
// Once this operation has started removing plugins the registry legitimately
// differs from the review, and per-plugin verification takes over. In neither
// case can a plugin installed after the review be removed: only the recorded
// evidence items are ever acted on.
func validatePluginRecoveryScope(root string, j *journal, options RecoveryOptions) (plugin.ResetPaths, error) {
	evidence := j.Plan.Evidence.Plugins
	if evidence == nil {
		return plugin.ResetPaths{}, nil
	}
	paths, err := recoveredPluginPaths(root, evidence)
	if err != nil {
		return plugin.ResetPaths{}, err
	}
	if (j.Operation.State == StateAwaitingRestart || (j.Trash != nil && j.Trash.Stage != archiveVerified) || (j.Archive != nil && j.Archive.Stage != archiveVerified)) && allResultsPending(j.Operation.Results) {
		inventory, problems := plugin.InspectReset(paths)
		if len(problems) != 0 || inventory.RegistryDigest != evidence.RegistryDigest {
			return plugin.ResetPaths{}, ErrScopeChanged
		}
	}
	return paths, nil
}

// independentAgentsFolders re-derives, without the journal, where the user's
// agents folder can be: the Agents folder of the configured Workspace
// Directory, of the default one (WORKSPACE_DIR or ~/Ori Workspaces), and of
// the staging root used before one is confirmed. More than one candidate is
// accepted because resetting Settings with App records clears the configured
// root, and a resumed operation must still recognise the folder it reviewed.
// AGENT_STORE_PATH keeps every agent in the data dir, so it has none.
func independentAgentsFolders(root string) []string {
	if strings.TrimSpace(os.Getenv("AGENT_STORE_PATH")) != "" {
		return nil
	}
	roots := []string{config.ResolveWorkspaceRoot(""), filepath.Join(root, "workspace-staging")}
	settings := config.NewManager(filepath.Join(root, "settings.json"))
	if err := settings.Load(); err == nil {
		if configured := settings.GetWorkspaceRoot(); configured != "" {
			roots = append(roots, configured)
		}
	}
	var folders []string
	for _, candidate := range roots {
		if resolved, err := resolvePath(config.RootAgentsDir(candidate)); err == nil {
			folders = append(folders, resolved)
		}
	}
	return folders
}

func independentlyResolvedTargets(root string) (map[string]string, error) {
	agentIndex := filepath.Join(root, "agents.json")
	if configured := strings.TrimSpace(os.Getenv("AGENT_STORE_PATH")); configured != "" {
		if filepath.IsAbs(configured) {
			agentIndex = configured
		} else {
			agentIndex = filepath.Join(root, configured)
		}
	}
	agentIndex, err := filepath.Abs(agentIndex)
	if err != nil {
		return nil, err
	}
	agentProfiles := filepath.Join(filepath.Dir(agentIndex), "agents")
	cleanIndex := filepath.Clean(agentIndex)
	for _, separator := range []string{"/agents/", "\\agents\\"} {
		if at := strings.LastIndex(cleanIndex, separator); at >= 0 {
			agentProfiles = cleanIndex[:at+len(separator)-1]
			break
		}
	}
	settingsPath := filepath.Join(root, "settings.json")
	plainSettings := config.NewManager(settingsPath)
	if err := plainSettings.Load(); err != nil {
		return nil, err
	}
	projectTemplates := config.ResolveTemplatesRoot(plainSettings.GetTemplatesRoot())
	postResetProjectTemplates := config.ResolveTemplatesRoot("")
	workflowTemplates := filepath.Join(root, "workflow_templates")
	if configured := strings.TrimSpace(os.Getenv("WORKFLOW_TEMPLATES_DIR")); configured != "" {
		if filepath.IsAbs(configured) {
			workflowTemplates = configured
		} else {
			workflowTemplates = filepath.Join(root, configured)
		}
	}
	pluginsRoot := filepath.Join(root, "plugins")
	pluginPaths := plugin.DefaultResetPaths(root)
	return map[string]string{
		// Selected installed-plugin reset edits within these owner scopes.
		"plugin_registry_records":  pluginPaths.RegistryPath(),
		"plugin_mcp_entries":       pluginPaths.MCPRegistry,
		"plugin_surface_state":     pluginPaths.StateRoot(),
		"plugin_managed_artifacts": pluginPaths.ArtifactsRoot(),
		"plugin_managed_clones":    pluginPaths.CloneDir,
		"plugin_preview_state":     pluginPaths.PreviewRoot(),
		"settings_fields":          settingsPath,
		"agent_index":              cleanIndex,
		"agent_profiles":           agentProfiles,
		// The retired plugin projection now aliases the index (see
		// fileStore.PersistencePaths); journals written before that named
		// root/agents.json, which is the same file for the default store.
		"agent_projection":              cleanIndex,
		"agent_state":                   filepath.Join(filepath.Dir(agentProfiles), config.AgentStateDirName),
		"workspace_registration_fields": filepath.Join(root, "settings.json"),
		"workspace_permissions":         filepath.Join(root, workspace.DefaultAllowlistFilename),
		"database_records":              filepath.Join(root, "sessions.db"),
		"owned_uploads":                 filepath.Join(root, "session_files"),
		"download_help":                 workspace.NewLinkedMoveStore(root).PersistencePath(),
		"setup_fields":                  filepath.Join(root, "app_state.json"),
		"first_run_state":               filepath.Join(root, "app_state.json"),
		"model_categories":              filepath.Join(root, "model_categories.json"),
		"location_zones":                filepath.Join(root, "locations.json"),
		"connection_metadata":           filepath.Join(root, "connections", "google.json"),
		"connection_consent":            filepath.Join(root, "connections", "consent.json"),
		"mac_calendar_connections":      filepath.Join(root, "connections", connections.MacCalendarsFileName),
		"mcp_registry":                  filepath.Join(root, "mcp_registry.json"),
		"mcp_search_sources":            filepath.Join(root, "mcp_search_sources.json"),
		"mcp_search_cache":              filepath.Join(root, "mcp_search_cache.json"),
		"plugin_registry":               filepath.Join(pluginsRoot, "installed.json"),
		"plugin_marketplaces":           filepath.Join(pluginsRoot, "marketplaces.json"),
		"plugin_clones":                 filepath.Join(pluginsRoot, "src"),
		"plugin_state":                  filepath.Join(pluginsRoot, "state"),
		"plugin_artifacts":              filepath.Join(pluginsRoot, "artifacts"),
		"plugin_preview":                filepath.Join(pluginsRoot, "preview"),
		"project_templates":             projectTemplates,
		"post_reset_project_templates":  postResetProjectTemplates,
		"workflow_templates":            workflowTemplates,
		"usage_records":                 filepath.Join(root, "usage_data"),
		"activity_logs":                 filepath.Join(root, "activity_logs"),
		"cli_event_logs":                filepath.Join(root, "cli_agent_tasks"),
		"cli_mcp_configs":               filepath.Join(root, "cli-mcp"),
	}, nil
}

func expectedKinds(selected []CategoryID) map[string]bool {
	result := make(map[string]bool)
	for _, id := range selected {
		for _, kind := range targetKinds(id) {
			result[kind] = true
		}
	}
	return result
}

func applyRecoveryCategory(ctx context.Context, result CategoryResult, selected []CategoryID, evidence resolvedEvidence, targets map[string]string, manager *config.Manager, pluginPaths plugin.ResetPaths, lease *resetstate.Lease) CategoryResult {
	installationRoot := filepath.Dir(targets["settings_fields"])
	for i := range result.Checks {
		result.Checks[i].Outcome = OutcomeFailed
		result.Checks[i].Message = "Postcondition was not verified."
	}
	result.Outcome = OutcomeFailed
	result.Message = "One or more named postconditions could not be verified."
	result.Retryable = true

	switch result.ID {
	case CategorySettings:
		preserveWorkspace := !slices.Contains(selected, CategoryAppRecords)
		beforeWorkspace, beforeVault := manager.GetWorkspaceRoot(), manager.GetVaultRoot()
		options := config.ResetPreferencesOptions{PreserveWorkspaceRoot: preserveWorkspace, PreserveVaultRoot: true}
		if err := manager.ResetPreferences(options); err != nil {
			return result
		}
		if manager.ResetPreferencesVerified(options) {
			completeResultCheck(&result, "preferences_default")
		}
		if _, err := manager.DeleteResetCredentials(); err == nil {
			completeResultCheck(&result, "provider_search_keys_absent")
		}
		workspaceRetained := !preserveWorkspace || manager.GetWorkspaceRoot() == beforeWorkspace
		if workspaceRetained && manager.GetVaultRoot() == beforeVault && protectedDigestsUnchanged(ctx, evidence) {
			completeResultCheck(&result, "retained_roots_usable")
		}
	case CategoryAgents:
		if _, err := store.ResetAgentPersistence(targets["agent_index"], targets["agent_profiles"], targets["agent_projection"]); err != nil {
			return result
		}
		// Both are optional: a receipt from before runtime state or the agents
		// folder existed names neither.
		if state := targets["agent_state"]; state != "" {
			if _, err := store.ResetAgentState(state); err != nil {
				return result
			}
		}
		if folder := evidence.AgentsFolder; folder != "" {
			if _, err := store.ResetRootAgents(folder); err != nil {
				return result
			}
		}
		// Start Fresh only: the Skills folder and plugin list beside it,
		// confirmed together with the agents folder.
		if folder := evidence.SkillsFolder; folder != "" && validFreshSiblings(evidence) {
			if _, err := resetRootSkills(folder); err != nil {
				return result
			}
		}
		if list := evidence.PluginList; list != "" && validFreshSiblings(evidence) {
			if err := resetPluginList(list); err != nil {
				return result
			}
		}
		completeResultCheck(&result, "old_profiles_absent")
		policy, err := ReadStartupPolicy(lease)
		if err == nil && policy.SuppressAgentRehydration {
			completeResultCheck(&result, "agent_rehydration_disabled")
		}
	case CategoryAppRecords:
		registrationsOK := manager.ClearWorkspaceRegistration() == nil
		allowlist := workspace.NewAllowlist(targets["workspace_permissions"])
		registrationsOK = allowlist.Save() == nil && registrationsOK
		if registrationsOK {
			completeResultCheck(&result, "registrations_detached")
		}
		if _, err := database.ResetAppRecords(ctx, targets["database_records"]); err == nil {
			completeResultCheck(&result, "app_records_default")
		}
		if _, err := sessionfiles.ResetOwnedUploads(targets["owned_uploads"]); err != nil {
			return result
		}
		// Optional: a receipt from before help with downloads does not name it.
		if path := targets["download_help"]; path != "" {
			if err := workspace.NewLinkedMoveStore(filepath.Dir(path)).ResetDownloadHelp(); err != nil {
				return result
			}
		}
		policy, err := ReadStartupPolicy(lease)
		if err == nil && policy.SuppressWorkspaceAdoption && policy.SuppressProfileSeed {
			completeResultCheck(&result, "automatic_reattachment_disabled")
		}
		if protectedDigestsUnchanged(ctx, evidence) {
			completeResultCheck(&result, "retained_files_usable")
		}
	case CategorySetupSteps:
		setup, err := onboarding.OpenForReset(targets["setup_fields"])
		if err != nil {
			return result
		}
		beforeNamesUser, beforeNamesAssistant := setup.GetNames()
		beforeProfile := setup.GetUserProfile()
		beforeProgress := setup.GetProgression()
		beforeAssistantProgress := setup.GetAssistantProgress()
		if err := setup.ResetOnboarding(); err != nil {
			return result
		}
		verified, err := onboarding.OpenForReset(targets["setup_fields"])
		if err != nil {
			return result
		}
		state := verified.GetState()
		if !state.Completed && state.CurrentStep == 0 && state.SkippedAt.IsZero() && len(state.StepsCompleted) == 0 && len(state.StepsSkipped) == 0 {
			completeResultCheck(&result, "setup_incomplete")
		}
		afterUser, afterAssistant := verified.GetNames()
		if beforeNamesUser == afterUser && beforeNamesAssistant == afterAssistant &&
			reflect.DeepEqual(beforeProfile, verified.GetUserProfile()) &&
			reflect.DeepEqual(beforeProgress, verified.GetProgression()) &&
			reflect.DeepEqual(beforeAssistantProgress, verified.GetAssistantProgress()) {
			completeResultCheck(&result, "identity_and_progress_unchanged")
		}
	case CategoryInstalledPlugins:
		// No live plugin manager, service, or uninstall hook is involved: the
		// offline owner rewrites the recorded files directly.
		result = applyPluginRecovery(ctx, result, evidence.Plugins, pluginPaths)
	case CategoryIdentityProgress:
		setup, err := onboarding.OpenForReset(targets["first_run_state"])
		if err != nil || setup.ResetFirstRunVerified() != nil || onboarding.ResetSearchLanding(installationRoot) != nil {
			return result
		}
		completeResultCheck(&result, "first_run_state_default")
	case CategoryAppConfiguration:
		if removeFreshTargets(result.ID, targets, installationRoot) != nil {
			return result
		}
		completeResultCheck(&result, "supplemental_configuration_default")
	case CategoryIntegrations:
		// Exact plugin removal first: it reads the installed registry and the MCP
		// document that the broader removal below deletes.
		// Exactly one plugin-removal pass runs — the selective category and Start
		// Fresh never both apply, because they cannot appear in one plan.
		if !applyFreshPluginRemoval(ctx, &result, evidence.Plugins, pluginPaths) {
			return result
		}
		if removeFreshTargets(result.ID, targets, installationRoot) != nil {
			return result
		}
		completeResultCheck(&result, "local_integrations_absent")
		completeResultCheck(&result, "external_integrations_preserved")
	case CategoryTemplates:
		if removeFreshTargets(result.ID, targets, installationRoot) != nil {
			return result
		}
		completeResultCheck(&result, "owned_templates_default")
		if protectedDigestsUnchanged(ctx, evidence) {
			completeResultCheck(&result, "project_files_preserved")
		}
	case CategoryActivity:
		if removeFreshTargets(result.ID, targets, installationRoot) != nil {
			return result
		}
		completeResultCheck(&result, "owned_activity_absent")
	case CategoryRuntimeCache:
		if removeFreshTargets(result.ID, targets, installationRoot) != nil {
			return result
		}
		completeResultCheck(&result, "generated_runtime_absent")
		policy, err := ReadStartupPolicy(lease)
		if err == nil && policy.SuppressWorkspaceAdoption && policy.SuppressExternalMCPImport {
			completeResultCheck(&result, "automatic_imports_disabled")
		}
	}
	if !protectedDigestsUnchanged(ctx, evidence) {
		result.Message = "Retained workspace or vault evidence changed while applying this category."
		return result
	}
	if resultChecksComplete(result) {
		result.Outcome = OutcomeCompleted
		result.Message = ""
		result.Retryable = false
	}
	return result
}

func removeFreshTargets(category CategoryID, targets map[string]string, installationRoot string) error {
	ownedRoot, err := os.OpenRoot(installationRoot)
	if err != nil {
		return err
	}
	defer func() { _ = ownedRoot.Close() }()
	kinds := targetKinds(category)
	for _, kind := range optionalTargetKinds(category) {
		// An optional kind a receipt does not name (written before it
		// existed) means less is removed, never a guessed path.
		if strings.TrimSpace(targets[kind]) != "" {
			kinds = append(kinds, kind)
		}
	}
	for _, kind := range kinds {
		path := strings.TrimSpace(targets[kind])
		relative, err := filepath.Rel(installationRoot, path)
		if err != nil || !filepath.IsLocal(relative) || relative == "." {
			return ErrScopeChanged
		}
		if _, err := ownedRoot.Stat(relative); errors.Is(err, os.ErrNotExist) {
			continue
		} else if err != nil {
			return err
		}
		if err := ownedRoot.RemoveAll(relative); err != nil {
			return err
		}
		parent, openErr := ownedRoot.Open(filepath.Dir(relative))
		if openErr != nil {
			return openErr
		}
		syncErr := parent.Sync()
		closeErr := parent.Close()
		if syncErr != nil {
			return syncErr
		}
		if closeErr != nil {
			return closeErr
		}
		if _, err := ownedRoot.Stat(relative); !errors.Is(err, os.ErrNotExist) {
			return ErrScopeChanged
		}
	}
	return nil
}

func protectedDigestsUnchanged(ctx context.Context, evidence resolvedEvidence) bool {
	if len(evidence.ProtectedDigests) != len(evidence.ProtectedPaths) {
		return false
	}
	for i, fingerprint := range evidence.ProtectedDigests {
		if fingerprint.Path != evidence.ProtectedPaths[i] {
			return false
		}
		resolved, err := resolvePath(fingerprint.Path)
		if err != nil || resolved != fingerprint.Path {
			return false
		}
		if trash := evidence.WorkspaceTrash; trash != nil && evidence.trashRemainder != "" && fingerprint.Path == trash.Root {
			if !evidence.trashRemainderIntact(ctx) {
				return false
			}
			continue
		}
		if archive := evidence.HQArchive; evidence.archiveRemainder != "" && archive != nil && fingerprint.Path == archive.Root {
			digest, err := evidence.digestArchiveRemainder(ctx)
			if err != nil || digest != evidence.archiveRemainder {
				return false
			}
			parents, err := archive.openParents()
			if err != nil {
				return false
			}
			err = verifyArchiveContent(ctx, parents, archive, true)
			parents.close()
			if err != nil {
				return false
			}
			continue
		}
		digest, err := evidence.digestRetained(ctx, fingerprint.Path)
		if err != nil || digest != fingerprint.Digest {
			return false
		}
	}
	return true
}

func completeResultCheck(result *CategoryResult, name string) {
	for i := range result.Checks {
		if result.Checks[i].Name == name {
			result.Checks[i].Outcome = OutcomeCompleted
			result.Checks[i].Message = ""
		}
	}
}

func resultChecksComplete(result CategoryResult) bool {
	for _, check := range result.Checks {
		if check.Outcome != OutcomeCompleted {
			return false
		}
	}
	return true
}

func allResultsPending(results []CategoryResult) bool {
	for _, result := range results {
		if result.Outcome != OutcomePending {
			return false
		}
	}
	return true
}

func noUnresolvedResults(results []CategoryResult) bool {
	for _, result := range results {
		if resultUnresolved(result) {
			return false
		}
	}
	return true
}

func resultUnresolved(result CategoryResult) bool {
	return result.Outcome == OutcomePending ||
		result.Retryable && (result.Outcome == OutcomeFailed || result.Outcome == OutcomeUnknown)
}

func allResultsCompleted(results []CategoryResult) bool {
	for _, result := range results {
		if result.Outcome != OutcomeCompleted {
			return false
		}
	}
	return true
}

func markPendingUnknown(j *journal, message string) {
	for i := range j.Operation.Results {
		if j.Operation.Results[i].Outcome != OutcomePending {
			continue
		}
		j.Operation.Results[i].Outcome = OutcomeUnknown
		j.Operation.Results[i].Message = message
		j.Operation.Results[i].Retryable = true
		for n := range j.Operation.Results[i].Checks {
			j.Operation.Results[i].Checks[n].Outcome = OutcomeUnknown
			j.Operation.Results[i].Checks[n].Message = "Postcondition is unknown."
		}
	}
}

func blockArchiveRecovery(j *journal, now time.Time) {
	blockRecovery(j, "hq_archive_recovery", now, "The reviewed Personal HQ archive could not be verified; no reset category was applied.")
	j.Operation.Blockers[0].Recovery = "Keep both locations intact. If a different folder occupies the destination, move that folder to a separate safe location; never replace the old HQ or its archive. Restore the reviewed directory if it changed, then fully relaunch to recheck this same operation. If ownership is unclear, preserve the receipt and ask for help."
}

func blockRecovery(j *journal, code string, now time.Time, message string) {
	if j.Trash != nil && j.Trash.Stage != archiveVerified {
		j.Operation.WorkspaceTrash.Outcome = OutcomeFailed
	}
	if j.Archive != nil && j.Archive.Stage != archiveVerified {
		j.Operation.HQArchive = publicArchiveResult(j, OutcomeFailed)
	}
	j.Operation.State = StateBlocked
	j.Operation.Revision++
	j.Operation.UpdatedAt = now.UTC()
	j.Operation.Blockers = []Blocker{{
		Code: code, Message: message,
		Recovery: "Preserve .ori-reset and this installation. Start Ori to view the durable result; review a new operation only after resolving the blocker.",
	}}
}

func persistRecoveryJournal(lease *resetstate.Lease, j *journal) error {
	data, err := encodeJournal(j)
	if err == nil {
		err = lease.Replace(resetstate.OperationRecord, data)
	}
	if err != nil {
		lease.MarkUncertain()
		return ErrAdmissionUncertain
	}
	lease.ExpectOperation()
	return nil
}
