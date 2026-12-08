package sessionhttp

import (
	"errors"
	"net/http"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The folders on this Mac can follow the Songs list's groups
// (home-songs-folders). The Songs list's foot asks which linked folders have
// something to move; the picture of one is drawn from the Home's saved list,
// with no model, and reads no folder. Only the owner's press moves anything.

// FoldersReadOnly is why no folder can move on a Home that cannot be written.
const FoldersReadOnly = "read_only"

// LinkedFolderMover is the Files side of a move the server names: why it
// cannot run in a linked folder now, and the move itself, with the record and
// Undo of a move in Files (workspace.HTTPHandler).
type LinkedFolderMover interface {
	LinkedMoveUnable(r *http.Request, owner, dirID string) string
	MoveLinkedFolders(r *http.Request, owner, dirID, rootIdentity, requestID string,
		draw func() (workspace.LinkedFolderMove, error)) (workspace.LinkedMoveAnswer, error)
}

// SetLinkedFolderMover wires the Files side of a picture's move.
func (h *Handler) SetLinkedFolderMover(mover LinkedFolderMover) {
	if h != nil {
		h.linkedFolderMover = mover
	}
}

// foldersMatchFolder is one linked folder with something to move.
type foldersMatchFolder struct {
	RootID string `json:"root_id"`
	Label  string `json:"label"`
	Moves  int    `json:"moves"`
	// Unable says why its folders cannot move from here now; "" when they can.
	Unable string `json:"unable,omitempty"`
}

type foldersMatchAnswer struct {
	Folders  []foldersMatchFolder `json:"folders"`
	ReadOnly bool                 `json:"read_only"`
}

type foldersPictureAnswer struct {
	projectlibrary.FoldersPicture
	Unable   string `json:"unable,omitempty"`
	ReadOnly bool   `json:"read_only"`
}

// foldersQuery reads a folders request's query: time_zone always, root when
// asked for.
func foldersQuery(w http.ResponseWriter, r *http.Request, root bool) (string, string, bool) {
	values := r.URL.Query()
	for name, list := range values {
		if (name != "time_zone" && (!root || name != "root")) || len(list) != 1 {
			_ = orihttp.RespondBadRequest(w, "Invalid folders request")
			return "", "", false
		}
	}
	if root && values.Get("root") == "" {
		_ = orihttp.RespondBadRequest(w, "Invalid folders request")
		return "", "", false
	}
	return values.Get("time_zone"), values.Get("root"), true
}

// foldersUnable says why a linked folder's songs cannot move from this request.
func (h *Handler) foldersUnable(r *http.Request, readOnly bool, place projectlibrary.FoldersPlace, fed bool) string {
	switch {
	case readOnly:
		return FoldersReadOnly
	case h.linkedFolderMover == nil:
		return workspace.LinkedMoveNotThisMac
	case !fed:
		return workspace.LinkedMoveNotBrowsable
	case place.Missing:
		return workspace.LinkedMoveFolderAway
	}
	return h.linkedFolderMover.LinkedMoveUnable(r, place.WorkspaceID, place.DirID)
}

// GetAssistantLibraryFoldersMatch answers the Songs list's foot: each linked
// folder whose folders would move, how many, and why they cannot move from
// here when they cannot.
func (h *Handler) GetAssistantLibraryFoldersMatch(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	scope, home, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	zone, _, ok := foldersQuery(w, r, false)
	if !ok {
		return
	}
	pictures, places, err := h.assistantLibraryStore().FoldersPictures(scope, zone)
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	readOnly := !h.assistantLibraryProviderEvidence(scope, home)
	answer := foldersMatchAnswer{Folders: []foldersMatchFolder{}, ReadOnly: readOnly}
	for _, picture := range pictures {
		if picture.Moves == 0 {
			continue
		}
		place, fed := places[picture.RootID]
		answer.Folders = append(answer.Folders, foldersMatchFolder{RootID: picture.RootID, Label: picture.Label,
			Moves: picture.Moves, Unable: h.foldersUnable(r, readOnly, place, fed)})
	}
	_ = orihttp.RespondSuccess(w, answer)
}

// GetAssistantLibraryFoldersPicture is the picture of one linked folder after
// the move. Nothing moves.
func (h *Handler) GetAssistantLibraryFoldersPicture(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	scope, home, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	zone, rootID, ok := foldersQuery(w, r, true)
	if !ok {
		return
	}
	pictures, places, err := h.assistantLibraryStore().FoldersPictures(scope, zone)
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	readOnly := !h.assistantLibraryProviderEvidence(scope, home)
	for _, picture := range pictures {
		if picture.RootID != rootID {
			continue
		}
		place, fed := places[picture.RootID]
		_ = orihttp.RespondSuccess(w, foldersPictureAnswer{FoldersPicture: picture, ReadOnly: readOnly,
			Unable: h.foldersUnable(r, readOnly, place, fed)})
		return
	}
	_ = orihttp.RespondNotFound(w, "That linked folder is not connected to this Base now")
}

// foldersPress is the owner's press: the linked folder, the picture they saw,
// the zone its years were read in and the folders they unticked. Never a path
// or a name.
type foldersPress struct {
	RootID   string   `json:"root_id"`
	Picture  string   `json:"picture"`
	TimeZone string   `json:"time_zone"`
	Unticked []string `json:"unticked"`
}

// respondFoldersRefusal answers a press that moved nothing, with a reason the
// page acts on.
func respondFoldersRefusal(w http.ResponseWriter, status int, reason, message string) {
	_ = orihttp.RespondJSON(w, status, map[string]any{"error": message, "reason": reason})
}

// PressAssistantLibraryFoldersMatch moves the ticked folders of the picture the
// owner saw, as one move with one Undo. The picture is drawn again under the
// linked folder's lock: if the Home's list now draws another, nothing moves
// and the page shows the new one. A second press, a second tab or a retry of
// the same picture and ticks gets the first answer.
func (h *Handler) PressAssistantLibraryFoldersMatch(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	scope, home, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var press foldersPress
	if !decodeLibraryAction(w, r, &press) {
		return
	}
	if !h.assistantLibraryProviderEvidence(scope, home) {
		respondFoldersRefusal(w, http.StatusConflict, FoldersReadOnly, "This Base can’t be changed right now, so its folders can’t move. Nothing was moved.")
		return
	}
	if h.linkedFolderMover == nil {
		respondFoldersRefusal(w, http.StatusServiceUnavailable, workspace.LinkedMoveNotThisMac, "Folders move only from Ori on the Mac that holds them. Nothing was moved.")
		return
	}
	store := h.assistantLibraryStore()
	draw := func() (projectlibrary.FoldersPlan, error) {
		return store.FoldersPlanFor(scope, press.RootID, press.TimeZone, press.Picture, press.Unticked)
	}
	plan, err := draw()
	if err != nil {
		respondFoldersPlanError(w, err)
		return
	}
	answer, err := h.linkedFolderMover.MoveLinkedFolders(r, plan.Place.WorkspaceID, plan.Place.DirID, plan.Place.Identity, plan.RequestID,
		func() (workspace.LinkedFolderMove, error) {
			again, err := draw()
			if err != nil {
				return workspace.LinkedFolderMove{}, err
			}
			if again.Place != plan.Place || again.RequestID != plan.RequestID {
				return workspace.LinkedFolderMove{}, projectlibrary.ErrFoldersPictureChanged
			}
			return foldersMove(again), nil
		})
	if err != nil {
		if refusal, ok := workspace.AsLinkedMoveRefusal(err); ok {
			respondFoldersRefusal(w, refusal.Status, refusal.Code, refusal.Message)
			return
		}
		respondFoldersPlanError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, answer)
}

// respondFoldersPlanError answers a press whose picture could not be drawn
// again as the owner saw it.
func respondFoldersPlanError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, projectlibrary.ErrFoldersPictureChanged):
		respondFoldersRefusal(w, http.StatusConflict, "picture_changed",
			"The Base’s list changed since the picture was drawn, so nothing moved. Here is the picture as it is now.")
	case errors.Is(err, projectlibrary.ErrUnavailable):
		respondFoldersRefusal(w, http.StatusConflict, workspace.LinkedMoveNotBrowsable,
			"Files can’t open that linked folder now, so nothing moved.")
	case errors.Is(err, projectlibrary.ErrConflict):
		_ = orihttp.RespondBadRequest(w, "Invalid folders request")
	default:
		respondLibraryActionError(w, err)
	}
}

// foldersMove is what the Files side moves: each folder by place and identity,
// the folder it goes into, and the Home's note for it.
func foldersMove(plan projectlibrary.FoldersPlan) workspace.LinkedFolderMove {
	move := workspace.LinkedFolderMove{Items: make([]workspace.LinkedFolderMoveItem, 0, len(plan.Moves))}
	var names []string
	seen := map[string]bool{}
	for _, m := range plan.Moves {
		move.Items = append(move.Items, workspace.LinkedFolderMoveItem{From: m.From, Identity: m.Identity, Into: m.Into, Home: m.Note})
		if !seen[m.Into] {
			seen[m.Into] = true
			names = append(names, m.Into)
		}
	}
	move.Label = joinNames(names)
	return move
}

// joinNames is "2025", "2025 and 2024" or "2025, 2024 and Older versions".
func joinNames(names []string) string {
	switch len(names) {
	case 0:
		return ""
	case 1:
		return names[0]
	}
	return strings.Join(names[:len(names)-1], ", ") + " and " + names[len(names)-1]
}
