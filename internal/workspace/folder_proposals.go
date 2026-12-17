package workspace

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// A folder proposal is one Files request for folder suggestions, shown in two
// views: Files' Split view and a card in the workspace lead's conversation.
// Both read the same draft here; neither sends the request again. The lead,
// the conversation and the Downloads link are fixed when Files asks, so an
// answer lands in that conversation whichever chat is open by then.
//
// Move permissions never leave the server once the proposal holds them: the
// page sees names, relative paths and counts, the conversation names and
// counts. Only Files' Move applies a proposal, through applyDownloads.

const (
	proposalAsking      = "asking"
	proposalReady       = "ready"       // the lead answered: move some, or leave all
	proposalUnavailable = "unavailable" // no answer came back; manual choices still work
	proposalRevising    = "revising"
	proposalApplying    = "applying"
	proposalCompleted   = "completed"
	proposalCancelled   = "cancelled"
	proposalExpired     = "expired"
)

const (
	// folderProposalTTL bounds the destination selections a proposal holds
	// server-side. Originals are proved again at Apply with Files' own fresh
	// selections.
	folderProposalTTL          = 30 * time.Minute
	folderProposalTurnTimeout  = 60 * time.Second
	folderProposalInstructMax  = 500
	folderProposalChatTimeout  = 5 * time.Second
	folderProposalKeepFinished = 2 * time.Hour
)

// FolderProposalChat posts a proposal's turns into the lead's conversation in
// the workspace. Post appends one host-authored message (role "user" or
// "assistant") to sessionID when that is still the lead's conversation there,
// else to the one the drawer opens for the lead, else to a new one, and says
// where it went.
type FolderProposalChat interface {
	Post(ctx context.Context, workspaceID, lead, sessionID, role, content string) (boundSessionID, messageID string, err error)
}

func (h *HTTPHandler) SetFolderProposalChat(chat FolderProposalChat) { h.proposalChat = chat }

// proposalFolderView is one folder a file can go to. A new folder is made at
// Move only when the person ticked it in Files; until then its files stay.
type proposalFolderView struct {
	Name     string `json:"name"`
	Existing bool   `json:"existing"`
	Ticked   bool   `json:"ticked,omitempty"`
}

type proposalOutcomeFile struct {
	Name    string `json:"name"`
	Result  string `json:"result"`
	Message string `json:"message,omitempty"`
}

type proposalOutcome struct {
	Moved   int                   `json:"moved"`
	Stayed  int                   `json:"stayed"`
	Message string                `json:"message,omitempty"`
	Files   []proposalOutcomeFile `json:"files"`
	// Made names each folder Files made for this move, as the views show it.
	Made []string `json:"made,omitempty"`
}

// folderProposalView is what both views read.
type folderProposalView struct {
	ID          string `json:"id"`
	WorkspaceID string `json:"workspace_id"`
	DirID       string `json:"dir_id"`
	Source      string `json:"source"`
	// Place is the folder the suggested folders are in, as the views name it:
	// the folder the files are in, for suggestions beside them. PlaceDirID and
	// PlaceAccess name a chosen folder that is another link, and the access
	// agents have there (the sign Files shows).
	Place       string               `json:"place"`
	PlaceDirID  string               `json:"place_dir_id,omitempty"`
	PlaceAccess string               `json:"place_access,omitempty"`
	Lead        string               `json:"lead,omitempty"`
	SessionID   string               `json:"session_id,omitempty"`
	MessageID   string               `json:"message_id,omitempty"`
	State       string               `json:"state"`
	Revision    int                  `json:"revision"`
	Files       []string             `json:"files"`
	Paths       []string             `json:"paths"`
	Folders     []proposalFolderView `json:"folders"`
	Choices     []string             `json:"choices"`
	// Reasons are the lead's reasons by destination ("" for staying), from
	// its latest answer; a view shows each beside its group while it exists.
	Reasons     map[string]string `json:"reasons,omitempty"`
	Advice      string            `json:"advice,omitempty"`
	Notice      string            `json:"notice,omitempty"`
	Rejected    int               `json:"rejected,omitempty"`
	Late        bool              `json:"late,omitempty"`
	Instruction string            `json:"instruction,omitempty"`
	// Moves counts files going to an existing folder or a ticked new one;
	// Stays the rest. Unticked counts the new folders that would get files
	// but are not ticked.
	Moves     int              `json:"moves"`
	Stays     int              `json:"stays"`
	Unticked  int              `json:"unticked"`
	Outcome   *proposalOutcome `json:"outcome,omitempty"`
	ExpiresAt time.Time        `json:"expires_at"`
	// Shared counts what the latest ask sent besides the files and folders:
	// earlier decisions from this folder and the workspace's rules.
	Shared *proposalShared `json:"shared,omitempty"`
}

type proposalShared struct {
	Examples int    `json:"examples"`
	Rules    int    `json:"rules"`
	Text     string `json:"text"`
}

func sharedOf(input FolderSuggestionInput) *proposalShared {
	if len(input.Examples) == 0 && len(input.Rules) == 0 {
		return nil
	}
	return &proposalShared{Examples: len(input.Examples), Rules: len(input.Rules), Text: sharedText(len(input.Examples), len(input.Rules))}
}

type folderProposalRecord struct {
	view folderProposalView
	ref  DirectoryReference
	// place is the chosen folder when it is another link; nil files beside
	// the selected files. It never changes after the proposal is made.
	place          *proposalPlace
	requestID      string
	applyRequestID string
	parent         string
	selections     []string // originals' selections as Files gave them
	identities     []string // original files proved at the ask, server only
	// mint makes the parent's and the existing folders' selections for a
	// Move from the identities the proposal's listing observed.
	mint  func(expiry int64) (parentSelection string, folders []suggestedFolder)
	input FolderSuggestionInput
	// rules and picks are what the first ask added from what the folder
	// learned; a revision carries the same. lead is the lead's latest answer
	// per file, in the views' folder names, beside the person's choices: nil
	// until the lead answered, replaced by a revision, never by an edit.
	rules  []string
	picks  []learnedPick
	lead   []string
	rootID string // the Downloads link's root when Files asked
	// reply is the person's reply whose revised answer the person was shown.
	reply   string
	cancel  context.CancelFunc
	call    int // ticket of the newest model call
	updated time.Time
}

type folderProposals struct {
	mu        sync.Mutex
	byID      map[string]*folderProposalRecord
	byRequest map[string]string
}

func newFolderProposals() *folderProposals {
	return &folderProposals{byID: map[string]*folderProposalRecord{}, byRequest: map[string]string{}}
}

// snapshot returns the view with derived fields, under the store lock.
func (rec *folderProposalRecord) snapshot(now time.Time) folderProposalView {
	if live(rec.view.State) && now.After(rec.view.ExpiresAt) {
		rec.stop()
		rec.view.State = proposalExpired
	}
	v := rec.view
	v.Files = append([]string(nil), v.Files...)
	v.Paths = append([]string(nil), v.Paths...)
	v.Folders = append([]proposalFolderView(nil), v.Folders...)
	v.Choices = append([]string(nil), v.Choices...)
	if v.Reasons != nil {
		v.Reasons = maps.Clone(v.Reasons)
	}
	v.Moves, v.Stays, v.Unticked = 0, 0, 0
	unticked := map[string]bool{}
	for _, c := range v.Choices {
		switch {
		case c == "":
			v.Stays++
		case v.waitsForTick(c):
			v.Stays++
			unticked[c] = true
		default:
			v.Moves++
		}
	}
	v.Unticked = len(unticked)
	return v
}

// waitsForTick says name is a suggested new folder the person has not ticked:
// its files stay until they do.
func (v folderProposalView) waitsForTick(name string) bool {
	for _, f := range v.Folders {
		if f.Name == name {
			return !f.Existing && !f.Ticked
		}
	}
	return false
}

func (rec *folderProposalRecord) stop() {
	if rec.cancel != nil {
		rec.cancel()
		rec.cancel = nil
	}
}

// live is a state Files can still edit or apply.
func live(state string) bool {
	switch state {
	case proposalAsking, proposalReady, proposalUnavailable, proposalRevising, proposalApplying:
		return true
	}
	return false
}

func (s *folderProposals) prune(now time.Time) {
	for id, rec := range s.byID {
		if now.Sub(rec.updated) > folderProposalKeepFinished && (!live(rec.view.State) || now.After(rec.view.ExpiresAt)) {
			rec.stop()
			delete(s.byID, id)
			delete(s.byRequest, rec.ref.WorkspaceID+"\x00"+rec.requestID)
		}
	}
}

// --- Creating: Files' "Suggest folders…" --------------------------------

func (h *HTTPHandler) SuggestLinkedFolders(w http.ResponseWriter, r *http.Request) {
	var body struct {
		RequestID string               `json:"request_id"`
		SessionID string               `json:"session_id"`
		Items     []linkedMoveBodyItem `json:"items"`
		// PlaceDirID names the chosen folder: another link of the workspace.
		// Empty, or the Downloads link itself, files beside the files.
		PlaceDirID string `json:"place_dir_id,omitempty"`
	}
	ref, err := h.suggestionRequest(w, r, &body)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	if body.RequestID == "" || len(body.RequestID) > 128 || strings.TrimSpace(body.RequestID) != body.RequestID || len(body.SessionID) > 128 || len(body.PlaceDirID) > 128 {
		writeMoveRefusal(w, refuse(http.StatusBadRequest, "Name the request."))
		return
	}
	view, err := h.createProposal(r.Context(), ref, body.RequestID, strings.TrimSpace(body.SessionID), body.PlaceDirID, body.Items)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (h *HTTPHandler) createProposal(ctx context.Context, ref DirectoryReference, requestID, sessionID, placeDirID string, items []linkedMoveBodyItem) (folderProposalView, error) {
	now := time.Now()
	key := ref.WorkspaceID + "\x00" + requestID
	h.proposals.mu.Lock()
	h.proposals.prune(now)
	if id, ok := h.proposals.byRequest[key]; ok {
		rec := h.proposals.byID[id]
		view := rec.snapshot(now)
		h.proposals.mu.Unlock()
		if rec.ref != ref {
			return folderProposalView{}, errSuggestionStale
		}
		return view, nil
	}
	h.proposals.mu.Unlock()

	rec, err := h.draftProposal(ref, placeDirID, items, now)
	if err != nil {
		return folderProposalView{}, err
	}
	rec.requestID = requestID
	rec.view.ID = uuid.NewString()
	if ws, err := h.store.Get(ref.WorkspaceID); err == nil && ws != nil {
		rec.view.Lead = ws.EntryAgentName()
	}
	if rec.view.Lead == "" || h.folderSuggester == nil {
		rec.view.State = proposalUnavailable
		rec.view.Notice = suggestionNotice(FolderSuggestionAnswer{Lead: rec.view.Lead}, ErrFolderSuggestionsUnavailable)
	} else {
		rec.view.Shared = sharedOf(rec.input)
	}

	h.proposals.mu.Lock()
	if id, ok := h.proposals.byRequest[key]; ok { // a concurrent repeat won
		view := h.proposals.byID[id].snapshot(now)
		h.proposals.mu.Unlock()
		return view, nil
	}
	h.proposals.byID[rec.view.ID] = rec
	h.proposals.byRequest[key] = rec.view.ID
	h.proposals.mu.Unlock()

	if rec.view.State == proposalAsking {
		h.postProposal(ctx, rec.view.ID, sessionID, "user", requestText(len(rec.view.Files), ref.Name, rec.chosenName()))
	}
	h.proposals.mu.Lock()
	if rec.view.State == proposalAsking {
		h.askLead(rec, rec.input, rec.view.Revision)
	}
	view := rec.snapshot(time.Now())
	h.proposals.mu.Unlock()
	return view, nil
}

// draftProposal checks the selection the way Files' moves do and lists the
// folders a suggestion may name. It sends nothing to a model.
func (h *HTTPHandler) draftProposal(ref DirectoryReference, placeDirID string, items []linkedMoveBodyItem, now time.Time) (*folderProposalRecord, error) {
	parent, err := selectionParent(items)
	if err != nil {
		return nil, err
	}
	root, id, err := openLinkedRoot(ref.Path)
	if err != nil {
		return nil, errSuggestionStale
	}
	defer func() { _ = root.Close() }()
	dir, release, err := openLinkedFolder(root, parent)
	if err != nil {
		return nil, errSuggestionStale
	}
	defer release()
	info, err := dir.Stat(".")
	if err != nil || !h.validMutationFolder(filepath.Join(ref.Path, filepath.FromSlash(parent))) {
		return nil, errSuggestionStale
	}
	witness := directoryid.Witness(info)
	rec := &folderProposalRecord{ref: ref, parent: parent, updated: now, rootID: id, input: FolderSuggestionInput{Folders: []string{}}}
	rec.view = folderProposalView{
		WorkspaceID: ref.WorkspaceID, DirID: ref.ID, Source: ref.Name, Place: besideLabel(ref.Name, parent), State: proposalAsking,
		Files: []string{}, Paths: []string{}, Folders: []proposalFolderView{}, Choices: make([]string, len(items)),
		ExpiresAt: now.Add(folderProposalTTL),
	}
	for _, item := range items {
		expires, valid := linkedExpiry(item.Selection, now)
		checked, ok := h.checkMoveItem(ref, root, id, item.Path, item.Selection, expires)
		if !valid || !ok || checked.folder {
			return nil, errSuggestionStale
		}
		rec.input.Files = append(rec.input.Files, FolderSuggestionFile{checked.name, strings.ToLower(path.Ext(checked.name))})
		rec.view.Files = append(rec.view.Files, checked.name)
		rec.view.Paths = append(rec.view.Paths, item.Path)
		rec.selections = append(rec.selections, item.Selection)
		rec.identities = append(rec.identities, checked.downloadID)
	}
	place, err := h.choosePlace(ref, id, placeDirID)
	if err != nil {
		return nil, err
	}
	if place != nil {
		if rec, err = h.draftInPlace(rec, place, now); err != nil {
			return nil, err
		}
		h.addLearned(rec, ref, id, placeExamples(place, rec.input.Folders))
		return rec, nil
	}
	listing, err := ListWitnessedPage(ref.Path, parent, id, witness)
	if err != nil {
		return nil, errSuggestionStale
	}
	probe := placeProbe(now)
	var folders []DirectoryEntry
	for _, entry := range listing.Entries {
		if !entry.folderVerified || !h.validMutationFolder(filepath.Join(ref.Path, filepath.FromSlash(entry.RelativePath))) {
			continue
		}
		if h.linkedActions(ref, id, entry, probe).DestinationSelection == "" {
			continue
		}
		folders = append(folders, entry)
		rec.view.Folders = append(rec.view.Folders, proposalFolderView{Name: entry.Name, Existing: true})
		rec.input.Folders = append(rec.input.Folders, entry.Name)
	}
	// Destinations are proved at Move by the identities seen now: the
	// selections are minted then, for the usual few minutes, from what this
	// listing observed, so a folder replaced since is still refused.
	rec.mint = func(expiry int64) (string, []suggestedFolder) {
		out := make([]suggestedFolder, 0, len(folders))
		for _, entry := range folders {
			out = append(out, suggestedFolder{entry.Name, h.linkedActions(ref, id, entry, expiry).DestinationSelection})
		}
		return h.destinationSelection(ref, id, parent, witness, expiry), out
	}
	h.addLearned(rec, ref, id, besideExamples(ref, id, parent, rec.input.Folders))
	return rec, nil
}

// addLearned adds to the ask what the Downloads link learned that this ask
// can write in its own folder labels, and the workspace's rules. Only the
// person's own Downloads learns, so an ask on any other link is unchanged.
func (h *HTTPHandler) addLearned(rec *folderProposalRecord, ref DirectoryReference, rootID string, label func(folderExample) (string, bool)) {
	if h.ownDownloads == nil || !h.ownDownloads(ref.Path) {
		return
	}
	rec.rules, rec.picks = h.learnedFor(ref, rootID, label)
	rec.input = withLearned(rec.input, rec.rules, rec.picks)
}

// besideExamples writes an example for an ask beside the files: a folder
// directly beside them in this same link, by its name as listed.
func besideExamples(ref DirectoryReference, rootID, parent string, folders []string) func(folderExample) (string, bool) {
	listed := make(map[string]bool, len(folders))
	for _, f := range folders {
		listed[f] = true
	}
	return func(e folderExample) (string, bool) {
		if e.Into == nil {
			return "", true
		}
		dir := path.Dir(e.Folder)
		if dir == "." {
			dir = ""
		}
		if !e.Into.is(ref, rootID) || e.Folder == "" || dir != parent {
			return "", false
		}
		return path.Base(e.Folder), listed[path.Base(e.Folder)]
	}
}

// placeExamples writes an example for an ask in a chosen folder: one of that
// exact link's listed folders, as written there ("Music/Demos").
func placeExamples(place *proposalPlace, folders []string) func(folderExample) (string, bool) {
	listed := make(map[string]bool, len(folders))
	for _, f := range folders {
		listed[f] = true
	}
	return func(e folderExample) (string, bool) {
		if e.Into == nil {
			return "", true
		}
		if !e.Into.is(place.ref, place.rootID) || e.Folder == "" {
			return "", false
		}
		return e.Folder, listed[e.Folder]
	}
}

// draftInPlace lists the chosen folder's folders for a proposal that files
// into it. The server sees and keeps them; the page never names a path, and
// the selections Move needs are minted from what this listing observed.
func (h *HTTPHandler) draftInPlace(rec *folderProposalRecord, place *proposalPlace, now time.Time) (*folderProposalRecord, error) {
	folders, err := h.placeFolders(place.ref, place.rootID, placeProbe(now))
	if err != nil {
		return nil, refuse(http.StatusConflict, linkLabel(place.ref)+" changed while Files was listing it. Nothing was sent.")
	}
	rec.place = place
	rec.view.Place, rec.view.PlaceDirID = linkLabel(place.ref), place.ref.ID
	rec.view.PlaceAccess = LinkedFolderRead
	if ws, err := h.store.Get(place.ref.WorkspaceID); err == nil && ws != nil {
		rec.view.PlaceAccess = ws.ViewLinkedFolder(place.ref, "").Access
	}
	rec.input.Folder = linkLabel(place.ref)
	for _, entry := range folders {
		rec.view.Folders = append(rec.view.Folders, proposalFolderView{Name: entry.RelativePath, Existing: true})
		rec.input.Folders = append(rec.input.Folders, entry.RelativePath)
	}
	into, rootID := place.ref, place.rootID
	rec.mint = func(expiry int64) (string, []suggestedFolder) {
		out := make([]suggestedFolder, 0, len(folders))
		for _, entry := range folders {
			out = append(out, suggestedFolder{entry.RelativePath, h.linkedActions(into, rootID, entry, expiry).DestinationSelection})
		}
		return h.destinationSelection(into, rootID, "", rootID, expiry), out
	}
	return rec, nil
}

// chosenName is the chosen folder's name when the proposal files into another
// link, or "". The store lock is held, or the record is not shared yet.
func (rec *folderProposalRecord) chosenName() string {
	if rec.place == nil {
		return ""
	}
	return linkLabel(rec.place.ref)
}

// besideLabel names the folder the selected files are in: the link's name, then
// each folder below it ("Downloads › Taxes").
func besideLabel(source, parent string) string {
	if source == "" {
		source = "Downloads"
	}
	if parent == "" {
		return source
	}
	return source + " › " + strings.ReplaceAll(parent, "/", " › ")
}

// --- The lead's turns --------------------------------------------------

// askLead starts one model call for the record; the store lock is held. The
// call is bound to the record's lead and is detached from the request that
// started it, so leaving either view does not lose or repeat it. base is
// the revision the call answers: a draft changed since is never replaced.
func (h *HTTPHandler) askLead(rec *folderProposalRecord, input FolderSuggestionInput, base int) {
	rec.stop()
	rec.call++
	id, ticket, lead, workspaceID := rec.view.ID, rec.call, rec.view.Lead, rec.ref.WorkspaceID
	turn, cancel := context.WithTimeout(context.Background(), folderProposalTurnTimeout)
	rec.cancel = cancel
	ask := h.folderSuggester
	go func() {
		defer cancel()
		answer, err := ask(turn, workspaceID, lead, input)
		h.finishTurn(id, ticket, base, answer, err)
	}()
}

func (h *HTTPHandler) finishTurn(id string, ticket, base int, answer FolderSuggestionAnswer, err error) {
	h.proposals.mu.Lock()
	rec := h.proposals.byID[id]
	if rec == nil || rec.call != ticket || (rec.view.State != proposalAsking && rec.view.State != proposalRevising) {
		h.proposals.mu.Unlock()
		return
	}
	rec.cancel = nil
	seen := rec.view.Revision
	revising := rec.view.State == proposalRevising
	next := rec.view
	next.Folders = append([]proposalFolderView(nil), rec.view.Folders...)
	next.Choices = append([]string(nil), rec.view.Choices...)
	message, lead := h.nextTurn(rec, &next, base, answer, err)
	sessionID, workspaceID := rec.view.SessionID, rec.ref.WorkspaceID
	h.proposals.mu.Unlock()

	// The answer is in the conversation before either view sees the new state,
	// so a view that stops polling at "ready" already has the message the
	// card hangs under.
	messageID := ""
	if sessionID != "" && h.proposalChat != nil {
		ctx, cancel := context.WithTimeout(context.Background(), folderProposalChatTimeout)
		bound, posted, postErr := h.proposalChat.Post(ctx, workspaceID, next.Lead, sessionID, "assistant", message)
		cancel()
		if postErr == nil && bound == sessionID {
			messageID = posted
		}
	}
	h.proposals.mu.Lock()
	defer h.proposals.mu.Unlock()
	if h.proposals.byID[id] != rec || rec.call != ticket || (rec.view.State != proposalAsking && rec.view.State != proposalRevising) {
		return
	}
	if rec.view.Revision != seen {
		// The person changed the draft in Files while the answer was being
		// posted: their edits stand.
		rec.view.State, rec.view.Late, rec.view.Notice = proposalReady, true, ""
	} else {
		rec.view = next
		if lead != nil {
			// Only an answer the person was shown is the lead's answer.
			rec.lead = lead
			if revising {
				rec.reply = rec.view.Instruction
			}
		}
	}
	if messageID != "" {
		rec.view.MessageID = messageID
	}
	rec.updated = time.Now()
}

// nextTurn writes the lead's answer into next, a copy of the record's view,
// and returns what the lead says in the conversation and, when next now shows
// the lead's answer, that answer per file. The store lock is held.
func (h *HTTPHandler) nextTurn(rec *folderProposalRecord, next *folderProposalView, base int, answer FolderSuggestionAnswer, err error) (string, []string) {
	revising := next.State == proposalRevising
	switch {
	case revising && next.Revision != base:
		// The person changed the draft in Files while the lead was revising:
		// their edits stand.
		next.State, next.Late, next.Notice = proposalReady, true, ""
		return "My revision came back after you changed the proposal in Files, so I kept your changes.", nil
	case err != nil || answer.Choices == nil:
		notice := suggestionNotice(FolderSuggestionAnswer{Lead: next.Lead, Provider: answer.Provider}, err)
		if revising {
			next.State, next.Notice = proposalReady, notice+" Your current proposal is unchanged."
			return "I couldn’t revise the proposal. " + next.Notice, nil
		}
		next.State, next.Notice = proposalUnavailable, notice
		return "I couldn’t suggest folders. " + notice + " The selection is still in Files, where you can choose folders yourself.", nil
	default:
		next.Choices, next.Folders, next.Reasons, next.Rejected = h.resolveChoices(rec, next.Folders, answer)
		next.State, next.Notice, next.Late = proposalReady, "", false
		next.Advice = "stay"
		for _, c := range next.Choices {
			if c != "" {
				next.Advice = "move"
			}
		}
		if revising {
			next.Revision++
		}
		return proposalSummary(*next, revising), slices.Clone(next.Choices)
	}
}

// resolveChoices turns the lead's folder names into destinations Files can
// prove: an existing folder by its selection, a new one by a single free name
// directly inside the selection's folder. Anything else stays. It returns the
// folders with any new ones added, and the lead's reasons keyed by the
// destinations it resolved to; a reason for a destination Files could not use
// is dropped with it.
func (h *HTTPHandler) resolveChoices(rec *folderProposalRecord, folders []proposalFolderView, answer FolderSuggestionAnswer) ([]string, []proposalFolderView, map[string]string, int) {
	raw := answer.Choices
	choices := make([]string, len(rec.view.Files))
	rejected := 0
	resolved := map[string]string{} // the lead's name, lowercased, to the destination
	byName := map[string]string{}
	for _, f := range folders {
		byName[strings.ToLower(f.Name)] = f.Name
	}
	// A new folder is one free name directly inside the place: beside the
	// files, or at the top of the chosen folder.
	base, rel, _ := rec.newFolderBase()
	root, _, err := openLinkedRoot(base.Path)
	if err == nil {
		defer func() { _ = root.Close() }()
	}
	plan := &linkedMovePlan{ref: base, dest: rel}
	for i, file := range rec.input.Files {
		name := strings.TrimSpace(raw[file.Name])
		if name == "" {
			continue
		}
		existing, ok := byName[strings.ToLower(name)]
		if !ok {
			if err != nil {
				rejected++
				continue
			}
			fresh, checkErr := h.checkNewFolder(plan, root, name)
			if checkErr != nil {
				rejected++
				continue
			}
			existing = fresh
			byName[strings.ToLower(fresh)] = fresh
			folders = append(folders, proposalFolderView{Name: fresh})
		}
		choices[i] = existing
		resolved[strings.ToLower(name)] = existing
	}
	reasons := map[string]string{}
	for key, reason := range answer.Reasons {
		if key == "" {
			if slices.Contains(choices, "") {
				reasons[""] = reason
			}
		} else if dest, ok := resolved[strings.ToLower(strings.TrimSpace(key))]; ok {
			reasons[dest] = reason
		}
	}
	if len(reasons) == 0 {
		reasons = nil
	}
	return choices, folders, reasons, rejected
}

// postProposal appends one message to the proposal's conversation and moves
// the card under it. Posting is bounded and best effort: the proposal works
// in Files without its card.
func (h *HTTPHandler) postProposal(ctx context.Context, id, sessionID, role, content string) {
	if h.proposalChat == nil {
		return
	}
	h.proposals.mu.Lock()
	rec := h.proposals.byID[id]
	if rec == nil {
		h.proposals.mu.Unlock()
		return
	}
	workspaceID, lead := rec.ref.WorkspaceID, rec.view.Lead
	if rec.view.SessionID != "" {
		sessionID = rec.view.SessionID
	}
	h.proposals.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), folderProposalChatTimeout)
	defer cancel()
	bound, messageID, err := h.proposalChat.Post(ctx, workspaceID, lead, sessionID, role, content)
	if err != nil || bound == "" || messageID == "" {
		return
	}
	h.proposals.mu.Lock()
	defer h.proposals.mu.Unlock()
	if rec.view.SessionID == "" || rec.view.SessionID == bound {
		rec.view.SessionID, rec.view.MessageID = bound, messageID
		rec.updated = time.Now()
	}
}

// --- Reading ------------------------------------------------------------

func (h *HTTPHandler) proposalFor(r *http.Request) (*folderProposalRecord, error) {
	h.proposals.mu.Lock()
	defer h.proposals.mu.Unlock()
	rec := h.proposals.byID[r.PathValue("proposalID")]
	if rec == nil || rec.ref.WorkspaceID != r.PathValue("workspaceID") || rec.ref.ID != r.PathValue("dirId") {
		return nil, refuse(http.StatusNotFound, "This proposal is no longer available. Select the files again in Files.")
	}
	return rec, nil
}

// localProposalRead admits the page's own reads. A same-origin GET carries no
// Origin header, so the exact-origin check is kept for the actions; a read
// still has to come from this Mac and from the same site.
func localProposalRead(r *http.Request) bool {
	site := r.Header.Get("Sec-Fetch-Site")
	return linkedOpenLocal(r) && (site == "" || site == "same-origin")
}

func (h *HTTPHandler) GetFolderProposal(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !localProposalRead(r) {
		writeMoveRefusal(w, refuse(http.StatusForbidden, "Use Files on the local Mac for this action."))
		return
	}
	rec, err := h.proposalFor(r)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	h.proposals.mu.Lock()
	view := rec.snapshot(time.Now())
	h.proposals.mu.Unlock()
	writeJSON(w, http.StatusOK, view)
}

// ListFolderProposals is the drawer's read: the proposals whose card belongs
// in one conversation of the workspace.
func (h *HTTPHandler) ListFolderProposals(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !localProposalRead(r) {
		writeMoveRefusal(w, refuse(http.StatusForbidden, "Use Files on the local Mac for this action."))
		return
	}
	workspaceID, sessionID := r.PathValue("workspaceID"), strings.TrimSpace(r.URL.Query().Get("session_id"))
	out := []folderProposalView{}
	if sessionID != "" {
		now := time.Now()
		h.proposals.mu.Lock()
		for _, rec := range h.proposals.byID {
			if rec.ref.WorkspaceID == workspaceID && rec.view.SessionID == sessionID {
				out = append(out, rec.snapshot(now))
			}
		}
		h.proposals.mu.Unlock()
	}
	writeJSON(w, http.StatusOK, map[string]any{"proposals": out})
}

// proposalBody decodes a small JSON body for a proposal action.
func proposalBody(w http.ResponseWriter, r *http.Request, body any) error {
	w.Header().Set("Cache-Control", "no-store")
	if !ExactLocalOrigin(r) {
		return refuse(http.StatusForbidden, "Use Files on the local Mac for this action.")
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	d.DisallowUnknownFields()
	if d.Decode(body) != nil || d.Decode(new(any)) != io.EOF {
		return refuse(http.StatusBadRequest, "Send the proposal's revision.")
	}
	return nil
}

// proposalConflict answers with the current draft so the view can redraw.
func proposalConflict(w http.ResponseWriter, view folderProposalView, message string) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusConflict, map[string]any{"error": message, "proposal": view})
}

// --- Editing in Files ---------------------------------------------------

func (h *HTTPHandler) EditFolderProposal(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Revision int      `json:"revision"`
		Choices  []string `json:"choices"`
	}
	if err := proposalBody(w, r, &body); err != nil {
		writeMoveRefusal(w, err)
		return
	}
	rec, err := h.proposalFor(r)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	h.proposals.mu.Lock()
	defer h.proposals.mu.Unlock()
	view := rec.snapshot(time.Now())
	if !live(view.State) || view.State == proposalAsking || view.State == proposalApplying {
		proposalConflict(w, view, "This proposal can’t be changed now.")
		return
	}
	if body.Revision != view.Revision {
		proposalConflict(w, view, "The proposal changed. Review it again.")
		return
	}
	known := map[string]bool{"": true}
	for _, f := range view.Folders {
		known[f.Name] = true
	}
	if len(body.Choices) != len(view.Choices) {
		writeMoveRefusal(w, refuse(http.StatusBadRequest, "Choose a destination for each selected file."))
		return
	}
	for _, c := range body.Choices {
		if !known[c] {
			writeMoveRefusal(w, refuse(http.StatusBadRequest, "Choose one of the listed folders."))
			return
		}
	}
	rec.view.Choices = append([]string(nil), body.Choices...)
	rec.view.Revision++
	rec.updated = time.Now()
	writeJSON(w, http.StatusOK, rec.snapshot(time.Now()))
}

// --- Revising from the conversation --------------------------------------

func (h *HTTPHandler) ReviseFolderProposal(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Revision    int    `json:"revision"`
		Instruction string `json:"instruction"`
	}
	if err := proposalBody(w, r, &body); err != nil {
		writeMoveRefusal(w, err)
		return
	}
	instruction := strings.TrimSpace(body.Instruction)
	if instruction == "" || utf8.RuneCountInString(instruction) > folderProposalInstructMax || strings.ContainsRune(instruction, 0) {
		writeMoveRefusal(w, refuse(http.StatusBadRequest, fmt.Sprintf("Write a short reply (up to %d characters).", folderProposalInstructMax)))
		return
	}
	rec, err := h.proposalFor(r)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	h.proposals.mu.Lock()
	view := rec.snapshot(time.Now())
	if view.State != proposalReady || h.folderSuggester == nil {
		h.proposals.mu.Unlock()
		proposalConflict(w, view, "Wait for the current answer, or select the files again.")
		return
	}
	if body.Revision != view.Revision {
		h.proposals.mu.Unlock()
		proposalConflict(w, view, "The proposal changed. Review it again.")
		return
	}
	input := rec.input
	input.Current = map[string]string{}
	for i, file := range rec.input.Files {
		input.Current[file.Name] = view.Choices[i]
	}
	input.Instruction = instruction
	// The same rules and examples as the first ask, less any example forgotten
	// since and all of them once learning is off, and fewer only when the draft
	// and the reply leave less room under the input limit.
	picks := rec.picks
	if len(picks) > 0 {
		learned, err := h.linkedMoves.learned(rec.ref, rec.rootID)
		if err != nil {
			learned.Off = true
		}
		picks = learned.stillSendable(picks)
	}
	input = withLearned(input, rec.rules, picks)
	rec.view.Shared = sharedOf(input)
	rec.view.State, rec.view.Instruction, rec.view.Notice, rec.view.Late = proposalRevising, instruction, "", false
	rec.updated = time.Now()
	sessionID, base := rec.view.SessionID, view.Revision
	h.proposals.mu.Unlock()

	// The reply is the person's own message in the conversation, then the
	// lead is asked once with the same selection and that reply.
	if sessionID != "" {
		h.postProposal(r.Context(), rec.view.ID, sessionID, "user", instruction)
	}
	h.proposals.mu.Lock()
	if rec.view.State == proposalRevising {
		h.askLead(rec, input, base)
	}
	view = rec.snapshot(time.Now())
	h.proposals.mu.Unlock()
	writeJSON(w, http.StatusOK, view)
}

// --- Cancelling ----------------------------------------------------------

// endProposalsFor ends, in both views, the live proposals that file from or
// into a link the person just unlinked: "<Folder> is no longer linked.
// Nothing was moved." A Move already running is left to finish or refuse on
// its own, since it proves both links under their locks.
func (h *HTTPHandler) endProposalsFor(workspaceID, dirID, name string) {
	if h.proposals == nil {
		return
	}
	now := time.Now()
	h.proposals.mu.Lock()
	defer h.proposals.mu.Unlock()
	for _, rec := range h.proposals.byID {
		if rec.ref.WorkspaceID != workspaceID || (rec.ref.ID != dirID && (rec.place == nil || rec.place.ref.ID != dirID)) {
			continue
		}
		if state := rec.snapshot(now).State; !live(state) || state == proposalApplying {
			continue
		}
		rec.stop()
		rec.call++
		rec.view.State = proposalCancelled
		rec.view.Notice = name + " is no longer linked. Nothing was moved."
		rec.updated = now
	}
}

func (h *HTTPHandler) CancelFolderProposal(w http.ResponseWriter, r *http.Request) {
	var body struct{}
	if err := proposalBody(w, r, &body); err != nil {
		writeMoveRefusal(w, err)
		return
	}
	rec, err := h.proposalFor(r)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	h.proposals.mu.Lock()
	defer h.proposals.mu.Unlock()
	view := rec.snapshot(time.Now())
	if view.State == proposalApplying {
		proposalConflict(w, view, "Files is moving these files now.")
		return
	}
	if live(view.State) {
		rec.stop()
		rec.call++
		rec.view.State = proposalCancelled
		rec.updated = time.Now()
	}
	writeJSON(w, http.StatusOK, rec.snapshot(time.Now()))
}

// --- Applying from Files -------------------------------------------------

// ApplyFolderProposalDraft is Files' Move for a proposal: the draft both views
// show, with the destinations the proposal holds and the originals proved by
// Files' own fresh selections for the same paths.
func (h *HTTPHandler) ApplyFolderProposalDraft(w http.ResponseWriter, r *http.Request) {
	// A proposal for a chosen folder moves between two links: both locks, in
	// their one order, before anything is checked.
	intoID := ""
	if rec, err := h.proposalFor(r); err == nil {
		h.proposals.mu.Lock()
		if rec.place != nil {
			intoID = rec.place.ref.ID
		}
		h.proposals.mu.Unlock()
	}
	unlock := lockLinkedMovePair(r.PathValue("workspaceID"), r.PathValue("dirId"), intoID)
	defer unlock()
	var body struct {
		RequestID string               `json:"request_id"`
		Revision  int                  `json:"revision"`
		Items     []linkedMoveBodyItem `json:"items"`
	}
	ref, err := h.suggestionRequest(w, r, &body)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	rec, err := h.proposalFor(r)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	h.proposals.mu.Lock()
	view := rec.snapshot(time.Now())
	repeat := view.State == proposalCompleted && rec.applyRequestID != "" && rec.applyRequestID == body.RequestID
	switch {
	case rec.ref != ref:
		h.proposals.mu.Unlock()
		writeMoveRefusal(w, errSuggestionStale)
		return
	case repeat:
		// Never reapply a completed review after another move replaced its
		// replay/Undo record. The pane can still show the completed outcome.
		last, found, readErr := h.linkedMoves.Get(ref)
		if readErr != nil || !found || last.RequestID != body.RequestID {
			h.proposals.mu.Unlock()
			proposalConflict(w, view, "That review already finished. Refresh Files.")
			return
		}
	case view.State == proposalAsking || view.State == proposalApplying || !live(view.State):
		h.proposals.mu.Unlock()
		proposalConflict(w, view, "This proposal can’t be applied now.")
		return
	case body.Revision != view.Revision:
		h.proposals.mu.Unlock()
		proposalConflict(w, view, "The proposal changed. Review it again before moving.")
		return
	}
	parentSelection, folders := rec.mint(time.Now().Add(linkedSelectionTTL).Unix())
	// The lead's answer is the one this proposal kept, never the page's word.
	reviewed := reviewedDownloads{RequestID: body.RequestID, ParentSelection: parentSelection, learn: true}
	if len(body.Items) != 0 && len(body.Items) != len(view.Paths) {
		h.proposals.mu.Unlock()
		writeMoveRefusal(w, errSuggestionStale)
		return
	}
	for i, p := range view.Paths {
		selection := rec.selections[i]
		if len(body.Items) != 0 {
			if body.Items[i].Path != p {
				h.proposals.mu.Unlock()
				writeMoveRefusal(w, errSuggestionStale)
				return
			}
			if body.Items[i].Selection != "" {
				selection = body.Items[i].Selection
			}
		}
		item := reviewedDownload{linkedMoveBodyItem: linkedMoveBodyItem{Path: p, Selection: selection}}
		item.originalID = rec.identities[i]
		if rec.lead != nil {
			answer := rec.lead[i]
			item.lead = &answer
		}
		if name := view.Choices[i]; view.waitsForTick(name) {
			// Asked, not answered: a new folder is made only with its tick.
			item.stay = "Left in " + view.Source + ": the new folder “" + name + "” was not ticked."
		} else if name != "" {
			item.Folder = suggestedFolder{Name: name}
			for _, f := range folders {
				if f.Name == name {
					item.Folder = f
				}
			}
		}
		reviewed.Items = append(reviewed.Items, item)
	}
	previous, reply := rec.view.State, rec.reply
	if !repeat {
		rec.stop()
		rec.call++
		rec.view.State = proposalApplying
	}
	h.proposals.mu.Unlock()

	answer, err := h.applyDownloads(r.Context(), ref, rec.place, reviewed)
	h.proposals.mu.Lock()
	if err != nil {
		if !repeat {
			rec.view.State = previous
			if previous == proposalRevising {
				rec.view.State = proposalReady
			}
		}
		h.proposals.mu.Unlock()
		writeMoveRefusal(w, err)
		return
	}
	first := !repeat
	if first {
		rec.applyRequestID = body.RequestID
		rec.view.State = proposalCompleted
		rec.view.Outcome = outcomeOf(answer)
		rec.updated = time.Now()
	}
	sessionID, message := rec.view.SessionID, outcomeText(rec.view.Outcome, rec.view.Source)
	view = rec.snapshot(time.Now())
	h.proposals.mu.Unlock()
	if first && sessionID != "" {
		h.postProposal(r.Context(), rec.view.ID, sessionID, "assistant", message)
		h.proposals.mu.Lock()
		view = rec.snapshot(time.Now())
		h.proposals.mu.Unlock()
	}
	// The reply is offered as a rule only when this Move moved something; the
	// offer is made once, by the first press.
	var offer *ruleOffer
	if first && h.ownDownloads != nil && h.ownDownloads(ref.Path) {
		if answer.Moved == 0 {
			reply = ""
		}
		offer = h.offerRule(ref, rec.rootID, answer.MoveID, reply)
	}
	writeJSON(w, http.StatusOK, struct {
		LinkedMoveAnswer
		Proposal folderProposalView `json:"proposal"`
		Learned  *learnedResult     `json:"learned,omitempty"`
	}{answer, view, h.learnedResult(ref, rec.rootID, offer)})
}

// learnedResult is what a review's result shows under it: the tally once
// there is one, and a rule offered by this move. Nothing when the folder
// learns nothing.
type learnedResult struct {
	Tally learnedTally `json:"tally"`
	Offer *ruleOffer   `json:"offer,omitempty"`
}

func (h *HTTPHandler) learnedResult(ref DirectoryReference, rootID string, offer *ruleOffer) *learnedResult {
	if h.ownDownloads == nil || !h.ownDownloads(ref.Path) {
		return nil
	}
	l, err := h.linkedMoves.learned(ref, rootID)
	if err != nil || l.tally().Line == "" && offer == nil {
		return nil
	}
	return &learnedResult{Tally: l.tally(), Offer: offer}
}

func outcomeOf(answer LinkedMoveAnswer) *proposalOutcome {
	out := &proposalOutcome{Message: answer.Message, Files: []proposalOutcomeFile{}, Made: answer.Made}
	for _, o := range answer.Outcomes {
		if o.Result == "moved" {
			out.Moved++
		} else {
			out.Stayed++
		}
		out.Files = append(out.Files, proposalOutcomeFile{Name: o.Name, Result: o.Result, Message: o.Message})
	}
	return out
}

// --- Words for the conversation -------------------------------------------
// Names and counts only: no paths, selections or folder identities.

func fileCount(n int) string {
	if n == 1 {
		return "1 file"
	}
	return fmt.Sprintf("%d files", n)
}

func requestText(n int, source, chosen string) string {
	if source == "" {
		source = "Downloads"
	}
	if chosen != "" {
		return fmt.Sprintf("Suggest folders in %s for the %s I selected in %s.", chosen, fileCount(n), source)
	}
	return fmt.Sprintf("Suggest folders for the %s I selected in %s.", fileCount(n), source)
}

func proposalSummary(view folderProposalView, revised bool) string {
	source := view.Source
	if source == "" {
		source = "Downloads"
	}
	existing := map[string]bool{}
	for _, f := range view.Folders {
		existing[f.Name] = f.Existing
	}
	var order []string
	groups := map[string][]string{}
	for i, name := range view.Choices {
		if _, ok := groups[name]; !ok {
			order = append(order, name)
		}
		groups[name] = append(groups[name], view.Files[i])
	}
	var b strings.Builder
	moves := 0
	for _, c := range view.Choices {
		if c != "" {
			moves++
		}
	}
	// The lead's own reason, after a group or the sentence it explains.
	because := func(name string) string {
		if reason := view.Reasons[name]; reason != "" {
			return " — " + reason
		}
		return ""
	}
	switch {
	case moves == 0 && len(view.Files) == 1:
		fmt.Fprintf(&b, "I’d leave this file where it is in %s.%s", source, strings.TrimPrefix(because(""), " —"))
	case moves == 0:
		fmt.Fprintf(&b, "I’d leave all %d files where they are in %s.%s", len(view.Files), source, strings.TrimPrefix(because(""), " —"))
	case revised:
		b.WriteString("Here’s the revised proposal:\n")
	default:
		fmt.Fprintf(&b, "Here’s what I’d do with the %s you selected:\n", fileCount(len(view.Files)))
	}
	if moves > 0 {
		for _, name := range order {
			label := name
			if name != "" && view.PlaceDirID != "" {
				// A chosen folder is named with each of its folders.
				label = view.Place + " › " + strings.ReplaceAll(name, "/", " › ")
			}
			switch {
			case name == "":
				label = "Leave in " + source
			case !existing[name]:
				label += " (new folder)"
			}
			fmt.Fprintf(&b, "\n- %s: %s%s", label, strings.Join(groups[name], ", "), because(name))
		}
		b.WriteString("\n")
	}
	if view.Rejected == 1 {
		b.WriteString("\nFiles couldn’t use 1 destination I named; that file stays unless you choose another folder.")
	} else if view.Rejected > 1 {
		fmt.Fprintf(&b, "\nFiles couldn’t use %d destinations I named; those files stay unless you choose another folder.", view.Rejected)
	}
	b.WriteString("\nNothing moves until you press Move in Files.")
	return strings.TrimSpace(b.String())
}

func outcomeText(out *proposalOutcome, source string) string {
	if out == nil {
		return ""
	}
	if source == "" {
		source = "Downloads"
	}
	var b strings.Builder
	if out.Moved == 0 {
		fmt.Fprintf(&b, "Files moved nothing; %s stayed in %s.", fileCount(out.Stayed), source)
	} else {
		fmt.Fprintf(&b, "Files moved %s", fileCount(out.Moved))
		if out.Stayed > 0 {
			fmt.Fprintf(&b, " and left %s in %s", fileCount(out.Stayed), source)
		}
		b.WriteString(":")
	}
	for _, f := range out.Files {
		fmt.Fprintf(&b, "\n- %s: %s", f.Name, strings.TrimSpace(f.Message))
	}
	for _, made := range out.Made {
		fmt.Fprintf(&b, "\nMade the folder %s.", made)
	}
	return b.String()
}
