// Package workspaceapp runs reviewed local applications. Design is the whole
// language of proposals; it cannot name a host action, endpoint or workspace.
package workspaceapp

import (
	"context"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
)

type Design struct {
	Component    *Component   `json:"component,omitempty"`
	Analysis     bool         `json:"analysis,omitempty"`
	Related      []Collection `json:"related,omitempty"`
	Transactions bool         `json:"transactions,omitempty"`
	Order        []string     `json:"order,omitempty"`
	HideEntry    bool         `json:"hide_entry,omitempty"`
	HideSummary  bool         `json:"hide_summary,omitempty"`
	Compact      bool         `json:"compact,omitempty"`
	ManualOnly   bool         `json:"manual_only,omitempty"`
	Requires     Requirements `json:"requires"`
	Statements   bool         `json:"statements,omitempty"`
	DepositsOnly bool         `json:"deposits_only,omitempty"`
	Collection   string       `json:"collection"`
	Fields       []Field      `json:"fields"`
	Dashboard    bool         `json:"dashboard,omitempty"`
	PendingFirst bool         `json:"pending_first,omitempty"`
	Form         string       `json:"form,omitempty"`
	Program      *Program     `json:"program,omitempty"`
}
type Field struct {
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	Required bool   `json:"required"`
}
type Record struct {
	History   []sourceEvent     `json:"history,omitempty"`
	ImportKey string            `json:"import_key,omitempty"`
	Deposit   bool              `json:"deposit,omitempty"`
	Manual    []manualExpense   `json:"manual,omitempty"`
	Parent    string            `json:"parent,omitempty"`
	Evidence  *Evidence         `json:"evidence,omitempty"`
	ID        string            `json:"id"`
	Values    map[string]string `json:"values"`
	Source    string            `json:"source"`
	Updated   time.Time         `json:"updated"`
	Corrected bool              `json:"corrected"`
}

type State struct {
	Browser       *browserProcedure         `json:"browser,omitempty"`
	DecisionLinks map[string]string         `json:"decision_links,omitempty"`
	Reviews       map[string]string         `json:"reviews,omitempty"`
	Rules         []preference              `json:"rules,omitempty"`
	Muted         map[string]bool           `json:"muted,omitempty"`
	Mappings      map[string]map[string]int `json:"mappings,omitempty"`
	Setup         *setupPlan                `json:"setup,omitempty"`
	Categorized   bool                      `json:"categorized,omitempty"`
	Children      map[string][]Record       `json:"children,omitempty"`
	Applied       string                    `json:"applied,omitempty"`
	Routine       *Routine                  `json:"routine,omitempty"`
	Runs          []Run                     `json:"runs,omitempty"`
	Calculated    map[string]string         `json:"calculated,omitempty"`
	Wanted        map[string]bool           `json:"wanted,omitempty"`
	Pending       map[string]bool           `json:"pending,omitempty"`
	Sources       map[string]*Procedure     `json:"sources,omitempty"`
	Preferences   map[string]string         `json:"preferences,omitempty"`
	Active        *Design                   `json:"active,omitempty"`
	Previous      *Design                   `json:"previous,omitempty"`
	ToolMode      string                    `json:"tool_mode,omitempty"`
	Records       []Record                  `json:"records,omitempty"`
}

var (
	errDesign = errors.New("use a collection and 1–16 distinct fields: text, date, number, check or link. Use short labels, not personal details")
	errChange = errors.New("keep existing fields and types. A conversion would need separate review")
	errRecord = errors.New("check required fields, dates, numbers and links to other records")
	label     = regexp.MustCompile(`^[\pL][\pL -]{0,39}$`)
	number    = regexp.MustCompile(`^-?[0-9]{1,10}(\.[0-9]{1,4})?$`)
)

func (d Design) validate(current *Design) error {
	if err := d.validateComponent(); err != nil {
		return err
	}
	if err := d.validateRelations(current); err != nil {
		return err
	}
	if !d.validOrder() {
		return errLayout
	}
	if d.ManualOnly && !d.Statements || !d.validRequirements() || d.PendingFirst && d.first("check") == "" {
		return errDesign
	}
	fields := statementFields
	if d.DepositsOnly {
		if !d.Statements || !d.ManualOnly || len(d.Requires.Columns) != 0 {
			return errDesign
		}
		fields = depositFields
	}
	if d.Statements && (!slices.Equal(d.Fields, fields) || d.Form != "") {
		return errStatement
	}
	if current != nil && (current.Statements != d.Statements || current.DepositsOnly != d.DepositsOnly) {
		return errChange
	}
	if !label.MatchString(d.Collection) || len(d.Fields) < 1 || len(d.Fields) > 16 {
		return errDesign
	}
	seen := map[string]bool{}
	for _, f := range d.Fields {
		k := strings.ToLower(f.Name)
		if !label.MatchString(f.Name) || strings.TrimSpace(f.Name) != f.Name || seen[k] || !slices.Contains([]string{"text", "date", "number", "check", "link"}, f.Kind) {
			return errDesign
		}
		seen[k] = true
	}
	if current != nil {
		if d.Collection != current.Collection {
			return errChange
		}
		for _, f := range current.Fields {
			if !slices.Contains(d.Fields, f) {
				return errChange
			}
		}
	}
	return nil
}

func (d Design) sample() map[string]string {
	sample := map[string]string{}
	for _, f := range d.Fields {
		sample[f.Name] = map[string]string{"text": "Example", "number": "12", "date": "2030-06-01", "check": "false", "link": ""}[f.Kind]
	}
	return sample
}

func (s *State) put(id string, values map[string]string) error {
	if s.Active != nil && s.Active.Statements {
		return s.manualStatement(command{ID: id, Values: values})
	}
	if s.Active == nil || values == nil || len(values) > len(s.Active.Fields) {
		return errRecord
	}
	next := Record{ID: id, Values: map[string]string{}, Source: "Manual", Updated: time.Now().UTC()}
	for _, f := range s.Active.Fields {
		v, ok := values[f.Name]
		if !ok {
			return errRecord
		}
		v = strings.TrimSpace(v)
		if v == "" && !f.Required {
			next.Values[f.Name] = ""
			continue
		}
		if v == "" || len(v) > 256 {
			return errRecord
		}
		switch f.Kind {
		case "date":
			if _, e := time.Parse(time.DateOnly, v); e != nil {
				return errRecord
			}
		case "number":
			if !number.MatchString(v) {
				return errRecord
			}
		case "check":
			if v != "true" && v != "false" {
				return errRecord
			}
		case "link":
			if v == id || !slices.ContainsFunc(s.Records, func(r Record) bool { return r.ID == v }) {
				return errRecord
			}
		}
		next.Values[f.Name] = v
	}
	if id == "" {
		if len(s.Records) >= 500 {
			return errors.New("this collection is full")
		}
		next.ID = uuid.NewString()
		s.Records = append(s.Records, next)
		return nil
	}
	for i, r := range s.Records {
		if r.ID == id {
			next.Corrected = true
			next.History, next.ImportKey = r.History, r.ImportKey
			next.Source = r.Source
			s.Records[i] = next
			return nil
		}
	}
	return errRecord
}

// Local authoring works without a model or disclosure. Interpret field phrases,
// not workspace names. An assistant can supply the same shape for freer prose.
var (
	subject         = regexp.MustCompile(`(?i)\b(?:keep track of|keep tabs on|track|manage|organize|catalog|record|log|review) (?:(?:my|our|the) )?([a-z -]+)`)
	separator       = regexp.MustCompile(`\b(?:with|by|and|including|every|using|for|that|to)\b|[,.;]`)
	fieldSeparator  = regexp.MustCompile(`,|\band\b`)
	statementReview = regexp.MustCompile(`\b(?:credit cards?|(?:bank|card|account|monthly|financial) statements?)\b`)
)

func statementDesign() Design {
	return Design{Statements: true, Collection: "Statements", Fields: slices.Clone(statementFields)}
}

func localDesign(goal string, current *Design) (Design, error) {
	text := strings.ToLower(strings.TrimSpace(goal))
	if text == "" || len(text) > 1200 {
		return Design{}, errDesign
	}
	d := Design{Collection: "Items", Fields: []Field{{"Name", "text", true}}}
	if current != nil {
		d = *current
		d.Fields = slices.Clone(current.Fields)
		if handled, err := d.extension(text); handled {
			return d, err
		}
	} else if m := subject.FindStringSubmatch(text); m != nil {
		name := strings.TrimSpace(separator.Split(m[1], 2)[0])
		if label.MatchString(name) {
			d.Collection = strings.ToUpper(name[:1]) + name[1:]
		}
	}
	if current == nil && statementReview.MatchString(text) {
		d = statementDesign()
		if when := frequency(text); when != "conflict" {
			d.Requires.Frequency = when
		}
	}
	if current != nil {
		switch text {
		case "remove the dashboard", "remove dashboard", "list only", "use a list instead":
			d.Dashboard = false
			return d, nil
		case "remove the return form", "remove return form", "remove form":
			d.Form = ""
			return d, nil
		case "remove the calculation", "remove calculation":
			d.Program = nil
			return d, nil
		case "remove pending first":
			d.PendingFirst = false
			return d, nil
		}
		if name, ok := strings.CutPrefix(text, "remove field "); ok {
			d.Fields = slices.DeleteFunc(d.Fields, func(f Field) bool { return strings.EqualFold(f.Name, strings.TrimSpace(name)) })
			if len(current.Fields) == len(d.Fields) {
				return Design{}, errDesign
			}
			return d, nil
		}
	}
	if d.Statements {
		if strings.Contains(text, "manual only") {
			d.ManualOnly = true
		}
		if strings.Contains(text, "show sample issuers") {
			d.ManualOnly = false
		}
		if e := d.extend(text); e != nil {
			return Design{}, e
		}
		if current != nil && d.ManualOnly == current.ManualOnly && d.Program == current.Program && d.Dashboard == current.Dashboard && d.PendingFirst == current.PendingFirst {
			return Design{}, errors.New("choose manual only, show sample issuers, add a dashboard or put unreviewed statements first")
		}
		return d, nil
	}
	before := len(d.Fields)
	add := func(name, kind string) {
		if !slices.ContainsFunc(d.Fields, func(f Field) bool { return strings.EqualFold(f.Name, name) }) {
			d.Fields = append(d.Fields, Field{name, kind, false})
		}
	}
	if strings.Contains(text, "due") || strings.Contains(text, "deadline") {
		add("Due date", "date")
	}
	if strings.Contains(text, "return") || strings.Contains(text, "borrow") || strings.Contains(text, "loan") {
		add("Returned", "check")
	}
	if strings.Contains(text, "review") {
		add("Reviewed", "check")
	}
	for _, prefix := range []string{" with ", " including ", "add field ", "add a field for "} {
		_, fields, ok := strings.Cut(text, prefix)
		if !ok {
			continue
		}
		for _, part := range fieldSeparator.Split(fields, -1) {
			name := strings.TrimSpace(strings.Trim(part, ". "))
			if !label.MatchString(name) || strings.HasPrefix(name, "i ") || strings.Contains(name, "dashboard") || strings.Contains(name, "chart") || strings.Contains(name, "calculate") || formRequest.MatchString(name) || strings.Contains(name, "due") || strings.Contains(name, "return") || strings.Contains(name, "review") || strings.Contains(name, "remind") {
				continue
			}
			kind := "text"
			switch {
			case strings.Contains(name, "date"):
				kind = "date"
			case strings.Contains(name, "amount"), strings.Contains(name, "price"), strings.Contains(name, "count"):
				kind = "number"
			case strings.Contains(name, "related"):
				kind = "link"
			}
			letters := []rune(name)
			add(strings.ToUpper(string(letters[0]))+string(letters[1:]), kind)
		}
		break
	}
	if err := d.extend(text); err != nil {
		return Design{}, err
	}
	if current != nil && len(d.Fields) == before && d.Program == current.Program && d.Dashboard == current.Dashboard && d.Form == current.Form && d.PendingFirst == current.PendingFirst {
		return Design{}, errors.New("which field should I add? Try “Add field author” or edit the proposal")
	}
	if len(d.Fields) == 1 {
		add("Notes", "text")
	}
	return d, nil
}

// The model receives only the explicitly submitted design sentence. It does
// not get the workspace, existing fields, transcript, examples or records.
type Designer func(context.Context, string, string) (Design, error)

const DesignerPrompt = `Propose one collection for the user's goal. Reply only with JSON {"collection":"Short plural noun","fields":[{"name":"Name","kind":"text","required":true}]}. Add useful fields; kind is text, date, number, check (boolean) or link to another row. Include a date for deadlines, a check for completion. Use short generic labels with letters and spaces only. Do not include personal data or values. Never request access or perform actions.`

func (s State) checkRows(d Design) error {
	if !d.Transactions && s.hasManualExpenses() {
		return errChange
	}
	if err := s.checkCoverage(d); err != nil {
		return err
	}
	for _, r := range s.Records {
		for _, f := range d.Fields {
			if f.Required && r.Values[f.Name] == "" {
				return errChange
			}
		}
	}
	return nil
}
