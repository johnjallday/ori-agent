package homecategories

import (
	"reflect"
	"slices"
	"testing"
)

func TestDiscoverKeepsManualChoicesAndSavesOnlyLabels(t *testing.T) {
	d := refinementDoc()
	d.Discover(d.Review)
	if !slices.Equal(d.Review.Categories, []string{"Music"}) || d.Review.Folders[4].Category != "" || d.Review.Folders[2].Category != "Music" {
		t.Fatal(d.Review)
	}
	folders := slices.Clone(d.Review.Folders)
	initial := d.Review
	for _, invalid := range [][]string{nil, {"Touring", "music"}, {"Touring", "TOURING"}, {"Touring", "bad/path"}, {"Ungrouped"}, {"sk-testexample"}} {
		if d.AddCategories(invalid) == nil || !reflect.DeepEqual(initial, d.Review) || len(d.Undo) != 0 || len(d.Created) != 0 {
			t.Fatalf("accepted partial change %q", invalid)
		}
	}
	if err := d.AddCategories([]string{"Touring", "Concerts"}); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(d.Review.Categories, []string{"Concerts", "Music", "Touring"}) || !slices.Equal(d.Review.Folders, folders) || !reflect.DeepEqual(d.Review.Shared, initial.Shared) || len(d.Undo) != 1 {
		t.Fatal(d)
	}
	if err := d.Edit(Edit{Kind: "undo"}); err != nil || !reflect.DeepEqual(d.Review, initial) || len(d.Created) != 0 {
		t.Fatal(err, d)
	}
}

func TestCategoryIdeasAndMatchingStaySeparate(t *testing.T) {
	idea := `{"categories":[{"category":"Touring","reason":"The names suggest concerts."}]}`
	match := `{"suggestions":[{"folder":1,"category":"Music","reason":"Studio recordings."}]}`
	for _, invalid := range []string{match, "{}", `{"categories":null}`, `{"categories":[{"folder":1,"category":"Touring","reason":"Concerts."}]}`, `{"categories":[{"category":"a/path","reason":"Folders."}]}`, idea + idea} {
		if _, err := ParseIdeas(invalid); err == nil {
			t.Fatal(invalid)
		}
	}
	if ideas, err := ParseIdeas(idea); err != nil || len(ideas) != 1 || ideas[0].Category != "Touring" {
		t.Fatal(ideas, err)
	}
	p := refinementDoc().MatchOptions()
	s := Selection{IDs: []string{"a"}, Targets: []int{0}}
	if _, err := refinementDoc().Refinement().Batches(s); err == nil {
		t.Fatal("targets accepted for discovery")
	}
	for _, targets := range [][]int{nil, {-1}, {2}, {0, 0}} {
		if _, err := p.Batches(Selection{IDs: s.IDs, Targets: targets}); err == nil {
			t.Fatal(targets)
		}
	}
	if payload, err := p.Payload(s); err != nil || payload != `{"folders":["Masters"],"categories":["Music"]}` {
		t.Fatal(payload, err)
	}
	if _, err := p.ParseMatches(s, idea); err == nil {
		t.Fatal("categories treated as matches")
	}
	if _, err := p.ParseMatches(s, match); err != nil {
		t.Fatal(err)
	}
	s.Targets = []int{1}
	if _, err := p.ParseMatches(s, match); err == nil {
		t.Fatal("matched an unchecked category")
	}
}

func TestAddCategoriesBeforeAnySurvey(t *testing.T) {
	d := Document{Corrections: map[string]string{}}
	if d.AddCategories([]string{"Music Production", "Custom"}) != nil || !d.Confirmed("Custom") ||
		d.Review.Roots == nil || d.Review.Folders == nil || len(d.Review.Roots)+len(d.Review.Folders) != 0 {
		t.Fatal(d)
	}
	d.Review.Revision = "saved"
	if d.Edit(Edit{Kind: "undo"}) != nil || d.Review.Categories == nil || len(d.Review.Categories) != 0 {
		t.Fatal(d)
	}
}
