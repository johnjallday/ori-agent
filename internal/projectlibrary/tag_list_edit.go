package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strconv"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Edit list (tags-by-kind 3.0): the owner changes the Base's list in place.
// Each change is one fenced write that touches the list only, never a song's
// tags (R22), checked against the list's own revision (R29). Only the owner's
// press reaches it: no agent tool, model run or plugin route writes the list
// (R10).

// ErrTagListChanged refuses a change made from a page that read an older list
// (another tab, another computer): nothing is merged or overwritten.
var ErrTagListChanged = errors.New("the Base's tag list changed since it was read")

// errTagListRefused ends a write that refuses a change, so nothing is stored.
var errTagListRefused = errors.New("tag list change refused")

// Edit list actions. Restore is a removal's Undo.
const (
	TagListActionAdd     = "add"
	TagListActionRemove  = "remove"
	TagListActionMove    = "move"
	TagListActionRestore = "restore"
)

// Why an Edit list change did nothing.
const (
	// TagListRefusedInUse: songs hold the word, so it stays (R25; PR 3 asks).
	TagListRefusedInUse = "in_use"
	// TagListRefusedElsewhere: the word is under another kind (R23).
	TagListRefusedElsewhere = "elsewhere"
	// TagListRefusedHere: the word is already under that kind.
	TagListRefusedHere = "here"
	// TagListRefusedMissing: the list does not hold the word.
	TagListRefusedMissing = "missing"
)

// TagListEdit is one owner change: add a word to a kind, remove a word no song
// holds, move a word to another kind (Other included), or restore a removed
// word where it was. IfRevision is the list revision the page read.
type TagListEdit struct {
	Action     string `json:"action"`
	Value      string `json:"value"`
	Kind       string `json:"kind,omitempty"`
	IfRevision int64  `json:"if_list_revision"`
}

// TagListEditResult is what a change did: Refused says why nothing changed
// (with Kind where the word lives and Count how many songs hold it), and List
// is the list as it now stands.
type TagListEditResult struct {
	Refused string       `json:"refused,omitempty"`
	Value   string       `json:"value"`
	Kind    string       `json:"kind,omitempty"`
	Count   int          `json:"count,omitempty"`
	List    *TagListView `json:"list"`
	Replay  bool         `json:"replay,omitempty"`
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

func tagListEditDigest(scope Scope, fieldID string, edit TagListEdit, author string) string {
	sum := sha256.Sum256([]byte(scope.HomeID + "\x00" + fieldID + "\x00" + edit.Action + "\x00" + TagKey(edit.Value) +
		"\x00" + edit.Kind + "\x00" + strconv.FormatInt(edit.IfRevision, 10) + "\x00" + author))
	return hex.EncodeToString(sum[:])
}

// EditTagList applies one Edit list change to the Base's list for a tags
// field that declares kinds. A refusal (in use, elsewhere, already there,
// missing) writes nothing and says why; a page that read an older list gets
// ErrTagListChanged. A retry with the same key changes nothing more.
func (s *Store) EditTagList(scope Scope, fieldID string, kinds *projecttemplates.ProjectCardTagKinds, edit TagListEdit,
	key, author string) (TagListEditResult, error) {
	value, ok := NormalizeTag(edit.Value)
	if s == nil || kinds == nil || !extraFieldIDPattern.MatchString(fieldID) || !ok || edit.IfRevision < 0 ||
		key == "" || !validText(key, 160) || author == "" || !validText(author, 160) {
		return TagListEditResult{}, ErrConflict
	}
	edit.Value = value
	switch edit.Action {
	case TagListActionAdd:
		if !declaresKind(kinds, edit.Kind) {
			return TagListEditResult{}, ErrConflict
		}
	case TagListActionMove, TagListActionRestore:
		if edit.Kind != TagListOther && !declaresKind(kinds, edit.Kind) {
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
				for _, use := range uses {
					if TagKey(use.Value) == key {
						result.Count = use.Count
						return refuse(TagListRefusedInUse, where)
					}
				}
				result.Value, result.Kind = spelled, where
				list.drop(key)
				if starterAnywhere(kinds, key) {
					if len(list.Removed) >= maxTagListRemoved {
						return "", ErrLimit
					}
					list.Removed = append(removeTagValue(list.Removed, key), spelled)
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
	after, err := s.Read(scope)
	if err != nil {
		return TagListEditResult{}, err
	}
	result.List = after.TagListView(fieldID, kinds)
	return result, nil
}
