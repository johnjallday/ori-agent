package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
)

func (f keepFixture) dismiss(t *testing.T, sessionID, messageID string) (int, map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(map[string]string{"message_id": messageID})
	req := httptest.NewRequest(http.MethodPost, "/api/sessions/"+sessionID+"/reply-offer/dismiss", bytes.NewReader(raw))
	w := httptest.NewRecorder()
	f.handler.HandleSessions(w, req)
	var decoded map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &decoded)
	return w.Code, decoded
}

func TestReplyOffer_TheSessionReadCarriesItUntilNotNow(t *testing.T) {
	f := newKeepFixture(t)
	marks := f.handler.store.(session.ReplyMarkStore)
	offer := session.ReplyOffer{MessageID: f.reply.ID, Question: "Want the list?", Reply: "Make a shopping list for four from this menu"}
	if err := marks.SaveReplyOffer(context.Background(), offer); err != nil {
		t.Fatal(err)
	}
	read := f.sessionRead(t)
	shown, _ := read["reply_offer"].(map[string]any)
	if shown["message_id"] != f.reply.ID || shown["reply"] != offer.Reply || shown["question"] != offer.Question {
		t.Fatalf("reply_offer = %v", read["reply_offer"])
	}

	// "Not now" from another conversation dismisses nothing.
	if status, body := f.dismiss(t, "other-session", f.reply.ID); status != http.StatusOK || body["dismissed"] != false {
		t.Fatalf("other session: %d %v", status, body)
	}
	if status, body := f.dismiss(t, "sess-duck", f.reply.ID); status != http.StatusOK || body["dismissed"] != true {
		t.Fatalf("dismiss: %d %v", status, body)
	}
	if read := f.sessionRead(t); read["reply_offer"] != nil {
		t.Fatalf("a dismissed offer came back: %v", read["reply_offer"])
	}
	// Again is harmless.
	if status, _ := f.dismiss(t, "sess-duck", f.reply.ID); status != http.StatusOK {
		t.Fatalf("second dismiss: %d", status)
	}
	if status, _ := f.dismiss(t, "sess-duck", "../x"); status != http.StatusBadRequest {
		t.Fatalf("bad id: %d", status)
	}
}
