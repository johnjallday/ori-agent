package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacemap"
)

// The ordinary journal owns acceptance. Only the server can turn a held
// placement into its material request; there is no client path, template,
// grant, extra teammate or first-work switch in this adapter.
type folderManagerReview struct {
	body                     []byte
	source, root, rootDigest string
	member                   buildPreparationMember
	position                 *workspacemap.Point
	goal, savedDigest        string
	receipt                  *personalassistant.ManagerCreation
}

func managerRootDigest(path string) string {
	id := directoryid.At(path)
	if id == "" {
		return ""
	}
	digest, _ := digestJSON([]string{path, id})
	return digest
}

func (h *Handler) reviewFolderHire(ctx context.Context, owner string, build *personalassistant.WorkspaceBuildSession) (*folderManagerReview, error) {
	if build == nil || build.Status != personalassistant.WorkspaceBuildOpen || build.PlacementSource == nil || build.ManagerCreation != nil ||
		build.Setup != nil || build.Preparation != nil || build.PlacementMonitoring || build.Folder == nil || build.FolderRequestID != "" ||
		h.workspaceBuild.Folders == nil || h.workspaceBuild.Assistant == nil || h.agentStore == nil {
		return nil, errCreationBuildChanged
	}
	d := build.Draft
	if !d.Blank || d.TemplateID != "" || d.ParentID != "" || d.Name == "" || strings.ContainsAny(d.Name, "/\\\x00\r\n") || h.workspaceNameTaken(ctx, d.Name) ||
		len(d.ExistingAgentNames) != 0 || d.EntryAgentName != "" || len(d.ProjectConnection) != 0 || len(d.WorkspaceBootstrap) != 0 || len(d.TemplateAgentOverrides) != 0 || len(d.TemplateAgentReview) != 0 {
		return nil, errCreationBuildChanged
	}
	projection, err := h.workspaceBuild.Assistant(ctx, owner)
	if err != nil || projection == nil {
		return nil, errCreationBuildChanged
	}
	target := buildFolderTarget(owner, projection, build.ID)
	root, err := h.workspaceBuild.Folders.ResolveRoot(ctx, target, build.Folder.Observation.ID)
	if err != nil || root == "" {
		return nil, errCreationBuildChanged
	}
	if conflict, err := h.ReviewInboxRoot(root); err != nil || conflict != nil {
		return nil, errCreationBuildChanged
	}
	if _, err := h.checkAnchorPath(root, "", false); err != nil {
		return nil, errCreationBuildChanged
	}
	sidecar := h.plannedAnchorSidecarPath(createWorkspaceRequest{Name: d.Name})
	if _, err := os.Lstat(sidecar); sidecar == "" || !os.IsNotExist(err) { // #nosec G703 -- host workspace root and slug, existence check only
		return nil, errCreationBuildChanged
	}
	review := &folderManagerReview{root: root, rootDigest: managerRootDigest(root), goal: strings.TrimSpace(d.Mission)}
	if review.rootDigest == "" {
		return nil, errCreationBuildChanged
	}

	// Blank's suggested name (and therefore team revision) follows the edited
	// workspace name. Never substitute that suggestion for the chosen manager.
	tpl := h.blankWorkspaceTemplate(d.Name)
	plan := h.buildTemplateAgentPlan(tpl)
	intent, err := parseWorkspaceTeamIntent(d.TeamIntent)
	if err != nil || intent == nil || intent.Mode != workspaceTeamModeStaffed || plan.Revision == "" {
		return nil, errCreationBuildChanged
	}
	intent.PlanRevision = plan.Revision
	review.body, err = json.Marshal(map[string]any{
		"build_session_id": build.ID, "build_review_version": build.Version, "entry_point": build.EntryPoint,
		"name": d.Name, "mission": d.Mission, "description": d.Description, "blank": true,
		"team_intent": intent, "role_staffing": d.RoleStaffing, "existing_agent_names": []string{}, "trash_twin": trashTwinStartFresh,
	})
	var req createWorkspaceRequest
	if err != nil || json.Unmarshal(review.body, &req) != nil || len(req.RoleStaffing) != 1 || req.RoleStaffing[0].RoleID != blankManagerRoleID || requestHasStaffingRecommendation(req) {
		return nil, errCreationBuildChanged
	}
	if _, err := h.validateWorkspaceTeamReadiness(ctx, &req, tpl, projecttemplates.Template{}, true, string(session.WorkspaceKindWorkspace)); err != nil {
		return nil, err
	}
	role := req.RoleStaffing[0]
	member := buildPreparationMember{Name: role.Name, Action: role.Mode}
	var configDigest string
	if role.Mode == roleStaffingModeAssign {
		profile, found := h.agentStore.GetAgent(role.Name)
		if !found || profile == nil {
			return nil, errCreationBuildChanged
		}
		member.Action, member.Provider, member.Model = "attach", profile.Settings.Provider, profile.Settings.Model
		configDigest, err = reviewedBuildProfileDigest(profile)
		review.savedDigest = configDigest
	} else {
		config, _ := h.templateAgentCreateConfig(roleStaffedSpec(tpl.Agents[0], role))
		member.Provider, member.Model = config.LLMProvider, config.Model
		configDigest, err = digestJSON(config)
	}
	if err != nil {
		return nil, err
	}
	review.member = member
	review.source, err = digestJSON([]any{"folder-manager-v1", owner, build.PlacementSource, build.Folder.Observation.ID, review.rootDigest, tpl, configDigest})
	return review, err
}

// Status and duplicate confirmations always read the accepted operation. Only
// the first successful confirmation can apply a position; a later GET/replay
// must not move a building the owner has since repositioned.
func (h *Handler) postFolderManager(w http.ResponseWriter, r *http.Request, id string, confirm bool) {
	w.Header().Set("Cache-Control", "no-store")
	var input struct {
		Version        int64               `json:"version"`
		Monitoring     bool                `json:"monitoring"`
		ReviewRevision string              `json:"review_revision"`
		Position       *workspacemap.Point `json:"position,omitempty"`
		LayoutRevision *int64              `json:"layout_revision,omitempty"`
	}
	if !decodeBuildBody(w, r, &input) {
		return
	}
	if input.Version < 1 || input.Monitoring || (confirm && len(input.ReviewRevision) != 64) || (!confirm && (input.ReviewRevision != "" || input.Position != nil)) || (input.Position == nil) != (input.LayoutRevision == nil) || (input.Position != nil && (!input.Position.InSafeRange() || *input.LayoutRevision < 0)) {
		_ = orihttp.RespondBadRequest(w, "Review the manager and folder before confirming.")
		return
	}
	refuse := func() {
		creationOperationError(w, http.StatusConflict, "review_changed", "The folder, draft or manager could not be verified. Review your choices again.")
	}
	ctx := r.Context()
	owner, err := h.buildPreparationOwner(ctx)
	creator, ownerErr := h.creationOperationOwner(ctx)
	deps := h.workspaceBuild
	if err != nil || ownerErr != nil || owner != creator || deps == nil || deps.Placement == nil || h.store == nil || h.store.DB() == nil {
		refuse()
		return
	}
	h.managerCreationMu.Lock()
	defer h.managerCreationMu.Unlock()
	doc, err := deps.Store.Read(ctx, owner)
	build := doc.Session(id)
	if err != nil || build == nil || build.PlacementSource == nil || build.Preparation != nil {
		refuse()
		return
	}
	accepted, err := h.acceptedCreationForBuild(ctx, owner, id)
	if err != nil {
		refuse()
		return
	}
	var op *workspaceCreationOperation
	if accepted != "" {
		op, err = h.readWorkspaceCreationOperation(ctx, owner, accepted)
		if err != nil {
			refuse()
			return
		}
		build.ManagerCreation = managerAcceptance(op, build)
		if build.ManagerCreation == nil || (confirm && (input.ReviewRevision != op.Digest || input.Version != build.ManagerCreation.BuildVersion)) {
			refuse()
			return
		}
	}
	release, err := deps.Placement.Acquire(ctx, owner, *build)
	if err != nil {
		respondPlacementError(w, err)
		return
	}
	defer release()
	if accepted == "" {
		if input.Version != build.Version {
			refuse()
			return
		}
		unlock, ok := h.acquireCreationBuild(w, r, owner, id)
		if !ok {
			return
		}
		defer unlock()
		review, err := h.reviewFolderHire(ctx, owner, build)
		if err != nil {
			refuse()
			return
		}
		digest := creationReviewDigest(review.body, review.source)
		if !confirm {
			_ = orihttp.RespondSuccess(w, map[string]any{"review": map[string]any{
				"state": "review", "version": build.Version, "review_revision": digest, "inbox_hire_only": true, "monitoring": false,
				"workspace": buildPreparationSummary{Name: build.Draft.Name, Mission: build.Draft.Mission, Description: build.Draft.Description},
				"team":      []buildPreparationMember{review.member}, "folder": map[string]string{"path": review.root, "name": filepath.Base(review.root)},
				"sidecar_path": h.plannedAnchorSidecarPath(createWorkspaceRequest{Name: build.Draft.Name}),
			}})
			return
		}
		if digest != input.ReviewRevision {
			refuse()
			return
		}
		op = h.saveCreationReview(w, r, owner, uuid.NewString(), review.body, review.source)
		if op == nil {
			return
		}
		review.position = input.Position
		op.manager = review
		// Finish the admitted request even if the tab closes mid-confirmation.
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		r = r.WithContext(ctx)
		op, err = h.executeReviewedCreation(r, op)
		if err != nil {
			creationOperationError(w, 503, "creation_uncertain", "Read this same draft to check the result.")
			return
		}
		if op.State == "refused" {
			h.respondWorkspaceCreationOperation(w, r, op, true)
			return
		}
		doc, err = deps.Store.Read(ctx, owner)
		build = doc.Session(id)
		if err != nil || build == nil || managerAcceptance(op, build) == nil {
			creationOperationError(w, 503, "creation_uncertain", "Read this same draft to check the result.")
			return
		}
	}
	if build.Status != personalassistant.WorkspaceBuildCreated && build.Status != personalassistant.WorkspaceBuildAbandoned {
		// A receipt or sidecar write was interrupted. Close the single open
		// slot without replaying any domain work. Only a verified journal
		// completion may promote the original draft to Created.
		complete := op.State == "complete" && h.provesWorkspaceCreationOperation(ctx, op, []byte(op.Response))
		_, err = deps.Store.Mutate(ctx, owner, func(doc *personalassistant.WorkspaceBuildDocument) error {
			current := doc.Session(id)
			if current == nil || managerAcceptance(op, current) == nil || current.PlacementSource == nil || *current.PlacementSource != *build.PlacementSource {
				return errCreationBuildChanged
			}
			current.ManagerCreation = managerAcceptance(op, current)
			current.Status = personalassistant.WorkspaceBuildAbandoned
			if complete {
				current.Status, current.CreatedWorkspaceID = personalassistant.WorkspaceBuildCreated, op.WorkspaceID
			}
			current.Settle()
			current.Touch(deps.Store.Now())
			build = current
			return nil
		})
		if err != nil {
			creationOperationError(w, 503, "creation_uncertain", "Read this same draft to check the result.")
			return
		}
	}
	h.respondFolderHire(w, r, op, *build, confirm, accepted == "", input.LayoutRevision)
}

// A provisional journal response contains only the acceptance witness. It
// can retire an interrupted draft but never prove that a workspace exists.
func managerAcceptance(op *workspaceCreationOperation, build *personalassistant.WorkspaceBuildSession) *personalassistant.ManagerCreation {
	ref := build.ManagerCreation
	if ref == nil {
		if !build.Draft.Blank || (op.State != "accepted" && op.State != "reconciliation_required") || json.Unmarshal([]byte(op.Response), &ref) != nil || ref == nil || ref.BuildVersion != build.Version {
			return nil
		}
	}
	if ref.OperationID != op.ID || ref.WorkspaceID != op.WorkspaceID || ref.ReviewDigest != op.Digest {
		return nil
	}
	return ref
}

func (h *Handler) respondFolderHire(w http.ResponseWriter, r *http.Request, op *workspaceCreationOperation, build personalassistant.WorkspaceBuildSession, confirm, newlyCreated bool, revision *int64) {
	ctx := r.Context()
	ref := build.ManagerCreation
	view := h.observeFolderHire(ctx, op, build)
	if confirm && view.State != "hired" {
		respondBuildPreparationError(w, "creation_incomplete", "The original hire was accepted but cannot be verified. Do not create another.", http.StatusConflict, map[string]any{"workspace_id": op.WorkspaceID})
		return
	}
	positionSaved := ref.Position == nil
	if ref.Position != nil && view.State == "hired" && h.workspaceBuild.WorkspaceMap != nil {
		service := h.workspaceBuild.WorkspaceMap()
		if layout, err := service.Load(ctx, op.Owner); err == nil {
			_, positionSaved = layout.Positions[op.WorkspaceID]
			if newlyCreated && !positionSaved && revision != nil && layout.Revision == *revision {
				occupied := false
				for _, point := range layout.Positions {
					if point == *ref.Position {
						occupied = true
						break
					}
				}
				if !occupied {
					_, err := service.Apply(ctx, op.Owner, workspacemap.Patch{IfRevision: revision, Operations: []workspacemap.Operation{workspacemap.SetPositions(map[string]workspacemap.Point{op.WorkspaceID: *ref.Position})}})
					positionSaved = err == nil
				}
			}
		}
	}
	// Keep the assistant handoff resumable until the requested point is durable.
	if view.State == "hired" && positionSaved {
		h.recordObservedBuildPreparation(ctx, op.Owner, build, &view)
	}
	result := map[string]any{"state": "accepted", "version": ref.BuildVersion, "review_revision": op.Digest, "inbox_hire_only": true, "monitoring": false, "workspace_id": op.WorkspaceID, "folder_slug": view.FolderSlug, "outcome": view, "position": ref.Position, "position_saved": positionSaved}
	if !confirm {
		result = map[string]any{"review": result}
	}
	_ = orihttp.RespondSuccess(w, result)
}

func (h *Handler) observeFolderHire(ctx context.Context, op *workspaceCreationOperation, build personalassistant.WorkspaceBuildSession) WorkspaceBuildPreparationObservation {
	missing := WorkspaceBuildPreparationObservation{State: "reconciliation_required", Message: "The original workspace, manager or link could not be verified. No new hire was started."}
	ref := build.ManagerCreation
	if op.State != "complete" || op.ID != ref.OperationID || op.Digest != ref.ReviewDigest || op.WorkspaceID != ref.WorkspaceID || build.CreatedWorkspaceID != op.WorkspaceID || !h.provesWorkspaceCreationOperation(ctx, op, []byte(op.Response)) {
		return missing
	}
	ws, err := h.readReviewedWorkspace(op.WorkspaceID)
	if err != nil || ws == nil || ws.OwnerUserID != op.Owner || (ws.Status != "" && ws.Status != workspace.StatusActive) || ws.FolderSlug == "" || !ws.IsAnchored() {
		return missing
	}
	var request createWorkspaceRequest
	if json.Unmarshal([]byte(op.Request), &request) != nil || request.Mission == nil || ws.Mission != strings.TrimSpace(*request.Mission) {
		return missing
	}
	prov := ws.GetTemplateProvenance()
	if prov == nil || prov.AssistantSetup == nil {
		return missing
	}
	marker := prov.AssistantSetup
	lead, ok := ws.FindUniqueAgentInstance(ws.EntryAgentName(), "")
	team, err := h.preparedWorkspaceTeamDigest(ws)
	if !ok || err != nil || marker.TeamRevision != team || marker.RunID != build.ID || marker.OperationID != op.ID || marker.ReviewDigest != op.Digest || marker.InboxHireLeadID != lead.ID || marker.FolderReferenceID != ws.AnchorDirectoryReferenceID() {
		return missing
	}
	folder, err := ws.GetDirectoryReference(marker.FolderReferenceID)
	if err != nil || folder == nil || managerRootDigest(folder.Path) != ref.RootDigest {
		return missing
	}
	return WorkspaceBuildPreparationObservation{State: "hired", WorkspaceID: ws.ID, FolderSlug: ws.FolderSlug, Name: ws.Name, Members: []string{lead.Name}, FolderName: filepath.Base(folder.Path)}
}
