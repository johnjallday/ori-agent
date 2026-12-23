package workspace

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"time"
)

// The last move Files made in each linked folder, kept so it can be undone
// after a reload and after Ori restarts (home-songs-move C5 to C9, C11).
//
// There is one record per linked folder: the next move there replaces it, and
// a link that was unlinked or relinked since no longer matches its record, so
// the record is dropped. A record holds names and places inside the linked
// folder and the identities that prove, at Undo time, that an item is the one
// that moved. It never holds anything from inside a file, and it is kept in
// the data directory rather than in workspace.json, whose shared data reaches
// the page: a device/inode witness never leaves the server.

const (
	linkedMovesFile      = "linked_folder_moves.json"
	linkedMovesVersion   = 1
	maxLinkedMoveItems   = 200
	maxLinkedMoveRecords = 512
)

// LinkedMovedEntry is one item of a move, or a folder the move created.
type LinkedMovedEntry struct {
	Name    string `json:"name"`
	From    string `json:"from,omitempty"`
	To      string `json:"to"`
	Folder  bool   `json:"folder,omitempty"`
	Witness string `json:"witness"`
	Birth   string `json:"birth,omitempty"`
	// Home is what the Home kept of this item's move, given back on Undo
	// (home-songs-folders). Omitted when there is none.
	Home json.RawMessage `json:"home,omitempty"`
}

// LinkedMoveOutcome is what happened to one item of a move or an Undo.
type LinkedMoveOutcome struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Result  string `json:"result"` // moved, back, stayed, refused
	Message string `json:"message,omitempty"`
}

// LinkedMoveAnswer is what a move told the page; a replay returns it again.
type LinkedMoveAnswer struct {
	MoveID           string              `json:"move_id,omitempty"`
	Moved            int                 `json:"moved"`
	Total            int                 `json:"total"`
	DestinationLabel string              `json:"destination_label"`
	Message          string              `json:"message"`
	Outcomes         []LinkedMoveOutcome `json:"outcomes"`
	// SongsFollowed counts songs whose record and workspace followed them.
	SongsFollowed int `json:"songs_followed,omitempty"`
	// Unmatched are songs Ori could not match at their new place.
	Unmatched []string `json:"unmatched,omitempty"`
	// Made names each folder a reviewed move made ("Downloads › Kyoto trip").
	Made []string `json:"made,omitempty"`
	// Undo is the line the page shows while this move can be undone.
	Undo *LinkedMoveLine `json:"undo,omitempty"`
}

// LinkedUndoAnswer is what an Undo told the page; a second press returns it.
type LinkedUndoAnswer struct {
	MoveID   string              `json:"move_id"`
	Back     int                 `json:"back"`
	NotBack  int                 `json:"not_back"`
	Message  string              `json:"message"`
	Outcomes []LinkedMoveOutcome `json:"outcomes"`
	Replayed bool                `json:"replayed,omitempty"`
	// Unmatched are songs Ori could not match where they went back.
	Unmatched []string `json:"unmatched,omitempty"`
}

// LinkedMoveLine is the one line Files shows after a move: "Moved N items to
// <folder> · Undo". The page names the record by ID and the link it is in.
type LinkedMoveLine struct {
	WorkspaceID string    `json:"workspace_id"`
	DirID       string    `json:"dir_id"`
	MoveID      string    `json:"move_id"`
	Count       int       `json:"count"`
	Label       string    `json:"label"`
	Text        string    `json:"text"`
	At          time.Time `json:"at"`
	// Blocked says why this move cannot be undone here: the folder it filed
	// into is no longer linked. The page shows it in place of Undo.
	Blocked string `json:"blocked,omitempty"`
	// Ticket is the ticket this move came from, for the way back to it.
	Ticket *LinkedMoveTicketRef `json:"ticket,omitempty"`
}

// LinkedMoveTicketRef names a ticket for the page.
type LinkedMoveTicketRef struct {
	WorkspaceID string `json:"workspace_id"`
	ID          string `json:"id"`
	Number      string `json:"number"` // "#12"
}

// LinkedMoveTicket ties a move to the ticket whose review a person pressed Move
// in. It is the server's: a page never says which ticket a move or an Undo is
// about. Settled and Returned say the ticket heard of the move, and of its Undo;
// until then the next look at this folder tells it (settleTicketMoveLocked).
type LinkedMoveTicket struct {
	LinkedMoveTicketRef
	Settled  bool `json:"settled,omitempty"`
	Returned bool `json:"returned,omitempty"`
	// Planned is what was on its way, and Previous the record this one replaces.
	// Both are kept only until the move is finished.
	Planned  []LinkedMovedEntry `json:"planned,omitempty"`
	Previous *LinkedMoveRecord  `json:"previous,omitempty"`
}

// LinkedMoveRecord is the last move in one linked folder.
type LinkedMoveRecord struct {
	ID               string    `json:"id"`
	RequestID        string    `json:"request_id"`
	WorkspaceID      string    `json:"workspace_id"`
	LinkID           string    `json:"link_id"`
	LinkPath         string    `json:"link_path"`
	LinkCreated      int64     `json:"link_created"`
	RootIdentity     string    `json:"root_identity"`
	Destination      string    `json:"destination"`
	DestinationLabel string    `json:"destination_label"`
	CreatedAt        time.Time `json:"created_at"`
	// Into names the second link a reviewed move filed into, when it was not
	// this one; each item's To and each created folder are then inside it. A
	// record without it (every record stored before this field) is a move
	// inside one link.
	Into            *LinkedMoveInto    `json:"into,omitempty"`
	Items           []LinkedMovedEntry `json:"items"`
	CreatedFolders  []LinkedMovedEntry `json:"created_folders,omitempty"`
	Answer          LinkedMoveAnswer   `json:"answer"`
	UndoClaimedAt   *time.Time         `json:"undo_claimed_at,omitempty"`
	Desktop         bool               `json:"desktop,omitempty"`
	DesktopScope    string             `json:"desktop_scope,omitempty"`
	Review          bool               `json:"download_review,omitempty"` // a root-level review of the person's Downloads
	reviewedIDs     map[string]string  // collected for one atomic finish, never serialized here
	learned         *learnedMove       // examples and outcomes of a review, for the same finish
	UndoCompletedAt *time.Time         `json:"undo_completed_at,omitempty"`
	Undo            *LinkedUndoAnswer  `json:"undo,omitempty"`
	Ticket          *LinkedMoveTicket  `json:"ticket,omitempty"` // set for a move that came from a ticket
	restored        bool               // put back after a move that moved nothing, so it is not news
}

// LinkedMoveInto is the second link of a move between two linked folders:
// which link, at which path and made when, and the root identity that proves
// at Undo it is still the same folder. It is checked against the link as the
// workspace has it now; once unlinked, nothing here is used to reach it.
type LinkedMoveInto struct {
	LinkID       string `json:"link_id"`
	LinkPath     string `json:"link_path"`
	LinkCreated  int64  `json:"link_created"`
	RootIdentity string `json:"root_identity"`
	Label        string `json:"label"`
}

// matchesInto says ref is still the exact link the move filed into.
func (r LinkedMoveRecord) matchesInto(ref DirectoryReference) bool {
	return r.Into != nil && r.WorkspaceID == ref.WorkspaceID && r.Into.LinkID == ref.ID &&
		r.Into.LinkPath == ref.Path && r.Into.LinkCreated == ref.CreatedAt.UnixNano()
}

// matches says the record still belongs to this exact link.
func (r LinkedMoveRecord) matches(ref DirectoryReference) bool {
	return r.WorkspaceID == ref.WorkspaceID && r.LinkID == ref.ID && r.LinkPath == ref.Path &&
		r.LinkCreated == ref.CreatedAt.UnixNano()
}

// Line is the record's Undo line, or nil once it was undone or moved nothing.
func (r LinkedMoveRecord) Line() *LinkedMoveLine {
	if r.UndoClaimedAt != nil || (len(r.Items) == 0 && len(r.CreatedFolders) == 0) {
		return nil
	}
	line := &LinkedMoveLine{WorkspaceID: r.WorkspaceID, DirID: r.LinkID, MoveID: r.ID, Count: len(r.Items),
		Label: r.DestinationLabel, Text: movedText(len(r.Items), r.DestinationLabel), At: r.CreatedAt}
	if r.Ticket != nil {
		ticket := r.Ticket.LinkedMoveTicketRef
		line.Ticket = &ticket
	}
	return line
}

func movedText(count int, label string) string {
	return "Moved " + itemCount(count) + " to " + label
}

func itemCount(n int) string {
	if n == 1 {
		return "1 item"
	}
	return strconv.Itoa(n) + " items"
}

type linkedMovesDocument struct {
	Version      int                         `json:"version"`
	Records      map[string]LinkedMoveRecord `json:"records"`
	Reviews      map[string]downloadHistory  `json:"download_reviews,omitempty"`
	DesktopKeeps map[string]bool             `json:"desktop_keeps,omitempty"`
	Desks        map[string]deskBoard        `json:"desks,omitempty"`
	Inbox        map[string][]inboxBatch     `json:"inbox_batches,omitempty"`
	// Learned is what Suggest folders learned in each link (folder_learning.go):
	// a separate list beside the batches, with the same key and lifetime.
	Learned map[string]learnedFolder `json:"learned,omitempty"`
	// Help is when Ori offers help with new downloads and which arrivals the
	// person left there (download_help_store.go). It needs no move record, so
	// dropLink, which a first move also runs, leaves it alone.
	Help map[string]downloadHelp `json:"download_help,omitempty"`
	// Suggestions are the steps the person chose to have offered again in
	// this link (download_suggestions.go). Like Help they need no move record
	// and dropLink leaves them alone; unlinking forgets them.
	Suggestions map[string]downloadSuggestions `json:"download_suggestions,omitempty"`
	// Chrome is the one Chrome paired with this person's Downloads
	// (download_browser.go). It belongs to the folder, not to a link, so no
	// unlink or dropLink touches it; Disconnect and a reset forget it.
	Chrome *chromePairing `json:"downloads_chrome,omitempty"`
}

// dropLink forgets everything kept beside a link's record.
func (doc *linkedMovesDocument) dropLink(key string) {
	delete(doc.Reviews, key)
	delete(doc.Inbox, key)
	delete(doc.Learned, key)
}

// editLearned changes one link's learned list in place.
func (doc *linkedMovesDocument) editLearned(key string, fn func(*learnedFolder)) {
	learned := doc.Learned[key]
	fn(&learned)
	if learned.empty() {
		delete(doc.Learned, key)
		return
	}
	if doc.Learned == nil {
		doc.Learned = map[string]learnedFolder{}
	}
	doc.Learned[key] = learned
}

// LinkedMoveStore keeps the records in one file. Every change is one atomic
// rewrite under the store's lock.
type LinkedMoveStore struct {
	path string
	mu   sync.Mutex
	now  func() time.Time
}

// NewLinkedMoveStore keeps the records in dataDir.
func NewLinkedMoveStore(dataDir string) *LinkedMoveStore {
	if dataDir == "" {
		return nil
	}
	return &LinkedMoveStore{path: filepath.Join(dataDir, linkedMovesFile), now: time.Now}
}

func linkedMoveKey(workspaceID, linkID string) string { return workspaceID + "/" + linkID }

func (s *LinkedMoveStore) load() (linkedMovesDocument, error) {
	doc := linkedMovesDocument{Version: linkedMovesVersion, Records: map[string]LinkedMoveRecord{}}
	data, err := os.ReadFile(s.path) // #nosec G304 -- fixed file in Ori's data directory
	if errors.Is(err, os.ErrNotExist) {
		return doc, nil
	}
	if err != nil {
		return doc, err
	}
	if err := json.Unmarshal(data, &doc); err != nil || doc.Version != linkedMovesVersion {
		// Never let a read or the next move erase an unreadable Undo journal.
		return linkedMovesDocument{}, errors.New("invalid linked move history")
	}
	if doc.Records == nil {
		doc.Records = map[string]LinkedMoveRecord{}
	}
	return doc, nil
}

func (s *LinkedMoveStore) save(doc linkedMovesDocument) error {
	if len(doc.Records) > maxLinkedMoveRecords {
		// Keep the newest records; an old link's Undo is the one that goes.
		var oldest string
		for len(doc.Records) > maxLinkedMoveRecords {
			oldest = ""
			for key, record := range doc.Records {
				if oldest == "" || record.CreatedAt.Before(doc.Records[oldest].CreatedAt) {
					oldest = key
				}
			}
			delete(doc.Records, oldest)
			doc.dropLink(oldest)
		}
	}
	data, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o750); err != nil {
		return err
	}
	return atomicWriteFile(s.path, data)
}

// Get returns the record of this exact link, if it has one.
func (s *LinkedMoveStore) Get(ref DirectoryReference) (LinkedMoveRecord, bool, error) {
	if s == nil {
		return LinkedMoveRecord{}, false, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return LinkedMoveRecord{}, false, err
	}
	record, ok := doc.Records[linkedMoveKey(ref.WorkspaceID, ref.ID)]
	if !ok || !record.matches(ref) {
		return LinkedMoveRecord{}, false, nil
	}
	return record, true, nil
}

// Update changes this link's record in one write. fn sees the current record
// (zero and false when there is none, or it belonged to an earlier link) and
// returns the record to keep; returning keep=false drops it.
func (s *LinkedMoveStore) Update(ref DirectoryReference, fn func(record LinkedMoveRecord, found bool) (LinkedMoveRecord, bool, error)) (LinkedMoveRecord, error) {
	if s == nil {
		return LinkedMoveRecord{}, errors.New("move records are unavailable")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return LinkedMoveRecord{}, err
	}
	key := linkedMoveKey(ref.WorkspaceID, ref.ID)
	current, found := doc.Records[key]
	if found && !current.matches(ref) {
		current, found = LinkedMoveRecord{}, false
	}
	next, keep, err := fn(current, found)
	if err != nil {
		return LinkedMoveRecord{}, err
	}
	if keep {
		if !found || next.RootIdentity != current.RootIdentity {
			doc.dropLink(key)
		}
		// A review's examples and outcomes arrive with the write that
		// completes it, and go with the write that claims its Undo.
		switch {
		case !next.learned.empty() && next.Answer.MoveID != "" && (current.ID != next.ID || current.Answer.MoveID == ""):
			doc.editLearned(key, func(l *learnedFolder) { l.learn(next.ID, next.CreatedAt, next.learned) })
		case found && current.ID == next.ID && current.UndoClaimedAt == nil && next.UndoClaimedAt != nil:
			doc.editLearned(key, func(l *learnedFolder) { l.unlearn(next.ID) })
		}
		history := doc.Reviews[key]
		switch {
		case next.Review && !next.restored && next.Answer.MoveID != "" && (current.ID != next.ID || current.Answer.MoveID == ""):
			history.remember(next)
			if doc.Reviews == nil {
				doc.Reviews = map[string]downloadHistory{}
			}
			doc.Reviews[key] = history
		case current.Review && current.ID == next.ID && current.UndoClaimedAt == nil && next.UndoClaimedAt != nil && history.Moves > 0:
			history.Files = slices.DeleteFunc(history.Files, func(f reviewedFile) bool { return f.Move == next.ID })
			history.Moves--
			if history.Moves == 0 {
				delete(doc.Reviews, key)
			} else {
				doc.Reviews[key] = history
			}
		}
		doc.Records[key] = next
	} else {
		doc.dropLink(key)
		delete(doc.Records, key)
	}
	return next, s.save(doc)
}

// learned returns what this exact link learned, while its record still binds
// the same folder root.
func (s *LinkedMoveStore) learned(ref DirectoryReference, rootID string) (learnedFolder, error) {
	if s == nil {
		return learnedFolder{}, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return learnedFolder{}, err
	}
	key := linkedMoveKey(ref.WorkspaceID, ref.ID)
	if r := doc.Records[key]; !r.matches(ref) || r.RootIdentity != rootID {
		return learnedFolder{}, nil
	}
	return doc.Learned[key], nil
}

// changeLearned changes this link's learned list in one write: Forget, Forget
// all and the switch. Like an Inbox batch, it starts the link's record when
// there is none for this exact folder, dropping whatever an earlier one kept.
func (s *LinkedMoveStore) changeLearned(ref DirectoryReference, rootID string, fn func(*learnedFolder)) error {
	if s == nil {
		return errInboxStore
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return errInboxStore
	}
	key := linkedMoveKey(ref.WorkspaceID, ref.ID)
	if r := doc.Records[key]; !r.matches(ref) || r.RootIdentity != rootID {
		doc.dropLink(key)
		doc.Records[key] = newLinkedMoveRecord(&linkedMovePlan{ref: ref, rootID: rootID}, "")
	}
	doc.editLearned(key, fn)
	if s.save(doc) != nil {
		return errInboxStore
	}
	return nil
}

// Forget drops a link's record: the link was unlinked.
func (s *LinkedMoveStore) Forget(workspaceID, linkID string) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return err
	}
	key := linkedMoveKey(workspaceID, linkID)
	_, moved := doc.Records[key]
	_, helped := doc.Help[key]
	_, suggested := doc.Suggestions[key]
	if !moved && !helped && !suggested {
		return nil
	}
	delete(doc.Records, key)
	delete(doc.Help, key)
	delete(doc.Suggestions, key)
	doc.dropLink(key)
	return s.save(doc)
}

// ticketRecords are the records of moves that still have something to tell the
// ticket they came from.
func (s *LinkedMoveStore) ticketRecords() []LinkedMoveRecord {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return nil
	}
	var records []LinkedMoveRecord
	for _, record := range doc.Records {
		if record.ticketPending() {
			records = append(records, record)
		}
	}
	return records
}

// Lines returns the Undo lines of these links, newest first.
func (s *LinkedMoveStore) Lines(refs []DirectoryReference) []LinkedMoveLine {
	if s == nil || len(refs) == 0 {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return nil
	}
	var lines []LinkedMoveLine
	for _, ref := range refs {
		record, ok := doc.Records[linkedMoveKey(ref.WorkspaceID, ref.ID)]
		if !ok || !record.matches(ref) {
			continue
		}
		if line := record.Line(); line != nil {
			// A move into a second link is offered only while that exact link
			// is still listed; the record never reaches it otherwise.
			if record.Into != nil && !slices.ContainsFunc(refs, record.matchesInto) {
				line.Blocked = record.Into.Label + " is no longer linked, so this move can’t be undone here."
			}
			lines = append(lines, *line)
		}
	}
	for i := 1; i < len(lines); i++ {
		for j := i; j > 0 && lines[j].At.After(lines[j-1].At); j-- {
			lines[j], lines[j-1] = lines[j-1], lines[j]
		}
	}
	return lines
}
