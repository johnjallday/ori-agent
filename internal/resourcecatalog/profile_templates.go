package resourcecatalog

import (
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// WithProfileLock holds the same data locks used by grant changes and
// publication. The callback resolves the listing again before saving picks;
// it must not start inspections or change grants. No catalog files are written.
func (s *Service) WithProfileLock(owner, homeID string, studios []string, save func() error) error {
	ids := slices.Clone(studios)
	slices.Sort(ids)
	for _, id := range slices.Compact(ids) {
		ref, err := s.resolveStudio(owner, id)
		if err != nil || !ref.attached || ref.link.StationWorkspaceID != homeID {
			return ErrNotFound
		}
		next := save
		save = func() error { return withLock(ref.paths.dataDir, next) }
	}
	return save()
}

// ProfileTemplates is the owner's picker, not a Manager lookup. It uses only
// published observations of this Base's attached Studio, not an inspection.
// A nil listing means the catalog has not taken over the profile row yet.
func (s *Service) ProfileTemplates(owner, homeID, studioID string, keep ...workspace.StudioPick) (*workspace.StudioListing, error) {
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
		g := state.grants
		if !state.status.Available || (status != CategoryInspected && status != CategoryPartial) ||
			!state.hasGrants || g.OwnerUserID != normalizedOwner(owner) || g.StudioWorkspaceID != studioID ||
			g.LinkID != state.ref.link.ID || g.Provider != state.status.Catalog {
			listing.Unavailable = true
			return listing, nil
		}
		state.fillTemplatePicker(listing, category.ID, keep)
		return listing, nil
	}
	return nil, nil
}

func (c catalogState) fillTemplatePicker(listing *workspace.StudioListing, category string, keep []workspace.StudioPick) {
	entries := map[string]EntryRecord{}
	labels := map[string]int{}
	for _, entry := range c.observations.Entries {
		if entry.Category == category && entry.State == EntryPresent && c.access(entry) == AccessCurrent {
			entries[entry.EntryID] = entry
		}
	}
	for _, source := range c.grants.Sources {
		if source.Category == category && source.Active() {
			labels[strings.ToLower(source.Label)]++
		}
	}
	wanted := map[string]bool{}
	for _, pick := range keep {
		wanted[pick.Key] = true
	}
	// Reserve space for current picks even if more names now sort ahead of
	// them. Track names have a separate budget and never crowd out projects.
	var other []workspace.StudioOption
	const limit = workspace.HomeProfileMaxTemplates
	for _, row := range c.matching(Query{Category: category, State: EntryPresent}) {
		entry, ok := entries[row.EntryID]
		if !ok {
			continue
		}
		grant := grantSource(c.grants, row.SourceID)
		switch row.Kind {
		case "project_template":
			name := row.Name + " · " + row.SourceLabel
			if labels[strings.ToLower(grant.Label)] > 1 {
				name += " · " + grant.Location
			}
			if row.IdentityHint != "" {
				name += " · " + row.IdentityHint
			}
			key := workspace.StudioTemplateKey("catalog", c.grants.StudioWorkspaceID, c.grants.LinkID, grant.ApprovedRevision, grant.ApprovedAt, row.EntryID, row.Name, entry.ModifiedAt, entry.PresentSince)
			option := workspace.StudioOption{Key: key, Name: name}
			if wanted[key] {
				listing.Projects = append(listing.Projects, option)
			} else if len(other) < limit {
				other = append(other, option)
			} else {
				listing.Partial = true
			}
		case "track_template":
			if len(listing.Tracks) < limit {
				listing.Tracks = append(listing.Tracks, row.Name)
			} else {
				listing.Partial = true
			}
		}
	}
	listing.Projects = append(listing.Projects, other...)
	if len(listing.Projects) > limit {
		listing.Partial = true
		listing.Projects = listing.Projects[:limit]
	}
}
