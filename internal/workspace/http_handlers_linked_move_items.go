package workspace

import (
	"crypto/hmac"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/directoryid"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// One confirmation in Files is one move (home-songs-move, decision c): every
// item the owner confirmed, bound for one listed folder (or a new folder made
// under it), checked first and then moved one at a time through the same
// exclusive rename as a single move. A move that takes songs carries each
// set-up song's workspace link and has the Home's song list follow, item by
// item, in the step that moved it. The last move in a linked folder is kept so
// it can be undone; Undo names that record, never a path, and repeats every
// check a move makes.

// SetLinkedMoveSongs wires the Home side of a move that takes songs.
func (h *HTTPHandler) SetLinkedMoveSongs(songs LinkedMoveSongs) {
	if h != nil {
		h.linkedMoveSongs = songs
	}
}

// SetLinkedMoveStore wires where the last move of each linked folder is kept.
// Without it moves work and offer no Undo.
func (h *HTTPHandler) SetLinkedMoveStore(store *LinkedMoveStore) {
	if h != nil {
		h.linkedMoves = store
	}
}

// LinkedMoveStore is where the last move of each linked folder is kept.
func (h *HTTPHandler) LinkedMoveStore() *LinkedMoveStore {
	if h == nil {
		return nil
	}
	return h.linkedMoves
}

var linkedMoveLocks sync.Map // workspace/link → *sync.Mutex

// lockLinkedMoves serializes moves and Undos inside one linked folder.
func lockLinkedMoves(ref DirectoryReference) func() {
	return lockLinkedMoveKey(ref.WorkspaceID, ref.ID)
}

func lockLinkedMoveKey(workspaceID, linkID string) func() {
	value, _ := linkedMoveLocks.LoadOrStore(linkedMoveKey(workspaceID, linkID), &sync.Mutex{})
	mu := value.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

// lockLinkedMovePair serializes a move between two linked folders of one
// workspace (a reviewed proposal filing Downloads into a chosen folder) with
// every move and Undo in either. Both locks are always taken in one order, by
// key, and every other caller takes one lock and never waits for a second
// while holding it, so no two callers can wait on each other. "" or the same
// link takes the one lock.
func lockLinkedMovePair(workspaceID, linkID, intoID string) func() {
	if intoID == "" || intoID == linkID {
		return lockLinkedMoveKey(workspaceID, linkID)
	}
	first, second := linkID, intoID
	if linkedMoveKey(workspaceID, intoID) < linkedMoveKey(workspaceID, linkID) {
		first, second = intoID, linkID
	}
	unlockFirst := lockLinkedMoveKey(workspaceID, first)
	unlockSecond := lockLinkedMoveKey(workspaceID, second)
	return func() {
		unlockSecond()
		unlockFirst()
	}
}

// sameDisk says two root identities ("device:inode") are on one filesystem,
// which is what a rename between them needs. Ori never copies instead. A
// variable only so a test can stand in for a second volume.
var sameDisk = func(a, b string) bool {
	da, _, okA := strings.Cut(a, ":")
	db, _, okB := strings.Cut(b, ":")
	return okA && okB && da != "" && da == db
}

type linkedMoveBody struct {
	RequestID            string               `json:"request_id"`
	Items                []linkedMoveBodyItem `json:"items"`
	Destination          *string              `json:"destination"`
	DestinationSelection string               `json:"destination_selection"`
	NewFolder            *string              `json:"new_folder"`
}

type linkedMoveBodyItem struct {
	Path      string `json:"path"`
	Selection string `json:"selection"`
}

// linkedMovePlanItem is one checked item.
type linkedMovePlanItem struct {
	rel        string
	name       string
	version    SourceVersion
	downloadID string
	birth      string
	folder     bool
	witness    string
	songs      []LinkedMoveSong
	// into is the folder this item goes into when a move has several
	// (home-songs-folders); "" goes into the plan's one target.
	into string
	// home is the Home's own note for this item, kept on the record and given
	// back to it on Undo.
	home json.RawMessage
}

// carriedSong is one occupant the move carries, with what proves its stamp.
type carriedSong struct {
	workspaceID string
	carry       LinkedMoveCarry
	links       []carriedLink
	stampHolds  bool
	dirID       string
	fileID      string
	// elsewhere are the folders other workspaces keep narrowed, read before
	// anything moved, for the check a write grant passes at its new place.
	elsewhere []restrictedFolder
}

// carriedLink is one link of a carried song, assigned before anything moves
// to the one item whose folder holds it, with its path below that folder.
type carriedLink struct {
	ref  DirectoryReference // as it was before the move
	item int
	tail string // below the moved folder, "" for the folder itself
}

// linkMove is one link's path change in a carry.
type linkMove struct {
	id, from, to string
}

// linkedMovePlan is a move that passed every check before anything moved.
type linkedMovePlan struct {
	ref         DirectoryReference
	rootID      string
	items       []linkedMovePlanItem
	parent      string // the folder every item is in
	dest        string // the listed destination
	destWitness string
	newFolder   string // a folder to make under dest, or ""
	label       string
	request     LinkedMoveRequest
	review      LinkedMoveReview
	carried     map[string]*carriedSong
	replay      *LinkedMoveAnswer // set: this request already moved; answer again
	// into is the second link the items go into, when a reviewed proposal
	// files them into a chosen folder; intoRootID is its root as it was when
	// Files asked. dest, destWitness and newFolder are then inside into. nil
	// is a move inside ref.
	into       *DirectoryReference
	intoRootID string
}

// destRef is the link the items go into, and destRootID its root identity.
func (p *linkedMovePlan) destRef() DirectoryReference {
	if p.into != nil {
		return *p.into
	}
	return p.ref
}

func (p *linkedMovePlan) destRootID() string {
	if p.into != nil {
		return p.intoRootID
	}
	return p.rootID
}

// target is where the items go: dest, or the new folder under it.
func (p *linkedMovePlan) target() string {
	if p.newFolder == "" {
		return p.dest
	}
	return path.Join(p.dest, p.newFolder)
}

// targetOf is where item i goes: its own folder in a move with several, or the
// plan's one target.
func (p *linkedMovePlan) targetOf(i int) string {
	if p.items[i].into != "" {
		return p.items[i].into
	}
	return p.target()
}

// moveRefusal is a refusal before anything moved.
type moveRefusal struct {
	status  int
	code    string
	message string
}

func (e *moveRefusal) Error() string { return e.message }

func refuse(status int, message string) *moveRefusal {
	return &moveRefusal{status: status, message: message}
}

func writeMoveRefusal(w http.ResponseWriter, err error) {
	var refusal *moveRefusal
	if errors.As(err, &refusal) {
		code := refusal.code
		if code == "" {
			code = http.StatusText(refusal.status)
		}
		writeJSON(w, refusal.status, orihttp.APIError{Code: code, Message: refusal.message})
		return
	}
	orihttp.InternalError(w, "Could not move the items. Nothing was moved.")
}

// MoveLinkedItems handles POST …/directories/{dirId}/move-items. Every check
// and every rename runs under the linked folder's lock, so what the checks saw
// (which workspaces have a link inside, where songs are) is still true when the
// items move: a second move in the same folder waits and checks again.
func (h *HTTPHandler) MoveLinkedItems(w http.ResponseWriter, r *http.Request) {
	unlock := lockLinkedMoveKey(r.PathValue("workspaceID"), r.PathValue("dirId"))
	defer unlock()
	plan, body, err := h.prepareLinkedMove(w, r, true)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	if plan.replay != nil {
		writeJSON(w, http.StatusOK, *plan.replay)
		return
	}
	fresh, err := h.linkedFileSource(plan.ref.WorkspaceID, plan.ref.ID)
	if err != nil || fresh != plan.ref || r.Context().Err() != nil {
		writeMoveRefusal(w, refuse(http.StatusConflict, "Selection changed or expired. Refresh Files and select the items again."))
		return
	}
	answer, err := h.runLinkedMove(plan, body.RequestID)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, answer)
}

// linkedMoveReviewAnswer is what the confirmation needs to say.
type linkedMoveReviewAnswer struct {
	Songs      []linkedMoveReviewSong `json:"songs"`
	Home       string                 `json:"home,omitempty"`
	Unrecorded bool                   `json:"unrecorded,omitempty"`
	Refusal    string                 `json:"refusal,omitempty"`
}

type linkedMoveReviewSong struct {
	Name       string `json:"name"`
	SetUp      bool   `json:"set_up,omitempty"`
	LeavesList bool   `json:"leaves_list,omitempty"`
}

// ReviewLinkedMove handles POST …/directories/{dirId}/move-review: the same
// checks as a move, and nothing moves. A refusal that concerns the songs is an
// answer the confirmation shows, not an error.
func (h *HTTPHandler) ReviewLinkedMove(w http.ResponseWriter, r *http.Request) {
	plan, _, err := h.prepareLinkedMove(w, r, false)
	var refusal *moveRefusal
	if errors.As(err, &refusal) && refusal.code == "songs_refused" {
		writeJSON(w, http.StatusOK, linkedMoveReviewAnswer{Songs: []linkedMoveReviewSong{}, Refusal: refusal.message})
		return
	}
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	answer := linkedMoveReviewAnswer{Songs: []linkedMoveReviewSong{}, Home: plan.review.Home, Unrecorded: plan.review.Unrecorded && len(plan.review.Songs) > 0}
	for _, song := range plan.review.Songs {
		answer.Songs = append(answer.Songs, linkedMoveReviewSong{Name: song.Name, SetUp: song.SetUp, LeavesList: song.LeavesList})
	}
	writeJSON(w, http.StatusOK, answer)
}

// prepareLinkedMove checks a move request completely before anything moves.
func (h *HTTPHandler) prepareLinkedMove(w http.ResponseWriter, r *http.Request, commit bool) (*linkedMovePlan, linkedMoveBody, error) {
	w.Header().Set("Cache-Control", "no-store")
	var body linkedMoveBody
	if !ExactLocalOrigin(r) {
		return nil, body, refuse(http.StatusForbidden, "Use Files on the local Mac for this action")
	}
	if !h.linkedDesktop || h.typedFolderPaths == nil {
		return nil, body, refuse(http.StatusServiceUnavailable, "This action requires a local Mac")
	}
	kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	d.DisallowUnknownFields()
	if r.URL.RawQuery != "" || err != nil || kind != "application/json" || d.Decode(&body) != nil || d.Decode(new(any)) != io.EOF ||
		len(body.Items) == 0 || len(body.Items) > maxLinkedMoveItems || body.Destination == nil || body.DestinationSelection == "" ||
		(commit && (strings.TrimSpace(body.RequestID) != body.RequestID || body.RequestID == "" || len(body.RequestID) > 128)) {
		return nil, body, refuse(http.StatusBadRequest, "Choose listed items and a listed destination for a move")
	}
	ref, err := h.linkedFileSource(r.PathValue("workspaceID"), r.PathValue("dirId"))
	if err != nil {
		return nil, body, refuse(http.StatusNotFound, "Linked folder unavailable. Refresh Files and select the items again.")
	}
	if commit {
		// A retry after a lost answer: the items have moved, so their
		// selections no longer match. The first answer is the answer, once it
		// was saved; a move that stopped before its answer was saved says so.
		if record, ok, _ := h.linkedMoves.Get(ref); ok && record.RequestID == body.RequestID {
			if record.Answer.MoveID == "" {
				return nil, body, refuse(http.StatusConflict, "That move stopped part-way. Refresh Files to see where the items are.")
			}
			answer := record.Answer
			if record.UndoClaimedAt != nil {
				answer.Undo = nil
			}
			return &linkedMovePlan{ref: ref, replay: &answer}, body, nil
		}
	}
	stale := refuse(http.StatusConflict, "Selection changed or expired. Refresh Files and select the items again.")
	root, rootID, err := openLinkedRoot(ref.Path)
	if err != nil {
		return nil, body, stale
	}
	defer func() { _ = root.Close() }()
	plan := &linkedMovePlan{ref: ref, rootID: rootID, carried: map[string]*carriedSong{}}
	seen := map[string]bool{}
	for i, item := range body.Items {
		rel, err := ContainedRelativePath(item.Path)
		expires, valid := linkedExpiry(item.Selection, time.Now())
		if err != nil || rel != item.Path || !valid || seen[rel] {
			return nil, body, stale
		}
		seen[rel] = true
		parentRel := path.Dir(rel)
		if parentRel == "." {
			parentRel = ""
		}
		if i == 0 {
			plan.parent = parentRel
		} else if parentRel != plan.parent {
			return nil, body, refuse(http.StatusBadRequest, "Move items from one folder at a time.")
		}
		checked, ok := h.checkMoveItem(ref, root, rootID, rel, item.Selection, expires)
		if !ok {
			return nil, body, stale
		}
		if checked.folder && !h.validMutationFolder(filepath.Join(ref.Path, filepath.FromSlash(rel))) {
			return nil, body, refuse(http.StatusForbidden, "This folder is protected or in use by a workspace. Nothing was moved.")
		}
		plan.items = append(plan.items, checked)
	}
	if !h.validMutationFolder(ref.Path) {
		return nil, body, refuse(http.StatusForbidden, "This folder is protected or in use by a workspace. Nothing was moved.")
	}
	if err := h.checkMoveDestination(plan, root, *body.Destination, body.DestinationSelection); err != nil {
		return nil, body, err
	}
	if body.NewFolder != nil {
		name, err := h.checkNewFolder(plan, root, *body.NewFolder)
		if err != nil {
			return nil, body, err
		}
		plan.newFolder = name
		plan.label = name
	}
	if plan.newFolder == "" && plan.parent == plan.dest {
		return nil, body, refuse(http.StatusConflict, "The items are already in that folder.")
	}
	for _, item := range plan.items {
		if item.folder && (plan.target() == item.rel || strings.HasPrefix(plan.target(), item.rel+"/")) {
			return nil, body, refuse(http.StatusConflict, "A folder cannot move inside itself.")
		}
	}
	if err := h.reviewMoveSongs(plan); err != nil {
		return nil, body, err
	}
	return plan, body, nil
}

// checkMoveItem is the listed-item check a single move makes: the exact entry
// the listing signed, by its version, with its move selection.
func (h *HTTPHandler) checkMoveItem(ref DirectoryReference, root *os.Root, rootID, rel, selection string, expires int64) (linkedMovePlanItem, bool) {
	item, actions, ok := h.moveItemActions(ref, root, rootID, rel, expires)
	if !ok || actions.MoveSelection == "" || !hmac.Equal([]byte(actions.MoveSelection), []byte(selection)) {
		return linkedMovePlanItem{}, false
	}
	return item, true
}

// moveItemActions looks at one entry as Files' listing does and says what Files
// offers for it. An entry without a MoveSelection is one Files does not move.
func (h *HTTPHandler) moveItemActions(ref DirectoryReference, root *os.Root, rootID, rel string, expires int64) (linkedMovePlanItem, linkedActions, bool) {
	parent, name, release, err := containedParent(root, rel)
	if err != nil {
		return linkedMovePlanItem{}, linkedActions{}, false
	}
	defer release()
	info, err := parent.Lstat(name)
	if err != nil {
		return linkedMovePlanItem{}, linkedActions{}, false
	}
	version := sourceVersion(info)
	entry := DirectoryEntry{RelativePath: rel, Version: version, mode: info.Mode()}
	if info.IsDir() {
		sub, err := openContainedDir(parent, name)
		if err != nil {
			return linkedMovePlanItem{}, linkedActions{}, false
		}
		seen, err := sub.Stat(".")
		_ = sub.Close()
		entry.folderVerified = err == nil && sourceVersion(seen) == version
	}
	return linkedMovePlanItem{rel: rel, name: name, version: version, folder: info.IsDir(), witness: directoryid.Witness(info), downloadID: downloadIdentity(info)},
		h.linkedActions(ref, rootID, entry, expires), true
}

// checkMoveDestination is the destination check a single move makes.
func (h *HTTPHandler) checkMoveDestination(plan *linkedMovePlan, root *os.Root, dest, token string) error {
	stale := refuse(http.StatusConflict, "Destination changed or expired. Refresh the folders and select again.")
	expires, ok := linkedExpiry(token, time.Now())
	if !ok {
		return stale
	}
	dir := root
	if dest != "" {
		clean, err := ContainedRelativePath(dest)
		if err != nil || clean != dest {
			return stale
		}
		p, name, release, err := containedParent(root, dest)
		if err != nil {
			return stale
		}
		defer release()
		dir, err = openContainedDir(p, name)
		if err != nil {
			return stale
		}
		defer func() { _ = dir.Close() }()
	}
	info, err := dir.Stat(".")
	if err != nil || !info.IsDir() || sourceVersion(info).Placeholder {
		return stale
	}
	id := directoryid.Witness(info)
	into := plan.destRef()
	if id == "" || !hmac.Equal([]byte(token), []byte(h.destinationSelection(into, plan.destRootID(), dest, id, expires))) {
		return stale
	}
	if dest != "" && !h.validMutationFolder(filepath.Join(into.Path, filepath.FromSlash(dest))) {
		return refuse(http.StatusForbidden, "That destination is protected.")
	}
	plan.dest, plan.destWitness = dest, id
	plan.label = path.Base(dest)
	if dest == "" {
		plan.label = linkLabel(into)
	}
	return nil
}

// linkLabel is a link's name as Files shows it.
func linkLabel(ref DirectoryReference) string {
	label := strings.TrimSpace(ref.Name)
	if label == "" || filepath.IsAbs(label) {
		label = filepath.Base(ref.Path)
	}
	return label
}

// checkNewFolder checks the name of a folder to make under the destination
// (C4). Nothing is made here; the folder is made only when the move runs.
func (h *HTTPHandler) checkNewFolder(plan *linkedMovePlan, root *os.Root, raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" {
		return "", refuse(http.StatusBadRequest, "Type a name for the new folder.")
	}
	if strings.ContainsAny(name, `/\`) {
		return "", refuse(http.StatusBadRequest, "A folder name cannot contain a slash.")
	}
	if !utf8.ValidString(name) || len(name) > 255 || name == "." || name == ".." || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return "", refuse(http.StatusBadRequest, "That name cannot be used for a folder.")
	}
	full := path.Join(plan.dest, name)
	if clean, err := ContainedRelativePath(full); err != nil || clean != full {
		return "", refuse(http.StatusBadRequest, "That name cannot be used here.")
	}
	dir := root
	if plan.dest != "" {
		p, base, release, err := containedParent(root, plan.dest)
		if err != nil {
			return "", refuse(http.StatusConflict, "Destination changed or expired. Refresh the folders and select again.")
		}
		defer release()
		dir, err = openContainedDir(p, base)
		if err != nil {
			return "", refuse(http.StatusConflict, "Destination changed or expired. Refresh the folders and select again.")
		}
		defer func() { _ = dir.Close() }()
	}
	if taken, err := nameTaken(dir, name); err != nil || taken {
		return "", refuse(http.StatusConflict, "A folder named “"+name+"” is already there. Choose another name.")
	}
	if !h.validMutationFolder(filepath.Join(plan.destRef().Path, filepath.FromSlash(plan.dest))) {
		return "", refuse(http.StatusForbidden, "That destination is protected.")
	}
	return name, nil
}

// nameTaken says an entry of this name, in any letter case, is in dir.
func nameTaken(dir *os.Root, name string) (bool, error) {
	f, err := dir.Open(".")
	if err != nil {
		return false, err
	}
	defer func() { _ = f.Close() }()
	names, err := f.Readdirnames(-1)
	if err != nil {
		return false, err
	}
	for _, existing := range names {
		if strings.EqualFold(existing, name) {
			return true, nil
		}
	}
	return false, nil
}

// linkOccupants lists, for every live workspace, its links inside one of the
// folders. It fails rather than guess: an unreadable workspace could be the
// one whose link is inside.
func (h *HTTPHandler) linkOccupants(folders []string) (map[string][]DirectoryReference, error) {
	occupants := map[string][]DirectoryReference{}
	if len(folders) == 0 {
		return occupants, nil
	}
	catalog, ok := h.folderWorkspaceResolver.(interface{ List() ([]string, error) })
	if !ok {
		return nil, ErrSourceUnreadable
	}
	ids, err := catalog.List()
	if err != nil {
		return nil, err
	}
	targets := make([]string, 0, len(folders))
	for _, folder := range folders {
		targets = append(targets, strings.ToLower(canonicalWorkspaceRoot(folder)))
	}
	for _, id := range ids {
		ws, err := h.folderWorkspaceResolver.GetFolderWorkspace(id)
		if err != nil || ws == nil {
			return nil, ErrSourceUnreadable
		}
		if ws.Status == StatusTrashed || ws.Status == StatusMissing {
			continue
		}
		for _, other := range ws.DirectoryReferences {
			if !filepath.IsAbs(other.Path) {
				continue
			}
			at := strings.ToLower(canonicalWorkspaceRoot(other.Path))
			for _, target := range targets {
				if isPathWithin(at, target) {
					occupants[ws.ID] = append(occupants[ws.ID], other)
					break
				}
			}
		}
	}
	return occupants, nil
}

// reviewMoveSongs asks the Home which songs the move takes, and refuses the
// move when any workspace whose link sits inside cannot be carried (C15).
func (h *HTTPHandler) reviewMoveSongs(plan *linkedMovePlan) error {
	var folders []string
	request := LinkedMoveRequest{MoveID: uuid.NewString(), Owner: plan.ref.WorkspaceID, Link: plan.ref}
	for i, item := range plan.items {
		request.Items = append(request.Items, LinkedMoveItem{From: item.rel, To: path.Join(plan.targetOf(i), item.name), Folder: item.folder, Home: item.home})
		if item.folder {
			folders = append(folders, filepath.Join(plan.ref.Path, filepath.FromSlash(item.rel)))
		}
	}
	inUse := refuse(http.StatusForbidden, "This folder is protected or in use by a workspace. Nothing was moved.")
	occupants, err := h.linkOccupants(folders)
	if err != nil {
		return inUse
	}
	request.Occupants = occupants
	plan.request = request
	if h.linkedMoveSongs != nil {
		plan.review = h.linkedMoveSongs.ReviewLinkedMove(request)
	}
	if plan.review.Refusal != "" {
		return &moveRefusal{status: http.StatusForbidden, code: "songs_refused", message: plan.review.Refusal}
	}
	for _, song := range plan.review.Songs {
		if song.Item >= 0 && song.Item < len(plan.items) {
			plan.items[song.Item].songs = append(plan.items[song.Item].songs, song)
		}
	}
	if len(occupants) == 0 {
		return nil
	}
	// Each item's folder in the spelling links are compared in, while it is
	// still where it was listed.
	canonical := make([]string, len(plan.items))
	for i, item := range plan.items {
		if item.folder {
			canonical[i] = canonicalWorkspaceRoot(filepath.Join(plan.ref.Path, filepath.FromSlash(item.rel)))
		}
	}
	for wsID, refs := range occupants {
		carry, ok := plan.review.Carried[wsID]
		if !ok {
			return inUse
		}
		ws, err := h.store.Get(wsID)
		if err != nil || ws == nil {
			return inUse
		}
		song := &carriedSong{workspaceID: wsID, carry: carry}
		for _, ref := range refs {
			live, err := ws.GetDirectoryReference(ref.ID)
			if err != nil || live.Path != ref.Path || strings.TrimSpace(live.Purpose) != "" || live.ID == ws.AnchorDirectoryReferenceID() {
				return inUse
			}
			link, ok := assignLink(*live, canonical)
			if !ok {
				return inUse
			}
			if ws.hasLinkedFolderGrant(ref.ID) {
				if song.elsewhere == nil {
					others, err := h.narrowedElsewhere(wsID)
					if err != nil {
						return inUse
					}
					song.elsewhere = others
				}
				// Checked again in the write that moves the grant, against the
				// folder that is then there.
				targetAbs := canonicalWorkspaceRoot(filepath.Join(plan.ref.Path, filepath.FromSlash(plan.targetOf(link.item))))
				predicted := filepath.Join(targetAbs, plan.items[link.item].name, link.tail)
				if refusalForOverlap(predicted, restrictedFolders(ws, true, ref.ID)) != nil || refusalForOverlap(predicted, song.elsewhere) != nil {
					return &moveRefusal{status: http.StatusForbidden, code: "songs_refused",
						message: "“" + carry.Song + "” could not keep its agents’ access to change its files at the new place. Nothing was moved."}
				}
			}
			song.links = append(song.links, link)
		}
		for _, b := range ws.GetMCPBindings() {
			if !isFilesystemBinding(b) {
				continue
			}
			for _, root := range extractFilesystemRootsFromBinding(b) {
				for _, folder := range folders {
					if folderContains(folder, root) {
						return &moveRefusal{status: http.StatusForbidden, code: "songs_refused",
							message: "“" + carry.Song + "” has a file connection that names its folder, so Ori cannot carry it. Nothing was moved."}
					}
				}
			}
		}
		if carry.File != "" && carry.Stamp != "" {
			for _, link := range song.links {
				ref := link.ref
				if ref.ID != carry.RefID {
					continue
				}
				if dirID, fileID, ok := AttachedFileWitnesses(ref.Path, carry.File); ok && AttachedFileStamp(ref, carry.File, dirID, fileID) == carry.Stamp {
					song.stampHolds, song.dirID, song.fileID = true, dirID, fileID
				}
			}
		}
		plan.carried[wsID] = song
	}
	return nil
}

// assignLink finds the one moved folder that holds a link, compared as
// linkOccupants compares (resolved spelling, any letter case), and the link's
// path below it. A link no moved folder holds is not carried.
func assignLink(ref DirectoryReference, folders []string) (carriedLink, bool) {
	at := canonicalWorkspaceRoot(ref.Path)
	lower := strings.ToLower(at)
	found := carriedLink{ref: ref, item: -1}
	for i, folder := range folders {
		if folder == "" {
			continue
		}
		base := strings.ToLower(folder)
		if lower != base && !strings.HasPrefix(lower, base+string(filepath.Separator)) {
			continue
		}
		if found.item >= 0 {
			return carriedLink{}, false
		}
		found.item = i
		found.tail = strings.TrimPrefix(at[len(folder):], string(filepath.Separator))
	}
	return found, found.item >= 0
}

// runLinkedMove moves the checked items one at a time and keeps the record.
func (h *HTTPHandler) runLinkedMove(plan *linkedMovePlan, requestID string) (LinkedMoveAnswer, error) {
	stale := refuse(http.StatusConflict, "Selection changed or expired. Refresh Files and select the items again.")
	root, rootID, err := openLinkedRoot(plan.ref.Path)
	if err != nil || rootID != plan.rootID {
		return LinkedMoveAnswer{}, stale
	}
	defer func() { _ = root.Close() }()
	record := newLinkedMoveRecord(plan, requestID)
	answer := LinkedMoveAnswer{MoveID: record.ID, Total: len(plan.items), DestinationLabel: plan.label, Outcomes: []LinkedMoveOutcome{}}
	if err := h.moveGroup(plan, root, root, &record, &answer); err != nil {
		return LinkedMoveAnswer{}, err
	}
	return h.finishMove(plan, record, answer), nil
}

func newLinkedMoveRecord(plan *linkedMovePlan, requestID string) LinkedMoveRecord {
	record := LinkedMoveRecord{ID: plan.request.MoveID, RequestID: requestID, WorkspaceID: plan.ref.WorkspaceID,
		LinkID: plan.ref.ID, LinkPath: plan.ref.Path, LinkCreated: plan.ref.CreatedAt.UnixNano(), RootIdentity: plan.rootID,
		Destination: plan.target(), DestinationLabel: plan.label, CreatedAt: time.Now().UTC()}
	if plan.into != nil {
		record.Into = &LinkedMoveInto{LinkID: plan.into.ID, LinkPath: plan.into.Path, LinkCreated: plan.into.CreatedAt.UnixNano(),
			RootIdentity: plan.intoRootID, Label: linkLabel(*plan.into)}
	}
	return record
}

// moveGroup appends one checked destination's successes to the confirmation's
// journal. Ordinary moves have one group; a reviewed proposal can have several.
// destRoot is the root of the link the items go into (root for a move inside
// one link).
func (h *HTTPHandler) moveGroup(plan *linkedMovePlan, root, destRoot *os.Root, record *LinkedMoveRecord, answer *LinkedMoveAnswer) error {
	// This move replaces the folder's record: a ticket it still owes hears first.
	h.settleTicketMoveLocked(plan.ref)
	destDir, releaseDest, err := openLinkedFolder(destRoot, plan.dest)
	if err != nil {
		return errSuggestionStale
	}
	defer releaseDest()
	if info, err := destDir.Stat("."); err != nil || directoryid.Witness(info) != plan.destWitness {
		return errSuggestionStale
	}
	into := destDir
	if plan.newFolder != "" {
		if !linkedParentStillHere(plan.destRef().Path, plan.destRootID(), plan.target(), destDir) {
			return errSuggestionStale
		}
		made, witness, err := makeMoveFolder(destDir, plan.newFolder)
		if err != nil {
			if errors.Is(err, os.ErrExist) {
				return refuse(http.StatusConflict, "A folder named “"+plan.newFolder+"” is already there. Choose another name.")
			}
			return refuse(http.StatusConflict, "Could not make the new folder. Check folder permissions.")
		}
		defer func() { _ = made.Close() }()
		into = made
		record.CreatedFolders = append(record.CreatedFolders, LinkedMovedEntry{Name: plan.newFolder, To: plan.target(), Folder: true, Witness: witness})
	}
	before := answer.Moved
	for i := range plan.items {
		h.moveAndRecord(plan, i, root, into, record, answer)
	}
	if answer.Moved == before && plan.newFolder != "" {
		last := len(record.CreatedFolders) - 1
		if removeEmptyFolder(destDir, plan.newFolder, record.CreatedFolders[last].Witness) == nil {
			record.CreatedFolders = record.CreatedFolders[:last]
		}
	}
	return nil
}

// moveAndRecord moves item i into into and records it. An item that moved is
// recorded even when what it holds could not all follow: it is at the new
// place, and Undo must reach it. It says whether the item moved.
func (h *HTTPHandler) moveAndRecord(plan *linkedMovePlan, i int, root, into *os.Root, record *LinkedMoveRecord, answer *LinkedMoveAnswer) bool {
	item := plan.items[i]
	outcome := LinkedMoveOutcome{Name: item.name, Path: item.rel}
	step := h.moveOneItem(plan, i, root, into)
	outcome.Message = step.message
	if !step.moved {
		outcome.Result = "stayed"
	} else {
		outcome.Result = "moved"
		answer.Moved++
		answer.SongsFollowed += step.followed
		answer.Unmatched = append(answer.Unmatched, step.unmatched...)
		record.Items = append(record.Items, LinkedMovedEntry{Name: item.name, From: item.rel,
			To: path.Join(plan.targetOf(i), item.name), Folder: item.folder, Witness: item.witness, Birth: item.birth, Home: step.home})
		if h.linkedMoves != nil {
			// Saved after each item, so a move that stops part-way can still be
			// undone for the items that moved (C9).
			saved := *record
			_, _ = h.linkedMoves.Update(plan.ref, func(LinkedMoveRecord, bool) (LinkedMoveRecord, bool, error) {
				return saved, true, nil
			})
		}
	}
	answer.Outcomes = append(answer.Outcomes, outcome)
	return step.moved
}

// finishMove words the answer and keeps the record with it, so a retry gets
// this answer and the Undo line names this move.
func (h *HTTPHandler) finishMove(plan *linkedMovePlan, record LinkedMoveRecord, answer LinkedMoveAnswer) LinkedMoveAnswer {
	answer.Message = moveMessage(answer)
	if (answer.Moved > 0 || record.Review) && h.linkedMoves != nil {
		record.Answer = answer
		record.Answer.Undo = record.Line()
		saved, err := h.linkedMoves.Update(plan.ref, func(LinkedMoveRecord, bool) (LinkedMoveRecord, bool, error) {
			return record, true, nil
		})
		if err == nil {
			answer.Undo = saved.Line()
		}
	}
	return answer
}

func moveMessage(answer LinkedMoveAnswer) string {
	var b strings.Builder
	switch answer.Moved {
	case answer.Total:
		b.WriteString(movedText(answer.Moved, answer.DestinationLabel) + ".")
	case 0:
		b.WriteString("Nothing was moved.")
	default:
		b.WriteString("Moved " + itoaCount(answer.Moved) + " of " + itemCount(answer.Total) + " to " + answer.DestinationLabel + ".")
	}
	for _, outcome := range answer.Outcomes {
		switch {
		case outcome.Result != "moved":
			b.WriteString(" “" + outcome.Name + "” stayed where it is: " + outcome.Message)
		case outcome.Message != "":
			b.WriteString(" “" + outcome.Name + "”: " + outcome.Message)
		}
	}
	if len(answer.Unmatched) > 0 {
		b.WriteString(" Ori could not match " + strings.Join(quoteAll(answer.Unmatched), ", ") +
			" at the new place, so nothing was merged; it shows as not available until a Rescan finds it.")
	}
	for _, made := range answer.Made {
		b.WriteString(" Made the folder " + made + ".")
	}
	return b.String()
}

// itemStep is what happened to one item of a move or an Undo.
type itemStep struct {
	moved     bool
	followed  int
	unmatched []string
	// message says why the item stayed, or, for one that moved, what could not
	// follow it.
	message string
	// home is what the Home kept of this item's move, for its Undo.
	home json.RawMessage
}

func itoaCount(n int) string {
	return strings.TrimSuffix(strings.TrimSuffix(itemCount(n), " items"), " item")
}

func quoteAll(names []string) []string {
	out := make([]string, 0, len(names))
	for _, name := range names {
		out = append(out, "“"+name+"”")
	}
	return out
}

// moveOneItem moves one item and carries what it takes with it, all or
// nothing: when a song's workspace or the Home cannot follow, the item goes
// back (only the very entry that moved, never over another), and then the
// links that followed it. When even that fails the item is where it went, is
// recorded as moved, and the words say what did not follow.
func (h *HTTPHandler) moveOneItem(plan *linkedMovePlan, index int, root, into *os.Root) itemStep {
	item := plan.items[index]
	parent, name, release, err := containedParent(root, item.rel)
	if err != nil {
		return itemStep{message: "It changed since it was listed."}
	}
	defer release()
	to := path.Join(plan.targetOf(index), item.name)
	dest := plan.destRef()
	if !linkedParentStillHere(plan.ref.Path, plan.rootID, item.rel, parent) || !linkedParentStillHere(dest.Path, plan.destRootID(), to, into) {
		return itemStep{message: "It changed since it was listed."}
	}
	if err := moveLinkedItem(parent, name, into, item.version, item.folder); err != nil {
		return itemStep{message: moveFailure(err)}
	}
	putBack := func() bool { return returnItem(into, parent, name, item.witness, item.folder) }
	toAbs := canonicalWorkspaceRoot(filepath.Join(dest.Path, filepath.FromSlash(to)))
	restore, songName, err := h.carryItemSongs(plan, index, toAbs)
	if err != nil {
		if putBack() {
			restore()
			return itemStep{message: "Ori could not update “" + songName + "”’s workspace, so the folder was put back."}
		}
		return itemStep{moved: true, message: "It moved, but Ori could not update “" + songName + "”’s workspace or put the folder back. Relink that song’s folder from its workspace."}
	}
	if (len(item.songs) == 0 && item.home == nil) || h.linkedMoveSongs == nil || plan.review.Unrecorded {
		return itemStep{moved: true}
	}
	followed := h.linkedMoveSongs.FollowLinkedMove(plan.request, LinkedMoveItem{From: item.rel, To: to, Folder: item.folder, Home: item.home})
	if followed.Err != nil {
		if putBack() {
			restore()
			return itemStep{message: "Ori could not record the move in " + homeName(plan) + ", so it was put back."}
		}
		return itemStep{moved: true, message: "It moved, but Ori could not record it in " + homeName(plan) + " or put it back. A Rescan will find what it holds."}
	}
	return itemStep{moved: true, followed: followed.Followed, unmatched: followed.Unmatched, home: followed.Home}
}

// returnItem moves an item back from where it just went, but only the very
// entry that moved (same kind, same witness) and only to a free name.
func returnItem(at, back *os.Root, name, witness string, folder bool) bool {
	info, err := at.Lstat(name)
	if err != nil || directoryid.Witness(info) != witness || info.IsDir() != folder {
		return false
	}
	return moveLinkedItem(at, name, back, sourceVersion(info), folder) == nil
}

// homeName is the Home the move's songs belong to, for the words that say
// it could not be written.
func homeName(plan *linkedMovePlan) string {
	if plan.review.Home != "" {
		return plan.review.Home
	}
	return "the Base"
}

func moveFailure(err error) string {
	switch {
	case errors.Is(err, os.ErrExist):
		return "An item with that name is already there. Nothing was replaced."
	case errors.Is(err, ErrSourceChanged):
		return "It changed since it was listed."
	default:
		return "Could not move it. Check folder permissions and that both folders are on the same disk."
	}
}

// carryItemSongs moves the links that were assigned, before anything moved,
// to one moved item: each to the item's new folder (toAbs, resolved spelling)
// joined with its path below it. It returns how to take back the ones it
// carried (to be called once the folder is back), and, on failure, the song it
// could not carry.
func (h *HTTPHandler) carryItemSongs(plan *linkedMovePlan, index int, toAbs string) (func(), string, error) {
	var done []func()
	restore := func() {
		for i := len(done) - 1; i >= 0; i-- {
			done[i]()
		}
	}
	for _, song := range plan.carried {
		var moves, back []linkMove
		for _, link := range song.links {
			if link.item != index {
				continue
			}
			to := filepath.Clean(filepath.Join(toAbs, link.tail))
			moves = append(moves, linkMove{id: link.ref.ID, from: link.ref.Path, to: to})
			back = append(back, linkMove{id: link.ref.ID, from: to, to: link.ref.Path})
		}
		if len(moves) == 0 {
			continue
		}
		if err := h.carrySongLinks(song, moves, true); err != nil {
			return restore, song.carry.Song, err
		}
		done = append(done, func() { _ = h.carrySongLinks(song, back, false) })
	}
	return restore, "", nil
}

var (
	errSongLinkChanged  = errors.New("the song's link changed")
	errSongGrantRefused = errors.New("the song's write access cannot follow it")
)

// carrySongLinks gives each of a song workspace's links inside a moved folder
// its new path, with its write grant and its Open stamp, in one workspace
// write (C15). The stamp is carried only when the folder and the project file
// keep the witnesses they had before the rename; otherwise the link keeps its
// old stamp, which no longer matches, and Open refuses as for any changed
// attachment.
//
// check is set on the way out (and on Undo's way back, which is a move of its
// own): a write grant moves only when its new place passes the checks a new
// link passes, decided in this same write against the folder that is there.
// It is not set when a carry is taken back, which restores what was.
func (h *HTTPHandler) carrySongLinks(song *carriedSong, moves []linkMove, check bool) error {
	var before, after *Workspace
	err := h.store.Update(song.workspaceID, func(current *Workspace) error {
		before = &Workspace{ID: current.ID, MCPBindings: current.GetMCPBindings()}
		after = current
		for _, m := range moves {
			live, err := current.GetDirectoryReference(m.id)
			if err != nil || live.Path != m.from {
				return errSongLinkChanged
			}
			next := *live
			next.Path = m.to
			if next.ID == song.carry.RefID && song.carry.File != "" && song.stampHolds {
				if dirID, fileID, ok := AttachedFileWitnesses(next.Path, song.carry.File); ok && dirID == song.dirID && fileID == song.fileID {
					next.AttachedFileStamp = AttachedFileStamp(next, song.carry.File, dirID, fileID)
				}
			}
			if err := current.UpdateDirectoryReference(next); err != nil {
				return err
			}
			if current.hasLinkedFolderGrant(next.ID) {
				if check && h.folderWriteRefusal(current, next.Path, next.ID, song.elsewhere) != nil {
					return errSongGrantRefused
				}
				if err := current.moveLinkedFolderGrant(next.ID, next.Path); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	h.refreshFilesystemConnections(before, after)
	if h.eventBus != nil {
		h.eventBus.Publish(Event{Type: EventWorkspaceUpdated, WorkspaceID: song.workspaceID, Source: "api",
			Data: map[string]any{"action": "directory_updated"}})
	}
	return nil
}

// openLinkedFolder opens rel inside root ("" is root itself).
func openLinkedFolder(root *os.Root, rel string) (*os.Root, func(), error) {
	if rel == "" {
		return root, func() {}, nil
	}
	parent, name, release, err := containedParent(root, rel)
	if err != nil {
		return nil, func() {}, err
	}
	dir, err := openContainedDir(parent, name)
	release()
	if err != nil {
		return nil, func() {}, err
	}
	return dir, func() { _ = dir.Close() }, nil
}

// UndoLinkedMove handles POST …/directories/{dirId}/undo-move.
func (h *HTTPHandler) UndoLinkedMove(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !ExactLocalOrigin(r) {
		orihttp.Forbidden(w, "Use Files on the local Mac for this action")
		return
	}
	if !h.linkedDesktop || h.typedFolderPaths == nil {
		orihttp.ServiceUnavailable(w, "This action requires a local Mac")
		return
	}
	var body struct {
		MoveID string `json:"move_id"`
	}
	kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	d.DisallowUnknownFields()
	if r.URL.RawQuery != "" || err != nil || kind != "application/json" || d.Decode(&body) != nil || d.Decode(new(any)) != io.EOF ||
		body.MoveID == "" || len(body.MoveID) > 64 {
		orihttp.BadRequest(w, "Name the move to undo")
		return
	}
	ref, err := h.linkedFileSource(r.PathValue("workspaceID"), r.PathValue("dirId"))
	if err != nil || h.linkedMoves == nil {
		orihttp.NotFound(w, "Linked folder unavailable. Refresh Files.")
		return
	}
	// A move into a second link is undone under both links' locks, in Move's
	// order. The record says which link; it is read again under the locks.
	intoID := ""
	if early, ok, err := h.linkedMoves.Get(ref); err == nil && ok && early.Into != nil {
		intoID = early.Into.LinkID
	}
	unlock := lockLinkedMovePair(ref.WorkspaceID, ref.ID, intoID)
	defer unlock()
	h.settleTicketMoveLocked(ref)
	record, ok, err := h.linkedMoves.Get(ref)
	if err != nil || !ok || record.ID != body.MoveID || (record.Into != nil && record.Into.LinkID != intoID) {
		orihttp.Conflict(w, "That move can no longer be undone. Refresh Files.")
		return
	}
	if record.Desktop {
		owner := h.desktopOwner(r.Context(), ref.WorkspaceID)
		if owner == "" || (record.DesktopScope != "" && deskScope(owner, ref, record.RootIdentity) != record.DesktopScope) {
			orihttp.Forbidden(w, "Check the owner of this Desktop.")
			return
		}
	}
	if record.UndoClaimedAt != nil {
		// A second press, a second tab or a retry: the first run's answer.
		if record.Undo != nil {
			replay := *record.Undo
			replay.Replayed = true
			writeJSON(w, http.StatusOK, replay)
			return
		}
		orihttp.Conflict(w, "Ori stopped before it finished putting these items back. Refresh Files and check the folder.")
		return
	}
	if !h.validMutationFolder(ref.Path) {
		orihttp.Forbidden(w, "This folder is protected. Nothing was put back.")
		return
	}
	root, rootID, err := openLinkedRoot(ref.Path)
	if err != nil || rootID != record.RootIdentity {
		// Not claimed: the line stays, to try again once the folder is back.
		orihttp.Conflict(w, "The linked folder is not available now. Nothing was put back; try again when it is connected.")
		return
	}
	defer func() { _ = root.Close() }()
	into := undoInto{ref: ref, root: root, rootID: record.RootIdentity}
	if record.Into != nil {
		second, refusal, status := h.openUndoInto(ref, rootID, record)
		if refusal != "" {
			// Not claimed either: an unlinked folder is never reached through
			// what the record remembers of it.
			writeJSON(w, status, orihttp.APIError{Code: http.StatusText(status), Message: refusal})
			return
		}
		defer func() { _ = second.root.Close() }()
		into = second
	}
	if record.Desktop && h.desktopLock != nil {
		release := h.desktopLock()
		defer release()
	}
	if record.Desktop && (h.desktopOwner(r.Context(), ref.WorkspaceID) == "" || h.ownDesktop == nil || !h.ownDesktop(ref.Path) || !h.desktopWritable(ref) || !h.desktopWritable(into.ref)) {
		orihttp.Forbidden(w, "Desktop or the linked destination is no longer writable. Nothing was put back.")
		return
	}
	now := time.Now().UTC()
	if _, err := h.linkedMoves.Update(ref, func(current LinkedMoveRecord, found bool) (LinkedMoveRecord, bool, error) {
		if !found || current.ID != record.ID || current.UndoClaimedAt != nil {
			return current, found, errors.New("claimed")
		}
		current.UndoClaimedAt = &now
		return current, true, nil
	}); err != nil {
		orihttp.Conflict(w, "That move can no longer be undone. Refresh Files.")
		return
	}
	answer := h.runLinkedUndo(ref, root, into, record)
	done := time.Now().UTC()
	_, _ = h.linkedMoves.Update(ref, func(current LinkedMoveRecord, found bool) (LinkedMoveRecord, bool, error) {
		if !found || current.ID != record.ID {
			return current, found, nil
		}
		current.Undo, current.UndoCompletedAt = &answer, &done
		return current, true, nil
	})
	if record.DesktopScope != "" {
		doc, err := h.linkedMoves.desktopJournal()
		if err != nil || h.linkedMoves.recordDesk(desktopView{scope: record.DesktopScope, board: doc.Desks[record.DesktopScope]}, answer.Message, answer.Outcomes) != nil {
			answer.Message += " Decision history could not be saved."
		}
	}
	// The files are back whatever becomes of the ticket.
	if said := h.settleTicketMoveLocked(ref); said != "" {
		answer.Message += " " + said
	}
	writeJSON(w, http.StatusOK, answer)
}

// undoInto is where a move's items went, for its Undo: the link itself, or
// the second link a reviewed move filed into, opened and proved.
type undoInto struct {
	ref    DirectoryReference
	root   *os.Root
	rootID string
}

// openUndoInto finds and opens the second link of a move between two links:
// still linked as it was (the same link, path and creation), still a folder
// Files may change, the very folder it was, on the same disk as the first. A
// refusal, with its status, says why nothing was put back.
func (h *HTTPHandler) openUndoInto(ref DirectoryReference, rootID string, record LinkedMoveRecord) (undoInto, string, int) {
	label := record.Into.Label
	fresh, err := h.linkedFileSource(ref.WorkspaceID, record.Into.LinkID)
	if err != nil || !record.matchesInto(fresh) {
		return undoInto{}, label + " is no longer linked, so this move can’t be undone here.", http.StatusConflict
	}
	if !h.validMutationFolder(fresh.Path) {
		return undoInto{}, label + " is protected. Nothing was put back.", http.StatusForbidden
	}
	root, id, err := openLinkedRoot(fresh.Path)
	if err != nil || id != record.Into.RootIdentity || !sameDisk(rootID, id) {
		if err == nil {
			_ = root.Close()
		}
		return undoInto{}, label + " is not available now. Nothing was put back; try again when it is connected.", http.StatusConflict
	}
	return undoInto{ref: fresh, root: root, rootID: id}, "", 0
}

// runLinkedUndo puts each item back, newest first, with every check a move
// makes, and then removes a folder the move made if it is empty (C6, C8).
// into is where the items went: root itself, or a move's second link.
func (h *HTTPHandler) runLinkedUndo(ref DirectoryReference, root *os.Root, into undoInto, record LinkedMoveRecord) LinkedUndoAnswer {
	answer := LinkedUndoAnswer{MoveID: record.ID, Outcomes: []LinkedMoveOutcome{}}
	for i := len(record.Items) - 1; i >= 0; i-- {
		item := record.Items[i]
		outcome := LinkedMoveOutcome{Name: item.Name, Path: item.To}
		step := h.undoOneItem(ref, root, into, record, item)
		outcome.Message = step.message
		if !step.moved {
			outcome.Result = "stayed"
			answer.NotBack++
		} else {
			outcome.Result = "back"
			h.downloadHelp.putBack(ref.Path, root, item.From)
			answer.Back++
			answer.Unmatched = append(answer.Unmatched, step.unmatched...)
		}
		answer.Outcomes = append(answer.Outcomes, outcome)
	}
	for i := len(record.CreatedFolders) - 1; i >= 0; i-- {
		made := record.CreatedFolders[i]
		parent, name, release, err := containedParent(into.root, made.To)
		if err != nil {
			continue
		}
		if removeEmptyFolder(parent, name, made.Witness) != nil {
			answer.Outcomes = append(answer.Outcomes, LinkedMoveOutcome{Name: made.Name, Path: made.To, Result: "kept",
				Message: "The new folder “" + made.Name + "” stays because something else is in it now."})
		}
		release()
	}
	answer.Message = undoMessage(answer)
	return answer
}

func undoMessage(answer LinkedUndoAnswer) string {
	var b strings.Builder
	total := answer.Back + answer.NotBack
	switch {
	case answer.NotBack == 0:
		b.WriteString("Put back " + itemCount(answer.Back) + ".")
	case answer.Back == 0:
		b.WriteString("Nothing was put back.")
	default:
		b.WriteString("Put back " + itoaCount(answer.Back) + " of " + itemCount(total) + ".")
	}
	for _, outcome := range answer.Outcomes {
		switch {
		case outcome.Result == "stayed":
			b.WriteString(" “" + outcome.Name + "” stayed where it is: " + outcome.Message)
		case outcome.Result == "kept":
			b.WriteString(" " + outcome.Message)
		case outcome.Message != "":
			b.WriteString(" “" + outcome.Name + "”: " + outcome.Message)
		}
	}
	if len(answer.Unmatched) > 0 {
		b.WriteString(" Ori could not match " + strings.Join(quoteAll(answer.Unmatched), ", ") +
			" where it went back, so nothing was merged; it shows as not available until a Rescan finds it.")
	}
	return b.String()
}

// undoFailure says why an item could not be put back.
func undoFailure(err error) string {
	switch {
	case errors.Is(err, os.ErrExist):
		return "Its old place is taken."
	case errors.Is(err, ErrSourceChanged):
		return "It changed while Ori was putting it back."
	default:
		return "Could not put it back. Check folder permissions."
	}
}

// undoOneItem puts one item back. The item must be the very entry that moved
// (the same kind and witness at the place it went) and its old place must be
// free; anything else stays and is named (C8). The item is taken from into
// (where it went) back to root (where it was).
func (h *HTTPHandler) undoOneItem(ref DirectoryReference, root *os.Root, into undoInto, record LinkedMoveRecord, item LinkedMovedEntry) itemStep {
	stay := func(message string) itemStep { return itemStep{message: message} }
	at, name, release, err := containedParent(into.root, item.To)
	if err != nil {
		return stay("It was moved or renamed since.")
	}
	defer release()
	info, err := at.Lstat(name)
	if err != nil {
		return stay("It was moved or renamed since.")
	}
	if directoryid.Witness(info) != item.Witness || info.IsDir() != item.Folder || (!item.Folder && !info.Mode().IsRegular()) {
		return stay("It was replaced since.")
	}
	back, base, releaseBack, err := containedParent(root, item.From)
	if err != nil {
		return stay("Its old folder is not there now.")
	}
	defer releaseBack()
	if base != name {
		return stay("It was renamed since.")
	}
	fromParent := path.Dir(item.From)
	if fromParent != "." && !h.validMutationFolder(filepath.Join(ref.Path, filepath.FromSlash(fromParent))) {
		return stay("Its old folder is protected.")
	}
	if item.Folder && !h.validMutationFolder(filepath.Join(into.ref.Path, filepath.FromSlash(item.To))) {
		return stay("It is protected now.")
	}
	if !linkedParentStillHere(into.ref.Path, into.rootID, item.To, at) || !linkedParentStillHere(ref.Path, record.RootIdentity, item.From, back) {
		return stay("It changed while Ori was putting it back.")
	}
	if record.Into != nil {
		// A Desktop move never carries a workspace or a song. Recheck the
		// exact original and any new protections before reversing it.
		if record.Desktop && item.Folder {
			if _, err := desktopTree(at, name); err != nil {
				return stay("The folder could not be fully checked.")
			}
		}
		if record.Desktop && (item.Birth == "" || entryBirthIdentity(info) != item.Birth || !h.desktopMovable(into.ref, into.rootID, name, sourceVersion(info), item.Folder)) {
			return stay("It was replaced or is protected now.")
		}
		if err := moveLinkedItem(at, name, back, sourceVersion(info), item.Folder); err != nil {
			return stay(undoFailure(err))
		}
		return itemStep{moved: true}
	}
	// The way back is a move of its own: the songs it holds are checked and
	// carried again, as on the way out.
	plan := &linkedMovePlan{ref: ref, rootID: record.RootIdentity, carried: map[string]*carriedSong{}, dest: fromParent}
	if plan.dest == "." {
		plan.dest = ""
	}
	plan.items = []linkedMovePlanItem{{rel: item.To, name: name, version: sourceVersion(info), folder: item.Folder, witness: item.Witness}}
	if err := h.reviewMoveSongs(plan); err != nil {
		var refusal *moveRefusal
		if errors.As(err, &refusal) {
			return stay(strings.TrimSuffix(strings.TrimSuffix(refusal.message, " Nothing was moved."), ".") + ".")
		}
		return stay("It holds another workspace’s linked folder.")
	}
	plan.request.MoveID = "undo-" + record.ID
	if err := moveLinkedItem(at, name, back, sourceVersion(info), item.Folder); err != nil {
		return stay(undoFailure(err))
	}
	putForward := func() bool { return returnItem(back, at, name, item.Witness, item.Folder) }
	toAbs := canonicalWorkspaceRoot(filepath.Join(ref.Path, filepath.FromSlash(item.From)))
	restore, songName, err := h.carryItemSongs(plan, 0, toAbs)
	if err != nil {
		if putForward() {
			restore()
			return itemStep{message: "Ori could not update “" + songName + "”’s workspace, so it stayed where it is."}
		}
		return itemStep{moved: true, message: "It went back, but Ori could not update “" + songName + "”’s workspace. Relink that song’s folder from its workspace."}
	}
	if (len(plan.items[0].songs) == 0 && item.Home == nil) || h.linkedMoveSongs == nil || plan.review.Unrecorded {
		return itemStep{moved: true}
	}
	followed := h.linkedMoveSongs.FollowLinkedMove(plan.request, LinkedMoveItem{From: item.To, To: item.From, Folder: item.Folder,
		Home: item.Home, Undo: true})
	if followed.Err != nil {
		if putForward() {
			restore()
			return itemStep{message: "Ori could not record the move in " + homeName(plan) + ", so it stayed where it is."}
		}
		return itemStep{moved: true, message: "It went back, but Ori could not record it in " + homeName(plan) + ". A Rescan will find what it holds."}
	}
	return itemStep{moved: true, followed: followed.Followed, unmatched: followed.Unmatched}
}
