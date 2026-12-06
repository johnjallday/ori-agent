package server

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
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
	got, err := choices.Confirm(t.Context(), home.OwnerUserID, folderagent.RecordKey{WorkspaceID: home.ID}, token)
	if err != nil || got.Route != "/workspaces/production-home?mode=map" || got.FolderOffer != "" {
		t.Fatalf("replayed setup should only navigate to the converted Home's Map: %+v, %v", got, err)
	}
}

func TestMusicPluginChoiceNamesOnlyTheReviewedPluginChange(t *testing.T) {
	for _, tc := range []struct {
		name              string
		installed, update bool
		action, detail    string
	}{
		{"missing", false, false, "Download and enable Music Project Management", "0.9.0 is required"},
		{"disabled", true, false, "Enable Music Project Management", "No download is needed"},
		{"older", true, true, "Update and enable Music Project Management", "from 0.8.0 to 0.9.0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			report := plugin.TrustReport{Name: "music-project-management", Fingerprint: "reviewed"}
			preview := personalassistanthttp.FolderHomeProviderPreview{Installed: tc.installed, Update: tc.update, Version: "0.9.0", InstalledVersion: "0.8.0", Source: "reviewed-source", Disclosure: report}
			got := musicPluginChoice(preview)
			lines := strings.Join(got.Lines, "\n")
			if got.Action != tc.action || !strings.Contains(lines, tc.detail) || !strings.Contains(lines, preview.Source) || !strings.Contains(lines, "separately") || got.Route != "" || got.FolderOffer != "" {
				t.Fatalf("review: %+v", got)
			}
			if got.PluginDisclosure.(plugin.TrustReport).Fingerprint != report.Fingerprint {
				t.Fatal("missing reviewed disclosure")
			}
		})
	}
}
