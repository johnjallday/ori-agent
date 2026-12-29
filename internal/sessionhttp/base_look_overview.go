package sessionhttp

import (
	"cmp"
	"path/filepath"
	"slices"
	"strings"
)

// IDs point into the local tree or the reviewed subset respectively. The
// counts describe direct entries seen, never a recursive total on disk.
type lookBrief struct {
	ID         int      `json:"id"`
	Files      int      `json:"files,omitempty"`
	Subfolders int      `json:"subfolders,omitempty"`
	Markers    []string `json:"markers,omitempty"`
	Readme     bool     `json:"readme,omitempty"`
}

func lookReadme(row lookEntry) bool {
	return row.Kind == "File" && strings.EqualFold(strings.TrimSuffix(row.Title, filepath.Ext(row.Title)), "readme")
}

func inspectedFolder(row lookEntry) bool {
	return row.Kind == "Folder" && (row.Status == "Inspected" || row.Status == "Partial")
}

// Use the same count and project recognition rules for the local overview
// and the disclosure. Rebuild the latter from eligible entries only.
func (l *lookResult) briefs(eligible []bool) []lookBrief {
	byID := make(map[int]*lookBrief)
	var order []int
	for i, row := range l.Labels {
		if eligible != nil && !eligible[i+1] || row.Status == "Skipped" || row.Status == "Unavailable" || row.Status == "Pending" {
			continue
		}
		if inspectedFolder(row) {
			byID[i+1] = &lookBrief{ID: i + 1}
			order = append(order, i+1)
		}
		parent := byID[row.Parent]
		if parent == nil {
			continue
		}
		switch row.Kind {
		case "Folder":
			parent.Subfolders++
		case "File":
			parent.Files++
			parent.Readme = parent.Readme || lookReadme(row)
		}
		if row.Marker != "" && !slices.Contains(parent.Markers, row.Marker) {
			parent.Markers = append(parent.Markers, row.Marker)
		}
	}
	var result []lookBrief
	for _, id := range order {
		b := byID[id]
		parent := byID[l.Labels[id-1].Parent]
		// Show linked folders, likely projects and the first level of a
		// collection. Don't turn src, docs and tests into separate projects.
		if parent == nil || len(b.Markers) > 0 || len(parent.Markers) == 0 && l.Labels[parent.ID-1].Parent == 0 {
			result = append(result, *b)
		}
	}
	return result
}

func exampleRank(row lookEntry) int {
	switch {
	case lookReadme(row):
		return 0
	case row.Marker != "":
		return 1
	case row.Kind == "Folder":
		return 3
	}
	name := strings.ToLower(row.Title)
	for _, term := range []string{"roadmap", "checklist", "overview", "plan", "brief", "meeting"} {
		if strings.Contains(name, term) {
			return 2
		}
	}
	return 4
}

func folderRank(b lookBrief) int {
	switch {
	case len(b.Markers) > 0:
		return 0
	case b.Readme:
		return 1
	default:
		return 2
	}
}

// Take turns across folders so the first project cannot consume the
// whole request. For very wide collections reserve examples for the
// projects the manager can describe before filling up on folder names.
func (l *lookResult) sample(eligible []bool, briefs []lookBrief) []bool {
	chosen := make([]bool, len(l.Labels)+1)
	remaining := maxLookItems
	var add func(int)
	add = func(id int) {
		if id == 0 || !eligible[id] || chosen[id] || remaining == 0 {
			return
		}
		add(l.Labels[id-1].Parent)
		if remaining > 0 {
			chosen[id] = true
			remaining--
		}
	}
	if len(briefs) == 0 {
		for i := range l.Labels {
			add(i + 1)
		}
		return chosen
	}
	slices.SortStableFunc(briefs, func(a, b lookBrief) int {
		return cmp.Compare(folderRank(a), folderRank(b))
	})
	owners := make([]int, len(chosen))
	for _, b := range briefs {
		owners[b.ID] = b.ID
	}
	examples := map[int][]int{}
	for i, row := range l.Labels {
		id := i + 1
		if !eligible[id] || owners[id] != 0 {
			continue
		}
		owner := owners[row.Parent]
		owners[id] = owner
		examples[owner] = append(examples[owner], id)
	}
	for _, folder := range briefs {
		slices.SortStableFunc(examples[folder.ID], func(a, b int) int {
			return cmp.Compare(exampleRank(l.Labels[a-1]), exampleRank(l.Labels[b-1]))
		})
	}
	for _, folder := range briefs[:min(len(briefs), maxLookHighlights)] {
		add(folder.ID)
		rows := examples[folder.ID]
		for _, id := range rows[:min(2, len(rows))] {
			add(id)
		}
	}
	for _, folder := range briefs {
		add(folder.ID)
	}
	for _, id := range examples[0] { // Standalone saved materials.
		add(id)
	}
	for round := 0; round < 8 && remaining > 0; round++ {
		for _, folder := range briefs {
			if rows := examples[folder.ID]; round < len(rows) {
				add(rows[round])
			}
		}
	}
	return chosen
}

func (l *lookResult) eligibleRows(focus []int) []bool {
	eligible := make([]bool, len(l.Labels)+1)
	safe := make([]bool, len(eligible))
	safe[0] = true
	eligible[0] = len(focus) == 0
	for i, row := range l.Labels {
		safe[i+1] = safe[row.Parent] && shareableLookEntry(row)
		eligible[i+1] = safe[i+1] && (eligible[row.Parent] || inspectedFolder(row) && slices.Contains(focus, i+1))
	}
	return eligible
}

func (l *lookResult) omitRows(eligible []bool, omit []int) {
	removed := make([]bool, len(eligible))
	for _, id := range omit {
		if id > 0 && id < len(removed) {
			removed[id] = true
		}
	}
	for i, row := range l.Labels {
		id := i + 1
		removed[id] = removed[row.Parent] || removed[id]
		if removed[id] {
			eligible[id] = false
		}
	}
}

// Determine the sample before applying preview removals. An explicit choice
// of projects starts a new preview. Removing a row never introduces a new one.
func (l *lookResult) summary(req lookRequest) (lookSummary, []int) {
	summary := lookSummary{Partial: l.Partial, Items: []lookEntry{}}
	eligible := l.eligibleRows(req.Focus)
	briefs := l.briefs(eligible)
	chosen := l.sample(eligible, briefs)
	described := make([]bool, len(eligible))
	for _, b := range briefs {
		described[b.ID] = true
	}
	positions := []int{}
	included := make([]int, len(eligible))
	l.omitRows(eligible, req.Omit)
	for i, row := range l.Labels {
		id := i + 1
		if !chosen[id] || !eligible[id] {
			summary.Partial = true
			continue
		}
		// Dates and listing state are local, never evidence of progress.
		row.Status, row.Modified = "", ""
		row.ID, row.Parent = len(positions)+1, included[row.Parent]
		summary.Items = append(summary.Items, row)
		positions = append(positions, id)
		included[id] = row.ID
	}
	for _, b := range l.briefs(eligible) {
		// A folder name with no remaining examples says nothing about
		// its contents. Keep the name, but don't ask for a description.
		if id := included[b.ID]; id != 0 && described[b.ID] && b.Files+b.Subfolders > 0 {
			b.ID = id
			summary.Folders = append(summary.Folders, b)
		}
	}
	return summary, positions
}
