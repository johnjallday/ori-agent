package sessionhttp

import (
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// filesSongsAnswer is one page of a Home's songs for its Files tab, with the
// sort it was read in: a column that no longer shows is read in name order.
type filesSongsAnswer struct {
	projectlibrary.FilesSongsPage
	Sort filesSongsSort `json:"sort"`
}

type filesSongsSort struct {
	Column    string `json:"column"`
	Direction string `json:"direction"`
}

// GetHomeFilesSongs is an owner-only read of one page of a Home's songs, for a
// Home whose Files tab is a declared tree (home-songs-first A1 to A13). Every
// other workspace, group and Home has no such list. The rows add nothing a
// person can open: a song's folder is listed by the ordinary Files read on the
// place it names, under that read's own checks.
func (h *Handler) GetHomeFilesSongs(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	scope, home, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	state := home.GetAssistantProgramState()
	if home.Kind != "group" || home.Status == workspace.StatusTrashed || home.Status == workspace.StatusMissing || state == nil || state.Declaration == nil {
		_ = orihttp.RespondNotFound(w, "Home unavailable")
		return
	}
	tree := h.homeFileTree(home)
	if tree == nil {
		_ = orihttp.RespondNotFound(w, "This Home's Files tab does not list its songs")
		return
	}
	values := r.URL.Query()
	for name, given := range values {
		if (name != "sort" && name != "direction" && name != "group" && name != "cursor") || len(given) != 1 {
			_ = orihttp.RespondBadRequest(w, "Invalid songs request")
			return
		}
	}
	column, direction := values.Get("sort"), values.Get("direction")
	if column == "" {
		column, direction = projectlibrary.FilesSongsSortName, "asc"
		if tree.Sort != nil {
			column, direction = tree.Sort.Column, tree.Sort.Direction
		}
	}
	if direction == "" {
		direction = "asc"
	}
	if !projectlibrary.FilesSongsSortKnown(column) || (direction != "asc" && direction != "desc") {
		_ = orihttp.RespondBadRequest(w, "Invalid songs sort")
		return
	}
	if column != projectlibrary.FilesSongsSortName && !treeShowsColumn(tree, column) {
		column = projectlibrary.FilesSongsSortName
	}
	page, err := h.assistantLibraryStore().FilesSongs(scope, home, projectlibrary.FilesSongsQuery{
		Group: values.Get("group"), Sort: column, Direction: direction, Cursor: values.Get("cursor"),
	})
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	h.signFilesSongMoves(r, &page)
	_ = orihttp.RespondSuccess(w, filesSongsAnswer{FilesSongsPage: page, Sort: filesSongsSort{Column: column, Direction: direction}})
}

// LinkedFolderSelections signs named folders of one linked folder as its
// listing would (workspace.HTTPHandler).
type LinkedFolderSelections interface {
	LinkedFolderSelections(r *http.Request, owner, dirID string, rels []string) map[string]workspace.LinkedFolderSelection
}

// SetLinkedFolderSelections wires the signer that lets a song's row move and a
// group's row take a dropped song (home-songs-move C16).
func (h *Handler) SetLinkedFolderSelections(selections LinkedFolderSelections) {
	if h != nil {
		h.linkedFolderSelections = selections
	}
}

// signFilesSongMoves adds the listing's own selections to the page's movable
// songs and to the groups a song can be dropped on. Without a signer, or off
// the local Mac, the rows offer no move, as before.
func (h *Handler) signFilesSongMoves(r *http.Request, page *projectlibrary.FilesSongsPage) {
	if h.linkedFolderSelections == nil {
		for i := range page.Items {
			if song := page.Items[i].Song; song != nil {
				song.Move = nil
			}
			if group := page.Items[i].Group; group != nil {
				group.Folder = nil
			}
		}
		return
	}
	type link struct{ owner, dir string }
	wanted := map[link][]string{}
	for _, item := range page.Items {
		if item.Song != nil && item.Song.Move != nil {
			key := link{item.Song.Move.WorkspaceID, item.Song.Move.DirID}
			wanted[key] = append(wanted[key], item.Song.Move.Path)
		}
		if item.Group != nil && item.Group.Folder != nil {
			key := link{item.Group.Folder.WorkspaceID, item.Group.Folder.DirID}
			wanted[key] = append(wanted[key], item.Group.Folder.Path)
		}
	}
	signed := map[link]map[string]workspace.LinkedFolderSelection{}
	for key, rels := range wanted {
		signed[key] = h.linkedFolderSelections.LinkedFolderSelections(r, key.owner, key.dir, rels)
	}
	for i := range page.Items {
		if song := page.Items[i].Song; song != nil && song.Move != nil {
			song.MoveSelection = signed[link{song.Move.WorkspaceID, song.Move.DirID}][song.Move.Path].MoveSelection
			if song.MoveSelection == "" {
				song.Move = nil
			}
		}
		if group := page.Items[i].Group; group != nil && group.Folder != nil {
			group.DestinationSelection = signed[link{group.Folder.WorkspaceID, group.Folder.DirID}][group.Folder.Path].DestinationSelection
			if group.DestinationSelection == "" {
				group.Folder = nil
			}
		}
	}
}

// treeShowsColumn says the tree shows the column now: a sheet column is
// hidden while the Home's song-details switch is off.
func treeShowsColumn(tree *filesTreeView, id string) bool {
	for _, column := range tree.Columns {
		if column.ID == id {
			return true
		}
	}
	return false
}
