package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Edit list (tags-by-kind 3.0): the owner changes the Base's list in place.
// Each change is one fenced write checked against the list's own revision
// (R29). Add, move and restore touch the list only, never a song's tags (R22).
// Removing a word songs hold asks first (remove-used-tag): the refusal says how
// many songs hold it, and the owner's yes (a remove carrying that number) takes
// the word off every song the library stores and off the list in the same
// write; its Undo (put_back) puts it back. Only the owner's press reaches it: no
// agent tool, model run or plugin route writes the list or takes a word off
// songs (R10).

// ErrTagListChanged refuses a change made from a page that read an older list
// (another tab, another computer): nothing is merged or overwritten.
var ErrTagListChanged = errors.New("the Base's tag list changed since it was read")

// errTagListRefused ends a write that refuses a change, so nothing is stored.
var errTagListRefused = errors.New("tag list change refused")

// Edit list actions. Restore is the Undo of a removal that took the word off no
// song; put_back is the Undo of one that did.
const (
	TagListActionAdd     = "add"
	TagListActionRemove  = "remove"
	TagListActionMove    = "move"
	TagListActionRestore = "restore"
	TagListActionPutBack = "put_back"
)

// Why an Edit list change did nothing.
const (
	// TagListRefusedInUse: songs hold the word. A remove without IfCount, or
	// with a smaller one than the songs that hold it now, is the question; the
	// refusal carries the number to ask with.
	TagListRefusedInUse = "in_use"
	// TagListRefusedElsewhere: the word is under another kind (R23).
	TagListRefusedElsewhere = "elsewhere"
	// TagListRefusedHere: the word is already under that kind.
	TagListRefusedHere = "here"
	// TagListRefusedMissing: the list does not hold the word.
	TagListRefusedMissing = "missing"
)

// TagListEdit is one owner change: add a word to a kind, remove a word (from
// songs too, once the owner said yes), move a word to another kind (Other
// included), restore a removed word where it was, or put a word back on the
// songs it was taken from and on the list. IfRevision is the list revision the
// page read.
//
// IfCount, on a remove only, is the owner's yes to the question: the number of
// songs it showed. The word comes off the songs when no more kept songs hold it
// now; when more do, nothing is written and the refusal asks again with the new
// number. TakenFrom, on a put_back only, is what the removal returned.
type TagListEdit struct {
	Action     string         `json:"action"`
	Value      string         `json:"value"`
	Kind       string         `json:"kind,omitempty"`
	IfRevision int64          `json:"if_list_revision"`
	IfCount    *int           `json:"if_count,omitempty"`
	TakenFrom  []TagTakenFrom `json:"taken_from,omitempty"`
}

// TagTakenFrom is one song a removal took the word off, as its Undo needs it:
// the song's fields revision the removal left it at, where the word stood among
// its tags, and its spelling there when that is not the list's. It is handed to
// the page that pressed and kept nowhere else, so after the page lets go of its
// Undo nothing about the removal remains but the list's own record.
type TagTakenFrom struct {
	EntryID          string `json:"entry_id"`
	IfFieldsRevision int64  `json:"if_fields_revision"`
	At               int    `json:"at"`
	Value            string `json:"value,omitempty"`
}

// TagListEditResult is what a change did: Refused says why nothing changed
// (with Kind where the word lives, Count how many songs hold it and, for
// in_use, Untagged how many of them hold no other tag), and List is the list as
// it now stands. A removal reports in Count how many kept songs the word came
// off and returns TakenFrom for its Undo; a put_back reports how many kept
// songs got it back. The counts are over the songs the Base keeps; a song a
// reading leaves out changes too but is not counted.
type TagListEditResult struct {
	Refused   string         `json:"refused,omitempty"`
	Value     string         `json:"value"`
	Kind      string         `json:"kind,omitempty"`
	Count     int            `json:"count,omitempty"`
	Untagged  int            `json:"untagged,omitempty"`
	TakenFrom []TagTakenFrom `json:"taken_from,omitempty"`
	List      *TagListView   `json:"list"`
	Replay    bool           `json:"replay,omitempty"`
}

func (l *TagList) revision() int64 {
	if l == nil {
		return 0
	}
	return l.Revision
}

func (l *TagList) clone() *TagList {
	if l == nil {
		return &TagList{}
	}
	return &TagList{Revision: l.Revision, Words: append([]TagListWord(nil), l.Words...),
		Removed: append([]string(nil), l.Removed...)}
}

// place puts the word under kind: the owner's placement, or none when kind is
// the word's own starter kind, where it is drawn anyway. A placement elsewhere
// is dropped first, and the word is no longer removed.
func (l *TagList) place(kinds *projecttemplates.ProjectCardTagKinds, value, kind string) error {
	key := TagKey(value)
	l.drop(key)
	l.Removed = removeTagValue(l.Removed, key)
	if starterOf(kinds, key, kind) {
		return nil
	}
	if len(l.Words) >= maxTagListWords {
		return ErrLimit
	}
	l.Words = append(l.Words, TagListWord{Value: value, Kind: kind})
	return nil
}

func (l *TagList) drop(key string) {
	kept := l.Words[:0:0]
	for _, word := range l.Words {
		if TagKey(word.Value) != key {
			kept = append(kept, word)
		}
	}
	if len(kept) == 0 {
		kept = nil
	}
	l.Words = kept
}

// starterAnywhere reports whether the word is a starter word of any kind.
func starterAnywhere(kinds *projecttemplates.ProjectCardTagKinds, key string) bool {
	for _, kind := range *kinds {
		if starterOf(kinds, key, kind.ID) {
			return true
		}
	}
	return false
}

// tagListEditDigest is a change's digest. A change with no number and no songs
// digests exactly as before removals could ask.
func tagListEditDigest(scope Scope, fieldID string, edit TagListEdit, author string) string {
	text := scope.HomeID + "\x00" + fieldID + "\x00" + edit.Action + "\x00" + TagKey(edit.Value) +
		"\x00" + edit.Kind + "\x00" + strconv.FormatInt(edit.IfRevision, 10) + "\x00" + author
	if edit.IfCount != nil {
		text += "\x00if_count=" + strconv.Itoa(*edit.IfCount)
	}
	if len(edit.TakenFrom) > 0 {
		// The songs as sent, in order: a put_back names them exactly once each.
		encoded, _ := json.Marshal(edit.TakenFrom)
		songs := sha256.Sum256(encoded)
		text += "\x00taken_from=" + hex.EncodeToString(songs[:])
	}
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

// validTakenFrom checks a put_back's songs against the word without any song:
// at least one and at most every song a library holds, each named once, at a
// revision a removal could leave, at a place among a song's tags, and spelled
// as the same tag when a spelling is given.
func validTakenFrom(songs []TagTakenFrom, key string) bool {
	if len(songs) == 0 || len(songs) > maxEntries {
		return false
	}
	seen := make(map[string]bool, len(songs))
	for _, song := range songs {
		if song.EntryID == "" || !validText(song.EntryID, 160) || seen[song.EntryID] || song.IfFieldsRevision < 1 ||
			song.At < 0 || song.At >= MaxTags {
			return false
		}
		if song.Value != "" {
			stored, ok := NormalizeTag(song.Value)
			if !ok || stored != song.Value || TagKey(song.Value) != key {
				return false
			}
		}
		seen[song.EntryID] = true
	}
	return true
}

// keptIDs are the ids of the songs the Base keeps.
func keptIDs(doc *Document) map[string]bool {
	kept := doc.KeptEntries()
	ids := make(map[string]bool, len(kept))
	for _, entry := range kept {
		ids[entry.ID] = true
	}
	return ids
}

// tagHolders counts the kept songs that hold the tag, and how many of them
// hold no other.
func tagHolders(doc *Document, fieldID, key string) (count, alone int) {
	for _, entry := range doc.KeptEntries() {
		tags := storedTagValues(entry, fieldID)
		for _, tag := range tags {
			if TagKey(tag) == key {
				count++
				if len(tags) == 1 {
					alone++
				}
				break
			}
		}
	}
	return count, alone
}

// takeTagOff takes the tag off every song the library stores, a song a
// reading leaves out included, so a later reading cannot bring it back. Each
// changed song's fields move to a new revision with the owner as author, as a
// tag write leaves them, so a page that read the song before is refused, not
// merged; a pass is kept. It returns each song's place for the Undo and how
// many kept songs changed.
func takeTagOff(doc *Document, fieldID, key, spelled, author string, at time.Time) ([]TagTakenFrom, int, error) {
	kept := keptIDs(doc)
	var taken []TagTakenFrom
	count := 0
	for i := range doc.Entries {
		entry := &doc.Entries[i]
		tags := storedTagValues(*entry, fieldID)
		place := -1
		for index, tag := range tags {
			if TagKey(tag) == key {
				place = index
				break
			}
		}
		if place < 0 {
			continue
		}
		fields, err := FieldsPatch{Tags: &TagsPatch{ID: fieldID, Remove: []string{tags[place]}}}.apply(entry.Fields, author, at)
		if err != nil {
			return nil, 0, err
		}
		entry.Fields, entry.Revision = fields, entry.Revision+1
		song := TagTakenFrom{EntryID: entry.ID, IfFieldsRevision: fields.Revision, At: place}
		if tags[place] != spelled {
			song.Value = tags[place]
		}
		taken = append(taken, song)
		if kept[entry.ID] {
			count++
		}
	}
	return taken, count, nil
}

// putTagBack puts the tag back on each song a removal took it off, where it
// stood and as it was spelled there, unless the song changed since (its
// fields revision moved: the word typed back, other tags, eight tags) or is no
// longer in the library; such a song keeps what it has. It returns how many
// kept songs got the tag back.
func putTagBack(doc *Document, fieldID, key, spelled string, songs []TagTakenFrom, author string, at time.Time) (int, error) {
	kept := keptIDs(doc)
	index := make(map[string]int, len(doc.Entries))
	for i := range doc.Entries {
		index[doc.Entries[i].ID] = i
	}
	count := 0
	for _, song := range songs {
		i, ok := index[song.EntryID]
		if !ok {
			continue
		}
		entry := &doc.Entries[i]
		if entry.Fields.Revision != song.IfFieldsRevision {
			continue
		}
		tags := storedTagValues(*entry, fieldID)
		if len(tags) == 0 && len(entry.Fields.Extra[fieldID]) > 0 {
			continue // not tags in stored form: not this Undo's to touch
		}
		holds := false
		for _, tag := range tags {
			holds = holds || TagKey(tag) == key
		}
		if holds || len(tags) >= MaxTags || song.At > len(tags) {
			continue
		}
		value := spelled
		if song.Value != "" {
			value = song.Value
		}
		next := make([]string, 0, len(tags)+1)
		next = append(append(append(next, tags[:song.At]...), value), tags[song.At:]...)
		fields, err := FieldsPatch{Tags: &TagsPatch{ID: fieldID, Set: &next}}.apply(entry.Fields, author, at)
		if err != nil {
			return 0, err
		}
		entry.Fields, entry.Revision = fields, entry.Revision+1
		if kept[entry.ID] {
			count++
		}
	}
	return count, nil
}

// EditTagList applies one Edit list change to the Base's list for a tags
// field that declares kinds. A refusal (in use, elsewhere, already there,
// missing) writes nothing and says why; a page that read an older list gets
// ErrTagListChanged. A retry with the same key changes nothing more (and, for a
// removal, hands back no Undo: its songs were never kept to hand back).
//
// A remove of a word kept songs hold is refused as in_use until the owner's
// yes carries IfCount; then the word comes off every song the library stores
// and off the list in this one write, however many songs that is. A put_back
// puts it back on the songs TakenFrom names, those that did not change since,
// and on the list under Kind, in one write too.
func (s *Store) EditTagList(scope Scope, fieldID string, kinds *projecttemplates.ProjectCardTagKinds, edit TagListEdit,
	key, author string) (TagListEditResult, error) {
	value, ok := NormalizeTag(edit.Value)
	if s == nil || kinds == nil || !extraFieldIDPattern.MatchString(fieldID) || !ok || edit.IfRevision < 0 ||
		key == "" || !validText(key, 160) || author == "" || !validText(author, 160) {
		return TagListEditResult{}, ErrConflict
	}
	edit.Value = value
	if (edit.IfCount != nil && (edit.Action != TagListActionRemove || *edit.IfCount < 0 || *edit.IfCount > maxEntries)) ||
		(len(edit.TakenFrom) > 0) != (edit.Action == TagListActionPutBack) {
		return TagListEditResult{}, ErrConflict
	}
	switch edit.Action {
	case TagListActionAdd:
		if !declaresKind(kinds, edit.Kind) {
			return TagListEditResult{}, ErrConflict
		}
	case TagListActionMove, TagListActionRestore:
		if edit.Kind != TagListOther && !declaresKind(kinds, edit.Kind) {
			return TagListEditResult{}, ErrConflict
		}
	case TagListActionPutBack:
		if (edit.Kind != TagListOther && !declaresKind(kinds, edit.Kind)) || !validTakenFrom(edit.TakenFrom, TagKey(value)) {
			return TagListEditResult{}, ErrConflict
		}
	case TagListActionRemove:
		edit.Kind = ""
	default:
		return TagListEditResult{}, ErrConflict
	}
	doc, err := s.Read(scope)
	if err != nil {
		return TagListEditResult{}, err
	}
	// The list's revision is checked inside the fenced write, after a retry of
	// the same request has replayed.
	result := TagListEditResult{Value: value}
	_, replay, err := s.mutateWithPolicy(scope, doc.Revision,
		operation{key: key, action: "tag_list_edit", digest: tagListEditDigest(scope, fieldID, edit, author)},
		func(state *workspace.AssistantProgramState) bool { return state.PluginAvailable },
		func(current *Document) (string, error) {
			result = TagListEditResult{Value: value}
			if current.TagList.revision() != edit.IfRevision {
				return "", ErrTagListChanged
			}
			uses := current.TagUses(fieldID)
			where, spelled, held := drawTagList(current.TagList, kinds, uses).Where(value)
			refuse := func(reason, kind string) (string, error) {
				result.Refused, result.Kind = reason, kind
				if held {
					result.Value = spelled
				}
				return "", errTagListRefused
			}
			list := current.TagList.clone()
			key := TagKey(value)
			switch edit.Action {
			case TagListActionAdd, TagListActionRestore:
				if held && where == edit.Kind {
					return refuse(TagListRefusedHere, where)
				}
				if held {
					return refuse(TagListRefusedElsewhere, where)
				}
				if err := list.place(kinds, value, edit.Kind); err != nil {
					return "", err
				}
			case TagListActionMove:
				if !held {
					return refuse(TagListRefusedMissing, "")
				}
				if where == edit.Kind {
					return refuse(TagListRefusedHere, where)
				}
				result.Value = spelled
				if err := list.place(kinds, spelled, edit.Kind); err != nil {
					return "", err
				}
			case TagListActionRemove:
				if !held {
					return refuse(TagListRefusedMissing, "")
				}
				// Asked first: the songs that hold it now, against the number the
				// owner said yes to. Fewer go ahead and are reported.
				if count, alone := tagHolders(current, fieldID, key); count > 0 && (edit.IfCount == nil || count > *edit.IfCount) {
					result.Count, result.Untagged = count, alone
					return refuse(TagListRefusedInUse, where)
				}
				result.Value, result.Kind = spelled, where
				taken, count, err := takeTagOff(current, fieldID, key, spelled, author, s.now().UTC())
				if err != nil {
					return "", err
				}
				result.Count, result.TakenFrom = count, taken
				list.drop(key)
				if starterAnywhere(kinds, key) {
					if len(list.Removed) >= maxTagListRemoved {
						return "", ErrLimit
					}
					list.Removed = append(removeTagValue(list.Removed, key), spelled)
				}
			case TagListActionPutBack:
				// Back under the kind it was under, even when a song typed meanwhile
				// shows it elsewhere: nothing about the list changed since (its
				// revision), so this is the list as it was.
				count, err := putTagBack(current, fieldID, key, value, edit.TakenFrom, author, s.now().UTC())
				if err != nil {
					return "", err
				}
				result.Count, result.Kind = count, edit.Kind
				if err := list.place(kinds, value, edit.Kind); err != nil {
					return "", err
				}
			}
			list.Revision++
			current.TagList = list
			return "tag-list:" + strconv.FormatInt(list.Revision, 10), nil
		})
	switch {
	case errors.Is(err, errTagListRefused):
	case err != nil:
		return TagListEditResult{}, err
	}
	result.Replay = replay
	if replay {
		// What the first write did to songs is not kept; a retry reports none.
		result.Count, result.TakenFrom = 0, nil
	}
	after, err := s.Read(scope)
	if err != nil {
		return TagListEditResult{}, err
	}
	result.List = after.TagListView(fieldID, kinds)
	return result, nil
}
