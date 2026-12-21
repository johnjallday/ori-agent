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

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ReviewVersion identifies the exact local note, including its creation and
// update times. An imported file can reproduce a timestamp without the text.
func ReviewVersion(n *WorkspaceNote) string {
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

// TrackNoteRewrite runs under the note write lock, before the tool replaces
// the ticket receipt. Looks good committed the approved fingerprint with the
// decision itself. Only copy an exact match, even across tickets or attempts.
func (s *SQLiteStore) TrackNoteRewrite(ctx context.Context, before, after *WorkspaceNote, ticketID string, store workspace.Store) error {
	ws, err := store.Get(before.WorkspaceID)
	if err != nil {
		return err
	}
	t, err := ws.GetTask(ticketID)
	if err != nil || t.WorkspaceID != before.WorkspaceID || !workspace.BoundTicketRun(ctx, t) {
		return workspace.ErrTicketVersionConflict
	}
	version, next := ReviewVersion(before), ReviewVersion(after)
	if version == "" || next == "" {
		return ErrNoteNotFound
	}
	for i := range ws.Tasks {
		source := &ws.Tasks[i]
		if source.WorkspaceID != before.WorkspaceID || !slices.Contains(source.LinkedNoteIDs, before.ID) {
			continue
		}
		for _, out := range source.RunNotes {
			if out.NoteID == before.ID && out.ApprovedVersion == version {
				_, err = s.db.ExecContext(ctx, `INSERT OR REPLACE INTO note_review_copies
					(note_id,workspace_id,kept_name,kept_content,current_version,ticket_id,run_id,wrote_at)
					VALUES (?,?,?,?,?,?,?,?)`, before.ID, before.WorkspaceID, before.Name, before.Content, next, ticketID, t.CurrentRunID, after.UpdatedAt.UnixNano())
				return err
			}
		}
	}
	// A later save can advance this exact chain, including the next step
	// of a structured plan. Another writer (even a failed run) breaks it.
	var previous string
	var restored bool
	err = s.db.QueryRowContext(ctx, `SELECT run_id, restored FROM note_review_copies
		WHERE note_id=? AND workspace_id=? AND current_version=? AND (ticket_id=? OR restored=1)`,
		before.ID, before.WorkspaceID, version, ticketID).Scan(&previous, &restored)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if !restored && previous != t.CurrentRunID && !slices.ContainsFunc(t.ExecutionSteps, func(step workspace.TaskExecutionStep) bool {
		return step.RunID == previous && step.Status == workspace.TaskExecutionStepCompleted
	}) {
		return nil
	}
	_, err = s.db.ExecContext(ctx, `UPDATE note_review_copies SET ticket_id=?, run_id=?, wrote_at=?, current_version=?, restored=0
		WHERE note_id=? AND workspace_id=? AND current_version=? AND run_id=?`,
		ticketID, t.CurrentRunID, after.UpdatedAt.UnixNano(), next, before.ID, before.WorkspaceID, version, previous)
	return err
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
	if version == "" || version != ReviewVersion(n) {
		return nil, ErrNoteNotFound
	}
	return &c, nil
}

// Check the SQLite authorities again under the writer lock: a legacy Save
// or a run cancellation need not take the workspace Update lock.
func checkRestoreOwner(ctx context.Context, tx *sql.Tx, t *workspace.Task, write workspace.RunNoteWrite) error {
	var raw string
	err := tx.QueryRowContext(ctx, `SELECT j.value FROM workspaces w, json_each(w.tasks_json) j
		WHERE w.id=? AND w.status NOT IN ('trashed','missing') AND json_extract(j.value,'$.id')=?`, t.WorkspaceID, t.ID).Scan(&raw)
	var current workspace.Task
	if err != nil || json.Unmarshal([]byte(raw), &current) != nil || current.WorkspaceID != t.WorkspaceID ||
		current.TicketVersion != t.TicketVersion || current.CurrentRunID != t.CurrentRunID ||
		current.Status != workspace.TaskStatusCompleted || current.CanonicalState() != workspace.TicketStateReview {
		return workspace.ErrTicketVersionConflict
	}
	if !slices.ContainsFunc(current.NoteOutputs(), func(out workspace.RunNoteWrite) bool {
		return out.NoteID == write.NoteID && out.RunID == write.RunID && out.Version == write.Version && out.UpdatedAt.Equal(write.UpdatedAt)
	}) {
		return workspace.ErrTicketVersionConflict
	}
	var count int
	err = tx.QueryRowContext(ctx, `SELECT count(*) FROM workspace_runs WHERE workspace_id=? AND id IN (?,?)
		AND status='succeeded' AND json_extract(scope_json,'$.target_task_id')=?`, t.WorkspaceID, t.CurrentRunID, write.RunID, t.ID).Scan(&count)
	want := 1
	if t.CurrentRunID != write.RunID {
		want++
	}
	if err != nil || count != want {
		return workspace.ErrTicketVersionConflict
	}
	return nil
}

// RestoreReviewNote consumes the copy and writes only name, content and
// timestamp in one transaction. The immutable run receipt still identifies
// the output; its local restored marker identifies the replacement. No
// follow-up ticket write has to succeed for sibling reviews to keep working.
func (s *SQLiteStore) RestoreReviewNote(ctx context.Context, files *workspace.FileStore, n *WorkspaceNote, ticket *workspace.Task, write workspace.RunNoteWrite, kept NoteVersion) error {
	version := ReviewVersion(n)
	if n.ID != write.NoteID || !n.UpdatedAt.Equal(write.UpdatedAt) || kept == VersionOf(n) || version == "" || version != write.Version {
		return ErrNoteNotFound
	}
	restored := *n
	restored.Name, restored.Content, restored.UpdatedAt = kept.Name, kept.Content, time.Now()
	token := uuid.New()
	file, err := workspace.PrepareNoteMirrorRestore(files, reviewMirror(n), reviewMirror(&restored), token)
	if err != nil {
		return err
	}
	// Journal only an opaque scratch identity, never another note body.
	// Recovery uses the DB commit to choose which mirror to publish.
	result, err := s.db.ExecContext(ctx, `UPDATE note_review_copies SET mirror_pending=? WHERE note_id=? AND current_version=? AND restored=0 AND mirror_pending=''`, token.String(), n.ID, version)
	if err == nil {
		err = database.CheckRowsAffectedWithError(result, "note", ErrNoteNotFound)
	}
	if err != nil {
		return errors.Join(err, file.Finish(false))
	}
	err = s.db.InTransaction(ctx, func(tx *sql.Tx) error {
		// Claim the exact copy first. This also takes SQLite's writer lock
		// before checking the live row (including edits from file import).
		result, err := tx.ExecContext(ctx, `UPDATE note_review_copies SET restored=1, current_version=?
			WHERE note_id=? AND workspace_id=? AND ticket_id=? AND run_id=? AND wrote_at=?
			AND current_version=? AND kept_name=? AND kept_content=? AND restored=0 AND mirror_pending=?`,
			ReviewVersion(&restored), n.ID, n.WorkspaceID, ticket.ID, write.RunID, write.UpdatedAt.UnixNano(), version, kept.Name, kept.Content, token.String())
		if err != nil {
			return err
		}
		if err := database.CheckRowsAffectedWithError(result, "note", ErrNoteNotFound); err != nil {
			return err
		}
		if err := checkRestoreOwner(ctx, tx, ticket, write); err != nil {
			return err
		}
		current, err := getNote(ctx, tx, n.ID)
		if err != nil || ReviewVersion(current) != version {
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
		return file.Claim()
	})
	if finishErr := file.Finish(err == nil); finishErr != nil {
		return errors.Join(err, finishErr)
	}
	return errors.Join(err, s.finishReviewMirror(ctx, n.ID, token))
}

func reviewMirror(note *WorkspaceNote) workspace.NoteFileParams {
	return workspace.NoteFileParams{ID: note.ID, WorkspaceID: note.WorkspaceID, Name: note.Name, Content: note.Content, Tags: note.Tags, CreatedAt: note.CreatedAt, UpdatedAt: note.UpdatedAt}
}

func (s *SQLiteStore) finishReviewMirror(ctx context.Context, id string, token uuid.UUID) error {
	_, err := s.db.ExecContext(ctx, `UPDATE note_review_copies SET mirror_pending='' WHERE note_id=? AND mirror_pending=?`, id, token.String())
	return err
}

// RecoverNoteReviews runs before serving requests. Release the SQLite
// connection before resolving any folder, just as during a normal restore.
func (s *SQLiteStore) RecoverNoteReviews(ctx context.Context, files *workspace.FileStore) error {
	type pending struct {
		id, version string
		token       uuid.UUID
		committed   bool
	}
	var entries []pending
	rows, err := s.db.QueryContext(ctx, `SELECT note_id,current_version,mirror_pending,restored FROM note_review_copies WHERE mirror_pending!=''`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var p pending
		if err := rows.Scan(&p.id, &p.version, &p.token, &p.committed); err != nil {
			_ = rows.Close()
			return err
		}
		entries = append(entries, p)
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}
	var failures error
	for _, p := range entries {
		n, err := s.GetNote(ctx, p.id)
		if err != nil || ReviewVersion(n) != p.version {
			continue
		}
		if err = workspace.RecoverNoteMirror(files, reviewMirror(n), p.token, p.committed); err == nil {
			err = s.finishReviewMirror(ctx, n.ID, p.token)
		}
		failures = errors.Join(failures, err)
	}
	return failures
}
