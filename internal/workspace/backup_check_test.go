package workspace

import (
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"
)

var songsNotCovered = BackupEvidence{OwnFolder: true, Folder: "Songs"}

func songsCovered() BackupEvidence {
	completed := time.Date(2026, 12, 20, 12, 0, 0, 0, time.Local)
	observed := completed.Add(20 * time.Hour)
	return BackupEvidence{OwnFolder: true, Folder: "Songs", Fresh: true, ProviderLabel: "Time Machine",
		CompletedAt: &completed, ObservedAt: &observed}
}

type checkFixture struct {
	t       *testing.T
	store   Store
	tickets *TicketService
	id      string
}

func newCheckFixture(t *testing.T) *checkFixture {
	t.Helper()
	store := NewInMemoryStore()
	ws := NewWorkspace(CreateWorkspaceParams{Name: "Music"})
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	return &checkFixture{t: t, store: store, tickets: NewTicketService(store), id: ws.ID}
}

func (f *checkFixture) workspace() *Workspace {
	f.t.Helper()
	ws, err := f.store.Get(f.id)
	if err != nil {
		f.t.Fatal(err)
	}
	return ws
}

func (f *checkFixture) add() *Task {
	f.t.Helper()
	task, err := NewBacklogService(f.store).AddBackupCheck(f.id, "run-1", songsNotCovered, time.Now())
	if err != nil || task == nil {
		f.t.Fatalf("AddBackupCheck = %v, %v", task, err)
	}
	return task
}

func (f *checkFixture) due(evidence BackupEvidence) string {
	f.t.Helper()
	precondition, due := f.workspace().BackupCheckDue(evidence)
	if !due {
		return ""
	}
	return precondition.SuggestedTitle
}

func (f *checkFixture) move(id string, to TicketState, person bool) *Ticket {
	f.t.Helper()
	ticket, err := f.tickets.Transition(f.id, id, TicketTransitionInput{To: to, Actor: TicketActorUser, Person: person})
	if err != nil {
		f.t.Fatal(err)
	}
	return ticket
}

// A person's word, and a person's Cancel, stop the check for good: the ticket
// says how, its history keeps it, and the memory outlives the ticket.
func TestBackupCheck_WordAndCancelStopItForGood(t *testing.T) {
	for name, c := range map[string]struct {
		settle   func(f *checkFixture, id string) *Ticket
		state    TicketState
		sentence string
	}{
		"own word": {settle: func(f *checkFixture, id string) *Ticket {
			ticket, err := f.tickets.SettleBackupCheck(f.id, id, BackupCheckSettleInput{How: BackupSettledOwnWord})
			if err != nil {
				f.t.Fatal(err)
			}
			return ticket
		}, state: TicketStateDone, sentence: "You said you back Songs up yourself. Ori has not seen that backup."},
		"cancel": {settle: func(f *checkFixture, id string) *Ticket { return f.move(id, TicketStateCancelled, true) },
			state: TicketStateCancelled, sentence: "You chose to go on without a backup."},
	} {
		t.Run(name, func(t *testing.T) {
			f := newCheckFixture(t)
			check := f.add()
			ticket := c.settle(f, check.ID)
			if ticket.State != c.state || ticket.BackupCheckSettled == nil || ticket.BackupCheckSettled.Sentence != c.sentence {
				t.Fatalf("ticket = %s, %+v", ticket.State, ticket.BackupCheckSettled)
			}
			if last := ticket.StateHistory[len(ticket.StateHistory)-1]; last.Reason != c.sentence || last.From != TicketStateBacklog || last.To != c.state {
				t.Fatalf("history = %+v", last)
			}
			covered := songsCovered()
			covered.Fresh = false
			if f.due(songsNotCovered) != "" || f.due(covered) != "" || f.workspace().BackupCheckNeeded(songsNotCovered) {
				t.Fatal("a settled check is due again")
			}
			if err := f.store.Update(f.id, func(ws *Workspace) error { return ws.DeleteTask(check.ID) }); err != nil {
				t.Fatal(err)
			}
			if f.due(songsNotCovered) != "" {
				t.Fatal("the workspace forgot with its ticket")
			}
		})
	}
}

// Only a person settles: an agent's, a run's or the scheduler's cancel leaves the
// check due, as does an ordinary Done.
func TestBackupCheck_NobodyElseSettles(t *testing.T) {
	f := newCheckFixture(t)
	if ticket := f.move(f.add().ID, TicketStateCancelled, false); ticket.BackupCheckSettled != nil {
		t.Fatalf("settled = %+v", ticket.BackupCheckSettled)
	}
	if f.workspace().BackupCheck != nil || f.due(songsNotCovered) != "Check that Songs has a backup" {
		t.Fatal("a cancel by nobody in particular settled the check")
	}
	check := f.add()
	for _, to := range []TicketState{TicketStateReady, TicketStateInProgress, TicketStateReview, TicketStateDone} {
		f.move(check.ID, to, true)
	}
	if f.due(songsNotCovered) == "" {
		t.Fatal("an ordinary Done settled the check")
	}
}

func TestBackupCheck_ReopeningClearsIt(t *testing.T) {
	f := newCheckFixture(t)
	check := f.add()
	f.move(check.ID, TicketStateCancelled, true)
	reopened := f.move(check.ID, TicketStateReady, true)
	if reopened.BackupCheckSettled != nil || f.workspace().BackupCheck != nil || !f.workspace().BackupCheckNeeded(songsNotCovered) {
		t.Fatal("reopening kept the settlement")
	}
	if f.due(songsNotCovered) != "" {
		t.Fatal("a reopened check is open, so none is due")
	}
	// It settles again from Ready, the other way.
	if ticket, err := f.tickets.SettleBackupCheck(f.id, check.ID, BackupCheckSettleInput{How: BackupSettledOwnWord}); err != nil || ticket.State != TicketStateDone {
		t.Fatalf("settle from Ready = %v, %v", ticket, err)
	}
}

// A backup Ori saw speaks while it is fresh. After that a new ticket asks again,
// under its own title, and can settle and return in turn.
func TestBackupCheck_ABackupOriSawIsAskedAboutAgain(t *testing.T) {
	f := newCheckFixture(t)
	covered := songsCovered()
	for round, title := range []string{"Check that Songs has a backup", "Check that Songs still has a backup", "Check that Songs still has a backup"} {
		if got := f.due(songsNotCovered); got != title {
			t.Fatalf("round %d title = %q", round, got)
		}
		check := f.add()
		if check.Description != title {
			t.Fatalf("round %d ticket = %q", round, check.Description)
		}
		ticket, err := f.tickets.SettleBackupCheck(f.id, check.ID, BackupCheckSettleInput{How: BackupSettledObserved, Evidence: covered})
		if err != nil {
			t.Fatal(err)
		}
		settled := f.workspace().BackupCheck
		if ticket.State != TicketStateDone || ticket.BackupCheckSettled.Sentence != "Ori saw a Time Machine backup that finished on Dec 20, 2026." ||
			settled == nil || settled.ObservedAt == nil || !settled.ObservedAt.Equal(*covered.ObservedAt) {
			t.Fatalf("settled = %+v on %+v", settled, ticket.BackupCheckSettled)
		}
		if f.due(covered) != "" {
			t.Fatal("due while the backup is fresh")
		}
	}
	for i := range f.workspace().Tasks {
		if task := f.workspace().Tasks[i]; ticketBackupSettlement(&task) == nil {
			t.Fatalf("an earlier check lost how it was settled: %s", task.Description)
		}
	}
}

func TestBackupCheck_SettleRefusals(t *testing.T) {
	f := newCheckFixture(t)
	check := f.add()
	settle := func(id, how string, evidence BackupEvidence, version int64) error {
		_, err := f.tickets.SettleBackupCheck(f.id, id, BackupCheckSettleInput{How: how, Evidence: evidence, IfVersion: version})
		return err
	}
	other, err := f.tickets.Create(TicketCreateInput{WorkspaceID: f.id, State: TicketStateBacklog, Title: "Check that Songs has a backup", Source: TicketSourceGoalSuggestion})
	if err != nil {
		t.Fatal(err)
	}
	if err := settle(other.ID, BackupSettledOwnWord, BackupEvidence{}, 0); !errors.Is(err, ErrNotBackupCheck) {
		t.Fatalf("another ticket: %v", err)
	}
	undated := songsCovered()
	undated.ObservedAt = nil
	for name, evidence := range map[string]BackupEvidence{"not covered": songsNotCovered, "no folder": {}, "undated": undated} {
		if err := settle(check.ID, BackupSettledObserved, evidence, 0); !errors.Is(err, ErrNoFreshBackup) {
			t.Fatalf("%s: %v", name, err)
		}
	}
	if err := settle(check.ID, BackupSettledWithout, BackupEvidence{}, 0); err == nil {
		t.Fatal("going on without is the ordinary Cancel, not this action")
	}
	if err := settle(check.ID, BackupSettledOwnWord, BackupEvidence{}, check.TicketVersion+7); !errors.Is(err, ErrTicketVersionConflict) {
		t.Fatalf("stale version: %v", err)
	}
	ws := f.workspace()
	if ws.BackupCheck != nil || ws.Tasks[ws.findTaskIdxLocked(check.ID)].CanonicalState() != TicketStateBacklog {
		t.Fatal("a refusal changed something")
	}
	if err := settle(check.ID, BackupSettledOwnWord, BackupEvidence{}, check.TicketVersion); err != nil {
		t.Fatal(err)
	}
	// The second press of the same button is the same answer, once in the history;
	// another button after it is a conflict.
	before := len(f.workspace().Tasks[0].StateHistory)
	if err := settle(check.ID, BackupSettledOwnWord, BackupEvidence{}, check.TicketVersion); err != nil {
		t.Fatalf("second press: %v", err)
	}
	if err := settle(check.ID, BackupSettledObserved, songsCovered(), 0); !errors.Is(err, ErrTicketVersionConflict) {
		t.Fatalf("another answer: %v", err)
	}
	if after := len(f.workspace().Tasks[0].StateHistory); after != before {
		t.Fatalf("history grew from %d to %d", before, after)
	}
}

// Not useful is turning the check down: going on without, not a title in the
// dismissed ledger.
func TestBackupCheck_NotUsefulIsGoingOnWithout(t *testing.T) {
	f := newCheckFixture(t)
	check := f.add()
	if err := f.store.Update(f.id, func(ws *Workspace) error { return ws.DismissSuggestion(check.ID, "no thanks") }); err != nil {
		t.Fatal(err)
	}
	ws := f.workspace()
	if ws.BackupCheck == nil || ws.BackupCheck.How != BackupSettledWithout || len(ws.DismissedSuggestions) != 0 || len(ws.Tasks) != 0 {
		t.Fatalf("settled = %+v, ledger = %+v", ws.BackupCheck, ws.DismissedSuggestions)
	}
}

func TestBackupCheck_NoAgentRunsIt(t *testing.T) {
	f := newCheckFixture(t)
	check := f.add()
	if _, err := f.tickets.PrepareStart(f.id, check.ID, TicketStartInput{Assignee: "Manager"}); err == nil {
		t.Fatal("Start this was allowed")
	}
	f.move(check.ID, TicketStateReady, true)
	ws := f.workspace()
	if err := RequireTaskNotBacklog(&ws.Tasks[0], "execute"); !errors.Is(err, ErrBacklogTaskNotRunnable) {
		t.Fatalf("a Ready check may run: %v", err)
	}
}

// Even an old record left assigned to an agent is not picked up by the poll.
func TestBackupCheck_TheExecutorLeavesItAlone(t *testing.T) {
	f := newCheckFixture(t)
	check := f.add()
	if err := f.store.Update(f.id, func(ws *Workspace) error {
		ws.Status = StatusActive
		mine := ws.Tasks[ws.findTaskIdxLocked(check.ID)]
		mine.TicketState, mine.Status, mine.To, mine.AwaitingExecutionIntent = TicketStateReady, TaskStatusAssigned, "agent-a", false
		ordinary := mine
		ordinary.ID, ordinary.Context = "ordinary", nil
		ws.Tasks = []Task{mine, ordinary}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	release := make(chan struct{})
	te := NewTaskExecutor(f.store, &fakeTaskHandler{block: release}, ExecutorConfig{PollInterval: time.Hour, MaxConcurrent: 4})
	te.cycle = len(bootAdmissionRamp)
	t.Cleanup(func() { close(release); te.Stop() })
	te.checkAndExecuteTasks()
	if running := te.GetRunningTasks(); len(running) != 1 || running[0] != "ordinary" {
		t.Fatalf("running = %v, want only the ordinary ticket", running)
	}
}

// An older check reopened, and settled again by a seen backup, does not undo a
// person's word given on a later one.
func TestBackupCheck_AnOlderCheckLeavesALaterWord(t *testing.T) {
	f := newCheckFixture(t)
	settle := func(id, how string) {
		t.Helper()
		if _, err := f.tickets.SettleBackupCheck(f.id, id, BackupCheckSettleInput{How: how, Evidence: songsCovered()}); err != nil {
			t.Fatal(err)
		}
	}
	older := f.add()
	settle(older.ID, BackupSettledObserved)
	later := f.add()
	settle(later.ID, BackupSettledOwnWord)
	f.move(older.ID, TicketStateReady, true)
	if f.workspace().BackupCheckNeeded(songsNotCovered) {
		t.Fatal("reopening the older check forgot the later word")
	}
	settle(older.ID, BackupSettledObserved)
	if ws := f.workspace(); ws.BackupCheckNeeded(songsNotCovered) || ws.BackupCheck.TicketID != later.ID {
		t.Fatalf("a seen backup replaced the word: %+v", ws.BackupCheck)
	}
	f.move(later.ID, TicketStateReady, true)
	if !f.workspace().BackupCheckNeeded(songsNotCovered) {
		t.Fatal("reopening the later check kept its word")
	}
}

// Two runs that end together leave one check.
func TestBackupCheck_TwoRunsAddOne(t *testing.T) {
	f := newCheckFixture(t)
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := NewBacklogService(f.store).AddBackupCheck(f.id, "run", songsNotCovered, time.Now()); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if got := len(f.workspace().Tasks); got != 1 {
		t.Fatalf("checks = %d", got)
	}
}

func TestBackupCheck_SettlementSurvivesJSON(t *testing.T) {
	f := newCheckFixture(t)
	check := f.add()
	if _, err := f.tickets.SettleBackupCheck(f.id, check.ID, BackupCheckSettleInput{How: BackupSettledObserved, Evidence: songsCovered()}); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(f.workspace())
	if err != nil {
		t.Fatal(err)
	}
	var back Workspace
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	if back.BackupCheck == nil || back.BackupCheck.How != BackupSettledObserved || ticketBackupSettlement(&back.Tasks[0]) == nil {
		t.Fatalf("after a reload: %+v", back.BackupCheck)
	}
}
