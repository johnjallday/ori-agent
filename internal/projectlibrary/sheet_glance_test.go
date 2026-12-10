package projectlibrary

import (
	"context"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// changeHome edits the fixture Home's program state in place.
func (f *fillFixture) changeHome(t *testing.T, apply func(*workspace.AssistantProgramState)) {
	t.Helper()
	if err := f.file.Update(f.scope.HomeID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		apply(state)
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// A Base's page sees the standing Team and settings' line is drawn from, as a
// state and counts: songs waiting, a fill running, what it came to, and the
// rows a later scan adds.
func TestGlance_FollowsAFillFromWaitingToWhatItCameTo(t *testing.T) {
	f := newFillFixture(t, 3)
	if got := f.runner.Glance(f.scope); got != (FillGlance{State: GlanceWaiting, Rows: 3}) {
		t.Fatalf("before = %+v", got)
	}
	release, inside := make(chan struct{}), make(chan struct{})
	f.filler.during = func(call int, _ fillInput) {
		if call == 1 {
			close(inside)
			<-release
		}
	}
	f.filler.results["Row 001"] = []string{"unreadable"}
	f.chat.responses = []*llm.ChatResponse{fills(""), {Content: "done"}}
	if _, err := f.runner.Request(context.Background(), f.scope, FillAsk{StartedBy: FillByOwner, RequestKey: "page"}); err != nil {
		t.Fatal(err)
	}
	<-inside
	if got := f.runner.Glance(f.scope); got != (FillGlance{State: GlanceRunning, Rows: 3}) {
		t.Fatalf("while it runs = %+v", got)
	}
	close(release)
	if ended := <-f.ended; ended.State != FillCompleted {
		t.Fatalf("ended = %+v", ended)
	}
	// Two filled, one could not be read: nothing waits, and the counts add up.
	got := f.runner.Glance(f.scope)
	if got.State != GlanceNone || got.Rows != 0 || got.Reason != "" || got.Last == nil ||
		*got.Last != (FillGlanceLast{Rows: 3, Filled: 2, Unread: 1}) {
		t.Fatalf("after = %+v last %+v", got, got.Last)
	}
	// A song a later scan lists waits beside what the last fill came to.
	writeRow(t, f.tree, "Row new", time.Date(2026, time.September, 2, 10, 0, 0, 0, time.UTC))
	scanRoot(t, f.r, f.scope, f.root.ID, "second-scan")
	if got := f.runner.Glance(f.scope); got.State != GlanceWaiting || got.Rows != 1 || got.Last == nil || got.Last.Rows != 3 {
		t.Fatalf("a new song = %+v", got)
	}
}

// Switching the details off clears what a fill read; switched on again, the
// songs wait once more and that fill's result is not said beside them.
func TestFillStatus_ShowsOnlyTheCurrentConsentsFill(t *testing.T) {
	f := newFillFixture(t, 7)
	request := f.runs(t)
	if request.State != FillCompleted || request.Counts.Filled != 7 {
		t.Fatalf("receipt = %+v", request)
	}
	if got := f.runner.Glance(f.scope); got.Last == nil {
		t.Fatalf("after the fill = %+v", got)
	}
	if _, err := f.r.library.SetSongDetails(f.scope, false, false); err != nil {
		t.Fatal(err)
	}
	if status := f.runner.Status(f.scope); status != nil {
		t.Fatalf("details off = %+v", status)
	}
	if _, err := f.r.library.SetSongDetails(f.scope, true, true); err != nil {
		t.Fatal(err)
	}
	if status := f.runner.Status(f.scope); status == nil || *status != (FillStatus{Unfilled: 7}) {
		t.Fatalf("waiting = %+v", status)
	}
	if got := f.runner.Glance(f.scope); got.State != GlanceWaiting || got.Rows != 7 || got.Last != nil {
		t.Fatalf("switched off and on again = %+v last %+v", got, got.Last)
	}
	f.model = false
	if status := f.runner.Status(f.scope); status == nil || *status != (FillStatus{Unfilled: 7, Reason: FillNoModel}) {
		t.Fatalf("needs the owner = %+v", status)
	}
	if receipts := f.doc(t).FillRequests; len(receipts) != 1 || receipts[0].ID != request.ID || len(f.chat.requests) != 1 {
		t.Fatalf("toggling and reading changed fill history: %+v", receipts)
	}
	// The next fill is the last again.
	f.model = true
	if request := f.runs(t); request.State != FillCompleted {
		t.Fatalf("second receipt = %+v", request)
	}
	if got := f.runner.Glance(f.scope); got.State != GlanceNone || got.Last == nil || got.Last.Filled != 7 {
		t.Fatalf("after the second fill = %+v last %+v", got, got.Last)
	}
}

// A file read with nothing in it is counted apart from one that gave a value,
// so a page never calls it filled in.
func TestGlance_AnEmptyFileIsNeverCountedAsFilled(t *testing.T) {
	f := newFillFixture(t, 2)
	f.filler.results["Row 000"] = []string{"nothing"}
	request := f.runs(t)
	if request.State != FillCompleted || request.Counts.Empty != 1 {
		t.Fatalf("receipt = %+v", request)
	}
	if got := f.runner.Glance(f.scope).Last; got == nil || *got != (FillGlanceLast{Rows: 2, Filled: 1, Empty: 1}) {
		t.Fatalf("last = %+v", got)
	}
}

// Each needs-owner reason is passed on as its fixed code with the rows that
// wait. A request that stopped there did no work, so it is no last fill.
func TestGlance_NeedsTheOwnerIsACodeAndACount(t *testing.T) {
	for reason, set := range map[string]func(f *fillFixture){
		FillNoModel:          func(f *fillFixture) { f.model = false },
		FillNoAssistant:      func(f *fillFixture) { f.assistant = FillNoAssistant },
		FillAssistantMissing: func(f *fillFixture) { f.assistant = FillAssistantMissing },
		FillPluginUpdate:     func(f *fillFixture) { f.skill = "" },
	} {
		t.Run(reason, func(t *testing.T) {
			f := newFillFixture(t, 2)
			set(f)
			if got := f.runner.Glance(f.scope); got != (FillGlance{State: GlanceNeedsOwner, Rows: 2, Reason: reason}) {
				t.Fatalf("before asking = %+v", got)
			}
			if request := f.runs(t); request.State != FillNeedsOwner {
				t.Fatalf("receipt = %+v", request)
			}
			if got := f.runner.Glance(f.scope); got != (FillGlance{State: GlanceNeedsOwner, Rows: 2, Reason: reason}) {
				t.Fatalf("after asking = %+v", got)
			}
		})
	}
	// A package to update: no row can be counted until it is.
	f := newFillFixture(t, 2)
	f.sheet = nil
	if got := f.runner.Glance(f.scope); got != (FillGlance{State: GlanceNeedsOwner, Reason: FillPackageUpdate}) {
		t.Fatalf("package update = %+v", got)
	}
}

// A Base that was never asked is offered the rows a yes would fill. The Base's
// details switched off, a read-only Base, one nothing fills and one with no
// library yet are the same quiet state.
func TestGlance_NeverAskedIsAnOfferAndEveryQuietBaseLooksTheSame(t *testing.T) {
	f := newFillFixture(t, 3)
	f.changeHome(t, func(state *workspace.AssistantProgramState) { state.SongDetailsConsent = nil })
	if got := f.runner.Glance(f.scope); got != (FillGlance{State: GlanceOffer, Rows: 3}) {
		t.Fatalf("never asked = %+v", got)
	}
	// The lead's Not now is not an answer: the offer stands.
	f.changeHome(t, func(state *workspace.AssistantProgramState) {
		now := time.Now().UTC()
		state.SongDetailsOfferDismissedAt = &now
	})
	if got := f.runner.Glance(f.scope); got != (FillGlance{State: GlanceOffer, Rows: 3}) {
		t.Fatalf("after the lead's Not now = %+v", got)
	}
	quiet := FillGlance{State: GlanceNone}
	// Read-only, asked or not.
	f.changeHome(t, func(state *workspace.AssistantProgramState) { state.PluginAvailable = false })
	if got := f.runner.Glance(f.scope); got != quiet {
		t.Fatalf("read-only, never asked = %+v", got)
	}
	grantNames(t, f.file, f.scope)
	if got := f.runner.Glance(f.scope); got != quiet {
		t.Fatalf("read-only, asked = %+v", got)
	}
	f.changeHome(t, func(state *workspace.AssistantProgramState) { state.PluginAvailable = true })
	if got := f.runner.Glance(f.scope); got.State != GlanceWaiting {
		t.Fatalf("writable again = %+v", got)
	}
	// Switched off.
	f.changeHome(t, func(state *workspace.AssistantProgramState) {
		now := time.Now().UTC()
		state.SongDetailsConsent.RevokedAt = &now
	})
	if got := f.runner.Glance(f.scope); got != quiet {
		t.Fatalf("switched off = %+v", got)
	}
	// Nothing installed fills it.
	if _, err := f.r.library.SetSongDetails(f.scope, true, true); err != nil {
		t.Fatal(err)
	}
	if got := f.runner.Glance(f.scope); got.State != GlanceWaiting {
		t.Fatalf("switched on again = %+v", got)
	}
	f.install()
	if got := f.runner.Glance(f.scope); got != quiet {
		t.Fatalf("nothing fills it = %+v", got)
	}
	// No library yet, and no runner at all.
	f.changeHome(t, func(state *workspace.AssistantProgramState) { state.ProjectLibrary = nil })
	if got := f.runner.Glance(f.scope); got != quiet {
		t.Fatalf("no library = %+v", got)
	}
	if got := (*FillRunner)(nil).Glance(f.scope); got != quiet {
		t.Fatalf("no runner = %+v", got)
	}
}

// What an ended request came to: only a request that ran counts, and the
// counts always add up to its rows.
func TestGlanceLast_CountsOnlyARequestThatRan(t *testing.T) {
	for name, test := range map[string]struct {
		request FillRequest
		want    *FillGlanceLast
	}{
		"completed": {FillRequest{State: FillCompleted, Rows: 5, Counts: FillCounts{Filled: 4, Empty: 1, Failed: 1}},
			&FillGlanceLast{Rows: 5, Filled: 3, Empty: 1, Unread: 1}},
		"stopped": {FillRequest{State: FillStopped, Rows: 5, Counts: FillCounts{Filled: 2, Left: 3}},
			&FillGlanceLast{Rows: 5, Filled: 2, Unread: 3}},
		"cancelled":        {FillRequest{State: FillCanceled, Rows: 2}, &FillGlanceLast{Rows: 2, Unread: 2}},
		"needed the owner": {FillRequest{State: FillNeedsOwner, Rows: 5, Counts: FillCounts{Left: 5}}, nil},
		"working":          {FillRequest{State: FillWorking, Rows: 5}, nil},
		"no rows":          {FillRequest{State: FillCompleted}, nil},
		"counts past the rows": {FillRequest{State: FillCompleted, Rows: 2, Counts: FillCounts{Filled: 9, Empty: 9}},
			&FillGlanceLast{Rows: 2, Empty: 2}},
	} {
		got := glanceLast(test.request)
		if (got == nil) != (test.want == nil) || (got != nil && *got != *test.want) {
			t.Errorf("%s: %+v, want %+v", name, got, test.want)
		}
	}
}
