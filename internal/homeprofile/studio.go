package homeprofile

import (
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// SupportsStudio checks identity and the pinned declaration, not display copy.
func SupportsStudio(state *workspace.AssistantProgramState, declared Declared) bool {
	key := state.Key.Normalize()
	return declared.PluginID == "music-project-management" && key.PluginID == declared.PluginID &&
		key.ProgramID == "music-producer-assistant" && declared.Profile.Declares(workspace.HomeProfileKindApps) &&
		declared.Profile.Declares(workspace.HomeProfileKindMainApp) && declared.Profile.Declares(workspace.HomeProfileKindTemplates) &&
		declared.Profile.Declares(workspace.HomeProfileKindDefaults)
}

// StudioInput carries one answer, not a replacement profile or a grant.
type StudioInput struct {
	RequestID  string                     `json:"request_id"`
	IfRevision *int64                     `json:"if_revision"`
	DAWs       *workspace.StudioDAWs      `json:"daws"`
	Templates  *workspace.StudioTemplates `json:"templates"`
	Resources  *workspace.StudioResources `json:"resources"`
	Workflow   *workspace.StudioWorkflow  `json:"workflow"`
	Goal       *workspace.StudioGoal      `json:"goal"`
	Confirm    bool                       `json:"confirm"`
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
	var listing *workspace.StudioListing
	app, _ := s.templatesApp(home)
	if input.Confirm || (input.Templates != nil && len(input.Templates.Picks) > 0) {
		listing = s.studioListing(home, home.GetAssistantProgramState().GetHomeProfile())
	}
	tie := providerTie(home)
	action := "studio"
	if input.Confirm {
		action = "studio_confirm"
	}
	return s.write(owner, id, input.RequestID, action, input.IfRevision,
		func(current *workspace.Workspace, profile *workspace.HomeProfile, now time.Time) error {
			if providerTie(current) != tie {
				return ErrChanged
			}
			if input.Confirm {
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
			case d.DAWs == nil:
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
			case d.Workflow == nil:
				return ErrInvalid
			case input.Goal != nil:
				d.Goal = input.Goal
			}
			return nil
		})
}
