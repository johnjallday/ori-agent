package awayreview

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/homecategories"
)

func finishCategory(t *testing.T, s *Service, run session) {
	t.Helper()
	ctx := t.Context()
	var err error
	run.Categories, run.update, err = s.reviewCategories(ctx, "me", run)
	if err != nil {
		t.Fatal(err)
	}
	run.State = "complete"
	if err = s.transition(ctx, "me", &run); err != nil {
		t.Fatal(err)
	}
}

func TestCategoryReportRechecksOnlyCurrentLook(t *testing.T) {
	s, b, r := categoryFixture(t)
	ctx := t.Context()
	run := categoryPaused(t, s, r)
	read := func(state string, count int) {
		t.Helper()
		v := categoryDo(t, s, Request{Action: "history", Review: run.ID})
		if len(v.CategoryResults) != 1 || v.CategoryResults[0].Status != state || v.CategoryResults[0].Findings != count || (v.CategoryResults[0].Revision != "") != (state == "partial" || state == "completed") {
			t.Fatal(v.CategoryResults)
		}
	}
	read("pending", 0)
	finishCategory(t, s, run)
	read("completed", 2)
	var archive string
	if err := s.db.QueryRow("SELECT categories FROM away_history WHERE run=?", run.ID).Scan(&archive); err != nil || archive == "" || strings.Contains(archive, b.Home) || strings.Contains(archive, "Music") {
		t.Fatal(archive, err)
	}
	categoryDo(t, s, Request{Action: "dismiss", Revision: s.revision})
	read("completed", 2)
	if err := os.Rename(filepath.Join(b.Home, "Revocable"), filepath.Join(b.Home, "hidden")); err != nil {
		t.Fatal(err)
	}
	read("partial", 1)
	if err := os.Rename(filepath.Join(b.Home, "hidden"), filepath.Join(b.Home, "Revocable")); err != nil {
		t.Fatal(err)
	}
	read("partial", 1)
	d, err := homecategories.ReadFrom(ctx, s.db, b.Scope)
	if err != nil {
		t.Fatal(err)
	}
	delete(d.Looks, b.Category)
	if _, err := homecategories.SaveTo(ctx, s.db, b.Scope, d); err != nil {
		t.Fatal(err)
	}
	if v := categoryDo(t, s, Request{Action: "report"}); len(v.CategoryResults) != 0 {
		t.Fatal(v)
	}
}

func TestCategoryReportCancelledSkippedAndEmpty(t *testing.T) {
	for _, state := range []string{"cancelled", "skipped", "completed"} {
		t.Run(state, func(t *testing.T) {
			s, b, r := categoryFixture(t)
			run := categoryPaused(t, s, r)
			if state == "cancelled" {
				categoryDo(t, s, Request{Action: "dismiss", Revision: s.revision})
			} else {
				for _, folder := range []string{"Shared/Songs", "Revocable"} {
					path := filepath.Join(b.Home, folder)
					if state == "skipped" {
						path = filepath.Join(b.Home, strings.Split(folder, "/")[0])
					} else {
						path = filepath.Join(path, "track.rpp")
					}
					if err := os.Rename(path, path+".old"); err != nil {
						t.Fatal(err)
					}
				}
				finishCategory(t, s, run)
			}
			v := categoryDo(t, s, Request{Action: "report"})
			if len(v.CategoryResults) != 1 || v.CategoryResults[0].Findings != 0 || v.CategoryResults[0].Status != state {
				t.Fatal(v)
			}
			s.host.Categories = nil
			if v := categoryDo(t, s, Request{Action: "report"}); len(v.CategoryResults) > 0 {
				t.Fatal(v)
			}
		})
	}
}

func TestMixedCategoryReviewRequiresCurrentManager(t *testing.T) {
	s, _, r := categoryFixture(t)
	ctx := t.Context()
	old := s.resolve
	selected := s.offer(ctx, "me", "documents").Selection
	r.Selected = []Selection{selected}
	s.resolve = func(context.Context, string, string) (Scope, error) { return Scope{}, filesearch.ErrLink }
	categoryReject(t, s, r)
	if got := categoryDo(t, s, Request{Action: "view"}); len(got.Tickets) != 1 {
		t.Fatal(got)
	}
	s.resolve = old
	categoryDo(t, s, r)
	<-s.worker.done
	s.resolve = func(context.Context, string, string) (Scope, error) { return Scope{}, filesearch.ErrLink }
	categoryDo(t, s, Request{Action: "resume", Revision: s.revision})
	<-s.worker.done
	run, err := s.load(ctx, "me")
	if err != nil {
		t.Fatal(err)
	}
	var problem string
	if err := s.db.QueryRow("SELECT problem FROM away_coverage WHERE owner='me' AND run=?", run.ID).Scan(&problem); err != nil || problem != revoked {
		t.Fatal(problem, err)
	}
	finishCategory(t, s, run)
	report := categoryDo(t, s, Request{Action: "history"})
	if len(report.CategoryResults) != 1 || report.CategoryResults[0].Findings != 2 || len(report.Folders) != 1 || report.Folders[0].Problem == "" {
		t.Fatal(report)
	}
}

func TestCategoryReportStopsCountingChangedEvidence(t *testing.T) {
	s, b, r := categoryFixture(t)
	finishCategory(t, s, categoryPaused(t, s, r))
	dir := filepath.Join(b.Home, "Shared", "Songs")
	if err := os.Rename(filepath.Join(dir, "track.rpp"), filepath.Join(dir, "renamed.txt")); err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(time.Minute)
	if err := os.Chtimes(dir, later, later); err != nil {
		t.Fatal(err)
	}
	v := categoryDo(t, s, Request{Action: "report"})
	if len(v.CategoryResults) != 1 || v.CategoryResults[0].Findings != 1 || v.CategoryResults[0].Status != "partial" {
		t.Fatal(v.CategoryResults)
	}
}
