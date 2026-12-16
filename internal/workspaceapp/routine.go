package workspaceapp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A routine is deliberately not a ticket or a model run. One bounded local
// transaction checks reminders and an outbox. It cannot read a source.
type Routine struct {
	Findings bool      `json:"findings,omitempty"`
	Mode     string    `json:"mode"`
	Zone     string    `json:"zone"`
	At       string    `json:"at"`
	Monthly  bool      `json:"monthly"`
	Next     time.Time `json:"next"`
	Paused   bool      `json:"paused"`
	Waiting  bool      `json:"waiting"`
	ID       string    `json:"id"`
}
type Run struct {
	When    time.Time `json:"when"`
	Summary []string  `json:"summary"`
}

var errRoutine = errors.New("review the routine, time zone and access before running")

func (r *Routine) advance(now time.Time) error {
	if r.Zone == "" || len(r.Zone) > 64 || !validMode(r.Mode) {
		return errRoutine
	}
	zone, e := time.LoadLocation(r.Zone)
	if e != nil {
		return errRoutine
	}
	clock, e := time.Parse("15:04", r.At)
	if e != nil {
		return errRoutine
	}
	local := now.In(zone)
	day := local.Day()
	if r.Monthly {
		day = 1
	}
	next := time.Date(local.Year(), local.Month(), day, clock.Hour(), clock.Minute(), 0, 0, zone)
	if !next.After(now) {
		if r.Monthly {
			next = next.AddDate(0, 1, 0)
		} else {
			next = next.AddDate(0, 0, 1)
		}
	}
	r.Next = next.UTC()
	return nil
}
func (s *State) log(now time.Time, lines ...string) {
	s.Runs = append([]Run{{now, lines}}, s.Runs...)
	if len(s.Runs) > 12 {
		s.Runs = s.Runs[:12]
	}
}
func (s *State) schedule(c command, now time.Time) error {
	if s.Active == nil {
		return errRoutine
	}
	switch c.Action {
	case "schedule":
		if c.Mode == "off" {
			s.Routine = nil
			return nil
		}
		r := &Routine{ID: uuid.NewString(), Mode: c.Mode, Zone: c.Zone, At: c.At, Monthly: c.Monthly, Findings: c.Values["findings"] == "include"}
		if s.Routine != nil {
			r.ID = s.Routine.ID
		}
		if e := r.advance(now); e != nil {
			return e
		}
		s.Routine = r
	case "pause", "resume", "cancel":
		r := s.Routine
		if r == nil {
			return errRoutine
		}
		if c.Action != "cancel" {
			r.Paused = c.Action == "pause"
		}
		r.Waiting = false
		if c.Action == "cancel" {
			s.log(now, "Cancelled · no pending run")
			for _, p := range s.Sources {
				if p.Phase == "saved" {
					p.Preview = nil
				}
			}
		}
		if !r.Paused {
			return r.advance(now)
		}
	default:
		return errRoutine
	}
	return nil
}
func (h *Handler) check(ctx context.Context, owner string, c command, auto bool) error {
	if _, e := h.resolve(ctx, owner, c.Workspace, auto); e != nil {
		return e
	}
	_, n, e := h.Vault.WorkspaceApp(ctx, c.Vault, owner, c.Workspace, 0, nil)
	if e != nil || n != c.Revision {
		return errRoutine
	}
	return nil
}
func (h *Handler) run(ctx context.Context, owner string, c command, s *State, now time.Time, auto bool) error {
	r := s.Routine
	if r == nil || r.Paused || !validMode(r.Mode) || r.Mode == "off" || auto && (r.Waiting || r.Next.After(now)) {
		return errRoutine
	}
	if err := r.advance(now); err != nil {
		return err
	}
	if auto && r.Mode == "ask" {
		r.Waiting = true
		s.log(now, "Waiting for your approval")
		return nil
	}
	r.Waiting = false
	lines := []string{"Checked local reminders"}
	if s.Active.Program != nil {
		if s.ToolMode != "automatic" {
			lines = append(lines, "Skipped calculation · not automatic")
		} else {
			if e := h.check(ctx, owner, c, auto); e != nil {
				return e
			}
			results, e := s.calculate(ctx, now, h.Isolation)
			if e != nil {
				lines = append(lines, "Calculation unavailable")
			} else {
				lines = append(lines, fmt.Sprintf("Calculated %d entries", len(results)))
				s.Calculated = results
			}
		}
	}
	for i, issuer := range issuers {
		p := s.Sources[issuer.Account]
		if p == nil {
			continue
		}
		lines = append(lines, fmt.Sprintf("Source %d · skipped · needs you", i+1))
	}
	s.log(now, lines...)
	return nil
}

// Keep transitions durable until the HQ update succeeds. Opaque IDs make
// retries idempotent. Reprocessing never undoes a dismissal or snooze.
func (s *State) notices(now time.Time, ran bool) {
	if s.Pending == nil {
		s.Pending = map[string]bool{}
	}
	keep := map[string]bool{}
	r := s.Routine
	if r != nil && !r.Paused && r.Mode != "off" {
		if r.Waiting {
			keep[r.ID] = true
		}
		mutedSources := map[string]bool{}
		mutedRecords := map[string]bool{}
		for _, rec := range s.Records {
			if rec.Evidence != nil && s.Muted[rec.accountKey()] {
				mutedRecords[rec.ID] = true
				mutedSources[rec.Values["Account"]] = true
				mutedSources[rec.Evidence.IssuerAccount] = true
			}
		}
		if s.Setup != nil {
			for _, a := range s.Setup.Accounts {
				if s.Muted[a.ID] {
					mutedSources[a.Name] = true
				}
			}
		}
		for _, p := range s.Sources {
			if mutedSources[p.Account] || !ran && !s.Wanted[p.ID] {
				continue
			}
			if (p.Phase == "saved" || p.Phase == "stopped") && (p.Preview != nil || p.Stop != "" || p.Mode == "ask") {
				keep[p.ID] = true
			}
		}
		if r.Findings && !r.Waiting {
			// Only a run can issue new links. Preserve the opaque mapping
			// through muting, retries and repeated imports. Never send the
			// evidence fingerprint to HQ, even as a source identifier.
			for _, f := range s.reviewList(now).Findings {
				if f.Status != "" || mutedRecords[f.Sources[0].ID] {
					continue
				}
				id := s.DecisionLinks[f.ID]
				if !ran && !s.Wanted[id] {
					continue
				}
				if id == "" {
					if s.DecisionLinks == nil {
						s.DecisionLinks = map[string]string{}
					}
					id = uuid.NewString()
					s.DecisionLinks[f.ID] = id
				}
				keep[id] = true
			}
		}
		zone, e := time.LoadLocation(r.Zone)
		if e != nil {
			return
		}
		date := now.In(zone).Format(time.DateOnly)
		for _, rec := range s.Records {
			if !ran && !s.Wanted[rec.ID] {
				continue
			}
			if rec.Evidence != nil {
				if !mutedRecords[rec.ID] && s.needsDecision(rec) {
					keep[rec.ID] = true
				}
				continue
			}
			due := rec.Values[s.Active.first("date")]
			done := rec.Values[s.Active.first("check")] == "true"
			if !done && due != "" && due <= date {
				keep[rec.ID] = true
			}
		}
	}
	for id := range s.Wanted {
		if !keep[id] {
			s.Pending[id] = false
		}
	}
	for id := range keep {
		if !s.Wanted[id] {
			s.Pending[id] = true
		}
	}
	s.Wanted = keep
}
func (h *Handler) flush(ctx context.Context, owner string, c command, s *State, auto bool) bool {
	if len(s.Pending) == 0 || h.HQ == nil || h.FollowUps == nil {
		return false
	}
	hq := h.HQ(ctx, owner)
	if hq == "" {
		return false
	}
	changed := false
	for id, wanted := range s.Pending {
		if h.check(ctx, owner, c, auto) != nil {
			break
		}
		ref := followup.SourceRef{Type: "private_app", ID: c.Workspace + ":" + id}
		item, err := h.FollowUps.FindBySource(ctx, owner, ref.Type, ref.ID)
		switch {
		case errors.Is(err, followup.ErrNotFound):
			err = nil
			if wanted {
				_, err = h.FollowUps.Capture(ctx, followup.CaptureInput{UserID: owner, WorkspaceID: hq, Title: "Review a private workspace decision", Source: ref, Category: followup.CategoryNeedsDecision, Provenance: followup.ProvenanceExplicit})
			}
		case err != nil || item == nil || item.WorkspaceID != hq:
			continue
		case !wanted && item.IsOpen():
			_, err = h.FollowUps.Complete(ctx, owner, item.ID)
		case wanted && item.Status == followup.StatusCompleted:
			_, err = h.FollowUps.Reopen(ctx, owner, item.ID)
		}
		if err == nil {
			delete(s.Pending, id)
			changed = true
		}
	}
	return changed
}
func (h *Handler) store(ctx context.Context, owner string, c command, s *State, auto bool) (int64, error) {
	if _, e := h.resolve(ctx, owner, c.Workspace, auto); e != nil {
		return 0, e
	}
	// Publish only readiness inside the authenticated blob. The guide never
	// needs to decode the record set or receive any category names or totals.
	s.Categorized = s.hasCategorizedSpending()
	b, e := json.Marshal(s.withoutPreviews())
	if e != nil || len(b) > 4<<20 {
		return 0, errRoutine
	}
	_, n, e := h.Vault.WorkspaceApp(ctx, c.Vault, owner, c.Workspace, c.Revision, b)
	if e == nil {
		h.browser.changed(owner, c, n)
	}
	return n, e
}

// Poll runs under the existing scheduler's admission gate. A racing owner
// change wins over a staged preview via the Vault's revision check.
func (h *Handler) Poll(workspaces []*workspace.Workspace, now time.Time) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	owner, e := h.Users.CurrentUserID(ctx)
	if e != nil || owner == "" {
		return
	}
	var ids []string
	for _, ws := range workspaces {
		if ws != nil && ws.OwnerUserID == owner && ws.GetStatus() == workspace.StatusActive {
			ids = append(ids, ws.ID)
		}
	}
	for vault, apps := range h.Vault.WorkspaceAppScopes(ctx, owner, ids) {
		for _, id := range apps {
			if _, e := h.resolve(ctx, owner, id, true); e != nil {
				continue
			}
			b, n, e := h.Vault.WorkspaceApp(ctx, vault, owner, id, 0, nil)
			var s State
			if e != nil || json.Unmarshal(b, &s) != nil || s.Active == nil {
				continue
			}
			s = s.withoutPreviews()
			c := command{Workspace: id, Vault: vault, Revision: n}
			r := s.Routine
			if r != nil && !r.Paused && !r.Waiting && !r.Next.After(now) {
				if h.run(ctx, owner, c, &s, now, true) != nil {
					continue
				}
				s.notices(now, !r.Waiting)
				c.Revision, e = h.store(ctx, owner, c, &s, true)
				if e != nil {
					continue
				}
			}
			if h.flush(ctx, owner, c, &s, true) {
				_, _ = h.store(ctx, owner, c, &s, true)
			}
		}
	}
}
