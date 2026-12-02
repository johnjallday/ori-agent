package chathttp

import (
	"context"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/session"
)

// A turn's JSON reply names the stored reply, so the drawer can keep a reply
// that has just arrived without reading the session again (FR16).
func TestChatTurn_TheStoredReplyIDRidesOnTheReply(t *testing.T) {
	store, cleanup := setupWorkspaceToolSessionStore(t)
	defer cleanup()
	h := &Handler{sessionStore: store}
	ctx := context.Background()
	if err := store.CreateSession(ctx, &session.Session{ID: "sess-1", Title: "Menu", AgentName: "Manager", CreatedAt: time.Now(), UpdatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}

	turnCtx, turn := withChatTurn(ctx)
	h.storeMessageInSession(turnCtx, "sess-1", "user", "How does this look?")
	if got := attachReplyRecord(turnCtx, map[string]any{"response": "x"}); got["message_id"] != nil {
		t.Fatalf("the owner's message was taken for the reply: %v", got)
	}
	h.storeMessageInSession(turnCtx, "sess-1", "assistant", "| Course |\n|---|")
	payload := attachReplyRecord(turnCtx, map[string]any{"response": "| Course |\n|---|"})
	stored, err := store.GetMessages(ctx, "sess-1")
	if err != nil || len(stored) != 2 {
		t.Fatalf("messages = %v, %v", stored, err)
	}
	if payload["message_id"] != stored[1].ID || turn.storedReplyID() != stored[1].ID {
		t.Fatalf("message_id = %v, want %s", payload["message_id"], stored[1].ID)
	}

	// A reply that could not be stored has no id to keep.
	failedCtx, _ := withChatTurn(ctx)
	h.storeMessageInSession(failedCtx, "no-such-session", "assistant", "lost")
	if got := attachReplyRecord(failedCtx, map[string]any{"response": "lost"}); got["message_id"] != nil {
		t.Fatalf("an unstored reply got an id: %v", got)
	}

	// Outside a chat turn nothing is added.
	if got := attachReplyRecord(ctx, map[string]any{"response": "x"}); len(got) != 1 {
		t.Fatalf("payload changed outside a turn: %v", got)
	}
	if attachReplyRecord(turnCtx, nil) != nil {
		t.Fatal("a nil payload must stay nil")
	}
}
