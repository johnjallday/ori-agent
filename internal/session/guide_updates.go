package session

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// A guide update is one change to the Documents guide that the manager
// proposed beside a reply (chat_guide_updates). It is only a proposal: the
// guide changes when the owner saves the wording they reviewed, and that save
// settles the proposal in its own transaction. Like the other reply marks it
// stays on this installation and goes with its message.

const (
	GuideUpdateOpen     = "open"
	GuideUpdateSaved    = "saved"
	GuideUpdateDeclined = "declined"
)

// GuideUpdate is the proposed wording of one section of the guide.
type GuideUpdate struct {
	MessageID   string `json:"message_id"`
	WorkspaceID string `json:"workspace_id"`
	Section     string `json:"section"`
	Guidance    string `json:"guidance"`
	State       string `json:"-"`
}

// GuideUpdateStore reads and writes guide updates. hybridStore implements it.
// Callers type-assert their session.HybridStore, as for ReplyMarkStore.
type GuideUpdateStore interface {
	// SaveGuideUpdate attaches a proposal to a stored reply, at most one each.
	SaveGuideUpdate(ctx context.Context, update GuideUpdate) error
	// LatestGuideUpdate is the conversation's newest proposal in any state, or
	// nil. A newer proposal takes the place of an unanswered one.
	LatestGuideUpdate(ctx context.Context, sessionID string) (*GuideUpdate, error)
	// DeclineGuideUpdate records "Not now" for one reply's open proposal. It
	// reports false when that reply has none.
	DeclineGuideUpdate(ctx context.Context, sessionID, messageID string) (bool, error)
}

func (h *hybridStore) SaveGuideUpdate(ctx context.Context, update GuideUpdate) error {
	return h.sqlite.SaveGuideUpdate(ctx, update)
}

func (h *hybridStore) LatestGuideUpdate(ctx context.Context, sessionID string) (*GuideUpdate, error) {
	return h.sqlite.LatestGuideUpdate(ctx, sessionID)
}

func (h *hybridStore) DeclineGuideUpdate(ctx context.Context, sessionID, messageID string) (bool, error) {
	return h.sqlite.DeclineGuideUpdate(ctx, sessionID, messageID)
}

func (s *SQLiteStore) SaveGuideUpdate(ctx context.Context, update GuideUpdate) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO chat_guide_updates(message_id, workspace_id, section, guidance, created_at)
		VALUES (?, ?, ?, ?, ?)`, update.MessageID, update.WorkspaceID, update.Section, update.Guidance, time.Now().UTC())
	if err != nil {
		return fmt.Errorf("failed to save guide update: %w", err)
	}
	return nil
}

func (s *SQLiteStore) LatestGuideUpdate(ctx context.Context, sessionID string) (*GuideUpdate, error) {
	var update GuideUpdate
	err := s.db.QueryRowContext(ctx, `SELECT u.message_id, u.workspace_id, u.section, u.guidance, u.state
		FROM chat_guide_updates u JOIN messages m ON m.id = u.message_id
		WHERE m.session_id = ? AND m.role = 'assistant' ORDER BY m.rowid DESC LIMIT 1`, sessionID).
		Scan(&update.MessageID, &update.WorkspaceID, &update.Section, &update.Guidance, &update.State)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to read guide update: %w", err)
	}
	return &update, nil
}

func (s *SQLiteStore) DeclineGuideUpdate(ctx context.Context, sessionID, messageID string) (bool, error) {
	result, err := s.db.ExecContext(ctx, `UPDATE chat_guide_updates SET state = 'declined'
		WHERE message_id = ? AND state = 'open' AND message_id IN (SELECT id FROM messages WHERE session_id = ?)`, messageID, sessionID)
	if err != nil {
		return false, fmt.Errorf("failed to decline guide update: %w", err)
	}
	n, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("failed to decline guide update: %w", err)
	}
	return n > 0, nil
}
