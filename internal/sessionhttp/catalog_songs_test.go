package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/resourcecatalog"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Simulate the usual staffing adapter's write for the decision made inside
// the actual Home lock, including a persisted snapshot and creation time.
func staffCatalogSong(h *Handler, f *resourceSummaryFixture, id string, pair assistantPair) error {
	return h.projectStaffing.WithHome(f.home.ID, func(tx *projectstaffing.Tx) error {
		fills, err := tx.Fill(id, []string{pair.songRole.ID}, nil)
		if err != nil {
			return err
		}
		fill := fills[0]
		source := workspace.RoleSourceAssigned
		if fill.Mode == projectstaffing.ModeCreate {
			source = workspace.RoleSourceCreated
			if err := h.agentStore.CreateAgent(fill.Name, &store.CreateAgentConfig{LLMProvider: "claude", Model: "example", SystemPrompt: pair.songRole.SystemPrompt}); err != nil {
				return err
			}
		}
		root, _ := h.agentStore.GetAgent(fill.Name)
		// Production staffing fences and saves the definition only, never
		// the root's statistics or history.
		definition := *root
		definition.Statistics = nil
		if err := f.store.SaveWorkspaceAgent(id, fill.Name, &definition); err != nil {
			return err
		}
		if err := f.store.Update(id, func(ws *workspace.Workspace) error {
			ws.AgentInstances = []workspace.AgentInstance{{ID: "instance-" + id, Name: fill.Name, RoleID: fill.RoleID, RoleSource: source, CreatedAt: time.Now().UTC()}}
			link := ws.GetAssistantProjectLink()
			link.ProjectBindings = workspace.AssistantRoleBindingSet{StateRevision: 1, Bindings: []workspace.AssistantRoleBinding{{RoleID: fill.RoleID, AgentName: fill.Name, AgentInstanceID: "instance-" + id}}}
			ws.SetAssistantProjectLink(link)
			return ws.SetEntryAgentName(fill.Name)
		}); err != nil {
			return err
		}
		return tx.Settle(id)
	})
}

func TestCatalogAssistantOverlapsFirstSongAndKeepsDistinctDestinations(t *testing.T) {
	for _, order := range []string{"song-first", "concurrent"} {
		t.Run(order, func(t *testing.T) {
			h, f, id, calls := studioFixture(t)
			pair, _ := installedAssistantPair(f.installed, f.home.GetAssistantProgramState().HomeProvider)
			for _, key := range []string{"first", "second", "third"} {
				pin := pair.song
				if key == "first" && order == "song-first" {
					// Existing v12 songs keep their own creation pin across the upgrade.
					pin.PluginVersion = "0.14.2"
					pin.PluginGeneration = 1
				}
				f.linkChild(t, key, key, &pin, pair.songRole)
			}
			if _, err := h.projectStaffing.Consents().Grant(f.home.ID, workspace.ProjectStaffingConsentGrant{PluginID: pair.song.PluginID, BlueprintID: pair.song.BlueprintID, TeamDigest: pair.song.ProjectTeamDigest, RoleIDs: []string{pair.songRole.ID}, Source: workspace.ProjectStaffingConsentHomeSwitch}); err != nil {
				t.Fatal(err)
			}
			plan := studioCall(t, h, id, "", "", "", 200)
			body, _ := json.Marshal(assistantAction{Action: "assign", Review: plan["review"].(string)})
			result := make(chan error, 1)
			go func() { result <- staffCatalogSong(h, f, "first", pair) }()
			if order == "song-first" {
				if err := <-result; err != nil {
					t.Fatal(err)
				}
				local, _, _ := f.store.GetWorkspaceAgent("first", pair.songRole.Label)
				local.Settings.Model = "song override"
				local.Settings.SystemPrompt = "PRIVATE SONG instructions"
				if err := f.store.SaveWorkspaceAgent("first", pair.songRole.Label, local); err != nil {
					t.Fatal(err)
				}
			}
			code, _ := catalogCall(t, h.CatalogAssistant, "POST", "/assistant", map[string]string{"workspaceID": id}, string(body))
			if order == "concurrent" {
				if err := <-result; err != nil {
					t.Fatal(err)
				}
			}
			if code == 409 {
				fresh := studioCall(t, h, id, "", "", "", 200)
				if fresh["hired"] != true || fresh["review"] == nil {
					t.Fatal(fresh)
				}
				studioCall(t, h, id, "assign", fresh["review"].(string), "", 200)
			} else if code != 200 || order == "song-first" {
				t.Fatalf("unexpected review status %d", code)
			}
			if err := staffCatalogSong(h, f, "second", pair); err != nil {
				t.Fatal(err)
			}
			base := assistantCall(t, h, f.home.ID, "", "", "", 200)
			if base["sharing"] != true || len(base["destinations"].([]any)) != 3 || len(h.agentStore.ListAgents()) != 1 || len(*calls) != 0 {
				t.Fatal(base, h.agentStore.ListAgents())
			}
			approveStudioTemplate(t, h, id)
			for _, key := range []string{"first", "second"} {
				name := base["name"].(string)
				local, ok, _ := f.store.GetWorkspaceAgent(key, name)
				if !ok || !strings.Contains(local.Settings.SystemPrompt, "PRIVATE SONG") || workspace.CatalogOnlyRuntime(f.store, key, name, h.agentStore) {
					t.Fatal("song inherited Studio context")
				}
				if (local.Settings.Model == "song override") != (key == "first" && order == "song-first") {
					t.Fatal("song override lost or copied")
				}
				caller := resourcecatalog.LookupCaller{OwnerUserID: "local", WorkspaceID: key, AgentInstanceID: "instance-" + key, AgentName: name}
				if answer, err := h.ResourceCatalogs().Search(caller, resourcecatalog.LookupQuery{}); err != nil || answer.Total != 1 {
					t.Fatalf("song lookup: %+v %v", answer, err)
				}
				caller.AgentInstanceID = "instance-other"
				if h.ResourceCatalogs().LookupReady(caller) == nil {
					t.Fatal("accepted sibling")
				}
			}
			if _, err := h.projectStaffing.Consents().Revoke(f.home.ID); err != nil {
				t.Fatal(err)
			}
			if err := staffCatalogSong(h, f, "third", pair); !errors.Is(err, projectstaffing.ErrNoConsent) {
				t.Fatal(err)
			}
			home, _ := f.store.Get(f.home.ID)
			preview := h.projectStaffing.PreviewCreate(projectstaffing.CreatePreview{Home: home, Provider: &pair.song, Roles: pair.team().Roles})
			if len(preview) != 0 {
				t.Fatal("off switch advertised an automatic song hire", preview)
			}
			fills, err := h.projectStaffing.FillCreated("third", nil, &projectstaffing.Grant{Source: workspace.ProjectStaffingConsentReviewedCreate}, true)
			if err != nil {
				t.Fatal(err)
			}
			for _, fill := range fills {
				if fill.RoleID == pair.songRole.ID {
					t.Fatal("song review silently renewed sharing")
				}
			}
			if got := studioCall(t, h, id, "", "", "", 200); got["assigned"] != true || got["sharing"] != false {
				t.Fatal(got)
			}
			if _, err := h.projectStaffing.FillCreated(id, nil, &projectstaffing.Grant{Source: workspace.ProjectStaffingConsentReviewedCreate}, true); !errors.Is(err, projectstaffing.ErrNotShared) {
				t.Fatal("Studio accepted a song grant")
			}
		})
	}
}

func TestCatalogAssistantSharingOffOpensSongFileOnly(t *testing.T) {
	h, f, id, calls := studioFixture(t)
	plan := studioCall(t, h, id, "", "", "", 200)
	assigned := studioCall(t, h, id, "assign", plan["review"].(string), "", 200)
	pair, _ := installedAssistantPair(f.installed, f.home.GetAssistantProgramState().HomeProvider)
	song := f.linkChild(t, "dry-take", "Dry Take", &pair.song, pair.songRole)
	h.libraryOpenerOverride = &fakeOpener{store: f.store, rows: map[string]projectlibrary.ActivationEligibility{"entry": {State: "connected", WorkspaceID: song.ID}}}
	var selected string
	h.selectFileOnly = func(_ context.Context, id string) error { selected = id; return nil }
	h.assistantWorkspaceRoleStaffer = func(context.Context, string, []RoleStaffingFill) error {
		t.Fatal("staffed with sharing off")
		return nil
	}
	code, opened := catalogCall(t, h.OpenAssistantLibraryProject, "POST", "/open", map[string]string{"workspaceID": f.home.ID, "entryID": "entry"}, `{"request_id":"dry"}`)
	if code != 200 || opened["staffing"] != "off" || opened["agent_name"] != nil || selected != song.ID {
		t.Fatalf("Open: %d %v, file-only selected for %q", code, opened, selected)
	}
	persisted, _ := f.store.Get(song.ID)
	if len(persisted.GetAgentInstances()) != 0 || len(*calls) != 0 || len(h.agentStore.ListAgents()) != 1 {
		t.Fatal("opening added an assistant or called a model")
	}
	if current := studioCall(t, h, id, "", "", "", 200); current["sharing"] != false || current["name"] != assigned["name"] || current["assigned"] != true {
		t.Fatal(current)
	}
}

func TestCatalogAssistantCannotCrossBases(t *testing.T) {
	h, f, id, _ := studioFixture(t)
	first := studioCall(t, h, id, "", "", "", 200)
	first = studioCall(t, h, id, "assign", first["review"].(string), "", 200)
	approveStudioTemplate(t, h, id)
	state := f.home.GetAssistantProgramState()
	key := state.Key
	key.OwnerUserID = "second-owner"
	home, created, err := f.programs.EnsureNamedIndependentStation(key, state.Declaration, "Second Base", *state.HomeProvider)
	if err != nil || !created {
		t.Fatal(err)
	}
	other := *f
	other.home = home
	pair, _ := installedAssistantPair(f.installed, state.HomeProvider)
	second := other.linkChild(t, "second-studio", "Second Studio", &pair.studio, pair.studioRole)
	studioCall(t, h, second.ID, "", "", "", 404)
	h.currentUserID = func(context.Context) (string, error) { return key.OwnerUserID, nil }
	studioCall(t, h, id, "ask", first["review"].(string), "Templates?", 404)
	studioCall(t, h, second.ID, "assign", first["review"].(string), "", 409)
	plan := studioCall(t, h, second.ID, "", "", "", 200)
	if plan["hired"] != false || plan["name"] == first["name"] {
		t.Fatal("wrong Base inherited the hire", plan)
	}
	assigned := studioCall(t, h, second.ID, "assign", plan["review"].(string), "", 200)
	answer := studioCall(t, h, second.ID, "ask", assigned["review"].(string), "Templates?", 200)
	if answer["catalog"] != nil || !strings.Contains(answer["answer"].(string), "No approved") {
		t.Fatal("inherited grants", answer)
	}
}

func TestCatalogAssistantRejectsChangedOwnerRoleOrEvidence(t *testing.T) {
	for _, change := range []string{"profile", "provider", "role", "ambiguous", "owner", "detach"} {
		t.Run(change, func(t *testing.T) {
			h, f, id, _ := studioFixture(t)
			plan := studioCall(t, h, id, "", "", "", 200)
			assigned := studioCall(t, h, id, "assign", plan["review"].(string), "", 200)
			approveStudioTemplate(t, h, id)
			ws, _ := f.store.Get(id)
			caller := resourcecatalog.LookupCaller{OwnerUserID: "local", WorkspaceID: id, AgentInstanceID: ws.AgentInstances[0].ID, AgentName: assigned["name"].(string)}
			if err := h.ResourceCatalogs().LookupReady(caller); err != nil {
				t.Fatal(err)
			}
			if err := f.store.Update(id, func(ws *workspace.Workspace) error {
				link := ws.GetAssistantProjectLink()
				switch change {
				case "provider":
					link.ProjectProvider.PluginGeneration++
				case "profile":
					link.ProjectBindings.Bindings[0].CatalogHireID = "replaced"
				case "role":
					ws.AgentInstances[0].RoleID = "manager"
					link.ProjectRoles[0].ID = "manager"
					link.ProjectBindings.Bindings[0].RoleID = "manager"
				case "ambiguous":
					link.ProjectBindings.Bindings = append(link.ProjectBindings.Bindings, link.ProjectBindings.Bindings[0])
				case "owner":
					ws.OwnerUserID = "other"
				case "detach":
					link = nil
				}
				ws.SetAssistantProjectLink(link)
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if h.ResourceCatalogs().LookupReady(caller) == nil {
				t.Fatal("lookup accepted changed authority")
			}
			if change == "detach" && !workspace.CatalogOnlyRuntime(f.store, id, caller.AgentName, h.agentStore) {
				t.Fatal("detach allowed general execution")
			}
			h.currentUserID = func(context.Context) (string, error) { return "foreign", nil }
			studioCall(t, h, id, "", "", "", 404)
		})
	}
}
