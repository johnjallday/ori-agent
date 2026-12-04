package projectlibrary

import (
	"errors"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func tagsWords() Words {
	words := fieldsWords()
	words.Fields = append(words.Fields, WordsField{ID: "tags", Label: "Tags", Kind: "tags"})
	return words
}

func TestTags_NormalizeAndKey(t *testing.T) {
	for in, want := range map[string]string{
		"hiphop":                "hiphop",
		"  #HipHop ":            "HipHop",
		"melodic \t techno":     "melodic techno",
		"lo-fi beats":           "lo-fi beats",
		strings.Repeat("é", 32): strings.Repeat("é", 32),
	} {
		if got, ok := NormalizeTag(in); !ok || got != want {
			t.Errorf("NormalizeTag(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
	for _, bad := range []string{"", "   ", "#", strings.Repeat("a", 33), "a,b", "a\x01b", "\xff"} {
		if got, ok := NormalizeTag(bad); ok {
			t.Errorf("NormalizeTag(%q) accepted %q", bad, got)
		}
	}
	if TagKey("HipHop") != TagKey("#hiphop") || TagKey("Melodic  Techno") != TagKey("melodic techno") || TagKey("beat") == TagKey("beats") {
		t.Fatal("tag keys do not ignore only capitals, # and extra spaces")
	}
}

func TestTags_DeclaredShownAndTheWholeMapEdit(t *testing.T) {
	words := tagsWords()
	if !DeclaredExtraFields(map[string][]string{"tags": {"hiphop", "beat", "melodic"}}, words) {
		t.Fatal("stored tags were refused")
	}
	nine := []string{"a", "b", "c", "d", "e", "f", "g", "h", "i"}
	for name, lines := range map[string][]string{
		"the same tag twice": {"hiphop", "HipHop"},
		"not normalized":     {" beat"},
		"too long":           {strings.Repeat("a", 33)},
		"nine tags":          nine,
	} {
		if DeclaredExtraFields(map[string][]string{"tags": lines}, words) {
			t.Errorf("%s accepted", name)
		}
	}
	shown := ShownExtraFields(map[string][]string{"tags": {"hiphop", "beat"}, "key": {"F"}}, words)
	if len(shown) != 2 || len(shown["tags"]) != 2 {
		t.Fatalf("shown = %+v", shown)
	}
	if shown := ShownExtraFields(map[string][]string{"tags": {"beat", "BEAT"}}, words); shown != nil {
		t.Fatalf("malformed tags were shown: %+v", shown)
	}
	// With the plugin turned off the words leave the tags out: never shown.
	off := words.WithoutTagsFields()
	if _, ok := off.TagsField(); ok || len(off.Fields) != 2 || len(words.Fields) != 3 {
		t.Fatalf("without tags = %+v (source %+v)", off.Fields, words.Fields)
	}
	if shown := ShownExtraFields(map[string][]string{"tags": {"beat"}}, off); shown != nil {
		t.Fatalf("turned-off tags were shown: %+v", shown)
	}

	stored := Fields{Extra: map[string][]string{"tags": {"hiphop", "beat"}, "key": {"F"}, "retired": {"x"}}}
	// The Edit dialog may not set the tags...
	if _, err := OwnerExtraPatch(FieldsPatch{Extra: &map[string][]string{"tags": {"ambient"}}}, stored, words); !errors.Is(err, ErrConflict) {
		t.Fatalf("the whole-map edit set the tags: %v", err)
	}
	// ...and keeps them when it changes the other fields.
	merged, err := OwnerExtraPatch(FieldsPatch{Extra: &map[string][]string{"key": {"G"}}}, stored, words)
	if err != nil {
		t.Fatal(err)
	}
	if got := *merged.Extra; len(got) != 3 || len(got["tags"]) != 2 || got["key"][0] != "G" || got["retired"][0] != "x" {
		t.Fatalf("merged = %+v", got)
	}
}

// newTagsFieldsFixture's Home snapshot declares Key, References and Tags.
func newTagsFieldsFixture(t *testing.T) *runFixture {
	t.Helper()
	f := newFieldsFixture(t)
	if err := f.file.Update(f.scope.HomeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.ProjectCardWords.Version = "0.9.0"
		state.ProjectCardWords.Fields = append(state.ProjectCardWords.Fields,
			workspace.ProjectCardWordsField{ID: "tags", Label: "Tags", Kind: "tags"})
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return f
}

// No model sets tags: the Manager's suggestion naming them is refused with
// its own error, and Key still works.
func TestTags_SuggestionsRefuseTheTags(t *testing.T) {
	f := newTagsFieldsFixture(t)
	authority := managerAuthorityFor(f)
	rev := fieldsRevisionOf(t, f, "single")
	for name, extra := range map[string]map[string][]string{
		"alone":    {"tags": {"hiphop"}},
		"with key": {"tags": {"hiphop"}, "key": {"F minor"}},
	} {
		if _, _, err := f.library.ProposeFieldsAsManager(authority, "single", rev, ProposedFields{Extra: extra}, "", "tags-"+name); !errors.Is(err, ErrOwnerOnlyField) {
			t.Errorf("%s: err = %v, want ErrOwnerOnlyField", name, err)
		}
	}
	saved, _, err := f.library.ProposeFieldsAsManager(authority, "single", rev, ProposedFields{Extra: map[string][]string{"key": {"F minor"}}}, "", "key-only")
	if err != nil {
		t.Fatalf("a Key suggestion was refused: %v", err)
	}
	review, err := f.library.ReviewProposedFields(f.scope, saved.ID, "local", tagsWords())
	if err != nil {
		t.Fatalf("reviewing the Key suggestion: %v", err)
	}
	if review.After.Extra["key"][0] != "F minor" {
		t.Fatalf("after = %+v", review.After.Extra)
	}
}

// A saved suggestion naming an id the owner's words now call tags (a second
// wall behind the save check) is not reviewed or committed.
func TestTags_ReviewAndCommitRefuseASavedTagsSuggestion(t *testing.T) {
	f := newFieldsFixture(t)
	authority := managerAuthorityFor(f)
	saved, _, err := f.library.ProposeFieldsAsManager(authority, "single", fieldsRevisionOf(t, f, "single"),
		ProposedFields{Extra: map[string][]string{"key": {"F"}}}, "", "key-as-text")
	if err != nil {
		t.Fatal(err)
	}
	asTags := fieldsWords()
	asTags.Fields[0].Kind = "tags"
	if _, err := f.library.ReviewProposedFields(f.scope, saved.ID, "local", asTags); !errors.Is(err, ErrConflict) {
		t.Fatalf("review: %v", err)
	}
	if _, _, err := f.library.CommitProposedFields(f.scope, saved.ID, "token", "commit-key", "local", asTags); !errors.Is(err, ErrConflict) {
		t.Fatalf("commit: %v", err)
	}
}
