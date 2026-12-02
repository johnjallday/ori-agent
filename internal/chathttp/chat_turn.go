package chathttp

import (
	"context"
	"strings"
	"sync"

	"github.com/johnjallday/ori-agent/internal/session"
)

// One /api/chat turn, as the host records it while the provider paths run
// (keep-reply-as-note). ChatHandler puts it in the request context; every
// provider path already stores its reply through storeMessageInSession, which
// notes the stored reply's id here, and decorates its JSON reply with
// attachReplyRecord. So the drawer learns a new reply's stored id without
// reading the session again (FR16), whichever provider answered.
type chatTurnRecord struct {
	mu sync.Mutex
	// replyID is the id of the assistant message this turn stored, once stored.
	replyID string
	// offer is the one offer the entry agent attached in this turn
	// (offer_next_step), waiting for the reply it belongs to; savedOffer is
	// that offer once stored with the reply.
	offer      *session.ReplyOffer
	savedOffer *session.ReplyOffer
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

// dropOffer forgets an accepted offer that has no reply of the agent's own to
// go with: the host is about to store its own sentence (an empty answer, or
// tool output after the loop stopped) in the reply's place (FR33).
func (t *chatTurnRecord) dropOffer() {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.offer = nil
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
// this turn stored one, and the offer stored with it (FR35). A payload from a
// turn that stored nothing is returned unchanged.
func attachReplyRecord(ctx context.Context, payload map[string]any) map[string]any {
	turn := chatTurnOf(ctx)
	id := turn.storedReplyID()
	if payload == nil || id == "" {
		return payload
	}
	payload["message_id"] = id
	if offer := turn.storedOfferView(); offer != nil && offer.MessageID == id {
		payload["reply_offer"] = offer
	}
	return payload
}
