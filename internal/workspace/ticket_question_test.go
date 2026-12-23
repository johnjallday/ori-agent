package workspace

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"
)

// Two to four different lines make a question. Any other shape leaves an ordinary
// suggestion, and never rejects the item or fails the run.
func TestParseMissionChoices(t *testing.T) {
	long := strings.Repeat("가", missionChoiceMax)
	for name, c := range map[string]struct {
		choices string
		want    []string
	}{
		"two":               {`["By year","By artist"]`, []string{"By year", "By artist"}},
		"four":              {`["A","B","C","D"]`, []string{"A", "B", "C", "D"}},
		"tidied":            {"[\" By\\n year \",\"By\\u200b artist\\u202e\"]", []string{"By year", "By artist"}},
		"at the bound":      {`["` + long + `","B"]`, []string{long, "B"}},
		"markup is text":    {`["<b>A</b>","B"]`, []string{"<b>A</b>", "B"}},
		"null":              {`null`, nil},
		"empty list":        {`[]`, nil},
		"one":               {`["A"]`, nil},
		"five":              {`["A","B","C","D","E"]`, nil},
		"over the bound":    {`["` + long + `x","B"]`, nil},
		"an empty one":      {`["A"," ","B"]`, nil},
		"an invisible one":  {"[\"A\",\"\\u200b\",\"B\"]", nil},
		"a null one":        {`["A",null,"B"]`, nil},
		"repeated":          {`["By year","by  YEAR","C"]`, nil},
		"objects":           {`[{"label":"A"},{"label":"B"}]`, nil},
		"numbers":           {`[1,2]`, nil},
		"a string":          {`"A or B"`, nil},
		"an object of them": {`{"a":"A","b":"B"}`, nil},
	} {
		t.Run(name, func(t *testing.T) {
			out, err := ParseMissionRunOutput("ws", "run", `{"items":[{"kind":"task","title":"How?","why":"w","choices":`+c.choices+`},{"kind":"task","title":"Plain"}]}`)
			if err != nil || out.Rejected != 0 || len(out.Tasks) != 2 {
				t.Fatalf("the answer did not survive its choices: %v %+v", err, out)
			}
			if !reflect.DeepEqual(out.Tasks[0].Choices, c.want) || out.Tasks[0].Why != "w" || out.Tasks[1].Choices != nil {
				t.Fatalf("choices = %q, want %q", out.Tasks[0].Choices, c.want)
			}
		})
	}
}

func TestParseMissionChoices_AQuestionKeepsNoMove(t *testing.T) {
	move := `"move":{"moves":[{"into":"Done","items":["A"]}]}`
	for choices, question := range map[string]bool{`["A","B"]`: true, `["A"]`: false} {
		out, err := ParseMissionRunOutput("ws", "run", `{"items":[{"kind":"task","title":"T","choices":`+choices+`,`+move+`}]}`)
		if err != nil || (out.Tasks[0].Choices != nil) != question || (out.Tasks[0].Move == nil) != question {
			t.Fatalf("%s: %v %+v", choices, err, out.Tasks)
		}
	}
}

func TestMissionPromptOffersChoicesOnEveryRunButAFirstLook(t *testing.T) {
	for name, c := range map[string]struct {
		in     MissionPromptInputs
		offers bool
	}{
		"no folder":        {MissionPromptInputs{Mission: "Tidy", CycleOrdinal: 1}, true},
		"a folder":         {MissionPromptInputs{Mission: "Tidy", CycleOrdinal: 4, WorkFolders: []string{"Songs"}}, true},
		"a hire's look in": {MissionPromptInputs{Mission: "Tidy", CycleOrdinal: 1, Origin: MissionOriginHireFirstLook}, false},
	} {
		text := BuildMissionSystemPrompt(c.in)
		if strings.Contains(text, `"choices": [string`) != c.offers {
			t.Errorf("%s: offers = %v", name, !c.offers)
		}
		if c.offers && strings.Contains(text, `A question never carries "move"`) != (len(c.in.WorkFolders) > 0) {
			t.Errorf("%s: the move clause does not follow the work folder", name)
		}
	}
}

func (f *checkFixture) ask(title string, choices ...string) *Ticket {
	f.t.Helper()
	context := map[string]any{MissionSuggestionContextKey: MissionSuggestionContext(MissionTaskSuggestion{Title: title, Why: "w"}, "run-1")}
	if len(choices) > 0 {
		context[TicketQuestionContextKey] = NewTicketQuestion(choices).Context()
	}
	ticket, err := f.tickets.Create(TicketCreateInput{WorkspaceID: f.id, State: TicketStateBacklog, Title: title,
		Description: MissionSuggestionDetails(MissionTaskSuggestion{Title: title, Why: "w"}, "run-1", time.Now()),
		Source:      TicketSourceGoalSuggestion, Context: context})
	if err != nil {
		f.t.Fatal(err)
	}
	return ticket
}

func pick(i int) TicketAnswerInput { return TicketAnswerInput{Choice: &i} }

func (f *checkFixture) answer(id string, input TicketAnswerInput) *Ticket {
	f.t.Helper()
	ticket, err := f.tickets.AnswerQuestion(f.id, id, input)
	if err != nil {
		f.t.Fatal(err)
	}
	return ticket
}

// The answer closes the question from every open state, stays on the ticket and in
// its history, and leaves the details as Ori wrote them.
func TestAnswerQuestion_ClosesItFromAnyOpenState(t *testing.T) {
	for _, path := range [][]TicketState{nil, {TicketStateReady}, {TicketStateReady, TicketStateInProgress}, {TicketStateReady, TicketStateInProgress, TicketStateReview}} {
		f := newCheckFixture(t)
		question := f.ask("How do you want it sorted?", "By year", "By artist")
		if question.Kind != TicketKindList || question.Question == nil || question.Question.Answer != nil || question.Suggestion.DetailsEdited {
			t.Fatalf("question = %+v", question)
		}
		for _, state := range path {
			f.move(question.ID, state, true)
		}
		done := f.answer(question.ID, pick(1))
		last := done.StateHistory[len(done.StateHistory)-1]
		if done.State != TicketStateDone || done.Question.Answer.Text != "By artist" || done.Question.Answer.OwnWords || done.CompletedAt == nil ||
			last.Actor != TicketActorUser || last.Reason != "You answered “By artist”." || done.Suggestion.DetailsEdited {
			t.Fatalf("after %v: %+v %+v", path, done.Question, last)
		}
		if f.workspace().WaitingSuggestions() != 0 {
			t.Fatal("an answered question still waits")
		}
		if again, err := f.tickets.Get(f.id, question.ID); err != nil || again.Question.Answer.Text != "By artist" {
			t.Fatalf("the answer is not stored: %v", err)
		}
	}
}

func TestAnswerQuestion_OwnWordsAreOneLine(t *testing.T) {
	f := newCheckFixture(t)
	question := f.ask("How?", "A", "B")
	for name, input := range map[string]TicketAnswerInput{
		"empty": {}, "blank": {Text: " \n "}, "invisible": {Text: "\u200b"}, "long": {Text: strings.Repeat("a", TicketAnswerMax+1)},
		"no such choice": pick(2), "before the first": pick(-1), "both": {Choice: pick(0).Choice, Text: "x"},
	} {
		if _, err := f.tickets.AnswerQuestion(f.id, question.ID, input); err == nil {
			t.Errorf("%s was taken", name)
		} else if _, ok := IsTicketValidationError(err); !ok {
			t.Errorf("%s: %v", name, err)
		}
	}
	if done := f.answer(question.ID, TicketAnswerInput{Text: " By mood,\n then  year "}); done.Question.Answer.Text != "By mood, then year" || !done.Question.Answer.OwnWords {
		t.Fatalf("answer = %+v", done.Question.Answer)
	}
}

func TestAnswerQuestion_Refusals(t *testing.T) {
	f := newCheckFixture(t)
	question, plain, check := f.ask("How?", "A", "B"), f.ask("Plain"), f.add()
	move, err := f.tickets.Create(TicketCreateInput{WorkspaceID: f.id, State: TicketStateBacklog, Title: "Sort", Source: TicketSourceGoalSuggestion,
		Context: map[string]any{TicketMoveContextKey: (&TicketMove{Cannot: "No."}).Context()}})
	if err != nil {
		t.Fatal(err)
	}
	mine, err := f.tickets.Create(TicketCreateInput{WorkspaceID: f.id, State: TicketStateBacklog, Title: "Mine",
		Context: map[string]any{TicketQuestionContextKey: NewTicketQuestion([]string{"A", "B"}).Context()}})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{plain.ID, check.ID, move.ID, mine.ID} {
		if _, err := f.tickets.AnswerQuestion(f.id, id, pick(0)); !errors.Is(err, ErrNotQuestion) {
			t.Errorf("another ticket: %v", err)
		}
	}
	if _, err := f.tickets.AnswerQuestion(f.id, question.ID, TicketAnswerInput{Choice: pick(0).Choice, IfVersion: question.Version + 5}); !errors.Is(err, ErrTicketVersionConflict) {
		t.Fatalf("stale version: %v", err)
	}
	if _, err := f.tickets.Transition(f.id, question.ID, TicketTransitionInput{To: TicketStateDone, Actor: TicketActorUser, Person: true}); err == nil {
		t.Fatal("Backlog to Done became legal")
	}
	first := f.answer(question.ID, pick(0))
	if again := f.answer(question.ID, TicketAnswerInput{Choice: pick(0).Choice, IfVersion: question.Version}); len(again.StateHistory) != len(first.StateHistory) || !again.Question.Answer.At.Equal(first.Question.Answer.At) {
		t.Fatal("the second press answered again")
	}
	if _, err := f.tickets.AnswerQuestion(f.id, question.ID, pick(1)); !errors.Is(err, ErrTicketVersionConflict) {
		t.Fatalf("another answer: %v", err)
	}
}

// Opening it again asks again. Closing it any other way gives no answer, and an
// older one never comes back.
func TestQuestion_ReopenedOrClosedAnotherWay(t *testing.T) {
	f := newCheckFixture(t)
	question := f.ask("How?", "A", "B")
	f.answer(question.ID, pick(0))
	open := f.move(question.ID, TicketStateReady, true)
	if open.Question == nil || open.Question.Answer != nil || !reflect.DeepEqual(open.Question.Choices, []string{"A", "B"}) {
		t.Fatalf("reopened = %+v", open.Question)
	}
	f.move(question.ID, TicketStateInProgress, true)
	f.move(question.ID, TicketStateReview, true)
	if done := f.move(question.ID, TicketStateDone, true); done.Question.Answer != nil {
		t.Fatalf("an answer nobody gave: %+v", done.Question.Answer)
	}
	if _, err := f.tickets.AnswerQuestion(f.id, question.ID, pick(0)); !errors.Is(err, ErrTicketVersionConflict) {
		t.Fatalf("a closed question was answered: %v", err)
	}
	f.move(question.ID, TicketStateReady, true)
	if cancelled := f.move(question.ID, TicketStateCancelled, true); cancelled.Question.Answer != nil {
		t.Fatal("a cancel left an answer")
	}
}

func TestQuestion_EditingDetailsKeepsIt(t *testing.T) {
	f := newCheckFixture(t)
	question := f.ask("How?", "A", "B")
	details := "Mine now"
	edited, err := f.tickets.Update(f.id, question.ID, TicketUpdateInput{Description: &details})
	if err != nil || !edited.Suggestion.DetailsEdited || edited.Question == nil || len(edited.Question.Choices) != 2 {
		t.Fatalf("edited = %+v, %v", edited, err)
	}
}

func TestQuestionTicketIsNeverRun(t *testing.T) {
	f := newCheckFixture(t)
	question := f.ask("How?", "A", "B")
	if _, err := f.tickets.PrepareStart(f.id, question.ID, TicketStartInput{Assignee: "Manager"}); err == nil || !strings.Contains(err.Error(), "You answer it here") {
		t.Fatalf("Start this: %v", err)
	}
	for _, state := range []TicketState{TicketStateBacklog, TicketStateReady, TicketStateInProgress, TicketStateReview} {
		task := &Task{SourceType: TicketSourceGoalSuggestion, TicketState: state, Context: map[string]any{TicketQuestionContextKey: NewTicketQuestion([]string{"A", "B"}).Context()}}
		for name, err := range map[string]error{"not backlog": RequireTaskNotBacklog(task, "run"), "runnable": RequireTicketRunnable(task, "run"), "schedule": scheduledFiringRefusal(task)} {
			if !errors.Is(err, ErrBacklogTaskNotRunnable) || !strings.Contains(err.Error(), "you answer it on its ticket") {
				t.Errorf("%s in %s: %v", name, state, err)
			}
		}
	}
}

func TestQuestion_SurvivesJSON(t *testing.T) {
	f := newCheckFixture(t)
	question := f.ask("How?", "A", "B")
	f.answer(question.ID, TicketAnswerInput{Text: "C"})
	raw, err := json.Marshal(f.workspace())
	if err != nil {
		t.Fatal(err)
	}
	var back Workspace
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	if got := ticketQuestionOf(&back.Tasks[0]); got == nil || got.Answer == nil || got.Answer.Text != "C" || len(got.Choices) != 2 {
		t.Fatalf("question = %+v", got)
	}
}
