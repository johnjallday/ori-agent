package session

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

// What the host remembers about a workspace conversation's replies, beside the
// messages and never inside them (PRD keep-reply-as-note):
//
//   - a reply kept as a workspace note (chat_reply_notes), so the reply can show
//     its receipt after a reload; the row goes with the note or the message;
//   - the one offer an entry agent attached to a reply (chat_reply_offers), and
//     whether the owner dismissed it. A pressed offer needs no state: pressing
//     sends a message, so its reply is no longer the latest.
//
// Both tables are installation-local app records: they never travel in a
// workspace export or a continuity file.

// ReplyNote is a reply that was kept as a note, with the note's current name.
type ReplyNote struct {
	MessageID string `json:"message_id"`
	NoteID    string `json:"note_id"`
	NoteName  string `json:"name"`
}

// ReplyOffer is one suggested next message attached to a stored reply.
type ReplyOffer struct {
	MessageID string `json:"message_id"`
	Question  string `json:"question,omitempty"`
	Reply     string `json:"reply"`
	Dismissed bool   `json:"-"`
}

// ReplyMarkStore reads and writes those records. hybridStore implements it;
// callers type-assert their session.HybridStore, so stores that predate it
// (test doubles among them) simply offer neither Keep nor offers.
type ReplyMarkStore interface {
	// KeptReplyNotes lists the replies of one session kept as notes that still
	// exist, oldest first. A deleted note is not listed (FR26).
	KeptReplyNotes(ctx context.Context, sessionID string) ([]ReplyNote, error)
	// KeptReplyNote is the live note a reply was kept as, or nil.
	KeptReplyNote(ctx context.Context, messageID string) (*ReplyNote, error)
	// LinkReplyNote records that a save kept a reply as a note. Repeating the
	// same operation is a no-op.
	LinkReplyNote(ctx context.Context, operationID, messageID, workspaceID, noteID string) error
	// SaveReplyOffer attaches an offer to a stored reply. A reply has at most
	// one; a second save for the same reply is refused.
	SaveReplyOffer(ctx context.Context, offer ReplyOffer) error
	// OpenReplyOffer is the offer still shown in a session: the one attached
	// to its latest message when that message is a reply and the offer was
	// not dismissed. Otherwise nil (FR39, FR40).
	OpenReplyOffer(ctx context.Context, sessionID string) (*ReplyOffer, error)
	// DismissReplyOffer records "Not now" for the offer on one reply of a
	// session. It reports false when that reply has no offer.
	DismissReplyOffer(ctx context.Context, sessionID, messageID string) (bool, error)
}

// ErrReplyOfferExists is returned when a reply already carries an offer.
var ErrReplyOfferExists = errors.New("this reply already has an offer")

// replyNoteNamespace scopes ReplyNoteID's derived ids.
var replyNoteNamespace = uuid.MustParse("5f0c4f8e-2d0a-4b7e-9a51-6f1f3c2a8d10")

// ReplyNoteID is the id of the note one Keep creates. It is derived from the
// conversation, the reply and the save's operation id, so the note store's
// primary key makes the same save create at most one note: a double press, a
// retry after a timeout, two identical requests at once, or a retry after the
// first attempt stopped between the note and its link (FR24).
func ReplyNoteID(sessionID, messageID, operationID string) string {
	key := strings.Join([]string{strings.TrimSpace(sessionID), strings.TrimSpace(messageID), strings.TrimSpace(operationID)}, "\x00")
	return uuid.NewSHA1(replyNoteNamespace, []byte(key)).String()
}

// --- hybridStore: passthrough to SQLite --------------------------------------

func (h *hybridStore) KeptReplyNotes(ctx context.Context, sessionID string) ([]ReplyNote, error) {
	return h.sqlite.KeptReplyNotes(ctx, sessionID)
}

func (h *hybridStore) KeptReplyNote(ctx context.Context, messageID string) (*ReplyNote, error) {
	return h.sqlite.KeptReplyNote(ctx, messageID)
}

func (h *hybridStore) LinkReplyNote(ctx context.Context, operationID, messageID, workspaceID, noteID string) error {
	return h.sqlite.LinkReplyNote(ctx, operationID, messageID, workspaceID, noteID)
}

func (h *hybridStore) SaveReplyOffer(ctx context.Context, offer ReplyOffer) error {
	return h.sqlite.SaveReplyOffer(ctx, offer)
}

func (h *hybridStore) OpenReplyOffer(ctx context.Context, sessionID string) (*ReplyOffer, error) {
	return h.sqlite.OpenReplyOffer(ctx, sessionID)
}

func (h *hybridStore) DismissReplyOffer(ctx context.Context, sessionID, messageID string) (bool, error) {
	return h.sqlite.DismissReplyOffer(ctx, sessionID, messageID)
}

// --- SQLite ------------------------------------------------------------------

func (s *SQLiteStore) KeptReplyNotes(ctx context.Context, sessionID string) ([]ReplyNote, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT l.message_id, l.note_id, n.name
		FROM chat_reply_notes l
		JOIN messages m ON m.id = l.message_id
		JOIN workspace_notes n ON n.id = l.note_id
		WHERE m.session_id = ?
		ORDER BY m.rowid, l.created_at`, sessionID)
	if err != nil {
		return nil, fmt.Errorf("failed to read kept replies: %w", err)
	}
	defer func() { _ = rows.Close() }()
	notes := []ReplyNote{}
	seen := map[string]bool{}
	for rows.Next() {
		var note ReplyNote
		if err := rows.Scan(&note.MessageID, &note.NoteID, &note.NoteName); err != nil {
			return nil, fmt.Errorf("failed to read kept replies: %w", err)
		}
		// One receipt per reply: the first note it was kept as.
		if seen[note.MessageID] {
			continue
		}
		seen[note.MessageID] = true
		notes = append(notes, note)
	}
	return notes, rows.Err()
}

func (s *SQLiteStore) KeptReplyNote(ctx context.Context, messageID string) (*ReplyNote, error) {
	var note ReplyNote
	err := s.db.QueryRowContext(ctx, `
		SELECT l.message_id, l.note_id, n.name
		FROM chat_reply_notes l
		JOIN workspace_notes n ON n.id = l.note_id
		WHERE l.message_id = ?
		ORDER BY l.created_at LIMIT 1`, messageID).Scan(&note.MessageID, &note.NoteID, &note.NoteName)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to read kept reply: %w", err)
	}
	return &note, nil
}

func (s *SQLiteStore) LinkReplyNote(ctx context.Context, operationID, messageID, workspaceID, noteID string) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO chat_reply_notes (operation_id, message_id, workspace_id, note_id, created_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(operation_id) DO NOTHING`, operationID, messageID, workspaceID, noteID, time.Now().UTC())
	if err != nil {
		return fmt.Errorf("failed to link kept reply: %w", err)
	}
	return nil
}

func (s *SQLiteStore) SaveReplyOffer(ctx context.Context, offer ReplyOffer) error {
	result, err := s.db.ExecContext(ctx, `
		INSERT INTO chat_reply_offers (message_id, question, reply, dismissed, created_at)
		VALUES (?, ?, ?, 0, ?)
		ON CONFLICT(message_id) DO NOTHING`, offer.MessageID, offer.Question, offer.Reply, time.Now().UTC())
	if err != nil {
		return fmt.Errorf("failed to save reply offer: %w", err)
	}
	if n, err := result.RowsAffected(); err == nil && n == 0 {
		return ErrReplyOfferExists
	}
	return nil
}

func (s *SQLiteStore) OpenReplyOffer(ctx context.Context, sessionID string) (*ReplyOffer, error) {
	var offer ReplyOffer
	err := s.db.QueryRowContext(ctx, `
		SELECT o.message_id, o.question, o.reply
		FROM chat_reply_offers o
		JOIN messages m ON m.id = o.message_id
		WHERE m.session_id = ? AND o.dismissed = 0 AND m.role = 'assistant'
		  AND m.rowid = (
			SELECT MAX(rowid) FROM messages
			WHERE session_id = ? AND role IN ('user', 'assistant'))`, sessionID, sessionID).
		Scan(&offer.MessageID, &offer.Question, &offer.Reply)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to read reply offer: %w", err)
	}
	return &offer, nil
}

func (s *SQLiteStore) DismissReplyOffer(ctx context.Context, sessionID, messageID string) (bool, error) {
	result, err := s.db.ExecContext(ctx, `
		UPDATE chat_reply_offers SET dismissed = 1
		WHERE message_id = ? AND message_id IN (SELECT id FROM messages WHERE session_id = ?)`, messageID, sessionID)
	if err != nil {
		return false, fmt.Errorf("failed to dismiss reply offer: %w", err)
	}
	n, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("failed to dismiss reply offer: %w", err)
	}
	return n > 0, nil
}
