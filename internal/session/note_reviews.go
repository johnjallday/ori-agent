package session

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// An approval belongs to an exact local note version, not to the continued
// existence of the ticket that approved it. A timestamp in an imported file
// alone is not proof of the note's identity or contents.
func reviewVersion(n *WorkspaceNote) string {
	v := *n
	v.CreatedAt, v.UpdatedAt = n.CreatedAt.UTC(), n.UpdatedAt.UTC()
	v.Tags = slices.Clone(n.Tags)
	slices.Sort(v.Tags)
	data, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// KeepApprovedNotes replaces the single local copy only AFTER Looks good has
// committed, while the decision still holds all the note write locks.
func (s *SQLiteStore) KeepApprovedNotes(ctx context.Context, notes []*WorkspaceNote) error {
	return s.db.InTransaction(ctx, func(tx *sql.Tx) error {
		for _, n := range notes {
			version := reviewVersion(n)
			if version == "" {
				return ErrNoteNotFound
			}
			if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO note_review_copies
				(note_id, workspace_id, kept_name, kept_content, current_version)
				VALUES (?,?,?,?,?)`, n.ID, n.WorkspaceID, n.Name, n.Content, version); err != nil {
				return err
			}
		}
		return nil
	})
}

// TrackNoteRewrite advances only an uninterrupted chain of saves starting at
// the approved version. Another writer (including a failed run) breaks it.
// No intermediate content is stored. A structured run may change its run ID
// between steps, but only a prior output of this same plan can carry over.
func (s *SQLiteStore) TrackNoteRewrite(ctx context.Context, before, after *WorkspaceNote, ticketID, runID string, store workspace.Store) error {
	var previous string
	var restored bool
	version := reviewVersion(before)
	err := s.db.QueryRowContext(ctx, `SELECT run_id, restored FROM note_review_copies
		WHERE note_id=? AND workspace_id=? AND current_version=? AND (ticket_id='' OR ticket_id=? OR restored=1)`,
		before.ID, before.WorkspaceID, version, ticketID).Scan(&previous, &restored)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if !restored && previous != "" && previous != runID {
		ws, err := store.Get(before.WorkspaceID)
		if err != nil {
			return err
		}
		t, err := ws.GetTask(ticketID)
		if err != nil || t.CurrentRunID != runID || !completedStep(t, previous) {
			return err
		}
	}
	// Putting it back reestablishes the exact approved baseline. Only a
	// subsequent host write can open a new comparison against that baseline.
	_, err = s.db.ExecContext(ctx, `UPDATE note_review_copies SET ticket_id=?, run_id=?, wrote_at=?, current_version=?, restored=0
		WHERE note_id=? AND workspace_id=? AND current_version=? AND run_id=?`,
		ticketID, runID, after.UpdatedAt.UnixNano(), reviewVersion(after), before.ID, before.WorkspaceID, version, previous)
	return err
}

func completedStep(t *workspace.Task, runID string) bool {
	for _, step := range t.ExecutionSteps {
		if step.RunID == runID && step.Status == workspace.TaskExecutionStepCompleted {
			return true
		}
	}
	return false
}

// ReviewCopy is never attached to a note, ticket or model context.
type ReviewCopy struct {
	Kept     NoteVersion
	Restored bool
}

// NoteReviewCopy binds the kept version to both the exact output receipt
// and the note as it stands now. A missing copy is an ordinary first review.
func (s *SQLiteStore) NoteReviewCopy(ctx context.Context, n *WorkspaceNote, ticketID string, write workspace.RunNoteWrite) (*ReviewCopy, error) {
	var c ReviewCopy
	var version string
	err := s.db.QueryRowContext(ctx, `SELECT kept_name, kept_content, current_version, restored FROM note_review_copies
		WHERE note_id=? AND workspace_id=? AND ticket_id=? AND run_id=? AND wrote_at=?`,
		n.ID, n.WorkspaceID, ticketID, write.RunID, write.UpdatedAt.UnixNano()).Scan(&c.Kept.Name, &c.Kept.Content, &version, &c.Restored)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if version == "" || version != reviewVersion(n) {
		return nil, ErrNoteNotFound
	}
	return &c, nil
}

// RestoreReviewNote consumes the copy and writes only name, content and
// timestamp in one transaction. The immutable run receipt still identifies
// the output; its local restored marker identifies the replacement. No
// follow-up ticket write has to succeed for sibling reviews to keep working.
func (s *SQLiteStore) RestoreReviewNote(ctx context.Context, files *workspace.FileStore, n *WorkspaceNote, ticketID string, write workspace.RunNoteWrite, kept NoteVersion) error {
	if n.ID != write.NoteID || !n.UpdatedAt.Equal(write.UpdatedAt) || kept == VersionOf(n) {
		return ErrNoteNotFound
	}
	restored := *n
	restored.Name, restored.Content, restored.UpdatedAt = kept.Name, kept.Content, time.Now()
	mirror := func(note *WorkspaceNote) workspace.NoteFileParams {
		return workspace.NoteFileParams{ID: note.ID, WorkspaceID: note.WorkspaceID, Name: note.Name, Content: note.Content, Tags: note.Tags, CreatedAt: note.CreatedAt, UpdatedAt: note.UpdatedAt}
	}
	before, after := mirror(n), mirror(&restored)
	version := reviewVersion(n)
	mirrored := false
	err := s.db.InTransaction(ctx, func(tx *sql.Tx) error {
		// Claim the exact copy first. This also takes SQLite's writer lock
		// before checking the live row (including edits from file import).
		result, err := tx.ExecContext(ctx, `UPDATE note_review_copies SET restored=1, current_version=?
			WHERE note_id=? AND workspace_id=? AND ticket_id=? AND run_id=? AND wrote_at=?
			AND current_version=? AND kept_name=? AND kept_content=? AND restored=0`,
			reviewVersion(&restored), n.ID, n.WorkspaceID, ticketID, write.RunID, write.UpdatedAt.UnixNano(), version, kept.Name, kept.Content)
		if err != nil {
			return err
		}
		if err := database.CheckRowsAffectedWithError(result, "note", ErrNoteNotFound); err != nil {
			return err
		}
		current, err := getNote(ctx, tx, n.ID)
		if err != nil || version == "" || reviewVersion(current) != version {
			return ErrNoteNotFound
		}
		if _, err := tx.ExecContext(ctx, `UPDATE workspace_notes SET name=?, content=?, updated_at=? WHERE id=? AND workspace_id=?`,
			restored.Name, restored.Content, restored.UpdatedAt, n.ID, n.WorkspaceID); err != nil {
			return err
		}
		if err := indexNoteHeadingsTx(ctx, tx, n.ID, restored.Content); err != nil {
			return err
		}
		if err := s.indexNoteLinksTx(ctx, tx, n.ID, restored.Content, n.WorkspaceID); err != nil {
			return err
		}
		if err := retroResolveBrokenLinks(ctx, tx, n.ID, n.WorkspaceID, restored.Name); err != nil {
			return err
		}
		if err := workspace.ReplaceNoteMirror(files, before, after); err != nil {
			return err
		}
		mirrored = true
		return nil
	})
	if err != nil && mirrored {
		// Commit failed. Reverse only our own exact bytes, never a newer edit.
		return errors.Join(err, workspace.ReplaceNoteMirror(files, after, before))
	}
	return err
}
