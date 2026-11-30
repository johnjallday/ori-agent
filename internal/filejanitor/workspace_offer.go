package filejanitor

import (
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecapability"
)

// WorkspaceOffer contains only what the drawer needs to compare visits. No
// path, permission, executable URL, or model-selected action crosses the seam.
type WorkspaceOffer struct {
	WorkspaceID string `json:"workspace_id"`
	Action      string `json:"action"`
	InstalledAt string `json:"installed_at,omitempty"`
	Wizard      bool   `json:"wizard,omitempty"`
}

// FilingOffer is observation only. In particular, do not run capability health
// probes or refresh the wizard: those can touch disk or record progress.
func (s *Service) FilingOffer(id, owner string) (WorkspaceOffer, error) {
	missing := setupErr(CodeWorkspaceMissing, "Filing is unavailable for this workspace.", "", nil)
	if s == nil || s.workspaces == nil {
		return WorkspaceOffer{}, missing
	}
	ws, err := s.readWorkspace(id)
	activeProject := func(w *workspace.Workspace) bool {
		return w != nil && w.ID == id && linkedSetupOwned(w, owner) && (w.Status == "" || w.Status == workspace.StatusActive) && !strings.EqualFold(w.Kind, "group")
	}
	if err != nil || !activeProject(ws) {
		return WorkspaceOffer{}, missing
	}
	primary, err := s.workspaces.Get(id)
	if err != nil || !activeProject(primary) {
		return WorkspaceOffer{}, missing
	}
	definition := workspacecapability.FileJanitorDefinition()
	install, installed := ws.GetInstalledCapability(definition.ID)
	current, present := primary.GetInstalledCapability(definition.ID)
	if installed != present || !current.InstalledAt.Equal(install.InstalledAt) || current.Version != install.Version {
		return WorkspaceOffer{}, missing
	}
	offer := WorkspaceOffer{WorkspaceID: id, Action: "add"}
	if !installed {
		return offer, nil
	}
	if install.Version != definition.Version || install.InstalledAt.IsZero() {
		return WorkspaceOffer{}, missing
	}
	offer.InstalledAt = install.InstalledAt.UTC().Format(time.RFC3339Nano)
	review, err := s.ReviewLinkedSetup(id, owner, "", false)
	if err != nil {
		return WorkspaceOffer{}, err
	}
	switch review.State {
	case "prepared", "configured":
		offer.Action = "review"
	case "no_candidate", "choose_folder", "review", "preparation_incomplete", "preparation_changed", "folder_unavailable", "folder_conflict", "revoked", "repair_required":
		offer.Action = "setup"
	default:
		return WorkspaceOffer{}, missing
	}
	if wizard := ws.SetupWizardSnapshot(); wizard != nil && !ws.IsSetupWizardReady() && review.State != "prepared" {
		for _, step := range wizard.Steps {
			if definition.Setup.MatchesAdapterID(step.Adapter) {
				offer.Action, offer.Wizard = "setup", true
				break
			}
		}
	}
	return offer, nil
}
