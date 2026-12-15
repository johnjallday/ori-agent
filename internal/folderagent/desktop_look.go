package folderagent

import "github.com/johnjallday/ori-agent/internal/folderlook"

const desktopNext = "Open the Workbench to resume work, keep reminders visible, review screenshots, clear space or teach me your preferences. No contents read or files moved. Setup is optional."

type DesktopLook struct {
	Binding     string `json:"binding"`
	Observation string `json:"observation,omitempty"`
}

func (s *Service) currentDesktopLook(r *Record) bool {
	if s.deps.EverydayListing == nil || r.DesktopLook == nil || r.AssignedLink != CreatedAnchorLink || r.Linked() {
		return false
	}
	a, ok := s.deps.EverydayListing(r.OwnerUserID, r.WorkspaceID)
	return ok && a.Owner == r.OwnerUserID && a.WorkspaceID == r.WorkspaceID && a.Agent == r.AgentName && a.Identity == r.LinkWitness && a.Review() == r.DesktopLook.Binding && s.KnownRootPolicy(a.Root) == folderlook.RootDesktop && s.currentStationRoot(a.Root, a.Identity)
}
