package workspace

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// A ticket's own move, reviewed and run in Files. The ticket keeps names a
// manager wrote; everything here is decided from the disk as it is now, under the
// rules a move by hand passes. A page names the ticket and the review it showed,
// never an item or a destination, and Move is the engine Files already has: one
// exclusive rename per item, songs carried, one record and one Undo
// (linked_move_planned.go).
//
// The record is written before the first rename and says which ticket the move is
// for. The ticket is told afterwards. Whatever stops Ori in between, the next look
// at the folder finishes the telling (settleTicketMoveLocked), so moved folders
// never stay beside a ticket that still offers to move them.

// DeclaresPerson reports a request that names no agent, run or review as its
// author. A caller that says nothing cannot be told from a person.
func DeclaresPerson(actor string, ids ...string) bool {
	actor = strings.ToLower(strings.TrimSpace(actor))
	return (actor == "" || actor == TicketActorUser) && strings.TrimSpace(strings.Join(ids, "")) == ""
}

// ticketMoveReview is what one review showed a person, kept on the server: the
// exact entries, the exact folders, and the names that were free.
type ticketMoveReview struct {
	workspaceID, ticketID string
	folder                WorkFolder
	rootID                string
	items                 []LinkedFolderMoveItem
	intos                 map[string]string // destination → its identity, "" for a new folder
	label                 string
	at                    time.Time
}

const maxTicketMoveReviews = 64

// ticketMoveReviews are the open reviews, newest kept, in memory only: after a
// restart a person reviews again.
type ticketMoveReviews struct {
	mu   sync.Mutex
	open map[string]ticketMoveReview
}

func (s *ticketMoveReviews) keep(review ticketMoveReview) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.open == nil {
		s.open = map[string]ticketMoveReview{}
	}
	for len(s.open) >= maxTicketMoveReviews {
		oldest := ""
		for token, kept := range s.open {
			if oldest == "" || kept.at.Before(s.open[oldest].at) {
				oldest = token
			}
		}
		delete(s.open, oldest)
	}
	token := rand.Text()
	s.open[token] = review
	return token
}

func (s *ticketMoveReviews) get(token, workspaceID, ticketID string) (ticketMoveReview, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	review, ok := s.open[token]
	return review, ok && review.workspaceID == workspaceID && review.ticketID == ticketID
}

// forget drops every review of a ticket: its move ran, so a retry or another tab
// can never run it again from what it showed before.
func (s *ticketMoveReviews) forget(workspaceID, ticketID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for token, review := range s.open {
		if review.workspaceID == workspaceID && review.ticketID == ticketID {
			delete(s.open, token)
		}
	}
}

// ticketMoveView is a ticket's move as its page and its review show it. It holds
// names inside the work folder and nothing else about the disk.
type ticketMoveView struct {
	// Runnable offers the review. Reason says in one sentence why it is not.
	Runnable bool                   `json:"runnable"`
	Reason   string                 `json:"reason,omitempty"`
	Folder   *WorkFolder            `json:"folder,omitempty"`
	Ticket   LinkedMoveTicketRef    `json:"ticket"`
	Total    string                 `json:"total,omitempty"` // "41 folders"
	Lines    []ticketMoveLine       `json:"lines,omitempty"`
	Items    []ticketMoveItem       `json:"items,omitempty"`
	Songs    linkedMoveReviewAnswer `json:"songs"`
	// Review names what this answer showed, for the press on Move.
	Review string `json:"review,omitempty"`
	// Hold says the press would be refused now, and why (MoveHold). The review
	// is shown all the same, and its name is good once the hold is gone.
	Hold *MoveHold `json:"hold,omitempty"`
}

// SetBackupEvidenceReader wires the stored evidence a ticket's move is held on.
func (h *HTTPHandler) SetBackupEvidenceReader(read BackupEvidenceReader) {
	if h != nil {
		h.backupEvidence = read
	}
}

// moveHold asks the one answer for the workspace that holds the ticket.
func (h *HTTPHandler) moveHold(r *http.Request, ws *Workspace) *MoveHold {
	if hold := ReadMoveHold(r.Context(), ws, h.backupEvidence); hold.Held {
		return &hold
	}
	return nil
}

// moveHeldRefusal refuses a press on a held move. It is a refusal of its own
// kind: the move itself can run, and nothing is written on the ticket.
func moveHeldRefusal(hold *MoveHold) *moveRefusal {
	message := "Held. " + hold.Sentence + " Ori will not move anything until it sees a fresh backup. Nothing was moved."
	if hold.Check != nil && hold.Check.Number != "" {
		message = "Held. " + hold.Sentence + " Settle ticket " + hold.Check.Number + " first. Nothing was moved."
	}
	return &moveRefusal{status: http.StatusConflict, code: "move_held", message: message}
}

type ticketMoveLine struct {
	Into string `json:"into"`
	What string `json:"what"` // "21 folders"
	New  bool   `json:"new,omitempty"`
}

type ticketMoveItem struct {
	Path string `json:"path"`
	Into string `json:"into"`
}

// moveCount says how many of what: "21 folders", "1 file", "3 items".
func moveCount(folders, files int) string {
	noun, n := "item", folders+files
	switch {
	case files == 0:
		noun = "folder"
	case folders == 0:
		noun = "file"
	}
	if n != 1 {
		noun += "s"
	}
	return fmt.Sprintf("%d %s", n, noun)
}

func (h *HTTPHandler) ticketService() *TicketService {
	service := NewTicketService(h.store)
	if h.eventBus != nil {
		service.SetEventBus(h.eventBus)
	}
	return service
}

// readMoveTicket reads the ticket fresh, with its move.
func (h *HTTPHandler) readMoveTicket(workspaceID, ticketID string) (*Workspace, *Task, *TicketMove, error) {
	missing := refuse(http.StatusNotFound, "That ticket is not in this workspace.")
	ws, err := h.store.Get(workspaceID)
	if err != nil || ws == nil || ws.Status == StatusTrashed || ws.Status == StatusMissing {
		return nil, nil, nil, missing
	}
	task, err := ws.GetTask(ticketID)
	if err != nil {
		return nil, nil, nil, missing
	}
	move := ticketMoveOf(task)
	if move == nil {
		return nil, nil, nil, &moveRefusal{status: http.StatusConflict, code: "not_move_ticket", message: "This ticket moves nothing."}
	}
	return ws, task, move, nil
}

func moveTicketRef(ws *Workspace, task *Task) LinkedMoveTicketRef {
	return LinkedMoveTicketRef{WorkspaceID: ws.ID, ID: task.ID, Number: FormatTicketNumber(task.TicketNumber)}
}

// GetTicketMove handles GET /api/workspaces/{workspaceID}/tickets/{ticketID}/move:
// whether Ori can run the ticket's move now, checked against the disk, and what it
// would do. ?review=1 opens a review a press on Move can name. It moves nothing.
func (h *HTTPHandler) GetTicketMove(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ws, task, move, err := h.readMoveTicket(r.PathValue("workspaceID"), r.PathValue("ticketID"))
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	if ref, err := h.linkedFileSource(move.Folder.WorkspaceID, move.Folder.DirID); err == nil {
		if record, ok, _ := h.linkedMoves.Get(ref); ok && record.ticketPending() {
			unlock := lockLinkedMoves(ref)
			h.settleTicketMoveLocked(ref)
			unlock()
			if ws, task, move, err = h.readMoveTicket(ws.ID, task.ID); err != nil {
				writeMoveRefusal(w, err)
				return
			}
		}
	}
	view := ticketMoveView{Ticket: moveTicketRef(ws, task), Songs: linkedMoveReviewAnswer{Songs: []linkedMoveReviewSong{}}}
	if move.Done != nil || task.CanonicalState().Terminal() {
		writeJSON(w, http.StatusOK, view)
		return
	}
	if move.Cannot == "" {
		view.Hold = h.moveHold(r, ws)
	}
	review, reason := h.reviewTicketMove(r, ws, task, move, &view)
	if view.Reason = reason; reason == "" {
		view.Runnable = true
		if r.URL.Query().Get("review") == "1" {
			view.Review = h.moveReviews.keep(review)
		}
	} else {
		view.Total, view.Lines, view.Items = "", nil, nil
	}
	writeJSON(w, http.StatusOK, view)
}

// ticketMoveUnable says why Files cannot move things in this ticket's folder from
// this request, or "".
func (h *HTTPHandler) ticketMoveUnable(r *http.Request, ws *Workspace, move *TicketMove) string {
	folder := move.Folder
	name := quoteMoveName(folder.Name)
	listed := false
	for _, own := range WorkFolders(h.store, ws) {
		listed = listed || own.WorkspaceID == folder.WorkspaceID && own.DirID == folder.DirID
	}
	if !listed {
		return name + " is not this workspace’s work folder any more."
	}
	switch h.LinkedMoveUnable(r, folder.WorkspaceID, folder.DirID) {
	case "":
		return ""
	case LinkedMoveNotThisMac:
		return "Files moves things only from Ori on the Mac that holds them."
	case LinkedMoveFolderAway:
		return name + " is not there now. Connect its disk, or link it again in Files."
	case LinkedMoveFolderProtect:
		return name + " is protected or in use by a workspace, so Files moves nothing in it."
	default:
		return "Files cannot open " + name + " now."
	}
}

// reviewTicketMove checks the whole move as the disk is now and fills view. The
// first thing in the way is the reason; nothing is offered in part.
func (h *HTTPHandler) reviewTicketMove(r *http.Request, ws *Workspace, task *Task, move *TicketMove, view *ticketMoveView) (ticketMoveReview, string) {
	if move.Cannot != "" {
		return ticketMoveReview{}, move.Cannot
	}
	if reason := h.ticketMoveUnable(r, ws, move); reason != "" {
		return ticketMoveReview{}, reason
	}
	folder := move.Folder
	view.Folder = &WorkFolder{WorkspaceID: folder.WorkspaceID, DirID: folder.DirID, Name: folder.Name}
	away := quoteMoveName(folder.Name) + " is not there now."
	ref, err := h.linkedFileSource(folder.WorkspaceID, folder.DirID)
	if err != nil {
		return ticketMoveReview{}, away
	}
	root, rootID, err := openLinkedRoot(ref.Path)
	if err != nil {
		return ticketMoveReview{}, away
	}
	defer func() { _ = root.Close() }()
	names, err := folderNames(root)
	if err != nil {
		return ticketMoveReview{}, "Ori could not list " + quoteMoveName(folder.Name) + "."
	}
	review := ticketMoveReview{workspaceID: ws.ID, ticketID: task.ID, folder: folder, rootID: rootID, intos: map[string]string{}, at: time.Now()}
	plan := &linkedMovePlan{ref: ref, rootID: rootID, carried: map[string]*carriedSong{}}
	var reasons []string
	var labels []string
	folders, files := 0, 0
	for _, group := range move.Groups {
		name := names.actual(group.Into)
		into := h.ticketDestination(ref, root, rootID, name)
		if into.blocked != "" {
			reasons = append(reasons, into.blocked)
		}
		review.intos[name] = into.witness
		labels = append(labels, name)
		inFolders, inFiles := 0, 0
		for _, wanted := range group.Items {
			item, problem := h.ticketMoveItem(ref, root, rootID, names.actual(wanted), names, into)
			if problem != "" {
				reasons = append(reasons, quoteMoveName(wanted)+" "+problem+".")
				continue
			}
			item.into = name
			plan.items = append(plan.items, item)
			review.items = append(review.items, LinkedFolderMoveItem{From: item.rel, Identity: item.witness, Into: name})
			view.Items = append(view.Items, ticketMoveItem{Path: item.rel, Into: name})
			if item.folder {
				inFolders++
			} else {
				inFiles++
			}
		}
		view.Lines = append(view.Lines, ticketMoveLine{Into: name, What: moveCount(inFolders, inFiles), New: into.made})
		folders, files = folders+inFolders, files+inFiles
	}
	if len(reasons) == 0 {
		// The songs' own review has the last word on what a move may take along.
		h.reviewPlannedSongs(plan, func(from, message string) {
			reasons = append(reasons, quoteMoveName(from)+" cannot move. "+message)
		})
	}
	if len(reasons) > 0 {
		if more := len(reasons) - 1; more > 0 {
			reasons[0] += fmt.Sprintf(" %s in the way too.", map[bool]string{true: "1 more thing is", false: fmt.Sprintf("%d more things are", more)}[more == 1])
		}
		return ticketMoveReview{}, reasons[0]
	}
	view.Songs.Home, view.Songs.Unrecorded = plan.review.Home, plan.review.Unrecorded && len(plan.review.Songs) > 0
	for _, song := range plan.review.Songs {
		view.Songs.Songs = append(view.Songs.Songs, linkedMoveReviewSong{Name: song.Name, SetUp: song.SetUp, LeavesList: song.LeavesList})
	}
	view.Total = moveCount(folders, files)
	review.label = moveLabel(labels)
	return review, ""
}

// moveLabel names where a move's items go, for the Undo line.
func moveLabel(names []string) string {
	if len(names) <= 3 {
		return strings.Join(names, ", ")
	}
	return fmt.Sprintf("%s, %s and %d more folders", names[0], names[1], len(names)-2)
}

// folderEntries are the names in one folder, found whichever way their letters
// are composed.
type folderEntries map[string]string // NFC → as the disk has it

func folderNames(dir *os.Root) (folderEntries, error) {
	f, err := dir.Open(".")
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	names, err := f.Readdirnames(-1)
	if err != nil {
		return nil, err
	}
	entries := folderEntries{}
	for _, name := range names {
		entries[moveNameKey(name)] = name
	}
	return entries, nil
}

// actual is the name as the disk has it, or the name asked for when it has none.
func (e folderEntries) actual(name string) string {
	if on, ok := e[moveNameKey(name)]; ok {
		return on
	}
	return name
}

// ticketDestination is a folder a ticket's move fills, checked as Files checks a
// destination: one that is there and that Files moves things into, or a free name
// for a new folder. It is asked at the review and again at the press.
func (h *HTTPHandler) ticketDestination(ref DirectoryReference, root *os.Root, rootID, name string) *plannedInto {
	quoted := quoteMoveName(name)
	blocked := func(reason string) *plannedInto { return &plannedInto{exact: true, blocked: reason} }
	names, err := folderNames(root)
	if err != nil {
		return blocked("Ori could not check " + quoted + ".")
	}
	if _, there := names[moveNameKey(name)]; !there {
		for _, other := range names {
			if moveFolderKey(other) == moveFolderKey(name) {
				return blocked("A folder named " + quoteMoveName(other) + " is there already, and the ticket says " + quoted + ".")
			}
		}
		clean, err := h.checkNewFolder(&linkedMovePlan{ref: ref, rootID: rootID}, root, name)
		if refusal, ok := AsLinkedMoveRefusal(err); ok {
			return blocked("Ori cannot make a folder named " + quoted + ". " + refusal.Message)
		}
		if err != nil || clean != name {
			return blocked("Ori cannot make a folder named " + quoted + ".")
		}
		return &plannedInto{exact: true, made: true}
	}
	item, actions, ok := h.moveItemActions(ref, root, rootID, name, time.Now().Add(linkedSelectionTTL).Unix())
	switch {
	case ok && !item.folder:
		return blocked(quoted + " is not a folder.")
	case !ok || actions.DestinationSelection == "":
		return blocked("Files does not move things into " + quoted + ".")
	case !h.validMutationFolder(filepath.Join(ref.Path, name)):
		return blocked(quoted + " is protected or in use by a workspace, so nothing goes into it.")
	}
	dir, err := openContainedDir(root, name)
	if err != nil {
		return blocked("Ori could not open " + quoted + ".")
	}
	defer func() { _ = dir.Close() }()
	project, err := holdsProject(dir)
	if err != nil {
		return blocked("Ori could not check " + quoted + ".")
	}
	if project {
		return blocked(quoted + " is one project’s own folder, and nothing is moved into those.")
	}
	inside, err := folderNames(dir)
	if err != nil {
		return blocked("Ori could not check " + quoted + ".")
	}
	into := &plannedInto{exact: true, name: name, witness: item.witness, taken: map[string]bool{}}
	for _, other := range inside {
		into.taken[moveFolderKey(other)] = true
	}
	return into
}

// holdsProject says a folder is one project's own: it directly holds a project
// file or a repository.
func holdsProject(dir *os.Root) (bool, error) {
	f, err := dir.Open(".")
	if err != nil {
		return false, err
	}
	defer func() { _ = f.Close() }()
	entries, err := f.ReadDir(-1)
	if err != nil {
		return false, err
	}
	for _, entry := range entries {
		if marker, ok := folderdigest.MatchMarker(entry.Name(), entry.IsDir()); ok && (marker.ProjectFormat != "" || marker.Repository) {
			return true, nil
		}
	}
	return false, nil
}

// ticketMoveItem checks one item as Files' own move does, and that its name is
// free where it goes. It returns what is wrong with it, to follow its name.
func (h *HTTPHandler) ticketMoveItem(ref DirectoryReference, root *os.Root, rootID, name string, names folderEntries, into *plannedInto) (linkedMovePlanItem, string) {
	info, err := root.Lstat(name)
	// The listing decides, not the disk's own lookup: that one also finds a name in
	// other letter case, and moving by it would rename the item.
	if errors.Is(err, os.ErrNotExist) || names[moveNameKey(name)] != name {
		return linkedMovePlanItem{}, "is not there now"
	}
	if err != nil {
		return linkedMovePlanItem{}, "could not be checked"
	}
	item, actions, ok := h.moveItemActions(ref, root, rootID, name, time.Now().Add(linkedSelectionTTL).Unix())
	switch {
	case !info.IsDir() && !info.Mode().IsRegular(), !ok, actions.MoveSelection == "", item.witness == "":
		return linkedMovePlanItem{}, "is a kind of item Files does not move"
	case item.folder && !h.validMutationFolder(filepath.Join(ref.Path, name)):
		return linkedMovePlanItem{}, "is protected or in use by a workspace"
	}
	if into.taken[moveFolderKey(name)] {
		return linkedMovePlanItem{}, "has the name of something already in " + quoteMoveName(into.name)
	}
	return item, ""
}

// ticketMoveAnswer is a move's answer with its ticket.
type ticketMoveAnswer struct {
	LinkedMoveAnswer
	Ticket   LinkedMoveTicketRef `json:"ticket"`
	InReview bool                `json:"in_review"`
}

// RunTicketMove handles POST /api/workspaces/{workspaceID}/tickets/{ticketID}/move:
// a person's press on Move in the review. The body names that review and nothing
// that is to move. This is the only way a ticket's move runs.
func (h *HTTPHandler) RunTicketMove(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	answer, err := h.runTicketMove(w, r)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, answer)
}

func (h *HTTPHandler) runTicketMove(w http.ResponseWriter, r *http.Request) (*ticketMoveAnswer, error) {
	if !ExactLocalOrigin(r) {
		return nil, refuse(http.StatusForbidden, "Use Files on the local Mac for this action")
	}
	var body struct {
		Review  string `json:"review"`
		Actor   string `json:"actor"`
		ActorID string `json:"actor_id"`
		RunID   string `json:"run_id"`
	}
	kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	d.DisallowUnknownFields()
	if r.URL.RawQuery != "" || err != nil || kind != "application/json" || d.Decode(&body) != nil || d.Decode(new(any)) != io.EOF || body.Review == "" {
		return nil, refuse(http.StatusBadRequest, "Name the review to move from")
	}
	if !DeclaresPerson(body.Actor, body.ActorID, body.RunID) {
		return nil, &moveRefusal{status: http.StatusForbidden, code: "person_only", message: "Only you can move what a ticket suggests."}
	}
	_, _, move, err := h.readMoveTicket(r.PathValue("workspaceID"), r.PathValue("ticketID"))
	if err != nil {
		return nil, err
	}
	if move.Cannot != "" {
		return nil, refuse(http.StatusConflict, move.Cannot)
	}
	unlock := lockLinkedMoveKey(move.Folder.WorkspaceID, move.Folder.DirID)
	defer unlock()
	ref, refErr := h.linkedFileSource(move.Folder.WorkspaceID, move.Folder.DirID)
	if refErr == nil {
		h.settleTicketMoveLocked(ref)
	}
	// Read again under the lock: a second press waits here for the first.
	ws, task, move, err := h.readMoveTicket(r.PathValue("workspaceID"), r.PathValue("ticketID"))
	if err != nil {
		return nil, err
	}
	answer := &ticketMoveAnswer{Ticket: moveTicketRef(ws, task)}
	if move.Done != nil {
		// Another tab, a second press or a retry after a lost answer: the first
		// answer, and nothing moves.
		answer.InReview = task.CanonicalState() == TicketStateReview
		answer.LinkedMoveAnswer = LinkedMoveAnswer{MoveID: move.Done.MoveID, Moved: move.Done.Count, Total: move.Done.Count, Message: move.Done.Text, Outcomes: []LinkedMoveOutcome{}}
		if refErr == nil {
			if record, ok, _ := h.linkedMoves.Get(ref); ok && record.ID == move.Done.MoveID && record.Answer.MoveID != "" {
				answer.LinkedMoveAnswer = record.Answer
				answer.Undo = record.Line()
			}
		}
		return answer, nil
	}
	if task.CanonicalState().Terminal() {
		return nil, refuse(http.StatusConflict, "This ticket is closed. Nothing was moved.")
	}
	if reason := h.ticketMoveUnable(r, ws, move); reason != "" {
		return nil, refuse(http.StatusConflict, reason+" Nothing was moved.")
	}
	// The hold is asked here and nowhere earlier: under the folder's lock, after
	// the first answer of a move that ran and after the telling of one Ori was
	// stopped in, from the evidence and the settlement as they are at this press.
	// What the review showed about a hold counts for nothing.
	if hold := h.moveHold(r, ws); hold != nil {
		return nil, moveHeldRefusal(hold)
	}
	again := &moveRefusal{status: http.StatusConflict, code: "review_again", message: "Review this move again. Nothing was moved."}
	review, ok := h.moveReviews.get(body.Review, ws.ID, task.ID)
	if !ok || refErr != nil || review.folder != move.Folder {
		return nil, again
	}
	root, rootID, err := openLinkedRoot(ref.Path)
	if err != nil {
		return nil, again
	}
	_ = root.Close()
	if rootID != review.rootID {
		return nil, again
	}
	result, err := h.runPlannedMove(ref, review.rootID, body.Review, LinkedFolderMove{Items: review.items, Label: review.label},
		h.ticketMoveRules(ref, review, LinkedMoveTicket{LinkedMoveTicketRef: answer.Ticket}))
	if err != nil {
		return nil, err
	}
	answer.LinkedMoveAnswer = result
	if result.Moved == 0 {
		short := result
		more := ""
		short.Outcomes, more = fewOutcomes(result.Outcomes)
		h.ticketService().noteMove(ws.ID, task.ID, moveMessage(short)+more)
		return answer, nil
	}
	h.moveReviews.forget(ws.ID, task.ID)
	h.settleTicketMoveLocked(ref)
	if _, after, _, err := h.readMoveTicket(ws.ID, task.ID); err == nil {
		answer.InReview = after.CanonicalState() == TicketStateReview
	}
	return answer, nil
}

// ticketMoveRules hold a press to what its review showed: the same entries, the
// same folders and names that are still free, each checked again.
func (h *HTTPHandler) ticketMoveRules(ref DirectoryReference, review ticketMoveReview, ticket LinkedMoveTicket) plannedRules {
	intos := map[string]*plannedInto{}
	var names folderEntries
	return plannedRules{
		ticket: &ticket,
		destination: func(root *os.Root, name string) *plannedInto {
			into := h.ticketDestination(ref, root, review.rootID, name)
			if was := review.intos[name]; into.blocked == "" && was != into.witness {
				into.blocked = quoteMoveName(name) + " was replaced since the review."
				switch {
				case was == "":
					into.blocked = "Something named " + quoteMoveName(name) + " is there now, and the review showed a new folder."
				case into.made:
					into.blocked = quoteMoveName(name) + " is not there any more."
				}
			}
			intos[name] = into
			return into
		},
		item: func(root *os.Root, item LinkedFolderMoveItem) (linkedMovePlanItem, string) {
			const changed = "It was renamed, moved or replaced since the review."
			if names == nil {
				var err error
				if names, err = folderNames(root); err != nil {
					return linkedMovePlanItem{}, "Ori could not list its folder."
				}
			}
			info, err := root.Lstat(item.From)
			if err != nil || names[moveNameKey(item.From)] != item.From || item.Identity == "" || directoryid.Witness(info) != item.Identity {
				return linkedMovePlanItem{}, changed
			}
			checked, problem := h.ticketMoveItem(ref, root, review.rootID, item.From, names, intos[item.Into])
			if problem != "" {
				return linkedMovePlanItem{}, "It " + problem + "."
			}
			if checked.witness != item.Identity {
				return linkedMovePlanItem{}, changed
			}
			return checked, ""
		},
	}
}

// --- The record and the ticket ------------------------------------------

// ticketPending says the ticket this move came from has not heard everything.
func (r LinkedMoveRecord) ticketPending() bool {
	if r.Ticket == nil {
		return false
	}
	if r.UndoClaimedAt != nil {
		return !r.Ticket.Returned
	}
	return !r.Ticket.Settled
}

func (h *HTTPHandler) saveMoveRecord(record LinkedMoveRecord) error {
	_, err := h.linkedMoves.Update(record.ref(), func(LinkedMoveRecord, bool) (LinkedMoveRecord, bool, error) {
		return record, true, nil
	})
	return err
}

// ref is the link a record belongs to, as the store matches it.
func (r LinkedMoveRecord) ref() DirectoryReference {
	return DirectoryReference{WorkspaceID: r.WorkspaceID, ID: r.LinkID, Path: r.LinkPath, CreatedAt: time.Unix(0, r.LinkCreated)}
}

// beginTicketMove writes what is about to happen, before anything does.
func (h *HTTPHandler) beginTicketMove(plan *linkedMovePlan, record *LinkedMoveRecord, ticket LinkedMoveTicket) error {
	previous, found, err := h.linkedMoves.Get(plan.ref)
	if err != nil {
		return err
	}
	if found {
		ticket.Previous = &previous
	}
	for i, item := range plan.items {
		ticket.Planned = append(ticket.Planned, LinkedMovedEntry{Name: item.name, From: item.rel,
			To: path.Join(plan.targetOf(i), item.name), Folder: item.folder, Witness: item.witness})
	}
	record.Ticket = &ticket
	return h.saveMoveRecord(*record)
}

// finishTicketMove keeps the finished move, or puts the folder's last move back
// when this one moved nothing.
func (h *HTTPHandler) finishTicketMove(plan *linkedMovePlan, record LinkedMoveRecord, answer LinkedMoveAnswer) LinkedMoveAnswer {
	if answer.Moved == 0 {
		h.restorePreviousMove(record)
		answer.MoveID, answer.Message = "", moveMessage(answer)
		return answer
	}
	ticket := *record.Ticket
	ticket.Planned, ticket.Previous = nil, nil
	record.Ticket = &ticket
	return h.finishMove(plan, record, answer)
}

func (h *HTTPHandler) restorePreviousMove(record LinkedMoveRecord) {
	_, _ = h.linkedMoves.Update(record.ref(), func(LinkedMoveRecord, bool) (LinkedMoveRecord, bool, error) {
		if record.Ticket == nil || record.Ticket.Previous == nil {
			return LinkedMoveRecord{}, false, nil
		}
		previous := *record.Ticket.Previous
		previous.restored = true
		return previous, true, nil
	})
}

// settleTicketMoveLocked tells a ticket what became of its move: that it ran, or
// that Undo took it back. It is safe to call at any time and to repeat, and it
// first finishes a move or an Undo that Ori was stopped in. Callers hold the
// linked folder's lock, so an unfinished one belongs to no one. It returns what to
// add to an Undo's words. Nothing here fails a move or an Undo: a ticket that
// cannot be written now hears the next time the folder is looked at.
func (h *HTTPHandler) settleTicketMoveLocked(ref DirectoryReference) string {
	record, ok, err := h.linkedMoves.Get(ref)
	if err != nil || !ok || !record.ticketPending() {
		return ""
	}
	if record.UndoClaimedAt == nil && record.Answer.MoveID == "" && !h.finishStoppedMove(ref, &record) {
		return ""
	}
	if record.UndoClaimedAt != nil && record.Undo == nil && !h.finishStoppedUndo(ref, &record) {
		return ""
	}
	service, ticket, said := h.ticketService(), *record.Ticket, ""
	if !ticket.Settled {
		what, stayed := ticketMoveWords(record)
		_, err := service.settleMove(ticket.WorkspaceID, ticket.ID, TicketMoveDone{MoveID: record.ID, Count: len(record.Items),
			Text: strings.TrimSpace(what + " " + stayed), At: record.CreatedAt}, "You pressed Move in Files. "+what)
		if err != nil && !ticketGone(err) {
			return ""
		}
		ticket.Settled = true
	}
	if record.UndoClaimedAt != nil && record.Undo != nil {
		all := record.Undo.NotBack == 0
		undo, more := *record.Undo, ""
		undo.Outcomes, more = fewOutcomes(undo.Outcomes)
		back, err := service.returnMove(ticket.WorkspaceID, ticket.ID, record.ID, all, "Undo: "+undoMessage(undo)+more)
		if err != nil && !ticketGone(err) {
			return ""
		}
		ticket.Returned = true
		if err == nil && all {
			said = "Ticket " + ticket.Number + " is in " + back.StateLabel + "."
		}
	}
	record.Ticket = &ticket
	_ = h.saveMoveRecord(record)
	return said
}

// ticketGone says there is no such move ticket to tell.
func ticketGone(err error) bool {
	return errors.Is(err, ErrTicketNotFound) || errors.Is(err, errNotMoveTicket)
}

// maxNamedOutcomes is how many things that stayed a ticket names: its words go out
// with every ticket list.
const maxNamedOutcomes = 5

// fewOutcomes keeps the first few outcomes that have something to say, and counts
// the rest.
func fewOutcomes(outcomes []LinkedMoveOutcome) (few []LinkedMoveOutcome, more string) {
	left := 0
	for _, outcome := range outcomes {
		switch {
		case outcome.Result == "moved" && outcome.Message == "":
		case len(few) == maxNamedOutcomes:
			left++
		default:
			few = append(few, outcome)
		}
	}
	if left > 0 {
		more = fmt.Sprintf(" And %d more.", left)
	}
	return few, more
}

// ticketMoveWords says what a move did, for its ticket: what went where, and what
// stayed and why.
func ticketMoveWords(record LinkedMoveRecord) (what, stayed string) {
	var order []string
	counts := map[string][2]int{}
	for _, item := range record.Items {
		into := path.Dir(item.To)
		if _, ok := counts[into]; !ok {
			order = append(order, into)
		}
		n := counts[into]
		if item.Folder {
			n[0]++
		} else {
			n[1]++
		}
		counts[into] = n
	}
	var parts []string
	for i, into := range order {
		if i == 8 && len(order) > 9 {
			parts = append(parts, fmt.Sprintf("and more to %d other folders", len(order)-i))
			break
		}
		parts = append(parts, moveCount(counts[into][0], counts[into][1])+" to "+missionOneLine(into, 80))
	}
	what = strings.Join(parts, ", ") + "."
	var left []string
	few, more := fewOutcomes(record.Answer.Outcomes)
	for _, outcome := range few {
		if outcome.Result == "moved" {
			left = append(left, quoteMoveName(outcome.Name)+": "+outcome.Message)
			continue
		}
		left = append(left, quoteMoveName(outcome.Name)+" stayed where it was: "+outcome.Message)
	}
	return what, strings.Join(left, " ") + more
}

// entryIs says the very entry, by identity and kind, is at rel now.
func entryIs(root *os.Root, rel string, entry LinkedMovedEntry) bool {
	parent, name, release, err := containedParent(root, rel)
	if err != nil {
		return false
	}
	defer release()
	info, err := parent.Lstat(name)
	return err == nil && directoryid.Witness(info) == entry.Witness && info.IsDir() == entry.Folder
}

// finishStoppedMove finishes a move Ori was stopped in, from what is on the disk:
// an item found where it was going moved, and the rest stayed. It moves nothing.
// It reports false when there is nothing left to tell the ticket, or the folder is
// not there to look at.
func (h *HTTPHandler) finishStoppedMove(ref DirectoryReference, record *LinkedMoveRecord) bool {
	root, rootID, err := openLinkedRoot(ref.Path)
	if err != nil {
		return false
	}
	defer func() { _ = root.Close() }()
	if rootID != record.RootIdentity {
		return false
	}
	recorded := map[string]bool{}
	for _, item := range record.Items {
		recorded[item.From] = true
	}
	answer := LinkedMoveAnswer{MoveID: record.ID, Total: len(record.Ticket.Planned), DestinationLabel: record.DestinationLabel, Outcomes: []LinkedMoveOutcome{}}
	for _, item := range record.Ticket.Planned {
		outcome := LinkedMoveOutcome{Name: item.Name, Path: item.From, Result: "moved"}
		switch {
		case recorded[item.From]:
		case entryIs(root, item.To, item):
			record.Items = append(record.Items, item)
			outcome.Message = "Ori stopped just after it moved. Check that it still opens."
		default:
			outcome.Result, outcome.Message = "stayed", "Ori stopped before it moved."
		}
		if outcome.Result == "moved" {
			answer.Moved++
		}
		answer.Outcomes = append(answer.Outcomes, outcome)
	}
	filled := map[string]bool{}
	for _, item := range record.Items {
		filled[path.Dir(item.To)] = true
	}
	kept := record.CreatedFolders[:0]
	for _, made := range record.CreatedFolders {
		if filled[made.To] || removeEmptyFolder(root, made.To, made.Witness) != nil {
			kept = append(kept, made)
		}
	}
	record.CreatedFolders = kept
	answer.Message = moveMessage(answer)
	ticket := *record.Ticket
	if answer.Moved == 0 {
		h.restorePreviousMove(*record)
		h.ticketService().noteMove(ticket.WorkspaceID, ticket.ID, "Ori stopped before it moved anything.")
		return false
	}
	ticket.Planned, ticket.Previous = nil, nil
	record.Ticket, record.Answer = &ticket, answer
	record.Answer.Undo = record.Line()
	return h.saveMoveRecord(*record) == nil
}

// finishStoppedUndo looks at an Undo Ori was stopped in. With everything back it
// is finished; otherwise the Undo is offered again for what is not back yet. It
// reports false when there is nothing to tell the ticket now.
func (h *HTTPHandler) finishStoppedUndo(ref DirectoryReference, record *LinkedMoveRecord) bool {
	root, rootID, err := openLinkedRoot(ref.Path)
	if err != nil {
		return false
	}
	defer func() { _ = root.Close() }()
	if rootID != record.RootIdentity {
		return false
	}
	var left []LinkedMovedEntry
	for _, item := range record.Items {
		if !entryIs(root, item.From, item) {
			left = append(left, item)
		}
	}
	if len(left) > 0 {
		record.Items, record.UndoClaimedAt = left, nil
		return h.saveMoveRecord(*record) == nil
	}
	answer := LinkedUndoAnswer{MoveID: record.ID, Back: len(record.Items), Outcomes: []LinkedMoveOutcome{}}
	for i := len(record.CreatedFolders) - 1; i >= 0; i-- {
		_ = removeEmptyFolder(root, record.CreatedFolders[i].To, record.CreatedFolders[i].Witness)
	}
	answer.Message = undoMessage(answer) + " Ori was stopped while it did this, so check that each one still opens."
	now := time.Now().UTC()
	record.Undo, record.UndoCompletedAt = &answer, &now
	return h.saveMoveRecord(*record) == nil
}

// SettleTicketMoves tells every ticket whose move or Undo Ori was stopped in. The
// server calls it once when it starts; a folder that is away is tried again when
// its ticket is next opened.
func (h *HTTPHandler) SettleTicketMoves() {
	if h == nil {
		return
	}
	for _, record := range h.linkedMoves.ticketRecords() {
		ref, err := h.linkedFileSource(record.WorkspaceID, record.LinkID)
		if err != nil {
			continue
		}
		unlock := lockLinkedMoves(ref)
		h.settleTicketMoveLocked(ref)
		unlock()
	}
}
