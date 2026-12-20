package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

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
		if err := f.store.SaveWorkspaceAgent(id, fill.Name, root); err != nil {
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
				f.linkChild(t, key, key, &pair.song, pair.songRole)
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
				caller := resourcecatalog.LookupCaller{WorkspaceID: key, AgentInstanceID: "instance-" + key, AgentName: name}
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
			if got := studioCall(t, h, id, "", "", "", 200); got["assigned"] != true || got["sharing"] != false {
				t.Fatal(got)
			}
			if _, err := h.projectStaffing.FillCreated(id, nil, &projectstaffing.Grant{Source: workspace.ProjectStaffingConsentReviewedCreate}, true); !errors.Is(err, projectstaffing.ErrNotShared) {
				t.Fatal("Studio accepted a song grant")
			}
		})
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
			caller := resourcecatalog.LookupCaller{WorkspaceID: id, AgentInstanceID: ws.AgentInstances[0].ID, AgentName: assigned["name"].(string)}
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
