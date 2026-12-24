package beeperhttp

import (
	"context"
	"net/http"
	"time"

	"github.com/johnjallday/ori-agent/internal/briefcontacts"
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
	}
	orihttp.Success(w, answer)
}
