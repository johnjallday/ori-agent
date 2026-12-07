package plugin

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

// withTagsField adds the music 0.9.0 shape: a fourth field of kind tags and
// the host feature that gates it, last.
func withTagsField(root, _, card map[string]any) {
	card["fields"] = append(card["fields"].([]any), map[string]any{"id": "tags", "label": "Tags", "kind": "tags"})
	root["requires_host_features"] = append(root["requires_host_features"].([]any), HostFeatureProjectCardTagsFieldV1)
}

func TestProjectCardTagsFieldIsAccepted(t *testing.T) {
	contribution, err := ParseSurfaceContribution(projectCardContributionJSON(t, withTagsField))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	card := contribution.AssistantProgramHomes[0].ProjectCard
	if len(card.Fields) != 3 || card.Fields[2] != (projecttemplates.ProjectCardField{ID: "tags", Label: "Tags", Kind: projecttemplates.ProjectCardFieldTags}) ||
		!card.DeclaresTagsField() {
		t.Fatalf("card fields = %+v", card.Fields)
	}
	// It is advertised after the tree feature it shipped after. Later features
	// follow it.
	features := HostFeatures()
	if slices.Index(features, HostFeatureProjectCardTagsFieldV1) <= slices.Index(features, HostFeaturePluginDashboardTreeV1) ||
		!HostSupportsFeatures(contribution.RequiresHostFeatures) {
		t.Fatalf("this build does not advertise %s after the tree feature: %v", HostFeatureProjectCardTagsFieldV1, features)
	}
	// Every feature advertised before is still advertised.
	for _, feature := range []string{HostFeatureProjectCardWordsV1, HostFeatureHomeSheetV1, HostFeaturePluginDashboardTreeV1,
		HostFeatureIndependentProgramHomesV1, HostFeatureHomeCreationNameV1, HostFeatureHomeProfileV1, HostFeatureResourceWorkspacesV1} {
		if !slices.Contains(features, feature) {
			t.Errorf("%s is no longer advertised", feature)
		}
	}
}

func TestProjectCardTagsFieldFailsClosed(t *testing.T) {
	field := func(card map[string]any, index int) map[string]any {
		return card["fields"].([]any)[index].(map[string]any)
	}
	tests := map[string]struct {
		mutate func(root, home, card map[string]any)
		reason string
	}{
		"tags without the feature": {mutate: func(_, _, card map[string]any) {
			card["fields"] = append(card["fields"].([]any), map[string]any{"id": "tags", "label": "Tags", "kind": "tags"})
		}, reason: "project_card_tags_field_v1"},
		"two tags fields": {mutate: func(root, home, card map[string]any) {
			withTagsField(root, home, card)
			card["fields"] = append(card["fields"].([]any), map[string]any{"id": "moods", "label": "Moods", "kind": "tags"})
		}},
		"tags with an empty name": {mutate: func(root, home, card map[string]any) {
			withTagsField(root, home, card)
			field(card, 2)["label"] = ""
		}},
		"the old label kind": {mutate: func(root, home, card map[string]any) {
			withTagsField(root, home, card)
			field(card, 2)["kind"] = "label"
		}},
		"tags with an extra key": {mutate: func(root, home, card map[string]any) {
			withTagsField(root, home, card)
			field(card, 2)["values"] = []any{"hiphop"}
		}},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			_, err := ParseSurfaceContribution(projectCardContributionJSON(t, test.mutate))
			var contributionErr *ContributionError
			if !errors.As(err, &contributionErr) {
				t.Fatalf("err = %v, want a rejected contribution", err)
			}
			if test.reason != "" && !strings.Contains(contributionErr.Reason, test.reason) {
				t.Fatalf("reason %q does not name %s", contributionErr.Reason, test.reason)
			}
		})
	}
}

// An Ori build without the feature refuses the whole manifest before the
// strict decode, and says which feature it lacks.
func TestProjectCardTagsFieldIsRefusedByAnOlderHostThatNamesTheFeature(t *testing.T) {
	data := projectCardContributionJSON(t, withTagsField)
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeatureProjectCardTagsFieldV1 })
	err := requiredFeaturesKnown(data, older)
	var contributionErr *ContributionError
	if !errors.As(err, &contributionErr) || contributionErr.Code != CodeHostFeatureUnsupported ||
		!strings.Contains(contributionErr.Error(), HostFeatureProjectCardTagsFieldV1) {
		t.Fatalf("pre-decode err = %v, want host_feature_unsupported naming the feature", err)
	}
	contribution, err := ParseSurfaceContribution(data)
	if err != nil {
		t.Fatal(err)
	}
	err = contribution.ValidateForHost(SurfaceProtocolVersion, older)
	if !errors.As(err, &contributionErr) || contributionErr.Code != CodeHostFeatureUnsupported ||
		!strings.Contains(contributionErr.Reason, HostFeatureProjectCardTagsFieldV1) {
		t.Fatalf("validate err = %v, want host_feature_unsupported naming the feature", err)
	}
}

// A name that is not shaped like a feature is never repeated in the reason.
func TestUnavailableHostFeatureReasonRepeatsOnlyFeatureNames(t *testing.T) {
	if got := unavailableHostFeatureReason(" project_card_tags_field_v1 "); got != "a required host feature is unavailable: project_card_tags_field_v1" {
		t.Fatalf("reason = %q", got)
	}
	for _, odd := range []string{"<script>", "Feature", "a b", strings.Repeat("a", 65), ""} {
		if got := unavailableHostFeatureReason(odd); got != "a required host feature is unavailable" {
			t.Errorf("%q repeated: %q", odd, got)
		}
	}
}
