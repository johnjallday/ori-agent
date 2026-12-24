package dailybriefhttp

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/johnjallday/ori-agent/internal/briefcontacts"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
)

// TodaysContacts returns what the caller's current brief keeps of its Contacts
// section, with the time in the brief's own zone. Only a brief for today has
// one: without an HQ, without a brief or with an earlier day's there are no
// rows.
func (h *Handler) TodaysContacts(ctx context.Context) (briefcontacts.Today, error) {
	if h.unavailable() {
		return briefcontacts.Today{}, nil
	}
	_, workspaceID, err := h.currentHQWorkspace(ctx)
	if errors.Is(err, ErrNoValidHQ) {
		return briefcontacts.Today{}, nil
	}
	if err != nil {
		return briefcontacts.Today{}, err
	}
	rev, err := h.service.GetCurrent(ctx, workspaceID)
	if errors.Is(err, dailybrief.ErrRevisionNotFound) {
		return briefcontacts.Today{}, nil
	}
	if err != nil {
		return briefcontacts.Today{}, err
	}
	cfg, err := h.service.GetConfig(ctx, workspaceID)
	if errors.Is(err, dailybrief.ErrConfigNotFound) {
		cfg, err = &dailybrief.Config{}, nil
	}
	if err != nil {
		return briefcontacts.Today{}, err
	}
	zone, err := dailybrief.ResolveTimezone(cfg.Timezone)
	if err != nil {
		return briefcontacts.Today{}, err
	}
	now := time.Now().In(zone)
	if rev.LocalDate != dailybrief.LocalDateKey(now) {
		return briefcontacts.Today{}, nil
	}
	var content dailybrief.BriefContent
	if err := json.Unmarshal([]byte(rev.ContentJSON), &content); err != nil {
		return briefcontacts.Today{}, err
	}
	return briefcontacts.Today{Kept: content.Contacts, Now: now}, nil
}
