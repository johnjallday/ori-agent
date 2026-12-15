package workspaceapp

import (
	"errors"
	"regexp"
	"slices"
	"strings"
)

var (
	monthly          = regexp.MustCompile(`\b(?:monthly|(?:each|every) month)\b`)
	daily            = regexp.MustCompile(`\b(?:daily|(?:each|every) day)\b`)
	statementOutcome = regexp.MustCompile(`\b(?:review|statements?|owed?|balances?|due dates?|minimums?)\b`)
	payments         = regexp.MustCompile(`\b(?:payments?|paid|posted)\b`)
	priceChanges     = regexp.MustCompile(`\b(?:subscription monitoring|(?:spot|monitor|track|compare) (?:\w+ ){0,3}subscriptions?|more expensive|price (?:changes?|increases?))\b`)
)

func frequency(text string) string {
	switch {
	case monthly.MatchString(text) && daily.MatchString(text):
		return "conflict"
	case monthly.MatchString(text):
		return "monthly"
	case daily.MatchString(text):
		return "daily"
	default:
		return ""
	}
}

func (b *brief) priorities(text string) bool {
	found := false
	for _, p := range []struct {
		pattern *regexp.Regexp
		label   string
	}{
		{statementOutcome, "Statement review"}, {payments, "Payment tracking"}, {priceChanges, "Subscription monitoring"},
	} {
		if !p.pattern.MatchString(text) {
			continue
		}
		found = true
		if !slices.Contains(b.Priorities, p.label) {
			b.Priorities = append(b.Priorities, p.label)
		}
	}
	return found
}

func (d *designDraft) setTiming() {
	if d.Brief.Timing == "conflict" {
		d.Focus = "timing"
		d.Design.Requires.Frequency = ""
	} else if d.Brief.Timing != "" {
		d.Design.Requires.Frequency = d.Brief.Timing
	}
}

// Re-evaluate capabilities before asking a model to add fields. A recognized
// outcome is not a column. Only replace a provisional skeleton silently; an
// installed collection cannot be converted by the discovery protocol.
type designSwitch struct {
	Candidate Design `json:"candidate"`
	Brief     brief  `json:"brief"`
}

func (d *designDraft) match(text string, active bool) (bool, error) {
	b := &d.Brief
	if d.Focus == "switch" {
		switch text {
		case "switch to statement review":
			if active || d.Switch == nil {
				return true, errChange
			}
			d.Design = d.Switch.Candidate
			d.Brief = d.Switch.Brief
			d.Interview = nil
			d.Focus = ""
			d.setTiming()
		case "keep current design", "use defaults":
			d.Focus = ""
		default:
			return true, errors.New("choose whether to switch or keep your current design")
		}
		d.Switch = nil
		return true, nil
	}
	if d.Focus == "" {
		if handled, err := d.Design.extension(text); handled {
			return true, err
		}
	}
	when := frequency(text)
	if d.Focus == "timing" {
		if text == "no suggestion" || useDefaults(text) {
			when = ""
		} else if when == "" || when == "conflict" {
			return true, errors.New("choose a single frequency or no suggestion")
		}
		b.Timing = when
		d.Design.Requires.Frequency = when
		d.Focus = ""
		return true, nil
	}
	gap := b.rememberGaps(text)
	previous := *b
	previous.Scope = slices.Clone(b.Scope)
	previous.Priorities = slices.Clone(b.Priorities)
	if when != "" {
		if b.Timing != "" && when != b.Timing && !strings.Contains(text, "instead") && !strings.Contains(text, "change") {
			when = "conflict"
		}
		b.Timing = when
	}
	if !d.Design.Statements && d.Focus != "scope" && d.Focus != "priorities" && len(b.Scope) == 0 && !financeGoal.MatchString(text) && !statementReview.MatchString(text) {
		return gap, nil
	}
	b.readScope(text)
	outcome := b.priorities(text)
	if !d.Design.Statements && outcome {
		if active {
			return true, errChange
		}
		candidate := statementDesign()
		candidate.ManualOnly = strings.Contains(text, "manual")
		candidate.Dashboard = d.Design.Dashboard
		if d.Focus != "scope" && d.Focus != "priorities" && (d.Focus == "" || len(d.Design.Fields) > 2 || d.Design.Program != nil || d.Design.Form != "") {
			d.Switch = &designSwitch{Candidate: candidate, Brief: *b}
			d.Brief = previous
			d.Interview = nil
			d.Focus = "switch"
			return true, nil
		}
		d.Design = candidate
		d.Interview = nil
		d.Focus = ""
		d.setTiming()
		return true, nil
	}
	if d.Design.Statements {
		if when != "" || (d.Focus == "priorities" && outcome) {
			d.Focus = ""
		}
		d.setTiming()
		if d.Focus == "timing" || gap || when != "" {
			d.Interview = nil
			return true, nil
		}
		// Existing commands such as “put unreviewed statements first”
		// still belong to the normal edit path, not to discovery.
		if strings.Contains(text, "first") || strings.Contains(text, "dashboard") || strings.Contains(text, "manual") || strings.Contains(text, "issuer") {
			return false, nil
		}
		return outcome || !slices.Equal(previous.Scope, b.Scope), nil
	}
	if len(b.Scope) > 0 && d.Focus == "scope" {
		d.Focus = "priorities"
		return true, nil
	}
	return gap || !slices.Equal(previous.Scope, b.Scope), nil
}
