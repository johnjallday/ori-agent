package homeprofile

import (
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// SupportsStudio checks identity and the pinned declaration, not display copy.
func SupportsStudio(state *workspace.AssistantProgramState, declared Declared) bool {
	key := state.Key.Normalize()
	return key.PluginID == declared.PluginID && declared.Profile.SupportsStudio(declared.PluginID, key.ProgramID)
}

// StudioInput carries one answer, not a replacement profile or a grant.
type StudioInput struct {
	GuideRevision int64                      `json:"guide_revision,omitempty"`
	GuidedBy      string                     `json:"guided_by,omitempty"`
	RequestID     string                     `json:"request_id"`
	IfRevision    *int64                     `json:"if_revision"`
	DAWs          *workspace.StudioDAWs      `json:"daws"`
	Templates     *workspace.StudioTemplates `json:"templates"`
	Resources     *workspace.StudioResources `json:"resources"`
	Workflow      *workspace.StudioWorkflow  `json:"workflow"`
	Goal          *workspace.StudioGoal      `json:"goal"`
	Confirm       bool                       `json:"confirm"`
}

func studioApps(profile *workspace.HomeProfile) []Option {
	var apps []Option
	for _, tool := range folderdigest.Tools {
		if folderdigest.ProjectFormatForTool(tool.ToolID) == "" {
			continue
		}
		if row, ok := profile.App(tool.ToolID); ok && row.Hidden {
			continue
		}
		apps = append(apps, Option{Value: tool.ToolID, Label: tool.ToolName})
	}
	return apps
}

func (s *Service) SaveStudio(owner, id string, input StudioInput) (View, error) {
	count := 0
	for _, present := range []bool{input.DAWs != nil, input.Templates != nil, input.Resources != nil, input.Workflow != nil, input.Goal != nil, input.Confirm} {
		if present {
			count++
		}
	}
	if input.GuidedBy == "" && input.GuideRevision != 0 || input.GuidedBy != "" && !input.Confirm {
		return View{}, ErrInvalid
	}
	if input.IfRevision == nil || *input.IfRevision < 0 || count != 1 {
		return View{}, ErrInvalid
	}
	home, err := s.lookup(owner, id)
	if err != nil {
		return View{}, err
	}
	declared, ok := s.declared(home)
	if !ok || !SupportsStudio(home.GetAssistantProgramState(), declared) {
		return View{}, ErrNotDeclared
	}
	var signatures []Option
	if input.Workflow != nil || input.Confirm {
		signatures = s.timeSignatures(home)
	}
	state := home.GetAssistantProgramState()
	profile := state.GetHomeProfile()
	templates := input.Templates
	if profile != nil && (input.Confirm || input.Goal != nil) {
		// A goal can be the first edit to a confirmed short interview. Use the
		// same answers the write will resume, and validate under the catalog lock.
		d := profile.StudioDraft
		if d == nil && input.Goal != nil {
			d = profile.StudioAnswers()
		}
		if d != nil && (input.Confirm || d.Workflow == nil) {
			templates = d.Templates
		}
	}
	if templates == nil || len(templates.Picks) == 0 {
		return s.saveStudio(owner, id, home, input, signatures, nil)
	}
	var view View
	save := func() error {
		listing := s.studioListing(home, profile)
		var saveErr error
		view, saveErr = s.saveStudio(owner, id, home, input, signatures, listing)
		return saveErr
	}
	if s.deps.WithCatalogLock != nil {
		err = s.deps.WithCatalogLock(home, save)
	} else {
		err = save()
	}
	return view, err
}

func (s *Service) saveStudio(owner, id string, home *workspace.Workspace, input StudioInput, signatures []Option, listing *workspace.StudioListing) (View, error) {
	// Local enablement is independent of the Home record. Resolve it before
	// the store lock. The binding itself is rechecked inside the update.
	if input.GuidedBy != "" && (input.GuideRevision <= 0 || input.GuideRevision != home.GetAssistantProgramState().HomeBindings.StateRevision ||
		s.deps.StudioManager == nil || s.deps.StudioManager(home) != input.GuidedBy) {
		return View{}, ErrChanged
	}
	app, _ := s.templatesApp(home)
	linked := home.GetAssistantProgramState().LinkedProjectIDs
	tie := providerTie(home)
	action := "studio"
	if input.Confirm {
		action = "studio_confirm"
	}
	return s.write(owner, id, input.RequestID, action, input.IfRevision,
		func(current *workspace.Workspace, profile *workspace.HomeProfile, now time.Time) error {
			if providerTie(current) != tie || (listing != nil && !slices.Equal(linked, current.GetAssistantProgramState().LinkedProjectIDs)) {
				return ErrChanged
			}
			if input.Confirm {
				if input.GuidedBy != "" && (current.GetAssistantProgramState().HomeBindings.StateRevision != input.GuideRevision ||
					projectlibrary.BoundManagerName(current) != input.GuidedBy) {
					return ErrChanged
				}
				return confirmStudio(profile, app.AppID, listing, signatures, now)
			}
			if profile.StudioDraft == nil {
				profile.StudioDraft = profile.StudioAnswers()
			}
			if profile.StudioDraft == nil {
				profile.StudioDraft = &workspace.StudioDraft{}
			}
			d := profile.StudioDraft
			switch {
			case input.DAWs != nil:
				apps := studioApps(profile)
				for _, id := range input.DAWs.Apps {
					if !optionAllowed(apps, id) {
						return ErrInvalid
					}
				}
				d.DAWs = input.DAWs
			case !d.DAWs.Complete():
				return ErrInvalid
			case input.Templates != nil:
				d.Templates = input.Templates
				return validatePicks(d, app.AppID, listing)
			case d.Templates == nil:
				return ErrInvalid
			case input.Resources != nil:
				d.Resources = input.Resources
			case d.Resources == nil:
				return ErrInvalid
			case input.Workflow != nil:
				if sig := input.Workflow.TimeSignature; sig != "" && !optionAllowed(signatures, sig) && (profile.Defaults == nil || profile.Defaults.TimeSignature != sig) {
					return ErrInvalid
				}
				d.Workflow = input.Workflow
			case input.Goal != nil:
				if d.Workflow == nil {
					if err := validateStudioStart(d, app.AppID, listing); err != nil {
						return err
					}
				}
				d.Goal = input.Goal
			}
			return nil
		})
}
