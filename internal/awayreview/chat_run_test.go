package awayreview

import (
	"context"
	"testing"
)

func chatStart(t *testing.T, s *Service, r ChatRequest) ChatRequest {
	t.Helper()
	v := chatDo(t, s, r)
	r.Action = "start"
	r.Approval = v.Approval
	r.Criteria = &Criteria{Types: []string{"contract"}}
	r.Selected = []Selection{v.View.Folders[0].Selection}
	return r
}

func TestChatScanStartChecksLiveScopeAndConsumesOffer(t *testing.T) {
	s, scope := fixture(t)
	actor := managerChat(t, s, scope)
	r := proposeScan(t, s, actor)
	start := chatStart(t, s, r)
	other := *scope
	other.Workspace = "another"
	s.resolve = func(_ context.Context, _, key string) (Scope, error) {
		if key == "documents" {
			return *scope, nil
		}
		return other, nil
	}
	start.Selected = []Selection{s.offer(t.Context(), "me", "downloads").Selection}
	rejectChat(t, s, start)
	start = chatStart(t, s, r)
	scope.Instance = "new"
	rejectChat(t, s, start)
	scope.Instance = actor.Instance
	rejectChat(t, s, start)
	start = chatStart(t, s, r)
	scope.Root.Exclude = []string{"sensitive"}
	rejectChat(t, s, start)
	scope.Root.Exclude = nil
	start = chatStart(t, s, r)
	if _, err := s.db.Exec(`UPDATE sessions SET agent_name='another'`); err != nil {
		t.Fatal(err)
	}
	rejectChat(t, s, start)
	if s.worker != nil {
		t.Fatal("rejected start reached worker")
	}
}

func TestChatScanSingleStartAndExactInterruptedReport(t *testing.T) {
	s, scope := fixture(t)
	r := proposeScan(t, s, managerChat(t, s, scope))
	start := chatStart(t, s, r)
	ack := chatDo(t, s, start).View
	if !ack.Scan || ack.Review == "" || ack.Folders[0].Contents {
		t.Fatal(ack)
	}
	rejectChat(t, s, start)
	rejectChat(t, s, r)
	scanDo(t, s, Request{Action: "scan-stop", Revision: ack.Revision, Review: ack.Review})
	if err := s.save(t.Context(), "me", session{ID: "scan-newer", State: "complete", Selected: start.Selected}); err != nil {
		t.Fatal(err)
	}
	r.Action = "report"
	v := chatDo(t, s, r)
	if v.View.Review != ack.Review || !v.View.References.Incomplete || v.View.Matches == nil || len(v.View.Matches.Items) != 0 || len(v.View.History) > 0 {
		t.Fatal(v)
	}
	rejectChat(t, s, start)
}

func TestChatScanRefusesPausedReviewAndStaleOptions(t *testing.T) {
	s, scope := fixture(t)
	r := proposeScan(t, s, managerChat(t, s, scope))
	stale := chatStart(t, s, r)
	fresh := chatStart(t, s, r)
	rejectChat(t, s, stale)
	if err := s.save(t.Context(), "me", session{ID: "away", State: "paused", Selected: fresh.Selected}); err != nil {
		t.Fatal(err)
	}
	rejectChat(t, s, fresh)
	if v := chatDo(t, s, r); v.Approval != "" || v.View.State != "paused" {
		t.Fatal(v)
	}
	if saved, err := s.load(t.Context(), "me"); err != nil || saved.ID != "away" {
		t.Fatal(saved, err)
	}
}
