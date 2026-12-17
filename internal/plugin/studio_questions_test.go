package plugin

import (
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

func TestStudioQuestionsAreCompletePinnedDisplayWords(t *testing.T) {
	copyJSON, err := os.ReadFile("testdata/studio-questions.json")
	if err != nil {
		t.Fatal(err)
	}
	for _, scenario := range []string{"valid", "missing flag", "different program", "different plugin", "missing row", "missing question", "action", "markup", "direction override", "long answer", "duplicate choice"} {
		t.Run(scenario, func(t *testing.T) {
			data := homeProfileContributionJSON(t, func(root, home, profile map[string]any) {
				var q map[string]any
				if err := json.Unmarshal(copyJSON, &q); err != nil {
					t.Fatal(err)
				}
				answers := q["template_answers"].(map[string]any)
				profile["studio_questions"] = q
				if scenario != "missing flag" {
					root["requires_host_features"] = append(root["requires_host_features"].([]any), HostFeatureHomeStudioQuestionsV1)
				}
				switch scenario {
				case "different program":
					home["id"] = "other"
				case "different plugin":
					root["name"] = "other"
				case "missing row":
					profile["fields"] = profile["fields"].([]any)[:3]
				case "missing question":
					delete(q, "other_daws")
				case "action":
					q["operation"] = "profile.read"
				case "markup":
					q["main_daw"] = "<button>"
				case "direction override":
					q["review"] = "Review\u202e"
				case "long answer":
					answers["scratch"] = strings.Repeat("曲", 61)
				case "duplicate choice":
					answers["scratch"] = answers["uses_templates"]
				}
			})
			c, err := ParseSurfaceContribution(data)
			if scenario != "valid" {
				if err == nil {
					t.Fatal("accepted invalid studio interview")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			home := c.AssistantProgramHomes[0]
			clone := projecttemplates.CloneAssistantProgramHome(home)
			clone.HomeProfile.StudioQuestions.MainDAW = "Different wording?"
			if home.HomeProfile.StudioQuestions.MainDAW != "Which DAW do you use most?" || projecttemplates.AssistantProgramHomeDigest(home) == projecttemplates.AssistantProgramHomeDigest(clone) {
				t.Fatal("question copy is shared or outside the provider pin")
			}
			old := slices.DeleteFunc(HostFeatures(), func(s string) bool { return s == HostFeatureHomeStudioQuestionsV1 })
			var unsupported *ContributionError
			if err := c.ValidateForHost(SurfaceProtocolVersion, old); !errors.As(err, &unsupported) || unsupported.Code != CodeHostFeatureUnsupported {
				t.Fatalf("older host accepted the interview: %v", err)
			}
		})
	}
}
