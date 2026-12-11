package projecttemplates

import (
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"
)

// The rule for one tag (home-songs-style). It lives here so the declaration's
// starter words and every song write keep one rule: the project library calls
// these, it has no copy of its own.
const (
	// MaxTagRunes bounds one tag.
	MaxTagRunes = 32
)

// Limits on a tags field's declared kinds (host feature
// project_card_tag_kinds_v1, tags-by-kind R2).
const (
	ProjectCardMaxTagKinds     = 6
	ProjectCardMaxTagKindWords = 24
	projectCardMaxTagKindLabel = 24
	// ProjectCardOtherTagKind is the host's own kind for every word in no
	// declared kind. A package may not declare it.
	ProjectCardOtherTagKind = "other"
)

// NormalizeTag is a tag as it is stored: a leading "#" dropped, trimmed, with
// every run of whitespace inside it one space. ok is false when the result is
// empty, longer than MaxTagRunes characters, or holds a comma (which separates
// tags) or a control character.
func NormalizeTag(value string) (string, bool) {
	if !utf8.ValidString(value) {
		return "", false
	}
	value = strings.TrimLeft(strings.TrimSpace(value), "#")
	value = strings.Join(strings.Fields(value), " ")
	if value == "" || utf8.RuneCountInString(value) > MaxTagRunes || strings.ContainsRune(value, ',') ||
		strings.ContainsFunc(value, func(r rune) bool { return r < ' ' || r == 0x7f }) {
		return "", false
	}
	return value, true
}

// TagKey says when two tags are the same one: equal after normalizing and
// lower-casing ("HipHop", " #hiphop", "HIPHOP").
func TagKey(value string) string {
	normalized, ok := NormalizeTag(value)
	if !ok {
		return strings.ToLower(strings.Join(strings.Fields(value), " "))
	}
	return strings.ToLower(normalized)
}

// ProjectCardTagKind is one declared kind of a tags field: a named group of
// starter words, in the order the package lists them. It is display data: the
// host offers the words by kind wherever tags are picked and never sets one.
type ProjectCardTagKind struct {
	ID    string   `json:"id"`
	Label string   `json:"label"`
	Words []string `json:"words"`
}

// ProjectCardTagKinds is a tags field's kinds, in declared order. A field
// holds a pointer to it so the field stays comparable and a field without
// kinds encodes exactly as before the feature.
type ProjectCardTagKinds []ProjectCardTagKind

// Clone returns a deep copy; nil stays nil.
func (k *ProjectCardTagKinds) Clone() *ProjectCardTagKinds {
	if k == nil {
		return nil
	}
	clone := make(ProjectCardTagKinds, len(*k))
	for index, kind := range *k {
		kind.Words = append([]string(nil), kind.Words...)
		clone[index] = kind
	}
	return &clone
}

// Equal reports whether two declarations of kinds are the same, in order.
func (k *ProjectCardTagKinds) Equal(other *ProjectCardTagKinds) bool {
	if k == nil || other == nil {
		return k == nil && other == nil
	}
	if len(*k) != len(*other) {
		return false
	}
	for index, kind := range *k {
		them := (*other)[index]
		if kind.ID != them.ID || kind.Label != them.Label || !slices.Equal(kind.Words, them.Words) {
			return false
		}
	}
	return true
}

// Extends reports whether next keeps every kind of k with its id and label in
// the same place and its words as the first words of next's, and only adds
// kinds after them or words at the end of a kind (tags-by-kind R30). Kinds
// arriving where there were none extend nothing; callers check that case.
func (k *ProjectCardTagKinds) Extends(next *ProjectCardTagKinds) bool {
	if k == nil || next == nil || len(*next) < len(*k) {
		return false
	}
	for index, kind := range *k {
		them := (*next)[index]
		if kind.ID != them.ID || kind.Label != them.Label || len(them.Words) < len(kind.Words) ||
			!slices.Equal(kind.Words, them.Words[:len(kind.Words)]) {
			return false
		}
	}
	return true
}

// WordCount is how many starter words the kinds declare.
func (k *ProjectCardTagKinds) WordCount() int {
	if k == nil {
		return 0
	}
	count := 0
	for _, kind := range *k {
		count += len(kind.Words)
	}
	return count
}

// SameProjectCardField reports whether two fields are one field declared the
// same way: id, label, kind and any tag kinds.
func SameProjectCardField(a, b ProjectCardField) bool {
	return a.ID == b.ID && a.Label == b.Label && a.Kind == b.Kind && a.TagKinds.Equal(b.TagKinds)
}

// TagKindsError is a refused `tag_kinds` declaration. Detail names the field
// and the kind or word at fault, so the refusal can say which (R2); every
// value it repeats is bounded first.
type TagKindsError struct {
	Detail string
}

func (e *TagKindsError) Error() string { return ErrInvalidAssistantProgram.Error() + ": " + e.Detail }

func (e *TagKindsError) Unwrap() error { return ErrInvalidAssistantProgram }

func tagKindsError(fieldID, what string) error {
	return &TagKindsError{Detail: fmt.Sprintf("project_card field %q tag_kinds: %s", fieldID, what)}
}

// normalizeTagKinds checks a tags field's kinds in place (R2): 1 to 6 kinds,
// each id of the declaration pattern, unique and never the host's own
// "other"; each label one line of 1 to 24 characters, unique ignoring capitals
// and never "Other"; 1 to 24 words a kind, each already a stored tag, and no
// word twice in the whole field by TagKey. A refusal names the kind or word.
func normalizeTagKinds(fieldID string, kinds *ProjectCardTagKinds) error {
	invalid := func(what string) error { return tagKindsError(fieldID, what) }
	if len(*kinds) == 0 || len(*kinds) > ProjectCardMaxTagKinds {
		return invalid(fmt.Sprintf("needs one to %d kinds", ProjectCardMaxTagKinds))
	}
	ids := make(map[string]bool, len(*kinds))
	labels := make(map[string]bool, len(*kinds))
	words := map[string]string{}
	for index := range *kinds {
		kind := &(*kinds)[index]
		if kind.ID != strings.ToLower(strings.TrimSpace(kind.ID)) || !assistantProgramIDPattern.MatchString(kind.ID) {
			return invalid(fmt.Sprintf("kind %d has an invalid id", index))
		}
		if kind.ID == ProjectCardOtherTagKind {
			return invalid(fmt.Sprintf("kind %q is the host's own kind", kind.ID))
		}
		if ids[kind.ID] {
			return invalid(fmt.Sprintf("kind %q is declared twice", kind.ID))
		}
		ids[kind.ID] = true
		label, err := projectCardText("label", kind.Label, projectCardMaxTagKindLabel)
		if err != nil {
			return invalid(fmt.Sprintf("kind %q label must be one line of 1 to %d characters with no URL", kind.ID, projectCardMaxTagKindLabel))
		}
		kind.Label = label
		folded := strings.ToLower(label)
		if folded == ProjectCardOtherTagKind {
			return invalid(fmt.Sprintf("kind %q is labelled like the host's own Other", kind.ID))
		}
		if labels[folded] {
			return invalid(fmt.Sprintf("kind %q repeats the label %q", kind.ID, label))
		}
		labels[folded] = true
		if len(kind.Words) == 0 || len(kind.Words) > ProjectCardMaxTagKindWords {
			return invalid(fmt.Sprintf("kind %q needs one to %d words", kind.ID, ProjectCardMaxTagKindWords))
		}
		for _, word := range kind.Words {
			stored, ok := NormalizeTag(word)
			if !ok || stored != word {
				return invalid(fmt.Sprintf("kind %q has a word that is not a tag: %q", kind.ID, safeWord(word)))
			}
			key := TagKey(word)
			if earlier, seen := words[key]; seen {
				return invalid(fmt.Sprintf("kind %q repeats the word %q (already under %q)", kind.ID, word, earlier))
			}
			words[key] = kind.ID
		}
	}
	return nil
}

// safeWord bounds a refused word before it is repeated in a message.
func safeWord(word string) string {
	if !utf8.ValidString(word) {
		return "?"
	}
	word = strings.Map(func(r rune) rune {
		if r < ' ' || r == 0x7f {
			return -1
		}
		return r
	}, word)
	if utf8.RuneCountInString(word) > 40 {
		return string([]rune(word)[:40]) + "…"
	}
	return word
}
