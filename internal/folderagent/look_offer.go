package folderagent

import (
	"fmt"
	"path"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
)

// A report offers a look only where the look has a job, under a name that says
// what it does (look-further-with-a-job). The plain Look further sat on every
// finished report; on one with nothing left to open it walked nothing new and
// the lead wrote the same report again. The name is written here once: the
// card, the Commander's drawer and every sentence that sends the person to the
// button read it from the view, so none of them can name it differently.
//
// A press does what Look further did from that state: the request
// (look-further), the action's key (ActionLookFurther) and its payload keep
// their names. Only what people read changes.

// Look cases, first match wins. A report in none of them offers no look.
const (
	// LookRetry: the look failed. "Try again" is the card's primary button.
	LookRetry = "retry"
	// LookTold: the owner answered "It's something else" and no look has
	// followed. "Tell <Lead> what it is" with "Look again" sends; no button.
	LookTold = "told"
	// LookQuestion: the lead asked a question. Its folders and its answer line
	// send the reply; no button.
	LookQuestion = "question"
	// LookAskLead: the lead could not look itself, a part of the report is
	// missing because its turn ran out of time or reached its limit, or the
	// report was carried over from another look. "Ask <Lead> to look".
	LookAskLead = "ask_lead"
	// LookFolders: the walk left folders unopened. "Look in these 3 folders"
	// when the report names every one, else "Look in 12 more folders".
	LookFolders = "folders"
)

// TryAgainLabel is the failed look's button.
const TryAgainLabel = "Try again"

// InterruptedSentence is a look a restart stopped before its walk saved a
// map: a failed look, whose button is Try again.
const InterruptedSentence = "Ori stopped before it finished looking. " + TryAgainLabel + " to carry on."

// interruptedBefore is the sentence records saved before the button had its
// name. It sends the person to a button the card no longer has, so the view
// shows InterruptedSentence in its place; the record keeps what it stored.
const interruptedBefore = "Ori stopped before it finished looking. Look again to carry on."

// failureSentence is a failed look's sentence as the card shows it.
func failureSentence(stored string) string {
	if stored == interruptedBefore {
		return InterruptedSentence
	}
	return stored
}

// LookOffer is the look a report offers. A view carries one exactly when a
// look can be sent from the card (by a button or a reply): ActionLookFurther
// is then among its actions.
type LookOffer struct {
	Case string `json:"case"`
	// Label is the button's name; "" when the case draws none, because the
	// question's folders and answer line, or "Tell <Lead> what it is", send
	// instead.
	Label string `json:"label,omitempty"`
	// Line says the job in one sentence, for a place with no other line that
	// does (the Commander's drawer); "" when there is no button.
	Line string `json:"line,omitempty"`
	// Folders is how many folders a look will open (LookFolders only). A large
	// folder is never opened, so it is not counted.
	Folders int `json:"folders,omitempty"`
}

// lookOffer is the look a finished report offers, from its record alone; nil
// when it offers none. rec is the effective record the view is drawn from.
// Callers decide first whether a look can be sent at all (a linked folder
// that no longer verifies offers none, whatever this says).
func lookOffer(rec *Record) *LookOffer {
	if rec == nil {
		return nil
	}
	agent := strings.TrimSpace(rec.AgentName)
	if agent == "" {
		agent = "the agent"
	}
	if rec.State == StateFailed {
		return &LookOffer{Case: LookRetry, Label: TryAgainLabel}
	}
	// The card returns early on "something else" and draws only the line that
	// asks what the folder is, so a question still in the lead's words is not
	// on it: this case comes before the question's.
	if !rec.Linked() && premiseWithdrawn(rec) {
		return &LookOffer{Case: LookTold}
	}
	if rec.Sections != nil && rec.Sections.Question != "" {
		return &LookOffer{Case: LookQuestion}
	}
	if line := askLeadLine(rec, agent); line != "" {
		return &LookOffer{Case: LookAskLead, Label: "Ask " + agent + " to look", Line: line}
	}
	if n := len(rec.Facts.Unopened); n > 0 {
		offer := &LookOffer{Case: LookFolders, Folders: n}
		names := nextFolders(rec.Facts)
		switch {
		case n >= 2 && len(names) == n:
			offer.Label = fmt.Sprintf("Look in these %d folders", n)
			offer.Line = "Not opened yet: " + strings.Join(names, ", ") + "."
		default:
			offer.Label = fmt.Sprintf("Look in %d more %s", n, plural(n, "folder", "folders"))
			offer.Line = fmt.Sprintf("%d more %s not opened yet.", n, plural(n, "folder is", "folders are"))
			if n == 1 && len(names) == 1 {
				offer.Line = "Not opened yet: " + names[0] + "."
			}
		}
		return offer
	}
	return nil
}

// askLeadLine says why the lead should be asked to look, or "" when it need
// not be: its turn was skipped, its turn ran out before the part the card
// shows first, or the report is another look's. A record from before turn
// receipts (Turn nil) says nothing about the lead and is not asked.
func askLeadLine(rec *Record, agent string) string {
	if rec.CarriedOver {
		// Another look's report: a hand-off's first workspace, or this lead's
		// own look from when the folder was only linked here.
		return "This report was carried over from another look."
	}
	t := rec.Turn
	if t == nil {
		return ""
	}
	if t.Status == TurnSkipped {
		return capitalize(agent) + " has not looked at this folder itself yet."
	}
	if t.Status != TurnFinished {
		return ""
	}
	// Only the agent's sentence about the folder has a left-out line on the
	// card; the goal and the first ticket are offered later, and an inbox
	// folder's host clears them, so their absence is not this case.
	if rec.Sections != nil && strings.TrimSpace(rec.Sections.WhatItIs) != "" {
		return ""
	}
	switch t.Reason {
	case folderlook.ReasonTimeLimit:
		return capitalize(agent) + " ran out of time before it finished this report."
	case folderlook.ReasonStepLimit, folderlook.ReasonTokenLimit:
		return capitalize(agent) + " reached its limit for one look before it finished this report."
	}
	return ""
}

// LookCutShort says why the lead's own look does not count as finished although
// its report was saved, "" when it does. A turn that ran out of time never
// counts. One that reached another limit does once the lead has said what the
// folder is, the part its card shows first.
func LookCutShort(rec *Record) string {
	if rec == nil || rec.Turn == nil {
		return ""
	}
	agent := strings.TrimSpace(rec.AgentName)
	if agent == "" {
		agent = "the agent"
	}
	switch rec.Turn.Reason {
	case folderlook.ReasonTimeLimit:
		return capitalize(agent) + " ran out of time."
	case folderlook.ReasonStepLimit, folderlook.ReasonTokenLimit:
		if rec.Sections == nil || strings.TrimSpace(rec.Sections.WhatItIs) == "" {
			return capitalize(agent) + " reached its limit for one look."
		}
	}
	return ""
}

// lookLabel is the button's name for rec, "" when the report draws none.
func lookLabel(rec *Record) string {
	if offer := lookOffer(rec); offer != nil {
		return offer.Label
	}
	return ""
}

// lowerFirst puts a button's name inside a sentence: "Ask Studio Manager to
// look" becomes "ask Studio Manager to look". Every label starts with an ASCII
// verb, and the names after it keep their case.
func lowerFirst(label string) string {
	if label == "" {
		return label
	}
	return strings.ToLower(label[:1]) + label[1:]
}

// nextFolders are the unopened folders' names, at most MaxNextFolders, each
// name once. A large folder is not among them: no look opens it (largeFolders).
func nextFolders(f foldermap.Facts) []string {
	return folderNames(f.Unopened)
}

// largeFolders are the names of the folders too large for any look to open.
func largeFolders(f foldermap.Facts) []string {
	return folderNames(f.Large)
}

func folderNames(rels []string) []string {
	var out []string
	seen := make(map[string]bool)
	for _, rel := range rels {
		name := path.Base(rel)
		if seen[name] {
			continue
		}
		seen[name] = true
		out = append(out, name)
		if len(out) == MaxNextFolders {
			break
		}
	}
	return out
}
