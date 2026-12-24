package beeperhttp

import (
	"context"
	"errors"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/beeper"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
)

// SayHi says whether the page may offer Say hi. When it may not, Line says why,
// and Label and Href lead to what helps, if anything does.
type SayHi struct {
	Ready bool   `json:"ready"`
	Line  string `json:"line,omitempty"`
	Label string `json:"label,omitempty"`
	Href  string `json:"href,omitempty"`
}

const notListed = "That person is no longer on the list."

// SayHiRefusal is why no card was made, in words for the person.
type SayHiRefusal string

func (r SayHiRefusal) Error() string { return string(r) }

// MessageCards puts a message to one person of the list on a card in the
// assistant's conversation.
type MessageCards interface {
	SayHiReady(ctx context.Context) SayHi
	SayHi(ctx context.Context, key string) (conversationID string, err error)
	// BirthdayNote is the same with birthday wishes. early means that the day is
	// still to come.
	BirthdayNote(ctx context.Context, key string, early bool) (conversationID string, err error)
}

// SetMessageCards gives the station its Say hi. Without it there is none.
func (h *Handler) SetMessageCards(cards MessageCards) { h.cards = cards }

// peopleAnswer is the list, and why it could not be read anew just now.
type peopleAnswer struct {
	beeper.ContactList
	Problem beeper.State `json:"problem,omitempty"`
	SayHi   *SayHi       `json:"say_hi,omitempty"`
}

func (h *Handler) answerPeople(w http.ResponseWriter, r *http.Request, action string, list beeper.ContactList, err error) {
	answer := peopleAnswer{ContactList: list, Problem: beeper.ProblemOf(err)}
	if h.cards != nil {
		ready := h.cards.SayHiReady(r.Context())
		answer.SayHi = &ready
	}
	if answer.Problem == beeper.StateUnreadable {
		logger.Warn("Contacts list request failed", logger.Fields{"action": action, "error": err.Error()})
	}
	orihttp.Success(w, answer)
}

// People answers with the list as last read. It asks Beeper nothing.
// GET /api/contacts/people
func (h *Handler) People(w http.ResponseWriter, r *http.Request) {
	if userID, ok := h.forPerson(w, r); ok {
		list, err := h.service.People(r.Context(), userID)
		h.answerPeople(w, r, "list", list, err)
	}
}

// ReadPeople reads Beeper's chat list, when the station opens and on Refresh.
// POST /api/contacts/people/read
func (h *Handler) ReadPeople(w http.ResponseWriter, r *http.Request) {
	if userID, ok := h.forPerson(w, r); ok {
		list, err := h.service.ReadPeople(r.Context(), userID)
		h.answerPeople(w, r, "read", list, err)
	}
}

// SuggestClose makes Ori's one suggestion for Keep close, when there is none
// yet and nobody was picked.
// POST /api/contacts/people/suggest
func (h *Handler) SuggestClose(w http.ResponseWriter, r *http.Request) {
	if userID, ok := h.forPerson(w, r); ok {
		list, err := h.service.SuggestClose(r.Context(), userID)
		h.answerPeople(w, r, "suggest", list, err)
	}
}

// KeepClose takes one pick: a row's key, and yes or no.
// PUT /api/contacts/people/{key}
func (h *Handler) KeepClose(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.forPerson(w, r)
	if !ok {
		return
	}
	var req struct {
		Close *bool `json:"close"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if req.Close == nil {
		orihttp.BadRequest(w, "Say whether to keep this person close.")
		return
	}
	err := h.service.KeepClose(r.Context(), userID, r.PathValue("key"), *req.Close)
	if errors.Is(err, beeper.ErrNotListed) {
		orihttp.NotFound(w, notListed)
		return
	}
	if err != nil {
		h.refuse(w, "keep close", err)
		return
	}
	list, err := h.service.People(r.Context(), userID)
	h.answerPeople(w, r, "list", list, err)
}

// SayHi puts a short start to one person on a card in the assistant's
// conversation, and answers with that conversation. It sends nothing, and takes
// nothing but the row's key.
// POST /api/contacts/people/{key}/say-hi
func (h *Handler) SayHi(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.forPerson(w, r); !ok {
		return
	}
	if h.cards == nil {
		orihttp.Conflict(w, "Ori has no assistant to put the message in front of you.")
		return
	}
	conversationID, err := h.cards.SayHi(r.Context(), r.PathValue("key"))
	if err != nil {
		h.refuse(w, "say hi", err)
		return
	}
	orihttp.Success(w, map[string]string{"conversation_id": conversationID})
}
