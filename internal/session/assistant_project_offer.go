package session

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/assistantcontext"
	"github.com/johnjallday/ori-agent/internal/database"
)

// ProjectCard is the public review. No transcript, model arguments, or creation
// request travels back from the browser as authority to create a workspace.
type ProjectCard struct {
	ID             string `json:"id"`
	Revision       string `json:"revision"`
	ConversationID string `json:"conversation_id"`
	MessageID      string `json:"message_id"`
	Name           string `json:"name"`
	Manager        string `json:"manager"`
	Provider       string `json:"provider"`
	Model          string `json:"model"`
	Brief          string `json:"brief"`
}

type ProjectOffer struct {
	ProjectCard
	PlanRevision string
	ConfigDigest string
	Sources      []string // ordered canonical user message IDs, never model-selected text
	Question     bool
	OperationID  string `json:"-"`
}

type ProjectOffers struct{ DB *database.DB }

var ErrProjectChanged = errors.New("the project review has changed")

// Only the latest reply can authorize setup. Source edits, deletes, imports
// and owner changes also invalidate it through the session's context epoch.
func (s ProjectOffers) List(ctx context.Context, owner assistantcontext.SaveOwner, id string) ([]ProjectOffer, error) {
	var offers []ProjectOffer
	err := s.DB.InTransaction(ctx, func(tx *sql.Tx) error {
		chat, err := readContextOwner(ctx, tx, id, owner)
		if err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT proposal,COALESCE(operation_id,'') FROM assistant_project_offers
			WHERE session_id=? AND owner=? AND state_version=? AND epoch=? AND
			(operation_id IS NOT NULL OR message_id=(SELECT id FROM messages WHERE session_id=? ORDER BY rowid DESC LIMIT 1))
			ORDER BY rowid DESC LIMIT 32`, id, owner.UserID, owner.StateVersion, chat.ContextEpoch, id)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var raw string
			var offer ProjectOffer
			if err := rows.Scan(&raw, &offer.OperationID); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(raw), &offer); err != nil {
				return err
			}
			offers = append(offers, offer)
		}
		return rows.Err()
	})
	return offers, err
}

// Save binds the offer to the actual saved pair. A clarification can extend
// only the immediately preceding, still-unclaimed project (not chat history).
func (s ProjectOffers) Save(ctx context.Context, owner assistantcontext.SaveOwner, offer *ProjectOffer, userMessage string, previous *ProjectOffer) error {
	return s.DB.InTransaction(ctx, func(tx *sql.Tx) error {
		id := offer.ConversationID
		chat, err := readContextOwner(ctx, tx, id, owner)
		if err != nil {
			return err
		}
		var reply, user string
		if err := tx.QueryRowContext(ctx, `SELECT
			(SELECT id FROM messages WHERE session_id=? AND continuity_source_sequence IS NULL AND role='assistant' ORDER BY rowid DESC LIMIT 1),
			(SELECT id FROM messages WHERE session_id=? AND continuity_source_sequence IS NULL AND role='user' ORDER BY rowid DESC LIMIT 1)`, id, id).Scan(&reply, &user); err != nil || reply != offer.MessageID || user != userMessage {
			return ErrProjectChanged
		}
		if previous != nil {
			var revision string
			err := tx.QueryRowContext(ctx, `SELECT json_extract(proposal,'$.revision') FROM assistant_project_offers
				WHERE id=? AND session_id=? AND owner=? AND state_version=? AND epoch=? AND operation_id IS NULL
				AND message_id=(SELECT id FROM messages WHERE session_id=? ORDER BY rowid DESC LIMIT 1 OFFSET 2)`,
				previous.ID, id, owner.UserID, owner.StateVersion, chat.ContextEpoch, id).Scan(&revision)
			if err != nil || revision != previous.Revision || len(previous.Sources) >= 16 {
				return ErrProjectChanged
			}
			offer.Sources = previous.Sources
		}
		offer.Sources = append(offer.Sources, userMessage)
		offer.ID, offer.Revision = uuid.NewString(), uuid.NewString()
		raw, err := json.Marshal(offer)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO assistant_project_offers(id,session_id,message_id,owner,state_version,epoch,proposal)
			VALUES(?,?,?,?,?,?,?)`, offer.ID, id, offer.MessageID, owner.UserID, owner.StateVersion, chat.ContextEpoch, string(raw))
		return err
	})
}

// Edit and acceptance compete for the same saved revision in SQLite.
func (s ProjectOffers) Edit(ctx context.Context, owner assistantcontext.SaveOwner, offer *ProjectOffer) error {
	return s.DB.InTransaction(ctx, func(tx *sql.Tx) error {
		if err := CheckProjectReview(ctx, tx, owner, *offer); err != nil {
			return err
		}
		offer.Revision = uuid.NewString()
		raw, err := json.Marshal(offer)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE assistant_project_offers SET proposal=? WHERE id=?`, string(raw), offer.ID)
		return err
	})
}

func CheckProjectReview(ctx context.Context, tx *sql.Tx, owner assistantcontext.SaveOwner, offer ProjectOffer) error {
	chat, err := readContextOwner(ctx, tx, offer.ConversationID, owner)
	if err != nil {
		return err
	}
	var revision string
	err = tx.QueryRowContext(ctx, `SELECT json_extract(proposal,'$.revision') FROM assistant_project_offers
		WHERE id=? AND session_id=? AND owner=? AND state_version=? AND epoch=? AND operation_id IS NULL
		AND message_id=(SELECT id FROM messages WHERE session_id=? ORDER BY rowid DESC LIMIT 1)`,
		offer.ID, chat.ID, owner.UserID, owner.StateVersion, chat.ContextEpoch, chat.ID).Scan(&revision)
	if err != nil || revision != offer.Revision || offer.Question {
		return ErrProjectChanged
	}
	return nil
}
