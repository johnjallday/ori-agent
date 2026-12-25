package workspace

import (
	"bytes"
	"crypto/hmac"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// An Inbox choice is never a raw destination path. Existing folders carry
// Files' signed selection. A new leaf is separate and needs an explicit tick.
type inboxChoice struct {
	linkedMoveBodyItem
	Decision string `json:"decision,omitempty"`
	// A duplicate cleanup signs the retained file alongside each copy.
	CopyOf      *linkedMoveBodyItem `json:"copy_of,omitempty"`
	Into        string              `json:"into,omitempty"`
	Folder      string              `json:"folder,omitempty"`
	Destination string              `json:"destination,omitempty"`
	NewFolder   string              `json:"new_folder,omitempty"`
	Create      bool                `json:"create,omitempty"`
}
type inboxRequest struct {
	Manager      *ManagerAssignment `json:"manager,omitempty"`
	Action       string             `json:"action"`
	ID           string             `json:"id,omitempty"`
	Items        []inboxChoice      `json:"items,omitempty"`
	Confirmation string             `json:"confirmation,omitempty"`
	Scope        []string           `json:"scope,omitempty"`
	Approved     []inboxDestination `json:"approved,omitempty"`
	// Examples and Rules are what the page listed under "Also sent"; Ask lead
	// sends them back and is refused when they are no longer the input's.
	Examples []FolderSuggestionExample `json:"examples,omitempty"`
	Rules    []string                  `json:"rules,omitempty"`
	// AnswerID names the lead's answer the server kept for Confirm batch.
	AnswerID string `json:"answer_id,omitempty"`
	// Example names one earlier decision to forget; On is the learning switch.
	Example string `json:"example,omitempty"`
	On      *bool  `json:"on,omitempty"`
}
type inboxDestination struct {
	Into      string `json:"into"`
	Label     string `json:"label"`
	Folder    string `json:"folder"`
	Selection string `json:"selection"`
}

func (h *HTTPHandler) DownloadBatch(w http.ResponseWriter, r *http.Request) {
	var req inboxRequest
	ref, err := h.suggestionRequest(w, r, &req)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	// History and what was learned live in Ori's own records: reading them, or
	// forgetting and switching learning, needs no write access to Downloads.
	private := slices.Contains([]string{"history", "learned", "forget", "forget-all", "learning"}, req.Action)
	if h.ownDownloads == nil || !h.ownDownloads(ref.Path) || (!private && !desktopWriteAccess(ref.Path)) {
		writeMoveRefusal(w, refuse(http.StatusForbidden, "Check Downloads access on this Mac."))
		return
	}
	answer, err := h.runInbox(r, ref, req)
	// The model never runs while a Files move lock or folder handle is held.
	if turn, ok := answer.(*inboxTurn); ok && err == nil {
		answer, err = h.askInboxLead(r.Context(), ref, turn)
	}
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, answer)
}

// Take actual workspace links in the same order as Files' pair lock. Never
// allocate a permanent move lock for a client-provided, unknown link ID.
func (h *HTTPHandler) lockInbox(ref DirectoryReference) (func(), error) {
	refs, err := h.linkedFileSources(ref.WorkspaceID)
	if err != nil {
		return nil, errSuggestionStale
	}
	ids := []string{ref.ID}
	for _, d := range refs {
		ids = append(ids, d.ID)
	}
	slices.Sort(ids)
	var release []func()
	for _, id := range slices.Compact(ids) {
		release = append(release, lockLinkedMoveKey(ref.WorkspaceID, id))
	}
	return func() {
		for i := len(release) - 1; i >= 0; i-- {
			release[i]()
		}
	}, nil
}

func (h *HTTPHandler) runInbox(r *http.Request, ref DirectoryReference, req inboxRequest) (any, error) {
	unlock, err := h.lockInbox(ref)
	if err != nil {
		return nil, err
	}
	defer unlock()
	fresh, err := h.linkedFileSource(ref.WorkspaceID, ref.ID)
	if err != nil || fresh != ref {
		return nil, errSuggestionStale
	}
	root, id, err := openLinkedRoot(ref.Path)
	if err != nil {
		return nil, errSuggestionStale
	}
	defer func() { _ = root.Close() }()
	// Two workspaces may both point at the user's Downloads folder. Take
	// the physical-root lock last, before reading history or validating a
	// keeper. Opposite cleanup decisions must never both pass validation.
	if req.Action == "confirm" || req.Action == "undo" {
		unlockRoot := lockLinkedMoveKey("", id)
		defer unlockRoot()
	}
	current := func() bool {
		if req.Manager == nil {
			return true
		}
		m, ok := h.assignedManager(r, *req.Manager)
		return ok && m.Root == id
	}
	if req.Manager != nil {
		if !current() || req.Manager.Idea != "tidy" || !slices.Contains([]string{"preview", "confirm", "undo"}, req.Action) {
			return nil, errSuggestionStale
		}
		for _, item := range req.Items {
			if item.CopyOf == nil || item.Decision != "trash" {
				return nil, errSuggestionStale
			}
		}
	}
	if req.Action == "destinations" {
		return h.inboxDestinations(ref, id, req.Scope, placeProbe(time.Now()))
	}
	if req.Action == "learned" {
		return h.learnedView(ref, id)
	}
	if req.Action == "forget" || req.Action == "forget-all" || req.Action == "learning" {
		return h.changeLearned(ref, id, req)
	}
	history, err := h.linkedMoves.inboxHistory(ref, id)
	if err != nil {
		return nil, err
	}
	if req.Action == "history" {
		receipts := make([]inboxReceipt, 0, len(history))
		writable := desktopWriteAccess(ref.Path)
		for _, b := range history {
			receipt := b.receipt()
			receipt.CanUndo = writable && receipt.CanUndo
			receipts = append(receipts, receipt)
		}
		return receipts, nil
	}
	for _, b := range history {
		if b.ID != req.ID {
			continue
		}
		if req.Manager != nil && b.ManagerID != req.Manager.Instance {
			return nil, errSuggestionStale
		}
		if req.Action == "undo" {
			return h.undoInbox(ref, root, id, b, current)
		}
		if req.Action == "confirm" && req.Confirmation == b.Confirmation {
			return b.receipt(), nil
		}
		return nil, errSuggestionStale
	}
	sources := make([]linkedMoveBodyItem, len(req.Items))
	for i, item := range req.Items {
		sources[i] = item.linkedMoveBodyItem
	}
	parent, err := selectionParent(sources)
	if err != nil || parent != "" {
		return nil, refuse(http.StatusBadRequest, "Select 1–200 different loose files in Downloads.")
	}
	if req.Action == "duplicates" {
		return h.findDownloadCopies(r.Context(), ref, root, id, sources)
	}
	if req.Action == "compare" {
		return h.compareDownloads(ref, root, id, sources)
	}
	if req.Action == "share" {
		t, err := h.buildInboxTurn(ref, root, id, req, sources)
		if err != nil {
			return nil, err
		}
		return t.share(), nil
	}
	if req.Action == "suggest" {
		return h.prepareInboxTurn(ref, root, id, req, sources)
	}
	if (req.Action != "preview" && req.Action != "confirm") || uuid.Validate(req.ID) != nil {
		return nil, errSuggestionStale
	}
	previous := ""
	if len(history) > 0 {
		previous = history[0].ID
	}
	// Include the last receipt in the signature so even an evicted confirmation
	// cannot be replayed. Confirm never trusts labels or outcomes from the page.
	expires, ok := linkedExpiry(sources[0].Selection, time.Now())
	if !ok {
		return nil, errSuggestionStale
	}
	proof := []any{previous, req.Items}
	if req.Manager != nil {
		proof = append(proof, req.Manager)
	}
	token := h.signLinked(ref, id, req.ID, "inbox", proof, expires)
	if token == "" || req.Action == "confirm" && !hmac.Equal([]byte(token), []byte(req.Confirmation)) {
		return nil, errSuggestionStale
	}
	listing, err := listContainedPage(ref.Path, "")
	if err != nil || listing.rootIdentity != id {
		return nil, errSuggestionStale
	}
	seen, _, _, err := h.linkedMoves.reviewSnapshot(ref, listing)
	if err != nil {
		return nil, errInboxStore
	}
	if err := h.validateCopyBatch(ref, root, id, req.Items); err != nil {
		return nil, err
	}
	batch := inboxBatch{ID: req.ID, Confirmation: token, At: time.Now().UTC()}
	if req.Manager != nil {
		batch.ManagerID = req.Manager.Instance
	}
	for _, c := range req.Items {
		e := inboxEntry{Name: c.Path, Action: c.Decision, Result: "not attempted"}
		if c.Decision != "move" && c.Decision != "keep" && c.Decision != "later" && c.Decision != "trash" {
			return nil, errSuggestionStale
		}
		if c.Decision == "move" && (c.Into == "" || c.Destination == "" || c.Create != (c.NewFolder != "") || c.Create && c.Folder != "") {
			return nil, errSuggestionStale
		}
		if c.Decision == "later" {
			e.Result = "later"
		}
		batch.Entries = append(batch.Entries, e)
	}
	if req.Action == "preview" {
		for i, c := range req.Items {
			if c.Decision == "later" {
				continue
			}
			if !current() {
				return nil, errSuggestionStale
			}
			if err := h.inboxItem(ref, root, id, c, &batch.Entries[i], seen, nil); err != nil {
				return nil, refuse(http.StatusConflict, c.Path+": "+err.Error())
			}
		}
		return map[string]any{"confirmation": token, "review": batch.receipt()}, nil
	}
	if !current() {
		return nil, errSuggestionStale
	}
	save := func() error { return h.linkedMoves.saveInbox(ref, id, batch) }
	if err := save(); err != nil {
		return nil, err
	}
	// No id, an unknown one or an expired one is a manual review: its moves
	// are still examples, and nothing reaches the tally.
	leads := h.inboxAnswers.take(req.AnswerID, ref, id)
	for i, c := range req.Items {
		if c.Decision == "later" {
			continue
		}
		e := &batch.Entries[i]
		// A large batch can outlive a hire. Preserve what already happened,
		// stop before reading the next pair and keep the receipt usable.
		if !current() {
			e.Message = managerChanged
			if err := save(); err != nil {
				return nil, err
			}
			break
		}
		if err := h.inboxItem(ref, root, id, c, e, seen, &inboxCommit{prior: batch.Entries[:i], save: save, current: current}); err != nil {
			if errors.Is(err, errInboxStore) {
				return nil, err
			}
			e.Result = "failed"
			e.Message = err.Error()
		} else if lead, ok := leads[e.Identity]; ok && e.Identity != "" {
			// In the same write that records the outcome.
			e.Asked, e.Tally = true, lead.tally(c)
		}
		if err := save(); err != nil {
			return nil, err
		}
	}
	receipt := batch.receipt()
	receipt.Offer = h.offerRule(ref, id, batch.ID, "")
	return receipt, nil
}

const managerChanged = "The manager changed. Check Mailroom history to continue."

type inboxCommit struct {
	current func() bool
	prior   []inboxEntry
	save    func() error
	keeper  func() bool
}

func (h *HTTPHandler) checkedInboxFile(ref DirectoryReference, root *os.Root, id string, src linkedMoveBodyItem) (linkedMovePlanItem, bool) {
	expires, valid := linkedExpiry(src.Selection, time.Now())
	item, ok := h.checkMoveItem(ref, root, id, src.Path, src.Selection, expires)
	return item, valid && ok && !item.folder && item.downloadID != ""
}

func (h *HTTPHandler) compareDownloads(ref DirectoryReference, root *os.Root, id string, items []linkedMoveBodyItem) (map[string]string, error) {
	if len(items) != 2 {
		return nil, refuse(http.StatusBadRequest, "Choose exactly two files to compare.")
	}
	result := map[string]string{"comparison": "inconclusive"}
	var data [2][]byte
	for i, src := range items {
		item, ok := h.checkedInboxFile(ref, root, id, src)
		if !ok {
			return result, nil
		}
		file, err := ReadVersionedFile(ref.Path, src.Path, copyFileLimit, id, item.version)
		if err != nil {
			return result, nil
		}
		data[i] = file.Data
	}
	for _, src := range items {
		if _, ok := h.checkedInboxFile(ref, root, id, src); !ok {
			return result, nil
		}
	}
	result["comparison"] = "different"
	if bytes.Equal(data[0], data[1]) {
		result["comparison"] = "identical"
	}
	return result, nil
}

// Destinations are read only on demand. Keep the signed root even for
// Downloads itself: it can parent a new folder, but isn't a move target.
func (h *HTTPHandler) inboxDestinations(ref DirectoryReference, id string, scope []string, probe int64) ([]inboxDestination, error) {
	if len(scope) == 0 || len(scope) > 32 {
		return nil, refuse(http.StatusBadRequest, "Choose between 1 and 32 linked folders.")
	}
	var out []inboxDestination
	for index, link := range scope {
		if link == "" {
			return nil, errSuggestionStale
		}
		d, rootID := ref, id
		if link != ref.ID {
			place, err := h.choosePlace(ref, id, link)
			if err != nil || place == nil {
				return nil, errSuggestionStale
			}
			d, rootID = place.ref, place.rootID
		}
		if !desktopWriteAccess(d.Path) {
			return nil, errSuggestionStale
		}
		out = append(out, inboxDestination{link, linkLabel(d), "", h.destinationSelection(d, rootID, "", rootID, probe)})
		folders, err := h.placeFolders(d, rootID, probe)
		if err != nil {
			return nil, errSuggestionStale
		}
		for _, entry := range folders {
			if len(out) >= placeFolderMax-(len(scope)-index-1) {
				break
			}
			if !sameDisk(id, entry.Version.Identity) || !desktopWriteAccess(filepath.Join(d.Path, entry.RelativePath)) {
				continue
			}
			out = append(out, inboxDestination{link, linkLabel(d), entry.RelativePath, h.linkedActions(d, rootID, entry, probe).DestinationSelection})
		}
	}
	return out, nil
}

func (h *HTTPHandler) inboxItem(ref DirectoryReference, root *os.Root, id string, c inboxChoice, e *inboxEntry, seen map[string]bool, commit *inboxCommit) error {
	fresh, err := h.linkedFileSource(ref.WorkspaceID, ref.ID)
	if err != nil || fresh != ref || !h.validMutationFolder(ref.Path) || !linkedParentStillHere(ref.Path, id, c.Path, root) {
		return errSuggestionStale
	}
	item, ok := h.checkedInboxFile(ref, root, id, c.linkedMoveBodyItem)
	if !ok || seen[item.downloadID] {
		return errSuggestionStale
	}
	e.Identity, e.Version = item.downloadID, item.version
	if c.Decision == "keep" {
		if commit != nil {
			e.Result = "kept"
		}
		return nil
	}
	plan := &linkedMovePlan{ref: ref, rootID: id, items: []linkedMovePlanItem{item}}
	destRoot := root
	if c.Decision == "move" {
		place, err := h.choosePlace(ref, id, c.Into)
		if err != nil {
			return err
		}
		if place != nil {
			destRoot, err = h.checkPlace(ref, id, place)
			if err != nil {
				return err
			}
			defer func() { _ = destRoot.Close() }()
			plan.into, plan.intoRootID = &place.ref, place.rootID
		} else if c.Folder == "" && !c.Create {
			return errSuggestionStale
		}
		if err := h.checkMoveDestination(plan, destRoot, c.Folder, c.Destination); err != nil {
			return err
		}
		if !sameDisk(id, plan.destWitness) || !desktopWriteAccess(filepath.Join(plan.destRef().Path, c.Folder)) {
			return errSuggestionStale
		}
		d := plan.destRef()
		e.Into = &LinkedMoveInto{LinkID: d.ID, LinkCreated: d.CreatedAt.UnixNano(), LinkPath: d.Path, RootIdentity: plan.destRootID(), Label: linkLabel(d)}
		e.RootID, e.Folder, e.Witness, e.Leaf = plan.destRootID(), c.Folder, plan.destWitness, item.name
		if c.Create {
			e.Folder = c.NewFolder
			if commit != nil {
				for _, prior := range commit.prior {
					if prior.Created && prior.Into.LinkID == c.Into && prior.Folder == c.NewFolder {
						plan.dest = c.NewFolder
						e.Witness = prior.Witness
						break
					}
				}
			}
			if plan.dest == "" {
				name, err := h.checkNewFolder(plan, destRoot, c.NewFolder)
				if err != nil {
					return err
				}
				if name != c.NewFolder {
					return errSuggestionStale
				}
				plan.newFolder = name
			}
		}
	}
	if err := h.reviewMoveSongs(plan); err != nil {
		return err
	}
	if len(plan.review.Songs) > 0 {
		return refuse(http.StatusConflict, "This file belongs to a song. Review it in Files.")
	}
	if c.CopyOf != nil {
		// Compare again on preview and on the final press. A missing or
		// edited keeper must never turn the other file into the last copy.
		if !h.stillCopies(ref, root, id, c.linkedMoveBodyItem, *c.CopyOf) {
			return errSuggestionStale
		}
	}
	if commit == nil {
		return nil
	}
	if c.Decision == "trash" {
		if !commit.current() {
			return refuse(http.StatusConflict, managerChanged)
		}
		trash, trashID, err := openInboxTrash(true)
		if err != nil || !sameDisk(id, trashID) {
			if trash != nil {
				_ = trash.Close()
			}
			return refuse(http.StatusForbidden, "Trash unavailable on this disk. Check permissions.")
		}
		defer func() { _ = trash.Close() }()
		e.RootID = trashID
		for i := 0; i < 1000; i++ {
			name := item.name
			if i > 0 {
				ext := filepath.Ext(name)
				name = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(name, ext), i, ext)
			}
			if _, err := trash.Lstat(name); errors.Is(err, os.ErrNotExist) {
				e.Leaf = name
				break
			}
		}
		if e.Leaf == "" {
			return refuse(http.StatusConflict, "No available name in Trash.")
		}
		if c.CopyOf != nil {
			commit.keeper = func() bool {
				_, ok := h.checkedInboxFile(ref, root, id, *c.CopyOf)
				return ok && linkedParentStillHere(ref.Path, id, c.CopyOf.Path, root)
			}
		}
		return commit.rename(root, trash, e)
	}
	if !h.placeStillLinked(&proposalPlace{ref: plan.destRef()}) {
		return errSuggestionStale
	}
	if plan.newFolder != "" {
		e.Result = "unconfirmed"
		if err := commit.save(); err != nil {
			return err
		}
		made, witness, err := makeMoveFolder(destRoot, plan.newFolder)
		if err != nil {
			return refuse(http.StatusConflict, "Could not create the folder. Check its name and permissions.")
		}
		defer func() { _ = made.Close() }()
		e.Created, e.Witness = true, witness
		return commit.rename(root, made, e)
	}
	dest, closeDest, err := openLinkedFolder(destRoot, e.Folder)
	if err != nil {
		return errSuggestionStale
	}
	defer closeDest()
	if info, err := dest.Stat("."); err != nil || directoryid.Witness(info) != e.Witness {
		return errSuggestionStale
	}
	return commit.rename(root, dest, e)
}

func (c *inboxCommit) rename(root, dest *os.Root, e *inboxEntry) error {
	e.Result = "unconfirmed"
	if err := c.save(); err != nil {
		return err
	}
	if e.Into != nil && !linkedParentStillHere(e.Into.LinkPath, e.RootID, filepath.Join(e.Folder, e.Leaf), dest) {
		return errSuggestionStale
	}
	if !c.current() {
		return refuse(http.StatusConflict, managerChanged)
	}
	if c.keeper != nil && !c.keeper() {
		return errSuggestionStale
	}
	if err := moveLinkedAs(root, e.Name, dest, e.Leaf, e.Version, false); err != nil {
		return errors.New(moveFailure(err))
	}
	info, err := dest.Lstat(e.Leaf)
	if err != nil || downloadIdentity(info) != e.Identity {
		return nil
	}
	// ctime changes on rename; bind Undo to the new version, not just the inode.
	after := sourceVersion(info)
	if after.Bytes != e.Version.Bytes || after.Modified != e.Version.Modified || after.Links != 1 {
		return nil
	}
	e.Version = after
	e.Result = "moved"
	if e.Action == "trash" {
		e.Result = "trashed"
	}
	return nil
}
