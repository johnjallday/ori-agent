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
	if input.IfRevision == nil || *input.IfRevision < 0 || (input.DAWs == nil) == (input.Templates == nil) {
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
	var listing *workspace.StudioListing
	app, _ := s.templatesApp(home)
	if input.Templates != nil && len(input.Templates.Picks) > 0 {
		listing = s.studioListing(home, home.GetAssistantProgramState().GetHomeProfile())
	}
	tie := providerTie(home)
	return s.write(owner, id, input.RequestID, "studio", input.IfRevision,
		func(current *workspace.Workspace, profile *workspace.HomeProfile, _ time.Time) error {
			if providerTie(current) != tie {
				return ErrChanged
			}
			if profile.StudioDraft == nil {
				profile.StudioDraft = &workspace.StudioDraft{}
			}
			d := profile.StudioDraft
			if input.DAWs != nil {
				apps := studioApps(profile)
				for _, id := range input.DAWs.Apps {
					if !optionAllowed(apps, id) {
						return ErrInvalid
					}
				}
				d.DAWs = input.DAWs
			} else {
				if d.DAWs == nil {
					return ErrInvalid
				}
				d.Templates = input.Templates
				return validatePicks(d, app.AppID, listing)
			}
			return nil
		})
}
