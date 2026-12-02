package chathttp

import (
	"context"
	"strings"
	"sync"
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
// this turn stored one. A payload from a turn that stored nothing is returned
// unchanged.
func attachReplyRecord(ctx context.Context, payload map[string]any) map[string]any {
	turn := chatTurnOf(ctx)
	id := turn.storedReplyID()
	if payload == nil || id == "" {
		return payload
	}
	payload["message_id"] = id
	return payload
}
