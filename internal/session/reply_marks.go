package session

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// What the host remembers about a workspace conversation's replies, beside the
// messages and never inside them (PRD keep-reply-as-note, conversation-note):
//
//   - the notes a reply is linked to (chat_reply_notes), each with what
//     happened: turned into a note, saved or changed by the reply's turn, or
//     the reply added to it. The row goes with the note or the message;
//   - a note's kept copy for Undo (chat_note_undo): its name and content just
//     before its latest recorded change, and what that change wrote. One per
//     note; it goes with the note and with the reply that offers Undo;
//   - the one offer an entry agent attached to a reply (chat_reply_offers), and
//     whether the owner dismissed it. A pressed offer needs no state: pressing
//     sends a message, so its reply is no longer the latest.
//
// All three are installation-local app records: they never travel in a
// workspace export or a continuity file.

// What a reply's record says happened to its note.
const (
	// ReplyNoteTurned: the owner turned the reply into a new note ("Turn into a
	// note", "New note instead", or a typed "save that as a note").
	ReplyNoteTurned = "turned"
	// ReplyNoteSaved: the reply's turn created the note.
	ReplyNoteSaved = "saved"
	// ReplyNoteUpdated: the reply's turn changed a note that existed.
	ReplyNoteUpdated = "updated"
	// ReplyNoteAdded: the owner added the reply to the note ("Add to", or a
	// typed "add it to the note").
	ReplyNoteAdded = "added"
)

// IsReplyNoteChange reports whether a record changed a note that already
// existed, so it may carry Undo.
func IsReplyNoteChange(kind string) bool {
	return kind == ReplyNoteUpdated || kind == ReplyNoteAdded
}

// ReplyNote is one note a reply is linked to, with the note's current name.
type ReplyNote struct {
	MessageID string `json:"message_id"`
	NoteID    string `json:"note_id"`
	NoteName  string `json:"name"`
	Kind      string `json:"kind"`
	// Undo reports that this record's change is still the note's latest: the
	// note's kept copy belongs to this reply, and the note is exactly what the
	// change wrote (FR12). Only a change can be undone.
	Undo bool `json:"undo,omitempty"`
}

// ReplyOffer is one suggested next message attached to a stored reply.
type ReplyOffer struct {
	MessageID string `json:"message_id"`
	Question  string `json:"question,omitempty"`
	Reply     string `json:"reply"`
	Dismissed bool   `json:"-"`
}

// NoteVersion is a note's name and content at one moment.
type NoteVersion struct {
	Name    string
	Content string
}

// VersionOf is a note's current name and content.
func VersionOf(note *WorkspaceNote) NoteVersion {
	if note == nil {
		return NoteVersion{}
	}
	return NoteVersion{Name: note.Name, Content: note.Content}
}

// SameNoteVersion is the one rule for "the note is still exactly what that
// change wrote" (conversation-note FR12, FR15, FR27). Names compare without
// their outer spaces; content compares with Windows line ends read as "\n"
// and without leading or trailing white space. Those are the only differences
// the note-file import can introduce (it trims a name, reads CRLF as LF, adds
// or drops a trailing line break, and drops a leading one), so an import never
// takes Undo away. Anything else the owner, a task or an editor changes does.
func SameNoteVersion(a, b NoteVersion) bool {
	return strings.TrimSpace(a.Name) == strings.TrimSpace(b.Name) &&
		comparableNoteContent(a.Content) == comparableNoteContent(b.Content)
}

func comparableNoteContent(content string) string {
	return strings.TrimSpace(strings.ReplaceAll(content, "\r\n", "\n"))
}

// ReplyNoteChange is one recorded save for a reply.
type ReplyNoteChange struct {
	OperationID string
	MessageID   string
	WorkspaceID string
	NoteID      string
	Kind        string
	// Kept and Wrote are set for a change to a note that existed: the note just
	// before the change, and what the change left (FR11). The kept copy then
	// replaces the note's older one, unless that one is newer than ChangedAt.
	Kept      *NoteVersion
	Wrote     *NoteVersion
	ChangedAt time.Time
}

// NoteUndo is a note's kept copy: what Undo puts back, for which reply.
type NoteUndo struct {
	NoteID      string
	MessageID   string
	WorkspaceID string
	Kept        NoteVersion
	Wrote       NoteVersion
	ChangedAt   time.Time
	// Undone is set once Undo put the kept copy back. The row stays so a
	// repeated Undo is answered as done (FR17), until a newer change replaces
	// it or the note goes.
	Undone bool
}

// ReplyMarkStore reads and writes those records. hybridStore implements it;
// callers type-assert their session.HybridStore, so stores that predate it
// (test doubles among them) simply offer neither Keep nor offers.
type ReplyMarkStore interface {
	// KeptReplyNotes lists the notes a session's replies are linked to that
	// still exist, in reply order and, within a reply, in the order saved. A
	// deleted note is not listed (FR6).
	KeptReplyNotes(ctx context.Context, sessionID string) ([]ReplyNote, error)
	// KeptReplyNote is the first live note a reply is linked to, or nil.
	KeptReplyNote(ctx context.Context, messageID string) (*ReplyNote, error)
	// LinkReplyNote records that a save turned a reply into a new note.
	// Repeating the same operation is a no-op.
	LinkReplyNote(ctx context.Context, operationID, messageID, workspaceID, noteID string) error
	// RecordReplyNote records one save for a reply, and for a change its kept
	// copy, in one step. Repeating the same operation changes nothing, so a
	// retry never brings back an Undo already used.
	RecordReplyNote(ctx context.Context, change ReplyNoteChange) error
	// ReplyNoteByOperation is the record one operation made, if its note still
	// exists; otherwise nil.
	ReplyNoteByOperation(ctx context.Context, operationID string) (*ReplyNote, error)
	// ConversationNote is the conversation's note: the note most recently
	// linked to one of the session's replies that still exists in that
	// workspace (FR20). Nil when there is none.
	ConversationNote(ctx context.Context, sessionID string) (*ReplyNote, error)
	// NoteUndo is a note's kept copy, or nil.
	NoteUndo(ctx context.Context, noteID string) (*NoteUndo, error)
	// FinishNoteUndo records that Undo put a note's kept copy back for one
	// reply: the copy is marked used and the reply's record of that note is
	// removed (FR16). It reports false when that reply holds no unused copy.
	FinishNoteUndo(ctx context.Context, noteID, messageID string) (bool, error)
	// RemoveReplyNote removes the record one operation made, when the change it
	// recorded could not be kept.
	RemoveReplyNote(ctx context.Context, operationID string) error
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

// noteWriteLocks serializes the host's recorded writes to one note in this
// process: a Manager's change, Undo and Add each read the note, compare and
// write under it, so two of them never interleave between the check and the
// write. An edit made through the note page does not take it.
var noteWriteLocks sync.Map // note id -> *sync.Mutex

// LockNoteWrite holds the host's write lock for one note until the returned
// function is called.
func LockNoteWrite(noteID string) (unlock func()) {
	value, _ := noteWriteLocks.LoadOrStore(strings.TrimSpace(noteID), &sync.Mutex{})
	mu := value.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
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

func (h *hybridStore) RecordReplyNote(ctx context.Context, change ReplyNoteChange) error {
	return h.sqlite.RecordReplyNote(ctx, change)
}

func (h *hybridStore) ReplyNoteByOperation(ctx context.Context, operationID string) (*ReplyNote, error) {
	return h.sqlite.ReplyNoteByOperation(ctx, operationID)
}

func (h *hybridStore) ConversationNote(ctx context.Context, sessionID string) (*ReplyNote, error) {
	return h.sqlite.ConversationNote(ctx, sessionID)
}

func (h *hybridStore) NoteUndo(ctx context.Context, noteID string) (*NoteUndo, error) {
	return h.sqlite.NoteUndo(ctx, noteID)
}

func (h *hybridStore) FinishNoteUndo(ctx context.Context, noteID, messageID string) (bool, error) {
	return h.sqlite.FinishNoteUndo(ctx, noteID, messageID)
}

func (h *hybridStore) RemoveReplyNote(ctx context.Context, operationID string) error {
	return h.sqlite.RemoveReplyNote(ctx, operationID)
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
		SELECT l.message_id, l.note_id, n.name, n.content, l.kind,
		       u.note_id IS NOT NULL, COALESCE(u.wrote_name, ''), COALESCE(u.wrote_content, '')
		FROM chat_reply_notes l
		JOIN messages m ON m.id = l.message_id
		JOIN workspace_notes n ON n.id = l.note_id
		LEFT JOIN chat_note_undo u
		       ON u.note_id = l.note_id AND u.message_id = l.message_id AND u.undone_at IS NULL
		WHERE m.session_id = ?
		ORDER BY m.rowid, l.rowid`, sessionID)
	if err != nil {
		return nil, fmt.Errorf("failed to read kept replies: %w", err)
	}
	defer func() { _ = rows.Close() }()
	notes := []ReplyNote{}
	seen := map[[2]string]bool{}
	for rows.Next() {
		var note ReplyNote
		var content string
		var kept bool
		var wrote NoteVersion
		if err := rows.Scan(&note.MessageID, &note.NoteID, &note.NoteName, &content, &note.Kind, &kept, &wrote.Name, &wrote.Content); err != nil {
			return nil, fmt.Errorf("failed to read kept replies: %w", err)
		}
		// One entry per note on a reply.
		key := [2]string{note.MessageID, note.NoteID}
		if seen[key] {
			continue
		}
		seen[key] = true
		note.Undo = kept && IsReplyNoteChange(note.Kind) && SameNoteVersion(NoteVersion{Name: note.NoteName, Content: content}, wrote)
		notes = append(notes, note)
	}
	return notes, rows.Err()
}

func (s *SQLiteStore) KeptReplyNote(ctx context.Context, messageID string) (*ReplyNote, error) {
	var note ReplyNote
	err := s.db.QueryRowContext(ctx, `
		SELECT l.message_id, l.note_id, n.name, l.kind
		FROM chat_reply_notes l
		JOIN workspace_notes n ON n.id = l.note_id
		WHERE l.message_id = ?
		ORDER BY l.rowid LIMIT 1`, messageID).Scan(&note.MessageID, &note.NoteID, &note.NoteName, &note.Kind)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to read kept reply: %w", err)
	}
	return &note, nil
}

func (s *SQLiteStore) LinkReplyNote(ctx context.Context, operationID, messageID, workspaceID, noteID string) error {
	return s.RecordReplyNote(ctx, ReplyNoteChange{OperationID: operationID, MessageID: messageID, WorkspaceID: workspaceID, NoteID: noteID, Kind: ReplyNoteTurned})
}

func (s *SQLiteStore) RecordReplyNote(ctx context.Context, change ReplyNoteChange) error {
	kind := strings.TrimSpace(change.Kind)
	if kind == "" {
		kind = ReplyNoteTurned
	}
	changedAt := change.ChangedAt
	if changedAt.IsZero() {
		changedAt = time.Now()
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("failed to record reply note: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	result, err := tx.ExecContext(ctx, `
		INSERT INTO chat_reply_notes (operation_id, message_id, workspace_id, note_id, created_at, kind)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(operation_id) DO NOTHING`,
		change.OperationID, change.MessageID, change.WorkspaceID, change.NoteID, time.Now().UTC(), kind)
	if err != nil {
		return fmt.Errorf("failed to link reply to its note: %w", err)
	}
	inserted, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("failed to link reply to its note: %w", err)
	}
	// A repeated operation keeps what the first one recorded: in particular it
	// never brings back a kept copy that Undo has already used.
	if inserted > 0 && IsReplyNoteChange(kind) && change.Kept != nil && change.Wrote != nil {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO chat_note_undo (note_id, message_id, workspace_id, kept_name, kept_content, wrote_name, wrote_content, changed_at, undone_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
			ON CONFLICT(note_id) DO UPDATE SET
				message_id = excluded.message_id, workspace_id = excluded.workspace_id,
				kept_name = excluded.kept_name, kept_content = excluded.kept_content,
				wrote_name = excluded.wrote_name, wrote_content = excluded.wrote_content,
				changed_at = excluded.changed_at, undone_at = NULL
			WHERE excluded.changed_at >= chat_note_undo.changed_at`,
			change.NoteID, change.MessageID, change.WorkspaceID,
			change.Kept.Name, change.Kept.Content, change.Wrote.Name, change.Wrote.Content,
			changedAt.UnixNano()); err != nil {
			return fmt.Errorf("failed to keep the note's copy: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("failed to record reply note: %w", err)
	}
	return nil
}

func (s *SQLiteStore) ReplyNoteByOperation(ctx context.Context, operationID string) (*ReplyNote, error) {
	var note ReplyNote
	err := s.db.QueryRowContext(ctx, `
		SELECT l.message_id, l.note_id, n.name, l.kind
		FROM chat_reply_notes l
		JOIN workspace_notes n ON n.id = l.note_id
		WHERE l.operation_id = ?`, operationID).Scan(&note.MessageID, &note.NoteID, &note.NoteName, &note.Kind)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to read reply record: %w", err)
	}
	return &note, nil
}

func (s *SQLiteStore) ConversationNote(ctx context.Context, sessionID string) (*ReplyNote, error) {
	var note ReplyNote
	err := s.db.QueryRowContext(ctx, `
		SELECT l.message_id, l.note_id, n.name, l.kind
		FROM chat_reply_notes l
		JOIN messages m ON m.id = l.message_id
		JOIN workspace_notes n ON n.id = l.note_id AND n.workspace_id = l.workspace_id
		WHERE m.session_id = ?
		ORDER BY l.rowid DESC LIMIT 1`, sessionID).Scan(&note.MessageID, &note.NoteID, &note.NoteName, &note.Kind)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to read the conversation's note: %w", err)
	}
	return &note, nil
}

func (s *SQLiteStore) NoteUndo(ctx context.Context, noteID string) (*NoteUndo, error) {
	var undo NoteUndo
	var changedAt int64
	var undoneAt sql.NullInt64
	err := s.db.QueryRowContext(ctx, `
		SELECT note_id, message_id, workspace_id, kept_name, kept_content, wrote_name, wrote_content, changed_at, undone_at
		FROM chat_note_undo WHERE note_id = ?`, noteID).Scan(
		&undo.NoteID, &undo.MessageID, &undo.WorkspaceID,
		&undo.Kept.Name, &undo.Kept.Content, &undo.Wrote.Name, &undo.Wrote.Content,
		&changedAt, &undoneAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to read the note's kept copy: %w", err)
	}
	undo.ChangedAt = time.Unix(0, changedAt)
	undo.Undone = undoneAt.Valid
	return &undo, nil
}

func (s *SQLiteStore) FinishNoteUndo(ctx context.Context, noteID, messageID string) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, fmt.Errorf("failed to finish undo: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	result, err := tx.ExecContext(ctx, `
		UPDATE chat_note_undo SET undone_at = ?
		WHERE note_id = ? AND message_id = ? AND undone_at IS NULL`, time.Now().UnixNano(), noteID, messageID)
	if err != nil {
		return false, fmt.Errorf("failed to finish undo: %w", err)
	}
	if n, err := result.RowsAffected(); err != nil || n == 0 {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM chat_reply_notes WHERE message_id = ? AND note_id = ?`, messageID, noteID); err != nil {
		return false, fmt.Errorf("failed to finish undo: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("failed to finish undo: %w", err)
	}
	return true, nil
}

func (s *SQLiteStore) RemoveReplyNote(ctx context.Context, operationID string) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM chat_reply_notes WHERE operation_id = ?`, operationID); err != nil {
		return fmt.Errorf("failed to remove reply record: %w", err)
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
