package workspace_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A Base holds one shared assistant per song team (plain-song-team R16 to
// R18): the REAPER assistant's agreement stays where a Base has always kept
// it, the Song Assistant's goes beside it, and the new shape is absent until a
// second agreement exists, so a Base with one stays readable by an older Ori.
func TestProjectStaffingConsents_OnePerTeamAndTheOldShapeUntilASecond(t *testing.T) {
	files, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home := &workspace.Workspace{ID: "base", Name: "Music Production", OwnerUserID: "local", Status: workspace.StatusActive,
		CreatedAt: time.Now(), UpdatedAt: time.Now()}
	home.SetAssistantProgramState(&workspace.AssistantProgramState{
		SchemaVersion: workspace.AssistantProgramStateSchemaVersion, StateRevision: 1,
		Key: workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "music-project-management", ProgramID: "music-producer-assistant"},
	})
	if err := files.Save(home); err != nil {
		t.Fatal(err)
	}
	consents := workspace.NewProjectStaffingConsents(files)
	reaper, plain := strings.Repeat("a", 64), strings.Repeat("b", 64)
	grant := func(pluginID, blueprintID, digest, role string) {
		t.Helper()
		if _, err := consents.Grant(home.ID, workspace.ProjectStaffingConsentGrant{Source: workspace.ProjectStaffingConsentHomeSwitch,
			PluginID: pluginID, BlueprintID: blueprintID, TeamDigest: digest, RoleIDs: []string{role}}); err != nil {
			t.Fatal(err)
		}
	}
	stored := func() map[string]json.RawMessage {
		t.Helper()
		current, err := files.Get(home.ID)
		if err != nil {
			t.Fatal(err)
		}
		data, err := json.Marshal(current.GetAssistantProgramState())
		if err != nil {
			t.Fatal(err)
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(data, &fields); err != nil {
			t.Fatal(err)
		}
		return fields
	}

	grant("reaper-plugin", "reaper-song", reaper, "reaper-assistant")
	if fields := stored(); fields["project_staffing_consent"] == nil || fields["more_project_staffing_consents"] != nil {
		t.Fatalf("one agreement is not in the old shape: %v", fields)
	}
	grant("music-project-management", "plain-song", plain, "song-assistant")
	if fields := stored(); fields["more_project_staffing_consents"] == nil {
		t.Fatalf("a second agreement was not kept beside the first: %v", fields)
	}
	first, err := consents.Read(home.ID)
	if err != nil || first == nil || first.BlueprintID != "reaper-song" {
		t.Fatalf("the first agreement moved: %+v %v", first, err)
	}
	song, err := consents.ReadFor(home.ID, "music-project-management", "plain-song")
	if err != nil || song == nil || song.TeamDigest != plain {
		t.Fatalf("the Song Assistant's agreement: %+v %v", song, err)
	}
	if all, err := consents.ReadAll(home.ID); err != nil || len(all) != 2 {
		t.Fatalf("all agreements: %d %v", len(all), err)
	}

	// Each team's assistant has its own switch and its own recorded agent.
	if _, err := consents.RevokeFor(home.ID, "music-project-management", "plain-song"); err != nil {
		t.Fatal(err)
	}
	if first, _ := consents.Read(home.ID); !first.Active() {
		t.Fatal("switching the Song Assistant off switched REAPER's off")
	}
	if err := consents.ReserveAgent(home.ID, "reaper-plugin", "reaper-song", reaper, "reaper-assistant", "REAPER Assistant"); err != nil {
		t.Fatal(err)
	}
	if err := consents.RecordAgent(home.ID, "reaper-plugin", "reaper-song", reaper, "reaper-assistant", "REAPER Assistant"); err != nil {
		t.Fatal(err)
	}
	if song, _ := consents.ReadFor(home.ID, "music-project-management", "plain-song"); song.Active() || song.Roles[0].AgentName != "" {
		t.Fatalf("REAPER's hire reached the Song Assistant's agreement: %+v", song)
	}
	// Copies are tracked on the agreement that recorded the agent.
	if err := consents.TrackCopy(home.ID, "reaper-assistant", "REAPER Assistant", "song-a", strings.Repeat("c", 64)); err != nil {
		t.Fatal(err)
	}
	if first, _ := consents.Read(home.ID); len(first.Roles[0].Copies) != 1 {
		t.Fatalf("the copy was not tracked: %+v", first)
	}
	// An agent recorded in the second agreement still counts as referenced.
	if err := consents.ReserveAgent(home.ID, "music-project-management", "plain-song", plain, "song-assistant", "Song Assistant"); err != nil {
		t.Fatal(err)
	}
	if found, err := files.HasWorkspaceAgentReference(t.Context(), "Song Assistant", ""); err != nil || !found {
		t.Fatalf("an agent in the second agreement was not seen as referenced: %v %v", found, err)
	}
}

// Each team keeps its own "Not now": the Base-level team's is the one a Base
// always kept, another team's is kept by team and only once one is said.
func TestStaffingOfferDismissed_PerTeam(t *testing.T) {
	state := &workspace.AssistantProgramState{}
	at := time.Date(2026, time.December, 13, 9, 0, 0, 0, time.UTC)
	if !state.DismissStaffingOffer("music-project-management", "plain-song", false, at) {
		t.Fatal("the Song Assistant's Not now was not recorded")
	}
	if state.ProjectStaffingOfferDismissedAt != nil || !state.StaffingOfferDismissed("music-project-management", "plain-song", false) {
		t.Fatalf("another team's Not now landed on the Base-level team's: %+v", state)
	}
	if state.StaffingOfferDismissed("reaper-plugin", "reaper-song", true) {
		t.Fatal("REAPER's offer reads as answered")
	}
	if !state.DismissStaffingOffer("reaper-plugin", "reaper-song", true, at) || state.ProjectStaffingOfferDismissedAt == nil {
		t.Fatal("the Base-level team's Not now did not use its own field")
	}
	if state.DismissStaffingOffer("reaper-plugin", "reaper-song", true, at) {
		t.Fatal("a second Not now was recorded again")
	}
	clone := workspace.CloneAssistantProgramState(state)
	delete(state.MoreProjectStaffingOffersDismissed, workspace.StaffingTeamKey("music-project-management", "plain-song"))
	if !clone.StaffingOfferDismissed("music-project-management", "plain-song", false) {
		t.Fatal("a clone shares the Not now map")
	}
}
