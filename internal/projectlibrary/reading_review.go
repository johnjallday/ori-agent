package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// A linked folder's waiting reading as the owner reviews it: pictures Ori
// draws from the saved listing and the rulings it already checked
//. A picture is a suggested kept branch with its groups,
// the suggested branches left out for one reason, the older versions Ori
// found, or the loose candidates. Every candidate of the review sits in exactly one
// picture, so the bar adds up. Nothing a model wrote is drawn but its checked
// rulings and their notes; names are folder names from disk, and no path
// leaves the server.

// The kinds of picture.
const (
	PictureGroups  = "groups"
	PictureLeftOut = "left_out"
	PicturePairs   = "pairs"
	PictureLoose   = "loose"

	// maxReviewTiles and maxReviewFolders bound what one picture lists; the rest
	// is a count.
	maxReviewTiles   = 48
	maxReviewFolders = 50
	// reviewSuggestionID stands for "no suggestion" in the receipt of a review
	// that held only what Ori found.
	reviewSuggestionID = "ori"
)

// ReviewTile is one group of a kept branch. Name is "" for the candidates at the
// branch itself or above its group level.
type ReviewTile struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

// ReviewFolder is one branch a left-out picture would leave out.
type ReviewFolder struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Inside string `json:"inside,omitempty"`
	Count  int    `json:"count"`
	// Stays is how many of its candidates have their own workspace: never left out.
	Stays     int  `json:"stays,omitempty"`
	OutOfDate bool `json:"out_of_date,omitempty"`
}

// ReviewPicture is one picture of a review, with one tick.
type ReviewPicture struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	// Count is how many of the review's candidates it covers.
	Count int `json:"count"`
	// Rulings are the IDs of the suggested rulings its tick confirms.
	Rulings []string `json:"rulings,omitempty"`
	// OutOfDate: every ruling of it changed since it was suggested, so it
	// cannot be confirmed.
	OutOfDate bool `json:"out_of_date,omitempty"`
	// Leaves and Returns are the entries that would leave the list, or come
	// back to it, if this picture alone were ticked.
	Leaves  []string `json:"leaves,omitempty"`
	Returns []string `json:"returns,omitempty"`
	// KeptBack are the entries that would come back to the list if it were
	// left unticked: an unticked left-out branch is kept by the owner's choice.
	KeptBack []string `json:"kept_back,omitempty"`
	Stays    int      `json:"stays,omitempty"`
	// Sentence is the manager's note on the ruling it shows, as it wrote it:
	// the sentence the owner may save as one of the Home's rules. A left-out
	// picture takes the first of its rulings' notes.
	Sentence string `json:"sentence,omitempty"`
	// A kept branch: its name, the folders above it, and its groups.
	Name      string       `json:"name,omitempty"`
	Inside    string       `json:"inside,omitempty"`
	Level     int          `json:"level,omitempty"`
	Tiles     []ReviewTile `json:"tiles,omitempty"`
	MoreTiles int          `json:"more_tiles,omitempty"`
	// Branches left out for one reason.
	Reason      string         `json:"reason,omitempty"`
	Folders     []ReviewFolder `json:"folders,omitempty"`
	MoreFolders int            `json:"more_folders,omitempty"`
	// The older versions Ori found.
	Pairs []ReviewPair `json:"pairs,omitempty"`
	// The loose candidates: each one's last save, RFC 3339, "" for none. The page
	// reads the year in the owner's own zone.
	Saved []string `json:"saved,omitempty"`
}

// ReviewPair is two or more folders in one place whose names differ only by a
// version mark, newest first. Keep is the folder that stays by default; ""
// keeps every one until the owner chooses, and Why says why.
type ReviewPair struct {
	ID      string             `json:"id"`
	Members []ReviewPairMember `json:"members"`
	Keep    string             `json:"keep,omitempty"`
	Why     string             `json:"why,omitempty"`
}

// ReviewPairMember is one folder of a pair. Leaves is the entry that leaves
// the list when this folder is left out, "" when none would: one with its own
// workspace, or kept by another linked folder.
type ReviewPairMember struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Inside string `json:"inside,omitempty"`
	Saved  string `json:"saved,omitempty"`
	SetUp  bool   `json:"set_up,omitempty"`
	Leaves string `json:"leaves,omitempty"`
}

// reviewPair is one pair as the owner reviews it.
func (d Document) reviewPair(root Root, index readingIndex, pair versionPair) ReviewPair {
	view := ReviewPair{ID: pair.id, Why: pair.why, Members: make([]ReviewPairMember, 0, len(pair.members))}
	if pair.keep != "" {
		view.Keep = branchID(root.ID, pair.keep)
	}
	for _, member := range pair.members {
		name, inside := branchLabel(root, member.folder)
		row := ReviewPairMember{ID: branchID(root.ID, member.folder), Name: name, Inside: inside,
			SetUp: d.Entries[member.entry].Link != nil}
		if saved := member.saved(); !saved.IsZero() {
			row.Saved = saved.UTC().Format(time.RFC3339)
		}
		if !row.SetUp {
			leaves, _ := d.listDelta(root.ID, index, d.indexWith(index, root.ID, func(at *rootReading) {
				delete(at.pins, member.folder)
				at.rulings[member.folder] = Ruling{Branch: member.folder, Verdict: VerdictLeftOut, Reason: ReasonBackup}
			}))
			if len(leaves) == 1 {
				row.Leaves = leaves[0]
			}
		}
		view.Members = append(view.Members, row)
	}
	return view
}

// ReviewView is one linked folder's review.
type ReviewView struct {
	SuggestionID string     `json:"suggestion_id,omitempty"`
	SuggestedBy  string     `json:"suggested_by,omitempty"`
	CreatedAt    *time.Time `json:"created_at,omitempty"`
	// Shown is how many candidates the Home's list shows now; Count, how many the
	// review covers.
	Shown int `json:"shown"`
	Count int `json:"count"`
	// LooseDigest names the loose candidates drawn, so saving marks exactly those
	// as read.
	LooseDigest string          `json:"loose_digest,omitempty"`
	Pictures    []ReviewPicture `json:"pictures"`
}

// reviewItem is one usable candidate of the linked folder under review.
type reviewItem struct {
	entry    int
	folder   string
	observed Observation
}

// reviewOwner is what decides a folder in a review: the deepest suggested
// ruling, confirmed ruling or owner's choice at or above it. A suggested
// ruling wins at its own branch, since a tick replaces what is there. found
// is false for a folder nothing decides: a loose candidate.
func reviewOwner(folder string, suggested map[string]SuggestedRuling, at rootReading) (branch string, isSuggested, found bool) {
	for branch, more := folder, true; more; branch, more = parentBranch(branch) {
		if _, ok := suggested[branch]; ok {
			return branch, true, true
		}
		if _, ok := at.rulings[branch]; ok {
			return branch, false, true
		}
		if _, ok := at.pins[branch]; ok {
			return branch, false, true
		}
	}
	return "", false, false
}

// reviewItems sorts the linked folder's usable candidates into the suggested
// branch that decides each, and the loose ones no ruling or choice reaches.
// skip leaves out folders another picture already holds.
func (d Document) reviewItems(rootID string, suggested map[string]SuggestedRuling, at rootReading, skip map[string]bool) (map[string][]reviewItem, []reviewItem) {
	byBranch := map[string][]reviewItem{}
	var loose []reviewItem
	for i, entry := range d.Entries {
		for _, observed := range entry.Observations {
			if observed.RootID != rootID || !usableObservation(observed) {
				continue
			}
			folder := filepath.ToSlash(observed.RelativeFolder)
			if skip[folder] {
				continue
			}
			item := reviewItem{entry: i, folder: folder, observed: observed}
			branch, isSuggested, found := reviewOwner(folder, suggested, at)
			switch {
			case !found:
				loose = append(loose, item)
			case isSuggested:
				byBranch[branch] = append(byBranch[branch], item)
			}
		}
	}
	return byBranch, loose
}

// looseDigest names a set of loose candidates by folder and identity.
func looseDigest(rootID string, loose []reviewItem) string {
	if len(loose) == 0 {
		return ""
	}
	rows := make([]string, 0, len(loose))
	for _, item := range loose {
		rows = append(rows, item.folder+"\x00"+item.observed.FileIdentity)
	}
	slices.Sort(rows)
	sum := sha256.Sum256([]byte("loose\x00" + rootID + "\x00" + strings.Join(rows, "\x01")))
	return hex.EncodeToString(sum[:])
}

// indexWith is the document's reading index with one linked folder's reading
// changed by change, for working out what a tick would do. The document's own
// index is not touched.
func (d Document) indexWith(index readingIndex, rootID string, change func(at *rootReading)) readingIndex {
	next := readingIndex{roots: make(map[string]rootReading, len(index.roots)+1), revoked: map[string]bool{}}
	for id, reading := range index.roots {
		next.roots[id] = reading
	}
	for _, root := range d.Roots {
		next.revoked[root.ID] = root.RevokedAt != nil
	}
	at := index.roots[rootID]
	changed := rootReading{rulings: maps.Clone(at.rulings), pins: maps.Clone(at.pins)}
	if changed.rulings == nil {
		changed.rulings = map[string]Ruling{}
	}
	if changed.pins == nil {
		changed.pins = map[string]string{}
	}
	change(&changed)
	next.roots[rootID] = changed
	return next
}

// listDelta is which entries seen in rootID leave the list, and which come
// back, between two indexes.
func (d Document) listDelta(rootID string, before, after readingIndex) (leaves, returns []string) {
	for _, entry := range d.Entries {
		seen := false
		for _, observed := range entry.Observations {
			seen = seen || observed.RootID == rootID
		}
		if !seen {
			continue
		}
		was, will := before.leftOut(entry), after.leftOut(entry)
		switch {
		case !was && will:
			leaves = append(leaves, entry.ID)
		case was && !will:
			returns = append(returns, entry.ID)
		}
	}
	return leaves, returns
}

// withRulings applies suggested rulings as a tick would: each replaces its
// branch's ruling and drops the owner's choice there.
func withRulings(rulings []SuggestedRuling) func(at *rootReading) {
	return func(at *rootReading) {
		for _, ruling := range rulings {
			delete(at.pins, ruling.Branch)
			at.rulings[ruling.Branch] = Ruling{Branch: ruling.Branch, Verdict: ruling.Verdict, GroupLevel: ruling.GroupLevel,
				Reason: ruling.Reason}
		}
	}
}

// reviewParts is what a review of one linked folder's reading is made of, as
// the listing is now: the suggested rulings and which changed since, the
// candidates each decides, and the loose candidates. A save works it out again on the
// document it writes, so both agree.
type reviewParts struct {
	order     []SuggestedRuling
	suggested map[string]SuggestedRuling
	stale     map[string]bool
	byBranch  map[string][]reviewItem
	loose     []reviewItem
	// pairs are the older versions Ori found; inPairs, the folders their
	// picture holds: every one but the one that stays (the newest when none
	// does by default).
	pairs   []versionPair
	inPairs map[string]bool
}

func (d Document) reviewParts(rootID string, reading *FolderReading, index readingIndex) reviewParts {
	parts := reviewParts{suggested: map[string]SuggestedRuling{}, stale: map[string]bool{}, inPairs: map[string]bool{}}
	if s := reading.Suggestion; s != nil {
		for _, ruling := range s.Rulings {
			parts.suggested[ruling.Branch] = ruling
			parts.stale[ruling.Branch] = d.branchFingerprint(rootID, ruling.Branch) != ruling.Fingerprint
			parts.order = append(parts.order, ruling)
		}
	}
	at := index.roots[rootID]
	// A folder a suggested branch would leave out is that picture's, not a
	// pair's.
	parts.pairs = d.versionPairs(rootID, index, func(folder string) bool {
		branch, isSuggested, found := reviewOwner(folder, parts.suggested, at)
		return found && isSuggested && parts.suggested[branch].Verdict == VerdictLeftOut
	})
	for _, pair := range parts.pairs {
		stays := pair.keep
		if stays == "" {
			stays = pair.members[0].folder
		}
		for _, member := range pair.members {
			if member.folder != stays {
				parts.inPairs[member.folder] = true
			}
		}
	}
	parts.byBranch, parts.loose = d.reviewItems(rootID, parts.suggested, at, parts.inPairs)
	return parts
}

// waiting says a suggestion waits for the owner. The older versions Ori
// finds are shown in a review, never one of their own: a folder that looks
// like an older version waits, listed, for the next review.
func (p reviewParts) waiting() bool { return len(p.order) > 0 }

// answering says the owner asked for a read that ended after this folder's
// last saved review, and there is something for them to see: what
// the read found, or what Ori found when it suggested nothing.
func (p reviewParts) answering(reading *FolderReading, askedAt *time.Time) bool {
	return askedAt != nil && (len(p.loose) > 0 || len(p.pairs) > 0) &&
		(reading.LastConfirm == nil || reading.LastConfirm.At.Before(*askedAt))
}

// askedAt is when the newest read the owner asked for ended; nil when none
// has.
func (d Document) askedAt() *time.Time {
	var at *time.Time
	for _, run := range d.ProposalRuns {
		if readRun(run) && run.FinishedAt != nil && (at == nil || run.FinishedAt.After(*at)) {
			finished := *run.FinishedAt
			at = &finished
		}
	}
	return at
}

// reviewView is one linked folder's review of its waiting suggestion and the
// older versions Ori found, or nil when there is neither. shown is how many
// candidates the Home's list shows now.
func (d Document) reviewView(root Root, reading *FolderReading, index readingIndex, shown int, askedAt *time.Time) *ReviewView {
	if reading == nil {
		reading = &FolderReading{RootID: root.ID}
	}
	if root.RevokedAt != nil && reading.Suggestion == nil {
		return nil // Ori looks for older versions in connected folders only.
	}
	parts := d.reviewParts(root.ID, reading, index)
	if !parts.waiting() && (root.RevokedAt != nil || !parts.answering(reading, askedAt)) {
		return nil
	}
	view := &ReviewView{Shown: shown, Pictures: []ReviewPicture{}}
	if s := reading.Suggestion; s != nil {
		created := s.CreatedAt
		view.SuggestionID, view.SuggestedBy, view.CreatedAt = s.ID, s.AgentName, &created
	}
	order, stale, byBranch, loose := parts.order, parts.stale, parts.byBranch, parts.loose
	tickable := func(rulings []SuggestedRuling) []SuggestedRuling {
		return slices.DeleteFunc(slices.Clone(rulings), func(r SuggestedRuling) bool { return stale[r.Branch] })
	}
	finish := func(picture ReviewPicture, rulings []SuggestedRuling) {
		live := tickable(rulings)
		picture.OutOfDate = len(live) == 0
		for _, ruling := range live {
			picture.Rulings = append(picture.Rulings, branchID(root.ID, ruling.Branch))
		}
		if len(live) > 0 {
			picture.Leaves, picture.Returns = d.listDelta(root.ID, index, d.indexWith(index, root.ID, withRulings(live)))
			if picture.Kind == PictureLeftOut {
				_, picture.KeptBack = d.listDelta(root.ID, index, d.indexWith(index, root.ID, func(at *rootReading) {
					for _, ruling := range live {
						at.pins[ruling.Branch] = pinKept
					}
				}))
			}
		}
		view.Count += picture.Count
		view.Pictures = append(view.Pictures, picture)
	}
	// Kept branches, one picture each, in the order they were suggested.
	for _, ruling := range order {
		if ruling.Verdict != VerdictKept {
			continue
		}
		name, inside := branchLabel(root, ruling.Branch)
		picture := ReviewPicture{ID: "kept:" + branchID(root.ID, ruling.Branch), Kind: PictureGroups, Name: name,
			Inside: inside, Level: ruling.GroupLevel, Sentence: ruling.Note, Count: len(byBranch[ruling.Branch])}
		picture.Tiles, picture.MoreTiles = reviewTiles(ruling, byBranch[ruling.Branch])
		finish(picture, []SuggestedRuling{ruling})
	}
	// Left-out branches, one picture for each reason, in the order a reason
	// first appears.
	var reasons []string
	byReason := map[string][]SuggestedRuling{}
	for _, ruling := range order {
		if ruling.Verdict != VerdictLeftOut {
			continue
		}
		if _, ok := byReason[ruling.Reason]; !ok {
			reasons = append(reasons, ruling.Reason)
		}
		byReason[ruling.Reason] = append(byReason[ruling.Reason], ruling)
	}
	for _, reason := range reasons {
		picture := ReviewPicture{ID: "left_out:" + reason, Kind: PictureLeftOut, Reason: reason}
		for _, ruling := range byReason[reason] {
			items := byBranch[ruling.Branch]
			stays := 0
			for _, item := range items {
				if d.Entries[item.entry].Link != nil {
					stays++
				}
			}
			picture.Count += len(items)
			picture.Stays += stays
			if picture.Sentence == "" {
				picture.Sentence = ruling.Note
			}
			if len(picture.Folders) == maxReviewFolders {
				picture.MoreFolders++
				continue
			}
			name, inside := branchLabel(root, ruling.Branch)
			picture.Folders = append(picture.Folders, ReviewFolder{ID: branchID(root.ID, ruling.Branch), Name: name,
				Inside: inside, Count: len(items), Stays: stays, OutOfDate: stale[ruling.Branch]})
		}
		finish(picture, byReason[reason])
	}
	if len(parts.pairs) > 0 {
		picture := ReviewPicture{ID: "pairs", Kind: PicturePairs, Count: len(parts.inPairs), Pairs: make([]ReviewPair, 0, len(parts.pairs))}
		for _, pair := range parts.pairs {
			picture.Pairs = append(picture.Pairs, d.reviewPair(root, index, pair))
		}
		view.Count += picture.Count
		view.Pictures = append(view.Pictures, picture)
	}
	if len(loose) > 0 {
		picture := ReviewPicture{ID: "loose", Kind: PictureLoose, Count: len(loose), Saved: make([]string, 0, len(loose))}
		for _, item := range loose {
			saved := ""
			if !item.observed.FileModifiedAt.IsZero() {
				saved = item.observed.FileModifiedAt.UTC().Format(time.RFC3339)
			}
			picture.Saved = append(picture.Saved, saved)
		}
		slices.Sort(picture.Saved)
		view.LooseDigest = looseDigest(root.ID, loose)
		view.Count += picture.Count
		view.Pictures = append(view.Pictures, picture)
	}
	return view
}

// reviewTiles are a kept branch's groups, largest first: the folder at the
// ruling's group level below the branch, named from the branch down. A
// ruling with no group level is one tile, the branch itself.
func reviewTiles(ruling SuggestedRuling, items []reviewItem) ([]ReviewTile, int) {
	if ruling.GroupLevel == 0 {
		return []ReviewTile{{Name: "", Count: len(items)}}, 0
	}
	ruled := rootReading{rulings: map[string]Ruling{ruling.Branch: {Branch: ruling.Branch, Verdict: VerdictKept,
		GroupLevel: ruling.GroupLevel}}}
	counts := map[string]int{}
	for _, item := range items {
		group, _ := ruled.group(item.folder)
		if group != "" && ruling.Branch != "" {
			group = strings.TrimPrefix(group, ruling.Branch+"/")
		}
		counts[strings.ReplaceAll(group, "/", " / ")]++
	}
	tiles := make([]ReviewTile, 0, len(counts))
	for name, n := range counts {
		tiles = append(tiles, ReviewTile{Name: name, Count: n})
	}
	slices.SortFunc(tiles, func(a, b ReviewTile) int {
		switch {
		case (a.Name == "") != (b.Name == ""):
			if a.Name == "" {
				return 1 // The candidates in no group come last.
			}
			return -1
		case a.Count != b.Count:
			return b.Count - a.Count
		}
		return strings.Compare(a.Name, b.Name)
	})
	if len(tiles) > maxReviewTiles {
		return tiles[:maxReviewTiles], len(tiles) - maxReviewTiles
	}
	return tiles, 0
}
