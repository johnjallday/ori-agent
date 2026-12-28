package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A tagging round (home-songs-tagging): the owner goes through the songs that
// have no tags, a batch at a time, and stops whenever they like. Nothing about
// the round is stored but the songs the owner passed (Entry.TagsPassedAt), so
// the server draws it again on every read, from every song the Home keeps:
// the same read on another computer opens the same batch, a song tagged
// elsewhere is simply not in the next one, and a song a reading leaves out is
// never in one. Drawing a round never calls a model. The owner can separately
// ask the lead for words for this batch; only Save writes tags.

// TagRoundBatch is the most songs one batch shows.
const TagRoundBatch = 8

// What a batch's songs share: a folder, or for songs in no folder the year
// they were last saved, or no save date at all.
const (
	TagBatchFolder  = "folder"
	TagBatchYear    = "year"
	TagBatchUndated = "undated"
)

// TagRound is the round as it stands: how many songs are still to go
// through, how many were passed (and still have no tags), the batch to show
// next, and the tags in use.
type TagRound struct {
	Left     int       `json:"left"`
	Passed   int       `json:"passed"`
	Batch    *TagBatch `json:"batch,omitempty"`
	Tags     []TagUse  `json:"tags,omitempty"`
	Revision int64     `json:"revision"`
	// TagList is the Base's list of words by kind, when its tags field
	// declares kinds (tags-by-kind).
	TagList *TagListView `json:"tag_list,omitempty"`
}

// TagBatch is up to TagRoundBatch consecutive songs from one group in the
// sitting's queue. Label is the folder's name or the year; FolderLabel also names
// the linked folder when another folder in the Home has the same name. Left
// is how many songs of the group are still to go through, these included.
type TagBatch struct {
	By          string        `json:"by"`
	Label       string        `json:"label,omitempty"`
	FolderLabel string        `json:"folder_label,omitempty"`
	Left        int           `json:"left"`
	Rows        []TagRoundRow `json:"rows"`
}

// TagRoundRow is a song of a batch: the list's row, with the tags in use that
// its own name or its folder's name already says (FromName), which the round
// shows on until the owner turns them off.
type TagRoundRow struct {
	SearchRow
	EntryRevision int64    `json:"entry_revision"`
	FromName      []string `json:"from_name,omitempty"`
}

// songsToTag counts every kept song with no tags, regardless of its last pass,
// or 0 without a tags field.
func (d Document) songsToTag(fieldID string) int {
	if fieldID == "" {
		return 0
	}
	count := 0
	for _, entry := range d.KeptEntries() {
		if len(storedTagValues(entry, fieldID)) == 0 {
			count++
		}
	}
	return count
}

// roundGroup is one group of the Home's kept songs: every song in it counts
// for its order, only the songs still to go through are drawn.
type roundGroup struct {
	key, by, label, rootLabel string
	newest                    *SearchRow
	left                      int
}

type roundCandidate struct {
	row      SearchRow
	revision int64
	group    *roundGroup
	passedAt time.Time // zero sorts never-passed songs first
	first    bool      // a new song or a listed song with matching tags
	matches  []string
}

// TagRound reads a sitting without storing it. Passes before startedAt go to
// the back, oldest first; passes at or after it are done for this sitting.
// A zero boundary retains the original API's never-passed-only behavior.
func (s *Store) TagRound(scope Scope, fieldID, timeZone string, startedAt time.Time) (TagRound, error) {
	return s.TagRoundByKind(scope, fieldID, nil, timeZone, startedAt)
}

// TagRoundByKind is TagRound for a tags field that may declare kinds: the
// round then carries the Base's list, and a song's own name or folder turns on
// any word of that list, starter words included (tags-by-kind R13).
func (s *Store) TagRoundByKind(scope Scope, fieldID string, kinds *projecttemplates.ProjectCardTagKinds, timeZone string,
	startedAt time.Time) (TagRound, error) {
	return s.tagRound(scope, fieldID, kinds, timeZone, startedAt, "")
}

// TagRoundNewFirst is TagRoundByKind for a round opened from the lead's line
// about new songs with no tags (lead-brings-up-tags): the songs the newest
// scan created that still have no tags and no pass come first, in the round's
// own order among themselves and never in a batch with other songs; the rest
// follows in its own order. Nothing about the order is stored: each read draws
// it again, so a song tagged or passed meanwhile simply leaves it.
func (s *Store) TagRoundNewFirst(scope Scope, fieldID string, kinds *projecttemplates.ProjectCardTagKinds, timeZone string,
	startedAt time.Time) (TagRound, error) {
	return s.tagRound(scope, fieldID, kinds, timeZone, startedAt, "new")
}

// ListedTagRound reviews only untagged songs with a live source.
// Name matches lead, retaining the usual folder grouping and passes.
func (s *Store) ListedTagRound(scope Scope, fieldID string, kinds *projecttemplates.ProjectCardTagKinds, timeZone string, startedAt time.Time) (TagRound, error) {
	return s.tagRound(scope, fieldID, kinds, timeZone, startedAt, "listed")
}

func (s *Store) tagRound(scope Scope, fieldID string, kinds *projecttemplates.ProjectCardTagKinds, timeZone string,
	startedAt time.Time, mode string) (TagRound, error) {
	if !extraFieldIDPattern.MatchString(fieldID) || (timeZone != "" && !timeZoneName.MatchString(timeZone)) {
		return TagRound{}, ErrConflict
	}
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return TagRound{}, err
	}
	return s.drawTagRound(scope, doc, state, fieldID, kinds, timeZone, startedAt, mode), nil
}

// drawTagRound also lets an ask check the batch and build its reference from
// one snapshot, without accepting names, facts or list words from the client.
func (s *Store) drawTagRound(scope Scope, doc Document, state *workspace.AssistantProgramState, fieldID string,
	kinds *projecttemplates.ProjectCardTagKinds, timeZone string, startedAt time.Time, mode string) TagRound {
	round := TagRound{Tags: doc.TagUses(fieldID), Revision: doc.Revision}
	round.TagList = drawListFor(fieldID, kinds, doc.TagList, round.Tags)
	known := round.Tags
	if round.TagList != nil {
		known = listCandidates(round.Tags, round.TagList)
	}
	var first map[string]bool
	if mode == "new" {
		first = doc.newSongsToTag(state, fieldID)
	}
	var listed *listingLabels
	if mode == "listed" {
		listed = newListingLabels(doc, state, known)
	}
	groups, songs, passed := s.roundCandidates(scope, doc, state, fieldID, timeZone, startedAt, first, listed)
	round.Left, round.Passed = len(songs), passed
	if len(songs) == 0 {
		return round
	}
	group := songs[0].group
	batch := &TagBatch{By: group.by, Label: group.label, Left: group.left}
	folder := ""
	if group.by == TagBatchFolder {
		folder = group.label
		for _, other := range groups {
			if other != group && other.by == TagBatchFolder && strings.EqualFold(other.label, folder) {
				batch.FolderLabel = group.rootLabel
				break
			}
		}
	}
	for _, song := range songs[:min(TagRoundBatch, len(songs))] {
		if song.group != group || song.passedAt.IsZero() != songs[0].passedAt.IsZero() || song.first != songs[0].first {
			break // never mix fresh songs with the pass queue, or new songs with the rest, in one batch
		}
		picks := song.matches
		if listed == nil {
			picks = tagsFromName(song.row.Name, folder, known)
		}
		batch.Rows = append(batch.Rows, TagRoundRow{SearchRow: song.row, EntryRevision: song.revision, FromName: picks})
	}
	round.Batch = batch
	return round
}

func (s *Store) roundCandidates(scope Scope, doc Document, state *workspace.AssistantProgramState, fieldID, timeZone string,
	startedAt time.Time, first map[string]bool, listed *listingLabels) (map[string]*roundGroup, []roundCandidate, int) {
	linked := make(map[string]bool, len(state.LinkedProjectIDs))
	for _, id := range state.LinkedProjectIDs {
		linked[id] = true
	}
	roots := make(map[string]Root, len(doc.Roots))
	for _, root := range doc.Roots {
		roots[root.ID] = root
	}
	inactive := make(map[string]bool, len(state.ProjectLibraryInactiveRoots))
	for _, id := range state.ProjectLibraryInactiveRoots {
		inactive[id] = true
	}
	factsOn := state.GetSongDetailsConsent().Active()
	index := doc.readingIndex()
	location := groupLocation(timeZone)
	byKey := map[string]*roundGroup{}
	var songs []roundCandidate
	passed := 0
	for _, entry := range doc.KeptEntries() {
		if listed != nil && !listed.has(entry) {
			continue
		}
		row := s.projectSearchRowInRoot(scope, entry, roots, linked, inactive, "", factsOn)
		source := uniqueFolderSource(entry, roots, inactive, "")
		row.setGroup(source, index)
		row.ownerPlace(entry, source, roots, index, fieldID)
		group := &roundGroup{by: TagBatchUndated, key: TagBatchUndated}
		if section := sourceSection(folderHeadingSource(entry, roots, inactive, ""), roots, index); section != nil {
			group = &roundGroup{by: TagBatchFolder, key: "folder:" + section.ID, label: section.Label,
				rootLabel: section.RootLabel}
		} else if year := yearHeading(row.LastSavedAt, location); year != HeadingNone {
			group = &roundGroup{by: TagBatchYear, key: "year:" + year, label: year}
		}
		if known := byKey[group.key]; known != nil {
			group = known
		} else {
			byKey[group.key] = group
		}
		if group.newest == nil || savedAfter(row, *group.newest) {
			kept := row
			group.newest = &kept
		}
		if len(row.Tags) != 0 {
			continue
		}
		song := roundCandidate{group: group, row: row, revision: entry.Revision, first: first[entry.ID]}
		if listed != nil && entry.TagsPassedAt == nil {
			song.matches = listed.match(row.Name, listed.folder(entry))
			song.first = len(song.matches) > 0
		}
		if at := entry.TagsPassedAt; at != nil {
			if !at.Before(startedAt) {
				passed++
				continue
			}
			song.passedAt = *at
		}
		group.left++
		songs = append(songs, song)
	}
	sort.Slice(songs, func(i, j int) bool {
		x, y := songs[i], songs[j]
		if x.first != y.first {
			return x.first
		}
		if !x.passedAt.Equal(y.passedAt) {
			return x.passedAt.Before(y.passedAt)
		}
		a, b := x.group, y.group
		if a == b {
			return savedAfter(x.row, y.row)
		}
		if (a.newest.LastSavedAt == nil) != (b.newest.LastSavedAt == nil) {
			return a.newest.LastSavedAt != nil
		}
		if a.newest.LastSavedAt != nil && !a.newest.LastSavedAt.Equal(*b.newest.LastSavedAt) {
			return a.newest.LastSavedAt.After(*b.newest.LastSavedAt)
		}
		if c := naturalCompare(a.label, b.label); c != 0 {
			return c < 0
		}
		return a.key < b.key
	})
	return byKey, songs, passed
}

// savedAfter orders songs newest saved first, a song with no save date last,
// then by name and ID.
func savedAfter(a, b SearchRow) bool {
	if (a.LastSavedAt == nil) != (b.LastSavedAt == nil) {
		return a.LastSavedAt != nil
	}
	if a.LastSavedAt != nil && !a.LastSavedAt.Equal(*b.LastSavedAt) {
		return a.LastSavedAt.After(*b.LastSavedAt)
	}
	if c := naturalCompare(a.Name, b.Name); c != 0 {
		return c < 0
	}
	return a.ID < b.ID
}

// nameWords are a name's words for matching a tag: lower-cased, every run of
// characters that are not letters or digits a break between words, so
// "Lo-Fi idea 3" is lo, fi, idea, 3.
func nameWords(value string) []string {
	return strings.FieldsFunc(strings.ToLower(value), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
}

// holdsWords reports whether words hold want as whole words, in order and
// side by side; a tag is never found inside a longer word.
func holdsWords(words, want []string) bool {
	for i := 0; len(want) > 0 && i+len(want) <= len(words); i++ {
		if slices.Equal(words[i:i+len(want)], want) {
			return true
		}
	}
	return false
}

// tagsFromName are the tags in use (in the Home's spelling, most used first)
// that the song's own name or its folder's name holds as whole words, capitals
// and punctuation aside: "lo fi" in "lo-fi idea 3", never "beat" in
// "heartbeat". Ori matches over the saved listing only; it makes up no word,
// and a Home with no tags in use has nothing to suggest.
func tagsFromName(name, folder string, uses []TagUse) []string {
	if len(uses) == 0 {
		return nil
	}
	own, place := nameWords(name), nameWords(folder)
	var found []string
	for _, use := range uses {
		want := nameWords(use.Value)
		if len(want) > 0 && (holdsWords(own, want) || holdsWords(place, want)) {
			found = append(found, use.Value)
			if len(found) == MaxTags {
				break
			}
		}
	}
	return found
}

// tagRoundDigest is the again request's digest.
func tagRoundDigest(scope Scope, fieldID, author string) string {
	sum := sha256.Sum256([]byte(scope.HomeID + "\x00" + fieldID + "\x00" + author))
	return hex.EncodeToString(sum[:])
}

// AgainTagRound takes back every pass of a kept song that still has no tags,
// so a round goes through them again; it returns how many. Tagged songs keep
// what they have. A retry with the same key changes nothing more.
func (s *Store) AgainTagRound(scope Scope, fieldID, key, author string) (int, bool, error) {
	if s == nil || !extraFieldIDPattern.MatchString(fieldID) || key == "" || !validText(key, 160) ||
		author == "" || !validText(author, 160) {
		return 0, false, ErrConflict
	}
	doc, err := s.Read(scope)
	if err != nil {
		return 0, false, err
	}
	cleared := 0
	_, replay, err := s.mutateWithPolicy(scope, doc.Revision,
		operation{key: key, action: "tags_round_again", digest: tagRoundDigest(scope, fieldID, author)},
		func(state *workspace.AssistantProgramState) bool { return state.PluginAvailable },
		func(current *Document) (string, error) {
			cleared = 0
			for i := range current.Entries {
				entry := &current.Entries[i]
				if entry.TagsPassedAt == nil || len(storedTagValues(*entry, fieldID)) > 0 || current.LeftOut(*entry) {
					continue
				}
				entry.TagsPassedAt = nil
				cleared++
			}
			return "tags-round-again", nil
		})
	if err != nil {
		return 0, false, err
	}
	if replay {
		return 0, true, nil
	}
	return cleared, false, nil
}
