package workspace

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"
)

// heldEvidence is a reader a test can change between requests. It counts its
// reads and remembers whom it was asked about.
type heldEvidence struct {
	evidence BackupEvidence
	err      error
	asked    []string
}

func (e *heldEvidence) read(_ context.Context, workspaceID string) (BackupEvidence, error) {
	e.asked = append(e.asked, workspaceID)
	return e.evidence, e.err
}

var (
	originalNotCovered = BackupEvidence{OwnFolder: true, Folder: "Original", Sentence: "Not in any backup Ori observes"}
	originalOverdue    = BackupEvidence{OwnFolder: true, Folder: "Original", Overdue: true,
		Sentence: "The Time Machine backup in Backups is overdue, last completed 41 d ago"}
	originalFresh = BackupEvidence{OwnFolder: true, Folder: "Original", Fresh: true,
		Sentence: "Protected by Time Machine in Backups, last completed backup 2 h ago"}
)

// newHeldMove is one move ticket for two folders, with a reader that sees no
// backup.
func newHeldMove(t *testing.T) (*ticketMove, *heldEvidence) {
	t.Helper()
	requireMacMove(t)
	f := newTicketMoveFixture(t, MoveGroup{"New", []string{"A", "B"}})
	f.folders(t, "A", "B")
	evidence := &heldEvidence{evidence: originalNotCovered}
	f.h.SetBackupEvidenceReader(evidence.read)
	return f, evidence
}

func (f *ticketMove) addCheck(t *testing.T) *Task {
	t.Helper()
	check, err := NewBacklogService(f.store).AddBackupCheck(f.id, "run", originalNotCovered, time.Now())
	if err != nil || check == nil {
		t.Fatalf("AddBackupCheck = %v, %v", check, err)
	}
	return check
}

// refused presses and wants the hold's own refusal, with nothing changed on disk,
// in the folder's last move or on the ticket.
func (f *ticketMove) refused(t *testing.T, token string, says ...string) {
	t.Helper()
	before := f.read(t)
	out, answer := f.press(t, token)
	if out.Code != http.StatusConflict || answer["code"] != "move_held" {
		t.Fatalf("press: %d %s", out.Code, out.Body.String())
	}
	for _, want := range append(says, "Nothing was moved.") {
		if message, _ := answer["message"].(string); !strings.Contains(message, want) {
			t.Fatalf("message = %q, want %q", message, want)
		}
	}
	f.wants(t, []string{"A", "B"}, "New")
	if _, ok := f.record(t); ok {
		t.Fatal("a refused press left a move record")
	}
	after := f.read(t)
	if after.Version != before.Version || after.State != before.State || after.Move.Note != "" || len(after.StateHistory) != len(before.StateHistory) {
		t.Fatalf("a refused press changed the ticket: %+v", after)
	}
}

func holdOf(view map[string]any) map[string]any {
	hold, _ := view["hold"].(map[string]any)
	return hold
}

// The press is refused while the rule says the check is needed. The review
// still opens, says so, and is good once a person has given their word.
func TestMoveHold_PressIsRefusedUntilTheCheckIsSettled(t *testing.T) {
	f, evidence := newHeldMove(t)
	check := f.addCheck(t)

	token, view := f.review(t)
	hold := holdOf(view)
	named, _ := hold["check"].(map[string]any)
	if token == "" || view["runnable"] != true || view["total"] != "2 folders" || hold["held"] != true ||
		hold["sentence"] != "Not in any backup Ori observes." || named["id"] != check.ID ||
		named["number"] != FormatTicketNumber(check.TicketNumber) || named["workspace_id"] != f.id {
		t.Fatalf("view = %v", view)
	}
	f.refused(t, token, "Not in any backup Ori observes.", "Settle ticket "+FormatTicketNumber(check.TicketNumber)+" first.")

	// A read that fails is no fresh backup.
	evidence.err = errors.New("the vault is locked")
	if _, view := f.review(t); holdOf(view)["sentence"] != "Ori cannot tell whether this folder has a backup." || holdOf(view)["unread"] != true {
		t.Fatalf("view = %v", view)
	}
	f.refused(t, token, "Ori cannot tell")

	// Your word needs no read and stands whatever a read says.
	if _, err := f.h.ticketService().SettleBackupCheck(f.id, check.ID, BackupCheckSettleInput{How: BackupSettledOwnWord}); err != nil {
		t.Fatal(err)
	}
	reads := len(evidence.asked)
	if _, view := f.review(t); view["hold"] != nil {
		t.Fatalf("view = %v", view)
	}
	out, answer := f.press(t, token)
	if out.Code != http.StatusOK || answer["moved"] != float64(2) || f.read(t).State != TicketStateReview {
		t.Fatalf("press: %d %s", out.Code, out.Body.String())
	}
	if len(evidence.asked) != reads {
		t.Fatalf("evidence was read %d more times after a person's word", len(evidence.asked)-reads)
	}
	f.wants(t, []string{"New/A", "New/B"}, "A", "B")
}

// A fresh backup Ori sees lets the move go with no press on the check; when it
// turns overdue the folder is held again, with no check open to lead to. Going
// on without one then stands whatever the evidence says.
func TestMoveHold_FollowsTheEvidenceUntilAPersonSettlesIt(t *testing.T) {
	f, evidence := newHeldMove(t)
	check := f.addCheck(t)
	evidence.evidence = originalFresh
	free, view := f.review(t)
	if view["hold"] != nil {
		t.Fatalf("an open check that reads covered held the move: %v", view)
	}

	// A review opened while the folder was free carries nothing to a later press.
	evidence.evidence = originalOverdue
	f.refused(t, free, "is overdue, last completed 41 d ago.", "Settle ticket")

	// Marked done on the backup Ori saw, which is overdue now: held, no number.
	evidence.evidence = originalFresh
	seen := originalFresh
	now := time.Now()
	seen.ObservedAt = &now
	if _, err := f.h.ticketService().SettleBackupCheck(f.id, check.ID, BackupCheckSettleInput{How: BackupSettledObserved, Evidence: seen}); err != nil {
		t.Fatal(err)
	}
	evidence.evidence = originalOverdue
	_, view = f.review(t)
	if hold := holdOf(view); hold["held"] != true || hold["check"] != nil {
		t.Fatalf("view = %v", view)
	}
	f.refused(t, free, "Ori will not move anything until it sees a fresh backup.")

	// The next check, cancelled by a person: going on without a backup.
	again := f.addCheck(t)
	if _, err := f.h.ticketService().Transition(f.id, again.ID, TicketTransitionInput{To: TicketStateCancelled, Actor: TicketActorUser, Person: true}); err != nil {
		t.Fatal(err)
	}
	if out, answer := f.press(t, free); out.Code != http.StatusOK || answer["moved"] != float64(2) {
		t.Fatalf("press: %d %s", out.Code, out.Body.String())
	}
}

// Only the press is held: the first answer of a move that ran, and its Undo,
// work while the folder is held again.
func TestMoveHold_HoldsNothingButThePress(t *testing.T) {
	f, evidence := newHeldMove(t)
	evidence.evidence = originalFresh
	token, _ := f.review(t)
	out, answer := f.press(t, token)
	if out.Code != http.StatusOK || answer["moved"] != float64(2) {
		t.Fatalf("press: %d %s", out.Code, out.Body.String())
	}
	evidence.evidence = originalNotCovered
	if out, replay := f.press(t, token); out.Code != http.StatusOK || replay["move_id"] != answer["move_id"] {
		t.Fatalf("a second press: %d %s", out.Code, out.Body.String())
	}
	if _, view := f.request(t, "GET", "", "", nil); view["hold"] != nil {
		t.Fatalf("a ticket that moved reads as held: %v", view)
	}
	if out, undone := f.undo(t, answer["move_id"]); out.Code != http.StatusOK || undone["back"] != float64(2) {
		t.Fatalf("undo: %d %s", out.Code, out.Body.String())
	}
	f.wants(t, []string{"A", "B"}, "New")
	// Back in Backlog and not moved: held like any other.
	if _, view := f.review(t); holdOf(view)["held"] != true {
		t.Fatalf("view = %v", view)
	}
}

// A move that cannot run for its own reason says that reason, not the hold, and a
// workspace with no folder of its own in the evidence holds nothing.
func TestMoveHold_IsNotAMoveOriCannotRun(t *testing.T) {
	f, evidence := newHeldMove(t)
	f.ticket = f.addTicket(t, &MissionMove{Cannot: "It sends “A” to two folders."})
	_, view := f.request(t, "GET", "", "", nil)
	if view["hold"] != nil || view["reason"] != "It sends “A” to two folders." {
		t.Fatalf("view = %v", view)
	}
	if len(evidence.asked) != 0 {
		t.Fatal("evidence was read for a move Ori cannot run")
	}
	out, _ := f.press(t, "any")
	if out.Code != http.StatusConflict || strings.Contains(out.Body.String(), "move_held") {
		t.Fatalf("press: %d %s", out.Code, out.Body.String())
	}

	f.ticket = f.addTicket(t, &MissionMove{Groups: []MoveGroup{{"New", []string{"A"}}}})
	evidence.evidence = BackupEvidence{}
	if _, view := f.review(t); view["hold"] != nil {
		t.Fatalf("view = %v", view)
	}
}

// On a Base the hold is the Base's: its check and its settlement, never those of
// the station whose folder the move is in.
func TestMoveHold_AsksForTheWorkspaceThatHoldsTheTicket(t *testing.T) {
	requireMacMove(t)
	t.Setenv("HOME", t.TempDir())
	store, root := baseFixture(t)
	h := NewHTTPHandler(store, nil, nil)
	h.linkedDesktop, h.typedFolderPaths, h.linkedMoves = true, testLinkedPathChecker{}, NewLinkedMoveStore(t.TempDir())
	evidence := &heldEvidence{evidence: BackupEvidence{OwnFolder: true, Folder: "Songs", Sentence: "Not in any backup Ori observes"}}
	h.SetBackupEvidenceReader(evidence.read)
	f := &ticketMove{linkedOpenFixture: &linkedOpenFixture{h: h, store: store, id: "home", root: root}}
	f.ticket = f.addTicket(t, &MissionMove{Groups: []MoveGroup{{"Done", []string{"Song A"}}}})
	token, view := f.review(t)
	if folder, _ := view["folder"].(map[string]any); folder["workspace_id"] != "station" || holdOf(view)["held"] != true {
		t.Fatalf("view = %v", view)
	}
	if out, answer := f.press(t, token); out.Code != http.StatusConflict || answer["code"] != "move_held" {
		t.Fatalf("press: %d %s", out.Code, out.Body.String())
	}
	for _, id := range evidence.asked {
		if id != "home" {
			t.Fatalf("evidence was asked for %q", id)
		}
	}
	// The station's own word settles nothing for the Base.
	if err := store.Update("station", func(ws *Workspace) error {
		ws.BackupCheck = &BackupCheckSettlement{How: BackupSettledOwnWord, SettledAt: time.Now()}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if out, _ := f.press(t, token); out.Code != http.StatusConflict {
		t.Fatalf("press: %d %s", out.Code, out.Body.String())
	}
	if err := store.Update("home", func(ws *Workspace) error {
		ws.BackupCheck = &BackupCheckSettlement{How: BackupSettledWithout, SettledAt: time.Now()}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if out, answer := f.press(t, token); out.Code != http.StatusOK || answer["moved"] != float64(1) {
		t.Fatalf("press: %d %s", out.Code, out.Body.String())
	}
}

// One list answer reads a workspace's evidence once, and not at all where the
// answer cannot depend on it.
func TestMoveHolds_MarkReadsOncePerWorkspace(t *testing.T) {
	f, evidence := newHeldMove(t)
	second := f.addTicket(t, &MissionMove{Groups: []MoveGroup{{"Other", []string{"A"}}}})
	cannot := f.addTicket(t, &MissionMove{Cannot: "It sends “A” to two folders."})
	plain := f.addTicket(t, nil)
	check := f.addCheck(t)
	service := f.h.ticketService()
	list := func() map[string]*Ticket {
		t.Helper()
		page, err := service.Search(TicketQuery{WorkspaceID: f.id})
		if err != nil {
			t.Fatal(err)
		}
		holds := service.MoveHolds(t.Context(), evidence.read)
		byID := map[string]*Ticket{}
		for i := range page.Tickets {
			holds.Mark(&page.Tickets[i])
			byID[page.Tickets[i].ID] = &page.Tickets[i]
		}
		return byID
	}
	tickets := list()
	if len(evidence.asked) != 1 {
		t.Fatalf("evidence was read %d times for one list", len(evidence.asked))
	}
	for _, id := range []string{f.ticket, second} {
		if hold := tickets[id].Hold; hold == nil || !hold.Held || hold.Check == nil || hold.Check.ID != check.ID {
			t.Fatalf("%s hold = %+v", id, hold)
		}
	}
	if tickets[cannot].Hold != nil || tickets[plain].Hold != nil || tickets[check.ID].Hold != nil || !tickets[check.ID].HoldsMoves {
		t.Fatalf("cannot %+v, plain %+v, check %+v", tickets[cannot].Hold, tickets[plain].Hold, tickets[check.ID])
	}

	// A closed move ticket holds nothing; with none left to hold, nothing is read
	// and the check holds nothing.
	for _, id := range []string{f.ticket, second} {
		if _, err := service.Transition(f.id, id, TicketTransitionInput{To: TicketStateCancelled, Actor: TicketActorUser, Person: true}); err != nil {
			t.Fatal(err)
		}
	}
	evidence.asked = nil
	tickets = list()
	if len(evidence.asked) != 0 || tickets[f.ticket].Hold != nil || tickets[check.ID].HoldsMoves {
		t.Fatalf("read %d times; ticket %+v; check holds %v", len(evidence.asked), tickets[f.ticket].Hold, tickets[check.ID].HoldsMoves)
	}

	// No reader wired: no check is offered anywhere, and nothing is held.
	f.ticket = f.addTicket(t, &MissionMove{Groups: []MoveGroup{{"New", []string{"A"}}}})
	none := service.MoveHolds(t.Context(), nil)
	ticket := f.read(t)
	none.Mark(ticket)
	if ticket.Hold != nil {
		t.Fatalf("hold = %+v", ticket.Hold)
	}
	f.h.SetBackupEvidenceReader(nil)
	if _, view := f.review(t); view["hold"] != nil {
		t.Fatalf("view = %v", view)
	}
}

// A roll-up asks each ticket's own workspace: one read per workspace, each ticket
// held by its own workspace's answer and led to its own workspace's check. It
// moves nothing, so it runs on every platform.
func TestMoveHolds_RollUpFollowsEachTicketsOwnWorkspace(t *testing.T) {
	store, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	group := NewWorkspace(CreateWorkspaceParams{Name: "Group"})
	group.ID, group.Kind = "group", "group"
	if err := store.Save(group); err != nil {
		t.Fatal(err)
	}
	service := NewTicketService(store)
	tickets := map[string]string{}
	for _, id := range []string{"held", "free"} {
		ws := NewWorkspace(CreateWorkspaceParams{Name: id})
		ws.ID, ws.ParentID = id, group.ID
		if err := store.Save(ws); err != nil {
			t.Fatal(err)
		}
		move := &TicketMove{Folder: WorkFolder{WorkspaceID: id, DirID: "songs", Name: "Songs"}, Groups: []MoveGroup{{"Done", []string{"A"}}}}
		created, err := service.Create(TicketCreateInput{WorkspaceID: id, State: TicketStateBacklog, Title: "Sort " + id,
			Source: TicketSourceGoalSuggestion, SourceID: "run", Context: map[string]any{TicketMoveContextKey: move.Context()}, Actor: TicketActorSystem})
		if err != nil {
			t.Fatal(err)
		}
		tickets[id] = created.ID
	}
	check, err := NewBacklogService(store).AddBackupCheck("held", "run", originalNotCovered, time.Now())
	if err != nil || check == nil {
		t.Fatalf("AddBackupCheck = %v, %v", check, err)
	}
	// The group has no folder of its own; one child is in no backup, one is fresh.
	answers := map[string]BackupEvidence{"held": originalNotCovered, "free": originalFresh}
	asked := map[string]int{}
	read := func(_ context.Context, workspaceID string) (BackupEvidence, error) {
		asked[workspaceID]++
		return answers[workspaceID], nil
	}

	page, err := service.Search(TicketQuery{WorkspaceID: group.ID, IncludeDescendants: true})
	if err != nil {
		t.Fatal(err)
	}
	holds := service.MoveHolds(t.Context(), read)
	byID := map[string]*Ticket{}
	for i := range page.Tickets {
		holds.Mark(&page.Tickets[i])
		byID[page.Tickets[i].ID] = &page.Tickets[i]
	}
	if len(byID) != 3 {
		t.Fatalf("the roll-up listed %d tickets", len(byID))
	}
	if len(asked) != 2 || asked["held"] != 1 || asked["free"] != 1 {
		t.Fatalf("evidence was asked for %v", asked)
	}
	hold := byID[tickets["held"]].Hold
	if hold == nil || !hold.Held || hold.Unread || hold.Check == nil || hold.Check.WorkspaceID != "held" || hold.Check.ID != check.ID {
		t.Fatalf("held ticket: %+v", hold)
	}
	if byID[tickets["free"]].Hold != nil {
		t.Fatalf("a ticket in a workspace with a fresh backup is held: %+v", byID[tickets["free"]].Hold)
	}
	if !byID[check.ID].HoldsMoves {
		t.Fatal("the open check does not say it holds a move")
	}

	// Reopening a check a person settled brings the hold back.
	if _, err := service.SettleBackupCheck("held", check.ID, BackupCheckSettleInput{How: BackupSettledOwnWord}); err != nil {
		t.Fatal(err)
	}
	held, err := service.Get("held", tickets["held"])
	if err != nil {
		t.Fatal(err)
	}
	service.MoveHolds(t.Context(), read).Mark(held)
	if held.Hold != nil {
		t.Fatalf("held after a person's word: %+v", held.Hold)
	}
	if _, err := service.Transition("held", check.ID, TicketTransitionInput{To: TicketStateReady, Actor: TicketActorUser, Person: true}); err != nil {
		t.Fatal(err)
	}
	if held, err = service.Get("held", tickets["held"]); err != nil {
		t.Fatal(err)
	}
	service.MoveHolds(t.Context(), read).Mark(held)
	if held.Hold == nil || held.Hold.Check == nil || held.Hold.Check.ID != check.ID {
		t.Fatalf("not held again after the check was reopened: %+v", held.Hold)
	}
}

// The folder a hold names when the read's own sentence would call it protected.
func TestBackupEvidence_HoldSentence(t *testing.T) {
	for name, c := range map[string]struct {
		evidence BackupEvidence
		want     string
	}{
		"the fact's sentence": {originalNotCovered, "Not in any backup Ori observes."},
		"a folder Ori did not read": {BackupEvidence{OwnFolder: true, Folder: "Stems", Unknown: true},
			"Ori cannot tell whether Stems has a backup."},
		"no sentence": {BackupEvidence{OwnFolder: true, Folder: "Stems"}, "Stems has no backup Ori can see."},
	} {
		if got := c.evidence.holdSentence(); got != c.want {
			t.Errorf("%s: %q", name, got)
		}
	}
}
