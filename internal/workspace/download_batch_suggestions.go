package workspace

import (
	"context"
	"net/http"
	"os"
	"path"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/google/uuid"
)

// Unlike a Files draft, an Inbox turn is a single proposal. The page owns
// edits; the lead sees neither those edits nor any other draft. What the lead
// answered is kept here for half an hour under an id the page sends back with
// Confirm batch, so the tally compares the person's choices with the answer
// the server kept, never with the page's account of it.
type inboxTurn struct {
	lead       string
	input      FolderSuggestionInput
	targets    map[string]inboxDestination
	roots      map[string]inboxDestination
	rootID     string
	identities []string // the selected files' identities, in input order
}
type inboxSuggestion struct {
	Destination *inboxDestination `json:"destination,omitempty"`
	NewFolder   string            `json:"new_folder,omitempty"`
	Reason      string            `json:"reason,omitempty"`
}

// inboxShare is what an ask will send besides the files and destinations:
// exactly the lists the page shows before Ask lead, and sends back with it.
type inboxShare struct {
	Examples []FolderSuggestionExample `json:"examples"`
	Rules    []string                  `json:"rules"`
}

var errInboxShareStale = refuse(http.StatusConflict, "The earlier decisions or rules to send changed. Check the list again before asking.")

// buildInboxTurn reproduces the input an ask sends: the exact destination
// names shown at opt-in, the selected files, and what the folder learned that
// those names can carry. It sends nothing.
func (h *HTTPHandler) buildInboxTurn(ref DirectoryReference, root *os.Root, id string, req inboxRequest, sources []linkedMoveBodyItem) (*inboxTurn, error) {
	if len(req.Approved) == 0 || len(req.Approved) > placeFolderMax {
		return nil, errSuggestionStale
	}
	expiry, ok := linkedExpiry(req.Approved[0].Selection, time.Now())
	if !ok {
		return nil, errSuggestionStale
	}
	// Reproduce the exact names shown at opt-in, including subfolder witnesses.
	// Do not expand the send if a folder arrived between preview and Ask.
	destinations, err := h.inboxDestinations(ref, id, req.Scope, expiry)
	if err != nil || !slices.Equal(destinations, req.Approved) {
		return nil, errSuggestionStale
	}
	t := &inboxTurn{input: FolderSuggestionInput{Folders: []string{}}, targets: map[string]inboxDestination{}, roots: map[string]inboxDestination{}, rootID: id}
	for _, d := range destinations {
		if d.Folder == "" {
			if _, duplicate := t.roots[d.Label]; duplicate || strings.ContainsAny(d.Label, `/\`) || d.Label == "" || strings.IndexFunc(d.Label, unicode.IsControl) >= 0 {
				return nil, refuse(http.StatusConflict, "Use distinct, single folder names or choose one link.")
			}
			t.roots[d.Label] = d
			t.input.InboxRoots = append(t.input.InboxRoots, d.Label)
			if d.Into == ref.ID {
				continue
			}
		}
		label := d.Label
		if d.Folder != "" {
			label += "/" + d.Folder
		}
		t.targets[label] = d
		t.input.Folders = append(t.input.Folders, label)
	}
	listing, err := listContainedPage(ref.Path, "")
	if err != nil || listing.rootIdentity != id {
		return nil, errSuggestionStale
	}
	seen, _, _, err := h.linkedMoves.reviewSnapshot(ref, listing)
	if err != nil {
		return nil, errInboxStore
	}
	for _, src := range sources {
		file, ok := h.checkedInboxFile(ref, root, id, src)
		if !ok || seen[file.downloadID] {
			return nil, errSuggestionStale
		}
		t.input.Files = append(t.input.Files, FolderSuggestionFile{Name: file.name, Type: strings.ToLower(path.Ext(file.name))})
		t.identities = append(t.identities, file.downloadID)
	}
	label, err := h.inboxExamples(ref, id, req.Scope, t.targets)
	if err != nil {
		return nil, errSuggestionStale
	}
	rules, picks := h.learnedFor(ref, id, label)
	t.input = withLearned(t.input, rules, picks)
	return t, nil
}

// inboxExamples writes an example in an Inbox ask's labels ("Documents/Music"):
// a destination of one of the scope's links, still that exact folder, whose
// label the ask lists.
func (h *HTTPHandler) inboxExamples(ref DirectoryReference, id string, scope []string, targets map[string]inboxDestination) (func(folderExample) (string, bool), error) {
	type link struct {
		ref    DirectoryReference
		rootID string
	}
	links := map[string]link{}
	for _, dirID := range scope {
		if dirID == ref.ID {
			links[dirID] = link{ref, id}
			continue
		}
		place, err := h.choosePlace(ref, id, dirID)
		if err != nil || place == nil {
			return nil, errSuggestionStale
		}
		links[dirID] = link{place.ref, place.rootID}
	}
	return func(e folderExample) (string, bool) {
		if e.Into == nil {
			return "", true
		}
		l, ok := links[e.Into.LinkID]
		if !ok || !e.Into.is(l.ref, l.rootID) {
			return "", false
		}
		label := linkLabel(l.ref)
		if e.Folder != "" {
			label += "/" + e.Folder
		}
		_, ok = targets[label]
		return label, ok
	}, nil
}

func (t *inboxTurn) share() inboxShare {
	s := inboxShare{Examples: t.input.Examples, Rules: t.input.Rules}
	if s.Examples == nil {
		s.Examples = []FolderSuggestionExample{}
	}
	if s.Rules == nil {
		s.Rules = []string{}
	}
	return s
}

// prepareInboxTurn is the ask itself: the lists the page showed must be the
// lists the input carries, or nothing is sent.
func (h *HTTPHandler) prepareInboxTurn(ref DirectoryReference, root *os.Root, id string, req inboxRequest, sources []linkedMoveBodyItem) (*inboxTurn, error) {
	t, err := h.buildInboxTurn(ref, root, id, req, sources)
	if err != nil {
		return nil, err
	}
	if !slices.Equal(req.Examples, t.input.Examples) || !slices.Equal(req.Rules, t.input.Rules) {
		return nil, errInboxShareStale
	}
	ws, err := h.store.Get(ref.WorkspaceID)
	if err == nil && ws != nil {
		t.lead = ws.EntryAgentName()
	}
	if t.lead == "" || h.folderSuggester == nil {
		return nil, refuse(http.StatusServiceUnavailable, "No workspace lead is available. Choose destinations manually.")
	}
	return t, nil
}

func (h *HTTPHandler) askInboxLead(ctx context.Context, ref DirectoryReference, t *inboxTurn) (any, error) {
	ctx, cancel := context.WithTimeout(ctx, folderProposalTurnTimeout)
	defer cancel()
	answer, err := h.folderSuggester(ctx, ref.WorkspaceID, t.lead, t.input)
	if err != nil {
		return nil, refuse(http.StatusServiceUnavailable, suggestionNotice(answer, err))
	}
	// Never turn model text into an operation. Only a destination from the
	// approved set or a proposed new single leaf can leave this resolver.
	counts := map[string]int{}
	for _, file := range t.input.Files {
		counts[answer.Choices[file.Name]]++
	}
	suggestions := make([]inboxSuggestion, 0, len(t.input.Files))
	leads := make(map[string]inboxLead, len(t.input.Files))
	for i, file := range t.input.Files {
		name := answer.Choices[file.Name]
		s := inboxSuggestion{}
		if name == "" {
			s.Reason = answer.Reasons[""]
		} else if !strings.EqualFold(path.Base(name), "Trash") {
			if dest, ok := t.targets[name]; ok {
				s.Destination = &dest
			} else if counts[name] >= 2 {
				prefix, leaf, found := strings.Cut(name, "/")
				if parent, ok := t.roots[prefix]; found && ok && validInboxLeaf(leaf) {
					s.Destination = &parent
					s.NewFolder = leaf
				}
			}
			if s.Destination != nil {
				s.Reason = answer.Reasons[name]
			}
		}
		suggestions = append(suggestions, s)
		// What the person is shown is the lead's answer for this file.
		lead := inboxLead{}
		if s.Destination != nil {
			lead = inboxLead{into: s.Destination.Into, folder: s.Destination.Folder, newFolder: s.NewFolder}
		}
		leads[t.identities[i]] = lead
	}
	answerID := h.inboxAnswers.keep(ref, t.rootID, leads)
	return map[string]any{"lead": t.lead, "suggestions": suggestions, "answer_id": answerID}, nil
}
func validInboxLeaf(name string) bool {
	clean, err := ContainedRelativePath(name)
	return err == nil && clean == name && len(name) <= 255 && !strings.ContainsAny(name, `/\`) && strings.IndexFunc(name, unicode.IsControl) < 0
}

// --- The lead's answers, kept for Confirm batch ----------------------------

// inboxLead is the lead's answer for one file as the person was shown it: an
// approved destination (link and folder), a new folder under an approved root,
// or nothing (the zero value: decide later).
type inboxLead struct{ into, folder, newFolder string }

// tally says how one confirmed choice compares with the lead's answer, for a
// choice that is applied: kept, changed, left in place, or "" when it does
// not count (the lead suggested nothing and the file stayed).
func (l inboxLead) tally(c inboxChoice) string {
	suggested := l.into != ""
	switch c.Decision {
	case "move":
		same := suggested && c.Into == l.into && c.Create == (l.newFolder != "") &&
			(c.Create && c.NewFolder == l.newFolder || !c.Create && c.Folder == l.folder)
		if same {
			return outcomeKept
		}
		return outcomeChanged
	case "trash":
		return outcomeChanged
	case "keep":
		if suggested {
			return outcomeLeft
		}
	}
	return ""
}

type inboxAnswer struct {
	workspaceID, linkID, rootID string
	expires                     time.Time
	leads                       map[string]inboxLead // by file identity
}

// inboxAnswers holds the lead's Inbox answers for folderProposalTTL. They are
// in memory only: after a restart a confirm is a manual review.
type inboxAnswers struct {
	mu   sync.Mutex
	byID map[string]inboxAnswer
}

func (a *inboxAnswers) keep(ref DirectoryReference, rootID string, leads map[string]inboxLead) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := time.Now()
	if a.byID == nil {
		a.byID = map[string]inboxAnswer{}
	}
	for id, old := range a.byID {
		if now.After(old.expires) {
			delete(a.byID, id)
		}
	}
	id := uuid.NewString()
	a.byID[id] = inboxAnswer{workspaceID: ref.WorkspaceID, linkID: ref.ID, rootID: rootID, expires: now.Add(folderProposalTTL), leads: leads}
	return id
}

// take returns and forgets the answer an Inbox confirm names, when it is this
// exact link's and has not expired. Each answer is compared once.
func (a *inboxAnswers) take(id string, ref DirectoryReference, rootID string) map[string]inboxLead {
	if id == "" {
		return nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	answer, ok := a.byID[id]
	if !ok || answer.workspaceID != ref.WorkspaceID || answer.linkID != ref.ID {
		return nil
	}
	delete(a.byID, id)
	if time.Now().After(answer.expires) || answer.rootID != rootID {
		return nil
	}
	return answer.leads
}
