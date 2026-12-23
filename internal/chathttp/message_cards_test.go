package chathttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/session"
)

type messageFixture struct {
	*cardFixture
	valid error
}

func newMessageFixture(t *testing.T) *messageFixture {
	return &messageFixture{cardFixture: newCardFixture(t, "claude", notebookCall(1, "change_note", `{"value":42}`))}
}

func (f *messageFixture) card(t *testing.T, people ...beeper.Person) *session.WriteCard {
	t.Helper()
	if len(people) == 0 {
		people = []beeper.Person{{Name: "Dana Kim", App: "WhatsApp", LastTalked: time.Now()}, {Name: "Dana Okafor", App: "WhatsApp"}}
	}
	card, err := f.h.SaveMessageCard(t.Context(), agenthttp.MessageCardOwner{
		WorkspaceID: f.ws, Agent: "cli-agent", SessionID: f.sid, UserID: "robin",
		Valid: func(context.Context) error { return f.valid },
	}, agenthttp.MessageDraft{Asked: "Dana", People: people, Text: "I'm running late"})
	if err != nil {
		t.Fatal(err)
	}
	return card
}

func (f *messageFixture) saved(t *testing.T, id string) *session.WriteCard {
	t.Helper()
	card, err := f.h.sessionStore.(session.WriteCardStore).ReadWriteCard(t.Context(), f.sid, id)
	if err != nil {
		t.Fatal(err)
	}
	return card
}

// transcript is what later turns read in place of the card.
func (f *messageFixture) transcript(t *testing.T, id string) string {
	t.Helper()
	messages, err := f.h.sessionStore.GetMessages(t.Context(), f.sid)
	if err != nil {
		t.Fatal(err)
	}
	for _, message := range messages {
		if message.ID == id {
			return message.Content
		}
	}
	t.Fatal("the card is not in the conversation")
	return ""
}

func TestMessageCard_SavedAsShownAndCancelled(t *testing.T) {
	f := newMessageFixture(t)
	card := f.card(t)
	message := card.Message()
	if card.State != "Waiting" || len(message.People) != 2 || message.Person != "" || message.Asked != "Dana" || message.MaxText != beeper.MaxText {
		t.Fatalf("%+v", message)
	}
	saved := f.saved(t, card.ID)
	was, _ := json.Marshal(card)
	is, _ := json.Marshal(saved)
	if string(was) != string(is) {
		t.Fatalf("saved %s, shown %s", is, was)
	}
	if line := f.transcript(t, card.ID); !strings.Contains(line, "not sent") || strings.Contains(line, "Dana") || strings.Contains(line, "late") {
		t.Fatal(line)
	}
	out := f.answer(t, card.ID, "decline")
	if out.Card.State != session.MessageNotSent || out.Card.Message().Line != "Not sent." || out.Card.Message().Text != "I'm running late" {
		t.Fatalf("%+v", out.Card)
	}
	if again := f.answer(t, card.ID, "decline"); again.Card.State != session.MessageNotSent {
		t.Fatal(again.Card.State)
	}
	if len(f.log) != 0 || len(f.provider.requests) != 0 {
		t.Fatal("a message card ran a tool or a model turn")
	}
}

func TestMessageCard_OnePersonNeedsNoChoice(t *testing.T) {
	f := newMessageFixture(t)
	message := f.card(t, beeper.Person{Name: "Omar Reyes", App: "Signal"}).Message()
	if message.Person == "" || message.Person != message.People[0].Key || message.People[0].LastTalked != nil {
		t.Fatalf("%+v", message)
	}
}

// Every other kind of card still takes a decision only.
func TestOnlyAMessageCardTakesWords(t *testing.T) {
	f := newMessageFixture(t)
	other := f.ask(t).Card
	for _, body := range []map[string]any{
		{"id": other.ID, "choice": "confirm", "text": "other words"},
		{"id": other.ID, "choice": "send", "text": "other words"},
		{"id": other.ID, "choice": "confirm", "person": "someone"},
	} {
		if _, code := f.post(t, "/api/chat/write-card", f.sid, body); code != http.StatusBadRequest {
			t.Fatalf("%v: %d", body, code)
		}
	}
	if len(f.log) != 0 {
		t.Fatal(f.log)
	}
	card := f.card(t)
	for _, body := range []map[string]any{
		{"id": card.ID, "choice": "confirm"},
		{"id": card.ID, "choice": "decline", "text": "other words"},
		{"id": card.ID, "choice": "something"},
	} {
		if _, code := f.post(t, "/api/chat/write-card", f.sid, body); code != http.StatusBadRequest {
			t.Fatalf("%v: %d", body, code)
		}
	}
	if saved := f.saved(t, card.ID); saved.State != "Waiting" || saved.Message().Text != "I'm running late" {
		t.Fatalf("%+v", saved)
	}
}

func TestMessageCard_WithdrawnByANewMessageOrAnotherOwner(t *testing.T) {
	f := newMessageFixture(t)
	card := f.card(t)
	if !f.h.DismissHQCard(t.Context(), f.sid) {
		t.Fatal("no card waited")
	}
	if saved := f.saved(t, card.ID); saved.State != "Not run" || saved.Calls[0].State != "Not run" {
		t.Fatalf("%+v", saved)
	}
	card = f.card(t)
	f.valid = errors.New("another hire")
	if out := f.answer(t, card.ID, "decline"); out.Card.State != "Expired" {
		t.Fatal(out.Card.State)
	}
	if _, err := f.h.SaveMessageCard(t.Context(), agenthttp.MessageCardOwner{WorkspaceID: f.ws, Agent: "cli-agent", SessionID: f.sid, UserID: "robin"}, agenthttp.MessageDraft{People: []beeper.Person{{Name: "Dana"}}, Text: "hi"}); err == nil {
		t.Fatal("a card nobody owns was saved")
	}
}
