package workspacerun

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

const songsCheckTitle = "Check that Songs has a backup"

var noBackup = workspace.BackupEvidence{OwnFolder: true, Folder: "Songs"}

// bridgeWithRunner is bridgeAnswering with its runner kept, so a test can read
// the prompt or fail the run, and with the evidence every read returns.
func bridgeWithRunner(t *testing.T, wsStore workspace.Store, result string, evidence *workspace.BackupEvidence) (*MissionBridge, *stubOriAgentTaskRunner) {
	t.Helper()
	runner := &stubOriAgentTaskRunner{result: result}
	runStore := NewMemoryStore()
	executors := NewExecutorRegistry()
	executors.Register(ExecutorKindOriAgent, NewOriAgentExecutor(runner))
	service := NewService(runStore, NewProfileRegistry(), executors, NewLocalEnvironmentManager(t.TempDir()), NewValidator(), nil)
	bridge := NewMissionBridge(MissionBridgeConfig{RunStore: runStore, Service: service, WorkspaceStore: wsStore,
		OpportunityStore: workspace.NewOpportunityStore(wsStore)})
	bridge.SetBackupEvidenceReader(func(context.Context, string) (workspace.BackupEvidence, error) { return *evidence, nil })
	return bridge, runner
}

// backlogTitles is the workspace's Backlog in its own order.
func backlogTitles(t *testing.T, wsStore workspace.Store, id string) []string {
	t.Helper()
	items, err := workspace.NewBacklogService(wsStore).List(id, false)
	if err != nil {
		t.Fatal(err)
	}
	titles := []string{}
	for _, item := range items {
		titles = append(titles, item.Task.Description)
	}
	return titles
}

func backupChecks(ws *workspace.Workspace) []workspace.Task {
	var out []workspace.Task
	for _, task := range ws.Tasks {
		if workspace.IsBackupCheck(&task) {
			out = append(out, task)
		}
	}
	return out
}

func answerWithTasks(titles ...string) string {
	items := []string{}
	for _, title := range titles {
		items = append(items, fmt.Sprintf(`{"kind": "task", "title": %q, "why": "The manager's reason", "evidence": "e", "priority": "critical"}`, title))
	}
	return `{"items": [` + strings.Join(items, ",") + `]}`
}

// The check is Ori's, first, on top of the manager's five, whether the answer
// named a backup, left it out, could not be read or never came.
func TestMissionBridge_AddsTheBackupCheckFirstWhateverTheAnswer(t *testing.T) {
	five := []string{"One", "Two", "Three", "Four", "Five"}
	for name, c := range map[string]struct {
		result  string
		err     error
		others  int
		failing bool
	}{
		"left out":     {result: answerWithTasks(five...), others: 5},
		"named":        {result: answerWithTasks(append([]string{" check that songs has a backup. "}, five...)...), others: 5},
		"unreadable":   {result: "no json here", failing: true},
		"failed run":   {err: errors.New("model unavailable"), failing: true},
		"empty answer": {result: `{"items": []}`},
	} {
		t.Run(name, func(t *testing.T) {
			wsStore := workspace.NewInMemoryStore()
			ws := makeMissionWorkspace(t, wsStore)
			evidence := noBackup
			bridge, runner := bridgeWithRunner(t, wsStore, c.result, &evidence)
			runner.err = c.err
			if _, err := bridge.TriggerMissionRun(context.Background(), ws.ID, 2); (err != nil) != c.failing {
				t.Fatalf("run error = %v", err)
			}
			titles := backlogTitles(t, wsStore, ws.ID)
			if len(titles) != c.others+1 || titles[0] != songsCheckTitle {
				t.Fatalf("Backlog = %q", titles)
			}
			fresh, _ := wsStore.Get(ws.ID)
			checks := backupChecks(fresh)
			if len(checks) != 1 {
				t.Fatalf("checks = %d", len(checks))
			}
			check := checks[0]
			reason, _ := check.Context[workspace.MissionSuggestionContextKey].(map[string]any)
			if check.Priority != 1 || check.CanonicalState() != workspace.TicketStateBacklog ||
				reason["why"] != "A move is easy to undo once. A backup is what saves you after that." ||
				reason["evidence"] != "Songs has no backup Ori can see." || reason["first_step"] != "Check protection." {
				t.Fatalf("check = P%d, %#v", check.Priority, reason)
			}
			if fresh.WaitingSuggestions() != c.others+1 {
				t.Fatalf("waiting = %d", fresh.WaitingSuggestions())
			}
			if last := fresh.MissionRuns[len(fresh.MissionRuns)-1]; last.TasksCreated != c.others+1 {
				t.Fatalf("record counts %d tickets", last.TasksCreated)
			}
			prompt := runner.lastTask.Description
			if !strings.Contains(prompt, "- Songs has no backup Ori can see.\n  Ori's own ticket: \""+songsCheckTitle+"\".") {
				t.Fatalf("the prompt does not say what Ori adds:\n%s", prompt)
			}
		})
	}
}

// busyStore refuses the next writes, as when a ticket left Backlog in between.
type busyStore struct {
	workspace.Store
	refuse int
}

func (s *busyStore) Update(id string, change func(*workspace.Workspace) error) error {
	if s.refuse > 0 {
		s.refuse--
		return errors.New("the Backlog changed")
	}
	return s.Store.Update(id, change)
}

func TestMissionBridge_PlacesTheCheckFirstOnAnotherTry(t *testing.T) {
	store := &busyStore{Store: workspace.NewInMemoryStore()}
	ws := makeMissionWorkspace(t, store)
	evidence := noBackup
	bridge, _ := bridgeWithRunner(t, store, answerWithTasks("One", "Two"), &evidence)
	if _, err := bridge.TriggerMissionRun(context.Background(), ws.ID, 2); err != nil {
		t.Fatal(err)
	}
	fresh, _ := store.Get(ws.ID)
	var last string
	for _, task := range fresh.Tasks {
		if task.Description == "Two" {
			last = task.ID
		}
	}
	store.refuse = 2
	bridge.placeBacklogFirst(ws.ID, "run", last)
	if titles := backlogTitles(t, store, ws.ID); store.refuse != 0 || titles[0] != "Two" {
		t.Fatalf("Backlog = %q", titles)
	}
}

func TestMissionBridge_BackupCheckNeedsAFolderAndNoFreshBackup(t *testing.T) {
	for name, c := range map[string]struct {
		evidence workspace.BackupEvidence
		origin   string
		want     int
	}{
		"not covered":          {evidence: noBackup, want: 1},
		"overdue":              {evidence: workspace.BackupEvidence{OwnFolder: true, Folder: "Songs", Overdue: true}, want: 1},
		"unknown":              {evidence: workspace.BackupEvidence{OwnFolder: true, Folder: "Songs", Unknown: true}, want: 1},
		"scheduled":            {evidence: noBackup, origin: workspace.MissionOriginCadence, want: 1},
		"fresh":                {evidence: workspace.BackupEvidence{OwnFolder: true, Folder: "Songs", Fresh: true}},
		"no folder of its own": {},
		"a first look":         {evidence: noBackup, origin: workspace.MissionOriginHireFirstLook},
	} {
		t.Run(name, func(t *testing.T) {
			wsStore := workspace.NewInMemoryStore()
			ws := makeMissionWorkspace(t, wsStore)
			bridge, runner := bridgeWithRunner(t, wsStore, answerWithTasks("One"), &c.evidence)
			if _, err := bridge.TriggerMissionRunOpts(context.Background(), ws.ID, 2, workspace.MissionRunOptions{Origin: c.origin}); err != nil {
				t.Fatal(err)
			}
			fresh, _ := wsStore.Get(ws.ID)
			if got := len(backupChecks(fresh)); got != c.want || len(suggestedTickets(fresh)) != c.want+1 {
				t.Fatalf("checks = %d, want %d, of %d", got, c.want, len(suggestedTickets(fresh)))
			}
			if strings.Contains(runner.lastTask.Description, "## Preconditions") != (c.want == 1) {
				t.Fatal("the prompt and the ticket disagree")
			}
		})
	}
}

// Open is decided by the ticket's own mark in any open state, never its title;
// a deleted check is due again, and Done without settling is no longer open.
func TestMissionBridge_BackupCheckRepeatsOnlyWhenNoneIsOpen(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	ws := makeMissionWorkspace(t, wsStore)
	evidence := noBackup
	bridge, _ := bridgeWithRunner(t, wsStore, answerWithTasks("One"), &evidence)
	run := func(want int) []workspace.Task {
		t.Helper()
		if _, err := bridge.TriggerMissionRun(context.Background(), ws.ID, 2); err != nil {
			t.Fatal(err)
		}
		fresh, _ := wsStore.Get(ws.ID)
		checks := backupChecks(fresh)
		if len(checks) != want {
			t.Fatalf("checks = %d, want %d", len(checks), want)
		}
		return checks
	}
	first := run(1)[0]
	// Retitled, and moved on by a person: still the open check.
	tickets := workspace.NewTicketService(wsStore)
	title := "Sort out backups"
	if _, err := tickets.Update(ws.ID, first.ID, workspace.TicketUpdateInput{Title: &title}); err != nil {
		t.Fatal(err)
	}
	if _, err := tickets.Transition(ws.ID, first.ID, workspace.TicketTransitionInput{To: workspace.TicketStateReady}); err != nil {
		t.Fatal(err)
	}
	run(1)

	if err := wsStore.Update(ws.ID, func(w *workspace.Workspace) error { return w.DeleteTask(first.ID) }); err != nil {
		t.Fatal(err)
	}
	fresh, _ := wsStore.Get(ws.ID)
	if len(fresh.DismissedSuggestions) != 0 {
		t.Fatalf("deleting Ori's check was written to the ledger: %+v", fresh.DismissedSuggestions)
	}
	if again := run(1)[0]; again.ID == first.ID || again.Description != songsCheckTitle {
		t.Fatalf("the deleted check did not come back: %+v", again)
	}
	// A dismissed manager's ticket of the same title has no say either.
	if err := wsStore.Update(ws.ID, func(w *workspace.Workspace) error {
		return w.DeleteTask(backupChecks(w)[0].ID)
	}); err != nil {
		t.Fatal(err)
	}
	_ = wsStore.Update(ws.ID, func(w *workspace.Workspace) error {
		return w.AddTask(workspace.Task{ID: "imitation", WorkspaceID: ws.ID, Description: songsCheckTitle, SourceType: workspace.TicketSourceGoalSuggestion, Status: workspace.TaskStatusPending})
	})
	if err := wsStore.Update(ws.ID, func(w *workspace.Workspace) error { return w.DeleteTask("imitation") }); err != nil {
		t.Fatal(err)
	}
	fresh, _ = wsStore.Get(ws.ID)
	if len(fresh.DismissedSuggestions) != 1 {
		t.Fatal("the fixture did not dismiss the title")
	}
	run(1)
}

// The run ends minutes after its prompt was built: what is true then decides.
func TestMissionBridge_BackupCheckIsDecidedWhenTheRunEnds(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	ws := makeMissionWorkspace(t, wsStore)
	evidence := noBackup
	bridge, _ := bridgeWithRunner(t, wsStore, answerWithTasks("One"), &evidence)
	reads := 0
	bridge.SetBackupEvidenceReader(func(context.Context, string) (workspace.BackupEvidence, error) {
		reads++
		out := noBackup
		out.Fresh = reads > 1
		return out, nil
	})
	if _, err := bridge.TriggerMissionRun(context.Background(), ws.ID, 2); err != nil {
		t.Fatal(err)
	}
	fresh, _ := wsStore.Get(ws.ID)
	if reads != 2 || len(backupChecks(fresh)) != 0 {
		t.Fatalf("reads = %d, checks = %d", reads, len(backupChecks(fresh)))
	}
	// Not even able to tell whether there is a folder: no check, and the run is fine.
	bridge.SetBackupEvidenceReader(func(context.Context, string) (workspace.BackupEvidence, error) {
		return noBackup, errors.New("not ready")
	})
	if _, err := bridge.TriggerMissionRun(context.Background(), ws.ID, 3); err != nil {
		t.Fatal(err)
	}
	fresh, _ = wsStore.Get(ws.ID)
	if len(backupChecks(fresh)) != 0 {
		t.Fatal("a check was added without knowing the folder")
	}
}
