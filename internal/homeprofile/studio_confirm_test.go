package homeprofile

import (
	"errors"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestStudioConfirmationUsesCanonicalRowsAndOnlyConfirmedIntent(t *testing.T) {
	f := newFixture(t)
	rev := int64(0)
	post := func(in StudioInput) View {
		t.Helper()
		v, err := f.studio(rev, in)
		if err != nil {
			t.Fatal(err)
		}
		rev = v.Revision
		return v
	}
	post(StudioInput{DAWs: &workspace.StudioDAWs{Apps: []string{"logic-pro", "ableton-live"}, Primary: "logic-pro"}})
	if _, err := f.studio(1, StudioInput{Confirm: true}); !errors.Is(err, ErrInvalid) {
		t.Fatal("incomplete accepted", err)
	}
	post(StudioInput{Templates: &workspace.StudioTemplates{Mode: "scratch"}})
	post(StudioInput{Resources: &workspace.StudioResources{Items: []string{"kits"}}})
	post(StudioInput{Workflow: &workspace.StudioWorkflow{Genres: "Soul", StudioDefaults: workspace.StudioDefaults{TempoBPM: 94}}})
	v := post(StudioInput{Goal: &workspace.StudioGoal{Text: "Finish harmonies"}})
	if v.StudioAnswers != nil || workspace.BuildHomeProfileFacts(v.Profile).Studio != nil {
		t.Fatal("draft in Manager facts")
	}
	v = post(StudioInput{Confirm: true})
	if v.Profile.StudioDraft != nil || v.Profile.MainApp.ID != "logic-pro" || v.Profile.Defaults.TempoBPM != 94 || v.StudioAnswers.Workflow.Genres != "Soul" {
		t.Fatal(v.Profile)
	}
	v = post(StudioInput{Goal: &workspace.StudioGoal{Text: "private draft"}})
	facts := workspace.BuildHomeProfileFacts(v.Profile).Studio
	prompt := strings.Join(workspace.RenderHomeProfilePromptLines(v.Profile), "\n")
	if facts.Goal != "Finish harmonies" || facts.Start != "scratch" || len(facts.DAWs) != 2 || strings.Contains(prompt, "private draft") || !strings.Contains(prompt, "Finish harmonies") || !strings.Contains(prompt, "Explicit song choices") {
		t.Fatal(prompt)
	}
	main := "ableton-live"
	v = f.mustFields(v, FieldsInput{MainApp: &main, Defaults: &DefaultsInput{TempoBPM: 101}})
	if v.StudioAnswers.DAWs.Primary != main || v.StudioAnswers.Workflow.TempoBPM != 101 || v.Profile.StudioDraft.DAWs != nil || v.Profile.StudioDraft.Workflow.TempoBPM != 101 {
		t.Fatal(v.Profile)
	}
	if _, err := f.studio(rev, StudioInput{Confirm: true}); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	if _, err := f.studio(v.Revision, StudioInput{Confirm: true}); !errors.Is(err, ErrInvalid) {
		t.Fatal("reused stale draft", err)
	}
}

func TestStudioRemovedManualAppIsNotADetection(t *testing.T) {
	f := newFixture(t)
	var v View
	for _, in := range []StudioInput{
		{DAWs: &workspace.StudioDAWs{Apps: []string{"pro-tools"}, Primary: "pro-tools"}},
		{Templates: &workspace.StudioTemplates{Mode: "none"}},
		{Resources: &workspace.StudioResources{NoPreference: true}},
		{Workflow: &workspace.StudioWorkflow{NoPreference: true}},
		{Goal: &workspace.StudioGoal{NoPreference: true}}, {Confirm: true},
		{DAWs: &workspace.StudioDAWs{NoPreference: true}}, {Confirm: true},
	} {
		var err error
		v, err = f.studio(v.Revision, in)
		if err != nil {
			t.Fatal(in, err)
		}
	}
	if len(v.Profile.Apps) != 0 || strings.Contains(strings.Join(workspace.RenderHomeProfilePromptLines(v.Profile), " "), "Pro Tools") {
		t.Fatal("manual selection became a detection")
	}
}

func TestStudioTemplateStartSkipsWorkflowWithoutChangingDefaults(t *testing.T) {
	f, _ := templatesFixture(t)
	v, err := f.commit(f.review().ReviewID)
	if err != nil {
		t.Fatal(err)
	}
	v = f.mustFields(v, FieldsInput{Defaults: &DefaultsInput{TempoBPM: 101}})
	post := func(in StudioInput) {
		t.Helper()
		v, err = f.studio(v.Revision, in)
		if err != nil {
			t.Fatal(err)
		}
	}
	pick := StudioInput{Templates: &workspace.StudioTemplates{Mode: "preferred", Picks: []workspace.StudioPick{{Key: v.StudioListing.Projects[0].Key, Use: "demos"}}}}
	goal := StudioInput{Goal: &workspace.StudioGoal{Text: "Finish an EP"}}
	post(StudioInput{DAWs: &workspace.StudioDAWs{Primary: "reaper", Apps: []string{"reaper"}}})
	post(pick)
	post(StudioInput{Resources: &workspace.StudioResources{NoPreference: true}})
	v, err = New(f.service.deps).Read(testOwner, testHome)
	if err != nil || !v.StudioTemplateStart || v.Profile.StudioDraft.Workflow != nil {
		t.Fatal("expected the shorter interview on resume", err)
	}
	f.service.deps.CatalogTemplates = func(*workspace.Workspace) *workspace.StudioListing {
		return &workspace.StudioListing{Source: "catalog", Partial: true}
	}
	if stale, readErr := f.service.Read(testOwner, testHome); readErr != nil || stale.StudioTemplateStart {
		t.Fatal("superseded pick still answers workflow", readErr)
	}
	if _, err := f.studio(v.Revision, goal); !errors.Is(err, ErrChanged) {
		t.Fatal("stale choice skipped workflow", err)
	}
	f.service.deps.CatalogTemplates = nil
	post(goal)
	post(StudioInput{Templates: &workspace.StudioTemplates{Mode: "scratch"}})
	if _, err := f.studio(v.Revision, StudioInput{Confirm: true}); !errors.Is(err, ErrInvalid) || v.StudioTemplateStart {
		t.Fatal("changing to scratch should require workflow again", err)
	}
	post(pick)
	post(StudioInput{Confirm: true})
	if !v.StudioTemplateStart || v.Profile.Defaults.TempoBPM != 101 || v.StudioAnswers.Workflow != nil || len(f.factsCalls) != 2 {
		t.Fatal("invented workflow, changed defaults or repeated a read")
	}
	post(StudioInput{Goal: &workspace.StudioGoal{NoPreference: true}})
	post(StudioInput{Confirm: true})
	post(StudioInput{Templates: &workspace.StudioTemplates{Mode: "uses_templates"}})
	if v.Profile.StudioDraft.Workflow != nil || v.StudioTemplateStart {
		t.Fatal("mistook a skipped question for an explicit answer on edit")
	}
	post(StudioInput{Workflow: &workspace.StudioWorkflow{Approach: "Track guitar first"}})
	post(pick)
	post(StudioInput{Confirm: true})
	if v.StudioAnswers.Workflow.Approach != "Track guitar first" {
		t.Fatal("lost an explicit workflow")
	}
}

func TestStudioConfirmationRechecksTemplateAndNeverRestoresConsent(t *testing.T) {
	f, _ := templatesFixture(t)
	v, err := f.commit(f.review().ReviewID)
	if err != nil {
		t.Fatal(err)
	}
	key := v.StudioListing.Projects[0].Key
	for _, in := range []StudioInput{
		{DAWs: &workspace.StudioDAWs{Apps: []string{"reaper"}, Primary: "reaper"}},
		{Templates: &workspace.StudioTemplates{Mode: "preferred", Picks: []workspace.StudioPick{{Key: key, Use: "demos"}}}},
		{Resources: &workspace.StudioResources{NoPreference: true}},
		{Workflow: &workspace.StudioWorkflow{NoPreference: true}},
		{Goal: &workspace.StudioGoal{NoPreference: true}},
	} {
		v, err = f.studio(v.Revision, in)
		if err != nil {
			t.Fatal(err)
		}
	}
	// A publication while waiting to save must be seen under the catalog lock.
	f.service.deps.WithCatalogLock = func(_ *workspace.Workspace, save func() error) error {
		f.service.deps.CatalogTemplates = func(*workspace.Workspace) *workspace.StudioListing {
			return &workspace.StudioListing{Source: "catalog", Projects: []workspace.StudioOption{{Key: "catalog-different", Name: "Band Session"}}}
		}
		return save()
	}
	if _, err = f.studio(v.Revision, StudioInput{Confirm: true}); !errors.Is(err, ErrChanged) {
		t.Fatal("substituted catalog", err)
	}
	f.service.deps.WithCatalogLock = nil
	f.service.deps.CatalogTemplates = nil
	v, err = f.service.TemplatesForget(testOwner, testHome, f.requestID())
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.studio(v.Revision, StudioInput{Confirm: true}); !errors.Is(err, ErrChanged) {
		t.Fatal("accepted revoked", err)
	}
	v, err = f.studio(v.Revision, StudioInput{Templates: &workspace.StudioTemplates{Mode: "none"}})
	if err != nil {
		t.Fatal(err)
	}
	v, err = f.studio(v.Revision, StudioInput{Confirm: true})
	if err != nil || v.Profile.Templates.Consent.Active() || len(f.factsCalls) != 2 {
		t.Fatal(err, f.factsCalls)
	}
}
