package workspaceapp

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Only this small, validated brief survives an interview turn. It belongs in
// the encrypted draft, not the active design, blueprint or manager history.
type interview struct {
	Collection string   `json:"collection"`
	Question   string   `json:"question"`
	Choices    []string `json:"replies"`
}

// A suggestion is data, never an operation. No provider-defined permissions,
// routines, programs, examples, field values, HTML or button actions.
type suggestion struct {
	Interview *interview
	Plan      *fieldPlan
	Source    string
}
type fieldPlan struct {
	Collection string `json:"collection"`
	Fields     []struct {
		Name string `json:"name"`
		Kind string `json:"kind"`
	} `json:"fields"`
	View    string `json:"view"`
	Lending string `json:"lending,omitempty"`
}

var unsafeSuggestion = regexp.MustCompile(`(?i)(?:[<>@/\\]|https?:|www\.|\b(?:passwords?|passcodes?|secrets?|api keys?|tokens?|credentials?|account numbers?|card numbers?|social security|your (?:address|email|phone|full name|pin)|sign in|log in|unlock|grant|authorize|approve|activate|install|payments?|transfer funds|delete|execute|access to|send me|upload|build it|use defaults|cancel design|pause)\b)`)

func displayText(s string, max int) bool {
	return s != "" && s == strings.TrimSpace(s) && utf8.RuneCountInString(s) <= max && strings.IndexFunc(s, func(r rune) bool { return !unicode.IsPrint(r) }) < 0 && !unsafeSuggestion.MatchString(s) && !forbiddenGoal(s)
}
func designLabel(s string) bool { return displayText(s, 40) && label.MatchString(s) }
func (q interview) valid() bool {
	if !designLabel(q.Collection) || !displayText(q.Question, 180) || unsupportedMedia.MatchString(strings.ToLower(q.Question)) || !strings.HasSuffix(q.Question, "?") || strings.Count(q.Question, "?") != 1 || len(q.Choices) < 2 || len(q.Choices) > 4 {
		return false
	}
	seen := map[string]bool{}
	for _, answer := range q.Choices {
		key := strings.ToLower(strings.TrimRight(answer, ".!?"))
		if key == "" || seen[key] || !displayText(answer, 80) || strings.Contains(answer, "?") || unsupportedMedia.MatchString(key) || slices.Contains([]string{"yes, apply", "cancel", "confirm", "other", "something else", "skip", "ask another way", "send this sentence", "keep local", "go back"}, key) {
			return false
		}
		seen[key] = true
	}
	return true
}

func (p fieldPlan) valid(stage string) bool {
	if !designLabel(p.Collection) || p.Fields == nil || len(p.Fields) > 5 || !slices.Contains([]string{"list", "dashboard"}, p.View) {
		return false
	}
	if stage == "direction" {
		if p.Lending != "yes" && p.Lending != "no" {
			return false
		}
	} else if p.Lending != "" || len(p.Fields) == 0 || stage == "compose" && len(p.Fields) < 2 {
		return false
	}
	seen := map[string]bool{}
	for _, f := range p.Fields {
		k := strings.ToLower(f.Name)
		if !designLabel(f.Name) || seen[k] || k == "lent out" || !slices.Contains([]string{"text", "date", "number", "check"}, f.Kind) {
			return false
		}
		seen[k] = true
	}
	return true
}

func initialLabel(name string) string {
	r, n := utf8.DecodeRuneInString(name)
	return string(unicode.ToUpper(r)) + name[n:]
}

// Keep explicit fields and every previously installed field. Only a new,
// generic tracker can replace the parser's provisional Name and Notes.
func (p fieldPlan) addFields(d Design) Design {
	d.Fields = slices.Clone(d.Fields)
	for _, f := range p.Fields {
		if slices.ContainsFunc(d.Fields, func(old Field) bool { return strings.EqualFold(old.Name, f.Name) }) {
			continue
		}
		d.Fields = append(d.Fields, Field{initialLabel(f.Name), f.Kind, false})
	}
	return d
}

func (p fieldPlan) compose(d Design) Design {
	d.Collection = initialLabel(p.Collection)
	if len(d.Fields) == 2 && d.Fields[1].Name == "Notes" {
		d.Fields = nil
	}
	d = p.addFields(d)
	// Every entry needs a readable identity, even for a numeric journal.
	first := slices.IndexFunc(d.Fields, func(f Field) bool { return f.Kind == "text" })
	if first < 0 {
		d.Fields = append([]Field{{"Name", "text", true}}, d.Fields...)
	} else {
		d.Fields[first].Required = true
	}
	d.Dashboard = d.Dashboard || p.View == "dashboard"
	return d
}

// Schemas describe host primitives, not a catalog of subjects or answers.
func responseShape(properties map[string]any, required ...string) map[string]any {
	return map[string]any{"type": "object", "properties": properties, "required": required, "additionalProperties": false}
}
func oneOf(values ...string) map[string]any { return map[string]any{"type": "string", "enum": values} }
func generation(stage, focus string) (string, map[string]any) {
	text := map[string]any{"type": "string"}
	switch stage {
	case "discover", "followup":
		system := "As a workspace designer, ask ONE short question about the owner’s workflow. Explore their purpose, not database fields. Give 2-4 different short possible answers that would change the design. Use their language, no values, personal info, commands, permissions or links. Collection: plural noun. JSON only."
		if stage == "followup" {
			system += " The first suggestions did not fit. Ask from a different angle. Do not repeat the previous question or replies."
		}
		switch focus {
		case "direction":
			system += " Separate incoming and outgoing lists are available if useful. Find out what belongs in this tracker."
		case "source":
			system += " Clarify manual entry versus fictional sample statements. No real accounts."
		}
		// Sorted schema keys are also the decoding order on some local engines.
		// Put the question before the replies so they actually answer it.
		return system, responseShape(map[string]any{"collection": text, "question": text, "replies": map[string]any{"type": "array", "items": text, "minItems": 2, "maxItems": 4}}, "collection", "question", "replies")
	case "source":
		return "Which source did they choose? manual for hand entry or samples for fictional issuers only. Otherwise clarify. JSON only.", responseShape(map[string]any{"source": oneOf("manual", "samples", "clarify")}, "source")
	case "compose", "revise", "direction":
		system := "Design one tracker around the owner's latest answer, even if it differs from the suggestions. Name the collection (plural). Give 2-5 useful fields including the subject. Labels: short generic words, letters and spaces only, no units or values. Choose dashboard for search or filtering, otherwise list. JSON only."
		minFields := 2
		if stage == "revise" {
			minFields = 1
			system = "Suggest only new fields needed by this requested change. One to five short generic labels, letters and spaces only. No values or private information. JSON only."
		}
		if stage == "direction" {
			minFields = 0
			system = "Design around the latest answer. If someone else takes the owner’s things, lending is yes. If only borrowing or uncertain, no. Keep existing fields. Suggest only useful additional fields for the answer, otherwise an empty array. Short generic labels, letters and spaces only. JSON only."
		}
		fields := map[string]any{"type": "array", "items": responseShape(map[string]any{"name": text, "kind": oneOf("text", "date", "number", "check")}, "name", "kind"), "minItems": minFields, "maxItems": 5}
		props := map[string]any{"collection": text, "fields": fields, "view": oneOf("list", "dashboard")}
		required := []string{"collection", "fields", "view"}
		if stage == "direction" {
			props["lending"] = oneOf("yes", "no")
			required = append(required, "lending")
		}
		return system, responseShape(props, required...)
	}
	return "", nil
}
