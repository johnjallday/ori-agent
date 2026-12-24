package session

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
)

// What became of a place on the person's answer to Have everyone look around.
// LookAllowed is the only one a line may still start; the skips say why the
// answer no longer covers the place, and a new question has to.
const (
	LookAllowed      = ""
	LookLeftOut      = "left_out"
	LookChanged      = "changed"
	LookNoModel      = "no_model"
	LookModelChanged = "model_changed"
)

// EverydayLookPlace is one place of that question, as it was answered. Review
// and ModelPin are witnesses to compare with, never a path or a credential.
type EverydayLookPlace struct {
	WorkspaceID string
	Name        string
	Manager     string
	Review      string
	Model       string // as the question named it; "" is a look that uses no AI
	ModelPin    string
	Outcome     string
}

// EverydayLookStore keeps one answer for each person and Personal HQ.
type EverydayLookStore struct{ db *database.DB }

func NewEverydayLookStore(db *database.DB) *EverydayLookStore { return &EverydayLookStore{db: db} }

// Places are the answer's places in the order they are looked at.
func (s *EverydayLookStore) Places(ctx context.Context, owner, hq string) (places []EverydayLookPlace, err error) {
	rows, err := s.db.QueryContext(ctx, `SELECT workspace_id, name, manager, review, model, model_pin, outcome
		FROM everyday_look_places WHERE owner_id=? AND hq_id=? ORDER BY position, workspace_id`, owner, hq)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		var p EverydayLookPlace
		if err := rows.Scan(&p.WorkspaceID, &p.Name, &p.Manager, &p.Review, &p.Model, &p.ModelPin, &p.Outcome); err != nil {
			return nil, err
		}
		places = append(places, p)
	}
	return places, rows.Err()
}

// EverydayLookReader is the model that question named for the assistant, which
// reads what the looks found. The zero value is a question that named none.
type EverydayLookReader struct{ Model, ModelPin string }

// Reader is the last answer's.
func (s *EverydayLookStore) Reader(ctx context.Context, owner, hq string) (r EverydayLookReader, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT reader_model, reader_pin FROM everyday_look_reports WHERE owner_id=? AND hq_id=?`, owner, hq).Scan(&r.Model, &r.ModelPin)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return r, err
}

// Replace saves a new answer in place of the last one, all of it or none.
func (s *EverydayLookStore) Replace(ctx context.Context, owner, hq string, places []EverydayLookPlace, reader EverydayLookReader) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `DELETE FROM everyday_look_places WHERE owner_id=? AND hq_id=?`, owner, hq); err != nil {
		return err
	}
	for i, p := range places {
		if _, err := tx.ExecContext(ctx, `INSERT INTO everyday_look_places
			(owner_id, hq_id, workspace_id, position, name, manager, review, model, model_pin, outcome) VALUES (?,?,?,?,?,?,?,?,?,?)`,
			owner, hq, p.WorkspaceID, i, p.Name, p.Manager, p.Review, p.Model, p.ModelPin, p.Outcome); err != nil {
			return err
		}
	}
	// The report of the last answer was about other places. Its message stays
	// in the conversation as text, and the next one goes under it.
	if _, err := tx.ExecContext(ctx, `INSERT INTO everyday_look_reports(owner_id,hq_id,session_id,message_id,picks,picked_by,made_at,reader_model,reader_pin)
		VALUES(?,?,'','','[]','',?,?,?) ON CONFLICT(owner_id,hq_id) DO UPDATE SET message_id='', picks='[]', folded='[]', picked_by='', seen_at=NULL,
		reader_model=excluded.reader_model, reader_pin=excluded.reader_pin`, owner, hq, time.Now().UTC(), reader.Model, reader.ModelPin); err != nil {
		return err
	}
	return tx.Commit()
}

// Skip records why an allowed place was passed over.
func (s *EverydayLookStore) Skip(ctx context.Context, owner, hq, workspaceID, outcome string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE everyday_look_places SET outcome=? WHERE owner_id=? AND hq_id=? AND workspace_id=? AND outcome=''`,
		outcome, owner, hq, workspaceID)
	return err
}

// Chosen is whether this HQ's last answer ticked the workspace, skipped since
// or not.
func (s *EverydayLookStore) Chosen(ctx context.Context, owner, hq, workspaceID string) (chosen bool, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM everyday_look_places
		WHERE owner_id=? AND hq_id=? AND workspace_id=? AND outcome<>?)`, owner, hq, workspaceID, LookLeftOut).Scan(&chosen)
	return chosen, err
}
