package awayreview

import (
	"context"
	"database/sql"
	"slices"

	"github.com/johnjallday/ori-agent/internal/homecategories"
)

// Only references travel with a session. The actual authority stays inside
// the local category document, where edits can retire it even during a walk.
type categoryVisit struct {
	Scope, Binding string
	Items          []categoryRef
}

type categoryRef struct {
	Category, ID, Epoch string
	Skipped             int
}

func (s *Service) categoryContext(ctx context.Context, owner string) (homecategories.Boundary, string, homecategories.Document, error) {
	var d homecategories.Document
	if s.host.Categories == nil {
		return homecategories.Boundary{}, "", d, ErrChanged
	}
	b, key, err := s.host.Categories(ctx, owner)
	if err != nil || b.Scope == "" || b.Home == "" || key == "" || b.CheckGit {
		return b, "", d, ErrChanged
	}
	d, err = homecategories.ReadFrom(ctx, s.db, b.Scope)
	return b, key, d, err
}

func (s *Service) offerCategories(ctx context.Context, owner string, v *View) {
	b, key, d, err := s.categoryContext(ctx, owner)
	if err != nil {
		return
	}
	if tickets := d.Pending(key); len(tickets) > 0 {
		v.CategoryOffer = digest(s.revision, b.Scope, key, tickets)
		v.Tickets = tickets
	}
}

func (s *Service) claimCategories(ctx context.Context, owner string, run *session, offer string) error {
	b, key, d, err := s.categoryContext(ctx, owner)
	if err != nil {
		return ErrChanged
	}
	if offer != "" {
		pending := d.Pending(key)
		if len(pending) == 0 || digest(s.revision, b.Scope, key, pending) != offer {
			return ErrChanged
		}
		run.Categories = &categoryVisit{Scope: b.Scope, Binding: key}
		for _, t := range pending {
			run.Categories.Items = append(run.Categories.Items, categoryRef{Category: t.Category, ID: t.ID})
		}
	}
	visit := run.Categories
	if visit.Scope != b.Scope || visit.Binding != key {
		return ErrChanged
	}
	for i, ref := range visit.Items {
		t, ok := d.Away[ref.Category]
		if !ok || t.ID != ref.ID || t.Binding != key || !d.Confirmed(ref.Category) || (offer == "" && t.Run != run.ID) {
			if offer != "" {
				return ErrChanged
			}
			continue
		}
		t.Run = run.ID
		// Losing access on activation or resume is final. A reconnected
		// drive may only participate after another explicit choice.
		t.Roots = slices.DeleteFunc(t.Roots, func(root homecategories.Location) bool {
			if t.Available(b, root) {
				return false
			}
			visit.Items[i].Skipped++
			return true
		})
		d.Away[ref.Category] = t
	}
	run.update = &d
	return ctx.Err()
}

func releaseCategories(ctx context.Context, tx *sql.Tx, run session) error {
	if run.Categories == nil {
		return nil
	}
	scope := run.Categories.Scope
	d, err := homecategories.ReadFrom(ctx, tx, scope)
	if err != nil {
		return err
	}
	dirty := false
	for name, t := range d.Away {
		if t.Run == run.ID {
			delete(d.Away, name)
			dirty = true
		}
	}
	if dirty {
		_, err = homecategories.SaveTo(ctx, tx, scope, d)
	}
	return err
}

// Discard the entire uncommitted attempt on interruption. Only the
// watcher's successful completion CAS can publish findings and release
// tickets. A retry always starts from the latest corrections.
func (s *Service) reviewCategories(ctx context.Context, owner string, run session) (*categoryVisit, *homecategories.Document, error) {
	visit := *run.Categories
	visit.Items = slices.Clone(visit.Items)
	b, key, d, err := s.categoryContext(ctx, owner)
	if err != nil || b.Scope != visit.Scope || key != visit.Binding || run.KeepRunning {
		return nil, nil, ErrChanged
	}
	var tickets []homecategories.Ticket
	for _, ref := range visit.Items {
		t := d.Away[ref.Category]
		if t.Run != run.ID || t.ID != ref.ID || t.Binding != key || !d.Confirmed(t.Category) {
			continue
		}
		tickets = append(tickets, t)
	}
	// Poll the exact claim and document revision between directory
	// reads. Reload the document only on an edit or a ticket change.
	revision, last := "", ""
	results, err := b.InspectTickets(ctx, tickets, func(t homecategories.Ticket) error {
		var rev string
		err := s.db.QueryRowContext(ctx, `SELECT revision FROM home_categories WHERE scope=? AND EXISTS(SELECT 1 FROM away_sessions WHERE owner=? AND session=?)`, b.Scope, owner, run.persisted).Scan(&rev)
		if err != nil {
			return ErrChanged
		}
		if rev == revision && last == t.ID {
			return nil
		}
		current, binding, doc, err := s.categoryContext(ctx, owner)
		if err != nil || binding != key || current.Home != b.Home || current.Scope != b.Scope || !slices.Equal(current.Protected, b.Protected) {
			return ErrChanged
		}
		if active := doc.Away[t.Category]; active.Run != run.ID || active.ID != t.ID {
			return homecategories.ErrChanged
		}
		revision, last = doc.Review.Revision, t.ID
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	fresh, current, latest, err := s.categoryContext(ctx, owner)
	if err != nil || fresh.Scope != b.Scope || fresh.Home != b.Home || current != key {
		return nil, nil, ErrChanged
	}
	for i, ref := range visit.Items {
		t := latest.Away[ref.Category]
		if t.Run != run.ID || t.ID != ref.ID || t.Binding != key {
			continue
		}
		delete(latest.Away, ref.Category)
		look := results[ref.ID]
		if len(look.Rows) == 0 {
			continue
		}
		if ref.Skipped > 0 {
			look.Omitted += ref.Skipped
			look.Gaps = append(look.Gaps, "A chosen folder changed or is no longer available.")
		}
		if epoch := latest.PublishTicket(ctx, fresh, t, look); epoch != "" {
			visit.Items[i].Epoch = epoch
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	return &visit, &latest, nil
}
