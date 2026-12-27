package sessionhttp

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/google/uuid"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A browser can confirm only an immutable review belonging to the current
// owner and Base. There is no path, goal, staffing or copy input on commit.
type musicReview struct {
	Draft                                       musicProjectDraft
	BaseVersion, TeamVersion, Blueprint, Folder string
}

type musicRun struct {
	musicReview
	token, activation, child, state string
}

func projectChanged(w http.ResponseWriter) {
	respondCollected(w, http.StatusConflict, "review_changed", "The project, destination, team or saved material changed. Review your choices again.")
}

func (h *Handler) ReviewMusicProject(w http.ResponseWriter, r *http.Request) {
	scope, home, ok := h.baseCollectionScope(w, r)
	if !ok {
		return
	}
	var draft musicProjectDraft
	if !decodeStrictActionUpTo(w, r, &draft, "Invalid project review", maxCollectedBody) {
		return
	}
	ctx := r.Context()
	offer, err := h.projectOptions(ctx, scope, home, draft.EntryID)
	if err != nil || !draft.matches(offer) {
		projectChanged(w)
		return
	}
	if !isMusicBase(scope) && h.interestProjectOccupied(ctx, offer.Destination, draft.Name) {
		projectNameTaken(w)
		return
	}
	if _, err := h.reviewedMusicItems(ctx, scope.HomeID, draft.Copies); err != nil {
		projectChanged(w)
		return
	}
	data, err := json.Marshal(musicReview{Draft: draft, BaseVersion: offer.baseVersion, TeamVersion: offer.teamVersion, Blueprint: offer.choice.Blueprint, Folder: offer.Folder})
	if err != nil {
		projectChanged(w)
		return
	}
	token := uuid.NewString()
	now := time.Now()
	err = h.store.DB().InTransaction(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM music_project_reviews WHERE state='reviewed' AND expires<?`, now.Unix()); err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx, `INSERT INTO music_project_reviews (token,owner_id,base_id,draft,child_id,state,expires)
            SELECT ?,?,?,?,?,'reviewed',? WHERE
            (SELECT COUNT(*) FROM music_project_reviews WHERE owner_id=? AND state='reviewed')<64`,
			token, scope.OwnerUserID, scope.HomeID, string(data), uuid.NewString(), now.Add(10*time.Minute).Unix(), scope.OwnerUserID)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return projectlibrary.ErrLimit
		}
		return nil
	})
	if err != nil {
		respondCollected(w, http.StatusServiceUnavailable, "review_unavailable", "Could not save the review. Try again in a few minutes.")
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]string{"token": token})
}

func (h *Handler) CommitMusicProject(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.baseCollectionScope(w, r)
	if !ok {
		return
	}
	var req struct {
		Token   string `json:"token"`
		Confirm bool   `json:"confirm"`
	}
	if !decodeLibraryAction(w, r, &req) {
		return
	}
	if !req.Confirm || len(req.Token) != 36 {
		projectChanged(w)
		return
	}
	h.musicProjectMu.Lock()
	defer h.musicProjectMu.Unlock()
	run := musicRun{token: req.Token}
	err := h.projectStaffing.WithHome(scope.HomeID, func(tx *projectstaffing.Tx) error {
		return h.deliverMusicProject(r.Context(), scope, &run, tx)
	})
	if err != nil {
		if !isMusicBase(scope) && (errors.Is(err, workspace.ErrWorkspaceFolderSlugConflict) || errors.Is(err, session.ErrWorkspaceSlugConflict)) {
			projectNameTaken(w)
			return
		}
		if errors.Is(err, workspace.ErrReviewedParentChanged) || errors.Is(err, workspace.ErrMaxNestingDepthExceeded) ||
			errors.Is(err, projectlibrary.ErrConflict) || errors.Is(err, session.ErrProjectMaterialChanged) || errors.Is(err, sql.ErrNoRows) {
			if run.state == "started" {
				// A child or an independent Home write may already be durable.
				// A conflict must not discard the only handle to that run.
				respondCollected(w, http.StatusConflict, "unfinished", "The workspace review changed during creation. Retry to check the same workspace. Ori won’t replace changed choices.")
				return
			}
			projectChanged(w)
		} else {
			logger.Warn("Music workspace delivery could not finish", logger.Fields{"workspace_id": run.child, "state": run.state, "error": err.Error()})
			respondCollected(w, http.StatusServiceUnavailable, "retry", "Could not finish this workspace. Retry to check the same creation.")
		}
		return
	}
	route, err := h.projectRoute(scope, run.child)
	if err != nil {
		projectChanged(w)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]string{"workspace_id": run.child, "route": route})
}

func (h *Handler) deliverMusicProject(ctx context.Context, scope projectlibrary.Scope, run *musicRun, tx *projectstaffing.Tx) error {
	var data string
	var expires int64
	db := h.store.DB()
	err := db.QueryRowContext(ctx, `SELECT draft,activation,child_id,state,expires FROM music_project_reviews
        WHERE token=? AND base_id=? AND owner_id=?`, run.token, scope.HomeID, scope.OwnerUserID).Scan(&data, &run.activation, &run.child, &run.state, &expires)
	if err != nil {
		return err
	}
	// A complete receipt is navigation only. Never recreate a removed copy,
	// re-staff a changed team or restore an earlier goal on a lost reply.
	if run.state == "complete" {
		return nil
	}
	if json.Unmarshal([]byte(data), &run.musicReview) != nil {
		return projectlibrary.ErrConflict
	}
	home, err := h.workspaceTaskStore.Get(scope.HomeID)
	if err != nil {
		return err
	}
	d := run.Draft
	// A resumed run must never carry Music authority into a general Base.
	if !isMusicBase(scope) && (d.EntryID != "" || d.Access != "none" || d.Assistant != "" || d.File != "" || run.activation != "") {
		return projectlibrary.ErrConflict
	}
	originals, err := h.reviewedMusicItems(ctx, home.ID, d.Copies)
	if err != nil {
		return projectlibrary.ErrConflict
	}
	digest := musicDigest(scope, run.token, run.musicReview)
	if run.state == "reviewed" {
		if time.Now().Unix() >= expires {
			return projectlibrary.ErrConflict
		}
		offer, err := h.projectOptions(ctx, scope, home, d.EntryID)
		if err != nil || !d.matches(offer) {
			return projectlibrary.ErrConflict
		}
		if !isMusicBase(scope) && h.interestProjectOccupied(ctx, offer.Destination, d.Name) {
			return workspace.ErrWorkspaceFolderSlugConflict
		}
		if d.EntryID != "" {
			creator := h.assistantLibraryActivator()
			if creator == nil || h.selectFileOnly == nil {
				return projectlibrary.ErrConflict
			}
			activation, err := creator.ReviewProject(ctx, scope, d.EntryID, d.File, d.Name, d.Goal, projectlibrary.ProjectReview{Choice: offer.choice, Digest: digest})
			if err != nil {
				return projectlibrary.ErrConflict
			}
			run.activation, run.child = activation.Token, activation.ChildID
		}
		// Persist the creator's own run identity before it can write a child.
		result, err := db.ExecContext(ctx, `UPDATE music_project_reviews SET state='started', activation=?, child_id=?
            WHERE token=? AND state='reviewed' AND owner_id=? AND base_id=?`, run.activation, run.child, run.token, scope.OwnerUserID, scope.HomeID)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return projectlibrary.ErrConflict
		}
		run.state = "started"
	}
	offer, err := h.checkMusicTeam(scope, run)
	if err != nil {
		return err
	}
	if d.EntryID == "" {
		if err := h.createBlankProject(ctx, scope, run, digest, offer); err != nil {
			return err
		}
	} else {
		creator, inspector := h.assistantLibraryActivatorWithInspector()
		if creator == nil || h.selectFileOnly == nil {
			return projectlibrary.ErrConflict
		}
		result, err := creator.CommitProject(ctx, scope, d.EntryID, run.activation, run.token, digest)
		if err != nil {
			return err
		}
		if result.WorkspaceID != run.child || inspector.CheckProject(scope, d.EntryID, run.activation, digest, run.child) != nil {
			return projectlibrary.ErrConflict
		}
		if err := h.checkMusicChild(scope, run, true); err != nil {
			return err
		}
		if err := h.selectFileOnly(ctx, run.child); err != nil {
			return err
		}
		if err := h.checkMusicRuntime(run.child, true); err != nil {
			return err
		}
		if d.Assistant != "" {
			if err := h.assignMusicAssistant(ctx, scope, run, tx); err != nil {
				return err
			}
		}
		if err := inspector.CheckProject(scope, d.EntryID, run.activation, digest, run.child); err != nil {
			return projectlibrary.ErrConflict
		}
	}
	if _, err := h.checkMusicTeam(scope, run); err != nil {
		return err
	}
	var baseVersion *int64
	if !isMusicBase(scope) {
		baseVersion = &home.Version
	}
	// Keep folder-only permissions stable across the SQL transaction.
	// The same write compares the primary owner, parent, status and version.
	finish := func(folder *workspace.Workspace) error {
		primary, err := h.workspaceTaskStore.Get(run.child)
		if err != nil || validateMusicChild(primary, scope, run, false) != nil {
			return projectlibrary.ErrConflict
		}
		if folder != nil && (validateMusicChild(folder, scope, run, false) != nil || primary.FolderSlug != folder.FolderSlug) {
			return projectlibrary.ErrConflict
		}
		return session.NewSQLiteStore(db).CompleteMusicProject(ctx, scope.OwnerUserID, scope.HomeID, run.token, run.child, primary.Version, baseVersion, originals)
	}
	if h.workspaceStore != nil {
		return h.workspaceStore.WithFencedRecord(run.child, finish)
	}
	return finish(nil)
}

func (h *Handler) checkMusicTeam(scope projectlibrary.Scope, run *musicRun) (projectOffer, error) {
	var offer projectOffer
	home, err := h.workspaceTaskStore.Get(scope.HomeID)
	if err != nil {
		return offer, err
	}
	if err := h.projectBaseVersion(scope, home, &offer); err != nil || offer.baseVersion != run.BaseVersion {
		return offer, projectlibrary.ErrConflict
	}
	if run.Draft.EntryID != "" {
		if h.projectTeamOffer(scope, home, run.Blueprint, &offer) != nil || offer.teamVersion != run.TeamVersion ||
			(run.Draft.Assistant != "" && offer.Assistant != run.Draft.Assistant) {
			return offer, projectlibrary.ErrConflict
		}
	}
	return offer, nil
}

const scratchProjectKey = "music_project_receipt"

func (h *Handler) createBlankProject(ctx context.Context, scope projectlibrary.Scope, run *musicRun, digest string, offer projectOffer) error {
	ids, err := h.workspaceTaskStore.List()
	if err != nil {
		return err
	}
	if !slices.Contains(ids, run.child) {
		child := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: run.Draft.Name})
		child.ID, child.OwnerUserID, child.ParentID = run.child, scope.OwnerUserID, scope.HomeID
		child.Mission = run.Draft.Goal
		child.SharedData = map[string]any{scratchProjectKey: digest}
		if !isMusicBase(scope) {
			store, ok := h.workspaceTaskStore.(workspace.ReviewedChildStore)
			if !ok || offer.reviewedParent == nil {
				return projectlibrary.ErrConflict
			}
			// Also recheck a resumed run that halted before saving the child.
			if h.interestProjectOccupied(ctx, offer.Destination, child.Name) {
				return workspace.ErrWorkspaceFolderSlugConflict
			}
			child.FolderSlug = workspace.Slugify(child.Name)
			child.SharedData[manualWorkspaceKey] = true
			err = store.SaveReviewedChild(child, offer.reviewedParent)
		} else {
			err = h.workspaceTaskStore.Save(child)
		}
		if err != nil {
			return err
		}
	}
	child, err := h.workspaceTaskStore.Get(run.child)
	if err != nil || child == nil || child.SharedData[scratchProjectKey] != digest {
		return projectlibrary.ErrConflict
	}
	h.allowlistLocallyCreatedWorkspace(child.ID)
	return nil
}

// The generic File-only setup action preserves an existing selection. A
// resumed project must refuse a new live mode or grant before adding staff
// or making private copies visible there.
func (h *Handler) checkMusicRuntime(id string, requireSelection bool) error {
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || ws == nil || !musicAccessAllowed(ws, requireSelection) {
		return projectlibrary.ErrConflict
	}
	if h.workspaceStore == nil {
		return nil
	}
	ws, err = h.workspaceStore.Get(id)
	if err != nil || ws == nil || ws.ID != id || !musicAccessAllowed(ws, requireSelection) {
		return projectlibrary.ErrConflict
	}
	return nil
}

func musicAccessAllowed(ws *workspace.Workspace, requireSelection bool) bool {
	if ws.AllowNativeMCPCLI {
		return false
	}
	state := ws.GetRuntimeState()
	if state != nil && (len(state.Grants) > 0 || (state.SelectedModeID != "" && state.SelectedModeID != "file_only")) {
		return false
	}
	contract := ws.RuntimeRequirementsSnapshot()
	if contract == nil {
		return true
	}
	mode, ok := contract.Mode("file_only")
	return ok && len(mode.Requires) == 0 && (!requireSelection || (state != nil && state.SelectedModeID == "file_only"))
}

func (h *Handler) checkMusicChild(scope projectlibrary.Scope, run *musicRun, beforeStaffing bool) error {
	ws, err := h.workspaceTaskStore.Get(run.child)
	if err != nil || validateMusicChild(ws, scope, run, beforeStaffing) != nil {
		return projectlibrary.ErrConflict
	}
	if h.workspaceStore != nil {
		folder, err := h.workspaceStore.Get(run.child)
		if err != nil || validateMusicChild(folder, scope, run, beforeStaffing) != nil {
			return projectlibrary.ErrConflict
		}
	}
	return nil
}

func validateMusicChild(ws *workspace.Workspace, scope projectlibrary.Scope, run *musicRun, beforeStaffing bool) error {
	d := run.Draft
	if ws == nil || ws.ID != run.child || ws.Status != workspace.StatusActive || ws.OwnerUserID != scope.OwnerUserID || ws.ParentID != scope.HomeID ||
		ws.Name != d.Name || ws.Mission != d.Goal || ws.GoalFirstRunPending || !musicAccessAllowed(ws, !beforeStaffing) {
		return projectlibrary.ErrConflict
	}
	agents := ws.GetAgentInstances()
	if len(agents) > 1 || (len(agents) == 1 && (agents[0].Name != d.Assistant || d.Assistant == "")) ||
		(!beforeStaffing && d.Assistant != "" && len(agents) == 0) {
		return projectlibrary.ErrConflict
	}
	if d.EntryID == "" {
		if !isMusicBase(scope) && !unassistedInterestProject(ws, scope, run) {
			return projectlibrary.ErrConflict
		}
		if len(ws.DirectoryReferences) != 0 || ws.GetAssistantProjectLink() != nil {
			return projectlibrary.ErrConflict
		}
		return nil
	}
	link := ws.GetAssistantProjectLink()
	if link == nil || link.StationWorkspaceID != scope.HomeID || !reviewedProjectBindings(link.ProjectBindings, agents) {
		return projectlibrary.ErrConflict
	}
	locator, err := workspace.GetProjectEntryLocator(ws.SharedData)
	if err != nil || locator == nil || len(ws.DirectoryReferences) != 1 || ws.DirectoryReferences[0].ID != locator.DirectoryReferenceID ||
		ws.DirectoryReferences[0].Path != run.Folder || (!locator.IsReference() && locator.RelativePath != d.File) {
		return projectlibrary.ErrConflict
	}
	return nil
}

// A new project starts at revision zero. The only reviewed transition is
// its first fill. A vacancy after a removal is an owner edit, never a retry.
func reviewedProjectBindings(bindings workspace.AssistantRoleBindingSet, agents []workspace.AgentInstance) bool {
	if len(agents) == 0 {
		return bindings.StateRevision == 0 && len(bindings.Bindings) == 0
	}
	if len(agents) != 1 || bindings.StateRevision != 1 || len(bindings.Bindings) != 1 {
		return false
	}
	b, agent := bindings.Bindings[0], agents[0]
	return b.AgentInstanceID == agent.ID && b.AgentName == agent.Name && b.RoleID == agent.RoleID
}

// This route can only assign the one already-hired and explicitly named
// assistant. No grant, creation, reservation, inferred name or unrelated repair.
func (h *Handler) assignMusicAssistant(ctx context.Context, scope projectlibrary.Scope, run *musicRun, tx *projectstaffing.Tx) error {
	offer, err := h.checkMusicTeam(scope, run)
	if err != nil {
		return err
	}
	staff := h.projectStaffing
	song, err := staff.Song(run.child)
	if err != nil || len(song.RequiredRoles()) != 1 || !reviewedProjectBindings(song.Link.ProjectBindings, song.Project.GetAgentInstances()) || !h.staffingProvidersReady(scope, song.Home, song) {
		return projectlibrary.ErrConflict
	}
	role := song.RequiredRoles()[0]
	if existing, ok := song.FilledRoles()[role.ID]; ok {
		if existing.Name != offer.Assistant || existing.RoleID != role.ID {
			return projectlibrary.ErrConflict
		}
	} else {
		if len(song.Project.GetAgentInstances()) != 0 {
			return projectlibrary.ErrConflict
		}
		fills, err := tx.Fill(run.child, []string{role.ID}, nil)
		if err != nil || len(fills) != 1 || fills[0].Mode != projectstaffing.ModeBind || fills[0].Name != run.Draft.Assistant ||
			(fills[0].SourceWitness != "" && fills[0].SourceWitness != offer.sourceWitness) {
			return projectlibrary.ErrConflict
		}
		if err := h.assistantWorkspaceRoleStaffer(ctx, run.child, []RoleStaffingFill{{Mode: "assign", Name: offer.Assistant, RoleID: role.ID, SourceWitness: offer.sourceWitness}}); err != nil {
			return err
		}
	}
	song, err = staff.Song(run.child)
	if err != nil || song.FilledRoles()[role.ID].Name != offer.Assistant {
		return projectlibrary.ErrConflict
	}
	return tx.Settle(run.child)
}
