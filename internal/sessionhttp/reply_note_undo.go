package sessionhttp

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
)

// Undo a change to a note, once, from the reply that made it (PRD
// conversation-note, FR11–FR19).
//
// Just before a recorded change (a Manager's change in a drawer turn, a typed
// "add it to the note", or "Add to"), the host keeps the note's name and
// content, one copy per note (session.ReplyMarkStore). The reply whose receipt
// holds that copy offers Undo while the note is still exactly what the change
// wrote (session.SameNoteVersion). Pressing it is checked again here, under the
// note's write lock: the note goes back to the kept name and content through
// the note store's ordinary update and file sync, the copy is marked used and
// the reply's record of the note is removed, so the reply can be added again.
// Undo makes no model call. A repeat after success is answered as done.

const (
	replyNoteCodeChanged     = "note_changed"
	replyNoteCodeNoteMissing = "note_missing"
	replyNoteCodeUndoFailed  = "undo_failed"

	replyNoteChangedMessage     = "This note has changed since, so it was not undone."
	replyNoteNoteMissingMessage = "That note no longer exists. Nothing was changed."
	replyNoteUndoFailedMessage  = "The note could not be undone. Nothing was changed."

	replyNoteIDMax = 256
)

type undoReplyNoteRequest struct {
	MessageID string `json:"message_id"`
	NoteID    string `json:"note_id"`
}

// replyNoteUndone is what the reply's line shows after Undo (FR16): the note's
// restored name, and what is left on the line.
type replyNoteUndone struct {
	MessageID string `json:"message_id"`
	NoteID    string `json:"note_id"`
	// Name is the note's name as Undo left it.
	Name string `json:"name"`
}

// isNoteRef reports whether a note id from the browser can be looked up. Note
// ids are not all derived (an imported note keeps the id in its file), so this
// only bounds them; the store decides whether one exists.
func isNoteRef(value string) bool {
	return value != "" && len(value) <= replyNoteIDMax && !strings.ContainsAny(value, "\x00\r\n")
}

// handleReplyNoteUndo handles POST /api/sessions/{id}/reply-notes/undo.
func (h *Handler) handleReplyNoteUndo(w http.ResponseWriter, r *http.Request, sessionID string) {
	if r.Method != http.MethodPost {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}
	var req undoReplyNoteRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	sessionID = strings.TrimSpace(sessionID)
	undone, refusal := h.undoReplyNote(r.Context(), sessionID, req)
	if refusal != nil {
		refusal.write(w)
		return
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, h.replyLineAfter(r.Context(), sessionID, undone.MessageID, map[string]any{"undone": undone}))
}

// replyLineAfter adds what the reply's line shows next to a response: the
// reply's remaining records and the conversation's note.
func (h *Handler) replyLineAfter(ctx context.Context, sessionID, messageID string, body map[string]any) map[string]any {
	marks, ok := h.replyMarks()
	if !ok {
		return body
	}
	records := []replyNoteView{}
	if kept, err := marks.KeptReplyNotes(ctx, sessionID); err == nil {
		for _, note := range kept {
			if note.MessageID == messageID {
				records = append(records, replyNoteViewOf(note))
			}
		}
	}
	body["reply_notes"] = records
	if conversation := h.conversationNoteView(ctx, marks, sessionID); conversation != nil {
		body["conversation_note"] = conversation
	}
	return body
}

func (h *Handler) undoReplyNote(ctx context.Context, sessionID string, req undoReplyNoteRequest) (*replyNoteUndone, *replyNoteRefusal) {
	marks, ok := h.replyMarks()
	if !ok {
		return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeUndoFailed, replyNoteUndoFailedMessage}
	}
	messageID, noteID := strings.TrimSpace(req.MessageID), strings.TrimSpace(req.NoteID)
	if !isReplyNoteToken(sessionID) || !isReplyNoteToken(messageID) || !isNoteRef(noteID) {
		return nil, &replyNoteRefusal{http.StatusBadRequest, replyNoteCodeInvalid, "Choose the change to undo. Nothing was changed."}
	}
	workspaceID, refusal := h.replyOfConversation(ctx, sessionID, messageID)
	if refusal != nil {
		return nil, refusal
	}

	unlock := session.LockNoteWrite(noteID)
	defer unlock()
	note, err := h.store.GetNote(ctx, noteID)
	if errors.Is(err, session.ErrNoteNotFound) {
		return nil, &replyNoteRefusal{http.StatusNotFound, replyNoteCodeNoteMissing, replyNoteNoteMissingMessage}
	}
	if err != nil {
		return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeUndoFailed, replyNoteUndoFailedMessage}
	}
	if note.WorkspaceID != workspaceID {
		return nil, &replyNoteRefusal{http.StatusConflict, replyNoteCodeChanged, replyNoteChangedMessage}
	}
	undo, err := marks.NoteUndo(ctx, noteID)
	if err != nil {
		return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeUndoFailed, replyNoteUndoFailedMessage}
	}
	switch {
	case undo == nil || undo.MessageID != messageID:
		// A newer change holds the note's copy, or there never was one.
		return nil, &replyNoteRefusal{http.StatusConflict, replyNoteCodeChanged, replyNoteChangedMessage}
	case undo.Undone:
		// A double press or a retry: this reply's Undo already happened (FR17).
		return &replyNoteUndone{MessageID: messageID, NoteID: noteID, Name: note.Name}, nil
	case !session.SameNoteVersion(session.VersionOf(note), undo.Wrote):
		// Edited since, in any way (FR13, FR15).
		return nil, &replyNoteRefusal{http.StatusConflict, replyNoteCodeChanged, replyNoteChangedMessage}
	}

	// Exactly as kept, character for character (FR14).
	oldName := note.Name
	note.Name = undo.Kept.Name
	note.Content = undo.Kept.Content
	note.UpdatedAt = time.Now()
	if err := h.store.UpdateNote(ctx, note); err != nil {
		logger.Warn("Undoing a change to a note failed", logger.Fields{"note_id": noteID, "message_id": messageID, "error": err})
		return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeUndoFailed, replyNoteUndoFailedMessage}
	}
	h.syncNoteToFileAfterRename(note, oldName)
	if done, err := marks.FinishNoteUndo(ctx, noteID, messageID); err != nil || !done {
		// The note is back; only the receipt may outlive it, without Undo.
		logger.Warn("A note was undone but its reply record was not cleared", logger.Fields{"note_id": noteID, "message_id": messageID, "error": err})
	}
	logger.Info("Undid a change to a note from its reply", logger.Fields{"note_id": noteID, "message_id": messageID, "session_id": sessionID})
	return &replyNoteUndone{MessageID: messageID, NoteID: noteID, Name: note.Name}, nil
}

// replyOfConversation checks that a message is a stored reply of a workspace
// conversation and returns that conversation's workspace.
func (h *Handler) replyOfConversation(ctx context.Context, sessionID, messageID string) (string, *replyNoteRefusal) {
	sess, err := h.store.GetSession(ctx, sessionID)
	if errors.Is(err, session.ErrSessionNotFound) {
		return "", &replyNoteRefusal{http.StatusNotFound, replyNoteCodeReplyMissing, "This reply is no longer in the conversation. Nothing was changed."}
	}
	if err != nil || sess == nil {
		return "", &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeUnavailable, replyNoteUndoFailedMessage}
	}
	workspaceID := strings.TrimSpace(sess.FolderID)
	if workspaceID == "" {
		return "", &replyNoteRefusal{http.StatusUnprocessableEntity, replyNoteCodeNotKeepable, "Only a reply in a workspace conversation has notes. Nothing was changed."}
	}
	for i := range sess.Messages {
		if sess.Messages[i].ID == messageID && sess.Messages[i].Role == session.RoleAssistant {
			return workspaceID, nil
		}
	}
	return "", &replyNoteRefusal{http.StatusNotFound, replyNoteCodeReplyMissing, "This reply is no longer in the conversation. Nothing was changed."}
}
