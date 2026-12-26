package projectlibrary

import (
	"cmp"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// HomeOverview is an owner-only, bounded view. It is deliberately separate
// from SearchRow and the sandboxed dashboard bridge. Private session text is
// confined to the evidence for the selected project.
type HomeOverview struct {
	Revision      int64 `json:"revision"`
	Total         int   `json:"total"`
	Active        int   `json:"active"`
	LinkedFolders int   `json:"linked_folders"`
	// Formats with an accessible, listed source, for host-owned tool suggestions.
	ListedFormats map[string]bool `json:"-"`
	// Held counts the songs the owner put on hold. A Base with none active and
	// some on hold is paused, not new: its workspaces and history are kept.
	Held     int               `json:"held"`
	Projects []OverviewProject `json:"projects"`
	Offers   []OverviewOffer   `json:"offers"`
}

type OverviewProject struct {
	Availability string     `json:"availability"`
	ID           string     `json:"id"`
	Name         string     `json:"name"`
	Stage        string     `json:"stage,omitempty"`
	Status       string     `json:"status,omitempty"`
	NextAction   string     `json:"next_action,omitempty"`
	Priority     *int       `json:"priority,omitempty"`
	Format       string     `json:"format,omitempty"`
	App          string     `json:"app,omitempty"`
	LastSavedAt  *time.Time `json:"last_saved_at,omitempty"`
	Facts        *SongFacts `json:"facts,omitempty"`
	// OnMap says the song has its own workspace on the Base's Map: its link is
	// connected. A song on hold keeps it.
	OnMap bool `json:"on_map,omitempty"`
}

type OverviewOffer struct {
	projecttemplates.HomeSuggestion
	Project *OverviewProject `json:"project,omitempty"`
	Session *OverviewSession `json:"session,omitempty"`
}

type OverviewSession struct {
	ID       string `json:"id"`
	Revision int64  `json:"revision"`
	Goal     string `json:"goal"`
	Minutes  int    `json:"time_minutes,omitempty"`
	Recap    string `json:"recap,omitempty"`
	Next     string `json:"next_action,omitempty"`
}

func (s *Store) HomeOverview(scope Scope, suggestions []projecttemplates.HomeSuggestion, detailsAvailable bool) (HomeOverview, error) {
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return HomeOverview{}, err
	}
	linked := make(map[string]bool, len(state.LinkedProjectIDs))
	for _, id := range state.LinkedProjectIDs {
		linked[id] = true
	}
	// On the Map only through the same verified link the song list reads.
	row := func(entry Entry, roots map[string]Root, inactive map[string]bool, factsOn bool) SearchRow {
		return s.projectSearchRowInRoot(scope, entry, roots, linked, inactive, "", factsOn)
	}
	return homeOverview(doc, state, suggestions, detailsAvailable, row), nil
}

type overviewRow func(entry Entry, roots map[string]Root, inactive map[string]bool, factsOn bool) SearchRow

func homeOverview(doc Document, state *workspace.AssistantProgramState, suggestions []projecttemplates.HomeSuggestion, detailsAvailable bool, readRow overviewRow) HomeOverview {
	if readRow == nil {
		readRow = func(entry Entry, roots map[string]Root, inactive map[string]bool, factsOn bool) SearchRow {
			return catalogRow(entry, roots, inactive, "", factsOn)
		}
	}
	roots := make(map[string]Root, len(doc.Roots))
	for _, r := range doc.Roots {
		roots[r.ID] = r
	}
	inactive := map[string]bool{}
	for _, id := range state.ProjectLibraryInactiveRoots {
		inactive[id] = true
	}
	latest := map[string]*StudioSession{}
	for i := range doc.Sessions {
		note := &doc.Sessions[i]
		if note.State != "accepted" {
			continue
		}
		if newerSession(note, latest[note.EntryID]) {
			latest[note.EntryID] = note
		}
	}
	result := HomeOverview{Revision: doc.Revision, Projects: []OverviewProject{}, Offers: []OverviewOffer{}, ListedFormats: map[string]bool{}}
	for _, root := range roots {
		if root.RevokedAt == nil && !inactive[root.ID] {
			result.LinkedFolders++
		}
	}
	var active, recent []OverviewProject
	var goal *OverviewProject
	var open *StudioSession
	factsOn := state.GetSongDetailsConsent().Active()
	for _, entry := range doc.KeptEntries() {
		row := readRow(entry, roots, inactive, factsOn)
		p := OverviewProject{
			ID: entry.ID, Name: row.Name, Stage: entry.Fields.Stage, Status: entry.Fields.Status,
			NextAction: entry.Fields.NextAction, Priority: entry.Fields.Priority,
			Availability: row.Availability, Format: row.Format, App: row.App, LastSavedAt: row.LastSavedAt, Facts: row.Facts,
			OnMap: row.Connection == "connected",
		}
		result.Total++
		if row.Connection == "catalog_only" && row.Availability == "available" && row.Format != "" {
			result.ListedFormats[row.Format] = true
		}
		switch p.Status {
		case "active":
			active = append(active, p)
		case "on_hold":
			result.Held++
		}
		if p.LastSavedAt != nil {
			recent = append(recent, p)
		}
		// A plan is its own focus. Planning does not mark a project active.
		if note := latest[p.ID]; note != nil && note.Recap == "" && newerSession(note, open) {
			open, goal = note, &p
		}
	}
	// A file timestamp orders only the recently saved panel. Choose between
	// otherwise equal active projects by name and id, never by file activity.
	slices.SortFunc(active, compareOverviewNames)
	result.Active = len(active)
	eligible := map[string]OverviewOffer{}
	if open != nil {
		eligible["open_goal"] = projectOffer(goal, open)
	}
	if len(active) == 0 {
		if result.Total > 0 {
			eligible["no_active"] = OverviewOffer{}
		}
		slices.SortFunc(recent, func(a, b OverviewProject) int {
			if d := b.LastSavedAt.Compare(*a.LastSavedAt); d != 0 {
				return d
			}
			return compareOverviewNames(a, b)
		})
		result.Projects = append(result.Projects, recent[:min(5, len(recent))]...)
	} else {
		result.Projects = append(result.Projects, active[:min(5, len(active))]...)
		eligible["active"] = projectOffer(&active[0], nil)
		var recap *StudioSession
		var priority *int
		for i := range active {
			p := &active[i]
			if p.Priority != nil && (priority == nil || *p.Priority > *priority) {
				priority = p.Priority
				eligible["priority"] = projectOffer(p, nil)
			}
			if _, ok := eligible["next_action"]; !ok && p.NextAction != "" {
				eligible["next_action"] = projectOffer(p, nil)
			}
			if note := latest[p.ID]; note != nil && note.Recap != "" && newerSession(note, recap) {
				recap = note
				eligible["recap"] = projectOffer(p, note)
			}
		}
	}
	if detailsAvailable && result.Total > 0 && state.SongDetailsOfferDismissedAt == nil {
		eligible["details_available"] = OverviewOffer{}
	}
	// Each native action appears at most once, with the package's first
	// eligible evidence. The first offer is the lead. No command is run.
	seen := map[string]bool{}
	for _, rule := range suggestions {
		if offer, ok := eligible[rule.Evidence]; ok && !seen[rule.Action] {
			seen[rule.Action] = true
			offer.HomeSuggestion = rule
			result.Offers = append(result.Offers, offer)
		}
	}
	return result
}

func compareOverviewNames(a, b OverviewProject) int {
	return cmp.Or(strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)), strings.Compare(a.ID, b.ID))
}

func newerSession(a, b *StudioSession) bool {
	return b == nil || a.UpdatedAt.After(b.UpdatedAt) || a.UpdatedAt.Equal(b.UpdatedAt) && a.ID < b.ID
}

func projectOffer(p *OverviewProject, note *StudioSession) OverviewOffer {
	offer := OverviewOffer{Project: p}
	if note != nil {
		offer.Session = &OverviewSession{ID: note.ID, Revision: note.Revision, Goal: note.Goal, Minutes: note.TimeMinutes, Recap: note.Recap, Next: note.Next}
	}
	return offer
}
