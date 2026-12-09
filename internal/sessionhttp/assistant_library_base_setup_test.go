package sessionhttp

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// base-hires-assistant: what the set-up's press did not get in place comes
// first on the Map: the songs' tools while nothing installed opens the Base's
// songs, then the approved assistant while the Base has not hired it. A
// running listing, a hired or dismissed assistant, another team, or a set-up
// that showed neither change nothing.
func TestBaseSetupHelpersFinishTheToolsAndTheAssistant(t *testing.T) {
	approved := &agentworkspace.HomeSetupAssistant{Label: "REAPER Assistant", Name: "REAPER Assistant", TeamDigest: openDigest}
	scope := projectlibrary.Scope{OwnerUserID: "local", HomeID: openHomeID}
	stage := func(f *openFixture, record agentworkspace.HomeSetupProgress, view baseSetupView) baseSetupView {
		home, err := f.store.Get(openHomeID)
		if err != nil {
			t.Fatal(err)
		}
		return f.handler.baseSetupHelpers(scope, home, &record, view)
	}
	listed := baseSetupView{Open: true, Stage: baseSetupResult}

	f := newOpenFixture(t)
	got := stage(f, agentworkspace.HomeSetupProgress{Tools: "ori_reaper", Assistant: approved}, listed)
	if got.Stage != baseSetupAssistant || got.Assistant == nil || got.Assistant.TeamDigest != openDigest || got.Tools != nil {
		t.Fatalf("tools in place, assistant not hired: %+v", got)
	}
	if got := stage(f, agentworkspace.HomeSetupProgress{Tools: "ori_reaper", Assistant: approved}, baseSetupView{Open: true, Stage: baseSetupListing}); got.Stage != baseSetupListing {
		t.Fatalf("a running listing was interrupted: %+v", got)
	}
	if got := stage(f, agentworkspace.HomeSetupProgress{Tools: "ori_reaper"}, listed); got.Stage != baseSetupResult {
		t.Fatalf("no approved assistant, tools in place: %+v", got)
	}
	other := *approved
	other.TeamDigest = strings.Repeat("b", 64)
	if got := stage(f, agentworkspace.HomeSetupProgress{Assistant: &other}, listed); got.Stage != baseSetupResult {
		t.Fatalf("an assistant approved for another team: %+v", got)
	}
	if got := stage(f, agentworkspace.HomeSetupProgress{}, listed); got.Stage != baseSetupResult {
		t.Fatalf("a set-up that showed neither: %+v", got)
	}

	// Nothing installed opens the songs yet: the tools come first, where this
	// platform can install them.
	f.handler.projectTeamOverride = func(projectlibrary.Scope, *agentworkspace.Workspace) (projectlibrary.ProjectTeam, bool) {
		return projectlibrary.ProjectTeam{}, false
	}
	got = stage(f, agentworkspace.HomeSetupProgress{Tools: "ori_reaper", Assistant: approved}, listed)
	if libraryKeyOffer("ori_reaper", hostPlatform()) == nil {
		if got.Stage != baseSetupResult {
			t.Fatalf("tools this platform cannot install: %+v", got)
		}
	} else if got.Stage != baseSetupTools || got.Tools == nil || got.Tools.QuestID != "install_ori_reaper" || got.Tools.PluginName != "Ori REAPER Plugin" || got.Assistant == nil {
		t.Fatalf("tools not installed: %+v", got)
	}

	// Hired, or "Not now" on the Base's own offer: nothing left to finish.
	f = newOpenFixture(t)
	f.handler.SetSharedAgentCreator(func(_ context.Context, _ agentworkspace.AssistantProgramRoleSpec, name string, _ *agent.AssistantSetupProvenance) (bool, error) {
		f.agents.mu.Lock()
		f.agents.names[name] = true
		f.agents.mu.Unlock()
		return true, nil
	})
	if _, err := f.handler.HireBaseAssistant(t.Context(), "local", openHomeID, openDigest, "", "r"); err != nil {
		t.Fatal(err)
	}
	if got := stage(f, agentworkspace.HomeSetupProgress{Assistant: approved}, listed); got.Stage != baseSetupResult {
		t.Fatalf("a hired assistant: %+v", got)
	}
	f = newOpenFixture(t)
	if code, _ := f.post(t, "/sharing/offer", `{"request_id":"not-now"}`, f.handler.DismissAssistantLibrarySharingOffer); code != 200 {
		t.Fatalf("dismiss = %d", code)
	}
	if got := stage(f, agentworkspace.HomeSetupProgress{Assistant: approved}, listed); got.Stage != baseSetupResult {
		t.Fatalf("a dismissed offer: %+v", got)
	}
}

// The Map's set-up card follows the set-up's own root: not connected, not
// listed, listing now, cut off by a restart, failed, or listed (with how many
// songs, and whether some folders were not checked).
func TestBaseSetupStageFollowsTheSetUpsRoot(t *testing.T) {
	now := time.Now()
	revoked := now.Add(-time.Hour)
	songs := []projectlibrary.Entry{
		{ID: "a", Observations: []projectlibrary.Observation{{RootID: "r1"}}},
		{ID: "b", Observations: []projectlibrary.Observation{{RootID: "r1"}}},
		{ID: "c", Observations: []projectlibrary.Observation{{RootID: "other"}}},
	}
	doc := func(scans ...projectlibrary.Scan) projectlibrary.Document {
		return projectlibrary.Document{Revision: 9, Entries: songs, Scans: scans, Roots: []projectlibrary.Root{
			{ID: "r1", Path: "/music/Ori Music Demo", Revision: 1},
			{ID: "gone", Path: "/music/Gone", Revision: 1, RevokedAt: &revoked},
		}}
	}
	scan := func(status string, started time.Time, extra ...func(*projectlibrary.Scan)) projectlibrary.Scan {
		s := projectlibrary.Scan{ID: status, RootID: "r1", RootRevision: 1, Status: status, StartedAt: started, IncludeSubfolders: true}
		for _, change := range extra {
			change(&s)
		}
		return s
	}
	for _, tc := range []struct {
		name     string
		doc      projectlibrary.Document
		root     string
		inactive map[string]bool
		stage    string
		songs    int
		partial  bool
	}{
		{"never connected", doc(), "", nil, baseSetupConnect, -1, false},
		{"its folder was disconnected", doc(), "gone", nil, baseSetupConnect, -1, false},
		{"its root needs review", doc(), "r1", map[string]bool{"r1": true}, baseSetupConnect, -1, false},
		{"connected, not listed", doc(), "r1", nil, baseSetupList, -1, false},
		{"listing now", doc(scan("running", now)), "r1", nil, baseSetupListing, -1, false},
		{"cut off by a restart", doc(scan("running", processStartedAt.Add(-time.Minute))), "r1", nil, baseSetupInterrupted, -1, false},
		{"running far too long", doc(scan("running", now.Add(-time.Hour))), "r1", nil, baseSetupInterrupted, -1, false},
		{"the last listing failed", doc(scan("complete", now.Add(-time.Hour)), scan("failed", now)), "r1", nil, baseSetupList, -1, false},
		{"listed", doc(scan("complete", now)), "r1", nil, baseSetupResult, 2, false},
		{"cut short by its limits", doc(scan("partial", now, func(s *projectlibrary.Scan) { s.PartialReason = "time" })), "r1", nil, baseSetupResult, 2, true},
		{"a smaller folder's scan is not the set-up's", doc(scan("complete", now), scan("failed", now, func(s *projectlibrary.Scan) { s.ScopeID = "sub" })), "r1", nil, baseSetupResult, 2, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := baseSetupStage(baseSetupView{Open: true, Folder: "Ori Music Demo"}, tc.doc, tc.root, tc.inactive, now)
			if got.Stage != tc.stage || got.Partial != tc.partial || got.Revision != 9 {
				t.Fatalf("view = %+v", got)
			}
			if (tc.songs < 0) != (got.Songs == nil) || (got.Songs != nil && *got.Songs != tc.songs) {
				t.Fatalf("songs = %v, want %d", got.Songs, tc.songs)
			}
			if connected := tc.stage != baseSetupConnect; connected != (got.Path == "/music/Ori Music Demo" && got.RootID == "r1") {
				t.Fatalf("path %q root %q", got.Path, got.RootID)
			}
		})
	}
}
