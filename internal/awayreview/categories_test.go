package awayreview

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/homecategories"
	"github.com/johnjallday/ori-agent/internal/resetstate"
)

func categoryFixture(t *testing.T) (*Service, homecategories.Boundary, Request) {
	t.Helper()
	s, _ := fixture(t)
	ctx := t.Context()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	b := homecategories.Boundary{Scope: "local", Home: home, Category: "Music"}
	s.host.Categories = func(context.Context, string) (homecategories.Boundary, string, error) { return b, "assistant", nil }
	s.host.Gate = new(resetstate.WorkGate)
	s.host.Busy = func() bool { return false }
	s.idle = func() time.Duration { return 0 }
	for _, path := range []string{"Shared/Songs", "Revocable"} {
		dir := filepath.Join(home, path)
		if err := os.MkdirAll(dir, 0750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "track.rpp"), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	roots, _, err := b.Browse(ctx, homecategories.Location{})
	if err != nil || len(roots) != 2 {
		t.Fatal(roots, err)
	}
	d := homecategories.Document{Review: homecategories.Review{Categories: []string{"Music"}}, Created: []string{"Music"}, Corrections: map[string]string{}}
	if err := d.Queue(b, "assistant", roots, 2); err != nil {
		t.Fatal(err)
	}
	if _, err := homecategories.SaveTo(ctx, s.db, b.Scope, d); err != nil {
		t.Fatal(err)
	}
	v := categoryDo(t, s, Request{Action: "view"})
	if len(v.Tickets) != 1 || v.CategoryOffer == "" || len(v.Tickets[0].Roots) != 2 {
		t.Fatal(v)
	}
	return s, b, Request{Action: "activate", Revision: v.Revision, CategoryOffer: v.CategoryOffer}
}

func categoryDo(t *testing.T, s *Service, r Request) View {
	t.Helper()
	v, err := s.Do(t.Context(), "me", r)
	if err != nil {
		t.Fatal(r, err)
	}
	return v
}
func categoryReject(t *testing.T, s *Service, r Request) {
	t.Helper()
	if _, err := s.Do(t.Context(), "me", r); !errors.Is(err, ErrChanged) {
		t.Fatal(r, err)
	}
}
func categoryPaused(t *testing.T, s *Service, r Request) session {
	t.Helper()
	v := categoryDo(t, s, r)
	if !v.Unattended || v.KeepRunning || len(v.Folders) != 0 {
		t.Fatal(v)
	}
	select {
	case <-s.worker.done:
	case <-time.After(2 * time.Second):
		t.Fatal("did not pause")
	}
	v = categoryDo(t, s, Request{Action: "summary"})
	if !v.Unattended || v.State != "paused" || len(v.Tickets) > 0 {
		t.Fatal(v)
	}
	run, err := s.load(t.Context(), "me")
	if err != nil {
		t.Fatal(err)
	}
	return run
}

func TestCategoryTicketOnlyConfirmedOnceAndAlwaysUnattended(t *testing.T) {
	s, b, r := categoryFixture(t)
	for _, test := range []Request{
		{Action: "activate", Revision: r.Revision, KeepRunning: true, CategoryOffer: r.CategoryOffer},
		{Action: "scan", Revision: r.Revision, CategoryOffer: r.CategoryOffer},
		{Action: "activate", Revision: r.Revision, CategoryOffer: "fake"},
		{Action: "activate", Revision: r.Revision, CategoryOffer: r.CategoryOffer, Selected: []Selection{{Key: "desktop", Proof: "fake", Contents: true}}},
		{Action: "activate", Revision: r.Revision, CategoryOffer: r.CategoryOffer, AI: &AIConsent{Proof: "old"}},
	} {
		categoryReject(t, s, test)
	}
	run := categoryPaused(t, s, r)
	categoryReject(t, s, r)
	categoryReject(t, s, Request{Action: "resume", Revision: s.revision, KeepRunning: true})
	if run.AI != nil || run.Saved != nil || run.KeepRunning || len(run.Selected) != 0 {
		t.Fatal(run)
	}
	d, err := homecategories.ReadFrom(t.Context(), s.db, b.Scope)
	if err != nil || len(d.Pending("assistant")) != 0 || len(d.Looks) != 0 {
		t.Fatal(d, err)
	}
	categoryDo(t, s, Request{Action: "dismiss", Revision: s.revision})
	if err := run.checkSession(t.Context(), s.db, "me"); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	r.Revision = s.revision
	categoryReject(t, s, r)
	d, err = homecategories.ReadFrom(t.Context(), s.db, b.Scope)
	if err != nil || len(d.Away) != 0 || len(d.Looks) != 0 {
		t.Fatal(d, err)
	}
}

func TestCategoryTicketRestartRevokedRootAndNoLateWrite(t *testing.T) {
	s, b, r := categoryFixture(t)
	ctx := t.Context()
	original := categoryPaused(t, s, r)
	s.Close()
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	next.idle = s.idle
	next.resources = s.resources
	v := categoryDo(t, next, Request{Action: "view"})
	if v.State != "paused" || next.worker != nil {
		t.Fatal(v)
	}
	if err := os.Rename(filepath.Join(b.Home, "Revocable"), filepath.Join(b.Home, "gone")); err != nil {
		t.Fatal(err)
	}
	run := categoryPaused(t, next, Request{Action: "resume", Revision: v.Revision})
	if err := original.checkSession(ctx, next.db, "me"); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(b.Home, "gone"), filepath.Join(b.Home, "Revocable")); err != nil {
		t.Fatal(err)
	}
	var err error
	run.Categories, run.update, err = next.reviewCategories(ctx, "me", run)
	if err != nil || len(run.update.VisibleLook("Music").Matches()) != 1 || run.Categories.Items[0].Skipped != 1 {
		t.Fatal(run, err)
	}
	run.State = "complete"
	categoryDo(t, next, Request{Action: "dismiss", Revision: next.revision})
	if err := next.transition(ctx, "me", &run); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	d, err := homecategories.ReadFrom(ctx, s.db, b.Scope)
	if err != nil || len(d.Away) > 0 || len(d.Looks) > 0 {
		t.Fatal(d, err)
	}
}

func TestCategoryActivationRejectsWithdrawalAndIdentityChange(t *testing.T) {
	s, b, r := categoryFixture(t)
	original := s.host.Categories
	s.host.Categories = func(context.Context, string) (homecategories.Boundary, string, error) { return b, "other", nil }
	categoryReject(t, s, r)
	s.host.Categories = original
	d, err := homecategories.ReadFrom(t.Context(), s.db, b.Scope)
	if err != nil {
		t.Fatal(err)
	}
	delete(d.Away, "Music")
	if _, err = homecategories.SaveTo(t.Context(), s.db, b.Scope, d); err != nil {
		t.Fatal(err)
	}
	categoryReject(t, s, r)
}

func TestCategoryTicketRollbackAndConcurrentConfirm(t *testing.T) {
	s, b, r := categoryFixture(t)
	ctx := t.Context()
	if _, err := s.db.Exec(`CREATE TRIGGER fail_session BEFORE INSERT ON away_sessions BEGIN SELECT RAISE(ABORT,'unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Do(ctx, "me", r); err == nil {
		t.Fatal("failed session accepted")
	}
	d, err := homecategories.ReadFrom(ctx, s.db, b.Scope)
	if err != nil || len(d.Pending("assistant")) != 1 {
		t.Fatal("lost ticket", d, err)
	}
	if _, err = s.db.Exec("DROP TRIGGER fail_session"); err != nil {
		t.Fatal(err)
	}
	responses := make(chan error, 2)
	for range 2 {
		go func() { _, err := s.Do(ctx, "me", r); responses <- err }()
	}
	a, c := <-responses, <-responses
	if (a == nil) == (c == nil) || !errors.Is(errors.Join(a, c), ErrChanged) {
		t.Fatal(a, c)
	}
}

func TestCategoryTicketPauseWhenActivityUnavailable(t *testing.T) {
	s, _, r := categoryFixture(t)
	s.idle = func() time.Duration { return -1 }
	categoryPaused(t, s, r)
	if v := categoryDo(t, s, Request{Action: "history"}); !v.Unattended || v.Folders == nil || v.Reason != "Mac activity check unavailable. Resume when available." {
		t.Fatal(v)
	}
}

func TestCategoryPublicationCannotUndoForgetOrNewerForeground(t *testing.T) {
	for _, edit := range []string{"forget", "refresh", "unrelated"} {
		t.Run(edit, func(t *testing.T) {
			s, b, r := categoryFixture(t)
			ctx := t.Context()
			run := categoryPaused(t, s, r)
			var err error
			run.Categories, run.update, err = s.reviewCategories(ctx, "me", run)
			if err != nil {
				t.Fatal(err)
			}
			d, err := homecategories.ReadFrom(ctx, s.db, b.Scope)
			if err != nil {
				t.Fatal(err)
			}
			switch edit {
			case "forget":
				delete(d.Away, b.Category)
			case "refresh":
				d.RememberLook(b, homecategories.Look{})
			case "unrelated":
				if err := d.AddCategories([]string{"Travel"}); err != nil {
					t.Fatal(err)
				}
			}
			if _, err = homecategories.SaveTo(ctx, s.db, b.Scope, d); err != nil {
				t.Fatal(err)
			}
			run.State = "complete"
			if err = s.transition(ctx, "me", &run); !errors.Is(err, ErrChanged) {
				t.Fatal(err)
			}
			run, err = s.load(ctx, "me")
			if err != nil {
				t.Fatal(err)
			}
			run.Categories, run.update, err = s.reviewCategories(ctx, "me", run)
			if err != nil {
				t.Fatal(err)
			}
			run.State = "complete"
			if err = s.transition(ctx, "me", &run); err != nil {
				t.Fatal(err)
			}
			current, err := homecategories.ReadFrom(ctx, s.db, b.Scope)
			if err != nil {
				t.Fatal(err)
			}
			if edit == "unrelated" {
				if !current.Confirmed("Travel") || len(current.VisibleLook(b.Category).Matches()) != 2 {
					t.Fatal(current)
				}
			} else if current.Looks[b.Category].Epoch != d.Looks[b.Category].Epoch || len(current.VisibleLook(b.Category).Matches()) != 0 {
				t.Fatal(current)
			}
		})
	}
}

func TestMixedCategoryStaleWorkerCannotClearStageOrSkip(t *testing.T) {
	s, _, r := categoryFixture(t)
	ctx := t.Context()
	sel := s.offer(ctx, "me", "documents").Selection
	r.Selected = []Selection{sel}
	categoryDo(t, s, r)
	<-s.worker.done
	old, err := s.load(ctx, "me")
	if err != nil {
		t.Fatal(err)
	}
	categoryDo(t, s, Request{Action: "resume", Revision: s.revision})
	<-s.worker.done
	current, err := s.load(ctx, "me")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.stage(ctx, "me", sel.Key, current, []filesearch.AwayFile{{Path: "new"}}); err != nil {
		t.Fatal(err)
	}
	if err := s.clearStage(ctx, "me", old); err != nil {
		t.Fatal(err)
	}
	if err := s.skip(ctx, "me", old, sel); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	var count int
	if err := s.db.QueryRow("SELECT count(*) FROM away_inventory WHERE owner='me' AND path='new'").Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	if err := s.db.QueryRow("SELECT count(*) FROM away_coverage WHERE owner='me'").Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
}

func TestCategoryForgetReleasesClaimWithSession(t *testing.T) {
	s, b, r := categoryFixture(t)
	old := categoryPaused(t, s, r)
	categoryDo(t, s, Request{Action: "forget", Revision: s.revision})
	ctx := t.Context()
	if err := old.checkSession(ctx, s.db, "me"); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	d, err := homecategories.ReadFrom(ctx, s.db, b.Scope)
	if err != nil || len(d.Away) != 0 {
		t.Fatal(d, err)
	}
	roots, _, err := b.Browse(ctx, homecategories.Location{})
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Queue(b, "assistant", roots, 2); err != nil {
		t.Fatal(err)
	}
}
