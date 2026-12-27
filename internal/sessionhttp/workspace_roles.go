package sessionhttp

import (
	"context"
	"net/http"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspaceroles"
)

// GetWorkspaceRoles handles GET /api/workspaces/{workspaceID}/roles.
//
// It returns the one roster projection both surfaces render (FR55): every role
// the workspace's blueprint declares, whether each is empty or filled, who
// fills it, and which agents are in the workspace without holding a role. It
// reads state and never staffs anything.
func (h *Handler) GetWorkspaceRoles(w http.ResponseWriter, r *http.Request) {
	workspaceID := strings.TrimSpace(r.PathValue("workspaceID"))
	if workspaceID == "" {
		_ = orihttp.RespondBadRequest(w, "workspace id is required")
		return
	}
	if h == nil || h.workspaceTaskStore == nil {
		_ = orihttp.RespondInternalError(w, "Workspace storage is unavailable")
		return
	}
	current, err := h.workspaceTaskStore.Get(workspaceID)
	if err != nil || current == nil {
		_ = orihttp.RespondNotFound(w, "Workspace not found")
		return
	}
	roster := h.buildWorkspaceRoster(current)
	_ = orihttp.RespondSuccess(w, map[string]any{"roles": roster})
}

// buildWorkspaceRoster assembles the roster input for one workspace: where its
// declared roles come from, who currently holds them, and how to resolve an
// agent's identity.
func (h *Handler) buildWorkspaceRoster(current *workspace.Workspace) workspaceroles.Roster {
	if hasDeferredGroupManager(current) {
		roles := workspaceroles.FromTemplateAgents(deferredGroupTeam(current.Name).Agents)
		// Never implicitly reuse a profile belonging to a previous group of
		// the same name. The commit still checks the person's chosen name.
		roles[0].Proposed.Name = h.proposeWorkspaceManagerName(current.Name)
		roles[0].Scope = workspaceroles.ScopeHome
		roles[0].Description = "The manager works with this group’s files and notes, not the contents of its member workspaces."
		solo := h.OwnsInterestBase(context.Background(), current)
		if solo {
			roles[0].Required = false
			roles[0].Description = "A manager can help with this Base’s files and shared notes. Private ideas and project files stay separate."
		}
		r := workspaceroles.Build(workspaceroles.Input{
			WorkspaceID: current.ID, ViewScope: workspaceroles.ScopeHome, Roles: roles,
			Attachments: workspaceRosterAttachments(current), ExplicitRoleIDs: true, Lookup: h.lookupRoleAgentIdentity,
		})
		r.ManagerSetupRequired = r.FilledCount == 0 && !solo
		return r
	}
	if uses, legacy := h.managerSlot(current); uses {
		in := managerRosterInput(current, legacy)
		in.Roles = workspaceroles.FromTemplateAgents(h.storedBlankWorkspaceTeam(current).Agents)
		in.Lookup = h.managerLookup(current, legacy)
		r := workspaceroles.Build(in)
		r.ManagerSetupRequired = r.FilledCount == 0 && !h.canVisitSolo(current)
		return r
	}
	roles, bindings, groupID := h.declaredWorkspaceRoles(current)
	return workspaceroles.Build(workspaceroles.Input{
		WorkspaceID:       current.ID,
		ViewScope:         workspaceRosterViewScope(current),
		GroupWorkspaceID:  groupID,
		Roles:             roles,
		Attachments:       workspaceRosterAttachments(current),
		Bindings:          bindings,
		EntryFillsPrimary: workspaceEntryIsPersonalAssistant(current),
		Lookup:            h.lookupRoleAgentIdentity,
	})
}

// Selection groups and interest Bases defer their manager until first use. Program Homes
// and groups with reviewed rosters keep their existing staffing contracts.
func hasDeferredGroupManager(ws *workspace.Workspace) bool {
	if ws == nil || ws.Kind != "group" || ws.GetAssistantProgramState() != nil || ws.GetAssistantProjectLink() != nil {
		return false
	}
	v, _ := ws.GetSharedData(deferredGroupManagerKey)
	return v == true
}

const groupManagerRoleID = "group-manager"

func deferredGroupTeam(name string) projecttemplates.Template {
	tpl := groupRosterTemplate(name)
	tpl.Agents[0].HostRoleID = groupManagerRoleID
	tpl.Agents[0].HostRoleLabel = "Group manager"
	tpl.Agents[0].HostRoleDescription = "Answers from this group's own files and notes and coordinates its specialists. The workspaces in the group stay separate."
	return tpl
}

// workspaceEntryIsPersonalAssistant reports whether the workspace is a Personal
// HQ built around the hired personal assistant. Its entry agent then holds the
// blueprint's Personal Chief of Staff slot under the user's chosen name (the
// session-store view of the same rule is personalhq.AssistantEntryInstance).
func workspaceEntryIsPersonalAssistant(current *workspace.Workspace) bool {
	if current == nil {
		return false
	}
	raw, ok := current.GetSharedData(personalhq.PersonalAssistantPresentationKey)
	return ok && raw != nil
}

// declaredWorkspaceRoles resolves the roles a workspace's blueprint declares,
// plus any legacy role→agent bindings that predate role ids on attachments.
//
// An assistant-program workspace declares slots directly. An ordinary
// blueprint declares a roster of agents, which FromTemplateAgents reads as
// slots. A workspace created from neither declares no roles at all — its
// agents all list under "Also in this workspace", which is the correct answer
// rather than an error.
func (h *Handler) declaredWorkspaceRoles(current *workspace.Workspace) ([]workspaceroles.Role, map[string]string, string) {
	if station, linkedChild, err := h.assistantProgramStation(current.ID); err == nil && station != nil {
		state := station.GetAssistantProgramState()
		// A project linked to a Home staffs its OWN project roles, never the
		// Home's: the Home's roles belong to the Home page and a linked child may
		// not fill them. The station's declaration lists the Home roles, so read
		// the roles this exact link snapshotted (as the assistant summary does).
		if linkedChild != nil {
			if link := linkedChild.GetAssistantProjectLink(); link != nil && len(link.ProjectRoles) > 0 {
				projectRoles := make([]workspace.AssistantProgramRoleSpec, 0, len(link.ProjectRoles))
				for _, role := range link.ProjectRoles {
					if role.Scope == workspace.AssistantRoleScopeProject {
						projectRoles = append(projectRoles, role)
					}
				}
				bindings := make(map[string]string, len(link.ProjectBindings.Bindings))
				for _, binding := range link.ProjectBindings.Bindings {
					bindings[binding.RoleID] = binding.AgentName
				}
				return workspaceroles.FromAssistantProgram(&workspace.AssistantProgramDeclaration{Roles: projectRoles}), bindings, station.ID
			}
		}
		if state != nil && state.Declaration != nil {
			bindings := make(map[string]string, len(state.HomeBindings.Bindings))
			for _, binding := range state.HomeBindings.Bindings {
				bindings[binding.RoleID] = binding.AgentName
			}
			if link := current.GetAssistantProjectLink(); link != nil {
				for _, binding := range link.ProjectBindings.Bindings {
					bindings[binding.RoleID] = binding.AgentName
				}
			}
			return workspaceroles.FromAssistantProgram(state.Declaration), bindings, station.ID
		}
	}

	provenance := h.workspaceTemplateProvenance(current)
	if provenance == nil || strings.TrimSpace(provenance.TemplateID) == "" {
		return nil, nil, ""
	}
	// A Blank workspace designated as an HQ keeps its original roster even
	// though it does not use the ordinary project's setup gate.
	if provenance.TemplateID == blankWorkspaceTemplateID {
		return workspaceroles.FromTemplateAgents(h.storedBlankWorkspaceTeam(current).Agents), blankLegacyRoleBindings(current), ""
	}
	// The ordinary roster is not snapshotted on the workspace, so it is read
	// back from the library. A blueprint that has since been removed or edited
	// simply yields fewer roles; the workspace's agents remain listed.
	tpl, err := h.resolveProjectTemplate(provenance.TemplateID, "")
	if err != nil {
		logger.Debug("Workspace roster could not resolve its blueprint",
			logger.Fields{"workspace": current.ID, "template": provenance.TemplateID, "error": err})
		return nil, nil, ""
	}
	return workspaceroles.FromTemplateAgents(tpl.Agents), nil, ""
}

// workspaceTemplateProvenance reads which blueprint a workspace came from.
//
// It must go through the canonical workspace.json record: TemplateProvenance
// has no SQLite column, so the primary-backed Get every other read uses
// reports it nil for every workspace, and the roster would show a blueprint
// workspace as declaring no roles at all. The plain record is still tried
// first so a store that cannot reach the folder (or a workspace built in
// memory by a test) keeps working.
func (h *Handler) workspaceTemplateProvenance(current *workspace.Workspace) *workspace.TemplateProvenance {
	if provenance := current.GetTemplateProvenance(); provenance != nil {
		return provenance
	}
	for _, candidate := range []workspace.Store{h.workspaceTaskStore, h.workspaceStore} {
		reader, ok := candidate.(folderWorkspaceReader)
		// A store field can hold a typed nil pointer, which satisfies the
		// interface and then panics on first use.
		if !ok || isNilPointer(reader) {
			continue
		}
		stored, err := reader.GetFolderWorkspace(current.ID)
		if err != nil || stored == nil {
			continue
		}
		if provenance := stored.GetTemplateProvenance(); provenance != nil {
			return provenance
		}
	}
	return nil
}

// workspaceRosterViewScope reports which role scope this workspace owns. Only
// a station (a workspace holding assistant-program state) owns home roles; a
// project sees them read-only (D2).
func workspaceRosterViewScope(current *workspace.Workspace) workspaceroles.Scope {
	if current.GetAssistantProgramState() != nil {
		return workspaceroles.ScopeHome
	}
	return workspaceroles.ScopeProject
}

// OrdinaryWorkspace is a workspace that is not a group, the Personal HQ, the
// personal assistant's own, a Home, or a project inside a Home. Those have
// their own staffing and folder flows; a folder linked to them stays a plain
// link (link-folder-look).
func (h *Handler) OrdinaryWorkspace(ws *workspace.Workspace) bool {
	return ws != nil && ws.Kind != "group" && ws.Designation != "personal_hq" && !workspaceEntryIsPersonalAssistant(ws) && !h.workspaceIsAssistantProgram(ws)
}

// LinkedLookOwner is who a linked folder's look belongs to: the workspace's
// owner, or the local user for a workspace saved without one.
func LinkedLookOwner(ws *workspace.Workspace) string {
	if ws == nil {
		return ""
	}
	if owner := strings.TrimSpace(ws.OwnerUserID); owner != "" {
		return owner
	}
	return userprofile.LocalUserID
}

// managerSlot is host policy for ordinary projects. HQ, groups and linked or
// specialized projects have their own staffing and recovery flows.
func (h *Handler) managerSlot(ws *workspace.Workspace) (uses, legacy bool) {
	if !h.OrdinaryWorkspace(ws) {
		return false, false
	}
	p := h.workspaceTemplateProvenance(ws)
	if p == nil || p.TemplateID == "" {
		return true, true
	}
	return p.TemplateID == blankWorkspaceTemplateID, false
}

func managerRosterInput(ws *workspace.Workspace, legacy bool) workspaceroles.Input {
	return workspaceroles.Input{
		WorkspaceID: ws.ID, Roles: blankWorkspaceRoles(), Attachments: workspaceRosterAttachments(ws),
		Bindings: blankLegacyRoleBindings(ws), EntryFillsPrimary: legacy,
	}
}

func (h *Handler) managerLookup(ws *workspace.Workspace, legacy bool) func(string) (workspaceroles.AgentIdentity, bool) {
	if legacy && h.workspaceTaskStore != nil {
		// Older projects can have an entry agent saved only in the workspace.
		return func(name string) (workspaceroles.AgentIdentity, bool) {
			if identity, ok := h.lookupRoleAgentIdentity(name); ok {
				return identity, true
			}
			a, ok, err := h.workspaceTaskStore.GetWorkspaceAgent(ws.ID, name)
			if err != nil || !ok || a == nil {
				return workspaceroles.AgentIdentity{}, false
			}
			return workspaceroles.AgentIdentity{Name: name, Role: string(a.Role), Appearance: a.Appearance.Clone()}, true
		}
	}
	return h.lookupRoleAgentIdentity
}

const manualWorkspaceKey = "manual_agentless_workspace"

// The new name form explicitly defers staffing. A person can manage files
// there without hiring; this is not permission to execute agent work.
func manualWorkspace(ws *workspace.Workspace) bool {
	manual, _ := ws.GetSharedData(manualWorkspaceKey)
	return ws.Kind != "group" && manual == true && len(ws.GetAgentInstances()) == 0
}

func (h *Handler) NeedsManagerSetupForVisit(ws *workspace.Workspace) bool {
	return !h.canVisitSolo(ws) && h.NeedsManagerSetup(ws)
}

// Quick setup lets the owner leave a role open. Only the visit and the
// corresponding roster display use this exception. Agent execution still
// checks NeedsManagerSetup, and hiring still requires the original review.
func (h *Handler) canVisitSolo(ws *workspace.Workspace) bool {
	if manualWorkspace(ws) || h.OwnsInterestBase(context.Background(), ws) {
		return true
	}
	if ws.SharedData[workspace.EverydayVacancyKey] == nil || h.folderManager == nil ||
		ws.ParentID != "" || ws.OwnerUserID != userprofile.LocalUserID || !h.OrdinaryWorkspace(ws) {
		return false
	}
	ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
	if err != nil || ref == nil || ref.WorkspaceID != ws.ID || ref.Purpose != "" {
		return false
	}
	key := h.knownAnchorKind(ws, ref)
	if key == "" {
		return h.openPlaceRole(ws, ws.OwnerUserID)
	}
	identity, _ := ws.SharedData[everydayRootKey].(string)
	row := everydayFolder{Key: key, Path: ref.Path, identity: identity}
	hq := h.folderManager.EverydayHQ(context.Background(), ws.OwnerUserID)
	return identity != "" && row.vacancy(ws, ws.OwnerUserID, hq) != ""
}

// NeedsManagerSetup checks the manager requirement for agent work.
// A specialist or a stale role binding cannot substitute for the manager.
func (h *Handler) NeedsManagerSetup(ws *workspace.Workspace) bool {
	if hasDeferredGroupManager(ws) {
		holder := currentRoleHolder(ws, groupManagerRoleID)
		if holder == "" {
			return true
		}
		_, found := h.lookupRoleAgentIdentity(holder)
		return !found
	}
	uses, legacy := h.managerSlot(ws)
	if !uses {
		return false
	}
	// The scheduler needs only the holder, not the proposed name or the
	// appearance of every other agent attached to the project.
	holder := workspaceroles.Build(managerRosterInput(ws, legacy)).EntryAgentName
	if holder == "" {
		return true
	}
	_, found := h.managerLookup(ws, legacy)(holder)
	return !found
}

func blankLeadVacant(current *workspace.Workspace) bool {
	// Use the same legacy-holder inference as the visible roster, but do not
	// look up profiles under the staffing write guard. Even a stale holder
	// must be cleared before this slot can be filled.
	roster := workspaceroles.Build(managerRosterInput(current, false))
	return roster.FilledCount == 0
}

// blankLegacyRoleBindings reports who held an existing Blank workspace's lead
// slot under a role id an earlier Blank roster derived from the former
// assistant's name. Returned as roster bindings, the same mechanism that reads
// pre-role-id records, so the holder stays in the manager slot (or shows as a
// stale holder to clear) instead of moving to "Also in this workspace". It is
// a read: the stored attachment keeps its role id.
func blankLegacyRoleBindings(current *workspace.Workspace) map[string]string {
	for _, instance := range current.GetAgentInstances() {
		if isLegacyBlankRoleID(instance.RoleID) && strings.TrimSpace(instance.Name) != "" {
			return map[string]string{blankManagerRoleID: strings.TrimSpace(instance.Name)}
		}
	}
	return nil
}

func workspaceRosterAttachments(current *workspace.Workspace) []workspaceroles.Attachment {
	instances := current.GetAgentInstances()
	attachments := make([]workspaceroles.Attachment, 0, len(instances))
	for _, instance := range instances {
		// A Base's own manager holding its lead on top of its own definition
		// (base-lead-is-your-manager) reads as that, never as a new agent.
		_, equipped := workspace.EquippedHomeRole(current, instance.Name)
		attachments = append(attachments, workspaceroles.Attachment{
			Name:       instance.Name,
			RoleID:     instance.RoleID,
			RoleSource: instance.RoleSource,
			EntryPoint: instance.EntryPoint,
			Equipped:   equipped,
		})
	}
	return attachments
}

// lookupRoleAgentIdentity resolves a saved agent definition's identity. A name
// with no definition behind it reports missing, which is how a role whose
// agent was deleted on /agents shows as empty again (FR42).
func (h *Handler) lookupRoleAgentIdentity(name string) (workspaceroles.AgentIdentity, bool) {
	if h == nil || h.agentStore == nil {
		return workspaceroles.AgentIdentity{}, false
	}
	ag, found := h.agentStore.GetAgent(name)
	if !found || ag == nil {
		return workspaceroles.AgentIdentity{}, false
	}
	return workspaceroles.AgentIdentity{
		Name:       name,
		Role:       string(ag.Role),
		Appearance: ag.Appearance.Clone(),
	}, true
}
