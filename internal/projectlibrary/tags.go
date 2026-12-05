package projectlibrary

import "sort"

// Song tags (home-songs-style): a few values per song in the owner's own words
// under the Home's declared tags field. Two tags are the same one when their
// TagKey matches; the Home keeps one spelling for it.

// TagUse is one tag in use in a Home and how many songs hold it.
type TagUse struct {
	Value string `json:"value"`
	Count int    `json:"count"`
}

// storedTagValues are the entry's tags, nil when it has none or its stored
// value is not tags in stored form.
func storedTagValues(entry Entry, fieldID string) []string {
	if fieldID == "" {
		return nil
	}
	lines := entry.Fields.Extra[fieldID]
	if !storedTags(lines) {
		return nil
	}
	return append([]string(nil), lines...)
}

// tagTally counts, per tag key, how many of the entries hold each spelling.
type tagTally map[string]map[string]int

func tallyTags(entries []Entry, fieldID string, include func(Entry) bool) tagTally {
	tally := tagTally{}
	for _, entry := range entries {
		if !include(entry) {
			continue
		}
		for _, tag := range storedTagValues(entry, fieldID) {
			tally.add(tag)
		}
	}
	return tally
}

func (tally tagTally) add(tag string) {
	key := TagKey(tag)
	if tally[key] == nil {
		tally[key] = map[string]int{}
	}
	tally[key][tag]++
}

// spelling is the spelling a tag is shown and kept in: the one most of its
// songs hold, the first in natural order on a tie. Every write keeps one
// spelling per tag, so two appear only in a hand-edited library.
func (tally tagTally) spelling(key string) (string, int) {
	best, total, bestCount := "", 0, 0
	for value, count := range tally[key] {
		total += count
		if count > bestCount || count == bestCount && naturalCompare(value, best) < 0 {
			best, bestCount = value, count
		}
	}
	return best, total
}

// TagUses lists the tags in use over every song the Home keeps (not the rows
// a page or a filter shows), most used first.
func (d Document) TagUses(fieldID string) []TagUse {
	if fieldID == "" {
		return nil
	}
	return tallyTags(d.KeptEntries(), fieldID, func(Entry) bool { return true }).uses()
}

// uses lists every tag once, most used first, then in natural order.
func (tally tagTally) uses() []TagUse {
	uses := make([]TagUse, 0, len(tally))
	for key := range tally {
		value, count := tally.spelling(key)
		uses = append(uses, TagUse{Value: value, Count: count})
	}
	sort.Slice(uses, func(i, j int) bool {
		if uses[i].Count != uses[j].Count {
			return uses[i].Count > uses[j].Count
		}
		if c := naturalCompare(uses[i].Value, uses[j].Value); c != 0 {
			return c < 0
		}
		return uses[i].Value < uses[j].Value
	})
	return uses
}

// writesTags reports a tags patch that adds or sets some tag.
func writesTags(tags *TagsPatch) bool {
	return tags != nil && (len(tags.Add) > 0 || tags.Set != nil && len(*tags.Set) > 0)
}

// tagSpeller decides the values one write stores for tags: each one in the
// spelling the Home's other songs already hold for the same tag, or else in
// the first spelling the write gives it, so one write never stores two
// spellings of a tag that is new to the Home. Songs the write changes do not
// count, so changing every song that holds a tag can also change its
// capitals.
type tagSpeller struct {
	tally tagTally
	given map[string]string
}

func newTagSpeller(doc Document, fieldID string, changing map[string]bool) *tagSpeller {
	return &tagSpeller{tally: tallyTags(doc.KeptEntries(), fieldID, func(entry Entry) bool { return !changing[entry.ID] }),
		given: map[string]string{}}
}

func (s *tagSpeller) spell(tags []string) []string {
	if len(tags) == 0 {
		return tags
	}
	kept := make([]string, 0, len(tags))
	for _, tag := range tags {
		key := TagKey(tag)
		if spelled, count := s.tally.spelling(key); count > 0 {
			kept = append(kept, spelled)
			continue
		}
		if first, ok := s.given[key]; ok {
			kept = append(kept, first)
			continue
		}
		s.given[key] = tag
		kept = append(kept, tag)
	}
	return kept
}

// patch is a tags patch with its added or set tags spelled.
func (s *tagSpeller) patch(tags TagsPatch) *TagsPatch {
	tags.Add = s.spell(tags.Add)
	if tags.Set != nil {
		set := s.spell(*tags.Set)
		tags.Set = &set
	}
	return &tags
}
