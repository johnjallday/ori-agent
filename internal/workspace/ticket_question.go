package workspace

import (
	"encoding/json"
	"errors"
	"maps"
	"strings"
	"time"
	"unicode"
)

// A question a goal run asked: a suggestion that came with two to four short
// choices. Its Backlog ticket shows them as buttons, with one line for an answer
// of the person's own. No agent answers it. Answering closes the ticket and keeps
// the answer in the ticket's record, beside the reason and outside its details.

const (
	missionChoicesMin = 2
	missionChoicesMax = 4
	// missionChoiceAsked is the length the prompt asks for, and missionChoiceMax
	// what Ori accepts: a model's count is seldom exact, and a cut choice could
	// say something else.
	missionChoiceAsked = 60
	missionChoiceMax   = 80
	// TicketAnswerMax bounds an answer of the person's own.
	TicketAnswerMax = 300
)

// plainOneLine is text as one line without the characters a reader cannot see:
// controls, zero-width space and the marks that turn the reading direction. The
// joiners that emoji and some scripts are written with stay.
func plainOneLine(value string) string {
	value = strings.Map(func(r rune) rune {
		switch {
		case unicode.IsSpace(r):
			return ' '
		case unicode.IsControl(r), unicode.Is(unicode.Bidi_Control, r), r == 0x200B, r == 0x2060, r == 0xFEFF:
			return -1
		}
		return r
	}, strings.ToValidUTF8(value, "?"))
	return strings.Join(strings.Fields(value), " ")
}

// readable reports text a person can see something of.
func readable(value string) bool {
	return strings.ContainsFunc(value, func(r rune) bool { return unicode.IsGraphic(r) && !unicode.IsSpace(r) })
}

// parseMissionChoices reads the optional choices of a task item: a list of two to
// four different, non-empty lines. Anything else is no question, so the item is
// stored as an ordinary suggestion. Only what cannot change a choice's meaning is
// tidied before counting (plainOneLine): none is dropped, cut or merged.
func parseMissionChoices(raw json.RawMessage) []string {
	if len(raw) == 0 {
		return nil
	}
	var values []*string // so a null in the list is not read as an empty line
	if json.Unmarshal(raw, &values) != nil || len(values) < missionChoicesMin || len(values) > missionChoicesMax {
		return nil
	}
	choices := make([]string, 0, len(values))
	seen := map[string]bool{}
	for _, value := range values {
		if value == nil {
			return nil
		}
		choice := plainOneLine(*value)
		key := strings.ToLower(moveNameKey(choice))
		if !readable(choice) || len([]rune(choice)) > missionChoiceMax || seen[key] {
			return nil
		}
		seen[key] = true
		choices = append(choices, choice)
	}
	return choices
}

// TicketQuestionContextKey holds a question's choices and its answer on
// Task.Context. It is also the ticket's mark: a suggested ticket with it is a
// question, whatever its title says.
const TicketQuestionContextKey = "goal_question"

// TicketQuestion is a question as its ticket keeps it.
type TicketQuestion struct {
	Choices []string      `json:"choices"`
	Answer  *TicketAnswer `json:"answer,omitempty"`
}

// TicketAnswer is what a person answered.
type TicketAnswer struct {
	Text string `json:"text"`
	// OwnWords is false when the answer is one of the choices.
	OwnWords bool      `json:"own_words,omitempty"`
	At       time.Time `json:"at"`
	// GivenRunID is the goal run this answer reached: one that was given it and
	// whose own answer Ori could read. Empty until then (answersToGiveLocked).
	GivenRunID string `json:"given_run_id,omitempty"`
}

// NewTicketQuestion is the stored form of a suggestion's choices.
func NewTicketQuestion(choices []string) *TicketQuestion { return &TicketQuestion{Choices: choices} }

// Context is the question as Task.Context keeps it.
func (q *TicketQuestion) Context() map[string]any {
	plain := map[string]any{}
	if raw, err := json.Marshal(q); err == nil {
		_ = json.Unmarshal(raw, &plain)
	}
	return plain
}

// IsQuestionTicket reports whether a goal run asked task as a question.
func IsQuestionTicket(task *Task) bool {
	if task == nil || task.SourceType != TicketSourceGoalSuggestion {
		return false
	}
	_, ok := task.Context[TicketQuestionContextKey]
	return ok
}

// ticketQuestionOf is the ticket's stored question, or nil when it is not one. The
// answer is there only while the ticket is Done: one that is open again, by
// whichever path, is waiting for an answer.
func ticketQuestionOf(task *Task) *TicketQuestion {
	if !IsQuestionTicket(task) {
		return nil
	}
	question := TicketQuestion{}
	if raw, err := json.Marshal(task.Context[TicketQuestionContextKey]); err != nil || json.Unmarshal(raw, &question) != nil {
		question = TicketQuestion{}
	}
	if task.CanonicalState() != TicketStateDone || question.Answer != nil && question.Answer.Text == "" {
		question.Answer = nil
	}
	return &question
}

// setTicketAnswer writes on a fresh map: a stored task's maps may be shared with
// copies handed out earlier.
func setTicketAnswer(task *Task, answer *TicketAnswer) {
	question := ticketQuestionOf(task)
	question.Answer = answer
	task.Context = maps.Clone(task.Context)
	task.Context[TicketQuestionContextKey] = question.Context()
}

// noteQuestionTransitionLocked forgets the answer on every ordinary move. Opening a
// question again asks it again, and one closed without its own door has no answer:
// none is made up and no older one comes back.
func noteQuestionTransitionLocked(task *Task) {
	if IsQuestionTicket(task) {
		setTicketAnswer(task, nil)
	}
}

// ErrNotQuestion refuses an answer to any ticket that asks nothing.
var ErrNotQuestion = errors.New("this ticket is not a question")

// TicketAnswerInput is one press on a question: the place of a choice in the
// ticket's own list, or a line of the person's own.
type TicketAnswerInput struct {
	Choice    *int
	Text      string
	IfVersion int64
}

func (i TicketAnswerInput) answer(question *TicketQuestion) (*TicketAnswer, error) {
	if i.Choice != nil {
		if i.Text != "" {
			return nil, invalidTicketField("text", "Send a choice or an answer of your own, not both.")
		}
		if *i.Choice < 0 || *i.Choice >= len(question.Choices) {
			return nil, invalidTicketField("choice", "This question has no such choice.")
		}
		return &TicketAnswer{Text: question.Choices[*i.Choice]}, nil
	}
	text := plainOneLine(i.Text)
	if !readable(text) {
		return nil, invalidTicketField("text", "Write an answer first.")
	}
	if len([]rune(text)) > TicketAnswerMax {
		return nil, invalidTicketField("text", "Keep your answer within %d characters.", TicketAnswerMax)
	}
	return &TicketAnswer{Text: text, OwnWords: true}, nil
}

// AnswerQuestion closes a question as Done with a person's answer, from any open
// state. Like SettleBackupCheck it is a door of its own: Backlog to Done stays
// illegal in the workflow table, and every ticket but a question is refused. Only a
// person's press comes here; the caller has checked that.
func (s *TicketService) AnswerQuestion(workspaceID, ticketID string, input TicketAnswerInput) (*Ticket, error) {
	var (
		updated  Task
		previous TicketState
		reason   string
	)
	err := s.store.Update(workspaceID, func(ws *Workspace) error {
		return mutateTicket(ws, ticketID, func(task *Task) error {
			question := ticketQuestionOf(task)
			if question == nil {
				return ErrNotQuestion
			}
			answer, err := input.answer(question)
			if err != nil {
				return err
			}
			previous = task.CanonicalState()
			if previous.Terminal() {
				// The same answer pressed twice is one answer; anything else was
				// decided meanwhile and is shown, not overwritten.
				if question.Answer != nil && question.Answer.Text == answer.Text {
					updated = *task
					return nil
				}
				return ErrTicketVersionConflict
			}
			if err := checkTicketVersion(task, input.IfVersion); err != nil {
				return err
			}
			answer.At = s.clock().UTC()
			setTicketAnswer(task, answer)
			reason = "You answered “" + answer.Text + "”."
			s.closeOnPress(ws, task, reason)
			updated = *task
			return nil
		})
	})
	if err != nil {
		return nil, err
	}
	ticket := NewTicket(&updated, updated.WorkspaceID, s.WorkspaceName(updated.WorkspaceID), s.WorkspaceSlug(updated.WorkspaceID))
	if reason != "" {
		s.publishTicket(EventTicketStateChanged, ticket, map[string]any{
			"previous_state": string(previous), "next_state": string(TicketStateDone),
			"actor": TicketActorUser, "reason": reason,
		})
	}
	return &ticket, nil
}

// closeOnPress marks an open ticket done outside the workflow table, on a person's
// own press at the door of the backup check or of a question.
func (s *TicketService) closeOnPress(ws *Workspace, task *Task, reason string) {
	s.moveTicketState(ws, task, TicketStateDone, reason)
	task.BacklogRank = 0
	task.AwaitingExecutionIntent = false
	disableTicketSchedule(task)
	touchTicket(task)
}

// questionNotRunnable keeps every start path off a question, as
// backupCheckNotRunnable does for the check.
type questionNotRunnable struct{}

func (questionNotRunnable) Error() string {
	return "no agent answers a question a goal run asked you: you answer it on its ticket"
}
func (questionNotRunnable) Is(target error) bool { return target == ErrBacklogTaskNotRunnable }
