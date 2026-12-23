package workspace

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// A Home can have the folders of one of its linked folders follow how its
// Songs list groups them (home-songs-folders). That move is named by the
// server, from the Home's saved list, not by a listing in Files: what proves
// each folder is the identity the Home's scan recorded for it, checked against
// the disk under the linked folder's lock at the press, where the listing's
// signed selection proves an item in Files. It is otherwise the move Files
// makes: the same exclusive rename, the same carry of a set-up song's
// workspace and the Home's record, the same record of the last move in the
// linked folder, and the same Undo. One move holds folders bound for several
// folders, each made when the first folder moves into it.

// Why a move the server names cannot run in a linked folder now.
const (
	LinkedMoveNotThisMac    = "not_this_mac"  // the request is not the Mac's own page, or this is not a Mac
	LinkedMoveNotBrowsable  = "not_browsable" // Files cannot list the linked folder
	LinkedMoveFolderAway    = "away"          // the linked folder is not there now
	LinkedMoveFolderProtect = "protected"     // the linked folder is protected or in use

	// maxPlannedMoveItems is the most folders one planned move holds: one
	// record and one Undo cover them all (home-songs-folders 2.0 b).
	maxPlannedMoveItems = 500
)

// LinkedFolderMove is a move the server names in one linked folder.
type LinkedFolderMove struct {
	Items []LinkedFolderMoveItem
	// Label names where the folders go, for the Undo line Files shows.
	Label string
}

// LinkedFolderMoveItem is one folder of it: where it is (slash form, inside
// the linked folder), the identity that proves it is the folder the Home
// listed, the folder directly inside the linked folder it goes into, and the
// Home's own note for it.
type LinkedFolderMoveItem struct {
	From     string
	Identity string
	Into     string
	Home     json.RawMessage
}

// LinkedMoveRefusal is a refusal of a whole move before anything moved, as a
// page shows it: an HTTP status, a code and the words.
type LinkedMoveRefusal struct {
	Status  int
	Code    string
	Message string
}

// AsLinkedMoveRefusal reports whether err refused a move before anything
// moved, and how.
func AsLinkedMoveRefusal(err error) (LinkedMoveRefusal, bool) {
	var refusal *moveRefusal
	if !errors.As(err, &refusal) {
		return LinkedMoveRefusal{}, false
	}
	code := refusal.code
	if code == "" {
		code = http.StatusText(refusal.status)
	}
	return LinkedMoveRefusal{Status: refusal.status, Code: code, Message: refusal.message}, true
}

// LinkedMoveUnable says why a move the server names cannot run in this linked
// folder from this request, or "" when it can. It opens the linked folder
// itself only to see that it is there; it lists nothing.
func (h *HTTPHandler) LinkedMoveUnable(r *http.Request, owner, dirID string) string {
	if h == nil || !h.linkedDesktop || h.typedFolderPaths == nil || h.linkedMoves == nil || !linkedOpenLocal(r) {
		return LinkedMoveNotThisMac
	}
	ref, err := h.linkedFileSource(owner, dirID)
	if err != nil {
		return LinkedMoveNotBrowsable
	}
	root, _, err := openLinkedRoot(ref.Path)
	if err != nil {
		return LinkedMoveFolderAway
	}
	_ = root.Close()
	if !h.validMutationFolder(ref.Path) {
		return LinkedMoveFolderProtect
	}
	return ""
}

// plannedInto is one folder a planned move fills.
type plannedInto struct {
	dir     *os.Root
	made    bool   // the move made it
	witness string // its identity once it is open
	blocked string // why nothing can go into it: something else has its name
	exact   bool   // only what a review showed: a name still free, or this witness

	// For a ticket's move (http_handlers_ticket_move.go): its name, and the names
	// already in it as the disk compares them.
	name  string
	taken map[string]bool
}

// plannedRules are how one kind of planned move checks a folder it fills and an
// item it moves, and the ticket it belongs to, if any. The rest of a planned move
// is the same for every kind.
type plannedRules struct {
	destination func(root *os.Root, name string) *plannedInto
	item        func(root *os.Root, item LinkedFolderMoveItem) (linkedMovePlanItem, string)
	ticket      *LinkedMoveTicket
}

// MoveLinkedFolders runs the move draw names in one linked folder, as one move
// with one record and one Undo. Everything runs under the linked folder's lock,
// draw included, so the Home's list that draws the move is the one the move
// follows: a second press waits, and is answered by the first when it names
// the same request. rootIdentity is the linked folder's identity as the Home
// approved it. A folder that fails a check stays and is named; the others move.
// An error from draw is returned as it is, with nothing moved.
func (h *HTTPHandler) MoveLinkedFolders(r *http.Request, owner, dirID, rootIdentity, requestID string,
	draw func() (LinkedFolderMove, error)) (LinkedMoveAnswer, error) {
	if !ExactLocalOrigin(r) {
		return LinkedMoveAnswer{}, refuse(http.StatusForbidden, "Folders move only from Ori on the Mac that holds them. Nothing was moved.")
	}
	if !h.linkedDesktop || h.typedFolderPaths == nil || h.linkedMoves == nil {
		return LinkedMoveAnswer{}, refuse(http.StatusServiceUnavailable, "This action requires a local Mac")
	}
	if requestID == "" || len(requestID) > 128 || strings.TrimSpace(requestID) != requestID {
		return LinkedMoveAnswer{}, refuse(http.StatusBadRequest, "Name the move")
	}
	unlock := lockLinkedMoveKey(owner, dirID)
	defer unlock()
	ref, err := h.linkedFileSource(owner, dirID)
	if err != nil {
		return LinkedMoveAnswer{}, refuse(http.StatusNotFound, "That linked folder is not available now. Nothing was moved.")
	}
	h.settleTicketMoveLocked(ref)
	// A second press, a second tab or a retry: the first answer.
	if record, ok, _ := h.linkedMoves.Get(ref); ok && record.RequestID == requestID {
		if record.Answer.MoveID == "" {
			return LinkedMoveAnswer{}, refuse(http.StatusConflict, "That move stopped part-way. Open Files to see where the folders are.")
		}
		answer := record.Answer
		if record.UndoClaimedAt != nil {
			answer.Undo = nil
		}
		return answer, nil
	}
	move, err := draw()
	if err != nil {
		return LinkedMoveAnswer{}, err
	}
	return h.runPlannedMove(ref, rootIdentity, requestID, move, plannedRules{
		destination: func(root *os.Root, name string) *plannedInto { return h.plannedDestination(ref, root, name) },
		item: func(root *os.Root, item LinkedFolderMoveItem) (linkedMovePlanItem, string) {
			return h.checkPlannedItem(ref, root, item.From, item.Identity)
		},
	})
}

// runPlannedMove is the move itself. Callers hold the linked folder's lock.
func (h *HTTPHandler) runPlannedMove(ref DirectoryReference, rootIdentity, requestID string, move LinkedFolderMove, rules plannedRules) (LinkedMoveAnswer, error) {
	if len(move.Items) == 0 || len(move.Items) > maxPlannedMoveItems {
		return LinkedMoveAnswer{}, refuse(http.StatusBadRequest, "A move takes from one to 500 folders")
	}
	root, rootID, err := openLinkedRoot(ref.Path)
	if err != nil {
		return LinkedMoveAnswer{}, refuse(http.StatusConflict, "The linked folder is not available now. Nothing was moved.")
	}
	defer func() { _ = root.Close() }()
	if rootIdentity == "" || rootID != rootIdentity {
		return LinkedMoveAnswer{}, refuse(http.StatusConflict, "The linked folder was replaced since its songs were scanned. Nothing was moved.")
	}
	if !h.validMutationFolder(ref.Path) {
		return LinkedMoveAnswer{}, refuse(http.StatusForbidden, "This folder is protected or in use by a workspace. Nothing was moved.")
	}
	plan := &linkedMovePlan{ref: ref, rootID: rootID, carried: map[string]*carriedSong{}, label: move.Label}
	answer := LinkedMoveAnswer{Total: len(move.Items), DestinationLabel: move.Label, Outcomes: []LinkedMoveOutcome{}}
	stay := func(from, message string) {
		answer.Outcomes = append(answer.Outcomes, LinkedMoveOutcome{Name: path.Base(from), Path: from, Result: "stayed", Message: message})
	}
	intos := map[string]*plannedInto{}
	defer func() {
		for _, into := range intos {
			if into.dir != nil {
				_ = into.dir.Close()
			}
		}
	}()
	seen := map[string]bool{}
	for _, item := range move.Items {
		rel, err := ContainedRelativePath(item.From)
		if err != nil || rel != item.From || seen[rel] {
			return LinkedMoveAnswer{}, refuse(http.StatusBadRequest, "A move names each folder once, inside the linked folder")
		}
		seen[rel] = true
		if name, err := ContainedRelativePath(item.Into); err != nil || name != item.Into || strings.Contains(name, "/") {
			return LinkedMoveAnswer{}, refuse(http.StatusBadRequest, "A move names the folders it fills directly inside the linked folder")
		}
		if rel == item.Into || strings.HasPrefix(rel, item.Into+"/") || path.Dir(rel) == item.Into {
			stay(rel, "It is in that folder already.")
			continue
		}
		into := intos[item.Into]
		if into == nil {
			into = rules.destination(root, item.Into)
			intos[item.Into] = into
		}
		if into.blocked != "" {
			stay(rel, into.blocked)
			continue
		}
		checked, message := rules.item(root, item)
		if message != "" {
			stay(rel, message)
			continue
		}
		checked.into, checked.home = item.Into, item.Home
		plan.items = append(plan.items, checked)
	}
	if len(plan.items) > 0 {
		h.reviewPlannedSongs(plan, stay)
	}
	if len(plan.items) == 0 {
		answer.Message = moveMessage(answer)
		return answer, nil
	}
	record := LinkedMoveRecord{ID: plan.request.MoveID, RequestID: requestID, WorkspaceID: ref.WorkspaceID,
		LinkID: ref.ID, LinkPath: ref.Path, LinkCreated: ref.CreatedAt.UnixNano(), RootIdentity: rootID,
		DestinationLabel: move.Label, CreatedAt: time.Now().UTC()}
	if rules.ticket != nil {
		// Written before anything moves: whatever stops Ori from here on, the
		// record says which ticket this is for and what was on its way.
		if err := h.beginTicketMove(plan, &record, *rules.ticket); err != nil {
			return LinkedMoveAnswer{}, refuse(http.StatusInternalServerError, "Ori could not save what it needs to undo this move. Nothing was moved.")
		}
	}
	answer.MoveID = record.ID
	filled := map[string]bool{}
	for i, item := range plan.items {
		into := intos[item.into]
		if into.dir == nil {
			if message := h.openPlannedDestination(root, item.into, into, &record); message != "" {
				stay(item.rel, message)
				continue
			}
		}
		if h.moveAndRecord(plan, i, root, into.dir, &record, &answer) {
			filled[item.into] = true
		}
	}
	// A folder the move made that nothing went into is not left behind.
	kept := record.CreatedFolders[:0]
	for _, made := range record.CreatedFolders {
		if !filled[made.To] && removeEmptyFolder(root, made.To, made.Witness) == nil {
			continue
		}
		kept = append(kept, made)
	}
	record.CreatedFolders = kept
	if record.Ticket != nil {
		return h.finishTicketMove(plan, record, answer), nil
	}
	return h.finishMove(plan, record, answer), nil
}

// plannedDestination looks at one folder a planned move fills, before
// anything moves: there and a folder (used), not there (made when the first
// folder moves in), or something else with its name (nothing goes in).
func (h *HTTPHandler) plannedDestination(ref DirectoryReference, root *os.Root, name string) *plannedInto {
	info, err := root.Lstat(name)
	switch {
	case errors.Is(err, os.ErrNotExist):
		return &plannedInto{made: true}
	case err != nil:
		return &plannedInto{blocked: "Ori could not check “" + name + "”, so it stayed where it is."}
	case !info.IsDir() || info.Mode()&os.ModeSymlink != 0:
		return &plannedInto{blocked: "Something else named “" + name + "” is in the way, so it stayed where it is."}
	case !h.validMutationFolder(filepath.Join(ref.Path, filepath.FromSlash(name))):
		return &plannedInto{blocked: "“" + name + "” is protected, so it stayed where it is."}
	}
	return &plannedInto{}
}

// openPlannedDestination opens a folder a planned move fills, making it when
// it is not there, just before the first folder moves into it. It returns why
// a folder cannot go in, or "".
func (h *HTTPHandler) openPlannedDestination(root *os.Root, name string, into *plannedInto, record *LinkedMoveRecord) string {
	if into.made {
		made, witness, err := makeMoveFolder(root, name)
		switch {
		case err == nil:
			before := record.CreatedFolders
			record.CreatedFolders = append(record.CreatedFolders, LinkedMovedEntry{Name: name, To: name, Folder: true, Witness: witness})
			if record.Ticket != nil && h.saveMoveRecord(*record) != nil {
				// A folder Ori could not write down is one its Undo would leave behind.
				_ = made.Close()
				_ = removeEmptyFolder(root, name, witness)
				record.CreatedFolders = before
				into.blocked = "Ori could not save what it needs to undo this."
				return into.blocked
			}
			into.dir, into.witness = made, witness
			return ""
		case !errors.Is(err, os.ErrExist):
			into.blocked = "Ori could not make “" + name + "”. Check folder permissions."
			return into.blocked
		case into.exact:
			into.blocked = "Something named “" + name + "” is there now, and the review showed a new folder."
			return into.blocked
		}
		// Made by someone else since it was checked: used as it is.
		into.made = false
	}
	dir, err := openContainedDir(root, name)
	if err != nil {
		into.blocked = "“" + name + "” changed while Ori was moving folders into it, so it stayed where it is."
		return into.blocked
	}
	info, err := dir.Stat(".")
	if err != nil {
		_ = dir.Close()
		into.blocked = "“" + name + "” changed while Ori was moving folders into it, so it stayed where it is."
		return into.blocked
	}
	witness := directoryid.Witness(info)
	if into.exact && witness != into.witness {
		_ = dir.Close()
		into.blocked = "“" + name + "” was replaced since the review."
		return into.blocked
	}
	into.dir, into.witness = dir, witness
	return ""
}

// checkPlannedItem is the check a move in Files makes for an item, for a
// folder the server names: it is a folder (never a link) at its place, the one
// the Home's scan recorded there by identity, and not protected or in use. It
// returns why it stays, or "".
func (h *HTTPHandler) checkPlannedItem(ref DirectoryReference, root *os.Root, rel, identity string) (linkedMovePlanItem, string) {
	changed := "It was renamed, moved or replaced since the picture was drawn."
	parent, name, release, err := containedParent(root, rel)
	if err != nil {
		return linkedMovePlanItem{}, changed
	}
	defer release()
	info, err := parent.Lstat(name)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return linkedMovePlanItem{}, changed
	}
	witness := directoryid.Witness(info)
	if identity == "" || witness == "" || witness != identity {
		return linkedMovePlanItem{}, changed
	}
	sub, err := openContainedDir(parent, name)
	if err != nil {
		return linkedMovePlanItem{}, changed
	}
	_ = sub.Close()
	if !h.validMutationFolder(filepath.Join(ref.Path, filepath.FromSlash(rel))) {
		return linkedMovePlanItem{}, "It is protected or in use by a workspace."
	}
	return linkedMovePlanItem{rel: rel, name: name, version: sourceVersion(info), folder: true, witness: witness}, ""
}

// reviewPlannedSongs asks the Home which songs the folders take, as a move in
// Files does. When it refuses, each folder is asked alone: one whose songs or
// workspaces cannot be carried stays and is named, and the others are asked
// again together.
func (h *HTTPHandler) reviewPlannedSongs(plan *linkedMovePlan, stay func(from, message string)) {
	if h.reviewMoveSongs(plan) == nil {
		return
	}
	var kept []linkedMovePlanItem
	for _, item := range plan.items {
		item.songs = nil
		alone := &linkedMovePlan{ref: plan.ref, rootID: plan.rootID, carried: map[string]*carriedSong{},
			items: []linkedMovePlanItem{item}}
		if err := h.reviewMoveSongs(alone); err != nil {
			message := "It holds another workspace’s linked folder."
			if refusal, ok := AsLinkedMoveRefusal(err); ok {
				message = strings.TrimSuffix(strings.TrimSuffix(refusal.Message, " Nothing was moved."), ".") + "."
			}
			stay(item.rel, message)
			continue
		}
		item.songs = nil
		kept = append(kept, item)
	}
	plan.items, plan.carried = kept, map[string]*carriedSong{}
	if len(kept) > 0 && h.reviewMoveSongs(plan) != nil {
		for _, item := range kept {
			stay(item.rel, "It holds another workspace’s linked folder.")
		}
		plan.items = nil
	}
}
