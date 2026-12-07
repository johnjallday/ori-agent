package sessionhttp

import (
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// filesTreeMarks is the Files marks answer on a Home whose Files tab is a
// declared file tree (home-song-tree): the marks, the tree's columns as they
// may show now, and what a song row's actions need. The Files tab lists such a
// Home's songs first; their rows and numbers come from GetHomeFilesSongs, a
// page at a time (home-songs-first).
type filesTreeMarks struct {
	projectlibrary.FilesMarks
	Tree *filesTreeView `json:"tree"`
	// ValuesUnavailable says the Home's library could not be read: the tree
	// still lists every folder, and says so with Retry.
	ValuesUnavailable bool `json:"values_unavailable,omitempty"`
	// ProjectApp names the app a song row opens in, and ReadOnly says the Home
	// cannot open one now: the same facts the shelf offers its open action on.
	ProjectApp *projectAppDisplay `json:"project_app,omitempty"`
	ReadOnly   bool               `json:"read_only"`
	// Fill is the Home's fill as the shelf shows it (only while song details
	// are on), and Words the package's words for its line under the tree.
	Fill  *projectlibrary.FillStatus `json:"fill,omitempty"`
	Words projectlibrary.Words       `json:"words"`
}

// treeMarks is the answer for a Home with a declared tree. Building it reads
// the Home's state only: no project file, no plugin, and no fill is started.
func (h *Handler) treeMarks(scope projectlibrary.Scope, home *workspace.Workspace, tree *filesTreeView) filesTreeMarks {
	view, err := h.assistantLibraryStore().ReadFilesMarks(scope, home)
	if err != nil {
		view = projectlibrary.FilesMarks{Projects: map[string]string{}, Songs: map[string]string{}, Feeds: map[string]string{}}
	}
	answer := filesTreeMarks{FilesMarks: view, Tree: tree, ValuesUnavailable: err != nil,
		ProjectApp: libraryProjectApp(scope), ReadOnly: !h.assistantLibraryProviderEvidence(scope, home),
		Words: h.projectCardWords(home)}
	if home.GetAssistantProgramState().GetSongDetailsConsent().Active() {
		answer.Fill = h.FillRunner().Status(scope)
	}
	return answer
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

// HomeDeclaresFileTree reports a Home whose Files tab is a declared tree, so
// the workspace page opens on Files (home-song-tree R32). It is decided from
// the Home's pinned release, never from a plugin's name (R35).
func (h *Handler) HomeDeclaresFileTree(ws *workspace.Workspace) bool {
	if h == nil || ws == nil || ws.Kind != "group" || ws.GetAssistantProjectLink() != nil {
		return false
	}
	if state := ws.GetAssistantProgramState(); state == nil || state.Declaration == nil {
		return false
	}
	return h.homeFileTree(ws) != nil
}

// homeFileTree is the Home's declared file tree, or nil. It comes from the
// release the Home is pinned to (its provider's exact version and declaration
// digest, never a plugin name), only while that release is enabled (R5, R8,
// R35, R41). Sheet columns are left out while the Home's song-details switch is
// off, so only Name and Last saved show (R14).
func (h *Handler) homeFileTree(home *workspace.Workspace) *filesTreeView {
	installed, declaration, ok := h.homeProfilePinned(home)
	if !ok || !installed.Enabled || installed.WorkspaceSurfaces == nil || !installed.WorkspaceSurfaces.Dashboard.HasFileTree() {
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
