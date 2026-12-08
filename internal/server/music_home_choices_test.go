package server

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderagenthttp"
	"github.com/johnjallday/ori-agent/internal/personalassistanthttp"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestMusicHomeSetupReplayOpensSameWorkspaceMap(t *testing.T) {
	store, home, _, _ := newPlacementFixture(t)
	const token = "reviewed-home-setup"
	if err := store.Update(home.ID, func(ws *workspace.Workspace) error {
		ws.SetAssistantProgramState(&workspace.AssistantProgramState{ConversionReceipt: conversionReceipt(token)})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	choices := musicHomeChoices{b: &ServerBuilder{workspaceStore: store}}
	got, err := choices.Confirm(t.Context(), home.OwnerUserID, folderagent.RecordKey{WorkspaceID: home.ID}, folderagenthttp.HomeConfirm{Token: token})
	if err != nil || got.Route != "/workspaces/production-home?mode=map" || got.FolderOffer != "" {
		t.Fatalf("replayed setup should only navigate to the converted Home's Map: %+v, %v", got, err)
	}
}

// hire-asks-for-model: with no default model, set-up's first step asks for
// one and installs nothing; with nothing to choose it links to Settings.
func TestMusicModelStepAsksBeforeAnythingIsInstalled(t *testing.T) {
	models := []folderagent.HireModel{{Provider: "claude", Model: "claude-sonnet-5-5", Label: "claude-sonnet-5-5 (claude)"}}
	ask := musicModelChoice(models)
	if ask.Action != "Use this model" || len(ask.Models) != 1 || !strings.Contains(ask.Next, "Nothing is installed") ||
		!strings.Contains(ask.Lines[0], "becomes Ori's default") || ask.Settings != "" || ask.PluginDisclosure != nil {
		t.Fatalf("model step = %+v", ask)
	}
	none := musicModelSettings("")
	if none.Settings != "/settings#system-model" || none.Action != "" || none.Token != "" ||
		!strings.Contains(none.Lines[0], "none is set up") || none.Lines[1] != "Your workspace has not changed." {
		t.Fatalf("no model to choose = %+v", none)
	}
	broken := musicModelSettings("gpt-x (openai)")
	if !strings.Contains(broken.Lines[0], "gpt-x (openai), which cannot be used right now") || broken.Action != "" {
		t.Fatalf("a default that cannot run = %+v", broken)
	}
}

func TestPluginReadyNoticeSaysWhatTheInstallDid(t *testing.T) {
	for _, tc := range []struct {
		preview personalassistanthttp.FolderHomeProviderPreview
		want    string
	}{
		{personalassistanthttp.FolderHomeProviderPreview{Version: "0.10.0"}, "Music Project Management 0.10.0 is installed."},
		{personalassistanthttp.FolderHomeProviderPreview{Installed: true, Version: "0.10.0"}, "Music Project Management is turned on."},
		{personalassistanthttp.FolderHomeProviderPreview{Installed: true, Update: true, Version: "0.10.0"}, "Music Project Management is updated to 0.10.0."},
	} {
		if got := pluginReadyNotice(tc.preview); got != tc.want {
			t.Fatalf("notice = %q, want %q", got, tc.want)
		}
	}
}

// The model step saves only a model it offered, as Ori's default, and keeps
// the review open for another pick otherwise.
func TestMusicHomeModelStepSavesOnlyAnOfferedModelAsTheDefault(t *testing.T) {
	b, _ := hireDefaultBuilder(t)
	store, home, _, _ := newPlacementFixture(t)
	b.workspaceStore = store
	key := folderagent.RecordKey{WorkspaceID: home.ID}
	const token = "0f2e4c1a-9b8d-4e7f-a6c5-1d2e3f4a5b6c"
	review := musicHomeReview{expires: time.Now().Add(time.Minute)}
	review.Key, review.Action = key, "choose-model"
	review.Target.Owner = home.OwnerUserID
	review.Models = []folderagent.HireModel{{Provider: "claude", Model: "claude-sonnet-5-5", Label: "claude-sonnet-5-5 (claude)"}}
	choices := &musicHomeChoices{b: b, pending: map[string]musicHomeReview{token: review}}

	_, err := choices.Confirm(t.Context(), home.OwnerUserID, key, folderagenthttp.HomeConfirm{Token: token, Provider: "openai", Model: "gpt-x"})
	var refusal *folderagent.Refusal
	if !errors.As(err, &refusal) || refusal.Code != "home_model_required" || b.defaultModelSet() {
		t.Fatalf("a model the step did not offer: err %v, default set %v", err, b.defaultModelSet())
	}
	if _, held := choices.pending[token]; !held {
		t.Fatal("the review should stay open for another pick")
	}
	// The offered model becomes the default before set-up goes on. (The next
	// review cannot be drawn on this bare builder, which is fine here.)
	_, _ = choices.Confirm(t.Context(), home.OwnerUserID, key, folderagenthttp.HomeConfirm{Token: token, Provider: "claude", Model: "claude-sonnet-5-5"})
	if provider, model := b.configManager.GetSystemModel(); provider != "claude" || model != "claude-sonnet-5-5" {
		t.Fatalf("default = %s/%s", provider, model)
	}
}

func TestMusicPluginChoiceNamesOnlyTheReviewedPluginChange(t *testing.T) {
	for _, tc := range []struct {
		name              string
		installed, update bool
		action, detail    string
	}{
		{"missing", false, false, "Install plugin", "installs and enables"},
		{"disabled", true, false, "Enable plugin", "No download is needed"},
		{"older", true, true, "Update and enable plugin", "from 0.8.0 to 0.9.0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			report := plugin.TrustReport{Name: "music-project-management", Fingerprint: "reviewed"}
			preview := personalassistanthttp.FolderHomeProviderPreview{Installed: tc.installed, Update: tc.update, Version: "0.9.0", InstalledVersion: "0.8.0", Source: "reviewed-source", Disclosure: report}
			got := musicPluginChoice(preview)
			if got.Action != tc.action || !strings.Contains(got.Next, tc.detail) || got.Source != preview.Source || got.Version != preview.Version || !strings.Contains(got.Next, "workspace won’t change") || got.Route != "" || got.FolderOffer != "" {
				t.Fatalf("review: %+v", got)
			}
			if got.PluginDisclosure.(plugin.TrustReport).Fingerprint != report.Fingerprint {
				t.Fatal("missing reviewed disclosure")
			}
		})
	}
}
