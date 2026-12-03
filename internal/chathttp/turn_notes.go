package chathttp

import (
	"context"
	"strconv"
	"strings"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
)

// The notes a turn saved (PRD conversation-note, FR1–FR10).
//
// When workspace_save_note succeeds in the owner's own drawer turn with the
// workspace's entry agent, the tool notes the save on the turn: which note,
// whether the call created or changed it, and for a change the note as it was
// just before. The record comes from the tool's result, never from the reply's
// words (FR2). The host stores the records with the reply once the reply is
// stored, and drops them when the turn stores no reply (FR8). The drawer
// shows them as receipts in place of the reply's button.
//
// Exposure follows #946's offer exactly: the turn is reachable only through
// the request-local slot attachReplyOffer sets after checking the turn, so
// task runs, scheduled and delegated runs, which build their tools through
// background factories, record nothing (FR10).

// panelTurn is the owner's drawer turn this provider's saves are recorded on,
// or nil when saves here are not recorded.
func (p *WorkspaceToolProvider) panelTurn() *chatTurnRecord {
	if !p.replyOfferEnabled() {
		return nil
	}
	return p.replyOffer.turn
}

// conversationNotePrompt is what the agent is told about notes in the owner's
// drawer turn with the entry agent, the same turns whose saves are recorded:
// the owner sees a link to each saved note under the reply (FR39), and the
// conversation's note by name and id, so a change goes to that note instead
// of a new one (FR38). Other turns get nothing here, since no link shows
// there; a failed read leaves the note out.
func (h *Handler) conversationNotePrompt(ctx context.Context, ag *resolvedChatAgent, sessionID string) string {
	if ag == nil || ag.WorkspaceTools.panelTurn() == nil || strings.TrimSpace(sessionID) == "" {
		return ""
	}
	prompt := "## Notes in this conversation\n" +
		"The owner sees a link under your reply to every note you create or change in this turn, so your reply does not need a sentence announcing the save. " +
		"Never claim a save the tool did not make."
	marks, ok := h.sessionStore.(session.ReplyMarkStore)
	if !ok {
		return prompt
	}
	note, err := marks.ConversationNote(ctx, sessionID)
	if err != nil || note == nil {
		return prompt
	}
	return prompt + "\n\n" +
		"This conversation already has a note: name=" + strconv.Quote(sanitizeWorkspaceSnapshotText(note.NoteName, workspaceSnapshotTextLimit)) +
		" note_id=" + strconv.Quote(note.NoteID) + ".\n" +
		"When your reply belongs to the same subject, change that note with workspace_save_note and this note_id, writing the whole note, instead of creating another. " +
		"Create a separate note only for a different subject or when the owner asks for one."
}

// turnNoteOperation is the record id of one note saved by one reply's turn, so
// storing the same reply's records twice adds nothing.
func turnNoteOperation(messageID, noteID string) string {
	return "turn:" + strings.TrimSpace(messageID) + ":" + strings.TrimSpace(noteID)
}

// saveTurnNotes stores the notes this turn saved with the reply it stored.
func (h *Handler) saveTurnNotes(ctx context.Context, turn *chatTurnRecord, sessionID, messageID string) {
	notes := turn.takeNotes()
	if len(notes) == 0 {
		return
	}
	h.recordTurnNotes(ctx, turn, sessionID, messageID, notes, func(kind string) string { return kind })
}

// recordTurnNotes records notes on one reply of the session. kindFor maps
// what the call did (saved, updated) to what the reply's receipt says.
func (h *Handler) recordTurnNotes(ctx context.Context, turn *chatTurnRecord, sessionID, messageID string, notes []turnNote, kindFor func(string) string) {
	marks, ok := h.sessionStore.(session.ReplyMarkStore)
	if !ok || strings.TrimSpace(messageID) == "" {
		return
	}
	recorded := map[string]bool{}
	for _, note := range notes {
		change := session.ReplyNoteChange{
			OperationID: turnNoteOperation(messageID, note.noteID),
			MessageID:   messageID,
			WorkspaceID: note.workspaceID,
			NoteID:      note.noteID,
			Kind:        kindFor(note.kind),
			ChangedAt:   note.changedAt,
		}
		if note.kept != nil {
			kept, wrote := *note.kept, note.wrote
			change.Kept, change.Wrote = &kept, &wrote
		}
		if err := marks.RecordReplyNote(ctx, change); err != nil {
			// The note was deleted since, or the reply is gone: the note, if
			// any, is the owner's either way. No receipt.
			logger.Warn("A note the turn saved could not be recorded with its reply", logger.Fields{"message_id": messageID, "note_id": note.noteID, "error": err})
			continue
		}
		recorded[note.noteID] = true
	}
	if len(recorded) == 0 {
		return
	}
	// Read the records back, so the reply shows the notes' current names and
	// offers Undo only while the change is still the note's latest.
	all, err := marks.KeptReplyNotes(ctx, sessionID)
	if err != nil {
		logger.Warn("The turn's note records could not be read back", logger.Fields{"session_id": sessionID, "error": err})
		return
	}
	var records []replyNoteRecordView
	for _, note := range all {
		if note.MessageID == messageID && recorded[note.NoteID] {
			records = append(records, noteRecordView(note))
		}
	}
	var conversation *replyNoteRecordView
	if note, err := marks.ConversationNote(ctx, sessionID); err == nil && note != nil {
		view := noteRecordView(*note)
		conversation = &view
	}
	turn.storedNotes(records, conversation)
}

// recordTypedNoteSave puts the receipt of a typed "save that as a note" or
// "add it to the note" on the reply that was saved, as if its button had been
// pressed: "Turned into a note" or "Added to" (FR9). When the host cannot tell
// with certainty which stored reply that was, the records stay on the turn and
// go on the host's confirming reply as "Saved as a note" or "Updated".
func (h *Handler) recordTypedNoteSave(ctx context.Context, turn *chatTurnRecord, sessionID, savedText string) {
	notes := turn.takeNotes()
	if len(notes) == 0 {
		return
	}
	source := h.typedSaveSource(ctx, sessionID, savedText)
	if source == "" {
		turn.putBackNotes(notes)
		return
	}
	h.recordTurnNotes(ctx, turn, sessionID, source, notes, func(kind string) string {
		if kind == session.ReplyNoteUpdated {
			return session.ReplyNoteAdded
		}
		return session.ReplyNoteTurned
	})
}

// typedSaveSource is the stored reply a typed save took its text from: the
// session's latest reply with words (the typed path reads the same session
// history, before its own confirming reply is stored), when that reply's text
// is exactly the text the host saved from. Otherwise "".
func (h *Handler) typedSaveSource(ctx context.Context, sessionID, savedText string) string {
	if h.sessionStore == nil || strings.TrimSpace(sessionID) == "" || strings.TrimSpace(savedText) == "" {
		return ""
	}
	messages, err := h.sessionStore.GetMessages(ctx, sessionID)
	if err != nil {
		return ""
	}
	for i := len(messages) - 1; i >= 0; i-- {
		msg := messages[i]
		if msg.Role != session.RoleAssistant || strings.TrimSpace(msg.Content) == "" {
			continue
		}
		if msg.Content == savedText {
			return msg.ID
		}
		return ""
	}
	return ""
}
