package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"sort"
	"strings"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A tagging round (home-songs-tagging): the owner goes through the songs that
// have no tags, a batch at a time, and stops whenever they like. Nothing about
// the round is stored but the songs the owner passed (Entry.TagsPassedAt), so
// the server draws it again on every read, from every song the Home keeps:
// the same read on another computer opens the same batch, a song tagged
// elsewhere is simply not in the next one, and a song a reading leaves out is
// never in one. Ori goes by folders, save dates and the facts it read; no
// model and no manager is part of a round, and only the owner's press writes.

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
}

// TagBatch is up to TagRoundBatch songs with no tags from one group, newest
// saved first. Label is the folder's name or the year; FolderLabel also names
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
	FromName []string `json:"from_name,omitempty"`
}

// toTag reports a song a round goes through: no tags in the field, not passed.
func toTag(entry Entry, fieldID string) bool {
	return len(storedTagValues(entry, fieldID)) == 0 && entry.TagsPassedAt == nil
}

// songsToTag counts the kept songs a round goes through, or 0 without a tags
// field.
func (d Document) songsToTag(fieldID string) int {
	if fieldID == "" {
		return 0
	}
	count := 0
	for _, entry := range d.KeptEntries() {
		if toTag(entry, fieldID) {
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
	rows                      []TagRoundRow
}

// TagRound reads the round for the Home's tags field, years read in the
// viewer's zone as Group by Year reads them. Groups come newest first by the
// newest save of any song in them, tagged or not, so tagging part of a folder
// never moves it; a group with no save date comes last.
func (s *Store) TagRound(scope Scope, fieldID, timeZone string) (TagRound, error) {
	if !extraFieldIDPattern.MatchString(fieldID) || (timeZone != "" && !timeZoneName.MatchString(timeZone)) {
		return TagRound{}, ErrConflict
	}
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return TagRound{}, err
	}
	round := TagRound{Tags: doc.TagUses(fieldID), Revision: doc.Revision}
	uses := round.Tags
	groups := s.roundGroups(scope, doc, state, fieldID, timeZone, func(entry Entry) bool {
		switch {
		case len(storedTagValues(entry, fieldID)) > 0:
			return false
		case entry.TagsPassedAt != nil:
			round.Passed++
			return false
		}
		round.Left++
		return true
	})
	for _, group := range groups {
		if len(group.rows) == 0 {
			continue
		}
		batch := &TagBatch{By: group.by, Label: group.label, Left: len(group.rows),
			Rows: group.rows[:min(TagRoundBatch, len(group.rows))]}
		if group.by == TagBatchFolder {
			for _, other := range groups {
				if other.key != group.key && other.by == TagBatchFolder && strings.EqualFold(other.label, group.label) {
					batch.FolderLabel = group.rootLabel
					break
				}
			}
		}
		folder := ""
		if group.by == TagBatchFolder {
			folder = group.label
		}
		for i := range batch.Rows {
			batch.Rows[i].FromName = tagsFromName(batch.Rows[i].Name, folder, uses)
		}
		round.Batch = batch
		break
	}
	return round, nil
}

// roundGroups puts every kept song in its group, in round order; draw says
// whether a song is one to go through.
func (s *Store) roundGroups(scope Scope, doc Document, state *workspace.AssistantProgramState, fieldID, timeZone string,
	draw func(Entry) bool) []*roundGroup {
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
	var order []*roundGroup
	for _, entry := range doc.KeptEntries() {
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
			order = append(order, group)
		}
		if group.newest == nil || savedAfter(row, *group.newest) {
			kept := row
			group.newest = &kept
		}
		if draw(entry) {
			group.rows = append(group.rows, TagRoundRow{SearchRow: row})
		}
	}
	sort.SliceStable(order, func(i, j int) bool {
		a, b := order[i], order[j]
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
	for _, group := range order {
		sort.SliceStable(group.rows, func(i, j int) bool { return savedAfter(group.rows[i].SearchRow, group.rows[j].SearchRow) })
	}
	return order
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
