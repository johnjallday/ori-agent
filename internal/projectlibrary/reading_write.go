package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ErrReadingChanged means what the owner acted on is no longer there: another
// suggestion replaced it, or the branch is not left out any more.
var ErrReadingChanged = errors.New("the reading changed; review it again")

// readingWriteAttempts: a scan or another edit may move the document's revision
// between the read and the fenced write, so the whole decision runs again on
// the fresh document.
const readingWriteAttempts = 3

func readingDigest(parts ...any) string {
	encoded, _ := json.Marshal(parts) // Plain strings and bounded slices only.
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}

// mutateReading is one fenced, replayable change of one fed folder's reading.
// change gets the document and the folder's reading (created when there is
// none) and returns the operation's consequence ID.
func (s *Store) mutateReading(scope Scope, rootID string, op operation,
	policy func(*workspace.AssistantProgramState, *workspace.Workspace) bool,
	change func(doc *Document, reading *FolderReading, at time.Time) (string, error)) (bool, error) {
	if rootID == "" || !validText(rootID, 160) || op.key == "" || !validText(op.key, 160) {
		return false, ErrConflict
	}
	for attempt := 1; ; attempt++ {
		doc, err := s.Read(scope)
		if err != nil {
			return false, err
		}
		_, replay, err := s.mutateWithHomePolicy(scope, doc.Revision, op, policy, func(current *Document) (string, error) {
			known := false
			for _, root := range current.Roots {
				known = known || root.ID == rootID
			}
			if !known {
				return "", ErrReadingChanged
			}
			reading := current.reading(rootID)
			if reading == nil {
				current.Readings = append(current.Readings, FolderReading{SchemaVersion: readingSchemaVersion, RootID: rootID})
				reading = &current.Readings[len(current.Readings)-1]
			}
			consequence, err := change(current, reading, s.now().UTC())
			if err != nil {
				return "", err
			}
			reading.Revision++
			return consequence, nil
		})
		if errors.Is(err, ErrConflict) && attempt < readingWriteAttempts && !s.operationRecorded(scope, op.key) {
			continue
		}
		return replay, err
	}
}

// operationRecorded reports whether a key was already used, so a key conflict
// is not retried as if it were a moved revision.
func (s *Store) operationRecorded(scope Scope, key string) bool {
	doc, err := s.Read(scope)
	if err != nil {
		return true
	}
	for _, prior := range doc.Operations {
		if prior.Key == key {
			return true
		}
	}
	return false
}

// suggestionAuthor is the agent a suggestion is saved under.
type suggestionAuthor struct {
	instanceID, name, scanID string
}

// saveReadingSuggestion replaces the folder's waiting suggestion. Rulings the
// owner's choices cover, and rulings that change nothing, are dropped; with
// none left nothing is saved and ErrNothingToSuggest is returned.
func (s *Store) saveReadingSuggestion(scope Scope, rootID string, author suggestionAuthor, rulings []SuggestedRuling,
	key string, policy func(*workspace.AssistantProgramState, *workspace.Workspace) bool) (ReadingSuggestion, int, error) {
	if len(rulings) == 0 || len(rulings) > maxSuggestedRulings {
		return ReadingSuggestion{}, 0, ErrConflict
	}
	var saved ReadingSuggestion
	dropped := 0
	digest := readingDigest("suggest", rootID, author.instanceID, author.scanID, rulings)
	replay, err := s.mutateReading(scope, rootID, operation{key: key, action: "reading_suggest", digest: digest}, policy,
		func(doc *Document, reading *FolderReading, at time.Time) (string, error) {
			kept := make([]SuggestedRuling, 0, len(rulings))
			dropped = 0
			for _, ruling := range rulings {
				if reading.chosen(ruling.Branch) || reading.already(ruling) {
					dropped++
					continue
				}
				ruling.Fingerprint = doc.branchFingerprint(rootID, ruling.Branch)
				kept = append(kept, ruling)
			}
			if len(kept) == 0 {
				return "", ErrNothingToSuggest
			}
			saved = ReadingSuggestion{ID: newID(), AgentInstanceID: author.instanceID, AgentName: author.name,
				ScanID: author.scanID, CreatedAt: at, Rulings: kept}
			reading.Suggestion = &saved
			return saved.ID, nil
		})
	if err != nil {
		return ReadingSuggestion{}, dropped, err
	}
	if replay {
		doc, err := s.Read(scope)
		if err != nil {
			return ReadingSuggestion{}, 0, err
		}
		for _, op := range doc.Operations {
			if op.Key != key {
				continue
			}
			if reading := doc.reading(rootID); reading != nil && reading.Suggestion != nil && reading.Suggestion.ID == op.ConsequenceID {
				return *reading.Suggestion, len(rulings) - len(reading.Suggestion.Rulings), nil
			}
		}
		return ReadingSuggestion{}, 0, ErrReadingChanged
	}
	return saved, dropped, nil
}

// ErrNothingToSuggest: every ruling was already confirmed or is one the owner
// decided against.
var ErrNothingToSuggest = errors.New("the suggestion changes nothing the owner has not already decided")

// chosen reports an owner's choice for exactly this branch.
func (r *FolderReading) chosen(branch string) bool {
	return slices.ContainsFunc(r.Pins, func(pin ReadingPin) bool { return pin.Branch == branch })
}

// already reports a confirmed ruling that says the same.
func (r *FolderReading) already(suggested SuggestedRuling) bool {
	return slices.ContainsFunc(r.Rulings, func(ruling Ruling) bool {
		return ruling.Branch == suggested.Branch && ruling.Verdict == suggested.Verdict &&
			ruling.GroupLevel == suggested.GroupLevel && ruling.Reason == suggested.Reason
	})
}

func (r *FolderReading) pin(branch, kind string, at time.Time) error {
	for i := range r.Pins {
		if r.Pins[i].Branch == branch {
			r.Pins[i].Kind, r.Pins[i].At = kind, at
			return nil
		}
	}
	if len(r.Pins) >= maxReadingPins {
		return ErrLimit
	}
	r.Pins = append(r.Pins, ReadingPin{Branch: branch, Kind: kind, At: at})
	return nil
}

// ConfirmReading applies the owner's ticked rulings of one waiting suggestion.
// ticked holds their branch IDs. An unticked ruling is recorded as the owner's
// choice: unticking "left out" keeps the branch whatever a later suggestion
// says above it. A ruling whose branch changed in the listing since the
// suggestion is neither applied nor recorded; it is counted as out of date.
func (s *Store) ConfirmReading(scope Scope, rootID, suggestionID string, ticked []string, key string) (ReadingConfirmation, bool, error) {
	if suggestionID == "" {
		return ReadingConfirmation{}, false, ErrConflict
	}
	return s.SaveReview(scope, rootID, ReviewDecision{SuggestionID: suggestionID, Ticked: ticked}, key)
}

// ReviewDecision is what the owner saved from one linked folder's review.
type ReviewDecision struct {
	// SuggestionID is the waiting suggestion reviewed, "" when the review held
	// only what Ori found.
	SuggestionID string
	// Ticked are the branch IDs of the suggested rulings whose pictures were
	// ticked.
	Ticked []string
	// LooseDigest names the loose candidates the review drew: saving marks them read.
	LooseDigest string
	// Pairs are the owner's choices for the older versions the review drew,
	// and PairsTicked the tick of their picture. Unticked, every pair is kept
	// whole, as an unticked left-out branch is.
	Pairs       []PairChoice
	PairsTicked bool
}

// PairChoice is the owner's choice for one pair: Keep is the ID of the folder
// that stays, the others leaving the list, or "" to keep every folder.
type PairChoice struct {
	ID   string `json:"id"`
	Keep string `json:"keep"`
}

// ErrReadingFull refuses a save that would record more rulings than one
// linked folder holds.
var ErrReadingFull = fmt.Errorf("%w: this linked folder already records %d folders left out or kept, the most it can", ErrLimit, maxReadingRulings)

// SaveReview saves one linked folder's review: the ticked rulings as
// ConfirmReading does, and the loose candidates the owner saw as read, each kept by
// the owner's choice so no later read asks about them again. When the listing
// changed under the loose candidates since they were drawn, none is marked.
func (s *Store) SaveReview(scope Scope, rootID string, decision ReviewDecision, key string) (ReadingConfirmation, bool, error) {
	suggestionID := decision.SuggestionID
	if !validText(suggestionID, 160) || len(decision.Ticked) > maxSuggestedRulings ||
		(suggestionID == "" && len(decision.Ticked) > 0) || (decision.LooseDigest != "" && !validDigest(decision.LooseDigest)) ||
		len(decision.Pairs) > maxEntries {
		return ReadingConfirmation{}, false, ErrConflict
	}
	chosen := map[string]bool{}
	for _, id := range decision.Ticked {
		if id == "" || !validText(id, 160) || chosen[id] {
			return ReadingConfirmation{}, false, ErrConflict
		}
		chosen[id] = true
	}
	pairChoices := map[string]string{}
	for _, choice := range decision.Pairs {
		if choice.ID == "" || !validText(choice.ID, 160) || !validText(choice.Keep, 160) {
			return ReadingConfirmation{}, false, ErrConflict
		}
		if _, dup := pairChoices[choice.ID]; dup {
			return ReadingConfirmation{}, false, ErrConflict
		}
		pairChoices[choice.ID] = choice.Keep
	}
	sorted := slices.Clone(decision.Ticked)
	slices.Sort(sorted)
	pairs := slices.Clone(decision.Pairs)
	slices.SortFunc(pairs, func(a, b PairChoice) int { return strings.Compare(a.ID, b.ID) })
	var result ReadingConfirmation
	replay, err := s.mutateReading(scope, rootID, operation{key: key, action: "reading_confirm",
		digest: readingDigest("confirm", rootID, suggestionID, sorted, decision.LooseDigest, pairs, decision.PairsTicked)}, nil,
		func(doc *Document, reading *FolderReading, at time.Time) (string, error) {
			suggestion := reading.Suggestion
			if (suggestionID == "") != (suggestion == nil) || (suggestion != nil && suggestion.ID != suggestionID) {
				return "", ErrReadingChanged
			}
			receiptID := suggestionID
			if receiptID == "" {
				receiptID = reviewSuggestionID
			}
			result = ReadingConfirmation{Key: key, SuggestionID: receiptID, At: at}
			// What the review drew is worked out on the listing as it is now,
			// before this save changes the reading.
			parts := doc.reviewParts(rootID, reading, doc.readingIndex())
			loose := parts.loose
			if decision.LooseDigest != "" && looseDigest(rootID, loose) != decision.LooseDigest {
				result.LooseOutOfDate = true
				loose = nil
			} else if decision.LooseDigest == "" {
				loose = nil
			}
			if suggestion == nil {
				suggestion = &ReadingSuggestion{}
			}
			known := 0
			for _, ruling := range suggestion.Rulings {
				ticked := chosen[branchID(rootID, ruling.Branch)]
				if ticked {
					known++
				}
				// The owner could not decide on a branch that moved under the
				// review, so it is neither applied nor taken as a choice.
				if doc.branchFingerprint(rootID, ruling.Branch) != ruling.Fingerprint {
					result.OutOfDate++
					continue
				}
				if !ticked {
					kind := pinDeclined
					if ruling.Verdict == VerdictLeftOut {
						kind = pinKept
					}
					if err := reading.pin(ruling.Branch, kind, at); err != nil {
						return "", err
					}
					result.Declined++
					continue
				}
				// A tick is the owner's newest word on this branch, over a choice made
				// while the suggestion waited.
				reading.Pins = slices.DeleteFunc(reading.Pins, func(pin ReadingPin) bool { return pin.Branch == ruling.Branch })
				confirmed := Ruling{Branch: ruling.Branch, Verdict: ruling.Verdict, GroupLevel: ruling.GroupLevel,
					Reason: ruling.Reason, Note: ruling.Note, SuggestedBy: suggestion.AgentName, ConfirmedAt: at}
				index := slices.IndexFunc(reading.Rulings, func(r Ruling) bool { return r.Branch == ruling.Branch })
				switch {
				case index >= 0:
					reading.Rulings[index] = confirmed
				case len(reading.Rulings) >= maxReadingRulings:
					return "", ErrLimit
				default:
					reading.Rulings = append(reading.Rulings, confirmed)
				}
				result.Applied++
			}
			if known != len(chosen) {
				return "", ErrReadingChanged // A ticked ID this suggestion does not hold.
			}
			keepPin := func(folder string) {
				if reading.chosen(folder) {
					return
				}
				if len(reading.Pins) >= maxReadingPins {
					result.Unread++
					return
				}
				reading.Pins = append(reading.Pins, ReadingPin{Branch: folder, Kind: pinKept, At: at})
			}
			// The older versions: the folder chosen to leave is left out the way a
			// confirmed ruling is, so Put back and Clear work on it; the others
			// are kept by the owner's choice, so the pair is not asked about
			// again. A pair that changed since it was drawn is not touched.
			byID := map[string]versionPair{}
			for _, pair := range parts.pairs {
				byID[pair.id] = pair
			}
			for _, choice := range pairs {
				pair, ok := byID[choice.ID]
				if !ok {
					result.PairsOutOfDate++
					continue
				}
				keep := choice.Keep
				if !decision.PairsTicked {
					keep = ""
				}
				if keep != "" && !slices.ContainsFunc(pair.members, func(m versionMember) bool { return branchID(rootID, m.folder) == keep }) {
					return "", ErrReadingChanged
				}
				left := 0
				for _, member := range pair.members {
					if keep == "" || branchID(rootID, member.folder) == keep || doc.Entries[member.entry].Link != nil {
						keepPin(member.folder)
						continue
					}
					reading.Pins = slices.DeleteFunc(reading.Pins, func(pin ReadingPin) bool { return pin.Branch == member.folder })
					ruling := Ruling{Branch: member.folder, Verdict: VerdictLeftOut, Reason: ReasonBackup, SuggestedBy: "Ori", ConfirmedAt: at}
					index := slices.IndexFunc(reading.Rulings, func(r Ruling) bool { return r.Branch == member.folder })
					switch {
					case index >= 0:
						reading.Rulings[index] = ruling
					case len(reading.Rulings) >= maxReadingRulings:
						return "", ErrReadingFull
					default:
						reading.Rulings = append(reading.Rulings, ruling)
					}
					left++
				}
				result.PairsLeft += left
				if left == 0 {
					result.PairsKept++
				}
			}
			// The loose candidates the owner saw are kept by their choice, so they
			// count as read. A folder already decided keeps its choice; pins
			// stop at the limit and the rest stay unread.
			for _, item := range loose {
				// A folder this save left out stays left out: a pin would keep it.
				if slices.ContainsFunc(reading.Rulings, func(r Ruling) bool { return r.Branch == item.folder }) {
					continue
				}
				// Nothing reached a loose folder before this save, so a choice on
				// it now (a pair's, or this one) is the owner's read of it.
				keepPin(item.folder)
				if reading.chosen(item.folder) {
					result.Seen++
				}
			}
			reading.Suggestion = nil
			if result.Applied > 0 || result.PairsLeft > 0 {
				reading.ClearedAt = nil
			}
			receipt := result
			reading.LastConfirm = &receipt
			return receiptID, nil
		})
	if err != nil {
		return ReadingConfirmation{}, false, err
	}
	if replay {
		doc, err := s.Read(scope)
		if err != nil {
			return ReadingConfirmation{}, false, err
		}
		if reading := doc.reading(rootID); reading != nil && reading.LastConfirm != nil && reading.LastConfirm.Key == key {
			return *reading.LastConfirm, true, nil
		}
		return ReadingConfirmation{}, false, ErrReadingChanged // Aged out: never claim an outcome.
	}
	return result, false, nil
}

// ConfirmedReview says key is the last review saved for rootID: what a save
// that comes after it, such as its sentences, answers to.
func (d Document) ConfirmedReview(rootID, key string) bool {
	reading := d.reading(rootID)
	return key != "" && reading != nil && reading.LastConfirm != nil && reading.LastConfirm.Key == key
}

// PutBack keeps one left-out branch, or one left-out candidate's own folder,
// again. It is recorded as the owner's choice.
func (s *Store) PutBack(scope Scope, rootID, id, key string) (bool, error) {
	if id == "" || !validText(id, 160) {
		return false, ErrConflict
	}
	return s.mutateReading(scope, rootID, operation{key: key, action: "reading_put_back",
		digest: readingDigest("put_back", rootID, id)}, nil,
		func(doc *Document, reading *FolderReading, at time.Time) (string, error) {
			branch, found := "", false
			for _, ruling := range reading.Rulings {
				if ruling.Verdict == VerdictLeftOut && branchID(rootID, ruling.Branch) == id {
					branch, found = ruling.Branch, true
				}
			}
			if !found {
				branch, found = doc.leftOutFolder(rootID, id)
			}
			if !found {
				return "", ErrReadingChanged
			}
			reading.Rulings = slices.DeleteFunc(reading.Rulings, func(ruling Ruling) bool {
				return ruling.Branch == branch && ruling.Verdict == VerdictLeftOut
			})
			if err := reading.pin(branch, pinKept, at); err != nil {
				return "", err
			}
			return id, nil
		})
}

// ClearReading removes a fed folder's confirmed rulings, so every candidate is
// kept again. The owner's choices stay, and the host asks for no new suggestion
// until a later confirmation.
func (s *Store) ClearReading(scope Scope, rootID, key string) (bool, error) {
	return s.mutateReading(scope, rootID, operation{key: key, action: "reading_clear",
		digest: readingDigest("clear", rootID)}, nil,
		func(_ *Document, reading *FolderReading, at time.Time) (string, error) {
			reading.Rulings, reading.ClearedAt = nil, &at
			return rootID, nil
		})
}

// leftOutFolder finds a left-out candidate's folder under rootID by its ID.
func (d Document) leftOutFolder(rootID, id string) (string, bool) {
	index := d.readingIndex()
	for _, entry := range d.Entries {
		if !index.leftOut(entry) {
			continue
		}
		for _, observed := range entry.Observations {
			folder := filepath.ToSlash(observed.RelativeFolder)
			if observed.RootID == rootID && branchID(rootID, folder) == id {
				return folder, true
			}
		}
	}
	return "", false
}

// The owner's view of the readings. Names are the owner's own folder names;
// no absolute path is ever part of it.

const maxShownLeftOut = 50

// ReadingBranch is one ruling as the owner reviews it.
type ReadingBranch struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Inside is the folders above, below the fed folder ("A / B"); empty at the
	// top.
	Inside  string `json:"inside,omitempty"`
	Verdict string `json:"verdict"`
	Reason  string `json:"reason,omitempty"`
	Note    string `json:"note,omitempty"`
	// Candidates are the usable candidates under the branch. Groups is how many
	// groups they fall into, 0 when the ruling names none. Stays is how many of
	// a left-out branch's candidates have their own workspace and stay.
	Candidates int `json:"candidates"`
	Groups     int `json:"groups,omitempty"`
	Stays      int `json:"stays,omitempty"`
	// OutOfDate says the branch changed in the listing since it was suggested:
	// confirming it would be refused.
	OutOfDate   bool   `json:"out_of_date,omitempty"`
	SuggestedBy string `json:"suggested_by,omitempty"`
}

// LeftOutFolder is one left-out candidate.
type LeftOutFolder struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// LeftOutBranch is a confirmed ruling with the candidates it leaves out.
type LeftOutBranch struct {
	ReadingBranch
	Folders []LeftOutFolder `json:"folders"`
	Total   int             `json:"total"`
}

// SuggestionView is the waiting suggestion as the owner reviews it.
type SuggestionView struct {
	ID          string          `json:"id"`
	SuggestedBy string          `json:"suggested_by"`
	CreatedAt   time.Time       `json:"created_at"`
	Rulings     []ReadingBranch `json:"rulings"`
}

// FolderReadingView is one fed folder's reading.
type FolderReadingView struct {
	RootID     string          `json:"root_id"`
	Folder     string          `json:"folder"`
	Rulings    []ReadingBranch `json:"rulings"`
	LeftOut    []LeftOutBranch `json:"left_out"`
	Suggestion *SuggestionView `json:"suggestion,omitempty"`
	// Review is the waiting review drawn as pictures.
	Review  *ReviewView `json:"review,omitempty"`
	Cleared bool        `json:"cleared,omitempty"`
	// CanClear says there is something a clear would remove.
	CanClear bool `json:"can_clear,omitempty"`
}

// ReadingsView is the Home's readings. Empty for a Home with none.
type ReadingsView struct {
	Revision     int64               `json:"revision"`
	LeftOutTotal int                 `json:"left_out_total"`
	Folders      []FolderReadingView `json:"folders"`
	// Asked is the owner's last asked read: running, or how it ended.
	Asked *ReadingAsked `json:"asked,omitempty"`
}

// readingSummary is nil when no fed folder has anything to show. Waiting
// counts the linked folders with a review waiting: a suggestion, or older
// versions Ori found.
func (d Document) readingSummary() *ReadingSummary {
	summary := ReadingSummary{}
	any := false
	index := d.readingIndex()
	askedAt := d.askedAt()
	for _, root := range d.Roots {
		reading := d.reading(root.ID)
		if reading != nil {
			any = any || len(reading.Rulings) > 0 || reading.Suggestion != nil || reading.ClearedAt != nil
		}
		empty := FolderReading{RootID: root.ID}
		if reading == nil {
			reading = &empty
		}
		waiting := reading.Suggestion != nil
		if !waiting && root.RevokedAt == nil {
			parts := d.reviewParts(root.ID, reading, index)
			waiting = parts.waiting() || parts.answering(reading, askedAt)
		}
		if waiting {
			summary.Waiting++
			any = true
		}
	}
	if !any {
		return nil
	}
	for _, entry := range d.Entries {
		if index.leftOut(entry) {
			summary.LeftOut++
		}
	}
	return &summary
}

// Readings is the owner's view. It reads the saved document only.
func (s *Store) Readings(scope Scope) (ReadingsView, error) {
	doc, err := s.Read(scope)
	if err != nil {
		if errors.Is(err, ErrNotInitialized) {
			return ReadingsView{Folders: []FolderReadingView{}}, nil
		}
		return ReadingsView{}, err
	}
	view := doc.readingsView()
	view.Asked = s.lastAsked(doc)
	return view, nil
}

func (d Document) readingsView() ReadingsView {
	view := ReadingsView{Revision: d.Revision, Folders: []FolderReadingView{}}
	index := d.readingIndex()
	askedAt := d.askedAt()
	for _, entry := range d.Entries {
		if index.leftOut(entry) {
			view.LeftOutTotal++
		}
	}
	shown := len(d.Entries) - view.LeftOutTotal
	for _, root := range d.Roots {
		reading := d.reading(root.ID)
		review := d.reviewView(root, reading, index, shown, askedAt)
		if review == nil && (reading == nil || (len(reading.Rulings) == 0 && reading.Suggestion == nil && reading.ClearedAt == nil)) {
			continue
		}
		if reading == nil {
			reading = &FolderReading{RootID: root.ID}
		}
		folder := FolderReadingView{RootID: root.ID, Folder: folderRootLabel(root), Rulings: []ReadingBranch{},
			LeftOut: []LeftOutBranch{}, Cleared: reading.ClearedAt != nil, CanClear: len(reading.Rulings) > 0, Review: review}
		byBranch := d.leftOutByBranch(root.ID, index)
		for _, ruling := range reading.Rulings {
			branch := d.readingBranch(root, ruling.Branch, ruling.Verdict, ruling.GroupLevel)
			branch.Reason, branch.Note, branch.SuggestedBy = ruling.Reason, ruling.Note, ruling.SuggestedBy
			if ruling.Verdict == VerdictKept {
				folder.Rulings = append(folder.Rulings, branch)
				continue
			}
			left := LeftOutBranch{ReadingBranch: branch, Folders: []LeftOutFolder{}, Total: len(byBranch[ruling.Branch])}
			for _, relative := range byBranch[ruling.Branch] {
				if len(left.Folders) == maxShownLeftOut {
					break
				}
				name := branch.Name
				if relative != ruling.Branch {
					name = relative
					if ruling.Branch != "" {
						name = strings.TrimPrefix(relative, ruling.Branch+"/")
					}
					name = strings.ReplaceAll(name, "/", " / ")
				}
				left.Folders = append(left.Folders, LeftOutFolder{ID: branchID(root.ID, relative), Name: name})
			}
			folder.LeftOut = append(folder.LeftOut, left)
		}
		if reading.Suggestion != nil {
			suggestion := SuggestionView{ID: reading.Suggestion.ID, SuggestedBy: reading.Suggestion.AgentName,
				CreatedAt: reading.Suggestion.CreatedAt, Rulings: []ReadingBranch{}}
			for _, ruling := range reading.Suggestion.Rulings {
				branch := d.readingBranch(root, ruling.Branch, ruling.Verdict, ruling.GroupLevel)
				branch.Reason, branch.Note = ruling.Reason, ruling.Note
				branch.OutOfDate = d.branchFingerprint(root.ID, ruling.Branch) != ruling.Fingerprint
				suggestion.Rulings = append(suggestion.Rulings, branch)
			}
			folder.Suggestion = &suggestion
		}
		view.Folders = append(view.Folders, folder)
	}
	return view
}

// branchLabel names a branch: its own folder, and the folders above it below
// the fed folder.
func branchLabel(root Root, branch string) (name, inside string) {
	if branch == "" {
		return folderRootLabel(root), ""
	}
	parts := strings.Split(branch, "/")
	return parts[len(parts)-1], strings.Join(parts[:len(parts)-1], " / ")
}

func (d Document) readingBranch(root Root, branch, verdict string, groupLevel int) ReadingBranch {
	name, inside := branchLabel(root, branch)
	view := ReadingBranch{ID: branchID(root.ID, branch), Name: name, Inside: inside, Verdict: verdict}
	ruled := rootReading{rulings: map[string]Ruling{branch: {Branch: branch, Verdict: verdict, GroupLevel: groupLevel}}}
	groups := map[string]bool{}
	for _, entry := range d.Entries {
		for _, observed := range entry.Observations {
			folder := filepath.ToSlash(observed.RelativeFolder)
			if observed.RootID != root.ID || !usableObservation(observed) || !branchHolds(branch, folder) {
				continue
			}
			view.Candidates++
			if entry.Link != nil && verdict == VerdictLeftOut {
				view.Stays++
			}
			if group, ok := ruled.group(folder); ok && group != "" {
				groups[group] = true
			}
		}
	}
	view.Groups = len(groups)
	return view
}

// leftOutByBranch lists the left-out candidates' folders by the ruling that
// decides each, in folder order.
func (d Document) leftOutByBranch(rootID string, index readingIndex) map[string][]string {
	byBranch := map[string][]string{}
	at, ok := index.roots[rootID]
	if !ok {
		return byBranch
	}
	for _, entry := range d.Entries {
		if !index.leftOut(entry) {
			continue
		}
		for _, observed := range entry.Observations {
			if observed.RootID != rootID {
				continue
			}
			folder := filepath.ToSlash(observed.RelativeFolder)
			for branch, more := folder, true; more; branch, more = parentBranch(branch) {
				if ruling, ruled := at.rulings[branch]; ruled && ruling.Verdict == VerdictLeftOut {
					byBranch[branch] = append(byBranch[branch], folder)
					break
				}
			}
		}
	}
	for branch := range byBranch {
		slices.Sort(byBranch[branch])
	}
	return byBranch
}
