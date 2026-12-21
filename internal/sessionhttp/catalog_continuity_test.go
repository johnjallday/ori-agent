package sessionhttp

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projectstaffing"
	"github.com/johnjallday/ori-agent/internal/setupjourney"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func disconnectCatalogChild(t *testing.T, f *resourceSummaryFixture, id string) {
	t.Helper()
	home, err := f.store.Get(f.home.ID)
	if err != nil {
		t.Fatal(err)
	}
	plan, err := f.programs.ReviewDisconnect(home.ID, id, home.GetAssistantProgramState().StateRevision)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.programs.CommitDisconnect(home.ID, plan.Token, "disconnect-"+id); err != nil {
		t.Fatal(err)
	}
}

func reconnectAfterDisconnect(t *testing.T, f *resourceSummaryFixture, id string) {
	t.Helper()
	disconnectCatalogChild(t, f, id)
	reconnect, err := f.programs.ReviewReconnect(id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.programs.CommitReconnect(id, reconnect.Token, "reconnect-"+id); err != nil {
		t.Fatal(err)
	}
}

func TestCatalogSeatNeedsNewReviewAfterReconnectAndStaysRestrictedAfterClear(t *testing.T) {
	h, f, id, _ := studioFixture(t)
	plan := studioCall(t, h, id, "", "", "", 200)
	assigned := studioCall(t, h, id, "assign", plan["review"].(string), "", 200)
	before, _ := f.store.Get(id)
	seat := before.AgentInstances[0]
	reconnectAfterDisconnect(t, f, id)
	studioCall(t, h, id, "ask", assigned["review"].(string), "templates?", 409)
	fresh := studioCall(t, h, id, "", "", "", 200)
	if fresh["assigned"] != false || fresh["hired"] != true {
		t.Fatal(fresh)
	}
	studioCall(t, h, id, "assign", fresh["review"].(string), "", 200)
	after, _ := f.store.Get(id)
	if len(after.AgentInstances) != 1 || after.AgentInstances[0].ID != seat.ID || len(h.agentStore.ListAgents()) != 1 {
		t.Fatal("replaced the restricted seat")
	}
	adapter := wireReviewedGroupStaffing(t, h, f.store)
	if err := adapter.UnstaffRoleFromWorkspace(t.Context(), id, seat.RoleID); err != nil {
		t.Fatal(err)
	}
	if !workspace.CatalogOnlyRuntime(f.store, id, seat.Name, h.agentStore) {
		t.Fatal("clearing the role enabled root execution")
	}
	if base := assistantCall(t, h, f.home.ID, "", "", "", 200); base["destinations"] != nil {
		t.Fatal("cleared Studio still listed", base)
	}
}

func TestCatalogAssistantHonorsLocalModelAndRefusesExpandedProfile(t *testing.T) {
	h, f, id, _ := studioFixture(t)
	plan := studioCall(t, h, id, "", "", "", 200)
	assigned := studioCall(t, h, id, "assign", plan["review"].(string), "", 200)
	approveStudioTemplate(t, h, id)
	name := assigned["name"].(string)
	local, _, _ := f.store.GetWorkspaceAgent(id, name)
	local.Settings.Provider, local.Settings.Model = "local", "studio-only"
	if err := f.store.SaveWorkspaceAgent(id, name, local); err != nil {
		t.Fatal(err)
	}
	calls := 0
	h.adviceModel = func(_, p, m string, _ bool) (string, string, ReplyNoteChat) {
		return p, m, func(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
			calls++
			if p != "local" || m != "studio-only" || req.Model != m {
				t.Fatal("used Base model")
			}
			return &llm.ChatResponse{Content: `{"category":"templates"}`}, nil
		}
	}
	studioCall(t, h, id, "ask", assigned["review"].(string), "templates?", 409)
	fresh := studioCall(t, h, id, "", "", "", 200)
	studioCall(t, h, id, "ask", fresh["review"].(string), "templates?", 200)
	local.Settings.SystemPrompt = "Private local prompt"
	if err := f.store.SaveWorkspaceAgent(id, name, local); err != nil {
		t.Fatal(err)
	}
	studioCall(t, h, id, "ask", fresh["review"].(string), "templates?", 409)
	if calls != 1 {
		t.Fatal(calls)
	}
}

func grantSongSharing(t *testing.T, h *Handler, f *resourceSummaryFixture, pair assistantPair) {
	t.Helper()
	_, err := h.projectStaffing.Consents().Grant(f.home.ID, workspace.ProjectStaffingConsentGrant{PluginID: pair.song.PluginID, BlueprintID: pair.song.BlueprintID, TeamDigest: pair.song.ProjectTeamDigest, RoleIDs: []string{pair.songRole.ID}, Source: workspace.ProjectStaffingConsentHomeSwitch})
	if err != nil {
		t.Fatal(err)
	}
}

func TestCatalogAssistantSongFirstSurvivesRemovalButNotRootReplacement(t *testing.T) {
	h, f, _, _ := studioFixture(t)
	pair, _ := installedAssistantPair(f.installed, f.home.GetAssistantProgramState().HomeProvider)
	grantSongSharing(t, h, f, pair)
	f.linkChild(t, "first", "First", &pair.song, pair.songRole)
	if err := staffCatalogSong(h, f, "first", pair); err != nil {
		t.Fatal(err)
	}
	disconnectCatalogChild(t, f, "first")
	name, err := h.projectStaffing.HomeAssistant(f.home.ID, pair.song.PluginID, pair.song.BlueprintID)
	if err != nil || name != pair.songRole.Label {
		t.Fatal(name, err)
	}
	if err := h.agentStore.DeleteAgent(name); err != nil {
		t.Fatal(err)
	}
	if err := h.agentStore.CreateAgent(name, &store.CreateAgentConfig{LLMProvider: "claude", Model: "example", SystemPrompt: pair.songRole.SystemPrompt}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.projectStaffing.HomeAssistant(f.home.ID, pair.song.PluginID, pair.song.BlueprintID); !errors.Is(err, projectstaffing.ErrAssistantMissing) {
		t.Fatal("accepted a replacement", err)
	}
}

func TestCatalogAssistantRealStaffingAndRestart(t *testing.T) {
	for _, replace := range []bool{false, true} {
		t.Run(map[bool]string{false: "restart", true: "replace-before-bind"}[replace], func(t *testing.T) {
			h, f, id, _ := studioFixture(t)
			pair, _ := installedAssistantPair(f.installed, f.home.GetAssistantProgramState().HomeProvider)
			base := assistantCall(t, h, f.home.ID, "", "", "", 200)
			hired := assistantCall(t, h, f.home.ID, "hire", base["review"].(string), "", 200)
			name := hired["name"].(string)
			if !replace {
				plan := studioCall(t, h, id, "", "", "", 200)
				studioCall(t, h, id, "assign", plan["review"].(string), "", 200)
				approveStudioTemplate(t, h, id)
			}
			grantSongSharing(t, h, f, pair)
			h.projectTeamOverride = func(projectlibrary.Scope, *workspace.Workspace) (projectlibrary.ProjectTeam, bool) {
				return projectlibrary.ProjectTeam{PluginID: pair.song.PluginID, BlueprintID: pair.song.BlueprintID, Digest: pair.song.ProjectTeamDigest, Roles: pair.team().Roles}, true
			}
			adapter := wireReviewedGroupStaffing(t, h, f.store)
			adapter.SetIndependentProviderAvailability(func(*workspace.AssistantProgramHomeOwner, *workspace.AssistantProjectProviderOwner) (bool, bool) {
				return true, true
			})
			scope := projectlibrary.Scope{OwnerUserID: "local", HomeID: f.home.ID, ProviderID: f.installed[0].Name, ProgramID: "music-producer-assistant"}
			staff := h.assistantWorkspaceRoleStaffer
			bound := 0
			h.assistantWorkspaceRoleStaffer = func(ctx context.Context, songID string, fills []RoleStaffingFill) error {
				if len(fills) != 1 || fills[0].SourceWitness == "" || fills[0].Name != name {
					t.Fatal("missing reviewed source", fills)
				}
				bound++
				if replace {
					if err := h.agentStore.DeleteAgent(name); err != nil {
						t.Fatal(err)
					}
					if err := h.agentStore.CreateAgent(name, &store.CreateAgentConfig{LLMProvider: "claude", Model: "example", SystemPrompt: pair.songRole.SystemPrompt}); err != nil {
						t.Fatal(err)
					}
				}
				return staff(ctx, songID, fills)
			}
			for _, key := range []string{"one", "two"} {
				f.linkChild(t, key, key, &pair.song, pair.songRole)
				result := h.finishSharedStaffing(t.Context(), scope, f.home.ID, key, staffingFinishOptions{})
				ws, _ := f.store.Get(key)
				if replace {
					if result.staffed() || bound != 1 || len(ws.GetAgentInstances()) != 0 {
						t.Fatal("replacement joined", result, bound)
					}
					if _, err := h.projectStaffing.HomeAssistant(f.home.ID, pair.song.PluginID, pair.song.BlueprintID); err == nil {
						t.Fatal("replacement available to sheet fill")
					}
					return
				}
				if !result.staffed() || len(ws.GetAgentInstances()) != 1 {
					t.Fatal("real adapter did not staff song", result, bound)
				}
			}
			index, _, _ := h.agentStore.(interface {
				PersistencePaths() (string, string, string)
			}).PersistencePaths()
			roots, err := store.NewFileStore(index, types.Settings{})
			if err != nil {
				t.Fatal(err)
			}
			files, err := workspace.NewFileStore(f.store.BasePath())
			if err != nil {
				t.Fatal(err)
			}
			restarted := &Handler{agentStore: roots, workspaceTaskStore: files, projectStaffing: projectstaffing.New(files, roots), installedPluginLister: h.installedPluginLister, currentUserID: h.currentUserID, resourceCatalogDataDir: h.resourceCatalogDataDir, resourceCatalogCall: h.resourceCatalogCall}
			restarted.adviceModel = func(_, p, m string, _ bool) (string, string, ReplyNoteChat) {
				return p, m, func(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
					if !req.Isolated || strings.Contains(req.SystemPrompt, "PRIVATE") {
						t.Fatal("wrong execution context")
					}
					return &llm.ChatResponse{Content: `{"category":"templates"}`}, nil
				}
			}
			fresh := assistantCall(t, restarted, f.home.ID, "", "", "", 200)
			if len(roots.ListAgents()) != 1 || len(fresh["destinations"].([]any)) != 3 || bound != 2 {
				t.Fatal(fresh, bound)
			}
			seat := studioCall(t, restarted, id, "", "", "", 200)
			answer := studioCall(t, restarted, id, "ask", seat["review"].(string), "templates?", 200)
			if answer["catalog"].(map[string]any)["total"] != float64(1) {
				t.Fatal(answer)
			}
		})
	}
}

type interruptedSkills struct {
	setupjourney.StaffingToolGrants
	attempts int
}

func (g *interruptedSkills) PrepareStaffingGrants(_ string, _ []string, _ bool) (func() error, error) {
	return func() error {
		g.attempts++
		if g.attempts == 1 {
			return errors.New("skill persistence interrupted")
		}
		return nil
	}, nil
}

func TestSharedAssistantRetriesOnlyIncompleteSkillWrite(t *testing.T) {
	h, f, _ := adviceFixture(t)
	f.installed[1].Skills = []string{"song-skill"}
	f.installed[1].ResolvedBlueprints[1].Template.AssistantProject.Roles[0].Skills = f.installed[1].Skills
	grants := &interruptedSkills{}
	adapter := setupjourney.NewAssistantStaffingAdapter(f.store, h.agentStore, grants, nil, nil)
	h.sharedAgentCreator = func(ctx context.Context, role workspace.AssistantProgramRoleSpec, name string, marker *agent.AssistantSetupProvenance) (bool, error) {
		return adapter.CreateSharedProjectAgent(ctx, role, name, "claude", "example", nil, marker)
	}
	id := f.home.ID
	plan := assistantCall(t, h, id, "", "", "", 200)
	assistantCall(t, h, id, "hire", plan["review"].(string), "", 409)
	h.projectStaffing = projectstaffing.New(f.store, h.agentStore)
	h.projectStaffing.ResumeSkills = adapter.ResumeSharedSkills
	if err := h.projectStaffing.RecoverShared(); err != nil {
		t.Fatal(err)
	}
	resume := assistantCall(t, h, id, "", "", "", 200)
	if resume["resume"] != true || resume["hired"] != false || grants.attempts != 1 {
		t.Fatal(resume, grants.attempts)
	}
	assistantCall(t, h, id, "ask", resume["review"].(string), "buffer?", 409)
	done := assistantCall(t, h, id, "hire", resume["review"].(string), "", 200)
	if done["hired"] != true || done["sharing"] != false || grants.attempts != 2 || len(h.agentStore.ListAgents()) != 1 {
		t.Fatal(done, grants.attempts)
	}
}
