package chathttp

import (
	"context"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/awayreview"
	"github.com/johnjallday/ori-agent/internal/session"
)

// One /api/chat turn, as the host records it while the provider paths run
// (keep-reply-as-note). ChatHandler puts it in the request context; every
// provider path already stores its reply through storeMessageInSession, which
// notes the stored reply's id here, and decorates its JSON reply with
// attachReplyRecord. So the drawer learns a new reply's stored id without
// reading the session again (FR16), whichever provider answered.
type chatTurnRecord struct {
	scan        *awayreview.ScanTool
	scanCard    *awayreview.ScanCard
	mu          sync.Mutex
	pastedLinks map[string]string // immutable after parsing the person's raw input
	// replyID is the id of the assistant message this turn stored, once stored.
	replyID string
	// offer is the one offer the entry agent attached in this turn
	// (offer_next_step), waiting for the reply it belongs to; savedOffer is
	// that offer once stored with the reply.
	offer      *session.ReplyOffer
	savedOffer *session.ReplyOffer
	// guideUpdate is the one change to the Documents guide suggested in this
	// turn (propose_guide_update). It has a message id once stored.
	guideUpdate *session.GuideUpdate
	// notes are the notes this turn created or changed (conversation-note
	// FR1), in the order first saved, waiting for the reply they belong to;
	// savedNotes are their records once stored, and conversationNote the
	// conversation's note after them.
	notes            []turnNote
	savedNotes       []replyNoteRecordView
	conversationNote *replyNoteRecordView
}

// turnNote is one note a turn saved. A note created then changed in the same
// turn stays "saved"; a note changed several times stays "updated" and keeps
// the copy from before the first change (FR5).
type turnNote struct {
	noteID      string
	workspaceID string
	kind        string
	kept        *session.NoteVersion
	wrote       session.NoteVersion
	changedAt   time.Time
}

// replyNoteRecordView is one record as the drawer reads it, in the chat reply
// and in the session read alike.
type replyNoteRecordView struct {
	MessageID string `json:"message_id"`
	NoteID    string `json:"note_id"`
	Name      string `json:"name"`
	Href      string `json:"href"`
	Kind      string `json:"kind,omitempty"`
	Undo      bool   `json:"undo,omitempty"`
}

func noteRecordView(note session.ReplyNote) replyNoteRecordView {
	return replyNoteRecordView{
		MessageID: note.MessageID, NoteID: note.NoteID, Name: note.NoteName,
		Href: "/notes/" + url.PathEscape(note.NoteID), Kind: note.Kind, Undo: note.Undo,
	}
}

// recordNote notes one successful workspace_save_note on this turn: before is
// the note as it was, nil for a note the call created.
func (t *chatTurnRecord) recordNote(noteID, workspaceID string, before *session.NoteVersion, after session.NoteVersion) {
	if t == nil || strings.TrimSpace(noteID) == "" {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now()
	for i := range t.notes {
		if t.notes[i].noteID == noteID {
			t.notes[i].wrote = after
			t.notes[i].changedAt = now
			return
		}
	}
	note := turnNote{noteID: noteID, workspaceID: workspaceID, kind: session.ReplyNoteSaved, wrote: after, changedAt: now}
	if before != nil {
		kept := *before
		note.kind = session.ReplyNoteUpdated
		note.kept = &kept
	}
	t.notes = append(t.notes, note)
}

// takeNotes removes the notes waiting for a reply and returns them.
func (t *chatTurnRecord) takeNotes() []turnNote {
	if t == nil {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	notes := t.notes
	t.notes = nil
	return notes
}

// putBackNotes returns notes to the turn, ahead of any recorded since.
func (t *chatTurnRecord) putBackNotes(notes []turnNote) {
	if t == nil || len(notes) == 0 {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.notes = append(append([]turnNote(nil), notes...), t.notes...)
}

func (t *chatTurnRecord) storedNotes(records []replyNoteRecordView, conversation *replyNoteRecordView) {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.savedNotes = append(t.savedNotes, records...)
	if conversation != nil {
		t.conversationNote = conversation
	}
}

func (t *chatTurnRecord) storedNotesView() ([]replyNoteRecordView, *replyNoteRecordView) {
	if t == nil {
		return nil, nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	return append([]replyNoteRecordView(nil), t.savedNotes...), t.conversationNote
}

// acceptOffer records the turn's offer. Only the first is accepted (FR33).
func (t *chatTurnRecord) acceptOffer(offer session.ReplyOffer) bool {
	if t == nil {
		return false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.offer != nil {
		return false
	}
	t.offer = &offer
	return true
}

// dropOffer forgets an accepted offer or guide suggestion that has no reply of
// the agent's own to go with: the host is about to store its own sentence (an
// empty answer, or tool output after the loop stopped) in the reply's place
// (FR33).
func (t *chatTurnRecord) dropOffer() {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.offer, t.guideUpdate = nil, nil
}

// modelWroteReply reports whether a tool loop ended in text the model wrote,
// rather than a host substitute.
func modelWroteReply(result boundedToolLoopResult) bool {
	return !result.UsedToolFallback && !result.HasStructuredResult && strings.TrimSpace(toolLoopReplyContent(result)) != ""
}

// pendingOffer is the accepted offer not yet stored with a reply.
func (t *chatTurnRecord) pendingOffer() (session.ReplyOffer, bool) {
	if t == nil {
		return session.ReplyOffer{}, false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.offer == nil || t.savedOffer != nil {
		return session.ReplyOffer{}, false
	}
	return *t.offer, true
}

func (t *chatTurnRecord) storedOffer(offer session.ReplyOffer) {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.savedOffer = &offer
}

func (t *chatTurnRecord) storedOfferView() *session.ReplyOffer {
	if t == nil {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.savedOffer == nil {
		return nil
	}
	offer := *t.savedOffer
	return &offer
}

type chatTurnKey struct{}

// withChatTurn returns a context that carries a new turn record.
func withChatTurn(ctx context.Context) (context.Context, *chatTurnRecord) {
	turn := &chatTurnRecord{}
	return context.WithValue(ctx, chatTurnKey{}, turn), turn
}

// chatTurnOf is the turn record of a request context, or nil.
func chatTurnOf(ctx context.Context) *chatTurnRecord {
	if ctx == nil {
		return nil
	}
	turn, _ := ctx.Value(chatTurnKey{}).(*chatTurnRecord)
	return turn
}

// storedReply records the id of the reply this turn stored.
func (t *chatTurnRecord) storedReply(messageID string) {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.replyID = strings.TrimSpace(messageID)
}

func (t *chatTurnRecord) storedReplyID() string {
	if t == nil {
		return ""
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.replyID
}

// attachReplyRecord adds the stored reply's id to a chat reply payload when
// this turn stored one, the offer stored with it (FR35), and the records of
// the notes the turn saved with the conversation's note after them
// (conversation-note FR7). A payload from a turn that stored nothing is
// returned unchanged.
func attachReplyRecord(ctx context.Context, payload map[string]any) map[string]any {
	turn := chatTurnOf(ctx)
	id := turn.storedReplyID()
	if payload == nil || id == "" {
		return payload
	}
	payload["message_id"] = id
	if turn.scanCard != nil && turn.scanCard.Message == id {
		payload["scan_request"] = turn.scanCard
	}
	if offer := turn.storedOfferView(); offer != nil && offer.MessageID == id {
		payload["reply_offer"] = offer
	}
	if update := turn.guideUpdateFor(id); update != nil {
		payload["guide_update"] = update
	}
	if records, conversation := turn.storedNotesView(); len(records) > 0 {
		payload["reply_notes"] = records
		if conversation != nil {
			payload["conversation_note"] = conversation
		}
	}
	return payload
}
