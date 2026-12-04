package workspace

import (
	"strings"
	"testing"
)

func tagsWordsSnapshot() *ProjectCardWords {
	words := musicWordsSnapshot()
	words.Version = "0.9.0"
	words.Fields = append(words.Fields, ProjectCardWordsField{ID: "tags", Label: "Tags", Kind: "tags"})
	return words
}

func TestProjectCardWords_TagsFieldIsValidOnce(t *testing.T) {
	if !tagsWordsSnapshot().Valid() {
		t.Fatal("a snapshot with one tags field is invalid")
	}
	twice := tagsWordsSnapshot()
	twice.Fields = append(twice.Fields, ProjectCardWordsField{ID: "moods", Label: "Moods", Kind: "tags"})
	if twice.Valid() {
		t.Fatal("a snapshot with two tags fields passed")
	}
	unknown := tagsWordsSnapshot()
	unknown.Fields[1].Kind = "label"
	if unknown.Valid() {
		t.Fatal("an unknown kind passed")
	}
}

// The tags are offered to no agent as a suggestion target; the context says
// they are the owner's, in the package's own words.
func TestProjectCardWords_PromptLinesKeepTheTagsOutOfSuggestions(t *testing.T) {
	lines := strings.Join(RenderProjectCardWordsPromptLines(tagsWordsSnapshot()), "\n")
	if !strings.Contains(lines, `(ids for suggestions): key "Key" (text)`) || strings.Contains(lines, `tags "Tags" (tags)`) {
		t.Fatalf("suggestion ids: %s", lines)
	}
	if !strings.Contains(lines, `"Tags" on each song are the owner's own; only the owner sets them, so never suggest them.`) {
		t.Fatalf("owner line missing: %s", lines)
	}
	onlyTags := tagsWordsSnapshot()
	onlyTags.Fields = onlyTags.Fields[1:]
	if lines := strings.Join(RenderProjectCardWordsPromptLines(onlyTags), "\n"); strings.Contains(lines, "ids for suggestions") ||
		!strings.Contains(lines, `"Tags" on each song`) {
		t.Fatalf("tags-only card: %s", lines)
	}
}
