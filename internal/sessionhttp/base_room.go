package sessionhttp

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// An index of titles for the room. Full text, validated addresses and project
// copy versions are still read by the paginated collection on explicit open.
type roomItem struct {
	DeleteReview string `json:"delete_review"`
	ID           string `json:"id"`
	Title        string `json:"title"`
	Kind         string `json:"kind"`
	Pinned       bool   `json:"pinned,omitempty"`
}

func (h *Handler) showBaseRoom(w http.ResponseWriter, r *http.Request, scope projectlibrary.Scope) {
	ctx, db := r.Context(), h.store.DB()
	fail := func() { _ = orihttp.RespondInternalError(w, "This room could not be read") }
	collection, readErr := h.readCollection(ctx, scope.OwnerUserID, scope.HomeID)
	if readErr != nil {
		fail()
		return
	}
	appearance := "study"
	err := db.QueryRowContext(ctx, `SELECT appearance FROM base_appearances WHERE owner_id=? AND base_id=?`, scope.OwnerUserID, scope.HomeID).Scan(&appearance)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		fail()
		return
	}
	pins := make(map[string]bool)
	rows, err := db.QueryContext(ctx, `SELECT note_id FROM base_focus WHERE owner_id=? AND base_id=?`, scope.OwnerUserID, scope.HomeID)
	if err != nil {
		fail()
		return
	}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			break
		}
		pins[id] = true
	}
	if closeErr := rows.Close(); err != nil || closeErr != nil || rows.Err() != nil {
		fail()
		return
	}
	listed, err := h.store.ListNotesByWorkspace(ctx, scope.HomeID)
	if err != nil {
		fail()
		return
	}
	items := make([]roomItem, 0, len(listed))
	for _, note := range listed {
		kind := collectedKind(note.Tags)
		if kind != "" && note.WorkspaceID == scope.HomeID && note.VaultRef == nil {
			review := baseNoteReview(scope.OwnerUserID, scope.HomeID, note.ID, note.Name, note.Tags, note.CreatedAt, note.UpdatedAt)
			items = append(items, roomItem{DeleteReview: review, ID: note.ID, Title: note.Name, Kind: kind, Pinned: kind == collectedResource && pins[note.ID]})
		}
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"appearance": appearance, "items": items, "collection": collection, "collection_revision": collection.Revision})
}

func baseNoteReview(owner, base, id, name string, tags []string, created, updated time.Time) string {
	ordered := slices.Clone(tags)
	slices.Sort(ordered)
	return baseProof("delete-note", owner, base, id, name, ordered, created.UTC(), updated.UTC())
}

func (h *Handler) deleteBaseNote(ctx context.Context, ws *workspace.Workspace, id, review string) error {
	unlock := session.LockNoteWrite(id)
	defer unlock()
	var removed *session.WorkspaceNote
	err := h.store.DB().InTransaction(ctx, func(tx *sql.Tx) error {
		var one int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM workspaces WHERE id=? AND owner_user_id=? AND kind='group' AND status='active' AND version=?`, ws.ID, ws.OwnerUserID, ws.Version).Scan(&one); err != nil {
			return err
		}
		var err error
		removed, err = session.DeleteReviewedNoteTx(ctx, tx, ws.ID, id, func(n *session.WorkspaceNote) bool {
			return n.VaultRef == nil && collectedKind(n.Tags) != "" &&
				review == baseNoteReview(ws.OwnerUserID, ws.ID, n.ID, n.Name, n.Tags, n.CreatedAt, n.UpdatedAt)
		})
		return err
	})
	if err == nil {
		h.deleteNoteFile(removed)
	}
	return err
}

// UpdateBaseRoom accepts one explicit collection or display choice at a time.
// Recheck the primary group and note in the write transaction. Never treat a
// Music provider, ordinary group or another owner's note as a study resource.
func (h *Handler) UpdateBaseRoom(w http.ResponseWriter, r *http.Request) {
	scope, home, ok := h.baseCollectionScope(w, r)
	if !ok {
		return
	}
	if isMusicBase(scope) {
		_ = orihttp.RespondNotFound(w, "Room not found")
		return
	}
	var change struct {
		DeleteReview string  `json:"delete_review"`
		ProjectID    string  `json:"project_id"`
		Starred      *bool   `json:"starred"`
		Interest     *string `json:"interest"`
		Revision     string  `json:"revision"`
		Appearance   string  `json:"appearance"`
		NoteID       string  `json:"note_id"`
		Pinned       *bool   `json:"pinned"`
	}
	if !decodeStrictAction(w, r, &change, "Invalid room change") {
		return
	}
	if change.DeleteReview != "" {
		if !h.localBasePage(r) {
			_ = orihttp.RespondForbidden(w, "Open this Base on this device.")
			return
		}
		if change.NoteID == "" || change.Interest != nil || change.Starred != nil || change.ProjectID != "" || change.Appearance != "" || change.Pinned != nil || change.Revision != "" {
			_ = orihttp.RespondBadRequest(w, "Choose one saved item")
			return
		}
		if err := h.deleteBaseNote(r.Context(), home, change.NoteID, change.DeleteReview); err != nil {
			_ = orihttp.RespondConflict(w, "Couldn’t delete this item. Reload to check the current version.")
			return
		}
		_ = orihttp.RespondSuccess(w, map[string]bool{"saved": true})
		return
	}
	if change.Interest != nil || change.Starred != nil || change.ProjectID != "" {
		interest := change.Interest != nil && validBaseInterest(*change.Interest) && change.Starred == nil && change.ProjectID == ""
		star := change.Interest == nil && change.Starred != nil && change.ProjectID != ""
		if (!interest && !star) || change.Appearance != "" || change.NoteID != "" || change.Pinned != nil {
			_ = orihttp.RespondBadRequest(w, "Choose one interest or project")
			return
		}
		c, err := h.readCollection(r.Context(), scope.OwnerUserID, scope.HomeID)
		if interest {
			c.Interest = *change.Interest
		} else {
			project := slices.ContainsFunc(home.DirectoryReferences, func(ref workspace.DirectoryReference) bool {
				return ref.BaseItemID() == change.ProjectID && ref.Purpose == "" && ref.BaseProjectMarker != ""
			})
			if !project || c.Interest != "code" {
				_ = orihttp.RespondNotFound(w, "Project not found in this Base")
				return
			}
			if *change.Starred {
				if c.Stars == nil {
					c.Stars = make(map[string]bool)
				}
				c.Stars[change.ProjectID] = true
			} else {
				delete(c.Stars, change.ProjectID)
			}
		}
		if err != nil || c.Revision != change.Revision || h.saveCollection(r.Context(), home, c) != nil {
			_ = orihttp.RespondConflict(w, "Reopen this Base to check the latest collection.")
			return
		}
		_ = orihttp.RespondSuccess(w, map[string]bool{"saved": true})
		return
	}
	appearance := change.Pinned == nil && change.NoteID == "" &&
		(change.Appearance == "study" || change.Appearance == "travel")
	pin := change.Pinned != nil && change.NoteID != "" && change.Appearance == ""
	if !pin && !appearance {
		_ = orihttp.RespondBadRequest(w, "Choose a room appearance or a resource")
		return
	}
	ctx, owner, base := r.Context(), scope.OwnerUserID, scope.HomeID
	err := h.store.DB().InTransaction(ctx, func(tx *sql.Tx) error {
		var current int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM workspaces WHERE id=? AND owner_user_id=? AND kind='group' AND status='active' AND version=?`, base, owner, home.Version).Scan(&current); err != nil {
			return err
		}
		if appearance {
			_, err := tx.ExecContext(ctx, `INSERT INTO base_appearances(owner_id,base_id,appearance) VALUES(?,?,?)
			ON CONFLICT(owner_id,base_id) DO UPDATE SET appearance=excluded.appearance`, owner, base, change.Appearance)
			return err
		}
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM workspace_notes n
		WHERE n.workspace_id=? AND n.id=? AND COALESCE(n.vault_reference_json,'')=''
		AND EXISTS (SELECT 1 FROM note_tags WHERE note_id=n.id AND tag=?)
		AND NOT EXISTS (SELECT 1 FROM note_tags WHERE note_id=n.id AND tag IN (?,?,?,?))`,
			base, change.NoteID, session.NoteTagBaseResource, session.NoteTagBaseIdea, session.NoteTagBaseReference, session.NoteTagSongIdea, session.NoteTagSongReference).Scan(&current); err != nil {
			return err
		}
		if *change.Pinned {
			_, err := tx.ExecContext(ctx, `INSERT INTO base_focus(owner_id,base_id,note_id) VALUES(?,?,?) ON CONFLICT DO NOTHING`, owner, base, change.NoteID)
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM base_focus WHERE owner_id=? AND base_id=? AND note_id=?`, owner, base, change.NoteID)
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		_ = orihttp.RespondNotFound(w, "This Base or resource changed")
		return
	}
	if err != nil {
		_ = orihttp.RespondInternalError(w, "Could not update the room")
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]bool{"saved": true})
}
