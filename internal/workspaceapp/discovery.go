package workspaceapp

import (
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Discovery answers live in the private draft, never in a Design or blueprint.
// Options are host vocabulary, not provider-authored actions. Counts describe
// the scope of an example, not accounts or records to provision.
type selection struct {
	Name  string `json:"name"`
	Count int    `json:"count,omitempty"`
}

type brief struct {
	Topic      string      `json:"topic,omitempty"`
	Scope      []selection `json:"scope,omitempty"`
	Priorities []string    `json:"priorities,omitempty"`
}

type option struct {
	Name      string `json:"name"`
	Countable bool   `json:"countable,omitempty"`
}

var (
	financeGoal  = regexp.MustCompile(`\b(?:finances?|financial|money|credit cards?|bank accounts?|checking accounts?|savings accounts?)\b`)
	accountKinds = []struct {
		option
		pattern *regexp.Regexp
	}{
		{option{"Credit cards", true}, kindPattern(`(?:credit )?cards?`)},
		{option{"Checking accounts", true}, kindPattern(`checking(?: accounts?)?`)},
		{option{"Savings accounts", true}, kindPattern(`savings(?: accounts?)?`)},
		{option{"Bank accounts", true}, kindPattern(`bank accounts?`)},
		{option{"Loans", true}, kindPattern(`loans?`)},
		{option{"Subscriptions", false}, kindPattern(`subscriptions?`)},
	}
	countWords = []string{"", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"}
)

func kindPattern(noun string) *regexp.Regexp {
	return regexp.MustCompile(`\b(?:(` + strings.Join(countWords[1:], "|") + `|[1-9][0-9]?) )?` + noun + `\b`)
}

// Only explicitly labelled counts are retained, never an account identifier.
var countCorrection = regexp.MustCompile(`\b((?:credit )?cards?|(?:checking|savings|bank) accounts?|loans?) (?:to |is |are |should be )([a-z]+|[1-9][0-9]?)[.!]?$`)

func (b *brief) readScope(text string) {
	text = countCorrection.ReplaceAllString(text, "$2 $1")
	for _, kind := range accountKinds {
		m := kind.pattern.FindStringSubmatch(text)
		if m == nil {
			continue
		}
		n := 0
		if kind.Countable && m[1] != "" {
			n = slices.Index(countWords, m[1])
			if n < 0 {
				n, _ = strconv.Atoi(m[1])
			}
		}
		i := slices.IndexFunc(b.Scope, func(s selection) bool { return s.Name == kind.Name })
		if i < 0 {
			b.Scope = append(b.Scope, selection{kind.Name, n})
		} else if n > 0 {
			b.Scope[i].Count = n
		}
	}
}

func (d *designDraft) options() []option {
	var opts []option
	if d.Interview != nil {
		return nil
	}
	switch d.Focus {
	case "scope":
		for _, kind := range accountKinds {
			opts = append(opts, kind.option)
		}
	case "priorities":
		for _, name := range []string{"Monthly statement review", "Payment tracking", "Subscription monitoring"} {
			opts = append(opts, option{Name: name})
		}
	case "workflow":
		for _, name := range []string{"Status", "Due date", "Notes"} {
			opts = append(opts, option{Name: name})
		}
	}
	return opts
}

// Treat the client as untrusted even for local shortcuts. A visual answer
// neither consumes a model turn nor manufactures a new action or field type.
func (d *designDraft) choose(answers []selection) error {
	opts := d.options()
	if len(answers) == 0 || len(answers) > len(opts) {
		return errDesign
	}
	var labels []string
	for _, item := range answers {
		i := slices.IndexFunc(opts, func(o option) bool { return o.Name == item.Name })
		if i < 0 || slices.Contains(labels, item.Name) || item.Count < 0 || item.Count > 99 || item.Count != 0 && !opts[i].Countable {
			return errDesign
		}
		labels = append(labels, item.Name)
	}
	if d.Focus == "scope" {
		d.Brief.Scope = answers
		d.Focus = "priorities"
		return nil
	}
	return d.discoverAnswer(strings.ToLower(strings.Join(labels, ", ")))
}

// Local answers are useful even without an advisor. A short owner-supplied
// label may describe a manual field; never turn a paragraph into a label.
func manualField(d Design, text string) (Design, error) {
	name := strings.Trim(text, " .")
	for _, prefix := range []string{"something else: ", "i want to track ", "track ", "mostly ", "add field "} {
		name = strings.TrimPrefix(name, prefix)
	}
	if !designLabel(name) || len(strings.Fields(name)) > 5 || strings.Contains(name, "chart") || strings.Contains(name, "connect") {
		return Design{}, errDesign
	}
	if slices.ContainsFunc(d.Fields, func(f Field) bool { return strings.EqualFold(f.Name, name) }) {
		return d, nil
	}
	return localDesign("add field "+name, &d)
}

func (d *designDraft) amendScope(answers []selection) error {
	if len(d.Brief.Scope) == 0 {
		return errDesign
	}
	scope := designDraft{Focus: "scope"}
	if err := scope.choose(answers); err != nil {
		return err
	}
	d.Brief.Scope = scope.Brief.Scope
	return nil
}

func (d *designDraft) discoverAnswer(text string) error {
	if useDefaults(text) || text == "not sure" {
		d.Focus = ""
		return nil
	}
	if d.Focus == "workflow" {
		for _, field := range strings.Split(text, ", ") {
			next, err := manualField(d.Design, field)
			if err != nil {
				return err
			}
			d.Design = next
		}
		d.Brief.Priorities = nil
		for _, field := range strings.Split(text, ", ") {
			d.Brief.Priorities = append(d.Brief.Priorities, initialLabel(field))
		}
		d.Focus = ""
		return nil
	}
	d.Brief.readScope(text)
	for _, p := range []struct{ term, name string }{
		{"review", "Statement review"}, {"payment", "Payment tracking"}, {"subscription monitoring", "Subscription monitoring"},
	} {
		if strings.Contains(text, p.term) && !slices.Contains(d.Brief.Priorities, p.name) {
			d.Brief.Priorities = append(d.Brief.Priorities, p.name)
		}
	}
	if len(d.Brief.Priorities) > 0 {
		next, err := localDesign("review credit card statements "+text, nil)
		if err != nil {
			return err
		}
		d.Design, d.Focus = next, ""
		return nil
	}
	if d.Focus == "scope" && len(d.Brief.Scope) > 0 {
		d.Focus = "priorities"
		return nil
	}
	next, err := manualField(d.Design, text)
	if err != nil {
		return errors.New("choose an option or give a short label for manual entry. No account details needed")
	}
	d.Design, d.Focus = next, ""
	return nil
}
