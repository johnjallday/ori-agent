package workspace

import (
	"context"
	"crypto/hmac"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Desktop uses only existing links, not a path supplied in the approval. The
// receipt binds the link generation and the physical destination at listing.
type desktopPlace struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Location  string `json:"location"`
	Selection string `json:"selection"`
}

var errDesktopDestination = refuse(http.StatusConflict, "The destination changed or is disconnected. Review Desktop again.")

func (req desktopRequest) valid() bool {
	if (req.Minutes != 0 || req.Style != "") && req.Action != "preference" {
		return false
	}
	if req.Action != "project" && req.Target != (DesktopTarget{}) {
		return false
	}
	if req.Link != nil {
		return req.Action == "link" && req.Revision != "" && req.Place == nil && req.Title == "" && req.WorkID == "" && len(req.Items) > 0
	}
	if req.Revision != "" {
		if req.Place != nil || req.Approval != "" {
			return false
		}
		switch req.Action {
		case "preference":
			return len(req.Items) == 0 && req.WorkID == "" && req.Title == "" &&
				(req.Minutes != 0 || req.Style != "") &&
				(req.Minutes == 0 || desktopWaitLabel(req.Minutes) != "") &&
				(req.Style == "" || desktopStyleOf(req.Style).id != "")
		case "visit", "dismiss":
			return len(req.Items) == 0 && req.WorkID == "" && req.Title == ""
		case "finish", "resume", "dissolve", "unlink":
			return len(req.Items) == 0 && req.WorkID != "" && req.Title == ""
		case "group":
			return len(req.Items) > 0 && req.Title != ""
		case "reminder":
			return len(req.Items) > 0 && req.WorkID == "" && req.Title == ""
		}
		return false
	}
	if len(req.Items) == 0 || req.WorkID != "" || req.Title != "" {
		return false
	}
	switch req.Action {
	case "project":
		return len(req.Items) == 1 && req.Place == nil && (req.Target.ID != "" || req.Target.Name == "")
	case "keep", "unkeep":
		return req.Place == nil && req.Approval == ""
	case "trash":
		return req.Place == nil
	case "move":
		return req.Place != nil && req.Place.ID != "" && req.Place.Selection != ""
	}
	return false
}

// A workspace rooted at Desktop gives its owner the ordinary Files controls,
// not an agent grant. For an additional link respect a read-only station too.
func (h *HTTPHandler) desktopWritable(ref DirectoryReference) bool {
	if !h.linkedDesktop || h.linkedMoves == nil || !h.validMutationFolder(ref.Path) || !desktopWriteAccess(ref.Path) {
		return false
	}
	ws, err := h.store.Get(ref.WorkspaceID)
	if err != nil || ws == nil {
		return false
	}
	current, err := ws.GetDirectoryReference(ref.ID)
	return err == nil && current.Path == ref.Path && (ws.AnchorDirectoryReferenceID() == ref.ID || ws.ViewLinkedFolder(ref, "").Access == LinkedFolderWrite)
}

func (h *HTTPHandler) desktopPlaces(ref DirectoryReference, id, scope string, expires int64) ([]desktopPlace, *LinkedMoveLine) {
	var places []desktopPlace
	var undo *LinkedMoveLine
	refs, err := h.linkedFileSources(ref.WorkspaceID)
	if err != nil {
		return nil, nil
	}
	record, found, err := h.linkedMoves.Get(ref)
	canUndo := err == nil && found && record.Desktop && record.RootIdentity == id && (record.DesktopScope == "" || record.DesktopScope == scope)
	for _, target := range refs {
		if target.ID == ref.ID || !h.desktopWritable(target) {
			continue
		}
		refusal, witness := h.placeRefusal(ref, id, target, false)
		if refusal != "" {
			continue
		}
		// A new link to the same path cannot stand in for a removed destination.
		if canUndo && record.matchesInto(target) && record.Into.RootIdentity == witness {
			undo = record.Line()
		}
		place := desktopPlace{ID: target.ID, Name: linkLabel(target), Selection: h.destinationSelection(target, witness, "", witness, expires)}
		place.Location = target.Path
		if home, err := os.UserHomeDir(); err == nil && strings.HasPrefix(target.Path, home+string(filepath.Separator)) {
			place.Location = "~" + strings.TrimPrefix(target.Path, home)
		}
		places = append(places, place)
	}
	slices.SortStableFunc(places, func(a, b desktopPlace) int {
		if strings.EqualFold(a.Name, "Documents") != strings.EqualFold(b.Name, "Documents") {
			if strings.EqualFold(a.Name, "Documents") {
				return -1
			}
			return 1
		}
		return compareNames(a.Name, b.Name)
	})
	return places, undo
}

func (h *HTTPHandler) desktopMovable(ref DirectoryReference, id, name string, version SourceVersion, folder bool) bool {
	if folder {
		protected, err := h.desktopProtected(ref.Path)
		if err != nil || protected[strings.ToLower(name)] || !h.movableLinkedFolder(ref, name) {
			return false
		}
	}
	plan := &linkedMovePlan{ref: ref, rootID: id, items: []linkedMovePlanItem{{rel: name, name: name, folder: folder, version: version}}, carried: map[string]*carriedSong{}}
	return h.reviewMoveSongs(plan) == nil && len(plan.review.Songs) == 0 && len(plan.carried) == 0
}

// The first request just checks and signs the exact preview. A second request
// must repeat it unchanged. No client-provided fallback path or copy operation.
func (h *HTTPHandler) desktopChange(ctx context.Context, ref DirectoryReference, id string, view desktopView, req desktopRequest, rows []desktopRow, expires int64) (any, error) {
	if !view.Writable {
		return nil, refuse(http.StatusForbidden, "Desktop is read only. Nothing was moved.")
	}
	root, opened, err := openLinkedRoot(ref.Path)
	if err != nil {
		return nil, errDesktopChanged
	}
	defer func() { _ = root.Close() }()
	if opened != id {
		return nil, errDesktopChanged
	}
	plan := &linkedMovePlan{ref: ref, rootID: id, label: "system Trash", request: LinkedMoveRequest{MoveID: uuid.NewString()}}
	var into *os.Root
	if req.Place != nil {
		if !slices.Contains(view.Places, *req.Place) {
			return nil, errDesktopDestination
		}
		place, err := h.choosePlace(ref, id, req.Place.ID)
		if err != nil || place == nil {
			return nil, errDesktopDestination
		}
		into, err = h.checkPlace(ref, id, place)
		if err != nil {
			return nil, errDesktopDestination
		}
		defer func() { _ = into.Close() }()
		plan.into, plan.intoRootID = &place.ref, place.rootID
		if err := h.checkMoveDestination(plan, into, "", req.Place.Selection); err != nil {
			return nil, errDesktopDestination
		}
	}
	var tree string
	if rows[0].Folder != nil {
		tree, err = desktopTree(root, rows[0].Name)
		if err != nil || !h.desktopMovable(ref, id, rows[0].Name, rows[0].entry.Version, true) {
			return nil, refuse(http.StatusConflict, "This folder contains a workspace or could not be fully checked. It stays on Desktop.")
		}
	}
	approval := h.signLinked(ref, id, "", "desktop-"+req.Action, []any{req.Items, req.Place, tree}, expires)
	if req.Approval == "" {
		return map[string]string{"approval": approval}, nil
	}
	if !hmac.Equal([]byte(req.Approval), []byte(approval)) {
		return nil, errDesktopChanged
	}
	// This move replaces the folder's record: a ticket it still owes hears first.
	h.settleTicketMoveLocked(ref)
	answer := LinkedMoveAnswer{MoveID: plan.request.MoveID, DestinationLabel: plan.label, Total: len(rows)}
	record := newLinkedMoveRecord(plan, approval)
	record.Desktop = true
	record.DesktopScope = view.scope
	for _, row := range rows {
		problem := h.desktopItem(ctx, plan, root, into, row, expires, &record, &answer)
		if problem != "" {
			answer.Outcomes = append(answer.Outcomes, LinkedMoveOutcome{Name: row.Name, Path: row.Name, Result: "stayed", Message: problem})
		}
	}
	if into != nil {
		answer = h.finishMove(plan, record, answer)
		if answer.Moved > 0 && answer.Undo == nil {
			answer.Message += " Undo could not be saved."
		}
	} else {
		answer.Message = moveMessage(answer)
		if answer.Moved > 0 {
			answer.Message += " To recover an item, open Trash in Finder and drag it back to Desktop."
		}
	}
	if h.linkedMoves.recordDesk(view, answer.Message, answer.Outcomes) != nil {
		answer.Message += " Decision history could not be saved."
	}
	return answer, nil
}

func (h *HTTPHandler) desktopItem(ctx context.Context, plan *linkedMovePlan, root, into *os.Root, row desktopRow, expires int64, record *LinkedMoveRecord, answer *LinkedMoveAnswer) string {
	ref, id, err := h.desktopSource(plan.ref.WorkspaceID, plan.ref.ID)
	if err != nil || ref != plan.ref || id != plan.rootID || !h.desktopWritable(ref) || deskScope(h.desktopOwner(ctx, ref.WorkspaceID), ref, id) != record.DesktopScope {
		return "Desktop is no longer available for changes."
	}
	if into != nil && (!h.placeStillLinked(&proposalPlace{ref: *plan.into, rootID: plan.intoRootID}) || !h.desktopWritable(*plan.into)) {
		return "The destination is no longer available."
	}
	info, err := root.Lstat(row.Name)
	if err != nil || sourceVersion(info) != row.entry.Version || desktopKeepKey(root, info) != row.keepKey {
		return "It changed since review."
	}
	if !h.desktopMovable(ref, id, row.Name, row.entry.Version, info.IsDir()) {
		return "It belongs to a project or is protected."
	}
	if ctx.Err() != nil || time.Now().Unix() >= expires || !linkedParentStillHere(ref.Path, id, row.Name, root) {
		return "Review expired or the folder changed."
	}
	if into != nil {
		plan.items = []linkedMovePlanItem{{name: row.Name, rel: row.Name, version: row.entry.Version, witness: row.entry.Version.Identity, birth: entryBirthIdentity(info), folder: info.IsDir()}}
		h.moveAndRecord(plan, 0, root, into, record, answer)
		return ""
	}
	if info.IsDir() {
		remaining := 1
		if !inspectDesktopFolder(root, row.entry, false, nil, &remaining).Empty {
			return "The folder is no longer empty."
		}
	}
	if err := trashLinkedItem(root, row.Name, row.entry.Version, info.IsDir()); err != nil {
		if errors.Is(err, errTrashDirectoryDenied) {
			return "macOS denied access to Trash."
		}
		return moveFailure(err)
	}
	answer.Moved++
	answer.Outcomes = append(answer.Outcomes, LinkedMoveOutcome{Name: row.Name, Path: row.Name, Result: "moved"})
	return ""
}
