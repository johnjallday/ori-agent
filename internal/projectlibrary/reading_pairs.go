package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// Older versions, found by Ori with no model: folders in one place whose names
// differ only by a version mark ("v2", "old", "copy", "(2)", a date or a
// number), the earlier save being the older version. A pair is only ever
// suggested: the owner confirms it in a review, and a folder that looks like an
// older version after a later scan waits for them. Which word marks a version
// is not the installed package's; it is the host's and the same for every
// kind of Home.

const (
	// sameSaveTime: two saves this close cannot say which is older.
	sameSaveTime = time.Minute
	// maxVersionMarks bounds how many marks are taken off one name.
	maxVersionMarks = 3
	// PairWhySameTime, PairWhySeveral and PairWhySetUp say why a pair keeps
	// every folder until the owner chooses.
	PairWhySameTime = "same_time"
	PairWhySeveral  = "several"
	PairWhySetUp    = "set_up"
)

var (
	// A mark in brackets at the end: "(2)", "[old]", "(v3)".
	bracketMark = regexp.MustCompile(`^(.*?)[\s._-]*[(\[]\s*(v\d+(?:[._]\d+)*|ver\.?\s*\d+|version\s*\d+|rev\s*\d+|old|older|backup|bak|copy(?:\s*\d+)?|archive|autosave|\d{1,3})\s*[)\]]$`)
	// A version word or number after a separator.
	wordMark = regexp.MustCompile(`^(.*?)[\s._-]+(v\d+(?:[._]\d+)*|ver\.?\s*\d+|version\s*\d+|rev\s*\d+|old|older|backup|bak|copy(?:\s*\d+)?|archive|autosave)$`)
	// A date: 2024-05-01, 2024.05.01, 20240501, 240501.
	dateMark = regexp.MustCompile(`^(.*?)[\s._-]+(\d{4}[-._]\d{2}[-._]\d{2}|\d{8}|\d{6})$`)
	// A bare number: counts only beside a name without one.
	bareMark = regexp.MustCompile(`^(.*?)[\s._-]+(\d{1,3})$`)
)

// sequenceWords number a part of something, not a version: "Part 2" is not an
// older "Part 1".
var sequenceWords = map[string]bool{"part": true, "pt": true, "chapter": true, "ch": true, "movement": true,
	"mvt": true, "act": true, "scene": true, "episode": true, "ep": true, "vol": true, "volume": true, "no": true,
	"number": true, "side": true, "disc": true, "cd": true, "book": true, "day": true, "week": true, "phase": true,
	"level": true, "stage": true, "round": true, "take": true, "session": true, "lesson": true}

// versionStem is a folder name without the version marks at its end. marked
// says a version word, bracket or date was taken off; bare that only a plain
// number was.
func versionStem(name string) (stem string, marked, bare bool) {
	stem = strings.Join(strings.Fields(strings.ToLower(name)), " ")
	// What is left must still be a name: it holds a letter.
	named := func(m []string) bool {
		return m != nil && strings.IndexFunc(m[1], unicode.IsLetter) >= 0
	}
	for range maxVersionMarks {
		if m := bracketMark.FindStringSubmatch(stem); named(m) {
			stem, marked = m[1], true
			continue
		}
		if m := wordMark.FindStringSubmatch(stem); named(m) {
			stem, marked = m[1], true
			continue
		}
		if m := dateMark.FindStringSubmatch(stem); named(m) {
			stem, marked = m[1], true
			continue
		}
		if m := bareMark.FindStringSubmatch(stem); named(m) {
			words := strings.Fields(m[1])
			if sequenceWords[words[len(words)-1]] {
				break
			}
			stem, bare = m[1], true
			continue
		}
		break
	}
	return strings.Trim(stem, " ._-"), marked, bare && !marked
}

// versionMember is one folder of a pair.
type versionMember struct {
	entry    int
	folder   string
	observed Observation
	marked   bool
	bare     bool
}

// versionPair is two or more folders in one place that differ only by a
// version mark. keep is the folder that stays by default, "" for none: why
// says the owner chooses.
type versionPair struct {
	id      string
	members []versionMember // newest first
	keep    string
	why     string
}

func (m versionMember) saved() time.Time { return m.observed.FileModifiedAt }

// versionPairs finds a linked folder's older versions among the candidates the
// Home lists now. A folder the owner decided on (an exact choice or ruling) or
// held by skip is not a member; a pair is shown while one of its folders that
// could leave is not decided.
func (d Document) versionPairs(rootID string, index readingIndex, skip func(folder string) bool) []versionPair {
	at := index.roots[rootID]
	type place struct{ parent, stem string }
	groups := map[place][]versionMember{}
	var order []place
	for i, entry := range d.Entries {
		if index.leftOut(entry) {
			continue
		}
		for _, observed := range entry.Observations {
			// Project folders listed side by side share their folder: they are
			// never versions of one another by its name.
			if observed.RootID != rootID || !usableObservation(observed) || observed.Project != nil {
				continue
			}
			folder := filepath.ToSlash(observed.RelativeFolder)
			if folder == "" || (skip != nil && skip(folder)) {
				continue
			}
			parent, _ := parentBranch(folder)
			stem, marked, bare := versionStem(folder[strings.LastIndexByte(folder, '/')+1:])
			if stem == "" {
				continue
			}
			key := place{parent: parent, stem: stem}
			if _, ok := groups[key]; !ok {
				order = append(order, key)
			}
			groups[key] = append(groups[key], versionMember{entry: i, folder: folder, observed: observed, marked: marked, bare: bare})
		}
	}
	var pairs []versionPair
	for _, key := range order {
		members := groups[key]
		if len(members) < 2 {
			continue
		}
		// A version word, bracket or date marks a version; a plain number does
		// only beside the same name without one: "Beat 1" and "Beat 2" are two
		// things, and so are two names that differ only in case.
		plain, worded, bare := false, false, false
		for _, member := range members {
			plain = plain || (!member.marked && !member.bare)
			worded = worded || member.marked
			bare = bare || member.bare
		}
		if !worded && (!plain || !bare) {
			continue
		}
		open := false
		for _, member := range members {
			_, pinned := at.pins[member.folder]
			_, ruled := at.rulings[member.folder]
			open = open || (!pinned && !ruled && d.Entries[member.entry].Link == nil)
		}
		if !open {
			continue
		}
		slices.SortFunc(members, func(a, b versionMember) int {
			if c := b.saved().Compare(a.saved()); c != 0 {
				return c
			}
			return strings.Compare(a.folder, b.folder)
		})
		pair := versionPair{members: members}
		switch {
		case len(members) > 2:
			pair.why = PairWhySeveral
		case members[0].saved().IsZero() || members[1].saved().IsZero() ||
			members[0].saved().Sub(members[1].saved()) < sameSaveTime:
			pair.why = PairWhySameTime
		case d.Entries[members[1].entry].Link != nil:
			pair.why = PairWhySetUp
		default:
			pair.keep = members[0].folder
		}
		pair.id = versionPairID(rootID, members)
		pairs = append(pairs, pair)
	}
	return pairs
}

// versionPairID names a pair by its folders, their identities and saves, so a
// pair that changed since it was shown is not taken for the same one.
func versionPairID(rootID string, members []versionMember) string {
	rows := make([]string, 0, len(members))
	for _, member := range members {
		rows = append(rows, member.folder+"\x00"+member.observed.FileIdentity+"\x00"+
			strconv.FormatInt(member.saved().Unix(), 10))
	}
	slices.Sort(rows)
	sum := sha256.Sum256([]byte("pair\x00" + rootID + "\x00" + strings.Join(rows, "\x01")))
	return "p_" + hex.EncodeToString(sum[:])[:readingIDHexCharacters]
}
