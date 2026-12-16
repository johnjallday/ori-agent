package workspace

import (
	"context"
	"net/http"
	"os"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"
)

type reviewedDownload struct {
	linkedMoveBodyItem
	Folder suggestedFolder `json:"folder"` // empty name leaves this file alone
	// stay says why a file with no folder stays, when the proposal knows
	// better than "as reviewed". Never read from a request.
	stay       string
	originalID string // from the server's proposal, never a request field
	// lead is the lead's answer the proposal kept for this file ("" to leave
	// it), nil when the lead had not answered. Never read from a request.
	lead *string
}
type reviewedDownloads struct {
	RequestID       string             `json:"request_id"`
	ParentSelection string             `json:"parent_selection"`
	Items           []reviewedDownload `json:"items"`
	// learn records examples and outcomes: set only for a Suggest folders
	// review the server holds, never by a request.
	learn bool
}

// proposalPlace is the chosen folder a proposal files into when it is not
// beside the files: another link of the workspace, as it was when Files asked,
// and its root identity then. The page never names it by path.
type proposalPlace struct {
	ref    DirectoryReference
	rootID string
}

// ApplyFolderProposal is a Files confirmation, not a model tool. A destination
// label cannot stand in for a signed directory and a name can never select an
// original. Re-opening an existing folder and making a new one are distinct.
func (h *HTTPHandler) ApplyFolderProposal(w http.ResponseWriter, r *http.Request) {
	unlock := lockLinkedMoveKey(r.PathValue("workspaceID"), r.PathValue("dirId"))
	defer unlock()
	var body reviewedDownloads
	ref, err := h.suggestionRequest(w, r, &body)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	answer, err := h.applyDownloads(r.Context(), ref, nil, body)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, answer)
}

// applyDownloads moves reviewed downloads from ref into their folders: beside
// the files (place nil), or inside the chosen folder. With a chosen folder,
// both links' locks are held (lockLinkedMovePair), and before anything moves
// the chosen folder must still be linked, still be the folder it was when
// Files asked, and be on the same disk as the downloads.
func (h *HTTPHandler) applyDownloads(ctx context.Context, ref DirectoryReference, place *proposalPlace, body reviewedDownloads) (LinkedMoveAnswer, error) {
	var answer LinkedMoveAnswer
	if body.RequestID == "" || len(body.RequestID) > 128 || strings.TrimSpace(body.RequestID) != body.RequestID || body.ParentSelection == "" {
		return answer, refuse(http.StatusBadRequest, "Name the reviewed move.")
	}
	sources := make([]linkedMoveBodyItem, 0, len(body.Items))
	for _, item := range body.Items {
		sources = append(sources, item.linkedMoveBodyItem)
		n := item.Folder.Name
		if n == "" && item.Folder.Selection == "" {
			continue
		}
		// An existing folder in a chosen folder can be one level down; a new
		// folder is always one name.
		depth := 0
		if place != nil && item.Folder.Selection != "" {
			depth = 1
		}
		if clean, err := ContainedRelativePath(n); err != nil || clean != n || strings.Contains(n, `\`) || strings.Count(n, "/") > depth {
			return answer, refuse(http.StatusBadRequest, "Choose folders directly inside the selected folder.")
		}
	}
	parent, err := selectionParent(sources)
	if err != nil {
		return answer, err
	}
	record, found, err := h.linkedMoves.Get(ref)
	if err != nil {
		return answer, refuse(http.StatusServiceUnavailable, "Move history is unavailable. Nothing was moved.")
	}
	if found && record.RequestID == body.RequestID {
		if record.Answer.MoveID == "" {
			return answer, refuse(http.StatusConflict, "That move stopped part-way. Refresh Files to check the originals.")
		}
		answer = record.Answer
		if record.UndoClaimedAt != nil {
			answer.Undo = nil
		}
		return answer, nil
	}
	root, id, err := openLinkedRoot(ref.Path)
	if err != nil {
		return answer, errSuggestionStale
	}
	defer func() { _ = root.Close() }()
	// Where the folders are: beside the files, or the top of the chosen folder.
	destRoot, base, label, prefix := root, parent, besideLabel(ref.Name, parent), ""
	batch := &linkedMovePlan{ref: ref, rootID: id}
	if place != nil {
		into, err := h.checkPlace(ref, id, place)
		if err != nil {
			return answer, err
		}
		defer func() { _ = into.Close() }()
		destRoot, base, label = into, "", linkLabel(place.ref)
		prefix = label + " › "
		batch.into, batch.intoRootID = &place.ref, place.rootID
	}
	if err := h.checkMoveDestination(batch, destRoot, base, body.ParentSelection); err != nil {
		return answer, err
	}
	batch.label = "reviewed folders"
	if place != nil {
		batch.label = label
	}
	batch.request.MoveID = uuid.NewString()
	record = newLinkedMoveRecord(batch, body.RequestID)
	record.Destination = ""
	answer = LinkedMoveAnswer{MoveID: record.ID, Total: len(body.Items), DestinationLabel: batch.label, Outcomes: []LinkedMoveOutcome{}}
	stay := func(rel, why string) {
		answer.Outcomes = append(answer.Outcomes, LinkedMoveOutcome{Name: path.Base(rel), Path: rel, Result: "stayed", Message: why})
	}
	groups := map[suggestedFolder][]linkedMovePlanItem{}
	var order []suggestedFolder
	record.Review = parent == "" && h.ownDownloads != nil && h.ownDownloads(ref.Path)
	if record.Review {
		record.reviewedIDs = make(map[string]string, len(body.Items))
	}
	for _, item := range body.Items {
		expires, valid := linkedExpiry(item.Selection, time.Now())
		source, ok := h.checkMoveItem(ref, root, id, item.Path, item.Selection, expires)
		// Files also calls a refused move "stayed". Only an affirmative
		// leave decision on the listed original should clear the Inbox.
		if record.Review && valid && ok && !source.folder && item.Folder.Name == "" && item.stay == "" &&
			(item.originalID == "" || item.originalID == source.downloadID) {
			record.reviewedIDs[item.Path] = source.downloadID
		}
		if item.Folder.Name == "" {
			// An explicit single-file Leave must still refer to the listed
			// original. A stale press must not replace the last review or Undo.
			if record.Review && len(body.Items) == 1 && item.originalID == "" && (!valid || !ok || source.folder || source.downloadID == "") {
				return answer, errSuggestionStale
			}
			why := item.stay
			if why == "" {
				why = "Left in Downloads as reviewed."
			}
			stay(item.Path, why)
			continue
		}
		if !valid || !ok || source.folder || (item.originalID != "" && item.originalID != source.downloadID) {
			stay(item.Path, "The original changed or its selection expired.")
			continue
		}
		if _, found := groups[item.Folder]; !found {
			order = append(order, item.Folder)
		}
		groups[item.Folder] = append(groups[item.Folder], source)
	}
	for _, dest := range order {
		items := groups[dest]
		plan := &linkedMovePlan{ref: ref, rootID: id, items: items, carried: map[string]*carriedSong{}, into: batch.into, intoRootID: batch.intoRootID}
		fresh, err := h.linkedFileSource(ref.WorkspaceID, ref.ID)
		if err != nil || fresh != ref || !h.validMutationFolder(ref.Path) || ctx.Err() != nil || (place != nil && !h.placeStillLinked(place)) {
			err = errSuggestionStale
		} else {
			err = h.moveReviewedGroup(plan, root, destRoot, base, body.ParentSelection, prefix, dest, &record, &answer)
		}
		if err != nil {
			for _, item := range items {
				stay(item.rel, err.Error())
			}
		}
	}
	for _, made := range record.CreatedFolders {
		answer.Made = append(answer.Made, label+" › "+made.Name)
	}
	if body.learn && record.Review {
		into := intoLink(ref, id)
		if place != nil {
			into = intoLink(place.ref, place.rootID)
		}
		record.learned = reviewLearned(body.Items, answer.Outcomes, into, base)
	}
	return h.finishMove(batch, record, answer), nil
}

// checkPlace proves the chosen folder before anything moves and opens it: it
// is still linked to the workspace as it was, Files may still move files into
// it, its root is the very folder Files listed, and it is on the same disk as
// the downloads (rootID), since a rename between disks is not possible and Ori
// never copies instead. Each refusal says which check failed.
func (h *HTTPHandler) checkPlace(ref DirectoryReference, rootID string, place *proposalPlace) (*os.Root, error) {
	name := linkLabel(place.ref)
	if !h.placeStillLinked(place) {
		return nil, refuse(http.StatusConflict, name+" is no longer linked. Nothing was moved.")
	}
	if !h.validMutationFolder(place.ref.Path) {
		return nil, refuse(http.StatusForbidden, "Files can’t move files into "+name+". Nothing was moved.")
	}
	into, intoID, err := openLinkedRoot(place.ref.Path)
	if err != nil {
		return nil, refuse(http.StatusConflict, name+" is not available now. Nothing was moved.")
	}
	if intoID != place.rootID {
		_ = into.Close()
		return nil, refuse(http.StatusConflict, name+" is not the folder it was when you asked. Nothing was moved.")
	}
	if !sameDisk(rootID, intoID) {
		_ = into.Close()
		return nil, refuse(http.StatusConflict, name+" is on a different disk from "+linkLabel(ref)+". Nothing was moved.")
	}
	return into, nil
}

// placeStillLinked says the chosen folder is still the exact link it was.
func (h *HTTPHandler) placeStillLinked(place *proposalPlace) bool {
	fresh, err := h.linkedFileSource(place.ref.WorkspaceID, place.ref.ID)
	return err == nil && fresh == place.ref
}

// moveReviewedGroup moves one destination's files: into an existing folder
// proved by its selection, or into a new folder made under base. prefix names
// the chosen folder in the result ("Documents › "), "" beside the files.
func (h *HTTPHandler) moveReviewedGroup(plan *linkedMovePlan, root, destRoot *os.Root, base, baseSelection, prefix string, dest suggestedFolder, record *LinkedMoveRecord, answer *LinkedMoveAnswer) error {
	if err := h.checkMoveDestination(plan, destRoot, base, baseSelection); err != nil {
		return err
	}
	if dest.Selection != "" {
		if err := h.checkMoveDestination(plan, destRoot, path.Join(base, dest.Name), dest.Selection); err != nil {
			return err
		}
	} else {
		name, err := h.checkNewFolder(plan, destRoot, dest.Name)
		if err != nil {
			return err
		}
		plan.newFolder = name
	}
	if err := h.reviewMoveSongs(plan); err != nil {
		return err
	}
	if len(plan.review.Songs) > 0 {
		if plan.into != nil {
			return refuse(http.StatusConflict, "It belongs to a song, so it stays where it is.")
		}
		return refuse(http.StatusConflict, "Use Move to… to review this song move.")
	}
	plan.request.MoveID = record.ID
	start := len(answer.Outcomes)
	err := h.moveGroup(plan, root, destRoot, record, answer)
	for i := start; i < len(answer.Outcomes); i++ {
		o := &answer.Outcomes[i]
		if o.Result == "moved" {
			o.Message = "Moved to “" + prefix + strings.ReplaceAll(dest.Name, "/", " › ") + "”."
		}
	}
	return err
}
