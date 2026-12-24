package plugin

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

// musicTagKinds is the music candidate's declaration (tags-by-kind R36): three
// kinds and 19 starter words, in order.
func musicTagKinds() []any {
	words := func(values ...string) []any {
		out := make([]any, 0, len(values))
		for _, value := range values {
			out = append(out, value)
		}
		return out
	}
	return []any{
		map[string]any{"id": "genre", "label": "Genre", "words": words("hiphop", "r&b", "pop", "rock", "electronic", "house", "ambient", "jazz")},
		map[string]any{"id": "type", "label": "Type", "words": words("beat", "song", "instrumental", "remix", "cover", "sketch")},
		map[string]any{"id": "mood", "label": "Mood", "words": words("dark", "melodic", "upbeat", "chill", "heavy")},
	}
}

// withTagKinds is the music 0.13.0 shape: the tags field gains kinds and the
// feature that gates them is required, last.
func withTagKinds(root, home, card map[string]any) {
	withTagsField(root, home, card)
	tagsField(card)["tag_kinds"] = musicTagKinds()
	root["requires_host_features"] = append(root["requires_host_features"].([]any), HostFeatureProjectCardTagKindsV1)
}

func tagsField(card map[string]any) map[string]any {
	for _, field := range card["fields"].([]any) {
		if field.(map[string]any)["kind"] == "tags" {
			return field.(map[string]any)
		}
	}
	panic("no tags field")
}

func kindAt(card map[string]any, index int) map[string]any {
	return tagsField(card)["tag_kinds"].([]any)[index].(map[string]any)
}

func TestProjectCardTagKindsAreAccepted(t *testing.T) {
	contribution, err := ParseSurfaceContribution(projectCardContributionJSON(t, withTagKinds))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	card := contribution.AssistantProgramHomes[0].ProjectCard
	if !card.DeclaresTagsField() || !card.DeclaresTagKinds() {
		t.Fatalf("card = %+v, want a tags field with kinds", card.Fields)
	}
	field, _ := card.Field("tags")
	kinds := *field.TagKinds
	if len(kinds) != 3 || kinds[0].ID != "genre" || kinds[0].Label != "Genre" || kinds[2].Label != "Mood" ||
		!slices.Equal(kinds[1].Words, []string{"beat", "song", "instrumental", "remix", "cover", "sketch"}) ||
		field.TagKinds.WordCount() != 19 {
		t.Fatalf("kinds = %+v", kinds)
	}
	// The words agents read do not carry kinds: the snapshot's tags field is
	// exactly what it was without them.
	snapshot := card.Snapshot("music-project-management", "0.13.0")
	encoded, err := json.Marshal(snapshot.Fields[len(snapshot.Fields)-1])
	if err != nil || string(encoded) != `{"id":"tags","label":"Tags","kind":"tags"}` {
		t.Fatalf("snapshot tags field = %s (%v)", encoded, err)
	}
	// Host features are append-only. Preserve the existing tag and team order
	// when advertising support for provider-defined Base experiences.
	features := HostFeatures()
	tail := []string{HostFeatureProjectCardTagKindsV1, HostFeatureHomeProjectTeamsV1,
		HostFeatureHomeSetupIntroV1, HostFeatureHomeOverviewV1, HostFeatureHomeManagerActionsV1, HostFeatureHomeStudioQuestionsV1,
		HostFeatureResourceCatalogSurfaceV1, HostFeatureProjectStageV1}
	if index := slices.Index(features, HostFeatureProjectCardTagKindsV1); index < 0 ||
		!slices.Equal(features[index:], tail) || !HostSupportsFeatures(contribution.RequiresHostFeatures) {
		t.Fatalf("expected host feature suffix %v, got %v", tail, features)
	}
}

// A card that declares no kinds encodes as it did before the feature, so its
// digest, its review and every answer are unchanged (R4).
func TestProjectCardWithoutTagKindsEncodesAsBefore(t *testing.T) {
	contribution, err := ParseSurfaceContribution(projectCardContributionJSON(t, withTagsField))
	if err != nil {
		t.Fatal(err)
	}
	card := contribution.AssistantProgramHomes[0].ProjectCard
	if card.DeclaresTagKinds() {
		t.Fatal("a tags field without kinds declares kinds")
	}
	encoded, err := json.Marshal(card.Fields)
	if err != nil || strings.Contains(string(encoded), "tag_kinds") {
		t.Fatalf("fields = %s (%v)", encoded, err)
	}
}

func TestProjectCardTagKindsFailClosed(t *testing.T) {
	tests := map[string]struct {
		mutate func(root, home, card map[string]any)
		reason string
	}{
		"kinds without the feature": {mutate: func(root, home, card map[string]any) {
			withTagsField(root, home, card)
			tagsField(card)["tag_kinds"] = musicTagKinds()
		}, reason: "project_card_tag_kinds_v1"},
		"kinds on a text field": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			card["fields"].([]any)[0].(map[string]any)["tag_kinds"] = musicTagKinds()
		}, reason: `field "key" tag_kinds: only a tags field declares kinds`},
		"an empty list of kinds": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			tagsField(card)["tag_kinds"] = []any{}
		}, reason: "needs one to 6 kinds"},
		"seven kinds": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kinds := []any{}
			for index := range 7 {
				kinds = append(kinds, map[string]any{"id": fmt.Sprintf("k%d", index), "label": fmt.Sprintf("Kind %d", index),
					"words": []any{fmt.Sprintf("word%d", index)}})
			}
			tagsField(card)["tag_kinds"] = kinds
		}, reason: "needs one to 6 kinds"},
		"a kind called other": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 2)["id"] = "other"
		}, reason: `kind "other" is the host's own kind`},
		"a kind labelled Other": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 2)["label"] = "OTHER"
		}, reason: `kind "mood" is labelled like the host's own Other`},
		"a kind id twice": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 2)["id"] = "genre"
		}, reason: `kind "genre" is declared twice`},
		"a label twice": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 2)["label"] = "genre"
		}, reason: `repeats the label`},
		"an invalid kind id": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 1)["id"] = "Type"
		}, reason: "kind 1 has an invalid id"},
		"an empty label": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 1)["label"] = " "
		}, reason: `kind "type" label`},
		"a label of 25 characters": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 1)["label"] = strings.Repeat("a", 25)
		}, reason: `kind "type" label`},
		"a label with a URL": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 1)["label"] = "see https://example.com"
		}, reason: `kind "type" label`},
		"a kind with no words": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 1)["words"] = []any{}
		}, reason: `kind "type" needs one to 24 words`},
		"25 words in a kind": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			words := []any{}
			for index := range 25 {
				words = append(words, fmt.Sprintf("w%d", index))
			}
			kindAt(card, 1)["words"] = words
		}, reason: `kind "type" needs one to 24 words`},
		"a word twice in a kind": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 2)["words"] = []any{"dark", "Dark"}
		}, reason: `kind "mood" repeats the word "Dark" (already under "mood")`},
		"a word under two kinds": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 2)["words"] = []any{"dark", "beat"}
		}, reason: `kind "mood" repeats the word "beat" (already under "type")`},
		"a word with a hash": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 0)["words"] = []any{"#hiphop"}
		}, reason: `kind "genre" has a word that is not a tag: "#hiphop"`},
		"a word with a comma": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 0)["words"] = []any{"hip,hop"}
		}, reason: `kind "genre" has a word that is not a tag`},
		"a word of 33 characters": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 0)["words"] = []any{strings.Repeat("a", 33)}
		}, reason: `kind "genre" has a word that is not a tag`},
		"a word with two spaces": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 0)["words"] = []any{"lo  fi"}
		}, reason: `kind "genre" has a word that is not a tag`},
		"a kind with an extra key": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			kindAt(card, 0)["color"] = "red"
		}},
		"kinds that are not a list": {mutate: func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			tagsField(card)["tag_kinds"] = map[string]any{"genre": []any{"pop"}}
		}},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			_, err := ParseSurfaceContribution(projectCardContributionJSON(t, test.mutate))
			var contributionErr *ContributionError
			if !errors.As(err, &contributionErr) {
				t.Fatalf("err = %v, want a rejected contribution", err)
			}
			if test.reason != "" && !strings.Contains(err.Error(), test.reason) {
				t.Fatalf("err %q does not name %s", err.Error(), test.reason)
			}
		})
	}
}

// An Ori build without the feature refuses the manifest before the strict
// decode, which would otherwise call the unknown tag_kinds key a broken
// manifest, and names the feature: the resolver steps down to an older
// release and the Base keeps the version it has.
func TestProjectCardTagKindsAreRefusedByAnOlderHostThatNamesTheFeature(t *testing.T) {
	data := projectCardContributionJSON(t, withTagKinds)
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeatureProjectCardTagKindsV1 })
	err := requiredFeaturesKnown(data, older)
	var contributionErr *ContributionError
	if !errors.As(err, &contributionErr) || contributionErr.Code != CodeHostFeatureUnsupported ||
		!strings.Contains(contributionErr.Error(), HostFeatureProjectCardTagKindsV1) {
		t.Fatalf("pre-decode err = %v, want host_feature_unsupported naming the feature", err)
	}
	contribution, err := ParseSurfaceContribution(data)
	if err != nil {
		t.Fatal(err)
	}
	err = contribution.ValidateForHost(SurfaceProtocolVersion, older)
	if !errors.As(err, &contributionErr) || contributionErr.Code != CodeHostFeatureUnsupported ||
		!strings.Contains(contributionErr.Reason, HostFeatureProjectCardTagKindsV1) {
		t.Fatalf("validate err = %v, want host_feature_unsupported naming the feature", err)
	}
}

// With the rename's fifteen features, kinds made sixteen, which was the bound
// until the plain song team needed two more (plain-song-team). The sixteen are
// still accepted, the eighteen of music 0.14.0 are too, and a host that does
// not know home_project_teams_v1 refuses the eighteen by naming it.
func TestProjectCardTagKindsFillTheFeatureList(t *testing.T) {
	sixteen := []any{
		"independent_program_homes_v1", "home_profile_v1", "resource_workspaces_v1", "project_card_words_v1",
		"home_creation_name_v1", "home_sheet_v1", "plugin_dashboard_tree_v1", "project_card_tags_field_v1",
		"plugin_dashboard_v1", "plugin_dashboard_page_and_tree_v1", "plugin_dashboard_home_labels_v1",
		"plugin_dashboard_screens_v1", "plugin_dashboard_list_screen_v1", "plugin_dashboard_home_fill_v1",
		"home_display_words_v1", HostFeatureProjectCardTagKindsV1,
	}
	eighteen := append(slices.Clone(sixteen), HostFeatureTemplateGroupRequirementsV1, HostFeatureHomeProjectTeamsV1)
	if len(eighteen) > MaxRequiredHostFeatures {
		t.Fatalf("the list has %d features, the bound is %d", len(eighteen), MaxRequiredHostFeatures)
	}
	for _, features := range [][]any{sixteen, eighteen} {
		data := projectCardContributionJSON(t, func(root, home, card map[string]any) {
			withTagKinds(root, home, card)
			root["requires_host_features"] = features
		})
		if _, err := ParseSurfaceContribution(data); err != nil {
			t.Fatalf("%d features: %v", len(features), err)
		}
	}
	data := projectCardContributionJSON(t, func(root, home, card map[string]any) {
		withTagKinds(root, home, card)
		root["requires_host_features"] = eighteen
	})
	contribution, err := ParseSurfaceContribution(data)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeatureHomeProjectTeamsV1 })
	var contributionErr *ContributionError
	if err := contribution.ValidateForHost(SurfaceProtocolVersion, older); !errors.As(err, &contributionErr) ||
		contributionErr.Code != CodeHostFeatureUnsupported || !strings.Contains(contributionErr.Reason, HostFeatureHomeProjectTeamsV1) {
		t.Fatalf("an older host: err = %v, want host_feature_unsupported naming %s", err, HostFeatureHomeProjectTeamsV1)
	}
}

// The declaration's starter words and every song write keep one rule.
func TestProjectCardTagKindWordsUseTheTagRule(t *testing.T) {
	for _, word := range []string{"r&b", "lo fi", "électro", strings.Repeat("a", 32)} {
		if stored, ok := projecttemplates.NormalizeTag(word); !ok || stored != word {
			t.Errorf("%q is not a stored tag", word)
		}
	}
	if projecttemplates.TagKey(" #HipHop ") != "hiphop" || projecttemplates.TagKey("hip-hop") == "hiphop" {
		t.Fatal("same-tag key changed")
	}
}
