package personalassistant

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func reviewNextFixture(t *testing.T) (*TodayService, *workspace.Workspace, time.Time) {
	t.Helper()
	now := time.Date(2026, 3, 8, 6, 30, 0, 0, time.UTC) // 01:30 before New York springs forward
	store, hq := newTodayWorkspace(t, now)
	hq.Tasks = nil
	if err := store.Save(hq); err != nil {
		t.Fatal(err)
	}
	s := NewTodayService(nil, nil, store, stubTodayFollowUps{})
	s.SetReviewSources(&fakeHQReader{status: &personalhq.Status{Valid: true, WorkspaceID: hq.ID}}, &fakeBriefReader{config: &dailybrief.Config{WorkspaceID: hq.ID, Timezone: "America/New_York", Scope: dailybrief.ScopeSelected}}, nil)
	s.now = func() time.Time { return now }
	return s, hq, now
}

func TestReviewNextRanksBeforeCapsAndDoesNotTrustTitles(t *testing.T) {
	s, hq, now := reviewNextFixture(t)
	for i := range 100 {
		hq.Tasks = append(hq.Tasks, workspace.Task{ID: fmt.Sprint(i), Status: workspace.TaskStatusPending, Description: "raw arrival"})
	}
	overdueAt, today, tomorrow := now.Add(-4*time.Hour), now.Add(20*time.Hour), now.Add(22*time.Hour)
	hq.Tasks = append(hq.Tasks,
		workspace.Task{ID: "finished", Status: workspace.TaskStatusCompleted, DueDate: &today, Description: "Success"},
		workspace.Task{ID: "resumed", TicketState: workspace.TicketStateReview, Status: workspace.TaskStatusCompleted, Result: "Done", Description: "Answer received"},
		workspace.Task{ID: "r", TicketState: workspace.TicketStateReview, Description: "Review"},
		workspace.Task{ID: "failed", Status: workspace.TaskStatusFailed, Description: "Run"},
		workspace.Task{ID: "question", Status: workspace.TaskStatusWaitingForChoice, Description: "Renew"},
		workspace.Task{ID: "same", DueDate: &today, Description: "Renew"},
		workspace.Task{ID: "linked", DueDate: &tomorrow, Description: "Renew", SourceType: workspace.TicketSourceFollowUp, SourceID: "renew"})
	if err := s.workspaces.Save(hq); err != nil {
		t.Fatal(err)
	}
	later := now.Add(72 * time.Hour)
	items := []*followup.FollowUp{}
	for i := range 20 {
		items = append(items, &followup.FollowUp{ID: fmt.Sprint(i), UserID: "local", WorkspaceID: hq.ID, Status: followup.StatusActive, Title: "Later", DueAt: &later, UpdatedAt: now})
	}
	for _, id := range []string{"renew", "overdue", "candidate"} {
		item := &followup.FollowUp{ID: id, UserID: "local", WorkspaceID: hq.ID, Status: followup.StatusActive, Title: "Renew", DueAt: &tomorrow, UpdatedAt: now}
		if id == "overdue" {
			item.DueAt = &overdueAt
		}
		if id == "candidate" {
			item.Status = followup.StatusCandidate
		}
		items = append(items, item)
	}
	s.followUps = stubTodayFollowUps{items: items}
	got, err := s.Review(t.Context(), "local", hq.ID, false)
	if err != nil || got.Partial || len(got.Rows) != 6 {
		t.Fatalf("review=%+v err=%v", got, err)
	}
	for i, want := range []string{"overdue", "same", "renew", "question", "failed", "r"} {
		if d := got.Rows[i]; d.ID != want || d.Priority != i {
			t.Fatalf("%d: %+v", i, d)
		}
	}
}

func TestReviewNextSnoozeHidesBothLinksWithoutMutatingTicket(t *testing.T) {
	s, hq, now := reviewNextFixture(t)
	hq.Tasks = []workspace.Task{{ID: "a", Description: "A", DueDate: &now}, {ID: "b", Description: "B", SourceType: workspace.TicketSourceFollowUp, SourceID: "renew", DueDate: &now}}
	if err := s.workspaces.Save(hq); err != nil {
		t.Fatal(err)
	}
	item := &followup.FollowUp{ID: "renew", WorkspaceID: hq.ID, UserID: "local", Status: followup.StatusSnoozed, RelatedTask: &followup.TaskRef{WorkspaceID: hq.ID, TaskID: "a"}, DueAt: &now, Title: "Renew", UpdatedAt: now}
	s.followUps = stubTodayFollowUps{items: []*followup.FollowUp{item}}
	got, err := s.Review(t.Context(), "local", hq.ID, false)
	if err != nil || len(got.Rows) != 0 || len(got.Sleeping) != 1 {
		t.Fatalf("%+v %v", got, err)
	}
	item.Status = followup.StatusActive
	awake, err := s.Review(t.Context(), "local", hq.ID, false)
	if err != nil || len(awake.Rows) != 1 || awake.Rows[0].Key != got.Sleeping[0] || !awake.Rows[0].Snoozable {
		t.Fatalf("%+v %v", awake, err)
	}
}

func TestReviewNextRejectsWrongHQAndSignalsGaps(t *testing.T) {
	s, hq, _ := reviewNextFixture(t)
	if _, err := s.Review(t.Context(), "local", "project", false); !errors.Is(err, ErrReviewUnavailable) {
		t.Fatal(err)
	}
	other := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Private"})
	other.OwnerUserID = "elsewhere"
	other.Tasks = []workspace.Task{{ID: "private", Status: workspace.TaskStatusWaitingForChoice, Description: "secret"}}
	if err := s.workspaces.Save(other); err != nil {
		t.Fatal(err)
	}
	s.followUps = stubTodayFollowUps{err: errors.New("offline")}
	s.reviewFolders = func(_ context.Context, _ string, ws *workspace.Workspace, cleanup bool) ([]Decision, bool) {
		if ws.ID != hq.ID || cleanup {
			t.Fatalf("unexpected folder access %s %v", ws.ID, cleanup)
		}
		return nil, false
	}
	got, err := s.Review(t.Context(), "local", hq.ID, false)
	if err != nil || !got.Partial || len(got.Rows) != 0 {
		t.Fatalf("%+v %v", got, err)
	}
}
