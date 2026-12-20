package sessionhttp

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/resourcecatalog"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const legacyStudioAgent = "Studio Curator"

func legacyStudioFixture(t *testing.T, studioHeld, sharedHeld bool) (*Handler, *resourceSummaryFixture, string) {
	t.Helper()
	h, f, _ := adviceFixture(t)
	app := &f.installed[1]
	app.WorkspaceSurfaces.ResourceCatalog = catalogContractFile(t, "declaration.valid.json")
	app.ResolvedArtifacts = []plugin.ResolvedArtifact{{ServiceID: "reaper-service", Available: true}}
	wireFixtureCatalog(t, h)
	pair, _ := installedAssistantPair(f.installed, f.home.GetAssistantProgramState().HomeProvider)
	data, err := os.ReadFile("testdata/reaper-studio-team-v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var decl projecttemplates.AssistantProjectDeclaration
	if err := json.Unmarshal(data, &decl); err != nil {
		t.Fatal(err)
	}
	old := pair.studio
	old.BlueprintVersion, old.PluginVersion, old.PluginGeneration = 1, "0.14.2", 1
	old.ComponentFingerprint, old.ProjectTeamDigest = strings.Repeat("a", 64), projecttemplates.AssistantProjectDigest(&decl)
	if old.ProjectTeamDigest != "1ba08221c91d33e876cdc247ffa8c87753484007206fc95f83850958f3d33628" {
		t.Fatal(old.ProjectTeamDigest)
	}
	role := decl.ProgramRoles()[0]
	id := f.linkChild(t, "old-studio", "Old Studio", &old, role).ID
	if studioHeld {
		if err := h.agentStore.CreateAgent(legacyStudioAgent, &store.CreateAgentConfig{LLMProvider: "claude", Model: "owner-model", SystemPrompt: role.SystemPrompt}); err != nil {
			t.Fatal(err)
		}
		oldAgent, _ := h.agentStore.GetAgent(legacyStudioAgent)
		if err := f.store.SaveWorkspaceAgent(id, legacyStudioAgent, oldAgent); err != nil {
			t.Fatal(err)
		}
		if err := f.store.Update(id, func(ws *workspace.Workspace) error {
			ws.AgentInstances = []workspace.AgentInstance{{ID: "before", Name: legacyStudioAgent, RoleID: role.ID, RoleSource: workspace.RoleSourceCreated, Description: role.Description, Role: role.Label, EntryPoint: true, CreatedAt: time.Now().UTC()}}
			link := ws.GetAssistantProjectLink()
			link.ProjectBindings = workspace.AssistantRoleBindingSet{StateRevision: 3, Bindings: []workspace.AssistantRoleBinding{{RoleID: role.ID, AgentInstanceID: "before", AgentName: legacyStudioAgent}}}
			ws.SetAssistantProjectLink(link)
			return ws.SetEntryAgentName(legacyStudioAgent)
		}); err != nil {
			t.Fatal(err)
		}
	}
	if sharedHeld {
		base := assistantCall(t, h, f.home.ID, "", "", "", 200)
		assistantCall(t, h, f.home.ID, "hire", base["review"].(string), "", 200)
	}
	return h, f, id
}

func TestCatalogTransitionReviewsOnlyTheStudioSeat(t *testing.T) {
	for _, tc := range []struct {
		name           string
		studio, shared bool
	}{{"neither", false, false}, {"studio-only", true, false}, {"shared-only", false, true}, {"both", true, true}} {
		t.Run(tc.name, func(t *testing.T) {
			h, f, id := legacyStudioFixture(t, tc.studio, tc.shared)
			before, _ := f.store.Get(id)
			oldLink := before.GetAssistantProjectLink()
			if workspace.SeparateCatalogAssignment(oldLink) {
				t.Fatal("legacy team changed before confirmation")
			}
			initialAgents := h.agentStore.ListAgents()
			plan := studioCall(t, h, id, "", "", "", 200)
			if (plan["previous"] == legacyStudioAgent) != tc.studio || plan["hired"] != tc.shared || plan["name"] != "REAPER Assistant" || plan["assigned"] != false {
				t.Fatal(plan)
			}
			// A deferred switch performs no writes. Both prior identities still work.
			if again := studioCall(t, h, id, "", "", "", 200); again["review"] != plan["review"] || len(h.agentStore.ListAgents()) != len(initialAgents) {
				t.Fatal(again)
			}
			if tc.shared {
				base := assistantCall(t, h, f.home.ID, "", "", "", 200)
				if base["destinations"] != nil {
					t.Fatal("attributed a vacant or separately staffed Studio to this hire", base)
				}
				assistantCall(t, h, f.home.ID, "ask", base["review"].(string), "buffers?", 200)
			}
			var entry string
			oldCaller := resourcecatalog.LookupCaller{OwnerUserID: "local", WorkspaceID: id, AgentInstanceID: "before", AgentName: legacyStudioAgent}
			if tc.studio {
				approveStudioTemplate(t, h, id)
				answer, err := h.ResourceCatalogs().Search(oldCaller, resourcecatalog.LookupQuery{})
				if err != nil || answer.Total != 1 {
					t.Fatalf("existing lookup lost: %v", err)
				}
				entry = answer.Results[0].EntryID
				if _, err := h.ResourceCatalogs().SetAnnotation("local", id, entry, resourcecatalog.AnnotationInput{Note: "keep this annotation", Favorite: true}); err != nil {
					t.Fatal(err)
				}
			}
			switched := studioCall(t, h, id, "assign", plan["review"].(string), "", 200)
			if switched["assigned"] != true || switched["sharing"] != false || switched["name"] != "REAPER Assistant" || switched["previous"] != nil {
				t.Fatal(switched)
			}
			studioCall(t, h, id, "assign", plan["review"].(string), "", 409)
			after, _ := f.store.Get(id)
			link := after.GetAssistantProjectLink()
			if !workspace.SeparateCatalogAssignment(link) || !workspace.CatalogOnlyRuntime(f.store, id, after.EntryAgentName(), h.agentStore) {
				t.Fatal("switched Studio still accepts ordinary staffing or execution")
			}
			if len(after.AgentInstances) != 1 || after.EntryAgentName() != "REAPER Assistant" || !after.AgentInstances[0].CatalogOnly || after.AgentInstances[0].ID == "before" || link.ProjectBindings.StateRevision != oldLink.ProjectBindings.StateRevision+1 || !reflect.DeepEqual(link.ProjectProvider, oldLink.ProjectProvider) || !reflect.DeepEqual(link.ProjectRoles, oldLink.ProjectRoles) {
				t.Fatal("changed provenance or lost instance isolation")
			}
			if tc.studio {
				old, found := h.agentStore.GetAgent(legacyStudioAgent)
				local, ok, err := f.store.GetWorkspaceAgent(id, legacyStudioAgent)
				if err != nil || !ok || !found || old.Settings.Model != "owner-model" || local.Settings.SystemPrompt != oldLink.ProjectRoles[0].SystemPrompt || len(h.agentStore.ListAgents()) != 2 {
					t.Fatal("old profile or snapshot lost")
				}
				if h.ResourceCatalogs().LookupReady(oldCaller) == nil {
					t.Fatal("retired instance still has access")
				}
				caller := resourcecatalog.LookupCaller{OwnerUserID: "local", WorkspaceID: id, AgentInstanceID: after.AgentInstances[0].ID, AgentName: after.EntryAgentName()}
				answer, err := h.ResourceCatalogs().Detail(caller, entry)
				if err != nil || answer.CatalogRevision != 1 || answer.Results[0].Note != "keep this annotation" || !answer.Results[0].Favorite {
					t.Fatalf("catalog changed: %v %+v", err, answer)
				}
			}
		})
	}
}

func TestCatalogTransitionHonorsThePreviousPackageUntilUpdated(t *testing.T) {
	h, f, id := legacyStudioFixture(t, true, false)
	app := &f.installed[1]
	app.Version, app.Generation, app.ComponentFingerprint = "0.14.2", 1, strings.Repeat("a", 64)
	app.ResolvedBlueprints[0].Version = 1
	app.Skills = []string{"reaper-studio-catalog"}
	data, err := os.ReadFile("testdata/reaper-studio-team-v1.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, app.ResolvedBlueprints[0].Template.AssistantProject); err != nil {
		t.Fatal(err)
	}
	approveStudioTemplate(t, h, id)
	caller := resourcecatalog.LookupCaller{OwnerUserID: "local", WorkspaceID: id, AgentName: legacyStudioAgent, AgentInstanceID: "before"}
	if err := h.ResourceCatalogs().LookupReady(caller); err != nil {
		t.Fatal(err)
	}
	if disabled := studioCall(t, h, id, "", "", "", 200); disabled["review"] != nil {
		t.Fatal("older package got a switch", disabled)
	}
	other := *app
	other.Version = "0.15.0"
	h.installedPluginLister = staticPluginLister(append(f.installed, other))
	if h.ResourceCatalogs().LookupReady(caller) == nil {
		t.Fatal("ambiguous provider fell back to the old Studio")
	}
}

func TestCatalogTransitionNamesakeCannotTakeTheSeatOrJoinANewSong(t *testing.T) {
	h, f, id := legacyStudioFixture(t, true, true)
	pair, _ := installedAssistantPair(f.installed, f.home.GetAssistantProgramState().HomeProvider)
	plan := studioCall(t, h, id, "", "", "", 200)
	name := plan["name"].(string)
	if err := h.agentStore.DeleteAgent(name); err != nil {
		t.Fatal(err)
	}
	if err := h.agentStore.CreateAgent(name, &store.CreateAgentConfig{LLMProvider: "claude", Model: "example", SystemPrompt: pair.songRole.SystemPrompt}); err != nil {
		t.Fatal(err)
	}
	studioCall(t, h, id, "assign", plan["review"].(string), "", 409)
	if view := studioCall(t, h, id, "", "", "", 200); view["review"] != nil {
		t.Fatal(view)
	}
	if _, err := h.projectStaffing.Consents().Grant(f.home.ID, workspace.ProjectStaffingConsentGrant{PluginID: pair.song.PluginID, BlueprintID: pair.song.BlueprintID, TeamDigest: pair.song.ProjectTeamDigest, RoleIDs: []string{pair.songRole.ID}, Source: workspace.ProjectStaffingConsentHomeSwitch}); err != nil {
		t.Fatal(err)
	}
	song := f.linkChild(t, "next", "Next", &pair.song, pair.songRole)
	if _, err := h.projectStaffing.Plan(song.ID, []string{pair.songRole.ID}); err == nil {
		t.Fatal("namesake could be bound")
	}
	fills, err := h.projectStaffing.FillCreated(song.ID, nil, &projectstaffing.Grant{Source: workspace.ProjectStaffingConsentReviewedCreate}, true)
	if err != nil {
		t.Fatal(err)
	}
	for _, fill := range fills {
		if fill.RoleID == pair.songRole.ID {
			t.Fatal("created or assigned a substitute")
		}
	}
}

func TestCatalogTransitionDoesNotReplaceEditedOrStaleBindings(t *testing.T) {
	for _, change := range []string{"instructions", "manual", "prompt", "model", "toolbox", "skills", "mcp", "provider", "stale", "changed plugin", "ambiguous provider", "unrelated declaration"} {
		t.Run(change, func(t *testing.T) {
			h, f, id := legacyStudioFixture(t, true, false)
			plan := studioCall(t, h, id, "", "", "", 200)
			if err := f.store.Update(id, func(ws *workspace.Workspace) error {
				link := ws.GetAssistantProjectLink()
				switch change {
				case "toolbox":
					ws.ToolboxAssignments = []workspace.AgentToolboxAssignment{{AgentInstanceID: "before", ToolboxID: "custom", ToolboxVersion: 1}}
				case "skills":
					ws.AgentSkillAccess = []workspace.AgentSkillAccess{{AgentInstanceID: "before"}}
				case "mcp":
					ws.AgentMCPAccess = []workspace.AgentMCPAccess{{AgentInstanceID: "before"}}
				case "instructions":
					ws.AgentInstances[0].CustomInstructions = "private owner choices"
				case "manual":
					ws.AgentInstances[0].RoleSource = workspace.RoleSourceAssigned
				case "prompt", "model":
					local, _, _ := f.store.GetWorkspaceAgent(id, legacyStudioAgent)
					if change == "prompt" {
						local.Settings.SystemPrompt = "private owner prompt"
					} else {
						local.Settings.Model = "private-model"
					}
					return f.store.SaveWorkspaceAgent(id, legacyStudioAgent, local)
				case "provider":
					f.installed[1].Enabled = false
				case "stale":
					link.ProjectBindings.StateRevision++
				case "changed plugin":
					link.ProjectProvider.ComponentFingerprint = strings.Repeat("c", 64)
				case "ambiguous provider":
					h.installedPluginLister = staticPluginLister(append(f.installed, f.installed[1]))
				case "unrelated declaration":
					link.ProjectRoles[0].SystemPrompt = "replacement"
				}
				ws.SetAssistantProjectLink(link)
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			studioCall(t, h, id, "assign", plan["review"].(string), "", 409)
			ws, _ := f.store.Get(id)
			if len(h.agentStore.ListAgents()) != 1 || ws.EntryAgentName() != legacyStudioAgent || ws.AgentInstances[0].ID != "before" {
				t.Fatal("stale review wrote")
			}
			switch change {
			case "manual", "instructions", "prompt", "model", "toolbox", "skills", "mcp":
				fresh := studioCall(t, h, id, "", "", "", 200)
				if fresh["review"] != nil || fresh["notice"] == nil {
					t.Fatal("offered customized assignment", fresh)
				}
			}
		})
	}
}
