package workspace

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/filewords"
	"github.com/johnjallday/ori-agent/internal/sensitive"
)

// Suggest folders learns from the moves the person confirms in their own
// Downloads (suggest-folders-learns). Each applied Files review or Inbox batch
// leaves examples (a file's name and type and where the person put it) and,
// where the lead had answered, one outcome per file for the tally. Both live
// in the link's private move document next to the Inbox's batches, under the
// same key and with the same lifetime: a link that was removed or now points
// at another folder loses them. An example is a hint for the lead and never
// proof of anything at Move.
//
// A destination is kept as the exact link it went into (LinkedMoveInto: link,
// path, creation and root identity) and the folder inside it. Each ask writes
// it in its own folder labels, and sends it only when that label is one the
// ask already lists, so an example never adds a folder name, link name or path
// to a request.

const (
	maxStoredExamples     = 200
	maxSentExamples       = 40
	maxSuggestionOutcomes = 120
	tallyWindow           = 30
	tallyMinimum          = 5
	// FolderSuggestionInputMax is the largest input a suggestion turn sends.
	FolderSuggestionInputMax = 64 << 10
)

// Tally outcomes: the lead named a folder and the file went there, the file
// went somewhere else (or moved although the lead said leave it), or the lead
// named a folder and the file was not moved.
const (
	outcomeKept    = "kept"
	outcomeChanged = "changed"
	outcomeLeft    = "left"
)

// FolderSuggestionExample is one earlier decision as an ask sends it: Folder
// is written in that ask's own folder labels, "" for a file the person kept
// where it was, and Changed says the person overrode the lead.
type FolderSuggestionExample struct {
	Name    string `json:"name"`
	Type    string `json:"type"`
	Folder  string `json:"folder"`
	Changed bool   `json:"changed"`
}

// learnedFolder is what one link has learned. Examples and outcomes are kept
// oldest first. Off is the person's "Learn from my moves in this folder"
// switched off: nothing is recorded or sent from examples while it is.
type learnedFolder struct {
	Off      bool                `json:"off,omitempty"`
	Examples []folderExample     `json:"examples,omitempty"`
	Outcomes []suggestionOutcome `json:"outcomes,omitempty"`
}

// folderExample is one remembered decision. Into is nil for a file kept in
// Downloads; otherwise Folder is the folder inside that link ("" its top).
type folderExample struct {
	ID       string          `json:"id"`
	Name     string          `json:"name"`
	Type     string          `json:"type"`
	Into     *LinkedMoveInto `json:"into,omitempty"`
	Folder   string          `json:"folder,omitempty"`
	Answered bool            `json:"answered,omitempty"`
	Changed  bool            `json:"changed,omitempty"`
	Move     string          `json:"move"`
	At       time.Time       `json:"at"`
}

// suggestionOutcome is one file's outcome for the tally. No names.
type suggestionOutcome struct {
	Result string    `json:"result"`
	Move   string    `json:"move"`
	At     time.Time `json:"at"`
}

// learnedMove is what one applied move adds, collected for the one write that
// records the move.
type learnedMove struct {
	examples []folderExample
	outcomes []string
}

func (m *learnedMove) empty() bool { return m == nil || len(m.examples) == 0 && len(m.outcomes) == 0 }

// is says the destination is still this exact link and folder root.
func (in *LinkedMoveInto) is(ref DirectoryReference, rootID string) bool {
	return in != nil && in.LinkID == ref.ID && in.LinkPath == ref.Path && in.LinkCreated == ref.CreatedAt.UnixNano() && in.RootIdentity == rootID
}

func intoLink(ref DirectoryReference, rootID string) *LinkedMoveInto {
	return &LinkedMoveInto{LinkID: ref.ID, LinkPath: ref.Path, LinkCreated: ref.CreatedAt.UnixNano(), RootIdentity: rootID, Label: linkLabel(ref)}
}

// learnableName says a file's name may be remembered and sent: printable, and
// nothing that looks like a secret.
func learnableName(name string) bool {
	return name != "" && utf8.ValidString(name) && strings.IndexFunc(name, unicode.IsControl) < 0 && !sensitive.ContainsSecretLikeText(name)
}

func fileType(name string) string { return strings.ToLower(path.Ext(name)) }

// learn adds one applied move's outcomes and, while learning is on, its
// examples, each list capped by dropping the oldest.
func (l *learnedFolder) learn(move string, at time.Time, add *learnedMove) {
	if add.empty() {
		return
	}
	for _, result := range add.outcomes {
		l.Outcomes = append(l.Outcomes, suggestionOutcome{Result: result, Move: move, At: at})
	}
	if extra := len(l.Outcomes) - maxSuggestionOutcomes; extra > 0 {
		l.Outcomes = slices.Clone(l.Outcomes[extra:])
	}
	if l.Off {
		return
	}
	for _, e := range add.examples {
		if !learnableName(e.Name) {
			continue
		}
		e.ID, e.Move, e.At = uuid.NewString(), move, at
		l.Examples = append(l.Examples, e)
	}
	if extra := len(l.Examples) - maxStoredExamples; extra > 0 {
		l.Examples = slices.Clone(l.Examples[extra:])
	}
}

// unlearn removes everything one move added: its Undo was claimed.
func (l *learnedFolder) unlearn(move string) {
	l.Examples = slices.DeleteFunc(l.Examples, func(e folderExample) bool { return e.Move == move })
	l.Outcomes = slices.DeleteFunc(l.Outcomes, func(o suggestionOutcome) bool { return o.Move == move })
}

func (l learnedFolder) empty() bool {
	return !l.Off && len(l.Examples) == 0 && len(l.Outcomes) == 0
}

// reviewLearned compares, once per file, a Files review's outcomes on disk
// with the lead's answer the proposal kept. A moved file is an example; a file
// left in place is not. A file whose move failed or was refused counts for
// nothing: the person chose a folder, and the outcome says nothing about the
// lead. into is the link the folders are in and base the folder inside it.
func reviewLearned(items []reviewedDownload, outcomes []LinkedMoveOutcome, into *LinkedMoveInto, base string) *learnedMove {
	results := make(map[string]string, len(outcomes))
	for _, o := range outcomes {
		results[o.Path] = o.Result
	}
	add := &learnedMove{}
	for _, item := range items {
		chosen, moved := item.Folder.Name, results[item.Path] == "moved"
		switch {
		case chosen != "" && moved:
			name := path.Base(item.Path)
			e := folderExample{Name: name, Type: fileType(name), Into: into, Folder: path.Join(base, chosen), Answered: item.lead != nil}
			if item.lead != nil {
				result := outcomeKept
				if *item.lead != chosen {
					result, e.Changed = outcomeChanged, true
				}
				add.outcomes = append(add.outcomes, result)
			}
			add.examples = append(add.examples, e)
		case chosen == "" && item.lead != nil && *item.lead != "":
			add.outcomes = append(add.outcomes, outcomeLeft)
		}
	}
	return add
}

// learnedPick is an example an ask may send, with its date so the oldest can
// be dropped to fit the input limit.
type learnedPick struct {
	example FolderSuggestionExample
	at      time.Time
	id      string
}

// sendable picks the examples an ask may carry, written by label in the ask's
// own folder labels: none while learning is off, changed ones first, then
// newest first, each kind of file once per destination, at most 40.
func (l learnedFolder) sendable(label func(folderExample) (string, bool)) []learnedPick {
	if l.Off || len(l.Examples) == 0 {
		return nil
	}
	order := slices.Clone(l.Examples)
	slices.Reverse(order) // newest first
	slices.SortStableFunc(order, func(a, b folderExample) int {
		switch {
		case a.Changed == b.Changed:
			return 0
		case a.Changed:
			return -1
		}
		return 1
	})
	seen := map[string]bool{}
	var out []learnedPick
	for _, e := range order {
		folder, ok := label(e)
		if !ok || !learnableName(e.Name) {
			continue
		}
		key := exampleKind(e.Name) + "\x00" + e.Type + "\x00" + folder
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, learnedPick{FolderSuggestionExample{Name: e.Name, Type: e.Type, Folder: folder, Changed: e.Changed}, e.At, e.ID})
		if len(out) == maxSentExamples {
			break
		}
	}
	return out
}

// exampleKind is what two names of the same kind share: their leading words
// ("screenshot" for every dated screenshot), or the whole name when it has
// none.
func exampleKind(name string) string {
	if words := filewords.Leading(filewords.Words(name)); len(words) > 0 {
		return strings.Join(words, " ")
	}
	return strings.ToLower(name)
}

// withLearned adds the workspace's approved rules and the picked examples to
// an input. With neither, the input is exactly what it was. Examples are
// dropped oldest first until the whole input fits the limit; a selected
// file, a folder or a rule is never dropped.
func withLearned(input FolderSuggestionInput, rules []string, picks []learnedPick) FolderSuggestionInput {
	input.Rules, input.Examples = nil, nil
	if len(rules) > 0 {
		input.Rules = slices.Clone(rules)
	}
	picks = slices.Clone(picks)
	for {
		input.Examples = nil
		for _, p := range picks {
			input.Examples = append(input.Examples, p.example)
		}
		data, err := json.Marshal(input)
		if err == nil && len(data) <= FolderSuggestionInputMax || len(picks) == 0 {
			return input
		}
		oldest := 0
		for i, p := range picks {
			if p.at.Before(picks[oldest].at) {
				oldest = i
			}
		}
		picks = slices.Delete(picks, oldest, oldest+1)
	}
}

// learnedFor reads what an ask on ref adds: every approved rule of the
// workspace, and the examples label can write. A read that fails adds
// nothing: the ask then sends only what it sent before.
func (h *HTTPHandler) learnedFor(ref DirectoryReference, rootID string, label func(folderExample) (string, bool)) ([]string, []learnedPick) {
	var rules []string
	if h.folderResolver != nil {
		if approved, err := NewMemoryStore(h.folderResolver).ApprovedRules(ref.WorkspaceID); err == nil {
			rules = approved
		}
	}
	learned, err := h.linkedMoves.learned(ref, rootID)
	if err != nil {
		return rules, nil
	}
	return rules, learned.sendable(label)
}

// sharedText says what an ask sends besides the files and folders: "Also
// sent: 12 earlier decisions from this folder and 3 rules." or "".
func sharedText(examples, rules int) string {
	var parts []string
	if examples > 0 {
		parts = append(parts, countWords(examples, "earlier decision", "earlier decisions")+" from this folder")
	}
	if rules > 0 {
		parts = append(parts, countWords(rules, "rule", "rules"))
	}
	if len(parts) == 0 {
		return ""
	}
	return "Also sent: " + strings.Join(parts, " and ") + "."
}

func countWords(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}

// destination is where an example went, as people read it:
// "Documents / Travel / Receipts", or "Kept in Downloads".
func (e folderExample) destination() string {
	if e.Into == nil {
		return "Kept in Downloads"
	}
	parts := []string{e.Into.Label}
	if e.Folder != "" {
		parts = append(parts, strings.Split(e.Folder, "/")...)
	}
	return strings.Join(parts, " / ")
}

// --- What the folder shows ------------------------------------------------

// learnedView is the Learned in Downloads list as the page reads it: the
// tally, the approved rules (read only here), and the examples newest first.
// Names and display labels only, never a path.
type learnedView struct {
	On       bool         `json:"on"`
	Tally    learnedTally `json:"tally"`
	Rules    []string     `json:"rules"`
	Examples []learnedRow `json:"examples"`
}

type learnedRow struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Destination string    `json:"destination"`
	At          time.Time `json:"at"`
	Changed     bool      `json:"changed,omitempty"`
}

func (h *HTTPHandler) learnedView(ref DirectoryReference, rootID string) (learnedView, error) {
	l, err := h.linkedMoves.learned(ref, rootID)
	if err != nil {
		return learnedView{}, errInboxStore
	}
	v := learnedView{On: !l.Off, Tally: l.tally(), Rules: []string{}, Examples: []learnedRow{}}
	if h.folderResolver != nil {
		if rules, err := NewMemoryStore(h.folderResolver).ApprovedRules(ref.WorkspaceID); err == nil && rules != nil {
			v.Rules = rules
		}
	}
	for i := len(l.Examples) - 1; i >= 0; i-- {
		e := l.Examples[i]
		v.Examples = append(v.Examples, learnedRow{ID: e.ID, Name: e.Name, Destination: e.destination(), At: e.At, Changed: e.Changed})
	}
	return v, nil
}

// changeLearned is Forget, Forget all and the switch. Forget never undoes a
// move; the switch leaves rules alone. Each answers with the list as it now is.
func (h *HTTPHandler) changeLearned(ref DirectoryReference, rootID string, req inboxRequest) (learnedView, error) {
	var edit func(*learnedFolder)
	switch {
	case req.Action == "forget" && req.Example != "":
		edit = func(l *learnedFolder) {
			l.Examples = slices.DeleteFunc(l.Examples, func(e folderExample) bool { return e.ID == req.Example })
		}
	case req.Action == "forget-all":
		edit = func(l *learnedFolder) { l.Examples = nil }
	case req.Action == "learning" && req.On != nil:
		on := *req.On
		edit = func(l *learnedFolder) { l.Off = !on }
	default:
		return learnedView{}, refuse(http.StatusBadRequest, "Choose what to forget, or switch learning on or off.")
	}
	if err := h.linkedMoves.changeLearned(ref, rootID, edit); err != nil {
		return learnedView{}, err
	}
	return h.learnedView(ref, rootID)
}

// stillSendable keeps the picks an ask may still send: none once learning was
// switched off, and none the person forgot since the first ask.
func (l learnedFolder) stillSendable(picks []learnedPick) []learnedPick {
	if l.Off {
		return nil
	}
	kept := make(map[string]bool, len(l.Examples))
	for _, e := range l.Examples {
		kept[e.ID] = true
	}
	return slices.DeleteFunc(slices.Clone(picks), func(p learnedPick) bool { return !kept[p.id] })
}

// --- Rule offers ----------------------------------------------------------

// ruleOffer is a rule offered where a move finished, waiting in the
// workspace's suggested rules until the person saves, edits or dismisses it.
type ruleOffer struct {
	ID     string `json:"id"`
	Text   string `json:"text"`
	Reason string `json:"reason"`
}

const (
	replyOfferReason      = "You replied this to a folder proposal, then moved files from it."
	correctionOfferReason = "You changed the lead's answer to this destination twice for names like these."
)

// offerRule offers, at most once per move, what the move taught as a rule:
// the person's own reply when the move came from a proposal they replied to
// (Files), else a correction they made twice. It enters the workspace's
// suggested-rules queue, whose limits and duplicate and dismissed checks
// decide; nothing is offered while learning is off, or when the workspace
// already holds as many rules as it can. No model words or decides it, and
// an offer changes no suggestion until the person accepts it.
func (h *HTTPHandler) offerRule(ref DirectoryReference, rootID, move, reply string) *ruleOffer {
	if h.folderResolver == nil || move == "" {
		return nil
	}
	learned, err := h.linkedMoves.learned(ref, rootID)
	if err != nil || learned.Off {
		return nil
	}
	memory := NewMemoryStore(h.folderResolver)
	if view, err := memory.RuleView(ref.WorkspaceID); err != nil || view.Approved >= MaxWorkspaceRules {
		return nil
	}
	var drafts []RuleDraft
	if reply = strings.TrimSpace(reply); reply != "" {
		drafts = append(drafts, RuleDraft{Text: reply, Reason: replyOfferReason})
	}
	if text, ok := learned.correctionRule(move); ok {
		drafts = append(drafts, RuleDraft{Text: text, Reason: correctionOfferReason})
	}
	for _, d := range drafts {
		if p, err := memory.ProposeRule(ref.WorkspaceID, ProposalFromFolderSuggestions, move, d); err == nil {
			return &ruleOffer{ID: p.ID, Text: p.Text, Reason: p.Reason}
		}
	}
	return nil
}

// correctionRule finds a changed example of this move and another changed
// example, from this move or an earlier one, with the same destination and
// names that begin with the same words, and words the rule for them.
func (l learnedFolder) correctionRule(move string) (string, bool) {
	for _, e := range l.Examples {
		if e.Move != move || !e.Changed {
			continue
		}
		for _, o := range l.Examples {
			if o.ID == e.ID || !o.Changed || !sameDestination(e, o) {
				continue
			}
			words := filewords.Shared(filewords.Words(e.Name), filewords.Words(o.Name))
			if words == nil {
				continue
			}
			start := strings.Join(words, " ")
			if e.Into == nil {
				return fmt.Sprintf("Leave files whose names start with “%s” in Downloads.", start), true
			}
			return fmt.Sprintf("Put files whose names start with “%s” in “%s”.", start, e.destination()), true
		}
	}
	return "", false
}

func sameDestination(a, b folderExample) bool {
	if a.Into == nil || b.Into == nil {
		return a.Into == nil && b.Into == nil
	}
	return a.Into.LinkID == b.Into.LinkID && a.Into.LinkCreated == b.Into.LinkCreated &&
		a.Into.RootIdentity == b.Into.RootIdentity && a.Folder == b.Folder
}

// --- The tally ------------------------------------------------------------

// learnedTally is the tally as the folder shows it: one line, and a quieter
// second line once there is an earlier window to compare with.
type learnedTally struct {
	Line   string `json:"line,omitempty"`
	Before string `json:"before,omitempty"`
}

func (l learnedFolder) tally() learnedTally {
	n := len(l.Outcomes)
	if n < tallyMinimum {
		return learnedTally{}
	}
	latest := l.Outcomes[max(0, n-tallyWindow):]
	count := func(outcomes []suggestionOutcome, result string) int {
		c := 0
		for _, o := range outcomes {
			if o.Result == result {
				c++
			}
		}
		return c
	}
	t := learnedTally{Line: fmt.Sprintf("Last %d suggestions: %d kept, %d changed, %d left in place.",
		len(latest), count(latest, outcomeKept), count(latest, outcomeChanged), count(latest, outcomeLeft))}
	if n >= 2*tallyWindow {
		before := l.Outcomes[n-2*tallyWindow : n-tallyWindow]
		t.Before = fmt.Sprintf("Before that: %d of %d kept.", count(before, outcomeKept), tallyWindow)
	}
	return t
}
