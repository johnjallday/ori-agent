package homeprofile

import (
	"slices"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// View is the Home card: the rows the Home's package declares, the stored
// values, and what the owner can do right now.
type View struct {
	// Available is false for a Home whose installed package declares no
	// profile. Nothing else is set then.
	Available bool `json:"available"`
	// ReadOnly means the Home's provider is unavailable for changes: values
	// stay readable and every control is off.
	ReadOnly bool                                `json:"read_only"`
	Title    string                              `json:"title,omitempty"`
	Intro    string                              `json:"intro,omitempty"`
	Fields   []projecttemplates.HomeProfileField `json:"fields,omitempty"`
	// Revision is the stored record's revision, 0 before the Home has one. A
	// save names it back as if_revision.
	Revision int64 `json:"revision"`
	// Profile is the stored record without its request receipts; nil before
	// anything was detected or saved.
	Profile             *workspace.HomeProfile            `json:"profile"`
	StudioAnswers       *workspace.StudioDraft            `json:"studio_answers,omitempty"`
	StudioApps          []Option                          `json:"studio_apps,omitempty"`
	StudioManager       string                            `json:"studio_manager,omitempty"`
	StudioFolder        *StudioFolder                     `json:"studio_folder,omitempty"`
	StudioTemplateStart bool                              `json:"studio_template_start,omitempty"`
	StudioQuestions     *projecttemplates.StudioQuestions `json:"studio_questions,omitempty"`
	StudioListing       *workspace.StudioListing          `json:"studio_listing,omitempty"`
	StudioRead          *TemplatesState                   `json:"studio_read,omitempty"`
	// Choices are the values the defaults row may take.
	Choices *Choices `json:"choices,omitempty"`
	// Templates is the templates row's state: which application it is for and
	// what the owner can do next. The list itself is in Profile.
	Templates *TemplatesState `json:"templates,omitempty"`
	// FactsOperation says whether an installed project plugin offers a facts
	// operation for this Home.
	FactsOperation bool `json:"facts_operation"`
	// Replayed is true when this response repeats an earlier request_id.
	Replayed bool `json:"replayed,omitempty"`
}

// StudioFolder is a destination, not permission. Only the Studio catalog
// receives a chosen path; neither a draft nor the confirmed profile stores it.
type StudioFolder struct {
	Label      string `json:"label"`
	Category   string `json:"category"`
	StudioID   string `json:"studio_id,omitempty"`
	URL        string `json:"url,omitempty"`
	TemplateID string `json:"template_id,omitempty"`
}

// Choices lists what each part of the new-project defaults may be set to.
type Choices struct {
	MinTempo       int      `json:"min_tempo"`
	MaxTempo       int      `json:"max_tempo"`
	TimeSignatures []Option `json:"time_signatures"`
	SampleRates    []int    `json:"sample_rates"`
	BitDepths      []int    `json:"bit_depths"`
}

func (s *Service) view(home *workspace.Workspace, state *workspace.AssistantProgramState) View {
	declared, ok := s.declared(home)
	if !ok {
		return View{}
	}
	view := View{
		Available: true, ReadOnly: !s.writable(home),
		Title: declared.Profile.Title, Intro: declared.Profile.Intro,
		Fields: append([]projecttemplates.HomeProfileField(nil), declared.Profile.Fields...),
	}
	profile := state.GetHomeProfile()
	if SupportsStudio(state, declared) {
		view.StudioQuestions = declared.Profile.StudioQuestions
		view.StudioApps = studioApps(profile)
		view.StudioAnswers = profile.StudioAnswers()
		view.StudioListing = s.studioListing(home, profile)
		read := s.templatesState(home, studioReadProfile(profile))
		view.StudioRead = &read
		if !view.ReadOnly && s.deps.StudioManager != nil {
			view.StudioManager = s.deps.StudioManager(home)
		}
		answers := view.StudioAnswers
		if profile != nil && profile.StudioDraft != nil {
			answers = profile.StudioDraft
		}
		if !view.ReadOnly && s.deps.StudioFolder != nil && answers != nil && answers.DAWs.Complete() && slices.Contains(answers.DAWs.Apps, read.AppID) {
			view.StudioFolder = s.deps.StudioFolder(home)
		}
		view.StudioTemplateStart = answers != nil && answers.Templates.DescribesStart() &&
			validatePicks(answers, read.AppID, view.StudioListing) == nil
	}
	if app, ok := s.templatesApp(home); ok {
		view.FactsOperation = app.OperationAvailable
	}
	if declared.Profile.Declares(projecttemplates.HomeProfileKindTemplates) {
		templates := s.templatesState(home, profile)
		view.Templates = &templates
	}
	if profile != nil {
		view.Revision = profile.Revision
		profile.Requests = nil
		view.Profile = profile
	}
	if declared.Profile.Declares(projecttemplates.HomeProfileKindDefaults) {
		signatures := s.timeSignatures(home)
		if signatures == nil {
			signatures = []Option{}
		}
		view.Choices = &Choices{
			MinTempo: workspace.HomeProfileMinTempo, MaxTempo: workspace.HomeProfileMaxTempo,
			TimeSignatures: signatures,
			SampleRates:    append([]int(nil), workspace.HomeProfileSampleRates...),
			BitDepths:      append([]int(nil), workspace.HomeProfileBitDepths...),
		}
	}
	return view
}
