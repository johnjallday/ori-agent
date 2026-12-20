package sessionhttp

import (
	"context"
	"net/http"
	"reflect"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/resourcecatalog"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func separateCatalogStaffing(t projecttemplates.Template) bool {
	p := t.PluginOwner
	if p == nil || !t.AssistantProject.IsResource() {
		return false
	}
	spec, ok := folderdigest.SharedAssistantForReader(p.PluginID)
	return ok && p.BlueprintID == spec.Catalog.BlueprintID && p.BlueprintVersion == spec.Catalog.Version && t.AssistantProject.ID == spec.Catalog.TeamID
}

type catalogAssignment struct {
	assistantReview
	Assigned       bool   `json:"assigned"`
	Studio         string `json:"studio,omitempty"`
	Previous       string `json:"previous,omitempty"`
	previousID     string
	resumeID       string
	previousSource store.StaffingSelection
	seat           string
	caller         resourcecatalog.LookupCaller
	link           *workspace.AssistantProjectLink
}

func (h *Handler) catalogScope(r *http.Request) (projectlibrary.Scope, bool) {
	if h.workspaceTaskStore == nil || h.currentUserID == nil || h.projectStaffing == nil {
		return projectlibrary.Scope{}, false
	}
	owner, err := h.currentUserID(r.Context())
	if err != nil || owner == "" {
		return projectlibrary.Scope{}, false
	}
	ws, err := h.workspaceTaskStore.Get(r.PathValue("workspaceID"))
	if err != nil || ws == nil || ws.OwnerUserID != owner {
		return projectlibrary.Scope{}, false
	}
	link := ws.GetAssistantProjectLink()
	if !workspace.AssistantProjectLinkIsResource(link) {
		return projectlibrary.Scope{}, false
	}
	key, p := link.Key.Normalize(), link.ProjectProvider
	spec, ok := folderdigest.SharedAssistantForHome(key.PluginID, key.ProgramID)
	if !ok || key.OwnerUserID != owner || p.PluginID != spec.PluginID || p.BlueprintID != spec.Catalog.BlueprintID || p.ProjectTeamID != spec.Catalog.TeamID {
		return projectlibrary.Scope{}, false
	}
	return projectlibrary.Scope{OwnerUserID: owner, HomeID: link.StationWorkspaceID, ProviderID: key.PluginID, ProgramID: key.ProgramID}, true
}

// reviewCatalog resolves the Studio from this Base's current attachment,
// rather than using a caller-supplied workspace as evidence of membership.
func (h *Handler) reviewCatalog(ctx context.Context, scope projectlibrary.Scope, id string) (catalogAssignment, error) {
	base := h.reviewAssistant(ctx, scope)
	if base.Review == "" {
		return catalogAssignment{assistantReview: base}, errAdviceChanged
	}
	ws, err := workspace.NewAssistantProgramStore(h.workspaceTaskStore).ActiveResourceWorkspace(scope.HomeID, &base.pair.studio)
	if err != nil || ws == nil || ws.ID != id || ws.OwnerUserID != scope.OwnerUserID || !workspace.AssistantProjectLinkMirrorsAgree(h.workspaceTaskStore, ws) {
		return catalogAssignment{}, errAdviceChanged
	}
	link := ws.GetAssistantProjectLink()
	home, err := h.workspaceTaskStore.Get(scope.HomeID)
	state := homeState(home, err)
	if state == nil || link == nil || link.ID != workspace.AssistantProjectLinkID(scope.HomeID, id) || link.StateRevision < 1 || link.StationWorkspaceID != scope.HomeID || link.Key.Normalize() != state.Key.Normalize() ||
		!reflect.DeepEqual(link.HomeProvider, state.HomeProvider) || !h.compatibleCatalogChild(ws, base.pair.studio, base.pair.studioRole) {
		return catalogAssignment{}, errAdviceChanged
	}
	plan := catalogAssignment{assistantReview: base, Studio: ws.Name, link: link, seat: catalogSeat(ws)}
	if plan.seat == "" {
		return catalogAssignment{}, errAdviceChanged
	}
	bindings := link.ProjectBindings.Bindings
	if len(bindings) > 1 {
		return catalogAssignment{}, errAdviceChanged
	}
	// Disconnect removes the link, not the instance. Reuse only the exact
	// restricted seat, with a new review before restoring its binding.
	if len(bindings) == 0 && ws.EntryAgentName() != "" {
		instances := ws.GetAgentInstances()
		if !base.Hired || ws.EntryAgentName() != base.Name || len(instances) != 1 || !instances[0].CatalogOnly ||
			instances[0].CatalogHireID != base.identity || instances[0].ID == "" || instances[0].RoleSource != workspace.RoleSourceAssigned {
			return catalogAssignment{}, errAdviceChanged
		}
		plan.resumeID = instances[0].ID
	}
	for _, b := range bindings {
		if b.RoleID != base.pair.studioRole.ID {
			return catalogAssignment{}, errAdviceChanged
		}
		if b.CatalogHireID == "" {
			if !h.reviewPreviousCatalog(ctx, ws, &plan, b) {
				plan.Review = ""
				plan.Notice = "The Studio assignment is customized or cannot be verified. It stays in place. Review the workspace role before making a change."
				return plan, errAdviceChanged
			}
			continue
		}
		if !base.Hired || b.AgentName != base.Name || b.CatalogHireID != base.identity || b.AgentInstanceID == "" {
			return catalogAssignment{}, errAdviceChanged
		}
		plan.Assigned = true
		plan.caller = resourcecatalog.LookupCaller{OwnerUserID: scope.OwnerUserID, WorkspaceID: id, AgentInstanceID: b.AgentInstanceID, AgentName: b.AgentName}
	}
	matches := 0
	for _, inst := range ws.GetAgentInstances() {
		if plan.previousID != "" && inst.ID == plan.previousID {
			matches++
			continue
		}
		if inst.RoleID != base.pair.studioRole.ID && !strings.EqualFold(inst.Name, base.Name) && (plan.Previous == "" || !strings.EqualFold(inst.Name, plan.Previous)) {
			continue
		}
		if !inst.CatalogOnly || inst.CatalogHireID != base.identity || inst.Name != base.Name || inst.RoleID != base.pair.studioRole.ID || inst.CustomInstructions != "" {
			return catalogAssignment{}, errAdviceChanged
		}
		if plan.resumeID != "" && inst.ID == plan.resumeID {
			continue
		}
		if !plan.Assigned || inst.ID != plan.caller.AgentInstanceID {
			return catalogAssignment{}, errAdviceChanged
		}
		matches++
	}
	if matches != len(bindings) {
		return catalogAssignment{}, errAdviceChanged
	}
	local, exists, err := h.workspaceTaskStore.GetWorkspaceAgent(id, plan.Name)
	if (plan.Assigned || plan.resumeID != "") && exists && local != nil {
		// A local selection is authoritative. Never silently fall back to
		// the Base model, or import a different prompt or tool policy.
		plan.Provider, plan.Model, plan.chat = h.adviceModel(plan.Name, local.Settings.Provider, local.Settings.Model, false)
	}
	if err != nil || plan.chat == nil || ((plan.Assigned || plan.resumeID != "") && !exists) || (exists && (local == nil || local.Status == types.AgentStatusDisabled || !reflect.DeepEqual(local.Settings, plan.localProfile().Settings))) {
		plan.Review = ""
		plan.Notice = "A saved Studio profile is unavailable or has different settings. Nothing was replaced. Review the workspace team."
		return plan, errAdviceChanged
	}
	plan.Review, err = digestJSON([]any{base.Review, plan.seat, plan.previousSource.Witness, plan.Provider, plan.Model})
	return plan, err
}

// localProfile is deliberately built from an allowlist. Never copy song
// instructions, credentials, native tools, default toolbox or history.
func (p catalogAssignment) localProfile() *agent.Agent {
	role := p.pair.studioRole
	off := false
	return &agent.Agent{Role: types.AgentRole(role.Role), Settings: types.Settings{
		Provider: p.Provider, Model: p.Model, SystemPrompt: role.SystemPrompt, AllowWebSearch: &off,
	}}
}

func (h *Handler) assignCatalog(ctx context.Context, tx *projectstaffing.Tx, scope projectlibrary.Scope, id string, plan catalogAssignment) error {
	if plan.Assigned {
		return nil
	}
	if !plan.Hired {
		if err := h.hireReviewedAdvisor(ctx, tx, plan.assistantReview); err != nil {
			return err
		}
		fresh, err := h.reviewCatalog(ctx, scope, id)
		if err != nil || !fresh.Hired || fresh.Name != plan.Name || fresh.Provider != plan.Provider || fresh.Model != plan.Model ||
			fresh.pair.studio != plan.pair.studio || fresh.seat != plan.seat || fresh.previousSource != plan.previousSource {
			return errAdviceChanged
		}
		plan = fresh
	}
	role := plan.pair.studioRole
	sources := []store.StaffingSelection{plan.source}
	if plan.Previous != "" {
		sources = append(sources, plan.previousSource)
	}
	return store.WithStaffingProfiles(ctx, h.agentStore, sources, func(profiles map[string]*agent.Agent) error {
		root := profiles[plan.Name]
		if root == nil || (plan.resumeID == "" && (root.Settings.Provider != plan.Provider || root.Settings.Model != plan.Model)) {
			return errAdviceChanged
		}
		return workspace.UpdateStaffingBindings(h.workspaceTaskStore, id, func(current *workspace.Workspace) error {
			link := current.GetAssistantProjectLink()
			if link == nil || plan.seat == "" || catalogSeat(current) != plan.seat {
				return errAdviceChanged
			}
			if plan.Previous != "" && !h.previousCatalogIntact(id, plan, profiles[plan.Previous]) {
				return errAdviceChanged
			}
			local := plan.localProfile()
			old, exists, err := h.workspaceTaskStore.GetWorkspaceAgent(id, plan.Name)
			if err != nil {
				return err
			}
			if exists {
				// A retry may see a snapshot written just before a failed bind.
				if old == nil || old.Status == types.AgentStatusDisabled || !reflect.DeepEqual(old.Settings, local.Settings) {
					return errAdviceChanged
				}
			} else if err := h.workspaceTaskStore.SaveWorkspaceAgent(id, plan.Name, local); err != nil {
				return err
			}
			instance := workspace.AgentInstance{
				ID: uuid.NewString(), Name: plan.Name, InstanceNumber: 1, NodeID: "assistant-" + role.ID,
				RoleID: role.ID, Role: role.Label, Description: role.Description, RoleSource: workspace.RoleSourceAssigned,
				CatalogOnly: true, CatalogHireID: plan.identity, EntryPoint: true, CreatedAt: time.Now().UTC(),
			}
			if plan.resumeID != "" {
				instance.ID = plan.resumeID
			} else if plan.Previous == "" {
				current.AgentInstances = append(current.AgentInstances, instance)
			} else {
				// Replace only the reviewed instance. Neither the old snapshot
				// nor its definition, sessions or credentials are copied or deleted.
				for i, prior := range current.AgentInstances {
					if prior.ID == plan.previousID {
						current.AgentInstances[i] = instance
					}
				}
			}
			link.ProjectBindings = workspace.AssistantRoleBindingSet{
				StateRevision: link.ProjectBindings.StateRevision + 1,
				Bindings:      []workspace.AssistantRoleBinding{{RoleID: role.ID, AgentName: plan.Name, AgentInstanceID: instance.ID, CatalogHireID: plan.identity}},
			}
			current.SetAssistantProjectLink(link)
			return current.SetEntryAgentName(plan.Name)
		})
	})
}

// CatalogAssistant never creates or approves a source. A vacant catalog is
// useful on its own; staffing requires a separate, exact owner confirmation.
func (h *Handler) CatalogAssistant(w http.ResponseWriter, r *http.Request) {
	scope, ok := h.catalogScope(r)
	if !ok || r.URL.RawQuery != "" {
		_ = orihttp.RespondNotFound(w, "Catalog assistant unavailable")
		return
	}
	id := r.PathValue("workspaceID")
	ctx := r.Context()
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodGet {
		plan, err := h.reviewCatalog(ctx, scope, id)
		if err != nil && plan.Notice == "" {
			_ = orihttp.RespondNotFound(w, "Catalog assistant unavailable")
			return
		}
		_ = orihttp.RespondSuccess(w, plan)
		return
	}
	var req assistantAction
	if !decodeStrictAction(w, r, &req, "Invalid catalog request") {
		return
	}
	req.Question = strings.TrimSpace(req.Question)
	if !req.valid("assign") {
		_ = orihttp.RespondBadRequest(w, "Choose one catalog action.")
		return
	}
	var plan catalogAssignment
	err := h.projectStaffing.WithHome(scope.HomeID, func(tx *projectstaffing.Tx) error {
		current, err := h.reviewCatalog(ctx, scope, id)
		if err != nil || current.Review != req.Review {
			return errAdviceChanged
		}
		if req.Action == "assign" {
			return h.assignCatalog(ctx, tx, scope, id, current)
		}
		if !current.Assigned {
			return errAdviceChanged
		}
		plan = current
		return nil
	})
	if err != nil {
		_ = orihttp.RespondConflict(w, "The team or assignment changed. Review again.")
		return
	}
	if req.Action == "assign" {
		fresh, err := h.reviewCatalog(ctx, scope, id)
		if err != nil || !fresh.Assigned {
			_ = orihttp.RespondConflict(w, "Check the saved assignment and try again.")
			return
		}
		_ = orihttp.RespondSuccess(w, fresh)
		return
	}
	h.answerCatalog(w, r, scope, plan, req.Question)
}
