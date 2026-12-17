package resourcecatalog

import "github.com/johnjallday/ori-agent/internal/workspace"

// ProfileTemplates is the owner's picker, not a Manager lookup. It uses only
// published observations of this Base's attached Studio, not an inspection.
// A nil listing means the catalog has not taken over the profile row yet.
func (s *Service) ProfileTemplates(owner, homeID, studioID string) (*workspace.StudioListing, error) {
	state, err := s.loadState(owner, studioID)
	if err != nil {
		return nil, err
	}
	if !state.ref.attached || state.ref.link == nil || state.ref.link.StationWorkspaceID != homeID {
		return nil, ErrNotFound
	}
	if state.declaration == nil {
		return nil, nil
	}
	for _, category := range state.declaration.Categories {
		if category.ProfileRow != ProfileRowTemplates {
			continue
		}
		status := state.categoryView(category).State
		if status == CategoryNotInspected {
			return nil, nil
		}
		listing := &workspace.StudioListing{Source: "catalog", Partial: status == CategoryPartial}
		if !state.status.Available || (status != CategoryInspected && status != CategoryPartial) {
			listing.Unavailable = true
			return listing, nil
		}
		entries := map[string]EntryRecord{}
		for _, entry := range state.observations.Entries {
			if entry.Category == category.ID && entry.State == EntryPresent && state.access(entry) == AccessCurrent {
				entries[entry.EntryID] = entry
			}
		}
		for _, row := range state.matching(Query{Category: category.ID, State: EntryPresent}) {
			entry, ok := entries[row.EntryID]
			if !ok {
				continue
			}
			grant := grantSource(state.grants, row.SourceID)
			if len(listing.Projects)+len(listing.Tracks) >= workspace.HomeProfileMaxTemplates {
				listing.Partial = true
				break
			}
			switch row.Kind {
			case "project_template":
				name := row.Name + " · " + row.SourceLabel
				if row.IdentityHint != "" {
					name += " · " + row.IdentityHint
				}
				key := workspace.StudioTemplateKey("catalog", studioID, state.grants.LinkID, grant.ApprovedRevision, row.EntryID, row.Name, entry.ModifiedAt)
				listing.Projects = append(listing.Projects, workspace.StudioOption{Key: key, Name: name})
			case "track_template":
				listing.Tracks = append(listing.Tracks, row.Name)
			}
		}
		return listing, nil
	}
	return nil, nil
}
