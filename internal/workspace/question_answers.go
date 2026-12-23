package workspace

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// From a person's answers to the next goal run. One rule decides both what that run
// is given and whether Ori says the manager can plan the next step: an answer waits
// until it has reached a run, and it has reached one when that run was given it and
// Ori could read what the run answered. A run that failed, or never ended, marks
// nothing, so its answers wait again.

// missionAnswersMax bounds what one run is given, oldest first. Answers beyond it
// keep waiting for the run after.
const missionAnswersMax = 20

// missionQuestionMax bounds a question in a prompt and in a run's record. An answer
// is bounded where it is taken (TicketAnswerMax).
const missionQuestionMax = 200

// MissionAnswer is one question and its answer as a goal run was given them, and as
// its record keeps them.
type MissionAnswer struct {
	TicketID string `json:"ticket_id"`
	Question string `json:"question"`
	Answer   string `json:"answer"`
	OwnWords bool   `json:"own_words,omitempty"`
	// at tells this answer from a later one on the same ticket.
	at time.Time
}

// answersToGiveLocked are the workspace's own answered questions no run has been
// given, oldest first, unbounded. Callers hold w.mu.
func (w *Workspace) answersToGiveLocked() []MissionAnswer {
	var answers []MissionAnswer
	for i := range w.Tasks {
		question := ticketQuestionOf(&w.Tasks[i])
		if question == nil || question.Answer == nil || question.Answer.GivenRunID != "" {
			continue
		}
		answers = append(answers, MissionAnswer{
			TicketID: w.Tasks[i].ID,
			Question: missionOneLine(plainOneLine(w.Tasks[i].Description), missionQuestionMax),
			Answer:   missionOneLine(plainOneLine(question.Answer.Text), TicketAnswerMax),
			OwnWords: question.Answer.OwnWords,
			at:       question.Answer.At,
		})
	}
	sort.SliceStable(answers, func(i, j int) bool { return answers[i].at.Before(answers[j].at) })
	return answers
}

// AnswersToGive is what a goal run starting now is given.
func (w *Workspace) AnswersToGive() []MissionAnswer {
	if w == nil {
		return nil
	}
	w.mu.RLock()
	defer w.mu.RUnlock()
	answers := w.answersToGiveLocked()
	if len(answers) > missionAnswersMax {
		answers = answers[:missionAnswersMax]
	}
	return answers
}

// AnswersToPlan is how many answers wait for a run once no question does: the
// number Ori says "the manager can plan the next step" with. 0 while a question is
// open, and without a goal. It counts this workspace's own tickets only.
func (w *Workspace) AnswersToPlan() int {
	if w == nil {
		return 0
	}
	w.mu.RLock()
	defer w.mu.RUnlock()
	if strings.TrimSpace(w.Mission) == "" {
		return 0
	}
	for i := range w.Tasks {
		if IsQuestionTicket(&w.Tasks[i]) && !w.Tasks[i].CanonicalState().Terminal() {
			return 0
		}
	}
	return len(w.answersToGiveLocked())
}

// MarkAnswersGiven records that these answers reached runID. An answer that was
// taken back or replaced since the run's prompt was built keeps waiting: the run
// never saw the new one. Callers hold ws inside Store.Update.
func MarkAnswersGiven(ws *Workspace, runID string, answers []MissionAnswer) {
	if ws == nil || runID == "" {
		return
	}
	ws.mu.Lock()
	defer ws.mu.Unlock()
	for _, given := range answers {
		idx := ws.findTaskIdxLocked(given.TicketID)
		if idx == -1 {
			continue
		}
		task := &ws.Tasks[idx]
		question := ticketQuestionOf(task)
		if question == nil || question.Answer == nil || question.Answer.GivenRunID != "" || !question.Answer.At.Equal(given.at) {
			continue
		}
		answer := *question.Answer
		answer.GivenRunID = runID
		setTicketAnswer(task, &answer)
	}
}

// AnsweredQuestionTitles are the normalized titles of the questions a run may not
// ask again when it ends: every one that has its answer now, whichever run was
// given it, and those this run was given, in the words its prompt had. Both,
// because a ticket may be renamed while a run looks and a long title is cut.
func AnsweredQuestionTitles(ws *Workspace, given []MissionAnswer) map[string]struct{} {
	titles := map[string]struct{}{}
	if ws == nil {
		return titles
	}
	ws.mu.RLock()
	defer ws.mu.RUnlock()
	for _, answer := range given {
		titles[NormalizeSuggestionTitle(answer.Question)] = struct{}{}
	}
	for i := range ws.Tasks {
		if question := ticketQuestionOf(&ws.Tasks[i]); question != nil && question.Answer != nil {
			titles[NormalizeSuggestionTitle(ws.Tasks[i].Description)] = struct{}{}
		}
	}
	return titles
}

// writeMissionAnswers gives the run the answers no run has had.
func writeMissionAnswers(b *strings.Builder, answers []MissionAnswer) {
	if len(answers) == 0 {
		return
	}
	b.WriteString("## Answers from the user\nEarlier runs asked these questions and the user has answered them. Plan the next step with these answers now, and do not ask these questions again.\n")
	for _, answer := range answers {
		how := "picked one of the choices"
		if answer.OwnWords {
			how = "answered in their own words"
		}
		fmt.Fprintf(b, "- Question: “%s”\n  The user %s: “%s”\n", answer.Question, how, answer.Answer)
	}
	b.WriteString("\n")
}

// writeMissionOpenQuestions names the questions that still wait for the user.
func writeMissionOpenQuestions(b *strings.Builder, work []MissionWorkItem) {
	var titles []string
	for _, item := range work {
		if item.Question {
			titles = append(titles, missionOneLine(plainOneLine(item.Title), missionQuestionMax))
		}
	}
	titles = missionPromptList(titles)
	if len(titles) == 0 {
		return
	}
	b.WriteString("Questions still waiting for the user's answer (do not ask them again, and do not suggest work that depends on an answer):\n")
	for _, title := range titles {
		b.WriteString("  - " + title + "\n")
	}
	b.WriteString("\n")
}
