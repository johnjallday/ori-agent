package sessionhttp

import (
	"context"
	"fmt"
	"strings"

	"github.com/johnjallday/ori-agent/internal/agentappearance"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspaceroles"
)

// createdAgent is a roster entry the seeder newly created (not reused), carried
// so the post-persist pass can bind its per-agent tools. Reused agents are
// omitted — their existing tools are left untouched (PRD FR13/FR14).
type createdAgent struct {
	Name  string
	Tools projecttemplates.ToolDefaults
}

// seedAgentsResult is the outcome of seeding a template's agent roster.
type seedAgentsResult struct {
	Created  []createdAgent
	Warnings []string
	// ReuseNotices carries an informational message for each roster entry that
	// matched an existing global agent by name and was attached as-is (its saved
	// prompt/model/tools win over the template's). Surfaced to the user so the
	// name-match reuse is visible rather than silent (PRD FR7).
	ReuseNotices []string
	EntrySet     bool
	// OwnedNames lists every agent definition this request actually brought into
	// existence, in creation order. It is deliberately narrower than Created —
	// which only carries entries that also need tool binding — because rollback
	// must delete exactly what the request made and nothing else. An agent that
	// already existed is reused, not owned, and deleting it would destroy the
	// user's own definition.
	//
	// An agent ASSIGNED to a role is likewise never owned. Every append to this
	// slice must sit behind a check that the definition did not already exist:
	// a role filled by assignment is the user's own agent, and rolling back a
	// failed create by deleting it is the one unrecoverable failure this
	// staffing path can cause (PRD FR51).
	OwnedNames []string
	// OwnedSources are captured by strict creation under the source fence.
	// Names alone never authorize destructive rollback.
	OwnedSources []store.StaffingSelection
}

type templateAgentPlan struct {
	Revision              string                        `json:"revision,omitempty"`
	HasAgents             bool                          `json:"has_agents"`
	CatalogOnly           bool                          `json:"catalog_only,omitempty"`
	TemplateID            string                        `json:"template_id,omitempty"`
	TemplateName          string                        `json:"template_name,omitempty"`
	EntryAgentName        string                        `json:"entry_agent_name,omitempty"`
	SystemModelConfigured bool                          `json:"system_model_configured"`
	SystemProvider        string                        `json:"system_provider,omitempty"`
	SystemModel           string                        `json:"system_model,omitempty"`
	AssistantProgram      *templateAssistantProgramPlan `json:"assistant_program,omitempty"`
	GroupRequirement      *templateGroupRequirementPlan `json:"group_requirement,omitempty"`
	Agents                []templateAgentPlanItem       `json:"agents"`
	Warnings              []string                      `json:"warnings,omitempty"`
	// FolderTemplate is read-only source metadata for the existing ad-hoc
	// template escape hatch. It is not a draft, execution plan, or revision input.
	FolderTemplate *templateFolderReview `json:"folder_template,omitempty"`
	// AutoStaffing says how each required role the user leaves empty is filled
	// on create. It is not part of Revision: the create decides again, so a name
	// taken in between changes the agent's name, not what was agreed.
	AutoStaffing []templateRoleAutoFill `json:"auto_staffing,omitempty"`
}

type templateAssistantProgramPlan struct {
	ID                   string                              `json:"id"`
	StationName          string                              `json:"station_name"`
	StationWorkspaceSlug string                              `json:"station_workspace_slug,omitempty"`
	StationDescription   string                              `json:"station_description"`
	DefaultPrimaryName   string                              `json:"default_primary_name"`
	HireTitle            string                              `json:"hire_title"`
	HireDescription      string                              `json:"hire_description"`
	ExistingHired        bool                                `json:"existing_hired,omitempty"`
	ExistingProvider     string                              `json:"existing_provider,omitempty"`
	ExistingModel        string                              `json:"existing_model,omitempty"`
	Roles                []templateAssistantProgramRolePlan  `json:"roles"`
	Stages               []templateAssistantProgramStagePlan `json:"stages"`
}

type templateAssistantProgramRolePlan struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description"`
	Primary     bool   `json:"primary"`
	Scope       string `json:"scope,omitempty"`
	Required    bool   `json:"required"`
	AgentName   string `json:"agent_name,omitempty"`
}

type templateAssistantProgramStagePlan struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description"`
}

type templateAgentPlanItem struct {
	Name string `json:"name"`
	// Scope is intentionally explicit in the plan so the UI never describes a
	// template agent as workspace-only. Template agents are global reusable
	// definitions; a workspace gets an attachment with its own role, context,
	// and custom instructions.
	Scope           string                         `json:"scope"`
	Action          string                         `json:"action"`
	EntryPoint      bool                           `json:"entry_point"`
	Role            string                         `json:"role,omitempty"`
	Model           string                         `json:"model,omitempty"`
	Provider        string                         `json:"provider,omitempty"`
	ReasoningEffort string                         `json:"reasoning_effort,omitempty"`
	SystemPrompt    string                         `json:"system_prompt,omitempty"`
	Appearance      *types.AgentAppearance         `json:"appearance,omitempty"`
	ModelSource     string                         `json:"model_source,omitempty"`
	Tools           projecttemplates.ToolDefaults  `json:"tools,omitempty"`
	Warning         string                         `json:"warning,omitempty"`
	Recommended     *templateAgentRecommendedSetup `json:"recommended_setup,omitempty"`
	// RoleID and RoleLabel are set only for a host-owned role whose identity
	// does not follow the proposed agent name (Blank's manager). Omitted for
	// every authorable blueprint, so their plan revisions are unchanged.
	RoleID    string `json:"role_id,omitempty"`
	RoleLabel string `json:"role_label,omitempty"`
}

type templateAgentRecommendedSetup struct {
	Role            string                        `json:"role,omitempty"`
	Model           string                        `json:"model,omitempty"`
	Provider        string                        `json:"provider,omitempty"`
	ReasoningEffort string                        `json:"reasoning_effort,omitempty"`
	SystemPrompt    string                        `json:"system_prompt,omitempty"`
	Appearance      *types.AgentAppearance        `json:"appearance,omitempty"`
	ModelSource     string                        `json:"model_source,omitempty"`
	Tools           projecttemplates.ToolDefaults `json:"tools,omitempty"`
}

type templateAgentOverride struct {
	Index           *int    `json:"index"`
	Name            *string `json:"name,omitempty"`
	Role            *string `json:"role,omitempty"`
	Model           *string `json:"model,omitempty"`
	Provider        *string `json:"provider,omitempty"`
	SystemPrompt    *string `json:"system_prompt,omitempty"`
	ReasoningEffort *string `json:"reasoning_effort,omitempty"`
	// Appearance is the face the setup form staged for this entry: Generated
	// or Character, never an upload, which needs the agent to exist (FR-46).
	Appearance *types.AgentAppearance `json:"appearance,omitempty"`
}

type templateAgentOverrideValidationError struct {
	Index int
	Field string
	Cause error
}

func (e *templateAgentOverrideValidationError) Error() string {
	if e == nil || e.Cause == nil {
		return "invalid template agent override"
	}
	return e.Cause.Error()
}

func (e *templateAgentOverrideValidationError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}

// blankWorkspaceTemplateID identifies the Blank blueprint. Blank means the
// workspace's purpose is not yet specified, not that it is unstaffed: it
// proposes one manager of its own (see workspace_manager.go).
const blankWorkspaceTemplateID = "blank"

// groupRosterTemplate is the synthetic, reviewed roster used only while creating
// a Group. It deliberately uses the Group name in its manager identity: a person
// must review or edit that identity before Create, and an existing name is shown
// as reuse rather than silently receiving a collision-suffixed agent. This does
// not make a project template or grant access to member workspaces.
func groupRosterTemplate(groupName string) projecttemplates.Template {
	name := defaultGroupEntryAgentName(groupName)
	return projecttemplates.Template{
		ID: "group-roster", Name: "Group roster", Builtin: true,
		Agents: []projecttemplates.AgentSpec{{
			Name: name,
			Role: string(types.RoleOrchestrator),
			SystemPrompt: fmt.Sprintf(
				"You are the Group Manager for %q. Manage only this group's files and notes; "+
					"member workspaces remain separate. Clarify intent, answer requests using group context, "+
					"and coordinate the group's specialists when needed.",
				strings.TrimSpace(groupName),
			),
		}},
	}
}

// blankWorkspaceTemplate is the synthetic single-role roster for a Blank
// workspace named workspaceName: one manager of its own, proposed under a free
// "<Workspace> Manager" name. It flows through the normal template-agent
// plan/seed machinery so the manager is reviewable and editable — but it
// carries no skeleton, starter tasks, or project, so only its Agents roster is
// ever used.
//
// The proposed name depends on the saved agents, so the plan revision does
// too: a second create that would otherwise reuse a manager made in between
// sees a changed plan instead.
func (h *Handler) blankWorkspaceTemplate(workspaceName string) projecttemplates.Template {
	return h.blankWorkspaceTeam(workspaceName, "")
}

const documentsPurpose = "documents"

// The guided suggestion changes defaults, never the host-owned manager slot.
// The workspace name and anchor remain independently editable.
func (h *Handler) blankWorkspaceTeam(workspaceName, purpose string) projecttemplates.Template {
	if purpose == documentsPurpose {
		workspaceName = "Documents"
	}
	name := h.proposeWorkspaceManagerName(workspaceName)
	if name == "" {
		// No free name in range: keep the base name so the plan stays
		// reviewable; the strict create refuses it as taken.
		name = workspaceManagerBaseName(workspaceName)
	}
	return blankWorkspaceDeclaration(name, purpose)
}

// blankWorkspaceRoles is the Blank roster's declaration, for reading an
// existing workspace's slots. The role identity is host-owned, so it does not
// depend on any proposed agent name.
func blankWorkspaceRoles() []workspaceroles.Role {
	return workspaceroles.FromTemplateAgents(blankWorkspaceTemplateFor(blankManagerRoleLabel).Agents)
}

func blankWorkspaceTemplateFor(managerName string) projecttemplates.Template {
	return blankWorkspaceDeclaration(managerName, "")
}

func blankWorkspaceDeclaration(managerName, purpose string) projecttemplates.Template {
	label, prompt := blankManagerRoleLabel, blankWorkspaceManagerPrompt
	description := blankManagerRoleDescription
	var appearance *types.AgentAppearance
	if purpose == documentsPurpose {
		id := folderagent.PreferredCharacter(folderlook.RootDocuments)
		if version, err := agentappearance.ResolveAssignableCharacter(id); err == nil {
			appearance = types.NewAgentAppearance()
			appearance.SetCharacter(id, version)
		}
		label = "Documents Manager"
		description = "Helps you find, understand and organize this workspace's documents, and changes none of them without your permission."
		prompt = "You are this workspace's Documents Manager. Help the person find, understand, and organize documents in this workspace when asked. Work only with this workspace's files, notes, and tickets. Do not scan, index, edit, move, or share files without explicit permission. When discussing organization, distinguish what the first-look report showed from what the person told you. Ask one question at a time. A preference is advice, not permission. Use the Manager’s How I use Documents editor to confirm or correct it, not a second memory entry."
	}
	return projecttemplates.Template{
		ID: blankWorkspaceTemplateID, Name: "Blank workspace", Builtin: true,
		Agents: []projecttemplates.AgentSpec{{
			Name:                managerName,
			Role:                string(types.RoleOrchestrator),
			SystemPrompt:        prompt,
			Appearance:          appearance,
			HostRoleID:          blankManagerRoleID,
			HostRoleLabel:       label,
			HostRoleDescription: description,
		}},
	}
}

// isBlankManagerSpec reports whether roster entry index of tpl is the Blank
// blueprint's manager role — the one profile that is created as a workspace's
// own manager and stamped with that workspace's ID.
func isBlankManagerSpec(tpl projecttemplates.Template, index int) bool {
	return tpl.Builtin && tpl.ID == blankWorkspaceTemplateID && index == 0 &&
		index < len(tpl.Agents) && tpl.Agents[index].HostRoleID == blankManagerRoleID
}

// validAgentRoles canonicalizes a template-declared role. cli_agent is
// intentionally omitted: CLI agents are a v1 non-goal, so a template cannot mint
// one — an unrecognized role falls back to the store default.
var validAgentRoles = map[string]string{
	string(types.RoleOrchestrator): string(types.RoleOrchestrator),
	string(types.RoleResearcher):   string(types.RoleResearcher),
	string(types.RoleAnalyzer):     string(types.RoleAnalyzer),
	string(types.RoleSynthesizer):  string(types.RoleSynthesizer),
	string(types.RoleValidator):    string(types.RoleValidator),
	string(types.RoleSpecialist):   string(types.RoleSpecialist),
	string(types.RoleGeneral):      string(types.RoleGeneral),
}

func canonicalAgentRole(s string) string {
	return validAgentRoles[strings.ToLower(strings.TrimSpace(s))]
}

func applyTemplateAgentOverrides(tpl projecttemplates.Template, overrides []templateAgentOverride) (projecttemplates.Template, error) {
	if len(overrides) == 0 {
		return tpl, nil
	}
	if !tpl.HasAgents() {
		return tpl, fmt.Errorf("template has no agents to customize")
	}

	next := tpl
	next.Agents = append([]projecttemplates.AgentSpec(nil), tpl.Agents...)
	seenIndexes := make(map[int]struct{}, len(overrides))
	for _, override := range overrides {
		if override.Index == nil {
			return tpl, fmt.Errorf("template agent override is missing an index")
		}
		idx := *override.Index
		if idx < 0 || idx >= len(next.Agents) {
			return tpl, fmt.Errorf("template agent override index %d is out of range", idx)
		}
		if _, exists := seenIndexes[idx]; exists {
			return tpl, fmt.Errorf("template agent override index %d is duplicated", idx)
		}
		seenIndexes[idx] = struct{}{}

		spec := next.Agents[idx]
		if override.Name != nil {
			name := strings.TrimSpace(*override.Name)
			if err := validateTemplateAgentOverrideName(name); err != nil {
				return tpl, &templateAgentOverrideValidationError{Index: idx, Field: "name", Cause: err}
			}
			spec.Name = name
		}
		if override.Role != nil {
			spec.Role = strings.TrimSpace(*override.Role)
		}
		if override.Model != nil {
			spec.Model = strings.TrimSpace(*override.Model)
		}
		if override.Provider != nil {
			spec.Provider = strings.TrimSpace(*override.Provider)
		}
		if override.SystemPrompt != nil {
			spec.SystemPrompt = strings.TrimSpace(*override.SystemPrompt)
			if err := projecttemplates.ValidateAgentPrompts([]projecttemplates.AgentSpec{spec}); err != nil {
				return tpl, &templateAgentOverrideValidationError{Index: idx, Field: "system_prompt", Cause: err}
			}
		}
		if override.ReasoningEffort != nil {
			effort := strings.TrimSpace(*override.ReasoningEffort)
			if effort != "" && types.NormalizeReasoningEffort(effort) == "" {
				return tpl, &templateAgentOverrideValidationError{
					Index: idx, Field: "reasoning_effort",
					Cause: fmt.Errorf("reasoning_effort %q must be one of [low medium high xhigh max]", effort),
				}
			}
			spec.ReasoningEffort = types.NormalizeReasoningEffort(effort)
		}
		if override.Appearance != nil {
			appearance, err := agentappearance.ValidateStaged(override.Appearance)
			if err != nil {
				return tpl, &templateAgentOverrideValidationError{Index: idx, Field: "appearance", Cause: err}
			}
			spec.Appearance = appearance
		}
		next.Agents[idx] = spec
	}
	if err := validateTemplateAgentOverrideNames(next.Agents); err != nil {
		return tpl, err
	}
	return next, nil
}

func validateTemplateAgentOverrideName(name string) error {
	if name == "" {
		return fmt.Errorf("template agent name cannot be empty")
	}
	if len(name) > 100 {
		return fmt.Errorf("template agent name %q is too long (max 100 characters)", name)
	}
	for _, r := range name {
		switch {
		case r >= 'a' && r <= 'z':
		case r >= 'A' && r <= 'Z':
		case r >= '0' && r <= '9':
		case r == ' ' || r == '_' || r == '-':
		default:
			return fmt.Errorf("template agent name %q contains invalid characters (only alphanumeric, spaces, underscores, and hyphens allowed)", name)
		}
	}
	return nil
}

// validateRosterNameCollisions refuses a request whose CUSTOMIZED blueprint
// agents would collide with the saved agents the same request selects (PRD FR45,
// FR70). Both would resolve to one definition, silently turning two intended
// roster members into one.
//
// Only overridden entries are checked. A blueprint agent that already shares a
// name with a selected saved agent is the ordinary reuse case: the roster
// attaches it once, on purpose, and legacy callers that send both rely on that.
// It is renaming an agent ONTO another member that expresses two intentions the
// server cannot satisfy at once.
func validateRosterNameCollisions(tpl projecttemplates.Template, overrides []templateAgentOverride, existingNames []string) error {
	if len(overrides) == 0 || len(existingNames) == 0 || !tpl.HasAgents() {
		return nil
	}

	selected := make(map[string]string, len(existingNames))
	for _, name := range existingNames {
		trimmed := strings.TrimSpace(name)
		if trimmed == "" {
			continue
		}
		selected[strings.ToLower(trimmed)] = trimmed
	}

	for _, override := range overrides {
		if override.Index == nil || override.Name == nil {
			continue
		}
		idx := *override.Index
		if idx < 0 || idx >= len(tpl.Agents) {
			continue // index validity is reported by applyTemplateAgentOverrides
		}
		name := strings.TrimSpace(*override.Name)
		if name == "" {
			continue
		}
		if original, clash := selected[strings.ToLower(name)]; clash {
			return fmt.Errorf(
				"agent %q duplicates the selected saved agent %q; give the customized copy a different name",
				name, original)
		}
	}
	return nil
}

func validateTemplateAgentOverrideNames(specs []projecttemplates.AgentSpec) error {
	seen := make(map[string]string, len(specs))
	for _, spec := range specs {
		name := strings.TrimSpace(spec.Name)
		if name == "" {
			return fmt.Errorf("template agent name cannot be empty")
		}
		key := strings.ToLower(name)
		if original, exists := seen[key]; exists {
			return fmt.Errorf("template agent name %q duplicates %q", name, original)
		}
		seen[key] = name
	}
	return nil
}

func (h *Handler) templateAgentCreateConfig(spec projecttemplates.AgentSpec) (*store.CreateAgentConfig, string) {
	model, provider, reasoningEffort, modelSource := h.templateAgentModelDefaults(spec)
	return &store.CreateAgentConfig{
		Role:            types.AgentRole(canonicalAgentRole(spec.Role)),
		Model:           model,
		LLMProvider:     provider,
		ReasoningEffort: reasoningEffort,
		SystemPrompt:    spec.SystemPrompt,
		Appearance:      spec.Appearance.Clone(),
	}, modelSource
}

// seedTemplateAgents creates (or reuses) the agents a template declares and
// attaches them to ws in roster order. The first declared agent becomes the
// workspace entry agent; the rest are specialist sub-agents. It runs before the
// workspace is persisted so the roster is part of the stored agent list and the
// entry agent suppresses the mandatory "create an entry agent" prompt.
//
// Reuse-on-name-match (PRD FR13): a name that already exists as a global agent is
// attached as-is and never mutated — the template's prompt/model/tools for that
// entry are ignored. Only unmatched names create a new global agent.
//
// Failure handling (PRD FR15): a specialist that fails to create is recorded as a
// warning and skipped; if the entry agent (first) fails, seeding stops and the
// workspace is left agent-less so the mandatory-prompt fallback runs — no
// specialist is promoted in its place.
func (h *Handler) seedTemplateAgents(ws *session.Workspace, tpl projecttemplates.Template) seedAgentsResult {
	var result seedAgentsResult
	if h == nil || h.agentStore == nil || ws == nil || !tpl.HasAgents() {
		return result
	}

	for i, spec := range tpl.Agents {
		isEntry := i == 0
		_, exists := h.agentStore.GetAgent(spec.Name)
		if !exists {
			cfg, _ := h.templateAgentCreateConfig(spec)
			if err := h.createTemplateSeededProfile(context.Background(), &result, tpl, i, ws.ID, spec.Name, cfg); err != nil {
				if isEntry {
					logger.Warn("Failed to seed template entry agent; falling back to entry-agent prompt",
						logger.Fields{"workspace": ws.ID, "agent": spec.Name, "error": err})
					result.Warnings = append(result.Warnings,
						fmt.Sprintf("Entry agent %q could not be created - you'll be prompted to add one.", spec.Name))
					return result
				}
				logger.Warn("Failed to seed template specialist agent (skipped)",
					logger.Fields{"workspace": ws.ID, "agent": spec.Name, "error": err})
				result.Warnings = append(result.Warnings,
					fmt.Sprintf("Specialist agent %q could not be created and was skipped.", spec.Name))
				continue
			}
		}

		if exists {
			// Name-match reuse: the template's declared prompt/model/tools for
			// this entry are ignored in favor of the existing definition. Make
			// that visible (PRD FR7).
			result.ReuseNotices = append(result.ReuseNotices,
				fmt.Sprintf("Reusing existing agent %q - its saved prompt, model, and tools are used, not the template's.", spec.Name))
		}

		if isEntry {
			setWorkspaceEntryAgent(ws, spec.Name)
			result.EntrySet = true
			if isBlankManagerSpec(tpl, i) {
				markBlankManagerAttachment(ws, spec.Name, !exists)
			}
		} else {
			attachWorkspaceSpecialist(ws, spec.Name)
		}
		// Only newly-created agents get the template's per-agent tools; a reused
		// agent keeps its own (PRD FR14).
		if !exists && !spec.Tools.IsEmpty() {
			result.Created = append(result.Created, createdAgent{Name: spec.Name, Tools: spec.Tools})
		}
	}

	return result
}

// rollbackSeededAgents deletes the agent definitions this request created, so a
// workspace that never came into existence leaves nothing behind in Your Agents
// (PRD FR71, FR72).
//
// It deletes only names recorded in OwnedNames — definitions the request itself
// created. Reused agents are never touched (FR73), and neither is an agent some
// concurrent operation created/replaced or bound under the same name. The
// captured source witness and current references are checked under its fence.
//
// Best-effort: the primary create failure remains authoritative, while cleanup
// failures are returned separately so strict callers can report both causes.
func (h *Handler) rollbackSeededAgents(seed seedAgentsResult) []string {
	if h == nil || h.agentStore == nil || len(seed.OwnedNames) == 0 {
		return nil
	}
	var cleanupErrors []string
	for _, name := range seed.OwnedNames {
		if err := h.rollbackOwnedProfile(context.Background(), seed, name); err != nil {
			logger.Warn("Failed to roll back a seeded agent after workspace creation failed",
				logger.Fields{"agent": name, "error": err})
			cleanupErrors = append(cleanupErrors, fmt.Sprintf("agent %q: %v", name, err))
			continue
		}
		logger.Info("Rolled back agent seeded for a workspace that was not created",
			logger.Fields{"agent": name})
	}
	return cleanupErrors
}

// templateAgentModelDefaults resolves the model an agent is created with and
// its reasoning effort. A level chosen in the Create form wins when the
// resolved provider/model accepts it; otherwise a Codex system model carries
// the system reasoning setting, as before.
func (h *Handler) templateAgentModelDefaults(spec projecttemplates.AgentSpec) (model, provider, reasoningEffort, source string) {
	model = strings.TrimSpace(spec.Model)
	provider = strings.TrimSpace(spec.Provider)
	if model != "" || h == nil || h.systemModelReader == nil {
		if model != "" {
			return model, provider, types.NormalizeReasoningEffortFor(provider, model, spec.ReasoningEffort), "template"
		}
		return "", "", "", "agent_default"
	}

	provider, model = h.systemModelReader.GetSystemModel()
	provider = strings.TrimSpace(provider)
	model = strings.TrimSpace(model)
	if provider == "" || model == "" {
		return "", "", "", "agent_default"
	}
	if chosen := types.NormalizeReasoningEffortFor(provider, model, spec.ReasoningEffort); chosen != "" {
		reasoningEffort = chosen
	} else if strings.EqualFold(provider, "codex") {
		reasoningEffort = h.systemModelReader.GetSystemReasoningEffort()
	}
	return model, provider, reasoningEffort, "system"
}

func (h *Handler) buildTemplateAgentPlan(tpl projecttemplates.Template) templateAgentPlan {
	return h.buildTemplateAgentPlanForOwner(tpl, "")
}

// templateProgramDeclaration is the assistant program a blueprint staffs: its
// own, or for a split project blueprint the Home's roles followed by the
// project's. It is nil for an ordinary blueprint.
func templateProgramDeclaration(tpl projecttemplates.Template) *workspace.AssistantProgramDeclaration {
	if tpl.AssistantProject == nil {
		return tpl.AssistantProgram
	}
	var declaration *workspace.AssistantProgramDeclaration
	if tpl.ResolvedAssistantHome != nil {
		declaration = workspace.CloneAssistantProgramDeclaration(tpl.ResolvedAssistantHome)
	} else {
		declaration = &workspace.AssistantProgramDeclaration{
			SchemaVersion: tpl.AssistantProject.Home.HomeSchemaVersion,
			ID:            tpl.AssistantProject.Home.ProgramID,
		}
	}
	declaration.Roles = append(declaration.Roles, tpl.AssistantProject.ProgramRoles()...)
	return declaration
}

func (h *Handler) buildTemplateAgentPlanForOwner(tpl projecttemplates.Template, ownerUserID string) templateAgentPlan {
	plan := templateAgentPlan{
		HasAgents:    tpl.HasAgents(),
		TemplateID:   tpl.ID,
		TemplateName: tpl.Name,
		Agents:       []templateAgentPlanItem{},
	}
	if h != nil && h.systemModelReader != nil {
		provider, model := h.systemModelReader.GetSystemModel()
		plan.SystemProvider = strings.TrimSpace(provider)
		plan.SystemModel = strings.TrimSpace(model)
		plan.SystemModelConfigured = plan.SystemProvider != "" && plan.SystemModel != ""
	}
	declaration := templateProgramDeclaration(tpl)
	if declaration != nil {
		assistantPlan := &templateAssistantProgramPlan{
			ID:                 declaration.ID,
			StationName:        declaration.StationName,
			StationDescription: declaration.StationDescription,
			DefaultPrimaryName: declaration.DefaultPrimaryName,
			HireTitle:          declaration.HireTitle,
			HireDescription:    declaration.HireDescription,
			Roles:              make([]templateAssistantProgramRolePlan, 0, len(declaration.Roles)),
			Stages:             make([]templateAssistantProgramStagePlan, 0, len(declaration.Stages)),
		}
		for _, role := range declaration.Roles {
			assistantPlan.Roles = append(assistantPlan.Roles, templateAssistantProgramRolePlan{
				ID: role.ID, Label: role.Label, Description: role.Description, Primary: role.Primary, Scope: string(role.Scope), Required: role.Required,
			})
		}
		for _, stage := range declaration.Stages {
			assistantPlan.Stages = append(assistantPlan.Stages, templateAssistantProgramStagePlan{
				ID: stage.ID, Label: stage.Label, Description: stage.Description,
			})
		}
		if key, ok := templateAssistantProgramKey(ownerUserID, tpl); ok && h != nil && h.workspaceTaskStore != nil {
			if station, err := workspace.NewAssistantProgramStore(h.workspaceTaskStore).FindStation(key); err == nil && station != nil {
				assistantPlan.StationName = station.Name
				assistantPlan.StationWorkspaceSlug = station.FolderSlug
				state := station.GetAssistantProgramState()
				if state != nil && state.Hired {
					// A staffed Home does not staff a new project's scoped roles.
					assistantPlan.ExistingHired = declaration.SchemaVersion < 2
					assistantPlan.ExistingProvider = state.Provider
					assistantPlan.ExistingModel = state.Model
					bindings := make(map[string]string, len(state.HomeBindings.Bindings)+len(state.Roster))
					for _, binding := range state.HomeBindings.Bindings {
						bindings[binding.RoleID] = binding.AgentName
					}
					if assistantPlan.ExistingHired {
						for _, binding := range state.Roster {
							bindings[binding.RoleID] = binding.AgentName
						}
					}
					for index := range assistantPlan.Roles {
						assistantPlan.Roles[index].AgentName = bindings[assistantPlan.Roles[index].ID]
					}
				}
			}
		}
		plan.HasAgents = false
		if separateCatalogStaffing(tpl) {
			// These are requirements for execution, not for creating an empty
			// catalog. Its one assignment has its own review after placement.
			plan.CatalogOnly = true
			for i := range assistantPlan.Roles {
				assistantPlan.Roles[i].Required = false
			}
		}
		plan.AssistantProgram = assistantPlan
		return finalizeTemplateAgentPlan(plan)
	}
	if !tpl.HasAgents() {
		return finalizeTemplateAgentPlan(plan)
	}

	for i, spec := range tpl.Agents {
		item := h.buildTemplateAgentPlanItem(spec, i == 0)
		if item.EntryPoint {
			plan.EntryAgentName = item.Name
		}
		if item.Warning != "" {
			plan.Warnings = append(plan.Warnings, item.Warning)
		}
		plan.Agents = append(plan.Agents, item)
	}
	return finalizeTemplateAgentPlan(plan)
}

func (h *Handler) buildTemplateAgentPlanItem(spec projecttemplates.AgentSpec, entryPoint bool) templateAgentPlanItem {
	name := strings.TrimSpace(spec.Name)
	cfg, modelSource := h.templateAgentCreateConfig(spec)
	proposedRole := strings.TrimSpace(string(cfg.Role))
	if proposedRole == "" {
		proposedRole = string(types.RoleGeneral)
	}
	item := templateAgentPlanItem{
		Name:       name,
		Scope:      "reusable",
		Action:     "create",
		EntryPoint: entryPoint,
		Tools:      spec.Tools,
		RoleID:     strings.TrimSpace(spec.HostRoleID),
		RoleLabel:  strings.TrimSpace(spec.HostRoleLabel),
		Recommended: &templateAgentRecommendedSetup{
			Role:            proposedRole,
			Model:           strings.TrimSpace(cfg.Model),
			Provider:        strings.TrimSpace(cfg.LLMProvider),
			ReasoningEffort: strings.TrimSpace(cfg.ReasoningEffort),
			SystemPrompt:    strings.TrimSpace(cfg.SystemPrompt),
			Appearance:      cfg.Appearance.Clone(),
			ModelSource:     modelSource,
			Tools:           spec.Tools,
		},
	}

	if h != nil && h.agentStore != nil {
		if ag, exists := h.agentStore.GetAgent(name); exists && ag != nil {
			item.Action = "reuse"
			item.Role = strings.TrimSpace(string(ag.Role))
			item.Model = strings.TrimSpace(ag.Settings.Model)
			item.Provider = strings.TrimSpace(ag.Settings.Provider)
			item.ReasoningEffort = strings.TrimSpace(ag.Settings.EffectiveReasoningEffort(ag.Settings.Provider))
			item.SystemPrompt = strings.TrimSpace(ag.Settings.SystemPrompt)
			item.Appearance = ag.Appearance.Clone()
			item.ModelSource = "existing"
			item.Tools = projecttemplates.ToolDefaults{}
			item.Warning = fmt.Sprintf("Reusing existing agent %q - its saved prompt, model, and tools are used, not the template's.", name)
			return item
		}
	}

	item.Role = proposedRole
	item.Model = strings.TrimSpace(cfg.Model)
	item.Provider = strings.TrimSpace(cfg.LLMProvider)
	item.ReasoningEffort = strings.TrimSpace(cfg.ReasoningEffort)
	item.SystemPrompt = strings.TrimSpace(cfg.SystemPrompt)
	item.Appearance = cfg.Appearance.Clone()
	item.ModelSource = modelSource
	if item.Model == "" {
		item.Warning = fmt.Sprintf("Agent %q has no template model or configured Default model; it will use the built-in agent fallback.", name)
	}
	return item
}

// bindSeededAgentTools binds per-agent tools for the agents the seeder created,
// after the workspace is persisted (MCP binding reads the stored workspace).
// Apply-if-present and non-fatal: a missing skill/server becomes a warning, not
// a failure. Returns warnings to surface to the user.
func (h *Handler) bindSeededAgentTools(workspaceID string, created []createdAgent) []string {
	if h == nil || h.applyAgentTools == nil || len(created) == 0 {
		return nil
	}
	var warnings []string
	for _, ca := range created {
		if ca.Tools.IsEmpty() {
			continue
		}
		if _, missing := h.applyAgentTools(workspaceID, ca.Name, ca.Tools); len(missing) > 0 {
			logger.Info("Some template agent tools were not found (skipped)",
				logger.Fields{"workspace": workspaceID, "agent": ca.Name, "missing": missing})
			warnings = append(warnings,
				fmt.Sprintf("Some tools for agent %q were not found and were skipped: %s", ca.Name, strings.Join(missing, ", ")))
		}
	}
	return warnings
}
