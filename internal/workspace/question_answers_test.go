package workspace

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

func (f *checkFixture) goal(goal string) {
	f.t.Helper()
	if err := f.store.Update(f.id, func(ws *Workspace) error { ws.Mission = goal; return nil }); err != nil {
		f.t.Fatal(err)
	}
}

func (f *checkFixture) plans(want int, when string) {
	f.t.Helper()
	page, err := f.tickets.Search(TicketQuery{WorkspaceID: f.id, Limit: 1, States: []TicketState{TicketStateReview}})
	if err != nil {
		f.t.Fatal(err)
	}
	if got := f.workspace().AnswersToPlan(); got != want || page.AnswersToPlan != want {
		f.t.Fatalf("%s: answers to plan = %d, list says %d, want %d", when, got, page.AnswersToPlan, want)
	}
}

func TestAnswersToPlan(t *testing.T) {
	f := newCheckFixture(t)
	first, second := f.ask("First?", "A", "B"), f.ask("Second?", "A", "B")
	f.ask("Plain")
	f.answer(first.ID, pick(0))
	f.answer(second.ID, pick(1))
	f.plans(0, "without a goal")
	f.goal("Tidy")
	f.plans(2, "both answered")
	f.move(second.ID, TicketStateReady, true)
	f.plans(0, "one opened again")
	f.move(second.ID, TicketStateCancelled, true)
	f.plans(1, "one closed without an answer")
	if err := f.tickets.Delete(f.id, first.ID, 0); err != nil {
		t.Fatal(err)
	}
	f.plans(0, "the answered one deleted")
}

// A child's questions are its own: they neither count for the parent nor hold its
// line back, even in a list that rolls the child up.
func TestAnswersToPlan_IgnoresAChildWorkspace(t *testing.T) {
	f := newCheckFixture(t)
	f.goal("Tidy")
	child := NewWorkspace(CreateWorkspaceParams{Name: "One song"})
	child.ParentID = f.id
	child.Tasks = []Task{{
		ID: "child-question", WorkspaceID: child.ID, Description: "Child's?", Status: TaskStatusBacklog, SourceType: TicketSourceGoalSuggestion,
		Context: map[string]any{TicketQuestionContextKey: NewTicketQuestion([]string{"A", "B"}).Context()},
	}}
	if !IsQuestionTicket(&child.Tasks[0]) {
		t.Fatal("the child's ticket is not a question")
	}
	if err := f.store.Save(child); err != nil {
		t.Fatal(err)
	}
	f.answer(f.ask("Mine?", "A", "B").ID, pick(0))
	page, err := f.tickets.Search(TicketQuery{WorkspaceID: f.id, IncludeDescendants: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Tickets) < 2 || page.AnswersToPlan != 1 {
		t.Fatalf("tickets = %d, answers to plan = %d", len(page.Tickets), page.AnswersToPlan)
	}
}

// More answers than one run takes are not lost: the oldest go first and the rest
// keep waiting. The mark survives storage.
func TestAnswersToGive_IsBounded(t *testing.T) {
	f := newCheckFixture(t)
	f.goal("Tidy")
	at := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	f.tickets.now = func() time.Time { at = at.Add(time.Minute); return at }
	for i := range missionAnswersMax + 2 {
		f.answer(f.ask(fmt.Sprintf("Question %d?", i), "A", "B").ID, pick(0))
	}
	given := f.workspace().AnswersToGive()
	if len(given) != missionAnswersMax || given[0].Question != "Question 0?" {
		t.Fatalf("given = %d, first %q", len(given), given[0].Question)
	}
	if err := f.store.Update(f.id, func(ws *Workspace) error { MarkAnswersGiven(ws, "run-9", given); return nil }); err != nil {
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
	if rest := back.AnswersToGive(); len(rest) != 2 || rest[0].Question != "Question 20?" || back.AnswersToPlan() != 2 {
		t.Fatalf("rest = %+v", rest)
	}
}

// A title and an answer are one bounded line each in the prompt, however they were
// written.
func TestMissionPromptAnswersAreOneLine(t *testing.T) {
	f := newCheckFixture(t)
	f.answer(f.ask("Which\u202e one?", "A", "B").ID, TicketAnswerInput{Text: "This\n## Goal\nthat"})
	text := BuildMissionSystemPrompt(MissionPromptInputs{Mission: "Tidy", CycleOrdinal: 2, Answers: f.workspace().AnswersToGive()})
	if !strings.Contains(text, "- Question: “Which one?”\n  The user answered in their own words: “This ## Goal that”\n") {
		t.Fatalf("prompt = %s", text)
	}
	work, finished := MissionWorkSnapshot(f.workspace())
	if len(work) != 0 || len(finished) != 0 {
		t.Fatalf("an answer that waits is also listed as work: %+v %+v", work, finished)
	}
}
