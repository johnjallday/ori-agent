package beeperhttp

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/briefcontacts"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// SetBrief gives the station the Contacts section of today's brief: rows reads
// who a brief's keys stand for, and today finds the brief.
func (h *Handler) SetBrief(rows *briefcontacts.Service, today func(ctx context.Context) (briefcontacts.Today, error)) {
	h.briefRows, h.today = rows, today
}

// briefAnswer is the section as today's brief shows it.
type briefAnswer struct {
	// Today is the day the brief is for, by its own time zone.
	Today string              `json:"today,omitempty"`
	Rows  []briefcontacts.Row `json:"rows"`
	SayHi *SayHi              `json:"say_hi,omitempty"`
}

// todaysBrief is empty when there is no brief for today.
func (h *Handler) todaysBrief(ctx context.Context) (briefcontacts.Today, error) {
	if h.briefRows == nil || h.today == nil {
		return briefcontacts.Today{}, nil
	}
	return h.today(ctx)
}

// Brief answers with the Contacts section of today's brief, as the list has
// these people now. It asks Beeper and the address book nothing. A list that
// cannot be read is a section that is not there, never a fault.
// GET /api/contacts/brief
func (h *Handler) Brief(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.forPerson(w, r)
	if !ok {
		return
	}
	answer := briefAnswer{Rows: []briefcontacts.Row{}}
	today, err := h.todaysBrief(r.Context())
	if err != nil || len(today.Kept) == 0 {
		orihttp.Success(w, answer)
		return
	}
	if rows, err := h.briefRows.Shown(r.Context(), userID, today.Kept, today.Now); err == nil && len(rows) > 0 {
		answer.Rows, answer.Today = rows, today.Now.Format(time.DateOnly)
		if h.cards != nil {
			ready := h.cards.SayHiReady(r.Context())
			answer.SayHi = &ready
		}
	}
	orihttp.Success(w, answer)
}

// BriefDraft puts the start of a message to one row's person on a card in the
// assistant's conversation, as Say hi does, and answers with that conversation.
// It takes which row and which kind and nothing else, and sends nothing.
// POST /api/contacts/brief/{key}/draft
func (h *Handler) BriefDraft(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.forPerson(w, r)
	if !ok {
		return
	}
	var req struct {
		Kind dailybrief.ContactKind `json:"kind"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	conversationID, err := h.briefDraft(r.Context(), userID, r.PathValue("key"), req.Kind)
	if err != nil {
		h.refuse(w, "brief draft", err)
		return
	}
	orihttp.Success(w, map[string]string{"conversation_id": conversationID})
}

func (h *Handler) briefDraft(ctx context.Context, userID, key string, kind dailybrief.ContactKind) (string, error) {
	if h.cards == nil {
		return "", SayHiRefusal("Ori has no assistant to put the message in front of you.")
	}
	today, err := h.todaysBrief(ctx)
	if err != nil {
		return "", err
	}
	at := slices.IndexFunc(today.Kept, func(row dailybrief.BriefContact) bool { return row.Key == key && row.Kind == kind })
	if at < 0 {
		return "", SayHiRefusal("This is no longer in today’s brief.")
	}
	row, err := h.briefRows.Find(ctx, userID, today.Kept[at], today.Now)
	switch {
	case errors.Is(err, briefcontacts.ErrSettled):
		return "", SayHiRefusal("You two have talked since.")
	case errors.Is(err, briefcontacts.ErrNotClose):
		return "", SayHiRefusal("This person is no longer in Keep close.")
	case err != nil:
		return "", err
	case row.WroteToday:
		return "", SayHiRefusal("You wrote today.")
	case kind == dailybrief.ContactBirthday:
		return h.cards.BirthdayNote(ctx, key, row.Day > today.Now.Format(time.DateOnly))
	}
	return h.cards.SayHi(ctx, key)
}
