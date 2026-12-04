package projectlibrary

import (
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

// Limits on plugin-declared field values (PRD #792 FR3, FR28). They hold
// without the declaration; whether an id is declared is checked where the
// declaration is known (owner edit, proposal save and review, responses).
const (
	MaxExtraFields     = 8
	MaxExtraFieldLines = 16
	maxExtraLineRunes  = 240
	// MaxTagRunes bounds one tag and MaxTags a song's tags (home-songs-style).
	MaxTagRunes = 32
	MaxTags     = 8
)

// extraFieldIDPattern is the declaration id pattern of a project_card field.
var extraFieldIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// validExtraFields enforces the storage limits: at most eight ids of the
// declaration pattern, each with 1 to 16 lines of 1 to 240 characters.
func validExtraFields(extra map[string][]string) bool {
	if len(extra) > MaxExtraFields {
		return false
	}
	for id, lines := range extra {
		if !extraFieldIDPattern.MatchString(id) || len(lines) == 0 || len(lines) > MaxExtraFieldLines {
			return false
		}
		for _, line := range lines {
			if line == "" || !validText(line, maxExtraLineRunes) {
				return false
			}
		}
	}
	return true
}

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
		!validText(value, maxExtraLineRunes) {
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

// storedTags reports whether lines are a song's tags in stored form: 1 to
// MaxTags tags, each normalized, no two the same.
func storedTags(lines []string) bool {
	if len(lines) == 0 || len(lines) > MaxTags {
		return false
	}
	seen := make(map[string]bool, len(lines))
	for _, line := range lines {
		normalized, ok := NormalizeTag(line)
		if !ok || normalized != line || seen[TagKey(line)] {
			return false
		}
		seen[TagKey(line)] = true
	}
	return true
}

// DeclaredExtraFields reports whether every id in extra is a field the
// Home's words declare, a `text` field holds exactly one line and a `tags`
// field its tags in stored form. The boundaries that know the declaration
// call it: the owner's edit, a proposal save and its review.
func DeclaredExtraFields(extra map[string][]string, words Words) bool {
	if !validExtraFields(extra) {
		return false
	}
	for id, lines := range extra {
		field, ok := words.Field(id)
		if !ok || (field.Kind == projecttemplates.ProjectCardFieldText && len(lines) != 1) ||
			(field.Kind == projecttemplates.ProjectCardFieldTags && !storedTags(lines)) {
			return false
		}
	}
	return true
}

// namesTagsField reports whether extra names the words' tags field: values
// only the owner sets, never through a suggestion or the whole-map edit.
func namesTagsField(extra map[string][]string, words Words) bool {
	tags, ok := words.TagsField()
	if !ok {
		return false
	}
	_, named := extra[tags.ID]
	return named
}

// ShownExtraFields keeps only the ids the words declare, in a new map: a
// stored id the package no longer declares is kept on disk but sent to no
// client (FR30). Tags not in stored form are not shown either. Nil when
// nothing is shown.
func ShownExtraFields(extra map[string][]string, words Words) map[string][]string {
	var shown map[string][]string
	for id, lines := range extra {
		field, ok := words.Field(id)
		if !ok || (field.Kind == projecttemplates.ProjectCardFieldTags && !storedTags(lines)) {
			continue
		}
		if shown == nil {
			shown = make(map[string][]string, len(extra))
		}
		shown[id] = append([]string(nil), lines...)
	}
	return shown
}

// ShownFields is fields as a client may see them: plugin fields only under
// ids the words declare. Every response carrying Fields goes through it.
func ShownFields(fields Fields, words Words) Fields {
	fields.Extra = ShownExtraFields(fields.Extra, words)
	return fields
}

// OwnerExtraPatch is the owner's plugin-field edit as it is stored: every id
// in the browser's map must be declared (and a text field one line), and the
// entry's stored ids the words no longer declare are carried over unchanged,
// so a package change never loses the owner's words (FR29, FR30). The tags
// are not this edit's to change: a map naming them is refused, and their
// stored values are carried over like an undeclared id (home-songs-style).
// Review and commit both call it on the same entry revision, so they digest
// the same patch. A patch without extra is returned as it is.
func OwnerExtraPatch(patch FieldsPatch, stored Fields, words Words) (FieldsPatch, error) {
	if patch.Extra == nil {
		return patch, nil
	}
	if namesTagsField(*patch.Extra, words) || !DeclaredExtraFields(*patch.Extra, words) {
		return FieldsPatch{}, ErrConflict
	}
	tags, hasTags := words.TagsField()
	merged := cloneExtraFields(*patch.Extra)
	for id, lines := range stored.Extra {
		if field, declared := words.Field(id); declared && (!hasTags || field.ID != tags.ID) {
			continue
		}
		if merged == nil {
			merged = map[string][]string{}
		}
		merged[id] = append([]string(nil), lines...)
	}
	if merged == nil {
		merged = map[string][]string{}
	}
	patch.Extra = &merged
	return patch, nil
}

// cloneExtraFields copies the map and its lines; empty is nil.
func cloneExtraFields(extra map[string][]string) map[string][]string {
	if len(extra) == 0 {
		return nil
	}
	clone := make(map[string][]string, len(extra))
	for id, lines := range extra {
		clone[id] = append([]string(nil), lines...)
	}
	return clone
}
