package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// A reading says which of a fed folder's listed candidates the Home keeps and
// how they group (docs/architecture/home-sheet.md). The listing itself never
// changes: a reading is applied each time the document is read, by the deepest
// ruling at or above a candidate's folder, so a new candidate under a ruled
// branch follows the ruling with no write and no model. Nothing here reads a
// folder, and no branch leaves the server as a path.

// What a ruling says about the candidates under its branch.
const (
	VerdictKept    = "kept"
	VerdictLeftOut = "left_out"
)

// Why a branch is left out: a fixed list, so no agent text becomes a reason.
const (
	ReasonTemplate         = "template"
	ReasonBackup           = "backup_or_older_version"
	ReasonDuplicate        = "duplicate"
	ReasonNotForThisHome   = "not_for_this_home"
	ReasonOther            = "other"
	pinKept                = "kept"
	pinDeclined            = "declined"
	readingSchemaVersion   = 1
	maxReadingRulings      = 256
	maxReadingPins         = 512
	maxSuggestedRulings    = 16
	maxReadingGroupLevel   = 3
	maxReadingNote         = 120
	readingIDHexCharacters = 12
)

var readingReasons = []string{ReasonTemplate, ReasonBackup, ReasonDuplicate, ReasonNotForThisHome, ReasonOther}

// FolderReading is one fed folder's saved reading.
type FolderReading struct {
	SchemaVersion int      `json:"schema_version"`
	RootID        string   `json:"root_id"`
	Revision      int64    `json:"revision"`
	Rulings       []Ruling `json:"rulings,omitempty"`
	// Pins are the owner's own choices. They win over every later suggestion.
	Pins []ReadingPin `json:"pins,omitempty"`
	// Suggestion is the one waiting for the owner; a newer one replaces it.
	Suggestion *ReadingSuggestion `json:"suggestion,omitempty"`
	// LastConfirm is the newest confirmation's outcome, so a retried request
	// returns its first result.
	LastConfirm *ReadingConfirmation `json:"last_confirm,omitempty"`
	// ClearedAt is set while the owner's clear stands: the host then asks for
	// no suggestion. A later confirmation removes it.
	ClearedAt *time.Time `json:"cleared_at,omitempty"`
}

// Ruling is one confirmed ruling. Branch is a folder relative to the fed
// folder ("" is the fed folder itself) and is server-only.
type Ruling struct {
	Branch  string `json:"branch"`
	Verdict string `json:"verdict"`
	// GroupLevel, on a kept ruling, is the folder level below Branch whose name
	// is each candidate's group; 0 is none.
	GroupLevel  int       `json:"group_level,omitempty"`
	Reason      string    `json:"reason,omitempty"`
	Note        string    `json:"note,omitempty"`
	SuggestedBy string    `json:"suggested_by,omitempty"`
	ConfirmedAt time.Time `json:"confirmed_at"`
}

// ReadingPin is the owner's choice for one branch: a ruling they unticked
// ("declined") or a branch they put back ("kept").
type ReadingPin struct {
	Branch string    `json:"branch"`
	Kind   string    `json:"kind"`
	At     time.Time `json:"at"`
}

// SuggestedRuling is a ruling that changes nothing until the owner confirms it.
// Fingerprint is the branch as it was listed when it was suggested.
type SuggestedRuling struct {
	Branch      string `json:"branch"`
	Verdict     string `json:"verdict"`
	GroupLevel  int    `json:"group_level,omitempty"`
	Reason      string `json:"reason,omitempty"`
	Note        string `json:"note,omitempty"`
	Fingerprint string `json:"fingerprint"`
}

// ReadingSuggestion is the Manager's waiting suggestion for one fed folder.
type ReadingSuggestion struct {
	ID              string            `json:"id"`
	AgentInstanceID string            `json:"agent_instance_id"`
	AgentName       string            `json:"agent_name"`
	ScanID          string            `json:"scan_id,omitempty"`
	CreatedAt       time.Time         `json:"created_at"`
	Rulings         []SuggestedRuling `json:"rulings"`
}

// ReadingConfirmation counts what one confirmation did.
type ReadingConfirmation struct {
	Key          string `json:"key"`
	SuggestionID string `json:"suggestion_id"`
	Applied      int    `json:"applied"`
	Declined     int    `json:"declined"`
	OutOfDate    int    `json:"out_of_date"`
	// Seen is how many loose candidates the save marked read; Unread, how many it
	// could not for want of room; LooseOutOfDate, that the listing changed
	// under them so none was.
	Seen           int  `json:"seen,omitempty"`
	Unread         int  `json:"unread,omitempty"`
	LooseOutOfDate bool `json:"loose_out_of_date,omitempty"`
	// PairsLeft is how many older versions were left out, PairsKept how many
	// pairs were kept whole, PairsOutOfDate how many changed since they were
	// drawn and were not touched.
	PairsLeft      int       `json:"pairs_left,omitempty"`
	PairsKept      int       `json:"pairs_kept,omitempty"`
	PairsOutOfDate int       `json:"pairs_out_of_date,omitempty"`
	At             time.Time `json:"at"`
}

func validVerdict(verdict, reason, note string, groupLevel int) bool {
	if !validText(note, maxReadingNote) || groupLevel < 0 || groupLevel > maxReadingGroupLevel {
		return false
	}
	switch verdict {
	case VerdictKept:
		return reason == ""
	case VerdictLeftOut:
		return groupLevel == 0 && slices.Contains(readingReasons, reason)
	}
	return false
}

// validBranch is validRelative in slash form, the form readings compare in.
func validBranch(branch string) bool {
	return validRelative(branch) && !strings.Contains(branch, "\\")
}

func (r FolderReading) valid(roots map[string]bool) bool {
	if r.SchemaVersion != readingSchemaVersion || !roots[r.RootID] || r.Revision < 1 ||
		len(r.Rulings) > maxReadingRulings || len(r.Pins) > maxReadingPins ||
		(r.ClearedAt != nil && (r.ClearedAt.IsZero() || len(r.Rulings) > 0)) {
		return false
	}
	seen := map[string]bool{}
	for _, ruling := range r.Rulings {
		if seen[ruling.Branch] || !validBranch(ruling.Branch) || ruling.ConfirmedAt.IsZero() ||
			!validText(ruling.SuggestedBy, 160) ||
			!validVerdict(ruling.Verdict, ruling.Reason, ruling.Note, ruling.GroupLevel) {
			return false
		}
		seen[ruling.Branch] = true
	}
	seen = map[string]bool{}
	for _, pin := range r.Pins {
		if seen[pin.Branch] || !validBranch(pin.Branch) || pin.At.IsZero() ||
			(pin.Kind != pinKept && pin.Kind != pinDeclined) {
			return false
		}
		seen[pin.Branch] = true
	}
	if s := r.Suggestion; s != nil {
		if s.ID == "" || !validText(s.ID, 160) || s.AgentInstanceID == "" || !validText(s.AgentInstanceID, 160) ||
			s.AgentName == "" || !validText(s.AgentName, 160) || !validText(s.ScanID, 160) || s.CreatedAt.IsZero() ||
			len(s.Rulings) == 0 || len(s.Rulings) > maxSuggestedRulings {
			return false
		}
		seen = map[string]bool{}
		for _, ruling := range s.Rulings {
			if seen[ruling.Branch] || !validBranch(ruling.Branch) || !validDigest(ruling.Fingerprint) ||
				!validVerdict(ruling.Verdict, ruling.Reason, ruling.Note, ruling.GroupLevel) {
				return false
			}
			seen[ruling.Branch] = true
		}
	}
	if c := r.LastConfirm; c != nil && (c.Key == "" || !validText(c.Key, 160) || c.SuggestionID == "" ||
		!validText(c.SuggestionID, 160) || c.Applied < 0 || c.Declined < 0 || c.OutOfDate < 0 ||
		c.Applied+c.Declined+c.OutOfDate > maxSuggestedRulings || c.At.IsZero() ||
		c.Seen < 0 || c.Seen > maxReadingPins || c.Unread < 0 || c.Unread > maxEntries ||
		c.PairsLeft < 0 || c.PairsLeft > maxReadingRulings || c.PairsKept < 0 || c.PairsKept > maxEntries ||
		c.PairsOutOfDate < 0 || c.PairsOutOfDate > maxEntries) {
		return false
	}
	return true
}

func readingsValid(readings []FolderReading, roots map[string]bool) bool {
	seen := map[string]bool{}
	for _, reading := range readings {
		if seen[reading.RootID] || !reading.valid(roots) {
			return false
		}
		seen[reading.RootID] = true
	}
	return true
}

func (d *Document) reading(rootID string) *FolderReading {
	for i := range d.Readings {
		if d.Readings[i].RootID == rootID {
			return &d.Readings[i]
		}
	}
	return nil
}

// branchHolds reports whether folder is branch or a folder under it.
func branchHolds(branch, folder string) bool {
	return branch == "" || branch == folder || strings.HasPrefix(folder, branch+"/")
}

// parentBranch is the folder above, and whether there is one.
func parentBranch(folder string) (string, bool) {
	if folder == "" {
		return "", false
	}
	if cut := strings.LastIndexByte(folder, '/'); cut >= 0 {
		return folder[:cut], true
	}
	return "", true
}

type rootReading struct {
	rulings map[string]Ruling
	pins    map[string]string
}

// verdict is the deepest ruling or kept pin at or above folder. kept is true
// when nothing covers it. covered says the owner's choice or a ruling reaches
// it, including a declined one.
func (r rootReading) verdict(folder string) (kept, covered bool) {
	kept = true
	decided := false
	for at, more := folder, true; more; at, more = parentBranch(at) {
		if pin, ok := r.pins[at]; ok {
			covered = true
			if pin == pinKept && !decided {
				kept, decided = true, true
			}
		}
		if ruling, ok := r.rulings[at]; ok {
			covered = true
			if !decided {
				kept, decided = ruling.Verdict == VerdictKept, true
			}
		}
	}
	return kept, covered
}

// group is the folder that names a kept candidate's group: from the nearest
// kept ruling at or above it, the folder GroupLevel levels below that ruling's
// branch. ruled says such a ruling names groups here at all; folder is "" when
// the candidate is itself at or above the group level.
func (r rootReading) group(folder string) (group string, ruled bool) {
	for at, more := folder, true; more; at, more = parentBranch(at) {
		ruling, ok := r.rulings[at]
		if !ok || ruling.Verdict != VerdictKept {
			continue
		}
		if ruling.GroupLevel == 0 {
			return "", false
		}
		depth := ruling.GroupLevel
		if at != "" {
			depth += strings.Count(at, "/") + 1
		}
		parts := strings.Split(folder, "/")
		if folder == "" || len(parts) <= depth {
			return "", true
		}
		return strings.Join(parts[:depth], "/"), true
	}
	return "", false
}

// readingIndex answers for one document. Its zero value keeps everything.
type readingIndex struct {
	roots   map[string]rootReading
	revoked map[string]bool
}

func (d Document) readingIndex() readingIndex {
	index := readingIndex{}
	for _, reading := range d.Readings {
		if len(reading.Rulings) == 0 && len(reading.Pins) == 0 {
			continue
		}
		at := rootReading{rulings: make(map[string]Ruling, len(reading.Rulings)), pins: make(map[string]string, len(reading.Pins))}
		for _, ruling := range reading.Rulings {
			at.rulings[ruling.Branch] = ruling
		}
		for _, pin := range reading.Pins {
			at.pins[pin.Branch] = pin.Kind
		}
		if index.roots == nil {
			index.roots, index.revoked = map[string]rootReading{}, map[string]bool{}
		}
		index.roots[reading.RootID] = at
	}
	if index.roots != nil {
		for _, root := range d.Roots {
			index.revoked[root.ID] = root.RevokedAt != nil
		}
	}
	return index
}

// leftOut reports whether the Home's readings leave an entry out. An entry with
// its own workspace never is. One seen under several fed folders is kept when
// any of them keeps it; a disconnected folder counts only when no connected
// one lists the entry.
func (x readingIndex) leftOut(entry Entry) bool {
	if x.roots == nil || entry.Link != nil || len(entry.Observations) == 0 {
		return false
	}
	connected, all := false, true
	for _, observed := range entry.Observations {
		kept := true
		if reading, ok := x.roots[observed.RootID]; ok {
			kept, _ = reading.verdict(filepath.ToSlash(observed.RelativeFolder))
		}
		if !x.revoked[observed.RootID] {
			if kept {
				return false
			}
			connected = true
		}
		all = all && !kept
	}
	return connected || all
}

// KeptEntries are the entries the Home shows, counts and acts on: all of them,
// less those its confirmed readings leave out. Code that reconciles, links,
// validates or forgets must keep using Entries.
func (d Document) KeptEntries() []Entry {
	index := d.readingIndex()
	if index.roots == nil {
		return d.Entries
	}
	kept := make([]Entry, 0, len(d.Entries))
	for _, entry := range d.Entries {
		if !index.leftOut(entry) {
			kept = append(kept, entry)
		}
	}
	return kept
}

// LeftOut reports whether the readings leave this entry of the document out.
func (d Document) LeftOut(entry Entry) bool { return d.readingIndex().leftOut(entry) }

// branchID is the opaque ID an owner or a Manager names a branch by.
func branchID(rootID, branch string) string {
	sum := sha256.Sum256([]byte("branch\x00" + rootID + "\x00" + branch))
	return "o_" + hex.EncodeToString(sum[:])[:readingIDHexCharacters]
}

// branchFingerprint is the branch as the listing holds it now: the fed folder
// as it was approved, and every usable candidate under the branch by folder
// and identity. Save times are left out, so saving a file changes nothing.
func (d Document) branchFingerprint(rootID, branch string) string {
	var rows []string
	for _, entry := range d.Entries {
		for _, observed := range entry.Observations {
			folder := filepath.ToSlash(observed.RelativeFolder)
			if observed.RootID == rootID && usableObservation(observed) && branchHolds(branch, folder) {
				rows = append(rows, folder+"\x00"+observed.FileIdentity)
			}
		}
	}
	slices.Sort(rows)
	var revision int64
	for _, root := range d.Roots {
		if root.ID == rootID {
			revision = root.Revision
		}
	}
	sum := sha256.New()
	_, _ = sum.Write([]byte(rootID + "\x00" + strconv.FormatInt(revision, 10) + "\x00" + branch + "\x00"))
	_, _ = sum.Write([]byte(strings.Join(rows, "\x01")))
	return hex.EncodeToString(sum.Sum(nil))
}

func usableObservation(observed Observation) bool {
	return observed.Availability == "available" || observed.Availability == "ambiguous"
}

// uncoveredCandidates counts a fed folder's usable candidates that no ruling
// and no owner's choice reaches. It is zero while the owner's clear stands, so
// a cleared reading is not suggested again unasked.
func (d Document) uncoveredCandidates(rootID string) int {
	reading := d.reading(rootID)
	if reading != nil && reading.ClearedAt != nil {
		return 0
	}
	at := d.readingIndex().roots[rootID]
	count := 0
	for _, entry := range d.Entries {
		for _, observed := range entry.Observations {
			if observed.RootID != rootID || !usableObservation(observed) {
				continue
			}
			if _, covered := at.verdict(filepath.ToSlash(observed.RelativeFolder)); !covered {
				count++
			}
		}
	}
	return count
}
