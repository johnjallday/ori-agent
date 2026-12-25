package workspace

import (
	"net/http"
	"slices"
	"time"
)

// Inbox batches are independent of Files' one replaceable move and Filing's
// scan history. Only the projection below leaves the private move document.
type inboxBatch struct {
	ManagerID    string `json:",omitempty"`
	ID           string
	At           time.Time
	Confirmation string
	Entries      []inboxEntry
}

type inboxEntry struct {
	Name, Action, Result, Message string
	Identity                      string
	Version                       SourceVersion
	// Destination is the exact linked root plus an optional contained folder.
	// Trash instead has only RootID and the actual, possibly disambiguated Leaf.
	Into                          *LinkedMoveInto
	RootID, Folder, Witness, Leaf string
	Created                       bool
	Undo                          string
	// Asked says the lead had answered for this file in the answer the server
	// kept; Tally is how the applied choice compares with it ("" uncounted).
	Asked bool   `json:",omitempty"`
	Tally string `json:",omitempty"`
}

// example is what an applied Move or Keep here teaches: the file's name and
// type, and where it went. Trash teaches nothing.
func (e inboxEntry) example() (folderExample, bool) {
	if e.Result != "moved" && e.Result != "kept" {
		return folderExample{}, false
	}
	x := folderExample{Name: e.Name, Type: fileType(e.Name), Answered: e.Asked, Changed: e.Tally == outcomeChanged || e.Tally == outcomeLeft}
	if e.Result == "moved" {
		if e.Into == nil {
			return folderExample{}, false
		}
		into := *e.Into
		x.Into, x.Folder = &into, e.Folder
	}
	return x, true
}

// learnedFrom is what a batch adds with this write: the entries applied since
// old was saved.
func (b inboxBatch) learnedFrom(old inboxBatch) *learnedMove {
	add := &learnedMove{}
	for i, e := range b.Entries {
		if !e.applied() || i < len(old.Entries) && old.Entries[i].applied() {
			continue
		}
		if e.Tally != "" {
			add.outcomes = append(add.outcomes, e.Tally)
		}
		if x, ok := e.example(); ok {
			add.examples = append(add.examples, x)
		}
	}
	return add
}

type inboxOutcome struct {
	Name        string `json:"name"`
	Result      string `json:"result"`
	Destination string `json:"destination,omitempty"`
	Message     string `json:"message,omitempty"`
	Undo        string `json:"undo,omitempty"`
}
type inboxReceipt struct {
	ID       string         `json:"id"`
	At       time.Time      `json:"at"`
	Outcomes []inboxOutcome `json:"outcomes"`
	CanUndo  bool           `json:"can_undo"`
	// Offer is a rule this batch offered, on the confirm that applied it only.
	Offer *ruleOffer `json:"offer,omitempty"`
}

func (e inboxEntry) applied() bool {
	return e.Result == "moved" || e.Result == "kept" || e.Result == "trashed"
}
func (b inboxBatch) receipt() inboxReceipt {
	r := inboxReceipt{ID: b.ID, At: b.At}
	for _, e := range b.Entries {
		o := inboxOutcome{Name: e.Name, Result: e.Result, Message: e.Message, Undo: e.Undo}
		if e.Into != nil {
			o.Destination = e.Into.Label
			if e.Folder != "" {
				o.Destination += " / " + e.Folder
			}
		}
		if e.Action == "trash" {
			o.Destination = "Trash"
			if e.Leaf != "" {
				o.Destination += " / " + e.Leaf
			}
		}
		if e.Result == "unconfirmed" {
			o.Message = "Interrupted. Check both locations before taking further action."
		}
		if (e.applied() || e.Created) && e.Undo == "" {
			r.CanUndo = true
		}
		r.Outcomes = append(r.Outcomes, o)
	}
	return r
}

var errInboxStore = refuse(http.StatusServiceUnavailable, "The batch could not be recorded. Check History and both folders before trying again.")

func (s *LinkedMoveStore) inboxHistory(ref DirectoryReference, rootID string) ([]inboxBatch, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return nil, errInboxStore
	}
	key := linkedMoveKey(ref.WorkspaceID, ref.ID)
	if r := doc.Records[key]; !r.matches(ref) || r.RootIdentity != rootID {
		return nil, nil
	}
	return doc.Inbox[key], nil
}

// Save intent before every rename and the observed outcome before continuing.
// A crash between them leaves an explicit unconfirmed item, never a retry.
// Keep and its Undo change the shared Downloads projection in this same write.
func (s *LinkedMoveStore) saveInbox(ref DirectoryReference, rootID string, b inboxBatch) error {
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
	if doc.Inbox == nil {
		doc.Inbox = map[string][]inboxBatch{}
	}
	batches := doc.Inbox[key]
	index := slices.IndexFunc(batches, func(old inboxBatch) bool { return old.ID == b.ID })
	var old inboxBatch
	if index < 0 {
		batches = append([]inboxBatch{b}, batches...)
		batches = batches[:min(len(batches), 8)]
	} else {
		old = batches[index]
		batches[index] = b
	}
	doc.Inbox[key] = batches
	history := doc.Reviews[key]
	active := func(batch inboxBatch) bool {
		return slices.ContainsFunc(batch.Entries, func(e inboxEntry) bool { return e.applied() && e.Undo != "back" })
	}
	if active(old) != active(b) {
		if active(b) {
			history.Moves++
		} else if history.Moves > 0 {
			history.Moves--
		}
	}
	for i, e := range b.Entries {
		if !e.applied() || i < len(old.Entries) && e.Result == old.Entries[i].Result && e.Undo == old.Entries[i].Undo {
			continue
		}
		history.Files = slices.DeleteFunc(history.Files, func(f reviewedFile) bool { return f.Identity == e.Identity && (e.Undo == "" || f.Move == b.ID) })
		if e.Result == "kept" && e.Undo == "" {
			history.Files = append(history.Files, reviewedFile{Identity: e.Identity, Move: b.ID})
		}
	}
	if extra := len(history.Files) - maxReviewedFiles; extra > 0 {
		history.Files = history.Files[extra:]
	}
	if doc.Reviews == nil {
		doc.Reviews = map[string]downloadHistory{}
	}
	doc.Reviews[key] = history
	// Examples and outcomes arrive with the write that records each applied
	// entry. An Undo of the batch takes back all it added, in its first write.
	doc.editLearned(key, func(l *learnedFolder) {
		if slices.ContainsFunc(b.Entries, func(e inboxEntry) bool { return e.Undo != "" }) {
			l.unlearn(b.ID)
		} else {
			l.learn(b.ID, b.At, b.learnedFrom(old))
		}
	})
	if s.save(doc) != nil {
		return errInboxStore
	}
	return nil
}
