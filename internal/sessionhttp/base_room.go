package sessionhttp

import (
	"database/sql"
	"errors"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/session"
)

// An index of titles for the room. Full text, validated addresses and project
// copy versions are still read by the paginated collection on explicit open.
type roomItem struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Kind   string `json:"kind"`
	Pinned bool   `json:"pinned,omitempty"`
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
			items = append(items, roomItem{ID: note.ID, Title: note.Name, Kind: kind, Pinned: kind == collectedResource && pins[note.ID]})
		}
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"appearance": appearance, "items": items, "collection": collection, "collection_revision": collection.Revision})
}

// UpdateBaseRoom accepts one explicit display choice at a time.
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
		ProjectID  string  `json:"project_id"`
		Starred    *bool   `json:"starred"`
		Interest   *string `json:"interest"`
		Revision   string  `json:"revision"`
		Appearance string  `json:"appearance"`
		NoteID     string  `json:"note_id"`
		Pinned     *bool   `json:"pinned"`
	}
	if !decodeStrictAction(w, r, &change, "Invalid room change") {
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
			ref, findErr := home.GetDirectoryReference(change.ProjectID)
			if findErr != nil || ref == nil || ref.BaseProjectMarker == "" || c.Interest != "code" {
				_ = orihttp.RespondNotFound(w, "Project not found in this Base")
				return
			}
			if *change.Starred {
				if c.Stars == nil {
					c.Stars = make(map[string]bool)
				}
				c.Stars[ref.ID] = true
			} else {
				delete(c.Stars, ref.ID)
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
