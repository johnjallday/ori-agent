package workspacerun

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

const twoQuestions = `{"items": [
	{"kind": "task", "title": "Sort by year or by artist?", "why": "w", "choices": ["By year", "By artist"], "move": {"moves": [{"into": "2024", "items": ["A"]}]}},
	{"kind": "task", "title": "Which songs are done?", "why": "w", "choices": ["All", "Some", "None", "Ask me later"]},
	{"kind": "task", "title": "List the songs", "why": "w", "choices": ["Only one"]}]}`

// questionDesk is a workspace whose first run asked two questions.
type questionDesk struct {
	t       *testing.T
	store   workspace.Store
	tickets *workspace.TicketService
	bridge  *MissionBridge
	runner  *stubOriAgentTaskRunner
	id      string
	runs    int
}

func newQuestionDesk(t *testing.T) *questionDesk {
	t.Helper()
	store := workspace.NewInMemoryStore()
	ws := makeMissionWorkspace(t, store)
	evidence := workspace.BackupEvidence{}
	bridge, runner := bridgeWithRunner(t, store, twoQuestions, &evidence)
	desk := &questionDesk{t: t, store: store, tickets: workspace.NewTicketService(store), bridge: bridge, runner: runner, id: ws.ID, runs: 1}
	desk.run(false)
	runner.result = `{"items": []}`
	return desk
}

// run starts and finishes one run, and returns the prompt it was given.
func (d *questionDesk) run(fails bool) string {
	d.t.Helper()
	d.runs++
	if _, err := d.bridge.TriggerMissionRun(context.Background(), d.id, d.runs); (err != nil) != fails {
		d.t.Fatalf("run error = %v", err)
	}
	return d.runner.lastTask.Description
}

func (d *questionDesk) workspace() *workspace.Workspace {
	d.t.Helper()
	ws, err := d.store.Get(d.id)
	if err != nil {
		d.t.Fatal(err)
	}
	return ws
}

func (d *questionDesk) answer(title, text string) {
	d.t.Helper()
	if _, err := d.tickets.AnswerQuestion(d.id, questionTickets(d.workspace())[title].ID, workspace.TicketAnswerInput{Text: text}); err != nil {
		d.t.Fatal(err)
	}
}

func (d *questionDesk) reopen(title string) {
	d.t.Helper()
	if _, err := d.tickets.Transition(d.id, questionTickets(d.workspace())[title].ID, workspace.TicketTransitionInput{To: workspace.TicketStateReady, Actor: workspace.TicketActorUser, Person: true}); err != nil {
		d.t.Fatal(err)
	}
}

func (d *questionDesk) plans(want int) {
	d.t.Helper()
	if got := d.workspace().AnswersToPlan(); got != want {
		d.t.Fatalf("answers to plan = %d, want %d", got, want)
	}
}

func (d *questionDesk) recorded() []string {
	var out []string
	for _, answer := range d.workspace().MissionRuns[0].Answers {
		out = append(out, answer.Answer)
	}
	return out
}

const byYear, areDone = "Sort by year or by artist?", "Which songs are done?"

// Answers reach one run: the next one whose answer Ori could read.
func TestMissionBridge_GivesEachAnswerToOneRun(t *testing.T) {
	d := newQuestionDesk(t)
	d.plans(0)
	d.answer(byYear, "By year")
	d.plans(0) // the other question is still open
	d.answer(areDone, "Only the loud ones")
	d.plans(2)

	for _, failure := range []func(){
		func() { d.runner.err = errors.New("model unavailable") },
		func() { d.runner.err, d.runner.result = nil, "no json here" },
	} {
		failure()
		if prompt := d.run(true); !strings.Contains(prompt, "“Only the loud ones”") || !strings.Contains(prompt, "“By year”") {
			t.Fatal("a failed run was not given the answers")
		}
		d.plans(2)
	}

	// The manager asks again anyway: nothing is added.
	d.runner.result = twoQuestions
	before := len(d.workspace().Tasks)
	prompt := d.run(false)
	if !strings.Contains(prompt, "answered in their own words: “Only the loud ones”") || !strings.Contains(prompt, "do not ask these questions again") {
		t.Fatalf("prompt = %s", prompt)
	}
	d.plans(0)
	if got := d.recorded(); !reflect.DeepEqual(got, []string{"By year", "Only the loud ones"}) {
		t.Fatalf("record = %q", got)
	}
	if after := len(d.workspace().Tasks); after != before {
		t.Fatalf("tickets went from %d to %d", before, after)
	}

	// Nor by a later run, which was not given them, when it asks the same.
	if prompt := d.run(false); strings.Contains(prompt, "Answers from the user") || strings.Contains(prompt, "Only the loud ones") || len(d.recorded()) != 0 {
		t.Fatal("an answer was given twice")
	}
	if after := len(d.workspace().Tasks); after != before {
		t.Fatalf("an answered question was asked again: %d tickets, then %d", before, after)
	}
}

// The person renames the ticket while the run that was given its answer looks.
func TestMissionBridge_ARenamedQuestionIsNotAskedAgain(t *testing.T) {
	d := newQuestionDesk(t)
	d.answer(byYear, "By year")
	d.runs++
	_, execute, err := d.bridge.StartMissionRun(context.Background(), d.id, d.runs, workspace.MissionRunOptions{Origin: workspace.MissionOriginManual})
	if err != nil {
		t.Fatal(err)
	}
	renamed := questionTickets(d.workspace())[byYear].ID
	if err := d.store.Update(d.id, func(ws *workspace.Workspace) error {
		for i := range ws.Tasks {
			if ws.Tasks[i].ID == renamed {
				ws.Tasks[i].Description = "Sorting"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	d.runner.result = twoQuestions
	before := len(d.workspace().Tasks)
	if err := execute(); err != nil {
		t.Fatal(err)
	}
	if after := len(d.workspace().Tasks); after != before {
		t.Fatalf("tickets went from %d to %d", before, after)
	}
}

// A first look is not offered choices. One that sends them anyway suggests ordinary
// work, because its report offers to start what it suggests.
func TestMissionBridge_AHiresFirstLookAsksNoQuestion(t *testing.T) {
	store := workspace.NewInMemoryStore()
	ws := makeMissionWorkspace(t, store)
	evidence := workspace.BackupEvidence{}
	bridge, _ := bridgeWithRunner(t, store, twoQuestions, &evidence)
	if _, err := bridge.TriggerMissionRunOpts(context.Background(), ws.ID, 1, workspace.MissionRunOptions{Origin: workspace.MissionOriginHireFirstLook}); err != nil {
		t.Fatal(err)
	}
	after, err := store.Get(ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Tasks) == 0 {
		t.Fatal("the first look suggested nothing")
	}
	for i := range after.Tasks {
		if workspace.IsQuestionTicket(&after.Tasks[i]) {
			t.Fatalf("%q is a question", after.Tasks[i].Description)
		}
	}
}

// Other questions still open do not hold an answer back, and the run is told what
// still waits.
func TestMissionBridge_TellsOpenQuestionsApart(t *testing.T) {
	d := newQuestionDesk(t)
	d.answer(byYear, "By year")
	prompt := d.run(false)
	waiting := strings.Index(prompt, "Questions still waiting for the user's answer")
	if waiting < 0 || !strings.Contains(prompt[waiting:], "  - "+areDone) || strings.Contains(prompt, "suggested] "+areDone) || !strings.Contains(prompt, "“By year”") {
		t.Fatalf("prompt = %s", prompt)
	}
	d.answer(areDone, "All")
	d.plans(1)
}

// What is answered, taken back or replaced while a run looks belongs to the run
// after it.
func TestMissionBridge_AnswersDuringARunBelongToTheNext(t *testing.T) {
	d := newQuestionDesk(t)
	d.answer(byYear, "By year")
	d.runs++
	_, execute, err := d.bridge.StartMissionRun(context.Background(), d.id, d.runs, workspace.MissionRunOptions{Origin: workspace.MissionOriginManual})
	if err != nil {
		t.Fatal(err)
	}
	d.answer(areDone, "All")
	d.reopen(byYear)
	d.answer(byYear, "By artist")
	d.runner.result = twoQuestions // asks both again
	before := len(d.workspace().Tasks)
	if err := execute(); err != nil {
		t.Fatal(err)
	}
	if got := d.recorded(); !reflect.DeepEqual(got, []string{"By year"}) || len(d.workspace().Tasks) != before {
		t.Fatalf("record = %q, tickets = %d", got, len(d.workspace().Tasks))
	}
	d.plans(2)
	if prompt := d.run(false); !strings.Contains(prompt, "“By artist”") || !strings.Contains(prompt, "“All”") || strings.Contains(prompt, "“By year”") {
		t.Fatalf("prompt = %s", prompt)
	}
	d.plans(0)
}

func TestMissionBridge_AHiresFirstLookTakesNoAnswers(t *testing.T) {
	d := newQuestionDesk(t)
	d.answer(byYear, "By year")
	d.answer(areDone, "All")
	if _, err := d.bridge.TriggerMissionRunOpts(context.Background(), d.id, 1, workspace.MissionRunOptions{Origin: workspace.MissionOriginHireFirstLook}); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(d.runner.lastTask.Description, "Answers from the user") || len(d.recorded()) != 0 {
		t.Fatal("a first look was given answers")
	}
	d.plans(2)
	event := workspace.MissionRunOptions{Origin: workspace.MissionOriginEvent, Event: &workspace.TriggerEventContext{TriggerName: "t", TriggerType: "webhook"}}
	if _, err := d.bridge.TriggerMissionRunOpts(context.Background(), d.id, 4, event); err != nil {
		t.Fatal(err)
	}
	d.plans(0)
}

func questionTickets(ws *workspace.Workspace) map[string]workspace.Ticket {
	out := map[string]workspace.Ticket{}
	for i := range ws.Tasks {
		ticket := workspace.NewTicket(&ws.Tasks[i], ws.ID, ws.Name)
		out[ticket.Title] = ticket
	}
	return out
}

// A suggestion with choices is stored as a question, without its move. It waits
// like any suggestion, and the same answer again adds nothing.
func TestMissionBridge_StoresAQuestion(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	ws := makeMissionWorkspace(t, wsStore)
	evidence := workspace.BackupEvidence{}
	bridge, _ := bridgeWithRunner(t, wsStore, twoQuestions, &evidence)
	for run := 0; run < 2; run++ {
		if _, err := bridge.TriggerMissionRun(context.Background(), ws.ID, 2+run); err != nil {
			t.Fatal(err)
		}
		fresh, _ := wsStore.Get(ws.ID)
		tickets := questionTickets(fresh)
		sort, done, list := tickets["Sort by year or by artist?"], tickets["Which songs are done?"], tickets["List the songs"]
		if len(fresh.Tasks) != 3 || fresh.WaitingSuggestions() != 3 {
			t.Fatalf("tickets = %d, waiting = %d", len(fresh.Tasks), fresh.WaitingSuggestions())
		}
		if sort.Question == nil || len(sort.Question.Choices) != 2 || sort.Kind != workspace.TicketKindList || sort.Move != nil || sort.Suggestion.DetailsEdited {
			t.Fatalf("question = %+v", sort)
		}
		if done.Question == nil || len(done.Question.Choices) != 4 || list.Question != nil || list.Kind != workspace.TicketKindList {
			t.Fatalf("tickets = %+v", tickets)
		}
	}
}
