package sessionhttp

import (
	"context"
	"net/http"
	"reflect"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/agent"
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
	return p != nil && p.PluginID == "reaper-plugin" && p.BlueprintID == "reaper-studio" && p.BlueprintVersion == 2 &&
		t.AssistantProject.IsResource() && t.AssistantProject.ID == "reaper-studio-team"
}

type catalogAssignment struct {
	assistantReview
	Assigned bool   `json:"assigned"`
	Studio   string `json:"studio,omitempty"`
	caller   resourcecatalog.LookupCaller
	link     *workspace.AssistantProjectLink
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
	if !workspace.AssistantProjectLinkIsResource(link) || link.Key.Normalize().OwnerUserID != owner {
		return projectlibrary.Scope{}, false
	}
	key := link.Key.Normalize()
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
		!reflect.DeepEqual(link.HomeProvider, state.HomeProvider) || !reflect.DeepEqual(link.ProjectProvider, &base.pair.studio) || !reflect.DeepEqual(link.ProjectRoles, []workspace.AssistantProgramRoleSpec{base.pair.studioRole}) {
		return catalogAssignment{}, errAdviceChanged
	}
	plan := catalogAssignment{assistantReview: base, Studio: ws.Name, link: link}
	bindings := link.ProjectBindings.Bindings
	if len(bindings) > 1 {
		return catalogAssignment{}, errAdviceChanged
	}
	for _, b := range bindings {
		if b.RoleID != base.pair.studioRole.ID || !base.Hired || b.AgentName != base.Name || b.CatalogHireID != base.identity || b.AgentInstanceID == "" {
			return catalogAssignment{}, errAdviceChanged
		}
		plan.Assigned = true
		plan.caller = resourcecatalog.LookupCaller{WorkspaceID: id, AgentInstanceID: b.AgentInstanceID, AgentName: b.AgentName}
	}
	matches := 0
	for _, inst := range ws.GetAgentInstances() {
		if inst.RoleID != base.pair.studioRole.ID && !strings.EqualFold(inst.Name, base.Name) {
			continue
		}
		if !plan.Assigned || !inst.CatalogOnly || inst.ID != plan.caller.AgentInstanceID || inst.Name != base.Name || inst.RoleID != base.pair.studioRole.ID {
			return catalogAssignment{}, errAdviceChanged
		}
		matches++
	}
	if plan.Assigned && matches != 1 {
		return catalogAssignment{}, errAdviceChanged
	}
	plan.Review, err = digestJSON([]any{base.Review, id, ws.Name, link, ws.GetAgentInstances()})
	return plan, err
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
			fresh.pair.studio != plan.pair.studio || !reflect.DeepEqual(fresh.link, plan.link) {
			return errAdviceChanged
		}
		plan = fresh
	}
	role := plan.pair.studioRole
	return store.WithStaffingProfiles(ctx, h.agentStore, []store.StaffingSelection{plan.source}, func(profiles map[string]*agent.Agent) error {
		root := profiles[plan.Name]
		if root == nil || root.Settings.Provider != plan.Provider || root.Settings.Model != plan.Model {
			return errAdviceChanged
		}
		return workspace.UpdateStaffingBindings(h.workspaceTaskStore, id, func(current *workspace.Workspace) error {
			link := current.GetAssistantProjectLink()
			if current.OwnerUserID != scope.OwnerUserID || current.Status == workspace.StatusTrashed || current.Status == workspace.StatusMissing || !reflect.DeepEqual(plan.link, link) {
				return errAdviceChanged
			}
			for _, i := range current.GetAgentInstances() {
				if i.RoleID == role.ID || strings.EqualFold(i.Name, plan.Name) {
					return errAdviceChanged
				}
			}
			// A new, constrained attachment, not a copy of the song's prompt,
			// credentials, default toolbox, native tools or message history.
			off := false
			local := &agent.Agent{Role: types.AgentRole(role.Role), Settings: types.Settings{Provider: plan.Provider, Model: plan.Model, SystemPrompt: role.SystemPrompt, AllowWebSearch: &off}}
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
			instance := workspace.AgentInstance{ID: uuid.NewString(), Name: plan.Name, InstanceNumber: 1, NodeID: "assistant-" + role.ID, RoleID: role.ID, Role: role.Label, Description: role.Description, RoleSource: workspace.RoleSourceAssigned, CatalogOnly: true, EntryPoint: true, CreatedAt: time.Now().UTC()}
			current.AgentInstances = append(current.AgentInstances, instance)
			link.ProjectBindings = workspace.AssistantRoleBindingSet{StateRevision: link.ProjectBindings.StateRevision + 1, Bindings: []workspace.AssistantRoleBinding{{RoleID: role.ID, AgentName: plan.Name, AgentInstanceID: instance.ID, CatalogHireID: plan.identity}}}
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
	if len(req.Review) != 64 || len(req.Question) > 4000 || !((req.Action == "assign" && req.Question == "") || (req.Action == "ask" && req.Question != "")) {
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
