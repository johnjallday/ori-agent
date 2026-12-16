package server

import (
	"bytes"
	"encoding/json"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

func TestHomeExperienceSetupProjectsOnlyVerifiedIntroForThisPlan(t *testing.T) {
	fixture, err := plugin.Load("../plugin/testdata/writing-base", "", plugin.FormatClaude)
	if err != nil {
		t.Fatal(err)
	}
	p, decl := baseSetupIntent()
	decl.ID = p.Pin.ProgramID
	decl.Experience = fixture.WorkspaceSurfaces.AssistantProgramHomes[0].Experience
	p.Pin.DeclarationDigest = projecttemplates.AssistantProgramHomeDigest(*decl)
	choices := &musicHomeChoices{}
	plan := choices.setupChoice(p, decl).Plan
	if plan.Intro == nil || plan.Intro.Title != "Create a Writing Base?" || len(plan.Intro.Benefits) != 2 ||
		plan.Intro.Artwork == "" || plan.Intro.Alt != "A notebook and pencil" {
		t.Fatal("missing introduction")
	}
	raw, err := json.Marshal(plan.Intro)
	if err != nil {
		t.Fatal(err)
	}
	for _, private := range []string{"paper.png", "sha256", "system_prompt", "manager_actions", "overview"} {
		if bytes.Contains(raw, []byte(private)) {
			t.Errorf("leaked %q in setup", private)
		}
	}
	changed := p
	changed.Pin.PluginVersion = "1.2.3"
	if choices.setupChoice(changed, decl).Plan.Intro != nil {
		t.Fatal("version mismatch")
	}
	changed = p
	changed.Pin.DeclarationDigest = "stale"
	if choices.setupChoice(changed, decl).Plan.Intro != nil {
		t.Fatal("declaration mismatch")
	}
	decl.Experience.Artwork.VerifiedPNG = ""
	if choices.setupChoice(p, decl).Plan.Intro != nil {
		t.Fatal("unverified image")
	}
}
