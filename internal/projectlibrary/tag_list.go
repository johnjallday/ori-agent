package projectlibrary

import (
	"regexp"
	"sort"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

// A Base's list of tag words by kind (tags-by-kind). The Home's package may
// declare kinds on its tags field, each with starter words
// (projecttemplates.ProjectCardTagKinds). The Base keeps only what its owner
// changed (TagList); the list a page shows (TagListView) is drawn again on every
// owner read from the declaration, that record and the tags in use, so a later
// release's appended words arrive with no write, a removed starter word stays
// removed, and a word in use is never lost. Every word sits under exactly one
// kind; a word in no declared kind sits under the host's own Other, last.

// Bounds on the owner's record: far more than one person types.
const (
	maxTagListWords   = 256
	maxTagListRemoved = projecttemplates.ProjectCardMaxTagKinds * projecttemplates.ProjectCardMaxTagKindWords
)

// TagListOther is the host's own kind, for every word in no declared kind.
const TagListOther = projecttemplates.ProjectCardOtherTagKind

var tagKindIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// TagList is what the owner changed about the Base's list, stored with its
// song library. Words are the words the owner put under a kind (typed at a
// kind's "+", added or moved in Edit list), in the order put there; Removed
// are the starter words the owner took off the list. Revision changes with
// every change to the list and with nothing else, so an edit made from a page
// that read an older list is refused, while a scan or a tag write is not.
type TagList struct {
	Revision int64         `json:"revision"`
	Words    []TagListWord `json:"words,omitempty"`
	Removed  []string      `json:"removed,omitempty"`
}

// TagListWord is one word the owner placed: its spelling and its kind's id
// (TagListOther for Other).
type TagListWord struct {
	Value string `json:"value"`
	Kind  string `json:"kind"`
}

func (l *TagList) valid() bool {
	if l == nil {
		return true
	}
	if l.Revision < 1 || len(l.Words) > maxTagListWords || len(l.Removed) > maxTagListRemoved {
		return false
	}
	seen := make(map[string]bool, len(l.Words))
	for _, word := range l.Words {
		stored, ok := NormalizeTag(word.Value)
		if !ok || stored != word.Value || seen[TagKey(word.Value)] || !tagKindIDPattern.MatchString(word.Kind) {
			return false
		}
		seen[TagKey(word.Value)] = true
	}
	removed := make(map[string]bool, len(l.Removed))
	for _, value := range l.Removed {
		stored, ok := NormalizeTag(value)
		if !ok || stored != value || removed[TagKey(value)] {
			return false
		}
		removed[TagKey(value)] = true
	}
	return true
}

// TagListView is a Base's list as the owner's pages show it: every declared
// kind in order, then Other when it holds a word. Revision is the list's own
// (0 while the owner has changed nothing), for an Edit list change to send
// back.
type TagListView struct {
	Revision int64         `json:"revision"`
	Kinds    []TagKindView `json:"kinds"`
}

// TagKindView is one kind's row. Label is empty for Other: the page says
// "Other" in its own words.
type TagKindView struct {
	ID    string         `json:"id"`
	Label string         `json:"label,omitempty"`
	Words []TagListEntry `json:"words"`
}

// TagListEntry is one word of a row, in the Base's spelling. Count is how many
// songs hold it; Starter marks a word the package declared under this kind.
type TagListEntry struct {
	Value   string `json:"value"`
	Count   int    `json:"count"`
	Starter bool   `json:"starter,omitempty"`
}

// tagListPlace is where the drawn list puts one word.
type tagListPlace struct {
	kind  string
	value string
}

// TagListView draws the Base's list for its declared kinds; nil when the tags
// field declares none, so such a Base answers exactly as before (R4).
//
// Inside a declared kind: its starter words in declared order (less any the
// owner removed that no song holds, or put under another kind), then the
// owner's words in the order put there. Inside Other: most used first, then
// the owner's words no song holds yet. A word in use that matches a starter
// word sits under that word's kind in the Base's spelling (R7); a word the
// owner put somewhere sits there.
func (d Document) TagListView(fieldID string, kinds *projecttemplates.ProjectCardTagKinds) *TagListView {
	if fieldID == "" || kinds == nil {
		return nil
	}
	uses := d.TagUses(fieldID)
	return drawTagList(d.TagList, kinds, uses)
}

func drawTagList(list *TagList, kinds *projecttemplates.ProjectCardTagKinds, uses []TagUse) *TagListView {
	view := &TagListView{Kinds: make([]TagKindView, 0, len(*kinds)+1)}
	inUse := make(map[string]TagUse, len(uses))
	for _, use := range uses {
		inUse[TagKey(use.Value)] = use
	}
	declared := make(map[string]bool, len(*kinds))
	for _, kind := range *kinds {
		declared[kind.ID] = true
	}
	// The owner's placements, by word; one under a kind this release no longer
	// declares sits under Other.
	placed := map[string]TagListWord{}
	removed := map[string]bool{}
	if list != nil {
		view.Revision = list.Revision
		for _, word := range list.Words {
			if !declared[word.Kind] {
				word.Kind = TagListOther
			}
			placed[TagKey(word.Value)] = word
		}
		for _, value := range list.Removed {
			removed[TagKey(value)] = true
		}
	}
	shown := map[string]bool{}
	entry := func(value string, starter bool) TagListEntry {
		key := TagKey(value)
		shown[key] = true
		if use, ok := inUse[key]; ok {
			return TagListEntry{Value: use.Value, Count: use.Count, Starter: starter}
		}
		return TagListEntry{Value: value, Starter: starter}
	}
	for _, kind := range *kinds {
		row := TagKindView{ID: kind.ID, Label: kind.Label, Words: []TagListEntry{}}
		for _, word := range kind.Words {
			key := TagKey(word)
			if shown[key] {
				continue
			}
			if where, ok := placed[key]; ok && where.Kind != kind.ID {
				continue
			}
			if _, used := inUse[key]; removed[key] && !used {
				if _, back := placed[key]; !back {
					continue
				}
			}
			row.Words = append(row.Words, entry(word, true))
		}
		if list != nil {
			for _, word := range list.Words {
				if key := TagKey(word.Value); word.Kind == kind.ID && !shown[key] {
					row.Words = append(row.Words, entry(word.Value, false))
				}
			}
		}
		view.Kinds = append(view.Kinds, row)
	}
	other := TagKindView{ID: TagListOther, Words: []TagListEntry{}}
	for _, use := range uses { // most used first, as offers are ordered today (R8)
		key := TagKey(use.Value)
		if shown[key] {
			continue
		}
		if where, ok := placed[key]; ok && where.Kind != TagListOther {
			continue // drawn under its kind already; cannot happen, kept for safety
		}
		other.Words = append(other.Words, entry(use.Value, false))
	}
	if list != nil {
		var unused []TagListEntry
		for _, word := range placed {
			if key := TagKey(word.Value); word.Kind == TagListOther && !shown[key] {
				unused = append(unused, entry(word.Value, false))
			}
		}
		sort.Slice(unused, func(i, j int) bool { return naturalCompare(unused[i].Value, unused[j].Value) < 0 })
		other.Words = append(other.Words, unused...)
	}
	if len(other.Words) > 0 {
		view.Kinds = append(view.Kinds, other)
	}
	return view
}

// drawListFor draws the list from tags already tallied; nil without kinds.
func drawListFor(fieldID string, kinds *projecttemplates.ProjectCardTagKinds, list *TagList, uses []TagUse) *TagListView {
	if fieldID == "" || kinds == nil {
		return nil
	}
	return drawTagList(list, kinds, uses)
}

// listCandidates are the words a song's name may turn on in a round: the tags
// in use, most used first as before, then every other word of the list in
// list order (R13), so a new Base's first round finds starter words too.
func listCandidates(uses []TagUse, view *TagListView) []TagUse {
	candidates := append([]TagUse(nil), uses...)
	seen := make(map[string]bool, len(uses))
	for _, use := range uses {
		seen[TagKey(use.Value)] = true
	}
	for _, value := range view.values() {
		if key := TagKey(value); !seen[key] {
			seen[key] = true
			candidates = append(candidates, TagUse{Value: value})
		}
	}
	return candidates
}

// Where reports the kind a word sits under in the drawn list, and its
// spelling there; ok is false for a word the list does not hold.
func (v *TagListView) Where(value string) (kind, spelled string, ok bool) {
	if v == nil {
		return "", "", false
	}
	key := TagKey(value)
	for _, row := range v.Kinds {
		for _, word := range row.Words {
			if TagKey(word.Value) == key {
				return row.ID, word.Value, true
			}
		}
	}
	return "", "", false
}

// values lists every word of the list once, kinds in order.
func (v *TagListView) values() []string {
	if v == nil {
		return nil
	}
	var values []string
	for _, row := range v.Kinds {
		for _, word := range row.Words {
			values = append(values, word.Value)
		}
	}
	return values
}

// TagListAdd is a word typed at a kind's "+" and used in the same tag write
// (R16): when the write saves it on a song, the word is recorded under Kind
// unless the list already holds it somewhere (R17: it stays where it is). A
// starter word the owner removed comes back, under Kind (R18).
type TagListAdd struct {
	Value string `json:"value"`
	Kind  string `json:"kind"`
}

// applyListAdds records the typed words a tag write saved. saved holds, by tag
// key, the spelling the write stored on at least one song. It changes only the
// list; it reports whether it changed it.
func applyListAdds(doc *Document, fieldID string, kinds *projecttemplates.ProjectCardTagKinds,
	adds []TagListAdd, saved map[string]string, before []TagUse) bool {
	if len(adds) == 0 || kinds == nil {
		return false
	}
	view := drawTagList(doc.TagList, kinds, before)
	list := doc.TagList
	changed := false
	for _, add := range adds {
		key := TagKey(add.Value)
		spelled, ok := saved[key]
		if !ok {
			continue // no song got it: nothing to record
		}
		if _, _, held := view.Where(spelled); held {
			continue
		}
		if list == nil {
			list = &TagList{}
		}
		list.Removed = removeTagValue(list.Removed, key)
		if len(list.Words) >= maxTagListWords {
			continue // the word is on its songs; it sits under Other
		}
		if !starterOf(kinds, key, add.Kind) {
			list.Words = append(list.Words, TagListWord{Value: spelled, Kind: add.Kind})
		}
		changed = true
		view = drawTagList(list, kinds, before)
	}
	if changed {
		list.Revision++
		doc.TagList = list
	}
	return changed
}

// starterOf reports whether the word is one of the starter words of kind.
func starterOf(kinds *projecttemplates.ProjectCardTagKinds, key, kind string) bool {
	for _, declared := range *kinds {
		if declared.ID != kind {
			continue
		}
		for _, word := range declared.Words {
			if TagKey(word) == key {
				return true
			}
		}
	}
	return false
}

func removeTagValue(values []string, key string) []string {
	kept := values[:0:0]
	for _, value := range values {
		if TagKey(value) != key {
			kept = append(kept, value)
		}
	}
	if len(kept) == 0 {
		return nil
	}
	return kept
}

// validListAdds checks typed words against the declaration: each a tag, under a
// declared kind (Other has no "+"), no word twice, and each one the write adds.
func validListAdds(adds []TagListAdd, kinds *projecttemplates.ProjectCardTagKinds, written map[string]bool) bool {
	if len(adds) == 0 {
		return true
	}
	if kinds == nil || len(adds) > MaxTags*MaxBulkEntries {
		return false
	}
	seen := make(map[string]bool, len(adds))
	for _, add := range adds {
		stored, ok := NormalizeTag(add.Value)
		key := TagKey(add.Value)
		if !ok || stored != add.Value || seen[key] || !written[key] || !declaresKind(kinds, add.Kind) {
			return false
		}
		seen[key] = true
	}
	return true
}

func declaresKind(kinds *projecttemplates.ProjectCardTagKinds, id string) bool {
	for _, kind := range *kinds {
		if kind.ID == id {
			return true
		}
	}
	return false
}
