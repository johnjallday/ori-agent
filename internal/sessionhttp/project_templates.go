package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/blueprintreadiness"
	"github.com/johnjallday/ori-agent/internal/grouprequirements"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/session"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// workspaceSharedDataProjectDirectoryIDKey mirrors projecttemplates.ProjectDirectoryIDKey
// so this package and the workspace_create_project chat tool agree on the
// SharedData key used to record a workspace's project directory.
const workspaceSharedDataProjectDirectoryIDKey = projecttemplates.ProjectDirectoryIDKey

// resolveProjectTemplate picks the requested template: a library ID when
// templateID is set, otherwise an arbitrary folder path (the "Choose folder…"
// escape hatch).
//
// Note: templatePath is not restricted to the templates library — LoadFolder
// will os.Stat and later copy from any absolute path the caller supplies.
// That is acceptable for this admin-facing, local-first, single-user app
// (the caller already has filesystem access), but this endpoint and
// LoadFolder should not be exposed to untrusted callers without adding a
// path allowlist/containment check.
// BlueprintInstalled reports whether a blueprint id resolves on this install,
// through the same resolver creation uses, so a caller can fall back to the
// blank workspace before opening the creator.
func (h *Handler) BlueprintInstalled(templateID string) bool {
	if h == nil || strings.TrimSpace(templateID) == "" {
		return false
	}
	_, err := h.resolveProjectTemplate(templateID, "")
	return err == nil
}

var errFilingRetired = errors.New("this blueprint is retired; choose another blueprint or a blank workspace")

func (h *Handler) filingRetired() bool {
	if h.templateCapabilityService == nil {
		return true
	}
	def, ok := h.templateCapabilityService.Registry().Definition("file-janitor")
	return !ok || def.ManagementOnly
}

func (h *Handler) resolveProjectTemplate(templateID, templatePath string) (projecttemplates.Template, error) {
	tpl, err := h.lookupProjectTemplate(templateID, templatePath)
	if (isReviewedJanitorBlueprint(strings.ToLower(strings.TrimSpace(templateID))) || tpl.UsesFiling()) && h.filingRetired() {
		return projecttemplates.Template{}, errFilingRetired
	}
	return tpl, err
}

func (h *Handler) lookupProjectTemplate(templateID, templatePath string) (projecttemplates.Template, error) {
	if h.projectTemplateResolver != nil {
		return h.projectTemplateResolver(templateID, templatePath)
	}
	switch {
	case strings.TrimSpace(templateID) != "":
		if h.templatesRootResolver == nil {
			return projecttemplates.Template{}, fmt.Errorf("templates library is not configured")
		}
		return projecttemplates.FindLibraryTemplate(h.templatesRootResolver(), templateID)
	case strings.TrimSpace(templatePath) != "":
		return projecttemplates.LoadFolder(templatePath)
	default:
		return projecttemplates.Template{}, fmt.Errorf("no template specified")
	}
}

type templateFolderReview struct {
	Path         string                       `json:"path"`
	SourceDigest string                       `json:"source_digest"`
	Template     projecttemplates.Template    `json:"template"`
	Readiness    blueprintreadiness.Readiness `json:"readiness"`
}

func (h *Handler) handleTemplateAgentPlan(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}

	var req struct {
		TemplateID       string `json:"template_id,omitempty"`
		TemplatePath     string `json:"template_path,omitempty"`
		Blank            bool   `json:"blank,omitempty"`
		GroupRoster      bool   `json:"group_roster,omitempty"`
		GroupName        string `json:"group_name,omitempty"`
		GroupComposition string `json:"group_composition,omitempty"`
		// WorkspaceName names the Blank workspace being created; its manager
		// is proposed from it.
		WorkspaceName string `json:"workspace_name,omitempty"`
		GuidedPurpose string `json:"guided_purpose,omitempty"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if strings.TrimSpace(req.TemplateID) != "" && strings.TrimSpace(req.TemplatePath) != "" {
		_ = orihttp.RespondBadRequest(w, "specify either template_id or template_path, not both")
		return
	}
	if req.GuidedPurpose != "" && (req.GuidedPurpose != documentsPurpose || !req.Blank || req.GroupRoster || req.TemplateID != "" || req.TemplatePath != "") {
		_ = orihttp.RespondBadRequest(w, "guided_purpose requires the Documents suggestion and a Blank workspace")
		return
	}
	if req.GroupRoster && (strings.TrimSpace(req.TemplateID) != "" || strings.TrimSpace(req.TemplatePath) != "") {
		_ = orihttp.RespondBadRequest(w, "group_roster cannot be combined with a project template")
		return
	}
	if strings.TrimSpace(req.TemplateID) == "" && strings.TrimSpace(req.TemplatePath) == "" {
		if req.GroupRoster {
			if req.Blank {
				_ = orihttp.RespondBadRequest(w, "group_roster cannot be combined with blank")
				return
			}
			name := strings.TrimSpace(req.GroupName)
			if name == "" {
				_ = orihttp.RespondBadRequest(w, "group_name is required for a group roster")
				return
			}
			_ = orihttp.RespondSuccess(w, h.buildTemplateAgentPlan(groupRosterTemplate(name)))
			return
		}
		// The Blank blueprint has no library template; serve its synthetic
		// manager roster so the review panel can show/edit the manager. The
		// manager's name follows the workspace's, so the name is required.
		if req.Blank {
			name := strings.TrimSpace(req.WorkspaceName)
			if name == "" {
				_ = orihttp.RespondBadRequest(w, "workspace_name is required for a Blank workspace's manager")
				return
			}
			_ = orihttp.RespondSuccess(w, h.buildTemplateAgentPlan(h.blankWorkspaceTeam(name, req.GuidedPurpose)))
			return
		}
		_ = orihttp.RespondSuccess(w, h.buildTemplateAgentPlan(projecttemplates.Template{}))
		return
	}

	tpl, err := h.resolveProjectTemplate(req.TemplateID, req.TemplatePath)
	if err != nil {
		h.respondWorkspaceProjectError(w, err)
		return
	}
	sourceTemplate := tpl
	if strings.TrimSpace(req.GroupComposition) == "standalone" {
		if tpl.GroupRequirement == nil || tpl.GroupRequirement.Policy == projecttemplates.GroupPolicyRequired {
			_ = orihttp.RespondBadRequest(w, "this blueprint does not support standalone composition")
			return
		}
		tpl, err = projecttemplates.StandaloneTemplate(tpl)
		if err != nil {
			_ = orihttp.RespondBadRequest(w, "this blueprint's standalone composition is unavailable")
			return
		}
	}

	ownerUserID := ""
	var ownerErr error
	if sourceTemplate.AssistantProgram != nil || sourceTemplate.GroupRequirement != nil {
		if h == nil || h.currentUserID == nil {
			ownerErr = grouprequirements.ErrUnavailable
		} else {
			ownerUserID, ownerErr = h.currentUserID(r.Context())
			ownerUserID = strings.TrimSpace(ownerUserID)
			if ownerErr == nil && ownerUserID == "" {
				ownerErr = grouprequirements.ErrUnavailable
			}
		}
	}
	effectiveTemplate := tpl
	groupPlan := h.buildTemplateGroupRequirementPlan(
		sourceTemplate, req.GroupComposition, ownerUserID, ownerErr, &effectiveTemplate,
	)
	plan := h.buildTemplateAgentPlanForOwner(effectiveTemplate, ownerUserID)
	plan.GroupRequirement = groupPlan
	plan = finalizeTemplateAgentPlan(plan)
	plan.AutoStaffing = h.planRoleAutoFills(sourceTemplate, effectiveTemplate, req.GroupComposition, ownerUserID)
	if path := strings.TrimSpace(req.TemplatePath); path != "" {
		digest, digestErr := workspaceCreationSourceDigest(createWorkspaceRequest{TemplatePath: path}, sourceTemplate, true)
		if digestErr != nil {
			_ = orihttp.RespondInternalError(w, "Could not read the folder template declaration")
			return
		}
		// Append after finalization: agent review revisions retain their existing
		// contract, while the ordinary operation independently binds this source.
		plan.FolderTemplate = &templateFolderReview{Path: path, SourceDigest: digest, Template: sourceTemplate, Readiness: h.revalidateBlueprintReadiness(sourceTemplate)}
	}
	_ = orihttp.RespondSuccess(w, plan)
}

// handleTemplateAgentCreate immediately saves one template-declared agent as a
// reusable global definition. It deliberately does not create or mutate a
// workspace: the wizard will attach the saved definition through its normal
// atomic workspace-create request. This lets a first-time template user make a
// reusable agent explicit before they commit to a workspace.
func (h *Handler) handleTemplateAgentCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}

	var req struct {
		TemplateID   string                 `json:"template_id,omitempty"`
		TemplatePath string                 `json:"template_path,omitempty"`
		Blank        bool                   `json:"blank,omitempty"`
		AgentIndex   int                    `json:"agent_index"`
		Override     *templateAgentOverride `json:"override,omitempty"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.TemplateID) != "" && strings.TrimSpace(req.TemplatePath) != "" {
		_ = orihttp.RespondBadRequest(w, "specify either template_id or template_path, not both")
		return
	}

	var (
		tpl projecttemplates.Template
		err error
	)
	switch {
	case strings.TrimSpace(req.TemplateID) != "" || strings.TrimSpace(req.TemplatePath) != "":
		tpl, err = h.resolveProjectTemplate(req.TemplateID, req.TemplatePath)
	case req.Blank:
		// A Blank workspace's manager belongs to that workspace, so it is made
		// with the workspace by the create operation — never ahead of it as a
		// free-standing saved agent another workspace could pick up by name.
		_ = orihttp.RespondBadRequest(w, "a Blank workspace's manager is created with its workspace")
		return
	default:
		_ = orihttp.RespondBadRequest(w, "choose a blueprint before creating an agent")
		return
	}
	if err != nil {
		h.respondWorkspaceProjectError(w, err)
		return
	}
	if req.AgentIndex < 0 || req.AgentIndex >= len(tpl.Agents) {
		_ = orihttp.RespondBadRequest(w, "template agent index is out of range")
		return
	}
	if req.Override != nil {
		if req.Override.Index == nil {
			index := req.AgentIndex
			req.Override.Index = &index
		}
		if *req.Override.Index != req.AgentIndex {
			_ = orihttp.RespondBadRequest(w, "agent override must match the selected template agent")
			return
		}
		tpl, err = applyTemplateAgentOverrides(tpl, []templateAgentOverride{*req.Override})
		if err != nil {
			_ = orihttp.RespondBadRequest(w, err.Error())
			return
		}
	}
	if h.agentStore == nil {
		_ = orihttp.RespondInternalError(w, "agent store is unavailable")
		return
	}

	spec := tpl.Agents[req.AgentIndex]
	name := strings.TrimSpace(spec.Name)
	if name == "" {
		_ = orihttp.RespondBadRequest(w, "template agent name is required")
		return
	}
	created := false
	if _, exists := h.agentStore.GetAgent(name); !exists {
		cfg, _ := h.templateAgentCreateConfig(spec)
		if err := h.agentStore.CreateAgent(name, cfg); err != nil {
			_ = orihttp.RespondBadRequest(w, err.Error())
			return
		}
		created = true
	}

	plan := h.buildTemplateAgentPlan(tpl)
	_ = orihttp.RespondSuccess(w, struct {
		Created bool                  `json:"created"`
		Agent   templateAgentPlanItem `json:"agent"`
		Plan    templateAgentPlan     `json:"plan"`
	}{
		Created: created,
		Agent:   plan.Agents[req.AgentIndex],
		Plan:    plan,
	})
}

// instantiateWorkspaceProject creates a project folder from a template inside
// the workspace's folder, persists ProjectPath in both the session store and
// the folder store, and publishes project.created. On any failure after the
// copy it removes the project folder again so the workspace never ends up
// with an orphaned project or a dangling ProjectPath. Entry-file verification
// is deliberately non-fatal and is returned in InstantiationResult.
// instantiateProjectOptions carries what a caller already established about the
// project it is scaffolding: the template it resolved, and the validated values
// for that template's declared inputs.
type instantiateProjectOptions struct {
	resolved *projecttemplates.Template
	inputs   *createWorkspaceInputs
}

type instantiateProjectOption func(*instantiateProjectOptions)

// instantiateWithTemplate reuses a template the caller already resolved rather
// than resolving it a second time.
func instantiateWithTemplate(template projecttemplates.Template) instantiateProjectOption {
	return func(options *instantiateProjectOptions) { options.resolved = &template }
}

// instantiateWithInputs supplies the values the user chose for the blueprint's
// declared inputs. Absent, the blueprint's own defaults are used.
func instantiateWithInputs(inputs *createWorkspaceInputs) instantiateProjectOption {
	return func(options *instantiateProjectOptions) { options.inputs = inputs }
}

func (h *Handler) instantiateWorkspaceProject(ctx context.Context, ws *session.Workspace, folderWS *agentworkspace.Workspace, templateID, templatePath, projectName string, opts ...instantiateProjectOption) (projecttemplates.InstantiationResult, error) {
	var options instantiateProjectOptions
	for _, apply := range opts {
		if apply != nil {
			apply(&options)
		}
	}
	if err := projecttemplates.ValidateTarget(ws.IsGroup(), ws.ProjectPath); err != nil {
		return projecttemplates.InstantiationResult{}, err
	}
	if h.workspaceStore == nil {
		return projecttemplates.InstantiationResult{}, fmt.Errorf("workspace folder storage is unavailable")
	}

	folderPath, err := h.workspaceStore.GetFolderPath(ws.ID)
	if err != nil {
		return projecttemplates.InstantiationResult{}, fmt.Errorf("workspace folder is unavailable: %w", err)
	}

	var tpl projecttemplates.Template
	if options.resolved != nil {
		tpl = *options.resolved
	} else {
		tpl, err = h.resolveProjectTemplate(templateID, templatePath)
		if err != nil {
			return projecttemplates.InstantiationResult{}, err
		}
	}

	if strings.TrimSpace(projectName) == "" {
		projectName = ws.Name
	}
	displayProjectName := strings.TrimSpace(projectName)

	var providedInputs map[string]json.RawMessage
	if options.inputs != nil {
		providedInputs = options.inputs.provided
	}
	result, err := projecttemplates.InstantiateTemplateWithInputs(tpl, folderPath, projectName, providedInputs)
	if err != nil {
		return projecttemplates.InstantiationResult{}, err
	}
	relPath := result.ProjectPath

	projectDirID, err := projecttemplates.EnsureProjectDirectoryReference(folderWS, displayProjectName, folderPath, relPath)
	if err != nil {
		// #nosec G703 -- relPath is the validated in-root result returned by InstantiateTemplate.
		_ = os.RemoveAll(filepath.Join(folderPath, relPath))
		return projecttemplates.InstantiationResult{}, fmt.Errorf("failed to register project folder: %w", err)
	}

	// workspace.json is the canonical store for project_path (there is no
	// SQLite column; session reads hydrate it from disk), so its write is the
	// one that must succeed — otherwise roll the project folder back.
	now := time.Now()
	folderWS.ProjectPath = relPath
	folderWS.Tags = agentworkspace.MergeWorkspaceTags(folderWS.Tags, tpl.Tags)
	setFileStoreWorkspacePrimaryDirectoryID(folderWS, projectDirID)
	if err := projecttemplates.SetProjectEntryPath(folderWS.SharedData, result.ProjectEntryPath); err != nil {
		result.ProjectEntryPath = ""
		result.ProjectWarning = appendProjectWarning(result.ProjectWarning, fmt.Sprintf("project entry metadata could not be persisted: %v", err))
	}
	// Recorded in the same write as project_path: the values are only true of
	// a project that exists, and the write that creates one must carry both.
	if folderWS.SharedData == nil {
		folderWS.SharedData = make(map[string]any)
	}
	recordCreateWorkspaceInputs(folderWS.SharedData, options.inputs)
	folderWS.UpdatedAt = now
	if err := h.workspaceStore.Save(folderWS); err != nil {
		// #nosec G703 -- relPath is the validated in-root result returned by InstantiateTemplate.
		_ = os.RemoveAll(filepath.Join(folderPath, relPath))
		folderWS.ProjectPath = ""
		return projecttemplates.InstantiationResult{}, fmt.Errorf("failed to persist project path: %w", err)
	}

	ws.ProjectPath = relPath
	ws.Tags = agentworkspace.MergeWorkspaceTags(ws.Tags, tpl.Tags)
	if ws.SharedData == nil {
		ws.SharedData = make(map[string]any)
	}
	if projectDirID != "" {
		setWorkspacePrimaryDirectoryID(ws, projectDirID)
		ws.SharedData[workspaceSharedDataProjectDirectoryIDKey] = projectDirID
	}
	_ = projecttemplates.SetProjectEntryPath(ws.SharedData, result.ProjectEntryPath)
	recordCreateWorkspaceInputs(ws.SharedData, options.inputs)
	if refsJSON, err := json.Marshal(folderWS.DirectoryReferences); err == nil {
		ws.DirectoryReferencesJSON = refsJSON
	} else {
		logger.Warn("Failed to sync project directory reference to session workspace", logger.Fields{"id": ws.ID, "error": err})
	}
	ws.UpdatedAt = now
	if err := h.store.UpdateWorkspace(ctx, ws); err != nil {
		// Best-effort: the session row only mirrors metadata; reads hydrate
		// project_path from workspace.json regardless.
		logger.Warn("Failed to sync workspace metadata after project creation", logger.Fields{"id": ws.ID, "error": err})
	}

	if h.eventBus != nil {
		data := map[string]any{
			"project_path": relPath,
			"template_id":  tpl.ID,
		}
		if result.ProjectEntryPath != "" {
			data[projecttemplates.ProjectEntryPathKey] = result.ProjectEntryPath
		}
		if result.ProjectWarning != "" {
			data["project_warning"] = result.ProjectWarning
		}
		h.eventBus.Publish(agentworkspace.Event{
			Type:        agentworkspace.EventProjectCreated,
			WorkspaceID: ws.ID,
			Source:      "sessionhttp",
			Data:        data,
		})
	}

	logger.Info("Project instantiated from template", logger.Fields{
		"workspace_id":  ws.ID,
		"template":      tpl.ID,
		"project_path":  relPath,
		"project_entry": result.ProjectEntryPath,
	})
	return result, nil
}

func appendProjectWarning(existing, warning string) string {
	existing = strings.TrimSpace(existing)
	warning = strings.TrimSpace(warning)
	if existing == "" {
		return warning
	}
	if warning == "" {
		return existing
	}
	return existing + "; " + warning
}

func setFileStoreWorkspacePrimaryDirectoryID(ws *agentworkspace.Workspace, directoryID string) {
	if ws == nil {
		return
	}
	if ws.SharedData == nil {
		ws.SharedData = make(map[string]any)
	}
	projecttemplates.SetPrimaryDirectoryID(ws.SharedData, directoryID)
}

type createWorkspaceProjectRequest struct {
	TemplateID             string `json:"template_id,omitempty"`
	TemplatePath           string `json:"template_path,omitempty"`
	ProjectName            string `json:"project_name,omitempty"`
	GroupRequirementReview bool   `json:"group_requirement_review,omitempty"`
	GroupComposition       string `json:"group_composition,omitempty"`
	CreateRequiredHome     bool   `json:"create_required_home,omitempty"`
	GroupReviewToken       string `json:"group_review_token,omitempty"`
	IdempotencyKey         string `json:"idempotency_key,omitempty"`
}

func (h *Handler) handleWorkspaceProject(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodPost {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}

	var req createWorkspaceProjectRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if strings.TrimSpace(req.TemplateID) != "" && strings.TrimSpace(req.TemplatePath) != "" {
		_ = orihttp.RespondBadRequest(w, "specify either template_id or template_path, not both")
		return
	}
	if strings.TrimSpace(req.TemplateID) == "" && strings.TrimSpace(req.TemplatePath) == "" {
		_ = orihttp.RespondBadRequest(w, "template_id or template_path is required")
		return
	}

	workspace, err := h.store.GetWorkspace(r.Context(), id)
	if err == session.ErrWorkspaceNotFound {
		_ = orihttp.RespondNotFound(w, "Workspace not found")
		return
	}
	if err != nil {
		logger.Error("Failed to get workspace for project creation", logger.Fields{"id": id, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to get workspace")
		return
	}
	h.hydrateWorkspaceMetadataInto(workspace)

	if h.workspaceStore == nil {
		_ = orihttp.RespondInternalError(w, "workspace folder storage is unavailable")
		return
	}
	folderWS, err := h.workspaceStore.Get(id)
	if err != nil {
		logger.Error("Failed to get workspace folder metadata for project creation", logger.Fields{"id": id, "error": err})
		_ = orihttp.RespondInternalError(w, "workspace folder is unavailable")
		return
	}

	template, err := h.resolveProjectTemplate(req.TemplateID, req.TemplatePath)
	if err != nil {
		h.respondWorkspaceProjectError(w, err)
		return
	}
	readiness := h.revalidateBlueprintReadiness(template)
	if blueprintCreationBlocked(template, readiness) {
		respondBlueprintReadinessConflict(w, template, readiness)
		return
	}
	template, groupPlan, handled := h.prepareWorkspaceProjectGroupRequirement(r.Context(), w, id, req, template)
	if handled {
		return
	}
	if h.respondWorkspaceProjectGroupReplay(r.Context(), w, groupPlan) {
		return
	}
	if err := h.finalizeCreateWorkspaceGroupRequirement(r.Context(), id, groupPlan, template); err != nil {
		_ = orihttp.RespondJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": "Project placement is incomplete; retry the same reviewed operation.",
			"group_requirement": map[string]any{
				"state": "operation_incomplete", "reason": "operation_incomplete",
				"summary": "No project files were created because the required placement was not observed.",
				"actions": []grouprequirements.Action{grouprequirements.ActionRetry},
			},
		})
		return
	}
	if groupPlan != nil {
		// Placement moved and linked the existing workspace. Reload both mirrors
		// before project instantiation so stale pre-review records cannot erase
		// its parent, reciprocal link, or creation-time policy snapshot.
		workspace, err = h.store.GetWorkspace(r.Context(), id)
		if err == nil {
			h.hydrateWorkspaceMetadataInto(workspace)
			folderWS, err = h.workspaceStore.Get(id)
		}
		if err != nil || workspace == nil || folderWS == nil {
			_ = h.groupRequirements.Mark(r.Context(), groupPlan.claim.Operation, grouprequirements.OperationReconcileRequired)
			respondGroupOperationIncomplete(w, "The reviewed placement was committed but could not be reloaded before project creation.")
			return
		}
	}

	result, err := h.instantiateWorkspaceProject(r.Context(), workspace, folderWS, req.TemplateID, req.TemplatePath, req.ProjectName, instantiateWithTemplate(template))
	if err != nil {
		if groupPlan != nil {
			_ = h.groupRequirements.Mark(r.Context(), groupPlan.claim.Operation, grouprequirements.OperationReconcileRequired)
		}
		h.respondWorkspaceProjectError(w, err)
		return
	}
	if err := h.completeCreateWorkspaceGroupRequirement(r.Context(), groupPlan); err != nil {
		_ = orihttp.RespondJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": "Project was created but its placement receipt needs reconciliation.",
			"group_requirement": map[string]any{
				"state": "operation_incomplete", "reason": "operation_incomplete",
				"summary": "Retry the same reviewed operation; Ori will not create duplicate project files.",
				"actions": []grouprequirements.Action{grouprequirements.ActionRetry},
			},
		})
		return
	}

	hydrated := h.hydrateWorkspaceMetadataFromFileStore(workspace)
	response := map[string]any{
		"success":      true,
		"project_path": hydrated.ProjectPath,
		"workspace":    h.buildWorkspaceDetailResponse(hydrated),
	}
	if groupPlan != nil {
		response["group_requirement"] = groupPlan.claim.Snapshot
	}
	if result.ProjectWarning != "" {
		response["project_warning"] = result.ProjectWarning
	}
	_ = orihttp.RespondCreated(w, response)
}

func (h *Handler) respondWorkspaceProjectError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, projecttemplates.ErrGroupWorkspace):
		_ = orihttp.RespondBadRequest(w, err.Error())
	case errors.Is(err, projecttemplates.ErrReservedName):
		_ = orihttp.RespondBadRequest(w, err.Error())
	case errors.Is(err, errFilingRetired):
		_ = orihttp.RespondBadRequest(w, err.Error())
	case errors.Is(err, projecttemplates.ErrTemplateNotFound):
		_ = orihttp.RespondBadRequest(w, err.Error())
	case errors.Is(err, projecttemplates.ErrProjectExists):
		_ = orihttp.RespondConflict(w, err.Error())
	default:
		logger.Error("Failed to create workspace project", logger.Fields{"error": err})
		_ = orihttp.RespondInternalError(w, "Failed to create project")
	}
}
