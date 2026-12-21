package sessionhttp

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/types"
)

func TestProjectFirstLookPinsReviewedReasoningEffort(t *testing.T) {
	h := &Handler{}
	h.SetProjectPlanner(func(manager string, settings types.Settings, limit int) WelcomePlanner {
		if manager != "Manager" || settings.Provider != "codex" || settings.Model != "reviewed" || limit != 1200 {
			t.Fatal(manager, settings, limit)
		}
		return WelcomePlanner{Pin: "cli:" + settings.ReasoningEffort, CodexCLI: true}
	})
	role := ReviewedTemplateRole{Name: "Manager", Provider: "codex", Model: "reviewed", ReasoningEffort: "medium"}
	if p := h.projectDestination(role); !p.CodexCLI || p.Pin != "cli:medium" {
		t.Fatal(p.Pin)
	}
}
