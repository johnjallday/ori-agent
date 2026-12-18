package homeprofile

import (
	"slices"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (s *Service) atRevision(p *workspace.HomeProfile) bool {
	var revision int64
	if p != nil {
		revision = p.Revision
	}
	return s.studioRevision == nil || *s.studioRevision == revision
}

// Only the interview's explicit review may use its unconfirmed primary;
// the ordinary card continues to use the saved primary. No DAW is confirmed
// by listing names, and the normal detected/hidden checks still apply.
func studioReadProfile(p *workspace.HomeProfile) *workspace.HomeProfile {
	if p == nil || p.StudioDraft == nil || p.StudioDraft.DAWs == nil {
		return p
	}
	copy := *p
	copy.MainApp = nil
	if id := p.StudioDraft.DAWs.Primary; id != "" {
		copy.MainApp = &workspace.HomeProfileMainApp{ID: id}
	}
	return &copy
}

func (s *Service) studioListing(home *workspace.Workspace, p *workspace.HomeProfile) *workspace.StudioListing {
	if s.deps.CatalogTemplates != nil {
		if catalog := s.deps.CatalogTemplates(home); catalog != nil {
			return catalog
		}
	}
	listing := &workspace.StudioListing{Source: "profile"}
	if p == nil || p.Templates == nil || !p.Templates.Consent.Active() {
		return listing
	}
	t := p.Templates
	app, ok := s.templatesApp(home)
	row, listed := p.App(t.AppID)
	if !ok || !app.OperationAvailable || !app.PluginInstalled || !listed || row.Hidden || t.AppID != app.AppID || t.Problem != "" {
		listing.Unavailable = true
		return listing
	}
	listing.Partial = t.Truncated
	for _, item := range t.Items {
		if item.Kind == workspace.HomeProfileTemplateTrack {
			listing.Tracks = append(listing.Tracks, item.Name)
			continue
		}
		key := workspace.StudioTemplateKey("profile", t.AppID, t.Consent, item)
		listing.Projects = append(listing.Projects, workspace.StudioOption{Key: key, Name: item.Name})
	}
	return listing
}

// A preferred project with an owner-supplied use answers how a song starts.
// It says nothing about the contents of the template or new-song defaults.
func validateStudioStart(d *workspace.StudioDraft, appID string, listing *workspace.StudioListing) error {
	if d.Workflow == nil && !d.Templates.DescribesStart() {
		return ErrInvalid
	}
	return validatePicks(d, appID, listing)
}

func validatePicks(d *workspace.StudioDraft, appID string, listing *workspace.StudioListing) error {
	if d.Templates == nil || len(d.Templates.Picks) == 0 {
		return nil
	}
	if d.DAWs == nil || !slices.Contains(d.DAWs.Apps, appID) || listing == nil || !listing.Matches(d.Templates.Picks) {
		return ErrChanged
	}
	return nil
}
