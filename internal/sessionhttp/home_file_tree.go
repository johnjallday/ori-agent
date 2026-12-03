package sessionhttp

import (
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// filesTreeMarks is the Files marks answer on a Home whose Files tab is a
// declared file tree (home-song-tree): the marks with each song row's values,
// and the tree's columns as they may show now.
type filesTreeMarks struct {
	projectlibrary.FilesMarks
	Tree *filesTreeView `json:"tree"`
	// ValuesUnavailable says the Home's library could not be read: the tree
	// still shows every row with its name, and says so with Retry.
	ValuesUnavailable bool `json:"values_unavailable,omitempty"`
}

// filesTreeView is a declared tree as the Files tab draws it.
type filesTreeView struct {
	Columns []filesTreeColumn `json:"columns"`
	// Sort is the declared opening sort, absent when the plugin declared none
	// or its column is not shown now (the tree then opens in name order).
	Sort *plugin.DashboardTreeSort `json:"sort,omitempty"`
}

// filesTreeColumn is one column after Name: its id, its declared heading, and
// the Project shelf's kind that formats it (last_saved, tempo, length,
// track_count), so the page keeps no list of its own.
type filesTreeColumn struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Kind  string `json:"kind"`
}

// homeFileTree is the Home's declared file tree, or nil. It comes from the
// release the Home is pinned to (its provider's exact version and declaration
// digest, never a plugin name), only while that release is enabled (R5, R8,
// R35, R41). Sheet columns are left out while the Home's song-details switch is
// off, so only Name and Last saved show (R14).
func (h *Handler) homeFileTree(home *workspace.Workspace) *filesTreeView {
	installed, declaration, ok := h.homeProfilePinned(home)
	if !ok || !installed.Enabled || installed.WorkspaceSurfaces == nil || !installed.WorkspaceSurfaces.Dashboard.IsFileTree() {
		return nil
	}
	tree := installed.WorkspaceSurfaces.Dashboard.FileTree
	detailsOn := home.GetAssistantProgramState().GetSongDetailsConsent().Active()
	view := &filesTreeView{Columns: []filesTreeColumn{}}
	shown := map[string]bool{}
	for _, column := range tree.Columns {
		kind := plugin.TreeColumnKind(column, declaration.ProjectSheet)
		if kind == "" || (kind != plugin.TreeColumnLastSaved && !detailsOn) {
			continue
		}
		view.Columns = append(view.Columns, filesTreeColumn{ID: column.ID, Label: column.Label, Kind: kind})
		shown[column.ID] = true
	}
	if tree.Sort != nil && shown[tree.Sort.Column] {
		sort := *tree.Sort
		view.Sort = &sort
	}
	return view
}
