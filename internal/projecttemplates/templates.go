// Package projecttemplates implements domain-blind project templates: folder
// skeletons that are copied into a workspace folder to become its project
// (referenced by the workspace's project_path). The package copies bytes and
// substitutes tokens in file names; it never interprets file contents, so all
// domain specificity lives in template data, not code.
package projecttemplates

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"

	"github.com/johnjallday/ori-agent/internal/blueprintintake"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ManifestFileName is the optional per-template metadata file. It carries
// constrained declarative metadata, never executable behavior, and is excluded
// from instantiation.
const ManifestFileName = "template.json"

// Behavior profiles understood by the workspace-creation flow (sent as
// workspace_preset). Keep in sync with internal/workspacesettings and the
// create-modal "Agent behavior" control.
const (
	BehaviorProfileGeneral         = "general"
	BehaviorProfileResearch        = "research"
	BehaviorProfileSoftwareProject = "software_project"
)

// ValidBehaviorProfiles is the accepted set of behavior profiles.
var ValidBehaviorProfiles = []string{
	BehaviorProfileGeneral,
	BehaviorProfileResearch,
	BehaviorProfileSoftwareProject,
}

// NormalizeBehaviorProfile lowercases and validates a behavior profile,
// falling back to "general" when empty or unrecognized so a bad manifest value
// never breaks listing or workspace creation.
func NormalizeBehaviorProfile(p string) string {
	p = strings.ToLower(strings.TrimSpace(p))
	if slices.Contains(ValidBehaviorProfiles, p) {
		return p
	}
	return BehaviorProfileGeneral
}

// StarterTask is one example task a template seeds into a new workspace. It is
// data only — seeding happens in the create flow, not this package.
type StarterTask struct {
	Description string `json:"description"`
	Details     string `json:"details,omitempty"`
	// Setup marks the template's setup task: seeded like every other starter
	// task, but auto-started once when the user first opens the workspace. At
	// most one task per template may set it — the authoring save path rejects
	// extras, and load-time normalization keeps only the first flag from a
	// hand-edited manifest.
	Setup bool `json:"setup,omitempty"`
	// Requires lists abstract capability keys (the same vocabulary as
	// CapabilityRequirement — "email", never "gmail") that must be connected
	// and healthy before this task may execute. A task needing a mailbox
	// declares it here so execution stops with an actionable repair instead of
	// spending a model call on work it cannot do. Empty means no precondition.
	Requires []string `json:"requires,omitempty"`
	// FileFallbackFor declares which required runtime capabilities may be
	// satisfied by an explicitly confirmed project-file change. Declaration is
	// not authorization; task execution still stops for a user choice first.
	FileFallbackFor []string `json:"file_fallback_for,omitempty"`
	// ConnectionModes limits this inert task to supported project connection
	// modes. Empty means the task applies to every declared mode.
	ConnectionModes []ProjectConnectionMode `json:"connection_modes,omitempty"`
}

// ErrInvalidStarterTasks reports a starter-task edit that violates the setup
// rules (more than one task flagged `setup: true`).
var ErrInvalidStarterTasks = errors.New("invalid starter tasks")

// ErrInvalidCapabilityRequirements reports a capability-requirement edit with
// a blank key, a blank operation name, or a duplicate key.
var ErrInvalidCapabilityRequirements = errors.New("invalid capability requirements")

// CapabilityRequirement declares an abstract capability (e.g. "calendar") this
// template needs. Declared in internal/workspace alongside the other
// setup-requirement types (a created workspace persists them as provenance) and
// aliased here, so a manifest and a workspace's recorded requirements can never
// drift apart. This file owns the authoring rules: see
// normalizeCapabilityRequirements / validateCapabilityRequirements.
type CapabilityRequirement = workspace.CapabilityRequirement

// IntakeRequirement is the inert intake declaration shared with the workspace
// snapshot. Its fail-closed authoring rules live in internal/blueprintintake.
type IntakeRequirement = workspace.IntakeRequirement

func cloneIntakeRequirements(requirements []IntakeRequirement) []IntakeRequirement {
	if len(requirements) == 0 {
		return nil
	}
	out := make([]IntakeRequirement, 0, len(requirements))
	for _, requirement := range requirements {
		copy := requirement
		copy.AcceptedExtensions = append([]string(nil), requirement.AcceptedExtensions...)
		copy.ProposalKinds = append([]string(nil), requirement.ProposalKinds...)
		out = append(out, copy)
	}
	return out
}

// validateCapabilityRequirements enforces authoring-save invariants on a raw
// (pre-normalization) edit: every key must be non-blank and unique, and every
// operation name must be non-blank. Mirrors validateStarterTasks: normalize
// functions are lenient (self-healing on load), while the authoring save path
// returns an error instead of silently dropping bad data.
func validateCapabilityRequirements(reqs []CapabilityRequirement) error {
	seen := make(map[string]bool, len(reqs))
	for _, req := range reqs {
		key := strings.ToLower(strings.TrimSpace(req.Key))
		if key == "" {
			return fmt.Errorf("%w: capability key is required", ErrInvalidCapabilityRequirements)
		}
		if seen[key] {
			return fmt.Errorf("%w: duplicate capability key %q", ErrInvalidCapabilityRequirements, key)
		}
		seen[key] = true
		for _, op := range append(append([]string{}, req.RequiredOperations...), req.OptionalOperations...) {
			if strings.TrimSpace(op) == "" {
				return fmt.Errorf("%w: capability %q has a blank operation name", ErrInvalidCapabilityRequirements, key)
			}
		}
	}
	return nil
}

// normalizeCapabilityRequirements trims/lower-cases keys and operation names,
// drops requirements with a blank key, drops blank operation names, and
// merges duplicate keys (first-seen wins, later operations unioned in) rather
// than failing — matching normalizeStarterTasks' load-time leniency.
func normalizeCapabilityRequirements(reqs []CapabilityRequirement) []CapabilityRequirement {
	if len(reqs) == 0 {
		return nil
	}
	out := make([]CapabilityRequirement, 0, len(reqs))
	index := make(map[string]int, len(reqs))
	for _, req := range reqs {
		key := strings.ToLower(strings.TrimSpace(req.Key))
		if key == "" {
			continue
		}
		required := normalizeOperationNames(req.RequiredOperations)
		optional := normalizeOperationNames(req.OptionalOperations)
		if pos, exists := index[key]; exists {
			out[pos].RequiredOperations = mergeUniqueStrings(out[pos].RequiredOperations, required)
			out[pos].OptionalOperations = mergeUniqueStrings(out[pos].OptionalOperations, optional)
			continue
		}
		index[key] = len(out)
		out = append(out, CapabilityRequirement{Key: key, RequiredOperations: required, OptionalOperations: optional})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// normalizeCapabilityInstalls validates a manifest's declared built-in
// capability installs against the compiled registry (FR-2, FR-13, FR-32).
//
// It is stricter than the neighbouring normalizers, which quietly drop what
// they cannot use. An unknown capability ID is reported as a warning rather
// than silently discarded: a blueprint whose whole purpose is to create a
// File Janitor workspace, that instead creates an ordinary one because a typo
// went unnoticed, is a worse outcome than a visible complaint. Nothing is
// executed either way — the ID can only ever select a compiled definition.
//
// Duplicates collapse (first-seen wins) rather than producing two install
// records for one capability, which the workspace model forbids anyway (FR-8).
func normalizeCapabilityInstalls(installs []CapabilityInstall) ([]CapabilityInstall, []string) {
	return normalizeCapabilityInstallsWithCatalog(installs, defaultRuntimeCatalog())
}

func normalizeCapabilityInstallsWithCatalog(installs []CapabilityInstall, catalog RuntimeCatalog) ([]CapabilityInstall, []string) {
	if len(installs) == 0 {
		return nil, nil
	}

	var warnings []string
	out := make([]CapabilityInstall, 0, len(installs))
	seen := make(map[string]struct{}, len(installs))
	for _, install := range installs {
		id := workspace.NormalizeCapabilityID(install.ID)
		if id == "" {
			warnings = append(warnings, "template.json declares a capability with no id; it was ignored")
			continue
		}
		if _, duplicate := seen[id]; duplicate {
			continue
		}
		if catalog == nil || !catalog.HasCapability(id) {
			warnings = append(warnings, fmt.Sprintf(
				"template.json declares capability %q, which this version of Ori does not provide; it was ignored", id))
			continue
		}
		seen[id] = struct{}{}
		out = append(out, CapabilityInstall{
			ID:     id,
			Source: strings.ToLower(strings.TrimSpace(install.Source)),
		})
	}
	if len(out) == 0 {
		return nil, warnings
	}
	return out, warnings
}

func normalizeOperationNames(ops []string) []string {
	if len(ops) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(ops))
	out := make([]string, 0, len(ops))
	for _, op := range ops {
		op = strings.ToLower(strings.TrimSpace(op))
		if op == "" {
			continue
		}
		if _, exists := seen[op]; exists {
			continue
		}
		seen[op] = struct{}{}
		out = append(out, op)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func mergeUniqueStrings(a, b []string) []string {
	seen := make(map[string]struct{}, len(a)+len(b))
	out := make([]string, 0, len(a)+len(b))
	for _, v := range a {
		if _, exists := seen[v]; exists {
			continue
		}
		seen[v] = struct{}{}
		out = append(out, v)
	}
	for _, v := range b {
		if _, exists := seen[v]; exists {
			continue
		}
		seen[v] = struct{}{}
		out = append(out, v)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// validateStarterTasks enforces the at-most-one setup task rule on a raw
// (pre-normalization) edit, naming the offending tasks. Normalization silently
// demotes extra flags for resilience on load; this save-path check exists so an
// author gets an error instead of a silent demotion.
func validateStarterTasks(tasks []StarterTask) error {
	var setupTasks []string
	for _, task := range tasks {
		seenModes := make(map[ProjectConnectionMode]struct{}, len(task.ConnectionModes))
		if len(task.ConnectionModes) > 2 {
			return fmt.Errorf("%w: starter task has too many connection modes", ErrInvalidStarterTasks)
		}
		for _, rawMode := range task.ConnectionModes {
			mode := ProjectConnectionMode(strings.ToLower(strings.TrimSpace(string(rawMode))))
			if mode != ProjectConnectionNewProject && mode != ProjectConnectionExistingProject {
				return fmt.Errorf("%w: starter task has an unsupported connection mode", ErrInvalidStarterTasks)
			}
			if _, duplicate := seenModes[mode]; duplicate {
				return fmt.Errorf("%w: starter task repeats a connection mode", ErrInvalidStarterTasks)
			}
			seenModes[mode] = struct{}{}
		}
		if !task.Setup {
			continue
		}
		desc := strings.TrimSpace(task.Description)
		if desc == "" {
			desc = "(no description)"
		}
		setupTasks = append(setupTasks, fmt.Sprintf("%q", desc))
	}
	if len(setupTasks) > 1 {
		return fmt.Errorf("%w: at most one starter task may set setup: true, got %d (%s)", ErrInvalidStarterTasks, len(setupTasks), strings.Join(setupTasks, ", "))
	}
	return nil
}

// Template describes one instantiable folder skeleton (or, when HasSkeleton is
// false, a metadata-only template that contributes name/behavior/tasks/tools
// but creates no project folder).
type Template struct {
	// Capture retired declarations before the active catalogs discard them.
	retiredFiling bool
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Description   string   `json:"description,omitempty"`
	Tags          []string `json:"tags,omitempty"`
	// Revision is the SHA-256 of the exact manifest bytes read under the
	// template-library lock. Policy/variant saves bind to it so an unrelated
	// concurrent edit cannot be overwritten.
	Revision string `json:"revision,omitempty"`
	// Icon is an optional emoji glyph shown on the create-modal picker card.
	Icon string `json:"icon,omitempty"`
	// Tagline is a one-line summary shown on the compact create-modal picker
	// card. Falls back to Description (truncated) when absent.
	Tagline string `json:"tagline,omitempty"`
	// Addons are short recommended-addon labels (e.g. "Citations skill") shown
	// as chips in the create-modal briefing panel's "deploys" readout.
	Addons []string `json:"addons,omitempty"`
	// BehaviorProfile is the workspace behavior profile (workspace_preset) a
	// workspace created from this template defaults to. Always normalized to one
	// of ValidBehaviorProfiles.
	BehaviorProfile string `json:"behavior_profile,omitempty"`
	// StarterTasks are example tasks seeded into a new workspace.
	StarterTasks []StarterTask `json:"starter_tasks,omitempty"`
	// Goal is the optional default workspace goal. Creating a workspace from
	// this template sets Workspace.Mission to it unless the caller supplied
	// its own goal.
	Goal string `json:"goal,omitempty"`
	// ProjectEntry is the optional scaffolded file Ori can offer to open after
	// an explicit Create Workspace action. It is validated data only.
	ProjectEntry *ProjectEntry `json:"project_entry,omitempty"`
	// ProjectConnection is the optional normalized create/attach contract.
	// Invalid declarations remain nil and block trusted plugin creation.
	ProjectConnection      *ProjectConnectionDeclaration `json:"project_connection,omitempty"`
	ProjectConnectionError string                        `json:"project_connection_error,omitempty"`
	// Inputs is the optional set of typed values this blueprint asks for at
	// creation time and writes into the scaffold files it declared. Like the
	// other declarations it is inert data, and an unusable one yields nil plus
	// InputsError rather than a scaffold that still carries the author's tokens.
	Inputs      *InputsDeclaration `json:"inputs,omitempty"`
	InputsError string             `json:"inputs_error,omitempty"`
	// Builtin marks a template shipped with the app: read-only in the authoring
	// UI and grouped as a built-in in the create-modal picker.
	Builtin bool `json:"builtin"`
	// Retired marks a built-in template that no longer appears in any listing
	// (create-modal picker, /templates, plugin-blueprint merge) but still
	// resolves by ID for backward compatibility with existing workspaces.
	Retired bool `json:"retired,omitempty"`
	// PluginOwner identifies an enabled trusted installed-plugin blueprint.
	// It is inert provenance and is nil for built-in/user templates.
	PluginOwner *workspace.PluginTemplateOwner `json:"plugin_owner,omitempty"`
	// ProgramHomeOwner identifies a plugin-level independent Home contribution.
	// It is mutually exclusive with PluginOwner and carries no project blueprint
	// or skeleton authority.
	ProgramHomeOwner *workspace.AssistantProgramHomeOwner `json:"program_home_owner,omitempty"`
	// ProgramHomeWords is that Home declaration's project-card words snapshot
	// (PRD #792 FR9), written once into a Home created from this template.
	// Host-only: never serialized, so template digests and listings are
	// unchanged.
	ProgramHomeWords *workspace.ProjectCardWords `json:"-"`
	// BuiltinVersion is the shipped revision of a built-in's manifest. When the
	// embedded version exceeds the on-disk copy, EnsureLibrary refreshes the
	// built-in's template.json so metadata changes (rosters, tags, …) reach
	// existing installs. Zero/absent for user templates.
	BuiltinVersion int `json:"builtin_version,omitempty"`
	// HasSkeleton reports whether the template has instantiable files beyond
	// template.json. A metadata-only template (false) creates no project folder.
	// A template's `dashboard/` folder does not count: it is installed into the
	// workspace's sidecar rather than scaffolded as project content.
	HasSkeleton bool `json:"has_skeleton"`
	// HasDashboard reports whether the template ships a custom workspace
	// dashboard (`<template>/dashboard/index.html`), copied into the new
	// workspace's `.ori/dashboard/` at creation.
	HasDashboard bool `json:"has_dashboard"`
	// Path is the template folder's absolute path on disk.
	Path string `json:"-"`
	// Onboarding is the verbatim legacy `onboarding` block from template.json,
	// if any. The intake engine that executed it has been removed: the bytes are
	// carried only so warnings can flag the block and the authoring save path
	// can strip it. Never parsed or executed. Excluded from API JSON.
	Onboarding json.RawMessage `json:"-"`
	// Tools are the default skills/MCP servers/plugins a workspace created from
	// this template binds (apply-if-present). Names only — bound in the
	// workspace-creation layer, not here.
	Tools ToolDefaults `json:"tools"`
	// BundledSkills are declared tools.skills entries supplied by this template's
	// skills/<name>/SKILL.md. Text stays server-side until trust review.
	BundledSkills      []BundledSkill `json:"bundled_skills,omitempty"`
	BundledSkillsError string         `json:"bundled_skills_error,omitempty"`
	// Agents is the ordered set of reusable agents a workspace attaches from
	// this template. The first becomes that workspace's primary routing agent;
	// the rest are workspace specialists. Carried as data only; global agent
	// definitions and workspace attachments are resolved in creation (see AgentSpec).
	Agents []AgentSpec `json:"agents,omitempty"`
	// Warnings are non-fatal authoring problems computed at load time (legacy
	// onboarding block, missing agent roster). They surface through the list
	// API so the /templates UI can flag them; they never block loading or
	// instantiation.
	Warnings []string `json:"warnings,omitempty"`
	// CapabilityRequirements are the abstract capabilities (e.g. "calendar")
	// this template needs. Carried as data only, same as Tools/Agents — the
	// workspace-creation layer resolves them against connected MCP servers.
	CapabilityRequirements []CapabilityRequirement `json:"capability_requirements,omitempty"`
	// DirectoryRequirements are the local folders this template asks the user to
	// select during guided setup. Data only: nothing is expanded, resolved, or
	// created here — see setup_requirements.go.
	DirectoryRequirements []DirectoryRequirement `json:"directory_requirements,omitempty"`
	// AutomationRecipes are the watchers/daily runs to install once the matching
	// directory requirement has been confirmed. Inert until setup completes.
	AutomationRecipes []AutomationRecipe `json:"automation_recipes,omitempty"`
	// IntakeRequirements declare material the user may provide and the already
	// declared skill that interprets it. Invalid declarations fail closed.
	IntakeRequirements      []IntakeRequirement `json:"intake_requirements,omitempty"`
	IntakeRequirementsError string              `json:"intake_requirements_error,omitempty"`
	// RuntimeRequirements is the optional, versioned operating-mode/runtime
	// contract this blueprint declares. It contains inert labels, stable keys,
	// references, and compiled adapter IDs only. An unusable declaration yields
	// nil plus RuntimeRequirementsError so creation can fail closed.
	RuntimeRequirements *RuntimeRequirementsContract `json:"runtime_requirements,omitempty"`
	// RuntimeRequirementsError is the actionable diagnostic for a declared
	// runtime contract that could not be understood or safely resolved.
	RuntimeRequirementsError string `json:"runtime_requirements_error,omitempty"`
	// SetupWizard is the optional ordered setup flow a workspace created from
	// this template runs after creation. Normalized and fully validated, or nil
	// — a declaration that could not be understood yields nil plus
	// SetupWizardError rather than a partially interpreted wizard.
	SetupWizard *SetupWizard `json:"setup_wizard,omitempty"`
	// SetupQuestID references a pre-workspace quest owned by this template's
	// plugin, or by the host catalog for a built-in template. It grants no
	// authority and is resolved only from installed or compiled data.
	SetupQuestID string `json:"setup_quest,omitempty"`
	// UserSetupQuest is one strict inert declaration attached to a user-owned
	// template. Its identity is host-generated and it never fabricates plugin
	// provenance. Invalid declarations remain isolated behind the diagnostic.
	UserSetupQuest            *UserSetupQuest           `json:"user_setup_quest,omitempty"`
	UserSetupQuestError       string                    `json:"user_setup_quest_error,omitempty"`
	UserSetupQuestEligibility UserSetupQuestEligibility `json:"user_setup_quest_eligibility"`
	UserSetupQuestRevision    string                    `json:"user_setup_quest_revision"`
	// SetupWizardError is the actionable diagnostic for an invalid
	// `setup_wizard` declaration. Unlike Warnings, it is not cosmetic: a
	// template carrying one offers no setup wizard and cannot create a
	// workspace, because "some of the setup ran" is the one outcome a
	// half-understood flow must never produce.
	SetupWizardError string `json:"setup_wizard_error,omitempty"`
	// AssistantProgram is the optional generic, inert assistant-station
	// declaration. Invalid declarations remain nil and set AssistantProgramError
	// so trusted plugin blueprint creation fails closed.
	AssistantProgram      *workspace.AssistantProgramDeclaration `json:"assistant_program,omitempty"`
	AssistantProgramError string                                 `json:"assistant_program_error,omitempty"`
	// AssistantProject is the split project-owned team and exact external Home
	// reference. It is mutually exclusive with the combined AssistantProgram.
	AssistantProject      *AssistantProjectDeclaration `json:"assistant_project,omitempty"`
	AssistantProjectError string                       `json:"assistant_project_error,omitempty"`
	// ResolvedAssistantHome is host-derived for one reviewed split creation and
	// is never decoded from or serialized as blueprint authority.
	ResolvedAssistantHome *workspace.AssistantProgramDeclaration `json:"-"`
	// GroupRequirement controls standalone versus exact Assistant Program Home
	// placement. StandaloneComposition is the trusted fixed transformation a
	// program-bearing source provides for a Home-free variant.
	GroupRequirement           *GroupRequirement      `json:"group_requirement,omitempty"`
	GroupRequirementError      string                 `json:"group_requirement_error,omitempty"`
	StandaloneComposition      *StandaloneComposition `json:"standalone_composition,omitempty"`
	StandaloneCompositionError string                 `json:"standalone_composition_error,omitempty"`
	// TemplateVariant identifies a user-owned manifest-only overlay over an
	// exact trusted plugin blueprint. It never confers PluginOwner authority.
	TemplateVariant      *TemplateVariant   `json:"template_variant,omitempty"`
	TemplateVariantError string             `json:"template_variant_error,omitempty"`
	VariantRevision      string             `json:"variant_revision,omitempty"`
	VariantSourceState   VariantSourceState `json:"variant_source_state,omitempty"`
	// Capabilities are the built-in Workspace Capabilities a workspace created
	// from this template has installed (FR-31, FR-32).
	//
	// Deliberately separate from every neighbouring field:
	//
	//   - CapabilityRequirements maps abstract connector operations onto MCP
	//     tools. Same word, unrelated concept — one describes what a connector
	//     must be able to do, this one names a feature of Ori itself.
	//   - Tools binds skills, MCP servers, and plugins the user connects.
	//     Capabilities are compiled into Ori and carry an install lifecycle
	//     those do not.
	//
	// An entry is a reference to compiled behavior and nothing more: an ID and
	// an optional source label. There is no path, command, URL, or module here,
	// so a manifest can select a capability but never supply one (FR-14).
	Capabilities []CapabilityInstall `json:"capabilities,omitempty"`
}

// CapabilityInstall declares that a workspace created from this template has a
// built-in capability installed.
type CapabilityInstall struct {
	// ID is the capability identifier, e.g. "file-janitor". It is a lookup key
	// into the compiled registry; an unknown ID is rejected at load time rather
	// than creating a workspace whose capability resolves to nothing.
	ID string `json:"id"`
	// Source records which flow to attribute the install to. Defaults to the
	// blueprint source when empty.
	Source string `json:"source,omitempty"`
}

// HasRuntimeRequirements reports whether the template declares a usable
// runtime contract. A malformed declaration is not treated as absent; callers
// must also check HasInvalidRuntimeRequirements and refuse creation.
func (t Template) HasRuntimeRequirements() bool {
	return t.RuntimeRequirements != nil && t.RuntimeRequirements.StructurallyValid()
}

// HasInvalidRuntimeRequirements reports whether a runtime_requirements block
// was present but could not be honored in full.
func (t Template) HasInvalidRuntimeRequirements() bool {
	return strings.TrimSpace(t.RuntimeRequirementsError) != ""
}

func (t Template) HasProjectConnection() bool {
	return t.ProjectConnection != nil
}

func (t Template) HasInvalidProjectConnection() bool {
	return strings.TrimSpace(t.ProjectConnectionError) != ""
}

// HasSetupWizard reports whether the template declares a usable setup wizard.
func (t Template) HasSetupWizard() bool {
	return !t.SetupWizard.IsEmpty()
}

// HasInvalidSetupWizard reports whether the template declares a `setup_wizard`
// block that could not be understood. Workspace creation refuses such a
// template: the author asked for setup steps, and Ori cannot honor them.
func (t Template) HasInvalidSetupWizard() bool {
	return strings.TrimSpace(t.SetupWizardError) != ""
}

// HasInvalidIntakeRequirements reports a declared intake_requirements block
// that could not be understood or resolved against this manifest.
func (t Template) HasInvalidIntakeRequirements() bool {
	return strings.TrimSpace(t.IntakeRequirementsError) != ""
}

func (t Template) HasInvalidBundledSkills() bool {
	return strings.TrimSpace(t.BundledSkillsError) != ""
}

// HasAssistantProgram reports whether the template carries a usable declaration.
func (t Template) HasAssistantProgram() bool {
	return t.AssistantProgram != nil
}

// HasAssistantProject reports a split project-owned team contribution. It is
// separate from HasAssistantProgram because it grants no Home authority.
func (t Template) HasAssistantProject() bool {
	return t.AssistantProject != nil
}

// HasInvalidAssistantProgram reports a declared block that failed closed.
func (t Template) HasInvalidAssistantProgram() bool {
	return strings.TrimSpace(t.AssistantProgramError) != ""
}

func (t Template) HasInvalidAssistantProject() bool {
	return strings.TrimSpace(t.AssistantProjectError) != ""
}

// AssistantProgramTarget identifies the Home program expected by either a
// legacy combined declaration or a split project-owned declaration. Callers
// still decide whether the referenced provider is installed and available.
func (t Template) AssistantProgramTarget() (string, int, bool) {
	if t.AssistantProgram != nil && !t.HasInvalidAssistantProgram() && t.AssistantProject == nil {
		return t.AssistantProgram.ID, t.AssistantProgram.SchemaVersion, true
	}
	if t.AssistantProject != nil && !t.HasInvalidAssistantProject() && t.AssistantProgram == nil {
		return t.AssistantProject.Home.ProgramID, t.AssistantProject.Home.HomeSchemaVersion, true
	}
	return "", 0, false
}

func (t Template) HasGroupRequirement() bool { return t.GroupRequirement != nil }

func (t Template) HasInvalidGroupRequirement() bool {
	return strings.TrimSpace(t.GroupRequirementError) != ""
}

func (t Template) HasInvalidStandaloneComposition() bool {
	return strings.TrimSpace(t.StandaloneCompositionError) != ""
}

func (t Template) IsVariant() bool { return t.TemplateVariant != nil }

func (t Template) HasInvalidVariant() bool {
	return strings.TrimSpace(t.TemplateVariantError) != ""
}

// HasOnboarding reports whether the template still carries a legacy intake-era
// onboarding block (detection only — the block is ignored at runtime and
// stripped on the next authoring save).
func (t Template) HasOnboarding() bool {
	s := bytes.TrimSpace(t.Onboarding)
	return len(s) > 0 && !bytes.Equal(s, []byte("null"))
}

// HasAgents reports whether the template declares at least one agent to seed.
func (t Template) HasAgents() bool {
	return len(t.Agents) > 0
}

// manifest is the on-disk shape of template.json. Unknown fields are ignored
// by design. Display fields (name/description/tags) are metadata only; a
// legacy `onboarding` block is preserved verbatim as raw JSON purely for
// warning detection and strip-on-save — never interpreted, so the file-copy
// engine stays domain-blind.
type manifest struct {
	revision          string
	Name              string          `json:"name"`
	Description       string          `json:"description"`
	Tags              []string        `json:"tags,omitempty"`
	Icon              string          `json:"icon,omitempty"`
	Tagline           string          `json:"tagline,omitempty"`
	Addons            []string        `json:"addons,omitempty"`
	BehaviorProfile   string          `json:"behavior_profile,omitempty"`
	StarterTasks      []StarterTask   `json:"starter_tasks,omitempty"`
	Goal              string          `json:"goal,omitempty"`
	ProjectEntry      json.RawMessage `json:"project_entry,omitempty"`
	ProjectConnection json.RawMessage `json:"project_connection,omitempty"`
	// Inputs is held raw for the same fail-closed isolation as the wizard: one
	// malformed field must fail only the inputs block, not erase the
	// blueprint's identity, files, tasks, and agents along with it.
	Inputs                 json.RawMessage         `json:"inputs,omitempty"`
	Builtin                bool                    `json:"builtin,omitempty"`
	Retired                bool                    `json:"retired,omitempty"`
	BuiltinVersion         int                     `json:"builtin_version,omitempty"`
	Onboarding             json.RawMessage         `json:"onboarding,omitempty"`
	Tools                  *ToolDefaults           `json:"tools,omitempty"`
	Agents                 []AgentSpec             `json:"agents,omitempty"`
	CapabilityRequirements []CapabilityRequirement `json:"capability_requirements,omitempty"`
	Capabilities           []CapabilityInstall     `json:"capabilities,omitempty"`
	DirectoryRequirements  []DirectoryRequirement  `json:"directory_requirements,omitempty"`
	AutomationRecipes      []AutomationRecipe      `json:"automation_recipes,omitempty"`
	// IntakeRequirements is isolated so one malformed block leaves the
	// blueprint visible with a diagnostic while creation remains blocked.
	IntakeRequirements json.RawMessage `json:"intake_requirements,omitempty"`
	// RuntimeRequirements is raw for the same fail-closed isolation as the
	// setup wizard below: one malformed runtime block must not erase unrelated
	// blueprint identity, files, tasks, or agents.
	RuntimeRequirements json.RawMessage `json:"runtime_requirements,omitempty"`
	// SetupWizard is held raw so a malformed wizard fails only the wizard: were
	// it typed here, one bad step would fail the whole manifest decode and the
	// template would silently lose its name, tasks, and agents too.
	SetupWizard    json.RawMessage `json:"setup_wizard,omitempty"`
	SetupQuestID   string          `json:"setup_quest,omitempty"`
	UserSetupQuest json.RawMessage `json:"user_setup_quest,omitempty"`
	// AssistantProgram uses the same isolated, fail-closed decode. Unknown fields
	// inside the versioned block are rejected even though ordinary top-level
	// template metadata remains forward-compatible.
	AssistantProgram      json.RawMessage `json:"assistant_program,omitempty"`
	AssistantProject      json.RawMessage `json:"assistant_project,omitempty"`
	GroupRequirement      json.RawMessage `json:"group_requirement,omitempty"`
	StandaloneComposition json.RawMessage `json:"standalone_composition,omitempty"`
	TemplateVariant       json.RawMessage `json:"template_variant,omitempty"`
}

// readManifest loads template.json from dir. A missing or malformed manifest
// is not an error — the template simply falls back to folder-name display.
// dir is either a library template folder or a folder the caller (an
// admin-facing, local-first tool) explicitly chose via LoadFolder; the
// filename is always the fixed ManifestFileName constant.
func readManifest(dir string) manifest {
	data, err := os.ReadFile(filepath.Join(dir, ManifestFileName)) // #nosec G304 -- dir is a library/template folder resolved by the caller; filename is the fixed ManifestFileName constant
	if err != nil {
		return manifest{}
	}
	var m manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return manifest{}
	}
	digest := sha256.Sum256(data)
	m.revision = hex.EncodeToString(digest[:])
	return m
}

// newTemplate builds a Template for the folder at path, applying manifest
// display overrides when present.
func newTemplate(path string) Template {
	return newTemplateWithManifest(path, readManifest(filepath.Clean(path)), defaultRuntimeCatalog())
}

func newTemplateWithManifest(path string, m manifest, catalog RuntimeCatalog) Template {
	t := Template{
		ID:       filepath.Base(filepath.Clean(path)),
		Path:     filepath.Clean(path),
		Revision: m.revision,
	}
	declared := Template{Capabilities: m.Capabilities}
	var wizard SetupWizard
	if len(m.SetupWizard) != 0 && json.Unmarshal(m.SetupWizard, &wizard) == nil {
		declared.SetupWizard = &wizard
	}
	t.retiredFiling = declared.UsesFiling()
	t.Name = strings.TrimSpace(m.Name)
	if t.Name == "" {
		t.Name = t.ID
	}
	t.Description = strings.TrimSpace(m.Description)
	t.Tags = workspace.NormalizeWorkspaceTags(m.Tags)
	t.Icon = strings.TrimSpace(m.Icon)
	t.Tagline = strings.TrimSpace(m.Tagline)
	t.Addons = normalizeAddons(m.Addons)
	t.BehaviorProfile = NormalizeBehaviorProfile(m.BehaviorProfile)
	t.StarterTasks = normalizeStarterTasks(m.StarterTasks)
	t.Goal = strings.TrimSpace(m.Goal)
	t.Builtin = m.Builtin || IsBuiltinStarterID(t.ID)
	t.Retired = m.Retired
	t.BuiltinVersion = m.BuiltinVersion
	t.HasSkeleton = hasSkeletonFiles(t.Path)
	t.HasDashboard = HasDashboard(t.Path)
	t.Onboarding = m.Onboarding
	projectEntry, projectEntryErr := normalizeManifestProjectEntry(t.Path, m.ProjectEntry)
	t.ProjectEntry = projectEntry
	projectConnection, projectConnectionErr := normalizeProjectConnection(m.ProjectConnection)
	if projectConnectionErr == nil {
		projectConnectionErr = normalizeStarterTaskConnectionModes(t.StarterTasks, projectConnection)
	}
	t.ProjectConnection = projectConnection
	if projectConnectionErr != nil {
		t.ProjectConnection = nil
		t.ProjectConnectionError = projectConnectionErr.Error()
	}
	inputs, inputsErr := normalizeInputs(m.Inputs, t.Path)
	t.Inputs = inputs
	if inputsErr != nil {
		t.Inputs = nil
		t.InputsError = inputsErr.Error()
	}
	if m.Tools != nil {
		t.Tools = normalizeToolDefaults(*m.Tools)
	}
	bundledSkills, bundledSkillsErr := loadBundledSkills(t.Path, t.Tools.Skills)
	t.BundledSkills = bundledSkills
	if bundledSkillsErr != nil {
		t.BundledSkills = nil
		t.BundledSkillsError = bundledSkillsErr.Error()
	}
	t.Agents = normalizeAgentSpecs(m.Agents)
	t.CapabilityRequirements = normalizeCapabilityRequirements(m.CapabilityRequirements)
	capabilities, capabilityWarnings := normalizeCapabilityInstallsWithCatalog(m.Capabilities, catalog)
	t.Capabilities = capabilities
	t.DirectoryRequirements = normalizeDirectoryRequirements(m.DirectoryRequirements)
	t.AutomationRecipes = normalizeAutomationRecipes(m.AutomationRecipes, t.DirectoryRequirements)
	intakeRequirements, intakeRequirementsErr := blueprintintake.ParseRequirements(m.IntakeRequirements, t.Tools.Skills, t.DirectoryRequirements)
	t.IntakeRequirements = intakeRequirements
	if intakeRequirementsErr != nil {
		t.IntakeRequirements = nil
		t.IntakeRequirementsError = intakeRequirementsErr.Error()
	} else if inputsErr == nil {
		if err := ValidateURLInputIntakes(t.Inputs, intakeRequirements); err != nil {
			t.Inputs = nil
			t.InputsError = err.Error()
		}
	}
	runtimeRequirements, runtimeRequirementsErr := normalizeRuntimeRequirementsWithCatalog(m.RuntimeRequirements, catalog)
	if runtimeRequirementsErr == nil {
		runtimeRequirementsErr = validateRuntimeStarterTaskReferences(t.StarterTasks, runtimeRequirements)
	}
	t.RuntimeRequirements = runtimeRequirements
	if runtimeRequirementsErr != nil {
		// All-or-nothing applies to cross-references too. A valid declaration
		// paired with an undeclared runtime task key is not a usable contract.
		t.RuntimeRequirements = nil
	}
	// The wizard is resolved last: its steps may only reference requirements
	// this same manifest declares, so every other declaration must be
	// normalized first.
	setupWizard, setupWizardErr := normalizeSetupWizard(m.SetupWizard, templateSetupWizardScope(t.DirectoryRequirements, t.AutomationRecipes, t.CapabilityRequirements, t.Tools.Plugins, t.IntakeRequirements, t.RuntimeRequirements))
	t.SetupWizard = setupWizard
	t.SetupQuestID = strings.TrimSpace(m.SetupQuestID)
	assistantProgram, assistantProgramErr := normalizeAssistantProgram(m.AssistantProgram)
	assistantProject, assistantProjectErr := normalizeAssistantProject(m.AssistantProject)
	if assistantProgram != nil && assistantProject != nil {
		assistantProjectErr = fmt.Errorf("%w: assistant_program and assistant_project are mutually exclusive", ErrInvalidAssistantProgram)
		assistantProgramErr = assistantProjectErr
	}
	t.AssistantProgram = assistantProgram
	t.AssistantProject = assistantProject
	if assistantProgramErr != nil {
		t.AssistantProgramError = assistantProgramErr.Error()
	}
	if assistantProjectErr != nil {
		t.AssistantProjectError = assistantProjectErr.Error()
	}
	standaloneComposition, standaloneCompositionErr := normalizeStandaloneComposition(
		m.StandaloneComposition, assistantProgram, assistantProject, projectConnection, t.Agents, runtimeRequirements,
	)
	t.StandaloneComposition = standaloneComposition
	if standaloneCompositionErr != nil {
		t.StandaloneCompositionError = standaloneCompositionErr.Error()
	}
	groupRequirement, groupRequirementErr := normalizeGroupRequirement(m.GroupRequirement)
	if groupRequirementErr == nil {
		groupRequirementErr = validateGroupComposition(groupRequirement, standaloneComposition, assistantProgram, assistantProject)
	}
	if assistantProjectErr == nil && assistantProject.IsResource() {
		if err := validateResourceWorkspaceTemplate(m, groupRequirement); err != nil {
			t.AssistantProject = nil
			t.AssistantProjectError = err.Error()
		}
	}
	t.GroupRequirement = groupRequirement
	if groupRequirementErr != nil {
		t.GroupRequirement = nil
		t.GroupRequirementError = groupRequirementErr.Error()
	}
	templateVariant, templateVariantErr := normalizeTemplateVariant(m.TemplateVariant)
	if templateVariantErr == nil && templateVariant != nil {
		templateVariantErr = validateTemplateVariantEnvelope(t.Path)
	}
	if templateVariantErr == nil && templateVariant != nil {
		t.TemplateVariant = templateVariant
		t.VariantRevision = TemplateVariantRevision(templateVariant)
		t.Name = templateVariant.Overrides.Name
		t.Description = templateVariant.Overrides.Description
		t.Icon = templateVariant.Overrides.Icon
		t.GroupRequirement = CloneGroupRequirement(templateVariant.Overrides.GroupRequirement)
		t.GroupRequirementError = ""
		t.Builtin = false
		t.SetupQuestID = ""
		t.UserSetupQuest = nil
		t.PluginOwner = nil
	} else if templateVariantErr != nil {
		t.TemplateVariantError = templateVariantErr.Error()
	}
	t.UserSetupQuestEligibility = EvaluateUserSetupQuestEligibility(t)
	userSetupQuest, userSetupQuestErr := normalizeUserSetupQuest(m.UserSetupQuest, t)
	if userSetupQuestErr == nil {
		t.UserSetupQuest = userSetupQuest
		t.UserSetupQuestRevision = UserSetupQuestRevision(userSetupQuest)
	} else {
		t.UserSetupQuestError = userSetupQuestErr.Error()
		t.UserSetupQuestRevision = digestUserQuestBytes(append([]byte("user_setup_quest:invalid:v1:"), bytes.TrimSpace(m.UserSetupQuest)...))
	}
	if t.TemplateVariant == nil && t.TemplateVariantError == "" {
		t.Warnings = append(manifestWarnings(m, t.Agents, t.AssistantProgram != nil || t.AssistantProject != nil), capabilityWarnings...)
	} else {
		t.Warnings = append(t.Warnings, capabilityWarnings...)
	}
	if projectEntryErr != nil {
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json project_entry is ignored: %v", projectEntryErr))
	}
	if projectConnectionErr != nil {
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json project_connection is unusable and blocks workspace creation: %v", projectConnectionErr))
	}
	if inputsErr != nil {
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json inputs is unusable and blocks workspace creation: %v", inputsErr))
	}
	if runtimeRequirementsErr != nil {
		t.RuntimeRequirementsError = runtimeRequirementsErr.Error()
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json runtime_requirements is unusable and blocks workspace creation: %v", runtimeRequirementsErr))
	}
	if setupWizardErr != nil {
		t.SetupWizardError = setupWizardErr.Error()
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json setup_wizard is unusable and blocks workspace creation: %v", setupWizardErr))
	}
	if intakeRequirementsErr != nil {
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json intake_requirements is unusable and blocks workspace creation: %v", intakeRequirementsErr))
	}
	if bundledSkillsErr != nil {
		t.Warnings = append(t.Warnings, fmt.Sprintf("bundled skills are unusable and block workspace creation: %v", bundledSkillsErr))
	}
	if assistantProgramErr != nil {
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json assistant_program is unusable and blocks workspace creation: %v", assistantProgramErr))
	}
	if assistantProjectErr != nil {
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json assistant_project is unusable and blocks workspace creation: %v", assistantProjectErr))
	}
	if standaloneCompositionErr != nil {
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json standalone_composition is unusable and blocks standalone creation: %v", standaloneCompositionErr))
	}
	if groupRequirementErr != nil {
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json group_requirement is unusable and blocks workspace creation: %v", groupRequirementErr))
	}
	if templateVariantErr != nil {
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json template_variant is unusable and blocks workspace creation: %v", templateVariantErr))
	}
	if userSetupQuestErr != nil {
		t.Warnings = append(t.Warnings, fmt.Sprintf("template.json user_setup_quest is unusable and cannot be launched: %v", userSetupQuestErr))
	}
	return t
}

// manifestWarnings reports non-fatal authoring problems for a loaded template:
// a legacy intake-era `onboarding` block (ignored at runtime, stripped on the
// next authoring save) and a missing roster contract. Ordinary templates
// declare agents; assistant-program templates declare their shared roster in
// that program instead. Workspace creation falls back to auto-creating a
// "<Workspace Name> Manager" entry agent only when neither contract exists.
func manifestWarnings(m manifest, agents []AgentSpec, hasAssistantProgram bool) []string {
	var warnings []string
	if s := bytes.TrimSpace(m.Onboarding); len(s) > 0 && !bytes.Equal(s, []byte("null")) {
		warnings = append(warnings, `template.json contains a legacy "onboarding" block; it is ignored and will be removed the next time the template is saved`)
	}
	if len(agents) == 0 && !hasAssistantProgram {
		warnings = append(warnings, "template declares no agents; add a roster (the first agent is the entry agent) — until then, workspaces created from it get an auto-created manager agent")
	}
	return warnings
}

// normalizeStarterTasks trims each task and drops any without a description.
// The setup flag survives normalization, but only on the first flagged task —
// later flags from a hand-edited manifest are demoted so loading never fails
// and downstream seeding sees at most one setup task.
func normalizeStarterTasks(tasks []StarterTask) []StarterTask {
	if len(tasks) == 0 {
		return nil
	}
	out := make([]StarterTask, 0, len(tasks))
	haveSetup := false
	for _, task := range tasks {
		desc := strings.TrimSpace(task.Description)
		if desc == "" {
			continue
		}
		setup := task.Setup && !haveSetup
		haveSetup = haveSetup || setup
		out = append(out, StarterTask{
			Description:     desc,
			Details:         strings.TrimSpace(task.Details),
			Setup:           setup,
			Requires:        normalizeOperationNames(task.Requires),
			FileFallbackFor: normalizeOperationNames(task.FileFallbackFor),
			ConnectionModes: append([]ProjectConnectionMode(nil), task.ConnectionModes...),
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// normalizeAddons trims each recommended-addon label and drops empties.
func normalizeAddons(addons []string) []string {
	if len(addons) == 0 {
		return nil
	}
	out := make([]string, 0, len(addons))
	for _, addon := range addons {
		addon = strings.TrimSpace(addon)
		if addon == "" {
			continue
		}
		out = append(out, addon)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// hasSkeletonFiles reports whether dir holds any instantiable entry beyond the
// manifest (template.json). A metadata-only template contains just the
// manifest. A read error is treated as "no skeleton" so the template still
// lists as metadata-only rather than failing.
func hasSkeletonFiles(dir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if entry.Name() == ManifestFileName {
			continue
		}
		// The dashboard is installed into the workspace folder's .ori sidecar,
		// not scaffolded as project content. A template carrying only a
		// dashboard is still metadata-only, and must not start creating an
		// otherwise empty project folder.
		if (entry.Name() == DashboardDirName || entry.Name() == "skills") && entry.IsDir() {
			continue
		}
		return true
	}
	return false
}

// ListLibrary returns the templates in the library directory: every immediate
// subfolder is one template, identified by its folder name. Hidden folders
// (dot-prefixed) are skipped. A missing library directory yields an empty
// list, not an error, so a fresh install works before anything is authored.
func ListLibrary(dir string) ([]Template, error) {
	return ListLibraryWithCatalog(dir, defaultRuntimeCatalog())
}

func ListLibraryWithCatalog(dir string, catalog RuntimeCatalog) ([]Template, error) {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return nil, nil
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("failed to read templates directory %s: %w", dir, err)
	}

	templates := make([]Template, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		path := filepath.Join(dir, entry.Name())
		tmpl := newTemplateWithManifest(path, readManifest(path), catalog)
		if tmpl.Retired || tmpl.UsesFiling() {
			continue
		}
		templates = append(templates, tmpl)
	}

	sort.Slice(templates, func(i, j int) bool { return templates[i].ID < templates[j].ID })
	return templates, nil
}

// UsesFiling also recognizes saved copies under other names, including older
// starter manifests that predate installed capability records.
func (t Template) UsesFiling() bool {
	if t.retiredFiling {
		return true
	}
	switch workspace.NormalizeCapabilityID(t.ID) {
	case workspace.CapabilityFileJanitor, "downloads-janitor":
		return true
	}
	for _, c := range t.Capabilities {
		switch workspace.NormalizeCapabilityID(c.ID) {
		case workspace.CapabilityFileJanitor, "downloads-janitor":
			return true
		}
	}
	if t.SetupWizard != nil {
		for _, step := range t.SetupWizard.Steps {
			if step.RetiredAdapter() {
				return true
			}
		}
	}
	return false
}

// FindLibraryTemplate resolves a template ID against the library directory.
func FindLibraryTemplate(dir, id string) (Template, error) {
	return FindLibraryTemplateWithCatalog(dir, id, defaultRuntimeCatalog())
}

func FindLibraryTemplateWithCatalog(dir, id string, catalog RuntimeCatalog) (Template, error) {
	id = strings.TrimSpace(id)
	if id == "" || id != filepath.Base(id) || strings.HasPrefix(id, ".") {
		return Template{}, fmt.Errorf("%w: %q", ErrTemplateNotFound, id)
	}

	path := filepath.Join(dir, id)
	info, err := os.Stat(path)
	if err != nil || !info.IsDir() {
		return Template{}, fmt.Errorf("%w: %q", ErrTemplateNotFound, id)
	}
	return newTemplateWithManifest(path, readManifest(path), catalog), nil
}

// LoadFolder treats an arbitrary folder on disk as a template (the
// "Choose folder…" escape hatch). It is handled identically to a library
// template — including the optional manifest — but is not part of the library.
func LoadFolder(path string) (Template, error) {
	return LoadFolderWithCatalog(path, defaultRuntimeCatalog())
}

func LoadFolderWithCatalog(path string, catalog RuntimeCatalog) (Template, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return Template{}, fmt.Errorf("%w: empty path", ErrTemplateNotFound)
	}

	abs, err := filepath.Abs(path)
	if err != nil {
		return Template{}, fmt.Errorf("%w: %q", ErrTemplateNotFound, path)
	}
	info, err := os.Stat(abs)
	if err != nil || !info.IsDir() {
		return Template{}, fmt.Errorf("%w: %q is not a folder", ErrTemplateNotFound, path)
	}
	return newTemplateWithManifest(abs, readManifest(abs), catalog), nil
}
