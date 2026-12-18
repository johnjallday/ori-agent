package projecttemplates

import (
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

const (
	HomeProfileSchemaVersion = 1
	// HomeProfileMaxFields is one row per host-known kind.
	HomeProfileMaxFields = 4

	homeProfileMaxTitle = 60
	homeProfileMaxIntro = 240
	homeProfileMaxLabel = 40
)

// The four kinds of row a Home profile card can have. The host owns what each
// one stores, detects and renders; a package only chooses which to show, in
// what order and under which words.
const (
	HomeProfileKindApps      = workspace.HomeProfileKindApps
	HomeProfileKindMainApp   = workspace.HomeProfileKindMainApp
	HomeProfileKindTemplates = workspace.HomeProfileKindTemplates
	HomeProfileKindDefaults  = workspace.HomeProfileKindDefaults
)

// HomeProfileDeclaration is the optional closed `home_profile` section of a
// Home declaration: the title, introduction and row labels of the Home's
// profile card and optional studio interview words. Only inert display data: no
// path, URL, operation, route or command.
type HomeProfileDeclaration struct {
	SchemaVersion   int                `json:"schema_version"`
	Title           string             `json:"title"`
	Intro           string             `json:"intro"`
	Fields          []HomeProfileField `json:"fields"`
	StudioQuestions *StudioQuestions   `json:"studio_questions,omitempty"`
}

// StudioQuestions supplies wording only. The host fixes the steps, answer IDs,
// access disclosures and actions. A package cannot add a control or a grant.
type StudioQuestions struct {
	MainDAW         string                `json:"main_daw"`
	OtherDAWs       string                `json:"other_daws"`
	Templates       string                `json:"templates"`
	TemplatePicks   string                `json:"template_picks"`
	TemplateAnswers StudioTemplateAnswers `json:"template_answers"`
	Resources       string                `json:"resources"`
	Workflow        string                `json:"workflow"`
	Goal            string                `json:"goal"`
	Review          string                `json:"review"`
}

type StudioTemplateAnswers struct {
	Uses       string `json:"uses_templates"`
	Interested string `json:"wants_to_try_templates"`
	Scratch    string `json:"scratch"`
}

func (q StudioQuestions) valid() bool {
	a := q.TemplateAnswers
	return distinctHomeLines(120, []string{q.MainDAW, q.OtherDAWs, q.Templates, q.TemplatePicks, q.Resources, q.Workflow, q.Goal, q.Review}) &&
		distinctHomeLines(60, []string{a.Uses, a.Interested, a.Scratch})
}

// SupportsStudio identifies the Music Base by its package and program, not by
// any of the display words. Older compatible profiles need no question block.
func (d *HomeProfileDeclaration) SupportsStudio(pluginID, programID string) bool {
	return pluginID == "music-project-management" && programID == "music-producer-assistant" &&
		d.Declares(HomeProfileKindApps) && d.Declares(HomeProfileKindMainApp) &&
		d.Declares(HomeProfileKindTemplates) && d.Declares(HomeProfileKindDefaults)
}

// HomeProfileField is one declared row.
type HomeProfileField struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	Label string `json:"label"`
}

// Clone returns a deep copy.
func (d *HomeProfileDeclaration) Clone() *HomeProfileDeclaration {
	if d == nil {
		return nil
	}
	clone := *d
	clone.Fields = append([]HomeProfileField(nil), d.Fields...)
	if d.StudioQuestions != nil {
		questions := *d.StudioQuestions
		clone.StudioQuestions = &questions
	}
	return &clone
}

// Declares reports whether the card has a row of this kind.
func (d *HomeProfileDeclaration) Declares(kind string) bool {
	if d == nil {
		return false
	}
	for _, field := range d.Fields {
		if field.Kind == kind {
			return true
		}
	}
	return false
}

// Label returns the declared label of the row of this kind, or "".
func (d *HomeProfileDeclaration) Label(kind string) string {
	if d == nil {
		return ""
	}
	for _, field := range d.Fields {
		if field.Kind == kind {
			return field.Label
		}
	}
	return ""
}

func knownHomeProfileKind(kind string) bool {
	switch kind {
	case HomeProfileKindApps, HomeProfileKindMainApp, HomeProfileKindTemplates, HomeProfileKindDefaults:
		return true
	}
	return false
}

// normalizeHomeProfileDeclaration validates and canonicalizes the section in
// place. Unknown keys are already refused by the manifest decoder.
func normalizeHomeProfileDeclaration(profile *HomeProfileDeclaration) error {
	if profile == nil {
		return nil
	}
	invalid := func(what string) error {
		return fmt.Errorf("%w: home_profile %s", ErrInvalidAssistantProgram, what)
	}
	if profile.SchemaVersion != HomeProfileSchemaVersion {
		return invalid("schema_version must be 1")
	}
	var err error
	if profile.Title, err = homeProfileText("title", profile.Title, homeProfileMaxTitle); err != nil {
		return err
	}
	if profile.Intro, err = homeProfileText("intro", profile.Intro, homeProfileMaxIntro); err != nil {
		return err
	}
	if len(profile.Fields) == 0 || len(profile.Fields) > HomeProfileMaxFields {
		return invalid("needs one to four fields")
	}
	if q := profile.StudioQuestions; q != nil && (len(profile.Fields) != HomeProfileMaxFields || !q.valid()) {
		return invalid("studio_questions requires all four rows and complete, distinct plain-text questions and answers")
	}
	ids := make(map[string]struct{}, len(profile.Fields))
	kinds := make(map[string]struct{}, len(profile.Fields))
	for index := range profile.Fields {
		field := &profile.Fields[index]
		if field.ID != strings.ToLower(strings.TrimSpace(field.ID)) || !assistantProgramIDPattern.MatchString(field.ID) {
			return invalid(fmt.Sprintf("field %d has an invalid id", index))
		}
		if _, duplicate := ids[field.ID]; duplicate {
			return invalid(fmt.Sprintf("field id %q is duplicated", field.ID))
		}
		ids[field.ID] = struct{}{}
		if !knownHomeProfileKind(field.Kind) {
			return invalid(fmt.Sprintf("field %q has an unknown kind", field.ID))
		}
		if _, duplicate := kinds[field.Kind]; duplicate {
			return invalid(fmt.Sprintf("kind %q is declared twice", field.Kind))
		}
		kinds[field.Kind] = struct{}{}
		if field.Label, err = homeProfileText("label", field.Label, homeProfileMaxLabel); err != nil {
			return err
		}
	}
	return nil
}

// homeProfileText accepts one line of plain text of 1 to limit characters.
func homeProfileText(field, value string, limit int) (string, error) {
	value = strings.TrimSpace(value)
	invalid := func(what string) error {
		return fmt.Errorf("%w: home_profile %s %s", ErrInvalidAssistantProgram, field, what)
	}
	if value == "" {
		return "", invalid("is required")
	}
	if !utf8.ValidString(value) {
		return "", invalid("is not valid UTF-8")
	}
	if utf8.RuneCountInString(value) > limit {
		return "", invalid(fmt.Sprintf("exceeds %d characters", limit))
	}
	if strings.Contains(value, "://") || strings.ContainsFunc(value, unicode.IsControl) {
		return "", invalid("contains a URL or a control character")
	}
	return value, nil
}
