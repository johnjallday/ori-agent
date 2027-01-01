package homecategories

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func refinementDoc() Document {
	return Document{
		Review: Review{
			Revision: "v1",
			Folders: []Folder{
				{"a", "/private/a/Masters", ""},
				{"b", "/private/b/Masters", ""},
				{"c", "/private/a/Releases", "Music"},
				{"d", "/private/b/Keep out", ""},
				{"e", "/private/c/Tax", "Tax"},
				{"f", "/private/c/sk-testexample", ""},
				{"g", "/private/c/Hides\u202eletters", ""},
			},
			Categories: []string{"Music", "Tax", "private/path"},
			Shared:     Sharing{Names: []string{"Music"}, Locations: []Folder{{"c", "/private/a/Releases", "Music"}}},
		},
		Corrections: map[string]string{"c": "Music", "d": "", "deleted": "Music"},
	}
}

func TestHomeCategoriesRefinementOnlyReviewedLabels(t *testing.T) {
	p := refinementDoc().Refinement()
	if !reflect.DeepEqual(p.Folders, []Candidate{{"a", "Masters"}, {"b", "Masters"}}) {
		t.Fatal(p)
	}
	s := Selection{IDs: []string{"b"}}
	if got, err := p.Payload(s); err != nil || got != `{"folders":["Masters"]}` {
		t.Fatal(got, err)
	}
	s.Categories = true
	if got, err := p.Payload(s); err != nil || got != `{"folders":["Masters"],"categories":["Music","Tax"]}` {
		t.Fatal(got, err)
	}
	s.Categories, s.Examples = false, true
	if got, err := p.Payload(s); err != nil || got != `{"folders":["Masters"],"examples":[{"name":"Releases","category":"Music"}]}` {
		t.Fatal(got, err)
	}
	for _, ids := range [][]string{nil, {"d"}, {"a", "a"}, {"deleted"}, {"c"}, {"e"}, {"f"}, {"g"}, {"ignored"}, make([]string, 21)} {
		if _, err := p.Payload(Selection{IDs: ids}); err == nil {
			t.Errorf("accepted %q", ids)
		}
	}
}

func TestHomeCategoriesRefinementRejectsInvalidAnswers(t *testing.T) {
	s := Selection{IDs: []string{"b", "a"}}
	row := `{"folder":2,"category":"Music","reason":"Similar to Releases."}`
	valid := `{"suggestions":[` + row + `]}`
	if _, err := s.ParseSuggestions("```json\n" + valid + "\n```"); err != nil {
		t.Fatal(err)
	}
	if got, err := s.ParseSuggestions(valid); err != nil || !reflect.DeepEqual(got, []Suggestion{{"a", "Music", "Similar to Releases."}}) {
		t.Fatal(got, err)
	}
	if got, err := s.ParseSuggestions(`{"suggestions":[]}`); err != nil || got == nil || len(got) != 0 {
		t.Fatal(got, err)
	}
	for _, malformed := range []string{"null", `{}`, `{"suggestions":null}`, valid + "{}", strings.Repeat(" ", 24<<10) + valid,
		strings.Replace(valid, row, row+","+row, 1), strings.Replace(valid, "2", "3", 1), strings.Replace(valid, "2", "0", 1),
		strings.Replace(valid, `"reason"`, `"move"`, 1), strings.Replace(valid, "Similar", strings.Repeat("x", 161), 1),
		strings.Replace(valid, "Music", "ungrouped", 1), strings.Replace(valid, "Music", "/tmp", 1), strings.Replace(valid, "Music", "ghp_abcdefgh12345", 1),
		strings.Replace(valid, "Music", `Mu\u202esic`, 1), strings.Replace(valid, "Music", strings.Repeat("m", 61), 1)} {
		if _, err := s.ParseSuggestions(malformed); err == nil {
			t.Errorf("accepted %.120s", malformed)
		}
	}
}

func TestHomeCategoriesRefinementAtomicEditUndoAndCorrections(t *testing.T) {
	d := refinementDoc()
	before, _ := json.Marshal(d)
	for _, bad := range [][]Assignment{nil, {{"c", "Other"}}, {{"a", "New"}, {"a", "Other"}}, {{"a", "New"}, {"d", "Other"}}, {{"a", "New"}, {"b", "Ungrouped"}}} {
		if err := d.Apply(bad); err == nil {
			t.Fatal(bad)
		}
		if after, _ := json.Marshal(d); string(after) != string(before) {
			t.Fatal("partial edit on failure")
		}
	}
	if err := d.Apply([]Assignment{{"a", "music"}, {"b", "Live shows"}}); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(d.Review.currentSharing(), refinementDoc().Review.Shared) || len(d.Undo) != 1 ||
		d.Review.Folders[0].Category != "Music" || d.Review.Folders[1].Category != "Live shows" || len(d.Created) != 1 || len(d.Refinement().Examples) != 3 {
		t.Fatal(d)
	}
	if err := d.Edit(Edit{Kind: "undo"}); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(d.Review, refinementDoc().Review) || !reflect.DeepEqual(d.Corrections, refinementDoc().Corrections) || len(d.Created) != 0 {
		t.Fatal(d)
	}
	if err := d.Apply([]Assignment{{"a", "Live shows"}, {"b", "live Shows"}}); err != nil {
		t.Fatal(err)
	}
	d.Scanned(refinementDoc().Review)
	if len(d.Created) != 1 || d.Review.Folders[0].Category != "Live shows" || d.Review.Folders[1].Category != "Live shows" || len(d.Refinement().Folders) != 0 {
		t.Fatal("lost a decision", d)
	}
}
