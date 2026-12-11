package workspace

import (
	"crypto/hmac"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// A mailroom transfer always targets the root of another existing Files link.
// The page supplies IDs and signed selections, never a destination path.
type downloadTransfer struct {
	linkedMoveBodyItem
	Into         string `json:"into"`
	Confirmation string `json:"confirmation,omitempty"`
}
type downloadPreview struct {
	Name         string `json:"name"`
	Into         string `json:"into"`
	Destination  string `json:"destination"`
	Confirmation string `json:"confirmation"`
}

func (h *HTTPHandler) PreviewDownload(w http.ResponseWriter, r *http.Request) {
	h.transferDownload(w, r, false)
}
func (h *HTTPHandler) MoveDownload(w http.ResponseWriter, r *http.Request) {
	h.transferDownload(w, r, true)
}

func (h *HTTPHandler) transferDownload(w http.ResponseWriter, r *http.Request, commit bool) {
	var body downloadTransfer
	source, err := h.suggestionRequest(w, r, &body)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	if parent, err := selectionParent([]linkedMoveBodyItem{body.linkedMoveBodyItem}); err != nil || parent != "" || body.Into == "" || body.Into == source.ID || commit != (body.Confirmation != "") {
		writeMoveRefusal(w, refuse(http.StatusBadRequest, "Review one loose file and its linked destination."))
		return
	}
	// Resolve real references before taking the ordered pair of locks.
	if _, err := h.linkedFileSource(source.WorkspaceID, body.Into); err != nil {
		writeMoveRefusal(w, refuse(http.StatusConflict, "That destination was disconnected. Review the file again."))
		return
	}
	unlock := lockLinkedMovePair(source.WorkspaceID, source.ID, body.Into)
	defer unlock()
	answer, err := h.checkedDownload(r, source, body, commit)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, answer)
}

func (h *HTTPHandler) checkedDownload(r *http.Request, source DirectoryReference, body downloadTransfer, commit bool) (any, error) {
	stale := refuse(http.StatusConflict, "The file or destination changed. Nothing moved. Refresh Downloads and review again.")
	fresh, err := h.linkedFileSource(source.WorkspaceID, source.ID)
	if err != nil || fresh != source || h.ownDownloads == nil || !h.ownDownloads(source.Path) || !h.validMutationFolder(source.Path) {
		return nil, stale
	}
	expires, ok := linkedExpiry(body.Selection, time.Now())
	if !ok {
		return nil, stale
	}
	root, id, err := openLinkedRoot(source.Path)
	if err != nil {
		return nil, stale
	}
	defer func() { _ = root.Close() }()
	item, ok := h.checkMoveItem(source, root, id, body.Path, body.Selection, expires)
	if !ok || item.folder {
		return nil, stale
	}
	place, err := h.choosePlace(source, id, body.Into)
	if err != nil || place == nil {
		return nil, stale
	}
	dest, err := h.checkPlace(source, id, place)
	if err != nil {
		return nil, err
	}
	defer func() { _ = dest.Close() }()
	plan := &linkedMovePlan{ref: source, rootID: id, items: []linkedMovePlanItem{item}, into: &place.ref, intoRootID: place.rootID}
	token := h.destinationSelection(place.ref, place.rootID, "", place.rootID, expires)
	if err := h.checkMoveDestination(plan, dest, "", token); err != nil {
		return nil, err
	}
	// Bind the preview to both exact references, root identities, the file and
	// the destination label. Changing any one invalidates the confirmation.
	confirmation := h.signLinked(source, id, item.rel, "download-transfer", []string{body.Selection, token, plan.label}, expires)
	if confirmation == "" || commit && !hmac.Equal([]byte(confirmation), []byte(body.Confirmation)) {
		return nil, stale
	}
	if _, err := dest.Lstat(item.name); !errors.Is(err, os.ErrNotExist) {
		return nil, refuse(http.StatusConflict, "That name is already taken or unavailable. Nothing was replaced.")
	}
	if err := h.reviewMoveSongs(plan); err != nil {
		return nil, err
	}
	if len(plan.review.Songs) > 0 {
		return nil, refuse(http.StatusConflict, "This file belongs to a song. Review it in Files.")
	}
	if !commit {
		return downloadPreview{Name: item.name, Into: place.ref.ID, Destination: filepath.Join(place.ref.Path, item.name), Confirmation: confirmation}, nil
	}
	if _, _, err := h.linkedMoves.Get(source); err != nil {
		return nil, refuse(http.StatusServiceUnavailable, "Move history is unavailable. Nothing moved.")
	}
	fresh, err = h.linkedFileSource(source.WorkspaceID, source.ID)
	if err != nil || fresh != source || !h.placeStillLinked(place) || r.Context().Err() != nil {
		return nil, stale
	}
	record := newLinkedMoveRecord(plan, plan.request.MoveID)
	answer := LinkedMoveAnswer{MoveID: record.ID, Total: 1, DestinationLabel: plan.label}
	if err := h.moveGroup(plan, root, dest, &record, &answer); err != nil {
		return nil, err
	}
	// A refusal must not mark the original reviewed or replace a previous Undo.
	if answer.Moved != 1 {
		return nil, refuse(http.StatusConflict, moveMessage(answer))
	}
	record.Review = true
	record.reviewedIDs = map[string]string{item.rel: item.downloadID}
	return h.finishMove(plan, record, answer), nil
}
