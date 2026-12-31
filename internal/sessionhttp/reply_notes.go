package sessionhttp

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
)

// Turn a reply into a note (PRD keep-reply-as-note, FR14–FR29).
//
// Saving is the second step. First the agent organizes the reply into a note
// (reply_note_draft.go), and the owner confirms its title. The save then
// carries that organized content. Without it ("Save as written", when the
// agent could not organize the reply) the note holds the stored reply
// exactly. Either way the browser names the conversation and the reply,
// never the workspace. The server checks the stored reply by id in the
// workspace chat session, derives the workspace from that session, and
// creates one ordinary workspace note through the note store and its file
// sync. Saving makes no model call.
//
// Order matters:
//
//  1. A save that already happened is found first, by the note id derived from
//     its operation, so a retry gets its receipt even if the conversation has
//     since been deleted.
//  2. Only a new save checks that the reply still exists and can be kept.
//  3. A reply that is already kept (another tab) returns that note.
//  4. Otherwise one note is created, then linked to the reply.
//
// "Nothing was saved" is said only when a read confirms it.

const (
	replyNoteCodeNameRequired = "note_name_required"
	replyNoteCodeInvalid      = "invalid_request"
	replyNoteCodeReplyMissing = "reply_missing"
	replyNoteCodeNotKeepable  = "reply_not_keepable"
	replyNoteCodeWorkspace    = "workspace_unavailable"
	replyNoteCodeUnavailable  = "note_save_failed"
	replyNoteTokenMax         = 64

	replyNoteNameMessage     = "Give the note a name."
	replyNoteMissingMessage  = "This reply is no longer in the conversation, so it cannot be kept. Nothing was saved."
	replyNoteFailedMessage   = "The note could not be saved. Nothing was saved."
	replyNoteUnknownMessage  = "The note could not be saved, and Ori could not confirm whether it was. Try again: the same save never makes a second note."
	replyNoteWorkspaceGone   = "This conversation’s workspace is no longer available. Nothing was saved."
	replyNoteNotReplyMessage = "Only a reply in a workspace conversation can be kept as a note. Nothing was saved."
	replyNoteTooLongMessage  = "The note is too long to save. Nothing was saved."
)

type keepReplyRequest struct {
	MessageID   string `json:"message_id"`
	Name        string `json:"name"`
	OperationID string `json:"operation_id"`
	// Content is the note the agent organized from the reply, as the owner
	// confirmed it. Empty saves the stored reply as written.
	Content string `json:"content"`
}

// replyNoteReceipt is what the reply shows after a save (FR25).
type replyNoteReceipt struct {
	MessageID string `json:"message_id"`
	NoteID    string `json:"note_id"`
	Name      string `json:"name"`
	Href      string `json:"href"`
	// Created is false when the note already existed: a repeated save, or a
	// reply another tab kept first. Nothing was written this time.
	Created bool `json:"created"`
	// Kind is what the reply's line says happened (conversation-note): a save
	// here is "turned"; a reply that was already linked keeps its own kind.
	Kind string `json:"kind"`
	Undo bool   `json:"undo,omitempty"`
}

type replyNoteRefusal struct {
	status  int
	code    string
	message string
}

func (r *replyNoteRefusal) write(w http.ResponseWriter) {
	_ = orihttp.RespondJSON(w, r.status, map[string]any{"error": r.code, "message": r.message})
}

func noteHref(noteID string) string {
	return "/notes/" + url.PathEscape(noteID)
}

// isReplyNoteToken reports whether an id is safe to derive a note id from.
func isReplyNoteToken(value string) bool {
	if value == "" || len(value) > replyNoteTokenMax {
		return false
	}
	for _, r := range value {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_':
		default:
			return false
		}
	}
	return true
}

func (h *Handler) replyMarks() (session.ReplyMarkStore, bool) {
	marks, ok := h.store.(session.ReplyMarkStore)
	return marks, ok
}

// handleReplyNotes handles POST /api/sessions/{id}/reply-notes.
func (h *Handler) handleReplyNotes(w http.ResponseWriter, r *http.Request, sessionID string) {
	if r.Method != http.MethodPost {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}
	var req keepReplyRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	receipt, refusal := h.keepReply(r.Context(), strings.TrimSpace(sessionID), req)
	if refusal != nil {
		refusal.write(w)
		return
	}
	status := http.StatusOK
	if receipt.Created {
		status = http.StatusCreated
	}
	body := map[string]any{"receipt": receipt}
	// The new note is the conversation's note now (conversation-note FR23).
	if marks, ok := h.replyMarks(); ok {
		if conversation := h.conversationNoteView(r.Context(), marks, strings.TrimSpace(sessionID)); conversation != nil {
			body["conversation_note"] = conversation
		}
	}
	_ = orihttp.RespondJSON(w, status, body)
}

func (h *Handler) keepReply(ctx context.Context, sessionID string, req keepReplyRequest) (*replyNoteReceipt, *replyNoteRefusal) {
	marks, ok := h.replyMarks()
	if !ok {
		return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeUnavailable, replyNoteFailedMessage}
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return nil, &replyNoteRefusal{http.StatusUnprocessableEntity, replyNoteCodeNameRequired, replyNoteNameMessage}
	}
	messageID, operationID := strings.TrimSpace(req.MessageID), strings.TrimSpace(req.OperationID)
	if !isReplyNoteToken(sessionID) || !isReplyNoteToken(messageID) || !isReplyNoteToken(operationID) {
		return nil, &replyNoteRefusal{http.StatusBadRequest, replyNoteCodeInvalid, "Choose the reply to keep. Nothing was saved."}
	}
	organized := strings.TrimSpace(req.Content)
	if len(organized) > replyNoteContentMax {
		return nil, &replyNoteRefusal{http.StatusBadRequest, replyNoteCodeInvalid, replyNoteTooLongMessage}
	}
	noteID := session.ReplyNoteID(sessionID, messageID, operationID)

	// 1. This exact save already happened.
	if note, err := h.store.GetNote(ctx, noteID); err == nil && note != nil {
		h.linkKeptReply(ctx, marks, operationID, messageID, note)
		return &replyNoteReceipt{MessageID: messageID, NoteID: note.ID, Name: note.Name, Href: noteHref(note.ID), Kind: session.ReplyNoteTurned}, nil
	} else if err != nil && !errors.Is(err, session.ErrNoteNotFound) {
		return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeUnavailable, replyNoteUnknownMessage}
	}

	// 2. The reply must still be a stored reply of a workspace conversation.
	source, refusal := h.keepableReply(ctx, sessionID, messageID)
	if refusal != nil {
		return nil, refusal
	}

	// 3. Already kept, for example from another tab: one note per reply.
	if kept, err := marks.KeptReplyNote(ctx, messageID); err == nil && kept != nil {
		return &replyNoteReceipt{MessageID: messageID, NoteID: kept.NoteID, Name: kept.NoteName, Href: noteHref(kept.NoteID), Kind: kept.Kind}, nil
	}

	// 4. One new note: the organized content, else the stored reply exactly,
	// ends trimmed (FR21).
	content := organized
	if content == "" {
		content = strings.TrimSpace(source.reply.Content)
	}
	now := time.Now()
	note := &session.WorkspaceNote{
		ID:          noteID,
		WorkspaceID: source.workspaceID,
		Name:        name,
		Content:     content,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	created := true
	if err := h.store.CreateNote(ctx, note); err != nil {
		// A write can fail after the note row was stored (its headings or links
		// index), and an identical request can win the race; either way the
		// derived id says whether this save's note exists.
		stored, getErr := h.store.GetNote(ctx, noteID)
		switch {
		case getErr == nil && stored != nil:
			created = !errors.Is(err, session.ErrDuplicateID)
			note = stored
			if created {
				logger.Warn("Kept reply's note was stored but a follow-up write failed", logger.Fields{"note_id": noteID, "error": err})
			}
		case errors.Is(getErr, session.ErrNoteNotFound):
			logger.Warn("Keeping a reply as a note failed", logger.Fields{"session_id": sessionID, "message_id": messageID, "error": err})
			if errors.Is(err, session.ErrWorkspaceNotFound) {
				return nil, &replyNoteRefusal{http.StatusConflict, replyNoteCodeWorkspace, replyNoteWorkspaceGone}
			}
			return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeUnavailable, replyNoteFailedMessage}
		default:
			return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeUnavailable, replyNoteUnknownMessage}
		}
	}
	h.linkKeptReply(ctx, marks, operationID, messageID, note)
	if created {
		h.syncNoteToFile(note)
		h.publishNoteCreated(note.WorkspaceID, note.ID)
		logger.Info("Reply kept as a note", logger.Fields{"note_id": note.ID, "workspace_id": note.WorkspaceID, "session_id": sessionID})
	}
	return &replyNoteReceipt{MessageID: messageID, NoteID: note.ID, Name: note.Name, Href: noteHref(note.ID), Created: created, Kind: session.ReplyNoteTurned}, nil
}

// replySource is a stored reply that can become a note, with what the agent
// needs to organize it.
type replySource struct {
	reply       *session.Message
	workspaceID string
	// agentName is the agent the conversation is with: the one who organizes.
	agentName string
	// ask is the owner's message the reply answered, if any.
	ask string
}

// keepableReply returns the stored reply a note is made from and the
// workspace its conversation belongs to.
func (h *Handler) keepableReply(ctx context.Context, sessionID, messageID string) (*replySource, *replyNoteRefusal) {
	sess, err := h.store.GetSession(ctx, sessionID)
	if errors.Is(err, session.ErrSessionNotFound) {
		return nil, &replyNoteRefusal{http.StatusNotFound, replyNoteCodeReplyMissing, replyNoteMissingMessage}
	}
	if err != nil || sess == nil {
		return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeUnavailable, replyNoteFailedMessage}
	}
	workspaceID := strings.TrimSpace(sess.FolderID)
	if workspaceID == "" {
		return nil, &replyNoteRefusal{http.StatusUnprocessableEntity, replyNoteCodeNotKeepable, replyNoteNotReplyMessage}
	}
	source := &replySource{workspaceID: workspaceID, agentName: strings.TrimSpace(sess.AgentName)}
	for i := range sess.Messages {
		if sess.Messages[i].ID != messageID {
			continue
		}
		source.reply = &sess.Messages[i]
		for j := i - 1; j >= 0; j-- {
			if sess.Messages[j].Role == session.RoleUser {
				source.ask = strings.TrimSpace(sess.Messages[j].Content)
				break
			}
		}
		break
	}
	if source.reply == nil {
		return nil, &replyNoteRefusal{http.StatusNotFound, replyNoteCodeReplyMissing, replyNoteMissingMessage}
	}
	if source.reply.Role != session.RoleAssistant || strings.TrimSpace(source.reply.Content) == "" {
		return nil, &replyNoteRefusal{http.StatusUnprocessableEntity, replyNoteCodeNotKeepable, replyNoteNotReplyMessage}
	}
	ws, err := h.store.GetWorkspace(ctx, workspaceID)
	if errors.Is(err, session.ErrWorkspaceNotFound) || (err == nil && (ws == nil || ws.Status == session.WorkspaceStatusTrashed || ws.Status == session.WorkspaceStatusMissing)) {
		return nil, &replyNoteRefusal{http.StatusConflict, replyNoteCodeWorkspace, replyNoteWorkspaceGone}
	}
	if err != nil {
		return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeUnavailable, replyNoteFailedMessage}
	}
	return source, nil
}

// linkKeptReply records the reply-to-note link. A failure leaves the note in
// place and is repaired by the next attempt of the same save.
func (h *Handler) linkKeptReply(ctx context.Context, marks session.ReplyMarkStore, operationID, messageID string, note *session.WorkspaceNote) {
	if err := marks.LinkReplyNote(ctx, operationID, messageID, note.WorkspaceID, note.ID); err != nil {
		// The message may be gone (a retry after the conversation was deleted);
		// the note is the owner's either way.
		logger.Debug("Kept reply could not be linked to its note", logger.Fields{"note_id": note.ID, "message_id": messageID, "error": err})
	}
}

// sessionView is a session as GET /api/sessions/{id} returns it: the session
// itself, plus, for a workspace conversation, what the host remembers about
// its replies (the notes they are linked to, the conversation's note and the
// one open offer).
type sessionView struct {
	*session.Session
	ReplyNotes       []replyNoteView     `json:"reply_notes,omitempty"`
	ConversationNote *replyNoteView      `json:"conversation_note,omitempty"`
	ReplyOffer       *session.ReplyOffer `json:"reply_offer,omitempty"`
	// GuideUpdate is the newest suggested change to the Documents guide while
	// the owner has not answered it.
	GuideUpdate *session.GuideUpdate `json:"guide_update,omitempty"`
}

// replyNoteView is one reply record as the drawer reads it. Kind says what
// happened ("turned", "saved", "updated", "added"); Undo is set while the
// record's change is still the note's latest (conversation-note FR12).
type replyNoteView struct {
	MessageID string `json:"message_id"`
	NoteID    string `json:"note_id"`
	Name      string `json:"name"`
	Href      string `json:"href"`
	Kind      string `json:"kind,omitempty"`
	Undo      bool   `json:"undo,omitempty"`
}

func replyNoteViewOf(note session.ReplyNote) replyNoteView {
	return replyNoteView{MessageID: note.MessageID, NoteID: note.NoteID, Name: note.NoteName, Href: noteHref(note.NoteID), Kind: note.Kind, Undo: note.Undo}
}

// conversationNoteView is the conversation's note (FR20), or nil when it has
// none or it cannot be read.
func (h *Handler) conversationNoteView(ctx context.Context, marks session.ReplyMarkStore, sessionID string) *replyNoteView {
	note, err := marks.ConversationNote(ctx, sessionID)
	if err != nil {
		logger.Debug("The conversation's note could not be read", logger.Fields{"session_id": sessionID, "error": err})
		return nil
	}
	if note == nil {
		return nil
	}
	view := replyNoteViewOf(*note)
	return &view
}

// sessionReplyView adds the reply records to a workspace conversation. A
// failed read leaves them out: the conversation still opens, and a reply
// shows Keep rather than a receipt it cannot confirm.
func (h *Handler) sessionReplyView(ctx context.Context, sess *session.Session) any {
	marks, ok := h.replyMarks()
	if !ok || sess == nil || strings.TrimSpace(sess.FolderID) == "" {
		return sess
	}
	view := sessionView{Session: sess}
	if kept, err := marks.KeptReplyNotes(ctx, sess.ID); err == nil {
		for _, note := range kept {
			view.ReplyNotes = append(view.ReplyNotes, replyNoteViewOf(note))
		}
		view.ConversationNote = h.conversationNoteView(ctx, marks, sess.ID)
	} else {
		logger.Debug("Kept replies could not be read", logger.Fields{"session_id": sess.ID, "error": err})
	}
	if offer, err := marks.OpenReplyOffer(ctx, sess.ID); err == nil {
		view.ReplyOffer = offer
	} else {
		logger.Debug("Reply offer could not be read", logger.Fields{"session_id": sess.ID, "error": err})
	}
	view.GuideUpdate = h.openUpdateFor(ctx, sess)
	return view
}
