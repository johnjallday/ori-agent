package homeupgrade

import (
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/testutil/testdb"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestStudioQuestionsUpgradePreservesProfileAndRequiresReview(t *testing.T) {
	for _, scenario := range []string{"add", "missing flag", "flag only", "changed row", "invalid copy", "replacement", "removal"} {
		t.Run(scenario, func(t *testing.T) {
			h := harnessWithProfile(t, testdb.OpenWithCleanup(t), studioProfile())
			at := time.Unix(1700000000, 0).UTC()
			stored := &workspace.HomeProfile{
				SchemaVersion: 1, Revision: 3,
				DeclaredBy: workspace.HomeProfileDeclaredBy{PluginID: testPlugin, Version: "0.1.0", Title: "Your studio"},
				DetectedAt: &at,
				Apps:       []workspace.HomeProfileApp{{ID: "reaper", Name: "REAPER", Detected: true, DetectedAt: &at}},
				Templates: &workspace.HomeProfileTemplates{
					Consent: &workspace.HomeProfileTemplatesConsent{GrantedAt: at, Source: workspace.HomeProfileTemplatesHomeReview},
					AppID:   "reaper", ReadAt: &at,
					Items: []workspace.HomeProfileTemplate{{Name: "Band", Kind: workspace.HomeProfileTemplateProject, File: "Band.RPP"}},
				},
				StudioDraft: &workspace.StudioDraft{DAWs: &workspace.StudioDAWs{Primary: "reaper", Apps: []string{"reaper"}, PendingOthers: true}},
			}
			if err := stored.Validate(); err != nil {
				t.Fatal(err)
			}
			if err := h.store.Update(h.homeID, func(home *workspace.Workspace) error {
				state := home.GetAssistantProgramState()
				state.HomeProfile = stored.Clone()
				home.SetAssistantProgramState(state)
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			next := h.plugins.next.WorkspaceSurfaces
			home := &next.AssistantProgramHomes[0]
			profile := home.HomeProfile
			profile.StudioQuestions = &projecttemplates.StudioQuestions{
				MainDAW: "Main DAW?", OtherDAWs: "Other DAWs?", Templates: "Use templates?", TemplatePicks: "Which ones?",
				TemplateAnswers: projecttemplates.StudioTemplateAnswers{Uses: "Yes", Interested: "Not yet", Scratch: "No"},
				Resources:       "Resources?", Workflow: "Workflow?", Goal: "Goal?", Review: "Correct?",
			}
			if scenario != "missing flag" {
				next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureHomeStudioQuestionsV1)
			}
			switch scenario {
			case "flag only":
				profile.StudioQuestions = nil
			case "changed row":
				profile.Fields[1].Label = "Different"
			case "invalid copy":
				profile.StudioQuestions.MainDAW = ""
			case "replacement", "removal":
				current := projecttemplates.CloneAssistantProgramHome(*home)
				if scenario == "replacement" {
					profile.StudioQuestions.MainDAW = "Changed?"
				} else {
					profile.StudioQuestions = nil
				}
				if _, err := projecttemplates.AcceptedHomeChange(current, *home, true); !errors.Is(err, projecttemplates.ErrHomeUpgradeNotGuidanceOnly) {
					t.Fatal("changed or removed existing questions")
				}
				return
			}
			review, err := h.service.Review(t.Context(), "local", testPlugin)
			if *h.homeState(t).HomeProvider != h.from || !reflect.DeepEqual(h.homeState(t).GetHomeProfile(), stored) {
				t.Fatal("review changed pin, template consent, listing or draft")
			}
			if scenario != "add" {
				if !errors.Is(err, ErrNotGuidanceOnly) {
					t.Fatalf("expected refusal: %v", err)
				}
				return
			}
			if err != nil || len(review.Plan.Programs) != 1 || !review.Plan.Programs[0].AddsStudioQuestions || review.Plan.Programs[0].AddsHomeProfile {
				t.Fatalf("wrong upgrade disclosure: %+v %v", review.Plan.Programs, err)
			}
			operation, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token)
			if err != nil || operation.Status != StatusSucceeded || *h.homeState(t).HomeProvider != h.to() || !reflect.DeepEqual(h.homeState(t).GetHomeProfile(), stored) {
				t.Fatalf("upgrade did not rebind while preserving draft: %v %v", operation, err)
			}
		})
	}
}
