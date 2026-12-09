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
	stay string
}
type reviewedDownloads struct {
	RequestID       string             `json:"request_id"`
	ParentSelection string             `json:"parent_selection"`
	Items           []reviewedDownload `json:"items"`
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
	answer, err := h.applyDownloads(r.Context(), ref, body)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, answer)
}

func (h *HTTPHandler) applyDownloads(ctx context.Context, ref DirectoryReference, body reviewedDownloads) (LinkedMoveAnswer, error) {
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
		if clean, err := ContainedRelativePath(n); err != nil || clean != n || strings.ContainsAny(n, `/\`) {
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
	batch := &linkedMovePlan{ref: ref, rootID: id}
	if err := h.checkMoveDestination(batch, root, parent, body.ParentSelection); err != nil {
		return answer, err
	}
	batch.label = "reviewed folders"
	batch.request.MoveID = uuid.NewString()
	record = newLinkedMoveRecord(batch, body.RequestID)
	record.Destination = ""
	answer = LinkedMoveAnswer{MoveID: record.ID, Total: len(body.Items), DestinationLabel: batch.label, Outcomes: []LinkedMoveOutcome{}}
	stay := func(rel, why string) {
		answer.Outcomes = append(answer.Outcomes, LinkedMoveOutcome{Name: path.Base(rel), Path: rel, Result: "stayed", Message: why})
	}
	groups := map[suggestedFolder][]linkedMovePlanItem{}
	var order []suggestedFolder
	for _, item := range body.Items {
		if item.Folder.Name == "" {
			why := item.stay
			if why == "" {
				why = "Left in Downloads as reviewed."
			}
			stay(item.Path, why)
			continue
		}
		expires, valid := linkedExpiry(item.Selection, time.Now())
		source, ok := h.checkMoveItem(ref, root, id, item.Path, item.Selection, expires)
		if !valid || !ok || source.folder {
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
		plan := &linkedMovePlan{ref: ref, rootID: id, items: items, carried: map[string]*carriedSong{}}
		fresh, err := h.linkedFileSource(ref.WorkspaceID, ref.ID)
		if err != nil || fresh != ref || !h.validMutationFolder(ref.Path) || ctx.Err() != nil {
			err = errSuggestionStale
		} else {
			err = h.moveReviewedGroup(plan, root, parent, body.ParentSelection, dest, &record, &answer)
		}
		if err != nil {
			for _, item := range items {
				stay(item.rel, err.Error())
			}
		}
	}
	place := besideLabel(ref.Name, parent)
	for _, made := range record.CreatedFolders {
		answer.Made = append(answer.Made, place+" › "+made.Name)
	}
	return h.finishMove(batch, record, answer), nil
}

func (h *HTTPHandler) moveReviewedGroup(plan *linkedMovePlan, root *os.Root, parent, parentSelection string, dest suggestedFolder, record *LinkedMoveRecord, answer *LinkedMoveAnswer) error {
	if err := h.checkMoveDestination(plan, root, parent, parentSelection); err != nil {
		return err
	}
	if dest.Selection != "" {
		if err := h.checkMoveDestination(plan, root, path.Join(parent, dest.Name), dest.Selection); err != nil {
			return err
		}
	} else {
		name, err := h.checkNewFolder(plan, root, dest.Name)
		if err != nil {
			return err
		}
		plan.newFolder = name
	}
	if err := h.reviewMoveSongs(plan); err != nil {
		return err
	}
	if len(plan.review.Songs) > 0 {
		return refuse(http.StatusConflict, "Use Move to… to review this song move.")
	}
	plan.request.MoveID = record.ID
	start := len(answer.Outcomes)
	err := h.moveGroup(plan, root, record, answer)
	for i := start; i < len(answer.Outcomes); i++ {
		o := &answer.Outcomes[i]
		if o.Result == "moved" {
			o.Message = "Moved to “" + dest.Name + "”."
		}
	}
	return err
}
