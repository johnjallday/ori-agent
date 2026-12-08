package folderagent

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/charactercatalog"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

type fakeHiring struct {
	models []HireModel
	agents []HireAgent
	taken  map[string]bool
}

func (f fakeHiring) Character(context.Context, string, folderlook.RootPolicy) string {
	return "project-coordinator"
}

func (f fakeHiring) Models(context.Context) []HireModel         { return f.models }
func (f fakeHiring) Agents(context.Context, string) []HireAgent { return f.agents }
func (f fakeHiring) AgentExists(name string) bool               { return f.taken[strings.ToLower(name)] }

func hiringHarness(t *testing.T, hiring fakeHiring) *harness {
	t.Helper()
	h := newHarness(t, demo(t))
	h.svc.deps.Hiring = hiring
	return h
}

var sonnet = HireModel{Provider: "claude", Model: "claude-sonnet-5-5", Label: "claude-sonnet-5-5 (claude)", Default: true}

func TestHire_CardOffersAgentModelsAndRoster(t *testing.T) {
	h := hiringHarness(t, fakeHiring{
		models: []HireModel{sonnet, {Provider: "openai", Model: "gpt-x", Label: "gpt-x (openai)"}},
		agents: []HireAgent{{Name: "Atlas", Model: "claude-sonnet-5-5"}},
	})
	chosen, err := h.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	if err != nil {
		t.Fatal(err)
	}
	hire := chosen.Hire
	if chosen.Action != "Hire & build" || hire == nil || hire.AgentName != "Ori Music Demo Manager" ||
		hire.Model != "claude-sonnet-5-5" || hire.Provider != "claude" || len(hire.Models) != 2 ||
		len(hire.Agents) != 1 || hire.Existing != "" || hire.NameMax != AgentNameMaxRunes || hire.Character != "project-coordinator" {
		t.Fatalf("card hire = %+v", hire)
	}
	// Nothing is created by choosing.
	if len(h.ws.created) != 0 {
		t.Fatalf("created on choose: %+v", h.ws.created)
	}
}

func TestHire_SavedManagerIsPreselectedAndReused(t *testing.T) {
	h := hiringHarness(t, fakeHiring{models: []HireModel{sonnet},
		agents: []HireAgent{{Name: "Ori Music Demo Manager"}}, taken: map[string]bool{"ori music demo manager": true}})
	chosen, _ := h.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	if chosen.Hire.Existing != "Ori Music Demo Manager" {
		t.Fatalf("existing = %q", chosen.Hire.Existing)
	}
	if _, err := h.svc.Start(context.Background(), "u1", chosen.Token, "", Hire{Existing: "ori music demo manager", Character: "not-a-character"}); err != nil {
		t.Fatal(err)
	}
	h.svc.Wait()
	req := h.ws.created[0]
	if !req.BindExisting || req.AgentName != "Ori Music Demo Manager" || req.Model != "" || req.Character != "" || req.CharacterVersion != 0 {
		t.Fatalf("create = %+v", req)
	}
}

func TestHire_NewAgentCarriesNameModelAndMandate(t *testing.T) {
	h := hiringHarness(t, fakeHiring{models: []HireModel{sonnet, {Provider: "openai", Model: "gpt-x"}}, agents: []HireAgent{}})
	chosen, _ := h.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	view, err := h.svc.Start(context.Background(), "u1", chosen.Token, "List the songs",
		Hire{Name: "  Song   Keeper ", Provider: "openai", Model: "gpt-x", Mandate: "Keep my songs moving", Character: "operations-keeper"})
	if err != nil {
		t.Fatal(err)
	}
	h.svc.Wait()
	req := h.ws.created[0]
	character, _ := charactercatalog.MustLoad().Get("operations-keeper")
	if req.BindExisting || req.AgentName != "Song Keeper" || req.Provider != "openai" || req.Model != "gpt-x" ||
		req.Mandate != "Keep my songs moving" || req.Mission != "" || view.AgentName != "Song Keeper" ||
		req.Character != "operations-keeper" || req.CharacterVersion != character.EntryVersion {
		t.Fatalf("create = %+v view agent %q", req, view.AgentName)
	}
	// No mandate: the brief is the mandate; no model sent: "No model yet".
	h2 := hiringHarness(t, fakeHiring{models: []HireModel{sonnet}, agents: []HireAgent{}})
	c2, _ := h2.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	if _, err := h2.svc.Start(context.Background(), "u1", c2.Token, "", Hire{}); err != nil {
		t.Fatal(err)
	}
	h2.svc.Wait()
	if r := h2.ws.created[0]; r.Mandate != DefaultBrief || r.Model != "" || r.Provider != "" || r.Character != "" || r.CharacterVersion != 0 {
		t.Fatalf("defaults = %+v", r)
	}
}

func TestHire_WithoutASystemModelNoModelIsPreselected(t *testing.T) {
	h := hiringHarness(t, fakeHiring{models: []HireModel{{Provider: "claude_code", Model: "sonnet", Label: "sonnet (claude_code)"}}})
	chosen, _ := h.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	if chosen.Hire.Model != "" || chosen.Hire.Provider != "" || len(chosen.Hire.Models) != 1 {
		t.Fatalf("hire = %+v", chosen.Hire)
	}
}

// modelerHiring is fakeHiring that also knows Ori's default model: whether one
// is set, and the saves a hire asked for (folderagent.DefaultModeler).
type modelerHiring struct {
	fakeHiring
	set   bool
	saved []string
	err   error
}

func (m *modelerHiring) DefaultModelSet() bool { return m.set }

func (m *modelerHiring) SaveDefaultModel(_ context.Context, provider, model string) error {
	if m.err != nil {
		return m.err
	}
	m.saved = append(m.saved, provider+"/"+model)
	m.set = true
	return nil
}

var unsetModels = []HireModel{
	{Provider: "claude", Model: "claude-sonnet-5-5", Label: "claude-sonnet-5-5 (claude)"},
	{Provider: "openai", Model: "gpt-x", Label: "gpt-x (openai)"},
}

func modelerHarness(t *testing.T, hiring *modelerHiring) *harness {
	t.Helper()
	h := newHarness(t, demo(t))
	h.svc.deps.Hiring = hiring
	return h
}

func TestHire_WithNoDefaultModelTheCardAsksAndTheChoiceBecomesTheDefault(t *testing.T) {
	hiring := &modelerHiring{fakeHiring: fakeHiring{models: unsetModels, agents: []HireAgent{{Name: "Atlas"}}}}
	h := modelerHarness(t, hiring)
	chosen, err := h.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	if err != nil {
		t.Fatal(err)
	}
	if !chosen.Hire.AskModel || chosen.Hire.Model != "" || chosen.Hire.Provider != "" {
		t.Fatalf("hire = %+v, want it to ask for a model with none preselected", chosen.Hire)
	}
	// A new agent without a model is refused: nothing saved, nothing created.
	_, err = h.svc.Start(context.Background(), "u1", chosen.Token, "", Hire{})
	var refusal *Refusal
	if !errors.As(err, &refusal) || refusal.Code != "agent_model_required" || !strings.Contains(refusal.Message, "default model") {
		t.Fatalf("no model: err = %v", err)
	}
	if len(hiring.saved) != 0 || len(h.ws.created) != 0 {
		t.Fatalf("a refused hire saved %v and created %+v", hiring.saved, h.ws.created)
	}
	// The chosen model is saved as the default, then the agent is hired on it.
	if _, err := h.svc.Start(context.Background(), "u1", chosen.Token, "", Hire{Provider: "claude", Model: "claude-sonnet-5-5"}); err != nil {
		t.Fatal(err)
	}
	h.svc.Wait()
	if len(hiring.saved) != 1 || hiring.saved[0] != "claude/claude-sonnet-5-5" {
		t.Fatalf("saved = %v", hiring.saved)
	}
	if req := h.ws.created[0]; req.Provider != "claude" || req.Model != "claude-sonnet-5-5" || req.BindExisting {
		t.Fatalf("create = %+v", req)
	}
}

func TestHire_OneOfYourAgentsAsksNothingAndSavesNoDefault(t *testing.T) {
	hiring := &modelerHiring{fakeHiring: fakeHiring{models: unsetModels, agents: []HireAgent{{Name: "Atlas"}}}}
	h := modelerHarness(t, hiring)
	chosen, _ := h.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	if _, err := h.svc.Start(context.Background(), "u1", chosen.Token, "", Hire{Existing: "Atlas"}); err != nil {
		t.Fatal(err)
	}
	h.svc.Wait()
	if len(hiring.saved) != 0 || !h.ws.created[0].BindExisting {
		t.Fatalf("saved %v, create %+v", hiring.saved, h.ws.created)
	}
}

func TestHire_ADefaultThatCannotBeSavedHiresNothingAndKeepsTheChoice(t *testing.T) {
	hiring := &modelerHiring{
		fakeHiring: fakeHiring{models: unsetModels},
		err: &Refusal{Code: "model_save_failed", Status: 503,
			Message: "Ori could not save its default model, so nothing was hired. Try again."},
	}
	h := modelerHarness(t, hiring)
	chosen, _ := h.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	_, err := h.svc.Start(context.Background(), "u1", chosen.Token, "", Hire{Provider: "openai", Model: "gpt-x"})
	var refusal *Refusal
	if !errors.As(err, &refusal) || refusal.Code != "model_save_failed" {
		t.Fatalf("err = %v", err)
	}
	if len(h.ws.created) != 0 {
		t.Fatalf("created %+v after the default could not be saved", h.ws.created)
	}
	// Pressing again once the save works goes through on the same card.
	hiring.err = nil
	if _, err := h.svc.Start(context.Background(), "u1", chosen.Token, "", Hire{Provider: "openai", Model: "gpt-x"}); err != nil {
		t.Fatalf("retry: %v", err)
	}
	h.svc.Wait()
	if len(hiring.saved) != 1 || h.ws.created[0].Model != "gpt-x" {
		t.Fatalf("saved %v, create %+v", hiring.saved, h.ws.created)
	}
}

func TestHire_AnExistingDefaultIsNeverReplacedOrAskedFor(t *testing.T) {
	// A default is set (here one whose provider cannot run, so no model is
	// marked): nothing is asked, and a hire without a model still goes ahead.
	hiring := &modelerHiring{fakeHiring: fakeHiring{models: unsetModels}, set: true}
	h := modelerHarness(t, hiring)
	chosen, _ := h.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	if chosen.Hire.AskModel {
		t.Fatalf("hire = %+v, want no ask while a default is set", chosen.Hire)
	}
	if _, err := h.svc.Start(context.Background(), "u1", chosen.Token, "", Hire{Provider: "openai", Model: "gpt-x"}); err != nil {
		t.Fatal(err)
	}
	h.svc.Wait()
	if len(hiring.saved) != 0 || h.ws.created[0].Model != "gpt-x" {
		t.Fatalf("saved %v, create %+v", hiring.saved, h.ws.created)
	}

	// Set in Settings after the card was drawn: the hire takes its model and
	// leaves the new default alone.
	late := &modelerHiring{fakeHiring: fakeHiring{models: unsetModels}}
	h2 := modelerHarness(t, late)
	card, _ := h2.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	if !card.Hire.AskModel {
		t.Fatal("the card should ask while no default is set")
	}
	late.set = true
	if _, err := h2.svc.Start(context.Background(), "u1", card.Token, "", Hire{Provider: "openai", Model: "gpt-x"}); err != nil {
		t.Fatal(err)
	}
	h2.svc.Wait()
	if len(late.saved) != 0 {
		t.Fatalf("a default set since the card was drawn was replaced: %v", late.saved)
	}
}

func TestHire_WithNothingToChooseTheHireGoesAheadWithoutAModel(t *testing.T) {
	hiring := &modelerHiring{fakeHiring: fakeHiring{}}
	h := modelerHarness(t, hiring)
	chosen, _ := h.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	if chosen.Hire.AskModel || len(chosen.Hire.Models) != 0 {
		t.Fatalf("hire = %+v", chosen.Hire)
	}
	if _, err := h.svc.Start(context.Background(), "u1", chosen.Token, "", Hire{}); err != nil {
		t.Fatal(err)
	}
	h.svc.Wait()
	if len(hiring.saved) != 0 || h.ws.created[0].Model != "" {
		t.Fatalf("saved %v, create %+v", hiring.saved, h.ws.created)
	}
}

func TestHire_RefusalsCreateNothingAndKeepTheChoice(t *testing.T) {
	h := hiringHarness(t, fakeHiring{models: []HireModel{sonnet}, agents: []HireAgent{{Name: "Atlas"}},
		taken: map[string]bool{"atlas": true}})
	chosen, _ := h.svc.Choose(context.Background(), "u1", personalassistant.FolderChoice{Picker: true})
	for _, tc := range []struct {
		hire Hire
		code string
	}{
		{Hire{Name: "Atlas"}, "agent_name_taken"},
		{Hire{Name: "a/b"}, "agent_name_invalid"},
		{Hire{Name: strings.Repeat("n", AgentNameMaxRunes+1)}, "agent_name_invalid"},
		{Hire{Model: "made-up"}, "agent_model_unknown"},
		{Hire{Character: "made-up"}, "agent_character_unknown"},
		{Hire{Character: string(charactercatalog.MustLoad().ReservedGuideID)}, "agent_character_unknown"},
		{Hire{Existing: "Someone Else"}, "agent_unknown"},
	} {
		_, err := h.svc.Start(context.Background(), "u1", chosen.Token, "", tc.hire)
		var refusal *Refusal
		if !errors.As(err, &refusal) || refusal.Code != tc.code {
			t.Fatalf("%+v: err = %v", tc.hire, err)
		}
	}
	if len(h.ws.created) != 0 {
		t.Fatalf("a refusal created %+v", h.ws.created)
	}
	// The choice is still held: a valid hire goes through.
	if _, err := h.svc.Start(context.Background(), "u1", chosen.Token, "", Hire{Existing: "Atlas"}); err != nil {
		t.Fatalf("after refusals: %v", err)
	}
	// That Start began a look; let it finish before the temp folder goes.
	h.svc.Wait()
}
