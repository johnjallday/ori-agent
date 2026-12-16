package homeupgrade

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

func TestHomeExperienceIsOnlyAdoptedByReviewedUpgrade(t *testing.T) {
	fixture, err := plugin.Load("../plugin/testdata/writing-base", "", plugin.FormatClaude)
	if err != nil {
		t.Fatal(err)
	}
	experience := fixture.WorkspaceSurfaces.AssistantProgramHomes[0].Experience
	for _, scenario := range []string{"accept", "missing flag", "unrelated feature", "missing declaration", "invalid panel", "replacement", "removal"} {
		t.Run(scenario, func(t *testing.T) {
			h := newHarness(t)
			next := h.plugins.next.WorkspaceSurfaces
			next.AssistantProgramHomes[0].Experience = experience.Clone()
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureHomeSetupIntroV1, plugin.HostFeatureHomeOverviewV1, plugin.HostFeatureHomeManagerActionsV1)
			switch scenario {
			case "missing flag":
				next.RequiresHostFeatures = next.RequiresHostFeatures[:len(next.RequiresHostFeatures)-1]
			case "unrelated feature":
				next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureBlueprintInputsV1)
			case "missing declaration":
				next.AssistantProgramHomes[0].Experience = nil
			case "invalid panel":
				next.AssistantProgramHomes[0].Experience.Overview.Panels[0] = "shell"
			case "replacement", "removal":
				current := projecttemplates.CloneAssistantProgramHome(next.AssistantProgramHomes[0])
				if scenario == "removal" {
					next.AssistantProgramHomes[0].Experience = nil
				} else {
					next.AssistantProgramHomes[0].Experience.SetupIntro.Title = "Different title"
				}
				if _, err := projecttemplates.AcceptedHomeChange(current, next.AssistantProgramHomes[0], true); !errors.Is(err, projecttemplates.ErrHomeUpgradeNotGuidanceOnly) {
					t.Fatalf("unreviewed %s accepted: %v", scenario, err)
				}
				return
			}
			before := *h.homeState(t).HomeProvider
			review, err := h.service.Review(t.Context(), "local", testPlugin)
			if *h.homeState(t).HomeProvider != before {
				t.Fatal("preview moved the pin")
			}
			if scenario != "accept" {
				if !errors.Is(err, ErrNotGuidanceOnly) {
					t.Fatalf("expected refusal, got %v", err)
				}
				return
			}
			if err != nil || len(review.Plan.Programs) != 1 || !review.Plan.Programs[0].AddsExperience {
				t.Fatalf("experience missing from review: %+v, %v", review.Plan.Programs, err)
			}
			result, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token)
			if err != nil || result.Status != StatusSucceeded {
				t.Fatalf("upgrade: %v, %v", result, err)
			}
			state := h.homeState(t)
			if *state.HomeProvider != h.to() || state.HomeProvider.DeclarationDigest != projecttemplates.AssistantProgramHomeDigest(next.AssistantProgramHomes[0]) {
				t.Fatal("upgrade did not pin the new experience")
			}
		})
	}
}
