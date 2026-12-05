package projectlibrary

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The Home's choices follow the folders a picture moves (home-songs-folders
// 3.0). The owner's choices about which folders are songs are kept by place
// (Ruling and ReadingPin, by Branch), so a folder that moves would lose its
// own. For a picture's move each folder's choices move with it, in the same
// write that has the Home's record follow the folder:
//
//   - every choice at or below the folder is kept at its new place, except a
//     ruling that says what the folder it went into now says as a whole (an
//     older version's "left out" inside Older versions): that one is dropped,
//     so the reading shows the folder once, under Older versions;
//   - the folder it went into gets the ruling the picture drew for it, kept
//     for a year and left out for Older versions, recorded the way a confirmed
//     choice is, unless the owner already decided on that folder itself;
//   - a song whose place on the list that would change (one already in that
//     folder, or one no choice covered) gets an exact choice that keeps it as
//     it was.
//
// What the write did is kept on the move's record, item by item, and Undo
// takes it back in the write that has the record follow the folder home: what
// the move added goes when it is still as the move left it, every choice at
// or below the new place goes back with the folder (so the owner's own later
// choice there goes with it), and a dropped ruling comes back. A move that
// stops part-way has changed the choices of the folders that moved and no
// others. A set-up song is never left out, as before.

// foldersNoteKind marks a Home note as a picture's.
const foldersNoteKind = "folders_match"

// foldersChoice is one ruling or pin a note added or dropped, with its place.
type foldersChoice struct {
	Ruling *Ruling     `json:"ruling,omitempty"`
	Pin    *ReadingPin `json:"pin,omitempty"`
}

// foldersNote is what a picture asks for one folder on the way out, and,
// returned, what the write did, kept on the move's record for its Undo.
type foldersNote struct {
	Kind    string `json:"kind"`
	Root    string `json:"root"`
	Into    string `json:"into"`
	Verdict string `json:"verdict"`
	// What the write did: the folder's place before and after, rulings dropped
	// as covered by Into's, Into's ruling when this write added it, and the
	// exact choices added to keep songs as they were.
	From    string          `json:"from,omitempty"`
	To      string          `json:"to,omitempty"`
	Dropped []foldersChoice `json:"dropped,omitempty"`
	Added   *Ruling         `json:"added,omitempty"`
	Kept    []foldersChoice `json:"kept,omitempty"`
}

// foldersMoveNote is the note a picture's move hands the Files side for one
// folder: the linked folder, the folder it goes into and what that one says.
func foldersMoveNote(rootID, into, kind string) json.RawMessage {
	verdict := VerdictKept
	if kind == FoldersKindOlder {
		verdict = VerdictLeftOut
	}
	note, _ := json.Marshal(foldersNote{Kind: foldersNoteKind, Root: rootID, Into: into, Verdict: verdict})
	return note
}

// readFoldersNote reads a Home note that is a picture's, or reports none.
func readFoldersNote(raw json.RawMessage) (foldersNote, bool) {
	if len(raw) == 0 {
		return foldersNote{}, false
	}
	var note foldersNote
	if json.Unmarshal(raw, &note) != nil || note.Kind != foldersNoteKind || note.Root == "" || note.Into == "" ||
		!validBranch(note.Into) || strings.Contains(note.Into, "/") || (note.Verdict != VerdictKept && note.Verdict != VerdictLeftOut) {
		return foldersNote{}, false
	}
	return note, true
}

// renameBranch is branch with the prefix from replaced by to; a branch not at
// or below from is as it was.
func renameBranch(branch, from, to string) string {
	switch {
	case branch == from:
		return to
	case strings.HasPrefix(branch, from+"/"):
		return to + branch[len(from):]
	}
	return branch
}

// entriesUnder lists, by entry ID, the folder in rootID of each entry with a
// folder at or below branch.
func (d Document) entriesUnder(rootID, branch string) map[string]string {
	out := map[string]string{}
	for _, entry := range d.Entries {
		for _, observed := range entry.Observations {
			folder := filepath.ToSlash(observed.RelativeFolder)
			if observed.RootID == rootID && folder != "" && branchHolds(branch, folder) {
				out[entry.ID] = folder
			}
		}
	}
	return out
}

// leftOutByID is each entry's place on the list, by ID.
func (d Document) leftOutByID() map[string]bool {
	index := d.readingIndex()
	out := make(map[string]bool, len(d.Entries))
	for _, entry := range d.Entries {
		out[entry.ID] = index.leftOut(entry)
	}
	return out
}

// keepAsTheyWere adds, for each entry of watch whose place on the list
// changed from was, an exact choice at its folder that puts it back: a kept
// pin, or a left-out ruling. It returns what it added.
func (d *Document) keepAsTheyWere(reading *FolderReading, watch map[string]string, was map[string]bool, at time.Time) []foldersChoice {
	now := d.leftOutByID()
	var added []foldersChoice
	for _, entry := range d.Entries {
		folder, watched := watch[entry.ID]
		if !watched || now[entry.ID] == was[entry.ID] {
			continue
		}
		if was[entry.ID] {
			reading.Rulings = slices.DeleteFunc(reading.Rulings, func(r Ruling) bool { return r.Branch == folder })
			ruling := Ruling{Branch: folder, Verdict: VerdictLeftOut, Reason: ReasonOther, SuggestedBy: "Ori", ConfirmedAt: at}
			reading.Rulings = append(reading.Rulings, ruling)
			added = append(added, foldersChoice{Ruling: &ruling})
			continue
		}
		pin := ReadingPin{Branch: folder, Kind: pinKept, At: at}
		reading.Pins = slices.DeleteFunc(reading.Pins, func(p ReadingPin) bool { return p.Branch == folder })
		reading.Pins = append(reading.Pins, pin)
		added = append(added, foldersChoice{Pin: &pin})
	}
	return added
}

// readingFor is rootID's reading, made when it has none.
func (d *Document) readingFor(rootID string) *FolderReading {
	if reading := d.reading(rootID); reading != nil {
		return reading
	}
	d.Readings = append(d.Readings, FolderReading{SchemaVersion: readingSchemaVersion, RootID: rootID})
	return &d.Readings[len(d.Readings)-1]
}

// followFoldersChoices has the choices follow one folder of a picture's move,
// from from to to in rootID, on doc, whose record already follows it. was is
// each entry's place on the list before the move. It returns what it did.
func (d *Document) followFoldersChoices(note foldersNote, from, to string, was map[string]bool, at time.Time) (foldersNote, error) {
	reading := d.readingFor(note.Root)
	done := foldersNote{Kind: foldersNoteKind, Root: note.Root, Into: note.Into, Verdict: note.Verdict, From: from, To: to}
	// The ruling Into gets, unless the owner decided on that folder itself or
	// cleared this reading: a clear stands until they confirm something again.
	intoPinned := slices.ContainsFunc(reading.Pins, func(p ReadingPin) bool { return p.Branch == note.Into })
	intoRuled := slices.IndexFunc(reading.Rulings, func(r Ruling) bool { return r.Branch == note.Into })
	adding := !intoPinned && intoRuled < 0 && reading.ClearedAt == nil
	reason := ""
	if note.Verdict == VerdictLeftOut {
		reason = ReasonBackup
	}
	covers := func(r Ruling) bool {
		if r.Branch != from || r.Verdict != note.Verdict || r.Reason != reason || r.GroupLevel != 0 {
			return false
		}
		return adding || (intoRuled >= 0 && reading.Rulings[intoRuled].Verdict == note.Verdict && reading.Rulings[intoRuled].Reason == reason)
	}
	rulings := reading.Rulings[:0]
	for _, ruling := range reading.Rulings {
		if covers(ruling) {
			dropped := ruling
			done.Dropped = append(done.Dropped, foldersChoice{Ruling: &dropped})
			continue
		}
		ruling.Branch = renameBranch(ruling.Branch, from, to)
		rulings = append(rulings, ruling)
	}
	reading.Rulings = rulings
	for i := range reading.Pins {
		reading.Pins[i].Branch = renameBranch(reading.Pins[i].Branch, from, to)
	}
	if adding {
		added := Ruling{Branch: note.Into, Verdict: note.Verdict, Reason: reason, SuggestedBy: "Ori", ConfirmedAt: at}
		reading.Rulings = append(reading.Rulings, added)
		done.Added = &added
	}
	done.Kept = d.keepAsTheyWere(reading, d.entriesUnder(note.Root, note.Into), was, at)
	if err := finishFoldersReading(reading); err != nil {
		return foldersNote{}, err
	}
	return done, nil
}

// undoFoldersChoices takes back what followFoldersChoices did for one folder,
// on doc, whose record already follows it home. was is each entry's place on
// the list before the Undo.
func (d *Document) undoFoldersChoices(done foldersNote, was map[string]bool, at time.Time) error {
	reading := d.readingFor(done.Root)
	same := func(a, b Ruling) bool {
		return a.Branch == b.Branch && a.Verdict == b.Verdict && a.Reason == b.Reason && a.GroupLevel == b.GroupLevel &&
			a.Note == b.Note && a.SuggestedBy == b.SuggestedBy && a.ConfirmedAt.Equal(b.ConfirmedAt)
	}
	// What the move added goes, when it is still as the move left it.
	for _, kept := range done.Kept {
		switch {
		case kept.Ruling != nil:
			reading.Rulings = slices.DeleteFunc(reading.Rulings, func(r Ruling) bool { return same(r, *kept.Ruling) })
		case kept.Pin != nil:
			reading.Pins = slices.DeleteFunc(reading.Pins, func(p ReadingPin) bool { return p == *kept.Pin })
		}
	}
	if done.Added != nil {
		reading.Rulings = slices.DeleteFunc(reading.Rulings, func(r Ruling) bool { return same(r, *done.Added) })
	}
	// Every choice at or below the new place goes back with the folder,
	// including one the owner made there after the move.
	if done.From != "" && done.To != "" {
		for i := range reading.Rulings {
			reading.Rulings[i].Branch = renameBranch(reading.Rulings[i].Branch, done.To, done.From)
		}
		for i := range reading.Pins {
			reading.Pins[i].Branch = renameBranch(reading.Pins[i].Branch, done.To, done.From)
		}
	}
	// A ruling the move dropped comes back, unless a choice is there now.
	for _, dropped := range done.Dropped {
		if dropped.Ruling == nil {
			continue
		}
		branch := dropped.Ruling.Branch
		if slices.ContainsFunc(reading.Rulings, func(r Ruling) bool { return r.Branch == branch }) ||
			slices.ContainsFunc(reading.Pins, func(p ReadingPin) bool { return p.Branch == branch }) {
			continue
		}
		reading.Rulings = append(reading.Rulings, *dropped.Ruling)
	}
	// Songs still in Into keep their place on the list (a folder that could
	// not go back stays where it went, as it was).
	d.keepAsTheyWere(reading, d.entriesUnder(done.Root, done.Into), was, at)
	return finishFoldersReading(reading)
}

// finishFoldersReading keeps a reading inside the limits one linked folder
// records and counts the change.
func finishFoldersReading(reading *FolderReading) error {
	if len(reading.Rulings) > maxReadingRulings || len(reading.Pins) > maxReadingPins {
		return ErrReadingFull
	}
	// Two choices of one kind at one place: the later one is the one kept.
	seen := map[string]bool{}
	for i := len(reading.Rulings) - 1; i >= 0; i-- {
		if seen[reading.Rulings[i].Branch] {
			reading.Rulings = slices.Delete(reading.Rulings, i, i+1)
			continue
		}
		seen[reading.Rulings[i].Branch] = true
	}
	seen = map[string]bool{}
	for i := len(reading.Pins) - 1; i >= 0; i-- {
		if seen[reading.Pins[i].Branch] {
			reading.Pins = slices.Delete(reading.Pins, i, i+1)
			continue
		}
		seen[reading.Pins[i].Branch] = true
	}
	reading.Revision++
	return nil
}

// foldersChoicesFor reads a moved item's note and the places, in its linked
// folder, the folder moves between; ok is false for an item that is not a
// picture's or not in that linked folder.
func foldersChoicesFor(doc Document, link workspace.DirectoryReference, item workspace.LinkedMoveItem) (foldersNote, string, string, bool) {
	note, ok := readFoldersNote(item.Home)
	if !ok {
		return foldersNote{}, "", "", false
	}
	base := linkPath(link)
	for _, root := range doc.Roots {
		if root.ID != note.Root {
			continue
		}
		from, inFrom := relativeIn(root.Path, filepath.Join(base, filepath.FromSlash(item.From)))
		to, inTo := relativeIn(root.Path, filepath.Join(base, filepath.FromSlash(item.To)))
		if !inFrom || !inTo || from == "" || to == "" {
			return foldersNote{}, "", "", false
		}
		return note, filepath.ToSlash(from), filepath.ToSlash(to), true
	}
	return foldersNote{}, "", "", false
}
