package projecttemplates

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// HomeExperience is one inert contribution. A package can omit it entirely.
// Neither the page bridge nor the durable program receives any of these fields.
type HomeExperience struct {
	SchemaVersion  int                `json:"schema_version"`
	Artwork        HomeArtwork        `json:"artwork"`
	SetupIntro     HomeSetupIntro     `json:"setup_intro"`
	Overview       HomeOverview       `json:"overview"`
	ManagerActions HomeManagerActions `json:"manager_actions"`
}

type HomeArtwork struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
	Alt    string `json:"alt"`
	// VerifiedPNG is populated by the package inspector only. It is never
	// accepted from a manifest, serialized in the registry or part of the pin.
	VerifiedPNG string `json:"-"`
}

type HomeSetupIntro struct {
	Title    string   `json:"title"`
	Intro    string   `json:"intro"`
	Benefits []string `json:"benefits"`
}

type HomeOverview struct {
	Welcome string           `json:"welcome"`
	Intro   string           `json:"intro"`
	Panels  []string         `json:"panels"`
	Active  string           `json:"active"`
	Recent  string           `json:"recent"`
	Team    string           `json:"team"`
	Other   string           `json:"other"`
	Empty   string           `json:"empty"`
	Stages  []HomeStageLabel `json:"stages"`
}

type HomeStageLabel struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

type HomeManagerActions struct {
	Suggestions []HomeSuggestion `json:"suggestions"`
	DefaultGoal string           `json:"default_goal"`
	Steps       []string         `json:"steps"`
}

type HomeSuggestion struct {
	Evidence string `json:"evidence"`
	Action   string `json:"action"`
	Title    string `json:"title"`
	Label    string `json:"label"`
}

func (e *HomeExperience) Clone() *HomeExperience {
	if e == nil {
		return nil
	}
	copy := *e
	copy.SetupIntro.Benefits = slices.Clone(e.SetupIntro.Benefits)
	copy.Overview.Panels = slices.Clone(e.Overview.Panels)
	copy.Overview.Stages = slices.Clone(e.Overview.Stages)
	copy.ManagerActions.Suggestions = slices.Clone(e.ManagerActions.Suggestions)
	copy.ManagerActions.Steps = slices.Clone(e.ManagerActions.Steps)
	return &copy
}

var (
	homeArtworkPath = regexp.MustCompile(`^artwork/[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.png$`)
	homeArtworkHash = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// Only Ori interprets evidence. No selectors, expressions or executable
// handlers are accepted. The declaration controls the order of eligible offers.
var homeActions = map[string]string{
	"open_goal": "recap", "no_active": "choose_active",
	"recap": "plan_session", "priority": "plan_session",
	"next_action": "plan_session", "active": "plan_session",
	"details_available": "review_details",
}

func homeCopy(limit int, values ...string) bool {
	for _, text := range values {
		if text == "" || text != strings.TrimSpace(text) || !utf8.ValidString(text) || utf8.RuneCountInString(text) > limit ||
			strings.ContainsAny(text, "<>{}/\\") ||
			strings.ContainsFunc(text, func(r rune) bool {
				return unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) || r == '\u2028' || r == '\u2029'
			}) {
			return false
		}
	}
	return true
}

func distinctHomeLines(limit int, lines []string) bool {
	for i, line := range lines {
		if slices.Contains(lines[:i], line) {
			return false
		}
	}
	return homeCopy(limit, lines...)
}

// KnownProjectStage is the vocabulary already used by library records and
// filters. A provider can label these identifiers without changing a record.
func KnownProjectStage(id string) bool {
	switch id {
	case "idea", "writing", "recording", "editing", "mixing", "mastering":
		return true
	}
	return false
}

func (e *HomeExperience) Validate() error {
	if e == nil {
		return nil
	}
	invalid := func(field string) error {
		return fmt.Errorf("%w: invalid Base experience %s", ErrInvalidAssistantProgram, field)
	}
	a, intro, overview, manager := e.Artwork, e.SetupIntro, e.Overview, e.ManagerActions
	if e.SchemaVersion != 1 {
		return invalid("version")
	}
	if !homeArtworkPath.MatchString(a.Path) || !homeArtworkHash.MatchString(a.SHA256) || !homeCopy(240, a.Alt) {
		return invalid("artwork")
	}
	if !homeCopy(120, intro.Title) || !homeCopy(240, intro.Intro) || len(intro.Benefits) < 1 || len(intro.Benefits) > 3 ||
		!distinctHomeLines(120, intro.Benefits) {
		return invalid("introduction")
	}
	if !homeCopy(120, overview.Welcome, overview.Active, overview.Recent, overview.Team, overview.Other, overview.Empty) ||
		!homeCopy(240, overview.Intro) || len(overview.Panels) != 2 || !slices.Contains(overview.Panels, "projects") || !slices.Contains(overview.Panels, "team") ||
		len(overview.Stages) < 1 || len(overview.Stages) > 6 {
		return invalid("overview")
	}
	stages := map[string]bool{}
	for _, stage := range overview.Stages {
		if !KnownProjectStage(stage.ID) {
			return invalid("stage id")
		}
		if stages[stage.ID] || !homeCopy(40, stage.Label) {
			return invalid("stage label")
		}
		stages[stage.ID] = true
	}
	if !homeCopy(120, manager.DefaultGoal) || len(manager.Steps) != 3 || !distinctHomeLines(100, manager.Steps) ||
		len(manager.Suggestions) == 0 || len(manager.Suggestions) > len(homeActions) {
		return invalid("manager actions")
	}
	seen := map[string]bool{}
	for _, offer := range manager.Suggestions {
		if seen[offer.Evidence] || offer.Action == "" || homeActions[offer.Evidence] != offer.Action || !homeCopy(120, offer.Title, offer.Label) {
			return invalid("suggestion")
		}
		seen[offer.Evidence] = true
	}
	return nil
}
