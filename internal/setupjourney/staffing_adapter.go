package setupjourney

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/johnjallday/ori-agent/internal/agentappearance"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const maxStaffingRoles = workspace.AssistantProgramMaxRoles

var (
	errProjectRoleSnapshotMissing = errors.New("split project role snapshot is missing")
	errProjectRoleMirrorDiverged  = errors.New("split project role mirror diverged")
)

// StaffingProjection is safe response-only staffing state. Stable agent
// instance IDs, prompts, memories, credentials, histories, paths, and runtime
// grants are deliberately absent.
type StaffingProjection struct {
	Scopes []StaffingScopeProjection `json:"scopes"`
}

type StaffingScopeProjection struct {
	Scope             workspace.AssistantRoleScope `json:"scope"`
	WorkspaceID       string                       `json:"workspace_id"`
	WorkspaceLabel    string                       `json:"workspace_label"`
	BindingRevision   int64                        `json:"binding_revision"`
	RequiredComplete  bool                         `json:"required_complete"`
	RuntimeReady      bool                         `json:"runtime_ready"`
	ModelsReady       bool                         `json:"models_ready"`
	ToolGrantsReady   bool                         `json:"tool_grants_ready"`
	AuthorityBoundary string                       `json:"authority_boundary"`
	SelectedModeID    string                       `json:"selected_mode_id,omitempty"`
	Roles             []StaffingRoleProjection     `json:"roles"`
}

type StaffingRoleProjection struct {
	RoleID         string `json:"role_id"`
	Label          string `json:"label"`
	Responsibility string `json:"responsibility,omitempty"`
	Required       bool   `json:"required"`
	Primary        bool   `json:"primary"`
	Configured     bool   `json:"configured"`
	ChatAvailable  bool   `json:"chat_available"`
	// Bound marks a planned role that attaches an agent the user already had
	// instead of creating one. Review copy says "Your saved agent" for these,
	// and nothing about them is created, mutated, or rolled back.
	Bound        bool     `json:"bound,omitempty"`
	ProfileName  string   `json:"profile_name,omitempty"`
	Provider     string   `json:"provider,omitempty"`
	Model        string   `json:"model,omitempty"`
	UsesDefaults bool     `json:"uses_defaults,omitempty"`
	ToolGrants   []string `json:"tool_grants,omitempty"`
}

type StaffingToolGrants interface {
	Available(skillName string) bool
	Grant(agentName, skillName string) error
	Revoke(agentName, skillName string) error
}

// PersonalStaffingToolGrants is the stricter source check used only by split
// plugin-owned roles. Ordinary and user-template programs retain the existing
// workspace/repository/personal resolution behavior.
type PersonalStaffingToolGrants interface {
	AvailablePersonal(skillName string) bool
	GrantPersonal(agentName, skillName string) error
}

type StaffingModelDefaults func() (provider, model string)
type StaffingModelValidator func(provider, model string) error

type AssistantStaffingAdapter struct {
	workspaces        workspace.Store
	profiles          store.Store
	grants            StaffingToolGrants
	defaults          StaffingModelDefaults
	validate          StaffingModelValidator
	providerAvailable func(*workspace.AssistantProgramHomeOwner, *workspace.AssistantProjectProviderOwner) (bool, bool)
	mu                sync.Mutex
}

func NewAssistantStaffingAdapter(workspaces workspace.Store, profiles store.Store, grants StaffingToolGrants, defaults StaffingModelDefaults, validate StaffingModelValidator) *AssistantStaffingAdapter {
	return &AssistantStaffingAdapter{workspaces: workspaces, profiles: profiles, grants: grants, defaults: defaults, validate: validate}
}

// SetIndependentProviderAvailability injects a read-only installed-provider
// freshness check. A nil callback preserves combined and user-template behavior.
func (a *AssistantStaffingAdapter) SetIndependentProviderAvailability(check func(*workspace.AssistantProgramHomeOwner, *workspace.AssistantProjectProviderOwner) (bool, bool)) {
	if a != nil {
		a.providerAvailable = check
	}
}

// Staffing modes. A role is a slot; these are the two ways to fill one
// (PRD FR3, FR49).
const (
	// StaffingModeCreate mints a new agent definition from the role's spec.
	// This is the historical behavior and the decoded default, so every caller
	// that predates modes keeps working byte-for-byte.
	StaffingModeCreate = "create"
	// StaffingModeBind attaches an agent definition the user already has. No
	// definition is created, none is mutated, and rollback never deletes it.
	StaffingModeBind = "bind"
)

type staffingRoleInput struct {
	RoleID               string `json:"role_id"`
	SourceWitness        string `json:"-"` // supplied only by compiled reviewed callers
	CapabilityWitness    string `json:"-"`
	ChoiceDigest         string `json:"-"`
	PreviousChoiceDigest string `json:"-"`
	Name                 string `json:"name"`
	// Mode is "create" or "bind". Absent means "create".
	//
	// decodeStaffingInput normalizes an explicit "create" back to the empty
	// string so a request that names the default hashes identically to one that
	// omits it — InputDigest marshals this struct, and a review receipt taken
	// before this field existed must still match its commit. Read the mode
	// through binds(), never by comparing this field to StaffingModeCreate.
	Mode     string `json:"mode,omitempty"`
	Provider string `json:"provider,omitempty"`
	Model    string `json:"model,omitempty"`
	// ReasoningEffort is omitted when empty so a request without it hashes
	// exactly as one taken before the field existed (see Mode above).
	ReasoningEffort string `json:"reasoning_effort,omitempty"`
	// Appearance is the face staged for the agent a create makes: Generated
	// or Character, never an upload (FR-46). Omitted when nil for the same
	// digest reason as Mode. decodeStaffingInput stores the validated record,
	// so review and commit hash the same canonical value.
	Appearance *types.AgentAppearance `json:"appearance,omitempty"`
}

// binds reports whether this role attaches an existing agent rather than
// creating one. See staffingRoleInput.Mode for why "" means create.
func (r staffingRoleInput) binds() bool { return r.Mode == StaffingModeBind }

type staffingInput struct {
	Roles []staffingRoleInput `json:"roles"`
}

type staffingOwner struct {
	station                  *workspace.Workspace
	project                  *workspace.Workspace
	declaration              *workspace.AssistantProgramDeclaration
	homeProviderAvailable    bool
	projectProviderAvailable bool
}

func (a *AssistantStaffingAdapter) Read(_ context.Context, scope ReadScope) (CanonicalStepRead, error) {
	owner, err := a.owner(scope)
	if err != nil {
		return CanonicalStepRead{BlockedReason: staffingReason(err)}, nil
	}
	state := owner.station.GetAssistantProgramState()
	if !state.PluginAvailable && state.HomeProvider == nil {
		return CanonicalStepRead{BlockedReason: ReasonIntegrationDisabled}, nil
	}
	projection, malformed := a.currentProjection(scope, owner)
	if malformed {
		return CanonicalStepRead{BlockedReason: ReasonStaffingNeedsAttention, Staffing: projection}, nil
	}
	homeComplete := projection.Scopes[0].RequiredComplete
	projectComplete := projection.Scopes[1].RequiredComplete
	actions := make([]ActionID, 0, 2)
	if !homeComplete {
		actions = append(actions, ActionReviewHomeStaffing)
	} else {
		actions = append(actions, ActionOpenHomeStaffing)
		for _, role := range projection.Scopes[0].Roles {
			if !role.Required && !role.Configured {
				actions = append(actions, ActionReviewOptionalHomeStaffing)
				break
			}
		}
	}
	if !projectComplete {
		actions = append(actions, ActionReviewProjectStaffing)
	} else {
		actions = append(actions, ActionOpenProjectStaffing)
	}
	return CanonicalStepRead{Complete: homeComplete && projectComplete, AvailableActions: actions, Staffing: projection}, nil
}

func (a *AssistantStaffingAdapter) InputDigest(action ActionID, raw json.RawMessage) (string, error) {
	if !isStaffingAction(action) {
		return "", ErrInvalid
	}
	input, err := decodeStaffingInput(raw)
	if err != nil {
		return "", err
	}
	encoded, _ := json.Marshal(input)
	digest := sha256.Sum256(encoded)
	return hex.EncodeToString(digest[:]), nil
}

func (a *AssistantStaffingAdapter) Review(_ context.Context, scope ReadScope, action ActionID, raw json.RawMessage) (ActionReviewMaterial, error) {
	commit, targetScope, ok := staffingCommitForReview(action)
	if !ok {
		return ActionReviewMaterial{}, ErrInvalid
	}
	return a.reviewMaterial(scope, commit, targetScope, raw)
}

func (a *AssistantStaffingAdapter) PrepareCommit(_ context.Context, scope ReadScope, action ActionID, raw json.RawMessage) (ActionReviewMaterial, error) {
	targetScope, ok := staffingScopeForCommit(action)
	if !ok {
		return ActionReviewMaterial{}, ErrInvalid
	}
	return a.reviewMaterial(scope, action, targetScope, raw)
}

func (a *AssistantStaffingAdapter) reviewMaterial(scope ReadScope, commit ActionID, targetScope workspace.AssistantRoleScope, raw json.RawMessage) (ActionReviewMaterial, error) {
	if a == nil || a.workspaces == nil || a.profiles == nil {
		return ActionReviewMaterial{}, ErrInvalid
	}
	input, err := decodeStaffingInput(raw)
	if err != nil {
		return ActionReviewMaterial{}, err
	}
	owner, err := a.owner(scope)
	if err != nil {
		return ActionReviewMaterial{}, ErrConflict
	}
	projection, err := a.reviewProjection(scope, owner, targetScope, input, commit == ActionAddOptionalHomeStaffing)
	if err != nil {
		return ActionReviewMaterial{}, err
	}
	if len(projection.Scopes) != 1 || !projection.Scopes[0].ToolGrantsReady {
		return ActionReviewMaterial{}, ErrConflict
	}
	inputDigest, _ := a.InputDigest(commit, raw)
	ownerBytes, _ := json.Marshal(struct {
		StationRevision int64
		BindingRevision int64
		Scope           workspace.AssistantRoleScope
		WorkspaceID     string
	}{
		StationRevision: owner.station.GetAssistantProgramState().StateRevision,
		BindingRevision: projection.Scopes[0].BindingRevision,
		Scope:           targetScope, WorkspaceID: projection.Scopes[0].WorkspaceID,
	})
	disclosureBytes, _ := json.Marshal(projection)
	ownerDigest := sha256.Sum256(ownerBytes)
	disclosureDigest := sha256.Sum256(disclosureBytes)
	return ActionReviewMaterial{
		CommitAction: commit, InputDigest: inputDigest,
		OwnerRevisionDigest: hex.EncodeToString(ownerDigest[:]),
		DisclosureDigest:    hex.EncodeToString(disclosureDigest[:]),
		Staffing:            projection,
	}, nil
}

func (a *AssistantStaffingAdapter) Commit(ctx context.Context, scope ReadScope, action ActionID, raw json.RawMessage, reviewed ActionReviewMaterial) (CanonicalResult, error) {
	targetScope, ok := staffingScopeForCommit(action)
	if !ok || reviewed.CommitAction != action || reviewed.Staffing == nil {
		return CanonicalResult{}, ErrInvalid
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	input, err := decodeStaffingInput(raw)
	if err != nil {
		return CanonicalResult{}, err
	}
	owner, err := a.owner(scope)
	if err != nil {
		return CanonicalResult{}, ErrConflict
	}
	if err := applyStaffingRoleSources(ctx, &input); err != nil {
		return CanonicalResult{}, err
	}
	return a.commitReviewedRoles(ctx, scope, owner, targetScope, action, input, reviewed)
}

// commitReviewedRoles applies one already-reviewed scope while the caller holds
// a.mu. Keeping this single mutation path lets the setup journey and the live
// workspace-role endpoint resolve different owners without duplicating the
// binding, rollback, or revision rules.
func (a *AssistantStaffingAdapter) commitReviewedRoles(ctx context.Context, scope ReadScope, owner *staffingOwner, targetScope workspace.AssistantRoleScope, action ActionID, input staffingInput, reviewed ActionReviewMaterial) (CanonicalResult, error) {
	if targetScope == workspace.AssistantRoleScopeProject && owner.project != nil && workspace.SeparateCatalogAssignment(owner.project.GetAssistantProjectLink()) {
		// A general role fill would import the song's credentials and tools.
		return CanonicalResult{}, ErrConflict
	}
	projection, err := a.reviewProjection(scope, owner, targetScope, input, action == ActionAddOptionalHomeStaffing)
	// An agent assigned at review time and deleted before commit is a specific,
	// explainable situation — say which one went away rather than "reload and
	// try again" (FR52).
	if errors.Is(err, ErrBoundAgentMissing) {
		return CanonicalResult{}, err
	}
	if err != nil || !equalStaffingProjection(projection, reviewed.Staffing) {
		return CanonicalResult{}, ErrConflict
	}
	selected, err := a.staffingSources(ctx, input)
	if err != nil {
		return CanonicalResult{}, err
	}
	fenced := make(map[string]bool, len(selected))
	for _, source := range selected {
		fenced[source.Name] = true
	}
	target := owner.station
	if targetScope == workspace.AssistantRoleScopeProject {
		target = owner.project
	}
	targetIdentity := staffingTargetIdentity(target)
	if targetIdentity == "" {
		return CanonicalResult{}, ErrConflict
	}
	if targetScope == workspace.AssistantRoleScopeHome {
		state := target.GetAssistantProgramState()
		if state == nil || state.Declaration == nil || (!state.Hired && len(state.Declaration.Stages) == 0) {
			return CanonicalResult{}, ErrInvalid
		}
	}
	rolesByID := make(map[string]workspace.AssistantProgramRoleSpec, len(owner.declaration.Roles))
	for _, role := range owner.declaration.Roles {
		rolesByID[role.ID] = role
	}
	capabilityGuard, err := a.staffingCapabilities(target, targetScope, input, rolesByID)
	if err != nil {
		return CanonicalResult{}, err
	}
	// Only strict creation can prove rollback ownership. A saved/assigned
	// profile never enters this list; changed/shared/unknown sources survive.
	createdSources := make([]store.StaffingSelection, 0, len(input.Roles))
	granted := make(map[string][]string, len(input.Roles))
	preparedGrants := make(map[string]func() error)
	rollback := func() { a.rollbackStaffingProfiles(context.WithoutCancel(ctx), createdSources, granted) }
	instances := make([]workspace.AgentInstance, 0, len(input.Roles))
	bindings := make([]workspace.AssistantRoleBinding, 0, len(input.Roles))
	for _, requested := range input.Roles {
		role := rolesByID[requested.RoleID]
		roleSource := workspace.RoleSourceCreated
		if requested.binds() {
			roleSource = workspace.RoleSourceAssigned
			// Re-check existence here, not just at review: the agent can be
			// deleted on /agents between the two, and binding a name with no
			// definition behind it would leave the role permanently broken
			// (FR52).
			if _, found := a.profiles.GetAgent(requested.Name); !found {
				rollback()
				return CanonicalResult{}, ErrBoundAgentMissing
			}
		} else {
			// The store keeps the effort only when this provider/model accepts it.
			created, createErr := a.createStaffingProfile(ctx, requested.Name, &store.CreateAgentConfig{
				Role: types.AgentRole(role.Role), Model: requested.Model,
				LLMProvider: requested.Provider, SystemPrompt: role.SystemPrompt,
				// Keep the declaration's public purpose discoverable if this
				// definition is retained. Never mine its private system prompt.
				Description:     role.Description,
				ReasoningEffort: requested.ReasoningEffort,
				Appearance:      requested.Appearance.Clone(),
			})
			if created.Name != "" {
				createdSources = append(createdSources, created)
			}
			if createErr != nil {
				rollback()
				return CanonicalResult{}, ErrConflict
			}
			if created.Witness != "" {
				selected = append(selected, created)
				fenced[created.Name] = true
			}
		}
		profile, found := a.profiles.GetAgent(requested.Name)
		if !found || profile == nil {
			rollback()
			return CanonicalResult{}, ErrConflict
		}
		if !fenced[requested.Name] {
			if err := a.workspaces.SaveWorkspaceAgent(target.ID, requested.Name, profile); err != nil {
				rollback()
				return CanonicalResult{}, ErrConflict
			}
		}
		// Skills are granted only to definitions this commit created. A bound
		// agent keeps exactly the tools it had — the same contract the roster
		// already applies to reuse-on-name-match, and the reason rollback can
		// revoke without guessing what the user had granted themselves.
		if !requested.binds() {
			requirePersonal := splitRoleRequiresPersonalSource(target, targetScope)
			if fenced[requested.Name] && len(role.Skills) > 0 {
				preparer, ok := a.grants.(PreparedStaffingToolGrants)
				if !ok {
					rollback()
					return CanonicalResult{}, ErrConflict
				}
				apply, err := preparer.PrepareStaffingGrants(requested.Name, role.Skills, requirePersonal)
				if err != nil || apply == nil {
					rollback()
					return CanonicalResult{}, ErrConflict
				}
				preparedGrants[requested.Name] = apply
			}
			for _, skill := range role.Skills {
				if fenced[requested.Name] {
					continue
				}
				var grantErr error
				if requirePersonal {
					personal, ok := a.grants.(PersonalStaffingToolGrants)
					if !ok {
						grantErr = ErrConflict
					} else {
						grantErr = personal.GrantPersonal(requested.Name, skill)
					}
				} else if a.grants == nil {
					grantErr = ErrConflict
				} else {
					grantErr = a.grants.Grant(requested.Name, skill)
				}
				if grantErr != nil {
					rollback()
					return CanonicalResult{}, ErrConflict
				}
				granted[requested.Name] = append(granted[requested.Name], skill)
			}
		}
		instance := workspace.AgentInstance{
			ID:   uuid.NewSHA1(uuid.NameSpaceOID, []byte(target.ID+"\x00"+role.ID)).String(),
			Name: requested.Name, InstanceNumber: 1,
			NodeID: "assistant-" + role.ID, Role: role.Label, Description: role.Description,
			RoleID: role.ID, RoleSource: roleSource,
			EntryPoint: role.Primary, CreatedAt: time.Now().UTC(),
		}
		instances = append(instances, instance)
		bindings = append(bindings, workspace.AssistantRoleBinding{RoleID: role.ID, AgentInstanceID: instance.ID, AgentName: instance.Name})
	}
	expectedRevision := projection.Scopes[0].BindingRevision
	err = a.updateStaffingBindings(ctx, target.ID, selected, capabilityGuard, func(current *workspace.Workspace) error {
		if staffingTargetIdentity(current) != targetIdentity {
			return ErrConflict
		}
		for _, existing := range current.GetAgentInstances() {
			for _, instance := range instances {
				if existing.ID == instance.ID || strings.EqualFold(existing.Name, instance.Name) {
					return workspace.ErrAssistantBindingInvalid
				}
			}
		}
		current.AgentInstances = append(current.GetAgentInstances(), instances...)
		if targetScope == workspace.AssistantRoleScopeHome {
			state := current.GetAssistantProgramState()
			if state == nil || state.HomeBindings.StateRevision != expectedRevision {
				return workspace.ErrAssistantBindingVersionConflict
			}
			for i, role := range input.Roles {
				if err := recordHomeStaffingChoice(state, role, bindings[i]); err != nil {
					return err
				}
			}
			state.HomeBindings = workspace.AssistantRoleBindingSet{StateRevision: expectedRevision + 1, Bindings: append(state.HomeBindings.Bindings, bindings...)}
			if !state.Hired {
				if state.Declaration == nil || len(state.Declaration.Stages) == 0 {
					return ErrInvalid
				}
				now := time.Now().UTC()
				state.Hired = true
				state.HiredAt = &now
				state.StageID = state.Declaration.Stages[0].ID
				state.Level = 1
				state.StageEnteredAt = map[string]time.Time{state.StageID: now}
			}
			for _, role := range input.Roles {
				if rolesByID[role.RoleID].Primary {
					state.PrimaryName = role.Name
					if err := current.SetEntryAgentName(role.Name); err != nil {
						return err
					}
				}
			}
			current.SetAssistantProgramState(state)
		} else {
			link := current.GetAssistantProjectLink()
			if link == nil || link.ProjectBindings.StateRevision != expectedRevision || link.StationWorkspaceID != owner.station.ID {
				return workspace.ErrAssistantBindingVersionConflict
			}
			link.ProjectBindings = workspace.AssistantRoleBindingSet{StateRevision: expectedRevision + 1, Bindings: append(link.ProjectBindings.Bindings, bindings...)}
			for _, role := range input.Roles {
				if rolesByID[role.RoleID].Primary {
					if err := current.SetEntryAgentName(role.Name); err != nil {
						return err
					}
				}
			}
			current.SetAssistantProjectLink(link)
		}
		for name, apply := range preparedGrants {
			// Record even a partial failed grant so rollback requires an
			// owner that knows these records belong to the exact definition.
			for _, requested := range input.Roles {
				if requested.Name == name {
					granted[name] = rolesByID[requested.RoleID].Skills
				}
			}
			if err := apply(); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		rollback()
		return CanonicalResult{}, ErrConflict
	}
	return CanonicalResult{}, nil
}

// StaffFromReviewedWorkspaceSetup commits the exact required scoped roles shown
// on the Create Workspace review step. It is intentionally not an HTTP or
// agent-facing shortcut: the session handler receives it only as a compiled
// callback after that server-owned review is confirmed. Optional roles remain
// separate setup actions.
func (a *AssistantStaffingAdapter) StaffFromReviewedWorkspaceSetup(ctx context.Context, projectID, primaryName, provider, model string) error {
	project, err := a.workspaces.Get(strings.TrimSpace(projectID))
	if err != nil {
		return ErrConflict
	}
	link := project.GetAssistantProjectLink()
	if link == nil {
		return ErrConflict
	}
	station, err := a.workspaces.Get(link.StationWorkspaceID)
	if err != nil {
		return ErrConflict
	}
	state := station.GetAssistantProgramState()
	if state == nil || state.Declaration == nil {
		return ErrConflict
	}
	scope := ReadScope{OwnerUserID: state.Key.OwnerUserID, ExpectedAssistantProgramID: state.Key.ProgramID, HomeWorkspaceID: station.ID, ProjectWorkspaceID: project.ID}
	for _, target := range []workspace.AssistantRoleScope{workspace.AssistantRoleScopeHome, workspace.AssistantRoleScopeProject} {
		owner, ownerErr := a.owner(scope)
		if ownerErr != nil {
			return ErrConflict
		}
		current, malformed := a.currentProjection(scope, owner)
		if malformed {
			return ErrConflict
		}
		complete := false
		for _, item := range current.Scopes {
			if item.Scope == target {
				complete = item.RequiredComplete
			}
		}
		if complete {
			continue
		}
		input := staffingInput{}
		for _, role := range owner.declaration.Roles {
			if role.Scope != target || !role.Required {
				continue
			}
			name := role.Label
			if target == workspace.AssistantRoleScopeHome && role.Primary {
				name = primaryName
			}
			if target == workspace.AssistantRoleScopeProject && (profileNameExists(a.profiles, name) || workspaceNameExists(station, name) || workspaceNameExists(project, name)) {
				suffix := project.ID
				if len(suffix) > 8 {
					suffix = suffix[:8]
				}
				name = role.Label + " " + suffix
			}
			input.Roles = append(input.Roles, staffingRoleInput{RoleID: role.ID, Name: name, Provider: provider, Model: model})
		}
		raw, marshalErr := json.Marshal(input)
		if marshalErr != nil {
			return ErrInvalid
		}
		reviewAction, commitAction := ActionReviewHomeStaffing, ActionAddHomeStaffing
		if target == workspace.AssistantRoleScopeProject {
			reviewAction, commitAction = ActionReviewProjectStaffing, ActionAddProjectStaffing
		}
		review, reviewErr := a.Review(ctx, scope, reviewAction, raw)
		if reviewErr != nil {
			return reviewErr
		}
		if _, commitErr := a.Commit(ctx, scope, commitAction, raw, review); commitErr != nil {
			return commitErr
		}
	}
	return nil
}

// RoleFill is one role the user chose to fill on the Create Workspace step.
// Mode is StaffingModeCreate or StaffingModeBind.
type RoleFill struct {
	// SourceWitness is private evidence supplied by an already reviewed host
	// plan. It is never accepted from role-endpoint JSON or model output.
	SourceWitness     string `json:"-"`
	CapabilityWitness string `json:"-"`
	// ChoiceDigest and its predecessor are supplied only by an existing
	// reviewed Home/folder owner, never accepted as role-endpoint authority.
	ChoiceDigest         string `json:"-"`
	PreviousChoiceDigest string `json:"-"`
	RoleID               string
	Mode                 string
	Name                 string
	Provider             string
	Model                string
	ReasoningEffort      string
	// Appearance is the staged face for a create; ignored for a bind.
	Appearance *types.AgentAppearance
}

// StaffRoleOnWorkspace fills one role owned by the exact workspace in the
// route. A station can fill only a Home role; a linked child can fill only a
// project role. This target-derived authority is deliberately narrower than
// the Create Workspace helper below, which may coordinate both scopes from a
// reviewed project draft.
func (a *AssistantStaffingAdapter) StaffRoleOnWorkspace(ctx context.Context, workspaceID string, fills []RoleFill) error {
	if len(fills) != 1 {
		return ErrInvalid
	}
	a.mu.Lock()
	defer a.mu.Unlock()

	owner, targetScope, err := a.workspaceRoleOwner(strings.TrimSpace(workspaceID))
	if err != nil {
		return err
	}
	requested := fills[0]
	declaredScope := workspace.AssistantRoleScope("")
	optional := false
	for _, role := range owner.declaration.Roles {
		if role.ID != strings.ToLower(strings.TrimSpace(requested.RoleID)) {
			continue
		}
		declaredScope = role.Scope
		if declaredScope == "" {
			declaredScope = workspace.AssistantRoleScopeProject
		}
		optional = !role.Required
		break
	}
	if declaredScope == "" || declaredScope != targetScope {
		return ErrInvalid
	}
	wireInput := staffingInput{Roles: []staffingRoleInput{{
		RoleID: requested.RoleID, Mode: requested.Mode, Name: requested.Name,
		Provider: requested.Provider, Model: requested.Model, ReasoningEffort: requested.ReasoningEffort,
		Appearance: requested.Appearance,
	}}}
	raw, err := json.Marshal(wireInput)
	if err != nil {
		return ErrInvalid
	}
	input, err := decodeStaffingInput(raw)
	if err != nil {
		return err
	}
	input.Roles[0].SourceWitness = requested.SourceWitness
	input.Roles[0].CapabilityWitness = requested.CapabilityWitness
	input.Roles[0].ChoiceDigest = requested.ChoiceDigest
	input.Roles[0].PreviousChoiceDigest = requested.PreviousChoiceDigest
	if requested.ChoiceDigest != "" || requested.PreviousChoiceDigest != "" {
		if targetScope != workspace.AssistantRoleScopeHome {
			return ErrInvalid
		}
		if completed, err := reviewedHomeStaffingReplay(owner.station, input.Roles[0]); err != nil || completed {
			return err
		}
	}
	commitAction := ActionAddHomeStaffing
	if targetScope == workspace.AssistantRoleScopeProject {
		commitAction = ActionAddProjectStaffing
	} else if optional {
		commitAction = ActionAddOptionalHomeStaffing
	}
	scope := ReadScope{
		OwnerUserID:                owner.station.GetAssistantProgramState().Key.OwnerUserID,
		ExpectedAssistantProgramID: owner.station.GetAssistantProgramState().Key.ProgramID,
		HomeWorkspaceID:            owner.station.ID,
	}
	if owner.project != nil {
		scope.ProjectWorkspaceID = owner.project.ID
	}
	projection, err := a.reviewProjection(scope, owner, targetScope, input, optional)
	if err != nil {
		return err
	}
	reviewed := ActionReviewMaterial{CommitAction: commitAction, Staffing: projection}
	_, err = a.commitReviewedRoles(ctx, scope, owner, targetScope, commitAction, input, reviewed)
	return err
}

func (a *AssistantStaffingAdapter) workspaceRoleOwner(targetID string) (*staffingOwner, workspace.AssistantRoleScope, error) {
	if a == nil || a.workspaces == nil || targetID == "" {
		return nil, "", ErrInvalid
	}
	target, err := a.workspaces.Get(targetID)
	if err != nil || target == nil {
		return nil, "", ErrConflict
	}
	if state := target.GetAssistantProgramState(); state != nil {
		if state.SchemaVersion < workspace.AssistantProgramStateSchemaVersion || state.Declaration == nil {
			return nil, "", ErrConflict
		}
		homeAvailable := true
		if a.providerAvailable != nil && state.HomeProvider != nil {
			homeAvailable, _ = a.providerAvailable(state.HomeProvider, nil)
		}
		return &staffingOwner{
			station: target, declaration: workspace.CloneAssistantProgramDeclaration(state.Declaration),
			homeProviderAvailable: homeAvailable, projectProviderAvailable: true,
		}, workspace.AssistantRoleScopeHome, nil
	}
	link := target.GetAssistantProjectLink()
	if link == nil || link.SchemaVersion < workspace.AssistantProjectLinkSchemaVersion {
		return nil, "", ErrConflict
	}
	station, err := a.workspaces.Get(link.StationWorkspaceID)
	if err != nil || station == nil {
		return nil, "", ErrConflict
	}
	state := station.GetAssistantProgramState()
	if state == nil || state.SchemaVersion < workspace.AssistantProgramStateSchemaVersion || state.Declaration == nil || link.Key.Normalize() != state.Key.Normalize() {
		return nil, "", ErrConflict
	}
	owner, err := a.owner(ReadScope{
		OwnerUserID: state.Key.OwnerUserID, ExpectedAssistantProgramID: state.Key.ProgramID,
		HomeWorkspaceID: station.ID, ProjectWorkspaceID: target.ID,
	})
	if err != nil {
		return nil, "", ErrConflict
	}
	return owner, workspace.AssistantRoleScopeProject, nil
}

// StaffRolesFromReviewedWorkspaceSetup commits EXACTLY the roles the user
// filled, and never a role they left empty. It is the vacancy-model counterpart
// of StaffFromReviewedWorkspaceSetup, which staffs every required role.
//
// Like that one it is deliberately not an agent- or HTTP-facing shortcut: the
// session handler receives it as a compiled callback after its own review. It
// goes through the adapter's ordinary Review/Commit pair rather than around it,
// so there is exactly one code path that binds a role (FR54).
func (a *AssistantStaffingAdapter) StaffRolesFromReviewedWorkspaceSetup(ctx context.Context, projectID string, fills []RoleFill) error {
	for _, fill := range fills {
		if fill.ChoiceDigest != "" || fill.PreviousChoiceDigest != "" || fill.CapabilityWitness != "" {
			// A Home-only reviewed step must not be laundered through the
			// older cross-scope batch contract.
			return ErrInvalid
		}
	}
	if len(fills) == 0 {
		return nil
	}
	project, err := a.workspaces.Get(strings.TrimSpace(projectID))
	if err != nil {
		return ErrConflict
	}
	link := project.GetAssistantProjectLink()
	if link == nil {
		return ErrConflict
	}
	station, err := a.workspaces.Get(link.StationWorkspaceID)
	if err != nil {
		return ErrConflict
	}
	state := station.GetAssistantProgramState()
	if state == nil || state.Declaration == nil || !splitProjectRoleMirrorsAgree(a.workspaces, project, state, link) || missingSplitProjectRoleSnapshot(state, link) {
		return ErrConflict
	}
	roles := append([]workspace.AssistantProgramRoleSpec(nil), state.Declaration.Roles...)
	if len(link.ProjectRoles) > 0 {
		roles = append(roles, link.ProjectRoles...)
	}
	scopeByRole := make(map[string]workspace.AssistantRoleScope, len(roles))
	optionalByRole := make(map[string]bool, len(roles))
	for _, role := range roles {
		scope := role.Scope
		if scope == "" {
			scope = workspace.AssistantRoleScopeProject
		}
		scopeByRole[role.ID] = scope
		optionalByRole[role.ID] = !role.Required
	}

	scope := ReadScope{
		OwnerUserID: state.Key.OwnerUserID, ExpectedAssistantProgramID: state.Key.ProgramID,
		HomeWorkspaceID: station.ID, ProjectWorkspaceID: project.ID,
	}
	// Home and project roles are separately revisioned, and the review action
	// differs for an optional Home role, so each group commits on its own.
	for _, target := range []workspace.AssistantRoleScope{workspace.AssistantRoleScopeHome, workspace.AssistantRoleScopeProject} {
		for _, optional := range []bool{false, true} {
			input := staffingInput{}
			for _, fill := range fills {
				if scopeByRole[fill.RoleID] != target || optionalByRole[fill.RoleID] != optional {
					continue
				}
				role := staffingRoleInput{
					RoleID: fill.RoleID, Name: fill.Name, Provider: fill.Provider, Model: fill.Model,
					ReasoningEffort: fill.ReasoningEffort, Appearance: fill.Appearance, SourceWitness: fill.SourceWitness,
				}
				if fill.Mode == StaffingModeBind {
					role.Mode = StaffingModeBind
					role.Provider, role.Model, role.ReasoningEffort, role.Appearance = "", "", "", nil
				}
				input.Roles = append(input.Roles, role)
			}
			if len(input.Roles) == 0 {
				continue
			}
			raw, marshalErr := json.Marshal(input)
			if marshalErr != nil {
				return ErrInvalid
			}
			reviewAction, commitAction := ActionReviewHomeStaffing, ActionAddHomeStaffing
			switch {
			case target == workspace.AssistantRoleScopeProject:
				reviewAction, commitAction = ActionReviewProjectStaffing, ActionAddProjectStaffing
			case optional:
				reviewAction, commitAction = ActionReviewOptionalHomeStaffing, ActionAddOptionalHomeStaffing
			}
			review, reviewErr := a.Review(ctx, scope, reviewAction, raw)
			if reviewErr != nil {
				return reviewErr
			}
			if _, commitErr := a.Commit(withStaffingRoleSources(ctx, input), scope, commitAction, raw, review); commitErr != nil {
				return commitErr
			}
		}
	}
	return nil
}

// UnstaffRoleFromWorkspace clears one role: the binding, the agent instance,
// and the workspace's snapshot of that agent are removed. The agent DEFINITION
// is never touched, whether this request created it or the user assigned one
// they already had (FR8, FR66) — clearing a role is not deleting an agent.
//
// Unlike staffing, this takes no review. Review exists so a user can see what
// a request will bring into existence before it does; a removal that creates
// nothing, deletes no definition, and is immediately reversible has nothing to
// disclose. It still respects the same binding-revision discipline as Commit,
// so a concurrent staffing cannot be silently overwritten.
//
// An equipped role (EquipHomeRole) is the exception to removing the instance:
// its holder was on the Home before the role, so it stays, put back as it was.
func (a *AssistantStaffingAdapter) UnstaffRoleFromWorkspace(_ context.Context, workspaceID, roleID string) error {
	roleID = strings.ToLower(strings.TrimSpace(roleID))
	if roleID == "" {
		return ErrInvalid
	}
	a.mu.Lock()
	defer a.mu.Unlock()

	owner, targetScope, err := a.workspaceRoleOwner(strings.TrimSpace(workspaceID))
	if err != nil {
		return err
	}
	declaredScope := workspace.AssistantRoleScope("")
	for _, role := range owner.declaration.Roles {
		if role.ID != roleID {
			continue
		}
		declaredScope = role.Scope
		if declaredScope == "" {
			declaredScope = workspace.AssistantRoleScopeProject
		}
		break
	}
	if declaredScope == "" || declaredScope != targetScope {
		return ErrInvalid
	}
	target := owner.station
	if targetScope == workspace.AssistantRoleScopeProject {
		target = owner.project
	}

	removedName := ""
	err = a.workspaces.Update(target.ID, func(current *workspace.Workspace) error {
		set := currentBindingSet(current, targetScope)
		kept := make([]workspace.AssistantRoleBinding, 0, len(set.Bindings))
		removedID := ""
		for _, binding := range set.Bindings {
			if binding.RoleID == roleID {
				removedName, removedID = binding.AgentName, binding.AgentInstanceID
				continue
			}
			kept = append(kept, binding)
		}
		if removedID == "" {
			return workspace.ErrAssistantBindingInvalid
		}
		// An equipped role (base-lead-is-your-manager) was taken on top of an
		// attachment that was already here: its holder stays, put back as it
		// was, and only the role leaves it.
		var equipped *workspace.AssistantEquippedRole
		if targetScope == workspace.AssistantRoleScopeHome {
			if record, ok := workspace.EquippedRecord(current.GetAssistantProgramState(), roleID); ok {
				if record.AgentInstanceID != removedID || !strings.EqualFold(record.AgentName, removedName) {
					return workspace.ErrAssistantBindingInvalid
				}
				equipped = &record
			}
		}
		instances := make([]workspace.AgentInstance, 0, len(current.GetAgentInstances()))
		for _, instance := range current.GetAgentInstances() {
			if instance.ID == removedID && equipped == nil {
				continue
			}
			instances = append(instances, instance)
		}
		if equipped != nil && !unequipSeat(instances, *equipped) {
			return workspace.ErrAssistantBindingInvalid
		}
		current.AgentInstances = instances
		set.StateRevision++
		set.Bindings = kept
		if targetScope == workspace.AssistantRoleScopeHome {
			programState := current.GetAssistantProgramState()
			programState.HomeBindings = set
			if strings.EqualFold(programState.PrimaryName, removedName) {
				programState.PrimaryName = ""
			}
			if equipped != nil {
				records := make([]workspace.AssistantEquippedRole, 0, len(programState.HomeEquipped))
				for _, record := range programState.HomeEquipped {
					if record.RoleID != roleID {
						records = append(records, record)
					}
				}
				programState.HomeEquipped = records
			}
			current.SetAssistantProgramState(programState)
		} else {
			currentLink := current.GetAssistantProjectLink()
			currentLink.ProjectBindings = set
			current.SetAssistantProjectLink(currentLink)
		}
		if equipped != nil {
			// Still on the team as itself, so still the workspace's way in.
			return nil
		}
		// The entry agent moves to whoever is still filling a role, so a
		// workspace with agents left in it is never dead (D3).
		if strings.EqualFold(current.EntryAgentName(), removedName) {
			next := ""
			if len(instances) > 0 {
				next = instances[0].Name
			}
			if err := current.SetEntryAgentName(next); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return ErrConflict
	}
	return nil
}

func currentBindingSet(current *workspace.Workspace, scope workspace.AssistantRoleScope) workspace.AssistantRoleBindingSet {
	if scope == workspace.AssistantRoleScopeHome {
		if state := current.GetAssistantProgramState(); state != nil {
			return state.HomeBindings
		}
		return workspace.AssistantRoleBindingSet{}
	}
	if link := current.GetAssistantProjectLink(); link != nil {
		return link.ProjectBindings
	}
	return workspace.AssistantRoleBindingSet{}
}

func (a *AssistantStaffingAdapter) ConsequenceObserved(action ActionID, read CanonicalStepRead) bool {
	if read.Staffing == nil {
		return false
	}
	scope, ok := staffingScopeForCommit(action)
	if !ok {
		return false
	}
	for _, current := range read.Staffing.Scopes {
		if current.Scope != scope {
			continue
		}
		if action == ActionAddOptionalHomeStaffing {
			for _, role := range current.Roles {
				if !role.Required && role.Configured {
					return true
				}
			}
			return false
		}
		return current.RequiredComplete
	}
	return false
}

func (a *AssistantStaffingAdapter) owner(scope ReadScope) (*staffingOwner, error) {
	if a == nil || a.workspaces == nil || scope.HomeWorkspaceID == "" || scope.ProjectWorkspaceID == "" {
		return nil, workspace.ErrAssistantProgramUnavailable
	}
	station, err := a.workspaces.Get(scope.HomeWorkspaceID)
	if err != nil || station == nil {
		return nil, workspace.ErrAssistantStationNotFound
	}
	state := station.GetAssistantProgramState()
	if state == nil || state.SchemaVersion < workspace.AssistantProgramStateSchemaVersion || state.Declaration == nil ||
		state.Key.OwnerUserID != scope.OwnerUserID || state.Key.ProgramID != scope.ExpectedAssistantProgramID {
		return nil, workspace.ErrAssistantProgramUnavailable
	}
	project, err := a.workspaces.Get(scope.ProjectWorkspaceID)
	if err != nil || project == nil {
		return nil, workspace.ErrAssistantProgramUnavailable
	}
	link := project.GetAssistantProjectLink()
	if link == nil || link.SchemaVersion < workspace.AssistantProjectLinkSchemaVersion || link.StationWorkspaceID != station.ID || link.Key.Normalize() != state.Key.Normalize() {
		return nil, workspace.ErrAssistantProgramVersionConflict
	}
	if !splitProjectRoleMirrorsAgree(a.workspaces, project, state, link) {
		return nil, errProjectRoleMirrorDiverged
	}
	if missingSplitProjectRoleSnapshot(state, link) {
		return nil, errProjectRoleSnapshotMissing
	}
	homeProviderAvailable, projectProviderAvailable := true, true
	if a.providerAvailable != nil && (state.HomeProvider != nil || link.ProjectProvider != nil) {
		homeProviderAvailable, projectProviderAvailable = a.providerAvailable(state.HomeProvider, link.ProjectProvider)
	}
	declaration := workspace.CloneAssistantProgramDeclaration(state.Declaration)
	if len(link.ProjectRoles) > 0 {
		seen := make(map[string]struct{}, len(declaration.Roles)+len(link.ProjectRoles))
		for _, role := range declaration.Roles {
			seen[role.ID] = struct{}{}
		}
		for _, role := range link.ProjectRoles {
			if role.Scope != workspace.AssistantRoleScopeProject {
				return nil, workspace.ErrAssistantProgramVersionConflict
			}
			if _, duplicate := seen[role.ID]; duplicate {
				return nil, workspace.ErrAssistantProgramVersionConflict
			}
			seen[role.ID] = struct{}{}
			declaration.Roles = append(declaration.Roles, role)
		}
	}
	return &staffingOwner{
		station: station, project: project, declaration: declaration,
		homeProviderAvailable: homeProviderAvailable, projectProviderAvailable: projectProviderAvailable,
	}, nil
}

// Staffing and Home-library projections use the same full child-link mirror
// guard; a folder-first role or binding write cannot be mistaken for an
// approved project declaration by either surface.
func splitProjectRoleMirrorsAgree(store workspace.Store, project *workspace.Workspace, state *workspace.AssistantProgramState, link *workspace.AssistantProjectLink) bool {
	if project == nil || state == nil || state.HomeProvider == nil || link == nil || link.ProjectProvider == nil {
		return true
	}
	return workspace.AssistantProjectLinkMirrorsAgree(store, project)
}

// A split project blueprint declares at least one required project role. Older
// children sometimes retained the Home and project provider pins but lost the
// blueprint's role snapshot on both the link and portable provenance. Never
// treat their empty project roster as completed staffing or fill roles from the
// Home. An owner-reviewed, exact-provider repair must restore the declaration
// before any ordinary staffing action can run.
func missingSplitProjectRoleSnapshot(state *workspace.AssistantProgramState, link *workspace.AssistantProjectLink) bool {
	if state == nil || state.Declaration == nil || state.HomeProvider == nil || link == nil || link.ProjectProvider == nil || len(link.ProjectRoles) != 0 {
		return false
	}
	for _, role := range state.Declaration.Roles {
		if role.Scope == workspace.AssistantRoleScopeProject {
			return false // Combined programs retain their own roster.
		}
	}
	return true
}

func roleTarget(owner *staffingOwner, targetScope workspace.AssistantRoleScope) *workspace.Workspace {
	if owner == nil {
		return nil
	}
	if targetScope == workspace.AssistantRoleScopeHome {
		return owner.station
	}
	return owner.project
}

func splitRoleRequiresPersonalSource(target *workspace.Workspace, targetScope workspace.AssistantRoleScope) bool {
	if target == nil {
		return false
	}
	if targetScope == workspace.AssistantRoleScopeHome {
		state := target.GetAssistantProgramState()
		return state != nil && state.HomeProvider != nil
	}
	link := target.GetAssistantProjectLink()
	return link != nil && link.ProjectProvider != nil
}

func (a *AssistantStaffingAdapter) staffingSkillAvailable(skill string, requirePersonal bool) bool {
	if a == nil || a.grants == nil {
		return false
	}
	if !requirePersonal {
		return a.grants.Available(skill)
	}
	personal, ok := a.grants.(PersonalStaffingToolGrants)
	return ok && personal.AvailablePersonal(skill)
}

func (a *AssistantStaffingAdapter) currentProjection(scope ReadScope, owner *staffingOwner) (*StaffingProjection, bool) {
	home, homeMalformed := a.currentScopeProjection(owner, workspace.AssistantRoleScopeHome, "")
	project, projectMalformed := a.currentScopeProjection(owner, workspace.AssistantRoleScopeProject, scope.SelectedModeID)
	return &StaffingProjection{Scopes: []StaffingScopeProjection{home, project}}, homeMalformed || projectMalformed
}

func (a *AssistantStaffingAdapter) currentScopeProjection(owner *staffingOwner, targetScope workspace.AssistantRoleScope, selectedModeID string) (StaffingScopeProjection, bool) {
	if owner == nil || owner.station == nil || owner.declaration == nil {
		return StaffingScopeProjection{}, true
	}
	if targetScope == workspace.AssistantRoleScopeHome {
		state := owner.station.GetAssistantProgramState()
		if state == nil {
			return StaffingScopeProjection{}, true
		}
		return a.scopeProjection(owner.station, owner.declaration, targetScope, state.HomeBindings, "", owner.homeProviderAvailable)
	}
	if targetScope != workspace.AssistantRoleScopeProject || owner.project == nil {
		return StaffingScopeProjection{}, true
	}
	link := owner.project.GetAssistantProjectLink()
	if link == nil {
		return StaffingScopeProjection{}, true
	}
	return a.scopeProjection(owner.project, owner.declaration, targetScope, link.ProjectBindings, selectedModeID, owner.projectProviderAvailable)
}

func (a *AssistantStaffingAdapter) scopeProjection(target *workspace.Workspace, declaration *workspace.AssistantProgramDeclaration, roleScope workspace.AssistantRoleScope, set workspace.AssistantRoleBindingSet, modeID string, providerAvailable bool) (StaffingScopeProjection, bool) {
	projection := StaffingScopeProjection{
		Scope: roleScope, WorkspaceID: target.ID, WorkspaceLabel: target.Name,
		BindingRevision: set.StateRevision, RuntimeReady: providerAvailable, ModelsReady: true,
		ToolGrantsReady: providerAvailable, SelectedModeID: modeID,
	}
	if roleScope == workspace.AssistantRoleScopeHome {
		projection.AuthorityBoundary = "Base roles receive no linked-child folders, MCP bindings, runtime grants, project entries, prompts, memories, task history, or live state."
	} else {
		projection.RuntimeReady = providerAvailable && strings.TrimSpace(modeID) != ""
		projection.AuthorityBoundary = "Project roles are bound only to this exact linked child and receive no Base or sibling state."
	}
	bindings := make(map[string]workspace.AssistantRoleBinding, len(set.Bindings))
	malformed := false
	for _, binding := range set.Bindings {
		if _, exists := bindings[binding.RoleID]; exists {
			malformed = true
		}
		bindings[binding.RoleID] = binding
	}
	instances := make(map[string]workspace.AgentInstance, len(target.GetAgentInstances()))
	for _, instance := range target.GetAgentInstances() {
		instances[instance.ID] = instance
	}
	projection.RequiredComplete = true
	for _, role := range declaration.Roles {
		if role.Scope != roleScope {
			continue
		}
		item := StaffingRoleProjection{RoleID: role.ID, Label: role.Label, Responsibility: role.Description, Required: role.Required, Primary: role.Primary, ToolGrants: append([]string(nil), role.Skills...)}
		requirePersonal := splitRoleRequiresPersonalSource(target, roleScope)
		for _, skill := range role.Skills {
			if !a.staffingSkillAvailable(skill, requirePersonal) {
				projection.ToolGrantsReady = false
			}
		}
		if binding, found := bindings[role.ID]; found {
			instance, instanceFound := instances[binding.AgentInstanceID]
			profile, snapshotFound, snapshotErr := a.workspaces.GetWorkspaceAgent(target.ID, binding.AgentName)
			if !instanceFound || instance.Name != binding.AgentName || snapshotErr != nil || !snapshotFound || profile == nil {
				malformed = true
			} else {
				item.Configured = true
				item.Bound = instance.RoleSource == workspace.RoleSourceAssigned
				item.ProfileName = binding.AgentName
				item.Provider = profile.Settings.Provider
				item.Model = profile.Settings.Model
				item.UsesDefaults = item.Provider == "" && item.Model == ""
				item.ChatAvailable = staffingModelAvailable(a.validate, item.Provider, item.Model)
				// A holder with no model of its own runs on Ori's default model
				// (no-model-hire-fallback): a Base's own manager leading it can be
				// one (base-lead-is-your-manager).
				if item.UsesDefaults && a.defaults != nil {
					provider, model := a.defaults()
					item.ChatAvailable = staffingModelAvailable(a.validate, provider, model)
				}
				if role.Required && !item.ChatAvailable {
					projection.ModelsReady = false
				}
			}
		}
		if role.Required && !item.Configured {
			projection.RequiredComplete = false
			projection.ModelsReady = false
		}
		projection.Roles = append(projection.Roles, item)
	}
	return projection, malformed
}

func (a *AssistantStaffingAdapter) reviewProjection(scope ReadScope, owner *staffingOwner, targetScope workspace.AssistantRoleScope, input staffingInput, optional bool) (*StaffingProjection, error) {
	target, malformed := a.currentScopeProjection(owner, targetScope, scope.SelectedModeID)
	if malformed {
		return nil, ErrConflict
	}
	target.ModelsReady = true
	if targetScope == workspace.AssistantRoleScopeHome {
		target.ToolGrantsReady = owner.homeProviderAvailable
	} else {
		target.ToolGrantsReady = owner.projectProviderAvailable
	}
	missing := make(map[string]workspace.AssistantProgramRoleSpec)
	for _, role := range owner.declaration.Roles {
		if role.Scope != targetScope || (targetScope == workspace.AssistantRoleScopeHome && role.Required == optional) {
			continue
		}
		configured := false
		for _, item := range target.Roles {
			if item.RoleID == role.ID {
				configured = item.Configured
				break
			}
		}
		if !configured {
			missing[role.ID] = role
		}
	}
	// A request may staff a SUBSET of the unfilled roles. It used to have to
	// staff every one of them, which is precisely what made "fill the Producer
	// today and the Mix Engineer next week" impossible: a role is a slot, and
	// leaving one empty is a supported outcome (FR7).
	//
	// Callers that do staff the complete set — StaffFromReviewedWorkspaceSetup
	// and the setup journey's own steps — are unaffected: they send exactly the
	// missing roles, which is still accepted. What stays rejected is a role
	// that is not missing at all, caught per entry below.
	if len(missing) == 0 || len(input.Roles) > len(missing) {
		return nil, ErrConflict
	}
	targetWorkspace := owner.station
	if targetScope == workspace.AssistantRoleScopeProject {
		targetWorkspace = owner.project
	}
	seenNames := make(map[string]struct{}, len(input.Roles))
	planned := make([]StaffingRoleProjection, 0, len(input.Roles))
	for index := range input.Roles {
		requested := &input.Roles[index]
		role, ok := missing[requested.RoleID]
		if !ok {
			return nil, ErrInvalid
		}
		delete(missing, requested.RoleID)
		nameKey := strings.ToLower(requested.Name)
		if _, duplicate := seenNames[nameKey]; duplicate {
			return nil, ErrConflict
		}
		seenNames[nameKey] = struct{}{}

		if requested.binds() {
			// The rule below — reject any name a profile already owns — is what
			// makes "assign the agent I already have" impossible, so it belongs
			// to create mode only (FR50). Bind inverts it: an existing profile
			// is the required input, and a missing one is the error.
			profile, found := a.profiles.GetAgent(requested.Name)
			if !found || profile == nil {
				return nil, ErrBoundAgentMissing
			}
			// One agent fills at most one role per workspace (FR25). An agent
			// already attached here would also fail the Commit's instance-name
			// guard, so refuse while the review can still explain itself.
			if workspaceNameExists(targetWorkspace, requested.Name) {
				return nil, ErrConflict
			}
			// A bound agent keeps its own provider, model, and tools; this
			// request neither sets nor grants anything on it. Report what it
			// actually has so the review is not a fiction.
			boundProvider := strings.TrimSpace(profile.Settings.Provider)
			boundModel := strings.TrimSpace(profile.Settings.Model)
			chatAvailable := staffingModelAvailable(a.validate, boundProvider, boundModel)
			if !chatAvailable && role.Required {
				target.ModelsReady = false
			}
			planned = append(planned, StaffingRoleProjection{
				RoleID: role.ID, Label: role.Label, Responsibility: role.Description, Required: role.Required, Primary: role.Primary,
				ProfileName: requested.Name, Provider: boundProvider, Model: boundModel,
				UsesDefaults: boundProvider == "" && boundModel == "", ChatAvailable: chatAvailable,
				Configured: false, Bound: true,
			})
			continue
		}

		if profileNameExists(a.profiles, requested.Name) || workspaceNameExists(owner.station, requested.Name) || workspaceNameExists(owner.project, requested.Name) {
			return nil, ErrConflict
		}
		explicitModel := requested.Provider != "" || requested.Model != ""
		if requested.Provider == "" && requested.Model == "" && a.defaults != nil {
			requested.Provider, requested.Model = a.defaults()
		}
		if requested.Provider == "" && requested.Model != "" {
			return nil, ErrInvalid
		}
		chatAvailable := staffingModelAvailable(a.validate, requested.Provider, requested.Model)
		if explicitModel && !chatAvailable {
			return nil, ErrInvalid
		}
		if !chatAvailable && role.Required {
			target.ModelsReady = false
		}
		requirePersonal := splitRoleRequiresPersonalSource(roleTarget(owner, targetScope), targetScope)
		for _, skill := range role.Skills {
			if !a.staffingSkillAvailable(skill, requirePersonal) {
				target.ToolGrantsReady = false
			}
		}
		planned = append(planned, StaffingRoleProjection{
			RoleID: role.ID, Label: role.Label, Responsibility: role.Description, Required: role.Required, Primary: role.Primary,
			ProfileName: requested.Name, Provider: requested.Provider, Model: requested.Model,
			UsesDefaults: requested.Provider == "" && requested.Model == "", ChatAvailable: chatAvailable,
			ToolGrants: append([]string(nil), role.Skills...), Configured: false,
		})
	}
	// Preserve declaration order in the review regardless of client input order.
	ordered := make([]StaffingRoleProjection, 0, len(planned))
	for _, role := range owner.declaration.Roles {
		for _, item := range planned {
			if item.RoleID == role.ID {
				ordered = append(ordered, item)
			}
		}
	}
	target.Roles = ordered
	return &StaffingProjection{Scopes: []StaffingScopeProjection{target}}, nil
}

func decodeStaffingInput(raw json.RawMessage) (staffingInput, error) {
	if len(bytes.TrimSpace(raw)) == 0 || len(raw) > MaxActionInputBytes {
		return staffingInput{}, ErrInvalid
	}
	var input staffingInput
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || len(input.Roles) == 0 || len(input.Roles) > maxStaffingRoles {
		return staffingInput{}, ErrInvalid
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return staffingInput{}, ErrInvalid
	}
	seen := make(map[string]struct{}, len(input.Roles))
	for index := range input.Roles {
		role := &input.Roles[index]
		role.RoleID = strings.ToLower(strings.TrimSpace(role.RoleID))
		role.Name = strings.TrimSpace(role.Name)
		role.Mode = strings.ToLower(strings.TrimSpace(role.Mode))
		role.Provider = strings.ToLower(strings.TrimSpace(role.Provider))
		role.Model = strings.TrimSpace(role.Model)
		requestedEffort := strings.TrimSpace(role.ReasoningEffort)
		role.ReasoningEffort = types.NormalizeReasoningEffort(requestedEffort)
		if requestedEffort != "" && role.ReasoningEffort == "" {
			return staffingInput{}, ErrInvalid
		}
		if role.Mode == StaffingModeCreate {
			role.Mode = ""
		}
		if role.Mode != "" && role.Mode != StaffingModeBind {
			return staffingInput{}, ErrInvalid
		}
		// Binding attaches an existing definition as it stands. Its provider and
		// model are the user's, set on /agents; accepting them here would look
		// like this request could change them, and it cannot.
		if role.binds() && (role.Provider != "" || role.Model != "" || role.ReasoningEffort != "" || role.Appearance != nil) {
			return staffingInput{}, ErrInvalid
		}
		if role.Appearance != nil {
			appearance, err := agentappearance.ValidateStaged(role.Appearance)
			if err != nil {
				return staffingInput{}, ErrInvalid
			}
			role.Appearance = appearance
		}
		if role.RoleID == "" || role.Name == "" || len(role.RoleID) > 80 || len(role.Name) > 80 || len(role.Provider) > 120 || len(role.Model) > 240 || strings.ContainsAny(role.Name, "\r\n\x00") {
			return staffingInput{}, ErrInvalid
		}
		if _, duplicate := seen[role.RoleID]; duplicate {
			return staffingInput{}, ErrInvalid
		}
		seen[role.RoleID] = struct{}{}
	}
	return input, nil
}

func staffingCommitForReview(action ActionID) (ActionID, workspace.AssistantRoleScope, bool) {
	switch action {
	case ActionReviewHomeStaffing:
		return ActionAddHomeStaffing, workspace.AssistantRoleScopeHome, true
	case ActionReviewProjectStaffing:
		return ActionAddProjectStaffing, workspace.AssistantRoleScopeProject, true
	case ActionReviewOptionalHomeStaffing:
		return ActionAddOptionalHomeStaffing, workspace.AssistantRoleScopeHome, true
	default:
		return "", "", false
	}
}

func staffingScopeForCommit(action ActionID) (workspace.AssistantRoleScope, bool) {
	switch action {
	case ActionAddHomeStaffing, ActionAddOptionalHomeStaffing:
		return workspace.AssistantRoleScopeHome, true
	case ActionAddProjectStaffing:
		return workspace.AssistantRoleScopeProject, true
	default:
		return "", false
	}
}

func isStaffingAction(action ActionID) bool {
	_, _, review := staffingCommitForReview(action)
	if review {
		return true
	}
	_, commit := staffingScopeForCommit(action)
	return commit
}

func staffingReason(err error) ReasonCode {
	switch {
	case errors.Is(err, errProjectRoleSnapshotMissing):
		return ReasonProjectRoleSnapshotMissing
	case errors.Is(err, errProjectRoleMirrorDiverged):
		return ReasonProjectRoleMirrorDiverged
	case errors.Is(err, workspace.ErrAssistantStationNotFound):
		return ReasonHomeUnavailable
	case errors.Is(err, workspace.ErrAssistantProgramVersionConflict):
		return ReasonAssistantProgramMismatch
	default:
		return ReasonStaffingRequired
	}
}

func profileNameExists(profiles store.Store, name string) bool {
	for _, existing := range profiles.ListAgents() {
		if strings.EqualFold(strings.TrimSpace(existing), name) {
			return true
		}
	}
	return false
}

func workspaceNameExists(target *workspace.Workspace, name string) bool {
	if target == nil {
		return false
	}
	for _, existing := range target.GetAgentInstances() {
		if strings.EqualFold(strings.TrimSpace(existing.Name), name) {
			return true
		}
	}
	return false
}

func staffingModelAvailable(validate StaffingModelValidator, provider, model string) bool {
	provider = strings.TrimSpace(provider)
	model = strings.TrimSpace(model)
	if provider == "" && model == "" {
		return false
	}
	if provider == "" {
		return false
	}
	return validate == nil || validate(provider, model) == nil
}

func equalStaffingProjection(left, right *StaffingProjection) bool {
	leftJSON, leftErr := json.Marshal(left)
	rightJSON, rightErr := json.Marshal(right)
	return leftErr == nil && rightErr == nil && string(leftJSON) == string(rightJSON)
}

func cloneStaffingProjection(source *StaffingProjection) *StaffingProjection {
	if source == nil {
		return nil
	}
	clone := &StaffingProjection{Scopes: make([]StaffingScopeProjection, len(source.Scopes))}
	copy(clone.Scopes, source.Scopes)
	for index := range clone.Scopes {
		clone.Scopes[index].Roles = append([]StaffingRoleProjection(nil), source.Scopes[index].Roles...)
		for roleIndex := range clone.Scopes[index].Roles {
			clone.Scopes[index].Roles[roleIndex].ToolGrants = append([]string(nil), source.Scopes[index].Roles[roleIndex].ToolGrants...)
		}
	}
	return clone
}

func validStaffingProjection(projection *StaffingProjection) bool {
	if projection == nil {
		return true
	}
	if len(projection.Scopes) == 0 || len(projection.Scopes) > 2 {
		return false
	}
	seenScopes := make(map[workspace.AssistantRoleScope]struct{}, len(projection.Scopes))
	for _, current := range projection.Scopes {
		if (current.Scope != workspace.AssistantRoleScopeHome && current.Scope != workspace.AssistantRoleScopeProject) ||
			strings.TrimSpace(current.WorkspaceID) == "" || len(current.WorkspaceID) > 160 || len(current.WorkspaceLabel) > 160 ||
			current.BindingRevision < 0 || len(current.Roles) > maxStaffingRoles || len(current.SelectedModeID) > 80 || len(current.AuthorityBoundary) > 600 {
			return false
		}
		if _, duplicate := seenScopes[current.Scope]; duplicate {
			return false
		}
		seenScopes[current.Scope] = struct{}{}
		seenRoles := make(map[string]struct{}, len(current.Roles))
		for _, role := range current.Roles {
			if strings.TrimSpace(role.RoleID) == "" || len(role.RoleID) > 80 || len(role.Label) > 160 || len(role.Responsibility) > 1000 || len(role.ProfileName) > 80 || len(role.Provider) > 120 || len(role.Model) > 240 || len(role.ToolGrants) > 16 {
				return false
			}
			if _, duplicate := seenRoles[role.RoleID]; duplicate {
				return false
			}
			seenRoles[role.RoleID] = struct{}{}
			for _, grant := range role.ToolGrants {
				if strings.TrimSpace(grant) == "" || len(grant) > 160 {
					return false
				}
			}
		}
	}
	return true
}

var _ JourneyActionAdapter = (*AssistantStaffingAdapter)(nil)
var _ CanonicalReader = (*AssistantStaffingAdapter)(nil)
