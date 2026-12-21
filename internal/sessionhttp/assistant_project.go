package sessionhttp

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/assistantcontext"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ReviewProject uses Blank's own manager declaration and effective model. A
// collision needs a different workspace name, not reuse or an invisible suffix.
func (h *Handler) ReviewProject(ctx context.Context, offer *session.ProjectOffer) error {
	plan, err := h.ReviewFolderManager(offer.Name)
	if err != nil {
		return err
	}
	// An unregistered folder (or dangling symlink) is still a conflict. Check
	// before claiming setup so that the person can change the name in chat.
	root, slug := h.createWorkspaceLocation(""), workspace.Slugify(offer.Name)
	if !filepath.IsAbs(root) || workspace.IsReservedTopLevelSlug(slug) {
		return session.ErrProjectChanged
	}
	if _, err := os.Lstat(filepath.Join(root, slug)); !errors.Is(err, os.ErrNotExist) { // #nosec G703 -- configured workspace directory and a single host-generated slug.
		return session.ErrProjectChanged
	}
	role := plan.Roles[0]
	if role.Action != "create" || role.Name != workspaceManagerBaseName(offer.Name) || h.workspaceNameTaken(ctx, offer.Name) {
		return session.ErrProjectChanged
	}
	offer.Manager, offer.Provider, offer.Model = role.Name, role.Provider, role.Model
	offer.PlanRevision, offer.ConfigDigest = plan.PlanRevision, role.ConfigDigest
	destination := h.projectDestination(role)
	offer.Destination, offer.DestinationPin, offer.CodexCLI = destination.Provider, destination.Pin, destination.CodexCLI
	return nil
}

type projectAcceptance struct {
	owner      assistantcontext.SaveOwner
	offer      session.ProjectOffer
	rolledBack bool // the Blank creator confirmed removal of all its effects
}

// claimProject runs at the ordinary creator's first-effect boundary. There
// is never a 'reviewed' row accessible to the generic confirmation endpoint.
// Both the chat revision and the operation are claimed or neither is.
func (h *Handler) claimProject(ctx context.Context, op *workspaceCreationOperation) error {
	p := op.project
	if h.hireConversationAllowed == nil || !h.hireConversationAllowed(ctx, op.Owner, p.offer.ConversationID) {
		return session.ErrProjectChanged
	}
	err := h.store.DB().InTransaction(ctx, func(tx *sql.Tx) error {
		if err := session.CheckProjectReview(ctx, tx, p.owner, p.offer); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE assistant_project_offers SET operation_id=? WHERE id=?`, op.ID, p.offer.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO workspace_creation_operations
			(id,owner_user_id,request_digest,source_digest,request_json,workspace_id,state)
			VALUES(?,?,?,?,?,?,'accepted')`, op.ID, op.Owner, op.Digest, op.SourceDigest, op.Request, op.WorkspaceID)
		return err
	})
	op.claimed = err == nil
	return err
}

func (h *Handler) SetupProject(r *http.Request, owner assistantcontext.SaveOwner, offer session.ProjectOffer) (*session.ProjectResult, error) {
	ctx := r.Context()
	user, err := h.creationOperationOwner(ctx)
	if err != nil || user != owner.UserID || offer.Question {
		return nil, session.ErrProjectChanged
	}
	if offer.OperationID == "" {
		fresh := offer
		if h.ReviewProject(ctx, &fresh) != nil || fresh.ProjectCard != offer.ProjectCard || fresh.PlanRevision != offer.PlanRevision || fresh.ConfigDigest != offer.ConfigDigest || fresh.DestinationPin != offer.DestinationPin {
			return nil, session.ErrProjectChanged
		}
		body, err := json.Marshal(map[string]any{
			"blank": true, "name": offer.Name, "mission": offer.Brief,
			"team_intent":   workspaceTeamIntent{Version: workspaceTeamIntentVersion, Mode: workspaceTeamModeStaffed, PlanRevision: offer.PlanRevision},
			"role_staffing": []roleStaffingInput{{RoleID: blankManagerRoleID, Mode: roleStaffingModeCreate, Name: offer.Manager}},
		})
		if err != nil {
			return nil, err
		}
		source, err := workspaceCreationSourceDigest(createWorkspaceRequest{Blank: true}, projecttemplates.Template{}, false)
		if err != nil {
			return nil, err
		}
		op := &workspaceCreationOperation{
			ID: uuid.NewString(), Owner: user, WorkspaceID: uuid.NewString(),
			Request: string(body), SourceDigest: source, Digest: creationReviewDigest(body, source),
			deferFirstGoal: true, project: &projectAcceptance{owner: owner, offer: offer},
		}
		// Once explicitly requested, let this bounded local create finish even
		// if the reply is lost. The owner and offer are still checked at claim.
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		_, err = h.executeReviewedCreation(r.WithContext(ctx), op)
		if !op.claimed || op.project.rolledBack {
			return nil, session.ErrProjectChanged
		}
		offer.OperationID = op.ID
		if err != nil {
			return &session.ProjectResult{}, nil
		}
	}
	return h.inspectProject(ctx, owner, offer, true), nil
}

// ReadProject is deliberately read-only. Reloading or following the link
// cannot repair a note, recreate an agent or arm a first run.
func (h *Handler) ReadProject(ctx context.Context, owner assistantcontext.SaveOwner, offer session.ProjectOffer) *session.ProjectResult {
	return h.inspectProject(ctx, owner, offer, false)
}

func (h *Handler) inspectProject(ctx context.Context, owner assistantcontext.SaveOwner, offer session.ProjectOffer, saveNote bool) *session.ProjectResult {
	result := &session.ProjectResult{}
	op, err := h.readWorkspaceCreationOperation(ctx, owner.UserID, offer.OperationID)
	if err != nil || h.workspaceTaskStore == nil || h.agentStore == nil {
		return result
	}
	stored := h.observeWorkspaceCreationResource(ctx, op)
	if stored == nil || stored.SharedData[workspace.AssistantProjectNoteKey] != offer.ID || stored.Name != offer.Name {
		return result
	}
	ws, err := h.readReviewedWorkspace(op.WorkspaceID)
	if err != nil || ws == nil || ws.ID != op.WorkspaceID || ws.OwnerUserID != owner.UserID || ws.Name != offer.Name || ws.FolderSlug == "" || (ws.Status != "" && ws.Status != workspace.StatusActive) || ws.SharedData[workspace.AssistantProjectNoteKey] != offer.ID {
		return result
	}
	result.WorkspaceID = ws.ID
	result.Route = "/workspaces/" + url.PathEscape(ws.FolderSlug)
	result.Goal = ws.Mission == offer.Brief && !ws.GoalFirstRunPending
	lead, ok := ws.FindUniqueAgentInstance(offer.Manager, "")
	if ok && lead.EntryPoint && lead.RoleID == blankManagerRoleID && lead.RoleSource == workspace.RoleSourceCreated && ws.EntryAgentName() == offer.Manager {
		profile, found := h.agentStore.GetAgent(offer.Manager)
		// Verify both ownership of the newly created definition and the
		// workspace snapshot that takes precedence at runtime, if present.
		local, hasLocal, readErr := h.workspaceTaskStore.GetWorkspaceAgent(ws.ID, offer.Manager)
		result.Manager = found && profile != nil && profile.WorkspaceManager.ManagesWorkspace(ws.ID) && profile.Settings.Model == offer.Model && profile.Settings.Provider == offer.Provider &&
			readErr == nil && (!hasLocal || local != nil && local.WorkspaceManager.ManagesWorkspace(ws.ID) && local.Settings.Model == offer.Model && local.Settings.Provider == offer.Provider)
	}
	offers := session.ProjectOffers{DB: h.store.DB()}
	words, err := offers.ProjectWords(ctx, owner, offer)
	if err != nil {
		return result
	}
	note, err := h.store.GetNote(ctx, offer.ID)
	if errors.Is(err, session.ErrNoteNotFound) && !offer.NoteSaved {
		result.RetryNote = true
		if !saveNote {
			return result
		}
		now := time.Now().UTC()
		note = &session.WorkspaceNote{ID: offer.ID, WorkspaceID: ws.ID, Name: "Project description", Content: words, CreatedAt: now, UpdatedAt: now}
		unlock := session.LockNoteWrite(note.ID)
		defer unlock()
		if offers.SaveNote(ctx, owner, offer, note) == nil {
			workspace.SyncNoteFile(h.workspaceStore, workspace.NoteFileParams{ID: note.ID, WorkspaceID: ws.ID, Name: note.Name, Content: note.Content, CreatedAt: now, UpdatedAt: now, CreateOnly: true})
			h.publishNoteCreated(ws.ID, note.ID)
		}
		// A competing press may have won the same unique note ID.
		note, err = h.store.GetNote(ctx, offer.ID)
	}
	result.Note = err == nil && note != nil && note.WorkspaceID == ws.ID && note.Content == words
	if result.Note {
		result.RetryNote = false
	}
	return result
}
