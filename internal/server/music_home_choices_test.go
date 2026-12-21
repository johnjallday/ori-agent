package server

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderagenthttp"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/personalassistanthttp"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A repeated press of the same plan finds its own conversion and only opens
// the Base's Map: nothing is installed, hired, connected or listed again.
func TestBaseSetupRepeatedPressOpensSameWorkspaceMap(t *testing.T) {
	store, home, _, _ := newPlacementFixture(t)
	digest := strings.Repeat("ab", 32)
	if err := store.Update(home.ID, func(ws *workspace.Workspace) error {
		ws.SetAssistantProgramState(&workspace.AssistantProgramState{ConversionReceipt: conversionReceipt(digest)})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	choices := &musicHomeChoices{b: &ServerBuilder{workspaceStore: store}}
	got, err := choices.Confirm(t.Context(), home.OwnerUserID, folderagent.RecordKey{WorkspaceID: home.ID}, folderagenthttp.HomeConfirm{Digest: digest})
	if err != nil || got.Route != "/workspaces/production-home?mode=map" || got.Notice != "" {
		t.Fatalf("a repeated press should only navigate to the converted Base's Map: %+v, %v", got, err)
	}
}

// hire-asks-for-model: with no default model, set-up's first step asks for
// one and installs nothing; with nothing to choose it links to Settings.
func TestMusicModelStepAsksBeforeAnythingIsInstalled(t *testing.T) {
	models := []folderagent.HireModel{{Provider: "claude", Model: "claude-sonnet-5-5", Label: "claude-sonnet-5-5 (claude)"}}
	ask := musicModelChoice(models, "")
	if ask.Action != "Use this model" || len(ask.Models) != 1 || !strings.Contains(ask.Next, "Nothing is installed") ||
		!strings.Contains(ask.Lines[0], "becomes Ori's default") || !strings.Contains(ask.Lines[0], "new hires") || ask.Settings != "" || ask.PluginDisclosure != nil {
		t.Fatalf("model step = %+v", ask)
	}
	none := musicModelSettings("", "")
	if none.Settings != "/settings#system-model" || none.Action != "" || none.Token != "" || none.Digest != "" ||
		!strings.Contains(none.Lines[0], "none is set up") || none.Lines[1] != "Your workspace has not changed." {
		t.Fatalf("no model to choose = %+v", none)
	}
	broken := musicModelSettings("gpt-x (openai)", "")
	if !strings.Contains(broken.Lines[0], "gpt-x (openai), which cannot be used right now") || broken.Action != "" {
		t.Fatalf("a default that cannot run = %+v", broken)
	}
	// base-lead-is-your-manager: a manager with no model of its own runs on
	// the default, so the step names it, never a "new manager".
	for _, line := range []string{
		musicModelChoice(models, "Music Production Manager").Lines[0],
		musicModelSettings("", "Music Production Manager").Lines[0],
		musicModelSettings("gpt-x (openai)", "Music Production Manager").Lines[0],
	} {
		if !strings.HasPrefix(line, "Music Production Manager leads the Base and has no model of its own") || strings.Contains(line, "new manager") {
			t.Fatalf("model step for the manager = %q", line)
		}
	}
}

// The refusal in place of the button names the ticket that holds it up.
func TestActiveTicketRefusalNamesTheTicket(t *testing.T) {
	for _, tc := range []struct {
		title         string
		waiting, open bool
		want          string
	}{
		{"Check the drum take", false, true, "The ticket “Check the drum take” is running. Finish or stop it before converting this workspace."},
		{"Pick a mix", true, true, "The ticket “Pick a mix” is waiting for your choice. Finish or stop it before converting this workspace."},
		{"", false, true, "Finish or stop the running or waiting ticket before converting this workspace."},
	} {
		if got := activeTicketRefusal(tc.title, tc.waiting, tc.open); got != tc.want {
			t.Fatalf("refusal = %q, want %q", got, tc.want)
		}
	}
}

func TestPluginReadyNoticeSaysWhatTheInstallDid(t *testing.T) {
	for _, tc := range []struct {
		preview personalassistanthttp.FolderHomeProviderPreview
		want    string
	}{
		{personalassistanthttp.FolderHomeProviderPreview{Version: musicFloor}, "Music Project Management " + musicFloor + " is installed."},
		{personalassistanthttp.FolderHomeProviderPreview{Installed: true, Version: musicFloor}, "Music Project Management is turned on."},
		{personalassistanthttp.FolderHomeProviderPreview{Installed: true, Update: true, Version: musicFloor}, "Music Project Management is updated to " + musicFloor + "."},
	} {
		if got := pluginReadyNotice(tc.preview); got != tc.want {
			t.Fatalf("notice = %q, want %q", got, tc.want)
		}
	}
}

// The model step saves only a model it offered, as Ori's default.
func TestMusicHomeModelStepSavesOnlyAnOfferedModelAsTheDefault(t *testing.T) {
	b, _ := hireDefaultBuilder(t)
	store, home, _, _ := newPlacementFixture(t)
	b.workspaceStore = store
	key := folderagent.RecordKey{WorkspaceID: home.ID}
	var p musicHomeIntent
	p.Key, p.Action = key, "choose-model"
	p.Target.Owner = home.OwnerUserID
	p.Models = []folderagent.HireModel{{Provider: "claude", Model: "claude-sonnet-5-5", Label: "claude-sonnet-5-5 (claude)"}}
	choices := &musicHomeChoices{b: b}

	_, err := choices.confirmModel(t.Context(), home.OwnerUserID, key, p, folderagenthttp.HomeConfirm{Digest: p.modelDigest(), Provider: "openai", Model: "gpt-x"})
	var refusal *folderagent.Refusal
	if !errors.As(err, &refusal) || refusal.Code != "home_model_required" || b.defaultModelSet() {
		t.Fatalf("a model the step did not offer: err %v, default set %v", err, b.defaultModelSet())
	}
	// The offered model becomes the default before set-up goes on. (The next
	// review cannot be drawn on this bare builder, which is fine here.)
	_, _ = choices.confirmModel(t.Context(), home.OwnerUserID, key, p, folderagenthttp.HomeConfirm{Digest: p.modelDigest(), Provider: "claude", Model: "claude-sonnet-5-5"})
	if provider, model := b.configManager.GetSystemModel(); provider != "claude" || model != "claude-sonnet-5-5" {
		t.Fatalf("default = %s/%s", provider, model)
	}
}

func baseSetupIntent() (musicHomeIntent, *projecttemplates.AssistantProgramHome) {
	var p musicHomeIntent
	p.Key = folderagent.RecordKey{WorkspaceID: "ws", Link: "link"}
	p.Revision, p.Folder, p.Workspace, p.Action = 3, "Ori Music Demo", "Music Production", "convert"
	p.Version, p.Provider, p.Model, p.Agents = musicFloor, "claude", "claude-sonnet-5-5", "Music Production Manager"
	p.Songs, p.Noun = 8, "songs"
	p.Target = workspace.HomeConversionTarget{WorkspaceID: "ws", Owner: "local", Lead: "Music Production Manager", LeadInstance: "i1",
		Reference: "link", Source: "/music/Ori Music Demo", Witness: "dev:ino", AccessDigest: "access", Version: 7}
	p.Pin = workspace.AssistantProgramHomeOwner{PluginID: "music-project-management", ProgramID: "music-production", PluginVersion: musicFloor, DeclarationDigest: "decl"}
	// As Music Project Management declares it: one required lead role,
	// which the manager takes, so nobody is hired.
	p.Lead = &baseLead{RoleID: "portfolio_manager", Label: "Music Portfolio Manager", Description: "Keeps the song list moving.",
		Name: "Music Production Manager", Instance: "i1", Provider: "claude", Model: "claude-opus-5-5"}
	decl := &projecttemplates.AssistantProgramHome{Roles: []projecttemplates.AssistantProgramHomeRole{
		{ID: "portfolio_manager", Label: "Music Portfolio Manager", Required: true, Primary: true, Role: "orchestrator"},
		{ID: "sample_library_manager", Label: "Sample Library Manager"},
	}}
	return p, decl
}

// withSecondRequiredRole is a plugin that requires another role besides the
// lead: that one is still hired.
func withSecondRequiredRole(p musicHomeIntent, decl *projecttemplates.AssistantProgramHome) (musicHomeIntent, *projecttemplates.AssistantProgramHome) {
	p.Hires = []homeHire{{RoleID: "mix_engineer", Name: "Mix Engineer", Base: "Mix Engineer", Description: "Prepares mixes."}}
	decl.Roles = append(decl.Roles, projecttemplates.AssistantProgramHomeRole{ID: "mix_engineer", Label: "Mix Engineer", Required: true, Role: "specialist"})
	return p, decl
}

// The digest binds everything the card showed: any change is a new plan, and
// a press of the old one is refused.
func TestBaseSetupDigestBindsEveryFactTheCardShowed(t *testing.T) {
	base, _ := baseSetupIntent()
	report := plugin.TrustReport{Name: "music-project-management", Fingerprint: "reviewed"}
	base.PluginReview = &personalassistanthttp.FolderHomeProviderPreview{PluginID: "music-project-management", Version: musicFloor, Source: "src", Disclosure: report}
	base.Tools = reaperTools(personalassistant.FolderInstallInstall)
	first := base.setupDigest()
	if len(first) != 64 || first != base.setupDigest() {
		t.Fatalf("digest is not a stable sha256: %q", first)
	}
	if base.modelDigest() == first {
		t.Fatal("the model step and the set-up must not share a digest")
	}
	for name, change := range map[string]func(*musicHomeIntent){
		"workspace version": func(p *musicHomeIntent) { p.Target.Version++ },
		"folder path":       func(p *musicHomeIntent) { p.Target.Source = "/elsewhere" },
		"folder identity":   func(p *musicHomeIntent) { p.Target.Witness = "dev:other" },
		"access":            func(p *musicHomeIntent) { p.Target.AccessDigest = "wider" },
		"report revision":   func(p *musicHomeIntent) { p.Revision++ },
		"hire name": func(p *musicHomeIntent) {
			p.Hires = []homeHire{{RoleID: "mix_engineer", Name: "Mix Engineer 2"}}
		},
		"lead renamed":       func(p *musicHomeIntent) { l := *p.Lead; l.Name = "Renamed Manager"; p.Lead = &l },
		"lead replaced":      func(p *musicHomeIntent) { l := *p.Lead; l.Instance = "i2"; p.Lead = &l },
		"lead's model":       func(p *musicHomeIntent) { l := *p.Lead; l.Model = "other"; p.Lead = &l },
		"lead runs on Ori's": func(p *musicHomeIntent) { l := *p.Lead; l.Provider, l.Model = "", ""; p.Lead = &l },
		"lead hired instead": func(p *musicHomeIntent) { p.Lead = nil },
		"model":              func(p *musicHomeIntent) { p.Model = "other" },
		"agents":             func(p *musicHomeIntent) { p.Agents += ", Helper" },
		"pin":                func(p *musicHomeIntent) { p.Pin.DeclarationDigest = "other" },
		"plugin release": func(p *musicHomeIntent) {
			copy := *p.PluginReview
			copy.Disclosure = plugin.TrustReport{Name: "music-project-management", Fingerprint: "another"}
			p.PluginReview = &copy
		},
		"plugin step": func(p *musicHomeIntent) {
			copy := *p.PluginReview
			copy.Installed = true
			p.PluginReview = &copy
		},
		"plugin ready": func(p *musicHomeIntent) { p.PluginReview = nil },
		"tools step":   func(p *musicHomeIntent) { p.Tools.Step = personalassistant.FolderInstallEnable },
		"tools release": func(p *musicHomeIntent) {
			p.Tools.Fingerprint = "another"
		},
		"tools state":   func(p *musicHomeIntent) { p.Tools.Revision = "moved" },
		"tools blocked": func(p *musicHomeIntent) { p.Tools.Step, p.Tools.Why = toolsUnavailable, "cannot" },
		"tools gone":    func(p *musicHomeIntent) { p.Tools = nil },
	} {
		p := base
		p.Hires = append([]homeHire(nil), base.Hires...)
		tools := *base.Tools
		p.Tools = &tools
		change(&p)
		if p.setupDigest() == first {
			t.Errorf("%s: the digest did not change", name)
		}
	}
}

// The card is the plan the press runs: the plugin step only when the plugin
// needs one, then the conversion, the manager taking the lead, the song list.
// No Portfolio Manager is hired (base-lead-is-your-manager).
func TestBaseSetupChoiceDrawsThePressStepsInOrder(t *testing.T) {
	report := plugin.TrustReport{Name: "music-project-management", Fingerprint: "reviewed"}
	for _, tc := range []struct {
		name   string
		review *personalassistanthttp.FolderHomeProviderPreview
		kinds  string
		first  string
	}{
		{"missing", &personalassistanthttp.FolderHomeProviderPreview{Version: musicFloor, Source: "src", Disclosure: report}, "plugin base lead songs", "Install Music Project Management"},
		{"turned off", &personalassistanthttp.FolderHomeProviderPreview{Installed: true, Version: musicFloor, Source: "src", Disclosure: report}, "plugin base lead songs", "Turn on Music Project Management"},
		{"older", &personalassistanthttp.FolderHomeProviderPreview{Installed: true, Update: true, InstalledVersion: previousMusicFloor, Version: musicFloor, Source: "src", Disclosure: report}, "plugin base lead songs", "Update Music Project Management"},
		{"already on", nil, "base lead songs", "Make this workspace the Base"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, decl := baseSetupIntent()
			p.PluginReview = tc.review
			got := (&musicHomeChoices{}).setupChoice(p, decl)
			if got.Token != "" || got.Digest != p.setupDigest() || got.Action != "Set up Base" || got.Plan == nil {
				t.Fatalf("the card must carry the plan's digest and no token: %+v", got)
			}
			var kinds []string
			var all strings.Builder
			for _, step := range got.Plan.Steps {
				kinds = append(kinds, step.Kind)
				all.WriteString(step.Title + " " + step.Detail + " ")
			}
			if strings.Join(kinds, " ") != tc.kinds || got.Plan.Steps[0].Title != tc.first {
				t.Fatalf("steps = %v, first %q", kinds, got.Plan.Steps[0].Title)
			}
			text := all.String()
			for _, want := range []string{"Your manager leads the Base",
				"Music Production Manager keeps its name, face, model and conversations, and takes on the Music Portfolio Manager role’s instructions and skill in this Base.",
				"List the songs in Ori Music Demo", "No song workspaces are made"} {
				if !strings.Contains(text, want) {
					t.Errorf("missing %q in %q", want, text)
				}
			}
			if strings.Contains(text, "Hire") || strings.Contains(text, "stays on the team") || strings.Contains(strings.ToLower(text), "no download") {
				t.Fatalf("the card promises what the press does not do: %q", text)
			}
			if lead := got.Plan.Steps[len(got.Plan.Steps)-2]; lead.Chip != "claude-opus-5-5" {
				t.Fatalf("the lead keeps its own model: %+v", lead)
			}
			if (got.PluginDisclosure != nil) != (tc.review != nil) {
				t.Fatalf("the plugin's permissions must show exactly when the press changes the plugin: %v", got.PluginDisclosure)
			}
			if got.Plan.Kept[0] != "Address" || !strings.Contains(got.Plan.Access, "stop opening the files in Ori Music Demo") || got.Plan.Path != p.Target.Source {
				t.Fatalf("plan = %+v", got.Plan)
			}
			// One manager, the same agent, drawn as the lead after.
			after := got.Plan.After.Agents
			if len(after) != 1 || after[0].Name != "Music Production Manager" || !after[0].Lead || after[0].New || after[0].Role != "Leads the Base" {
				t.Fatalf("after = %+v", after)
			}
			if got.Plan.Now.Agents[0].Role != "Manager" || !got.Plan.Now.Agents[0].Lead {
				t.Fatalf("now = %+v", got.Plan.Now.Agents)
			}
			if got.Plan.After.Folder.Count != 8 || got.Plan.After.Folder.Noun != "songs" || !got.Plan.After.Folder.Songs || got.Plan.Now.Folder.Songs {
				t.Fatalf("folders: %+v → %+v", got.Plan.Now.Folder, got.Plan.After.Folder)
			}
		})
	}
}

// reaperTools is the songs' integration in the given step, as the card reads it.
func reaperTools(step string) *baseTools {
	entry, _ := reviewedintegration.Get("ori_reaper")
	t := &baseTools{Entry: entry, Songs: 7, Step: step, Version: entry.MinimumVersion, Fingerprint: "fp", Revision: "rev"}
	if step == personalassistant.FolderInstallUpdate {
		t.Installed = "0.14.2"
	}
	t.Review = reaperProjection(t.Installed, false)
	t.Review.Trust = &plugin.TrustReport{Name: entry.PluginID, Fingerprint: "fp"}
	return t
}

// base-hires-assistant: the songs' tools are a step after the hires and
// before the song list, with what their review shows; tools that cannot be
// installed are no step, and the card says why.
func TestBaseSetupChoiceDrawsTheToolsStep(t *testing.T) {
	for _, tc := range []struct {
		name  string
		tools *baseTools
		kinds string
		why   bool
	}{
		{"install", reaperTools(personalassistant.FolderInstallInstall), "base lead tools songs", false},
		{"update", reaperTools(personalassistant.FolderInstallUpdate), "base lead tools songs", false},
		{"ready", &baseTools{Songs: 7}, "base lead songs", false},
		{"blocked", &baseTools{Songs: 7, Step: toolsUnavailable, Why: "Ori REAPER Plugin runs only on Macs with Apple silicon, so set-up does not install it."}, "base lead songs", true},
		{"none", nil, "base lead songs", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, decl := baseSetupIntent()
			p.Tools = tc.tools
			got := (&musicHomeChoices{}).setupChoice(p, decl)
			var kinds []string
			for _, step := range got.Plan.Steps {
				kinds = append(kinds, step.Kind)
			}
			if strings.Join(kinds, " ") != tc.kinds {
				t.Fatalf("steps = %v", kinds)
			}
			shown := got.Plan.Tools
			switch {
			case tc.why:
				if shown == nil || shown.Step != "" || shown.Why != tc.tools.Why || shown.Trust != nil {
					t.Fatalf("blocked tools on the card = %+v", shown)
				}
			case tc.tools != nil && tc.tools.runs():
				if shown == nil || shown.Step != tc.tools.Step || shown.Trust == nil || shown.About == "" {
					t.Fatalf("tools on the card = %+v", shown)
				}
				if tc.tools.Step == personalassistant.FolderInstallUpdate && got.Plan.Steps[2].Chip != "0.14.2 → 0.15.0" {
					t.Fatalf("update chip = %q", got.Plan.Steps[2].Chip)
				}
			default:
				if shown != nil {
					t.Fatalf("no tools section expected: %+v", shown)
				}
			}
		})
	}
}

// A plugin that requires another role besides the lead still hires it, drawn
// as new; the manager still leads, first in the picture, and other agents stay.
func TestBaseSetupChoiceStillHiresOtherRequiredRoles(t *testing.T) {
	p, decl := withSecondRequiredRole(baseSetupIntent())
	p.Agents = "Helper, Music Production Manager"
	got := (&musicHomeChoices{}).setupChoice(p, decl)
	var kinds, titles []string
	for _, step := range got.Plan.Steps {
		kinds, titles = append(kinds, step.Kind), append(titles, step.Title)
	}
	if strings.Join(kinds, " ") != "base lead hire songs" || titles[2] != "Hire Mix Engineer" || got.Plan.Steps[2].Chip != "claude-sonnet-5-5" {
		t.Fatalf("steps = %v %v", kinds, titles)
	}
	after := got.Plan.After.Agents
	if len(after) != 3 || after[0].Name != "Music Production Manager" || !after[0].Lead ||
		after[1].Name != "Helper" || after[1].Role != "Stays on the team" || after[1].Lead ||
		after[2].Name != "Mix Engineer" || !after[2].New || after[2].Lead || after[2].AgentRole != "specialist" {
		t.Fatalf("after = %+v", after)
	}
}

// N8: the picture draws the manager from its saved record (its character), as
// the Base's Map will, whatever the page's own copy of the agent holds.
func TestBaseSetupPictureDrawsAgentsFromTheirSavedLook(t *testing.T) {
	dir := t.TempDir()
	agents, err := store.NewFileStore(filepath.Join(dir, "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	if err := agents.CreateAgent("Music Production Manager", nil); err != nil {
		t.Fatal(err)
	}
	saved, _ := agents.GetAgent("Music Production Manager")
	saved.Role = "orchestrator"
	saved.EnsureAppearance()
	saved.Appearance.SetCharacter("project-coordinator", 1)
	if err := agents.SetAgent("Music Production Manager", saved); err != nil {
		t.Fatal(err)
	}
	p, decl := withSecondRequiredRole(baseSetupIntent())
	got := (&musicHomeChoices{b: &ServerBuilder{st: agents}}).setupChoice(p, decl)
	for _, side := range []folderagenthttp.HomeSetupSide{got.Plan.Now, got.Plan.After} {
		manager := side.Agents[0]
		look, ok := manager.Appearance.(*types.AgentAppearance)
		if manager.Name != "Music Production Manager" || manager.AgentRole != "orchestrator" || !ok || look.Mode != types.AppearanceModeCharacter || !manager.Lead {
			t.Fatalf("%s side draws the manager as %+v", side.Label, manager)
		}
	}
	if hire := got.Plan.After.Agents[1]; hire.Appearance != nil || hire.Lead || !hire.New {
		t.Fatalf("a new hire is drawn with the face it is saved with (generated): %+v", hire)
	}
}

// Before the press changes anything it checks the manager is the one Ori
// loaded: a definition edited outside Ori is refused (and read in, so the next
// review shows it), never overwritten.
func TestBaseSetupLeadReadyRefusesADefinitionChangedOnDisk(t *testing.T) {
	dir := t.TempDir()
	agents, err := store.NewFileStore(filepath.Join(dir, "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	if err := agents.CreateAgent("Music Production Manager", &store.CreateAgentConfig{SystemPrompt: "own"}); err != nil {
		t.Fatal(err)
	}
	choices := &musicHomeChoices{b: &ServerBuilder{st: agents}}
	p, _ := baseSetupIntent()
	if err := choices.leadReady(t.Context(), p); err != nil {
		t.Fatalf("an untouched manager = %v", err)
	}
	path := filepath.Join(dir, "agents", "Music Production Manager", "agent_settings.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	edited := strings.Replace(string(data), `"own"`, `"edited outside Ori"`, 1)
	if err := os.WriteFile(path, []byte(edited), 0o600); err != nil {
		t.Fatal(err)
	}
	err = choices.leadReady(t.Context(), p)
	var refusal *folderagent.Refusal
	if !errors.As(err, &refusal) || !strings.Contains(refusal.Message, "changed outside Ori") || !strings.Contains(refusal.Message, "Nothing was set up") {
		t.Fatalf("refusal = %v", err)
	}
	if after, _ := os.ReadFile(path); string(after) != edited {
		t.Fatal("the outside edit was overwritten")
	}
	if err := choices.leadReady(t.Context(), p); err != nil {
		t.Fatalf("after the change is read in, a new review may go on: %v", err)
	}
	p.Lead.Name = "Gone Manager"
	if err := choices.leadReady(t.Context(), p); !errors.As(err, &refusal) {
		t.Fatalf("a manager that is gone = %v", err)
	}
	p.Lead = nil
	if err := choices.leadReady(t.Context(), p); err != nil {
		t.Fatalf("no lead to check = %v", err)
	}
}

// The manager's own model is its Base copy's, else its saved definition's;
// empty when Ori's default would run it.
func TestBaseSetupOwnModelReadsTheCopyFirst(t *testing.T) {
	dir := t.TempDir()
	agents, err := store.NewFileStore(filepath.Join(dir, "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	if err := agents.CreateAgent("Manager", &store.CreateAgentConfig{LLMProvider: "openai", Model: "gpt-x"}); err != nil {
		t.Fatal(err)
	}
	if err := agents.CreateAgent("Bare", nil); err != nil {
		t.Fatal(err)
	}
	workspaces, home, _, _ := newPlacementFixture(t)
	choices := &musicHomeChoices{b: &ServerBuilder{st: agents, workspaceStore: workspaces}}
	if provider, model := choices.ownModel(home.ID, "Manager"); provider != "openai" || model != "gpt-x" {
		t.Fatalf("definition model = %s/%s", provider, model)
	}
	if err := workspaces.SaveWorkspaceAgent(home.ID, "Manager", &agent.Agent{Settings: types.Settings{Provider: "claude", Model: "claude-opus-5-5"}}); err != nil {
		t.Fatal(err)
	}
	if provider, model := choices.ownModel(home.ID, "Manager"); provider != "claude" || model != "claude-opus-5-5" {
		t.Fatalf("copy model = %s/%s", provider, model)
	}
	if _, model := choices.ownModel(home.ID, "Bare"); !(types.Settings{Model: model}).UsesDefaultModel() {
		t.Fatalf("an agent with no model of its own = %q", model)
	}
}

// fakeSongLibrary records which commits ran.
type fakeSongLibrary struct {
	state   sessionhttp.PortfolioLibraryState
	linked  int
	path    string
	scan    bool
	review  sessionhttp.PortfolioTreeScanReview
	outcome sessionhttp.PortfolioScanOutcome
	rootErr error
	commits []string
}

func (f *fakeSongLibrary) PortfolioLibraryState(string, string, string) (sessionhttp.PortfolioLibraryState, error) {
	return f.state, nil
}
func (f *fakeSongLibrary) ReviewPortfolioLibrary(string, string) (string, int, error) {
	return "init-token", f.linked, nil
}
func (f *fakeSongLibrary) CommitPortfolioLibrary(_, _, token, key string) error {
	f.commits = append(f.commits, "start:"+token+":"+key)
	return nil
}
func (f *fakeSongLibrary) ReviewPortfolioRoot(ctx context.Context, owner, homeID, offerID string, resolver projectlibrary.PortfolioRootResolver) (string, string, bool, error) {
	if f.rootErr != nil {
		return "", "", false, f.rootErr
	}
	path, witness, _ := resolver.PortfolioRoot(ctx, owner, offerID, homeID)
	if witness == "" {
		return "", "", false, errors.New("no witness")
	}
	if f.path != "" {
		path = f.path
	}
	return "root-token", path, f.scan, nil
}
func (f *fakeSongLibrary) CommitPortfolioRoot(_, _, token, key string) (string, error) {
	f.commits = append(f.commits, "connect:"+token+":"+key)
	return "root-1", nil
}
func (f *fakeSongLibrary) ReviewPortfolioTreeScan(_, _, rootID string) (sessionhttp.PortfolioTreeScanReview, error) {
	review := f.review
	review.RootID = rootID
	return review, nil
}
func (f *fakeSongLibrary) CommitPortfolioTreeScan(_ context.Context, _, _, _, token, key string) (sessionhttp.PortfolioScanOutcome, error) {
	f.commits = append(f.commits, "list:"+token+":"+key)
	return f.outcome, nil
}

// The press is bound to what the card showed: when a song-list step's own
// review differs (saved links to import, another folder, a wider scope, a
// scan to interrupt), it stops before that step and never widens.
func TestListBaseSongsStopsBeforeAStepWhoseReviewDiffers(t *testing.T) {
	p, _ := baseSetupIntent()
	want := expectedBaseSongs()
	fine := sessionhttp.PortfolioTreeScanReview{Token: "scan-token", RootPath: p.Target.Source, Scope: want.Scope, MaxEntries: want.MaxEntries, IncludesScan: true}
	receipt := conversionReceipt(p.setupDigest())
	for _, tc := range []struct {
		name    string
		lib     fakeSongLibrary
		stop    string
		commits []string
	}{
		{"every step as shown", fakeSongLibrary{review: fine, outcome: sessionhttp.PortfolioScanOutcome{Status: "complete", Listed: 8}}, "",
			[]string{"start", "connect", "list"}},
		{"cut short by its limits", fakeSongLibrary{review: fine, outcome: sessionhttp.PortfolioScanOutcome{Status: "partial", Listed: 3, Partial: true}}, "",
			[]string{"start", "connect", "list"}},
		{"saved links to import", fakeSongLibrary{linked: 2, review: fine}, "it would also bring in 2 saved links", nil},
		{"another folder", fakeSongLibrary{path: "/music/Other", review: fine}, "its review differs", []string{"start"}},
		{"folder gone", fakeSongLibrary{rootErr: projectlibrary.ErrUnavailable, review: fine}, "moved or changed", []string{"start"}},
		{"connect would scan", fakeSongLibrary{scan: true, review: fine}, "its review differs", []string{"start"}},
		{"a scan to interrupt", fakeSongLibrary{review: func() sessionhttp.PortfolioTreeScanReview { r := fine; r.InterruptsPriorScan = true; return r }()}, "the listing differs", []string{"start", "connect"}},
		{"song details", fakeSongLibrary{review: func() sessionhttp.PortfolioTreeScanReview { r := fine; r.ReadsSongDetails = true; return r }()}, "the listing differs", []string{"start", "connect"}},
		{"wider scope", fakeSongLibrary{review: func() sessionhttp.PortfolioTreeScanReview {
			r := fine
			r.Scope = projectlibrary.ScanScopeSongNames
			return r
		}()}, "the listing differs", []string{"start", "connect"}},
		{"listing failed", fakeSongLibrary{review: fine, outcome: sessionhttp.PortfolioScanOutcome{Status: "failed"}}, "did not finish", []string{"start", "connect", "list"}},
		{"already listed", fakeSongLibrary{state: sessionhttp.PortfolioLibraryState{Initialized: true, RootID: "root-1", Scanned: true}, review: fine}, "", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store, home, _, _ := newPlacementFixture(t)
			if err := store.Update(home.ID, func(ws *workspace.Workspace) error {
				ws.SetAssistantProgramState(&workspace.AssistantProgramState{HomeSetup: workspace.NewHomeSetupProgress("Ori Music Demo", time.Now())})
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			lib := tc.lib
			got := listBaseSongs(t.Context(), &lib, store, "local", home.ID, p, receipt)
			if (tc.stop == "") != (got == "") || !strings.Contains(got, tc.stop) {
				t.Fatalf("stop = %q, want %q", got, tc.stop)
			}
			var steps []string
			for _, commit := range lib.commits {
				parts := strings.Split(commit, ":")
				steps = append(steps, parts[0])
				if !strings.HasPrefix(strings.Join(parts[2:], ":"), "base-setup:"+receipt[:24]+":") {
					t.Fatalf("commit %q is not keyed to this press", commit)
				}
			}
			if strings.Join(steps, " ") != strings.Join(tc.commits, " ") {
				t.Fatalf("commits = %v, want %v", steps, tc.commits)
			}
			saved, _ := store.Get(home.ID)
			connected := saved.GetAssistantProgramState().GetHomeSetup().RootID == "root-1"
			if wantRoot := len(tc.commits) >= 2 || tc.name == "already listed"; connected != wantRoot {
				t.Fatalf("set-up record root = %q", saved.GetAssistantProgramState().GetHomeSetup().RootID)
			}
		})
	}
}
