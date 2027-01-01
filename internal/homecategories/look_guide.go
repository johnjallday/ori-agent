package homecategories

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
)

const GuideLimit = 40

// GuideChoices returns indices in VisibleLook, never paths or directory IDs.
// Preview and execution use the same filter, including for old snapshots.
func (l Look) GuideChoices(category string) []int {
	var choices []int
	if !plainLabel(category, 60) {
		return nil
	}
	for i, row := range l.Rows {
		if plainLabel(filepath.Base(row.Path), 100) && !slices.ContainsFunc(row.Reasons, func(s string) bool {
			return !plainLabel(s, 180)
		}) {
			choices = append(choices, i)
		}
	}
	return choices
}

// Guide is held by the host between turns. Only the initial approval can set
// the selection. The model sees 1-based numbers scoped to this approval.
type Guide struct {
	selection []int
	inspected []int
	question  []int
	comparing bool
	focus     *GuideFocus
	revising  bool
	answer    string
	rounds    int
}

type GuideStep struct {
	Action  string        `json:"action"`
	Folders []int         `json:"folders"`
	Text    string        `json:"text"`
	Preview *GuidePreview `json:"preview,omitempty"`
}

// The model may select a focus question but cannot write the question or
// button labels. The same choices are used to validate the user's answer.
type GuideFocus struct {
	Question string   `json:"question"`
	Choices  []string `json:"choices"`
}

func focusFor(category string) *GuideFocus {
	switch categoryKind(category) {
	case "music":
		return &GuideFocus{"Are you recording your own music or working on client projects?", []string{"My own music", "Client work", "A mix of both"}}
	case "video":
		return &GuideFocus{"Are you producing a recurring series?", []string{"Yes, one series", "Separate productions", "A mix of both"}}
	case "software":
		return &GuideFocus{"Do you manage these projects together?", []string{"One product", "Separate projects", "A mix of both"}}
	case "photography":
		return &GuideFocus{"What do you usually do with these photos?", []string{"Deliver to clients", "Build my portfolio", "Keep personal photos"}}
	case "finance", "tax":
		return &GuideFocus{"Are these personal or business records?", []string{"Personal", "Business", "Both"}}
	case "travel":
		return &GuideFocus{"What are you keeping track of?", []string{"An upcoming trip", "Past trips", "Both"}}
	case "writing":
		return &GuideFocus{"Is this material for one long project?", []string{"One manuscript", "Several pieces", "Research only"}}
	case "gardening":
		return &GuideFocus{"What would be useful to keep track of?", []string{"What I planted", "Garden upkeep", "Both"}}
	default:
		return &GuideFocus{"What would you like help with?", []string{"Finding things again", "Tracking work in progress", "Grouping related material"}}
	}
}

// A preview describes one editable column in a temporary local list. No
// commands, preselected values, paths or additional folder IDs are accepted.
type GuidePreview struct {
	Title       string   `json:"title"`
	Description string   `json:"description"`
	Field       string   `json:"field"`
	Choices     []string `json:"choices"`
}

func (p GuidePreview) valid() bool {
	if !plainLabel(p.Title, 80) || !plainLabel(p.Description, 220) || !plainLabel(p.Field, 40) || len(p.Choices) < 2 || len(p.Choices) > 6 {
		return false
	}
	for i, value := range p.Choices {
		if !plainLabel(value, 40) || slices.ContainsFunc(p.Choices[:i], func(other string) bool { return strings.EqualFold(value, other) }) {
			return false
		}
	}
	return true
}

// A changed answer authorizes a single new synthesis, never another inspection.
// Inclusion decisions require fresh sharing to bring an excluded folder back.
func (g Guide) Revision() (Guide, bool) {
	if g.answer == "" || (!g.comparing && g.focus == nil) {
		return Guide{}, false
	}
	g.answer = ""
	g.revising = true
	return g, true
}

func (g Guide) Focus() *GuideFocus { return g.focus }

type guideDetails struct {
	Files    int      `json:"files"`
	Folders  int      `json:"folders"`
	Clues    []string `json:"clues,omitempty"`
	Git      string   `json:"git,omitempty"`
	LinkedTo int      `json:"linkedTo,omitempty"`
}

type guideFolder struct {
	Number  int           `json:"number"`
	Name    string        `json:"name"`
	Details *guideDetails `json:"details,omitempty"`
}

func (g Guide) allowed(n int) bool {
	return n > 0 && n <= len(g.selection) && (!g.revising || slices.Contains(g.inspected, n)) &&
		(g.answer != "exclude" || !slices.Contains(g.question, n))
}

func (g Guide) canInspect() bool {
	if g.revising || g.rounds >= 2 {
		return false
	}
	for i := range g.selection {
		if g.allowed(i+1) && !slices.Contains(g.inspected, i+1) {
			return true
		}
	}
	return false
}

// Payload exposes only names until the Assistant requests a bounded subset of
// the previewed details. Never marshal a Finding or an entire Look to a model.
func (g *Guide) Payload(category string, l Look, selection []int, answer string) (string, error) {
	if len(g.selection) == 0 {
		if len(selection) == 0 || len(selection) > GuideLimit {
			return "", ErrEdit
		}
		g.selection = slices.Clone(selection)
	} else if len(selection) != 0 {
		return "", ErrEdit
	}
	if len(g.question) > 0 && g.answer == "" {
		valid := answer == "include" || answer == "exclude"
		if g.comparing {
			valid = answer == "related" || answer == "separate"
		} else if g.focus != nil {
			valid = slices.Contains(g.focus.Choices, answer)
		}
		if !valid {
			return "", ErrEdit
		}
		g.answer = answer
	} else if answer != "" {
		return "", ErrEdit
	}
	input := struct {
		Category string        `json:"category"`
		Folders  []guideFolder `json:"folders"`
		Inspect  bool          `json:"canInspect"`
		Ask      bool          `json:"canAsk"`
		Question []int         `json:"askedAbout,omitempty"`
		Answer   string        `json:"answer,omitempty"`
		Focus    *GuideFocus   `json:"focus,omitempty"`
	}{Category: category, Inspect: g.canInspect(), Ask: g.rounds > 0 && len(g.question) == 0, Question: g.question, Answer: g.answer}
	if input.Ask {
		g.focus = focusFor(category)
	}
	input.Focus = g.focus
	options := l.GuideChoices(category)
	for i, index := range g.selection {
		if !slices.Contains(options, index) || slices.Contains(g.selection[:i], index) {
			return "", ErrEdit
		}
	}
	for i, index := range g.selection {
		if !g.allowed(i + 1) {
			continue
		}
		row := l.Rows[index]
		folder := guideFolder{Number: i + 1, Name: filepath.Base(row.Path)}
		if slices.Contains(g.inspected, i+1) {
			detail := &guideDetails{Files: row.Files, Folders: row.Folders, Clues: row.Reasons, Git: row.Git}
			if row.Main != "" {
				for j, pos := range g.selection {
					if g.allowed(j+1) && l.Rows[pos].ID == row.Main {
						detail.LinkedTo = j + 1
					}
				}
			}
			folder.Details = detail
		}
		input.Folders = append(input.Folders, folder)
	}
	if len(input.Folders) == 0 {
		return "", ErrEdit
	}
	data, err := json.Marshal(input)
	return string(data), err
}

// Advance only accepts inspection, one clarification, and a result. Neither an answer
// nor an inspection can expand the approval. The UI gets local row indices.
func (g *Guide) Advance(content string) (GuideStep, error) {
	var step GuideStep
	if decodeReply(content, 4096, &step) != nil || len(step.Folders) > 12 {
		return GuideStep{}, errReply
	}
	if step.Preview != nil && (step.Action != "finish" || len(step.Folders) == 0 || !step.Preview.valid()) {
		return GuideStep{}, errReply
	}
	if step.Action == "ask" || step.Action == "compare" || step.Action == "focus" {
		// The host words both the question and the answers. A model asking
		// something else in free text must never change the meaning of a click.
		step.Text = ""
	} else if !plainLabel(step.Text, 420) {
		return GuideStep{}, errReply
	}
	for i, n := range step.Folders {
		if !g.allowed(n) || slices.Contains(step.Folders[:i], n) {
			return GuideStep{}, errReply
		}
		seen := slices.Contains(g.inspected, n)
		if step.Action == "inspect" && seen || (step.Action == "finish" || step.Action == "compare" || step.Action == "focus") && !seen {
			return GuideStep{}, errReply
		}
	}
	switch step.Action {
	case "inspect":
		if !g.canInspect() || len(step.Folders) == 0 {
			return GuideStep{}, errReply
		}
		g.rounds++
		g.inspected = append(g.inspected, step.Folders...)
	case "ask", "compare", "focus":
		if g.rounds == 0 || len(g.question) > 0 || len(step.Folders) == 0 {
			return GuideStep{}, errReply
		}
		if step.Action == "compare" && len(step.Folders) < 2 {
			return GuideStep{}, errReply
		}
		if step.Action == "focus" && g.focus == nil {
			return GuideStep{}, errReply
		}
		if step.Action != "focus" {
			g.focus = nil
		}
		g.comparing = step.Action == "compare"
		g.question = slices.Clone(step.Folders)
	case "finish":
		if g.rounds == 0 {
			return GuideStep{}, errReply
		}
	default:
		return GuideStep{}, errReply
	}
	for i, n := range step.Folders {
		step.Folders[i] = g.selection[n-1]
	}
	return step, nil
}
