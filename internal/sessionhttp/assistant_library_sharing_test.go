package sessionhttp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

func (f *openFixture) withTeam(digest string) *projectlibrary.ProjectTeam {
	team := &projectlibrary.ProjectTeam{PluginID: "reaper-plugin", BlueprintID: "reaper-song", Digest: digest,
		Roles: []agentworkspace.AssistantProgramRoleSpec{{ID: "reaper-assistant", Label: "REAPER Assistant", Required: true}}}
	f.handler.projectTeamOverride = func(projectlibrary.Scope, *agentworkspace.Workspace) (projectlibrary.ProjectTeam, bool) {
		return *team, true
	}
	return team
}

func (f *openFixture) sharing(t *testing.T) librarySharingView {
	t.Helper()
	home, err := f.store.Get(openHomeID)
	if err != nil {
		t.Fatal(err)
	}
	return f.handler.librarySharing(projectlibrary.Scope{OwnerUserID: "local", HomeID: openHomeID}, home)
}

func (f *openFixture) post(t *testing.T, path, body string, handle http.HandlerFunc) (int, map[string]any) {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(body))
	request.SetPathValue("workspaceID", openHomeID)
	recorder := httptest.NewRecorder()
	handle(recorder, request)
	var payload map[string]any
	_ = json.Unmarshal(recorder.Body.Bytes(), &payload)
	return recorder.Code, payload
}

func sharingState(payload map[string]any) string {
	sharing, _ := payload["sharing"].(map[string]any)
	state, _ := sharing["state"].(string)
	return state
}

// The staffing read names its team as a song's activation read does
// ("plugin:<plugin>:<blueprint>"), so a review of several songs can match
// each song to its team's assistant (plain-song-team R16).
func TestLibraryStaffing_ThePlanNamesItsTeamAsTheActivationReadDoes(t *testing.T) {
	f := newOpenFixture(t)
	f.withTeam(openDigest)
	request := httptest.NewRequest(http.MethodGet, "/staffing", nil)
	request.SetPathValue("workspaceID", openHomeID)
	recorder := httptest.NewRecorder()
	f.handler.GetAssistantLibraryStaffing(recorder, request)
	var plan struct {
		BlueprintID string            `json:"blueprint_id"`
		Others      []json.RawMessage `json:"others"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &plan); err != nil || recorder.Code != http.StatusOK {
		t.Fatalf("staffing = %d %s", recorder.Code, recorder.Body.String())
	}
	if plan.BlueprintID != "plugin:reaper-plugin:reaper-song" || len(plan.Others) != 0 {
		t.Fatalf("plan = %+v", plan)
	}
}

// D7, and how a Home built before this work opts in: the switch turns the
// shared assistant on (a fresh consent from the Home) and off (revoked).
func TestLibrarySharing_TheSwitchTurnsTheSharedAssistantOnAndOff(t *testing.T) {
	f := newOpenFixture(t)
	f.withTeam(openDigest)
	if view := f.sharing(t); view.State != sharingNone || view.RoleLabel != "REAPER Assistant" || view.TeamDigest != openDigest {
		t.Fatalf("a Home with no consent = %+v", view)
	}
	code, payload := f.post(t, "/sharing", `{"request_id":"on","enabled":true,"team_digest":"`+openDigest+`"}`, f.handler.SetAssistantLibrarySharing)
	if code != http.StatusOK || sharingState(payload) != sharingOn {
		t.Fatalf("on = %d %v", code, payload)
	}
	consent, _ := f.staffs.Consents().Read(openHomeID)
	if consent.Source != agentworkspace.ProjectStaffingConsentHomeSwitch || !consent.Active() {
		t.Fatalf("consent = %+v", consent)
	}
	code, payload = f.post(t, "/sharing", `{"request_id":"off","enabled":false}`, f.handler.SetAssistantLibrarySharing)
	if code != http.StatusOK || sharingState(payload) != sharingOff {
		t.Fatalf("off = %d %v", code, payload)
	}
	// Turning it on agrees to the exact team the switch showed.
	code, payload = f.post(t, "/sharing", `{"request_id":"again","enabled":true,"team_digest":"`+strings.Repeat("f", 64)+`"}`, f.handler.SetAssistantLibrarySharing)
	if code != http.StatusConflict || payload["reason"] != "sharing_changed" || sharingState(payload) != sharingOff {
		t.Fatalf("another team = %d %v", code, payload)
	}
	// Strict body: no path, no unknown field.
	if code, _ := f.post(t, "/sharing", `{"request_id":"x","enabled":true,"folder":"Songs"}`, f.handler.SetAssistantLibrarySharing); code != http.StatusBadRequest {
		t.Fatalf("unknown field = %d", code)
	}
}

// A first sharing approval in song setup is a Home setting, not a hire.
func TestLibrarySharing_FirstApprovalDefersHiringToSelectedWorkspaces(t *testing.T) {
	f := newStaffingFixture(t, "previous")
	body := `{"request_id":"inline","enabled":true,"first_approval":true,"team_digest":"` + openDigest + `"}`
	if _, plan := f.read(t, "/staffing", f.handler.GetAssistantLibraryStaffing, ""); plan["can_review_sharing"] != true {
		t.Fatalf("expected a first-time review: %v", plan)
	}
	set := f.handler.SetAssistantLibrarySharing
	f.handler.staffingModelReady = func() bool { return false }
	if code, _ := f.post(t, "/sharing", body, set); code != http.StatusConflict {
		t.Fatalf("missing model accepted: %d", code)
	}
	f.handler.staffingModelReady = func() bool { return true }
	if code, _ := f.post(t, "/sharing", strings.Replace(body, openDigest, strings.Repeat("c", 64), 1), set); code != http.StatusConflict {
		t.Fatalf("different team accepted: %d", code)
	}
	if code, _ := f.post(t, "/sharing", strings.Replace(body, `"enabled":true`, `"enabled":true,"hire":true`, 1), set); code != http.StatusBadRequest {
		t.Fatalf("an immediate hire was accepted: %d", code)
	}
	if code, payload := f.post(t, "/sharing", body, set); code != http.StatusOK || sharingState(payload) != sharingOn || len(f.sharedAgents()) != 0 {
		t.Fatalf("sharing review should not hire: %d %v", code, payload)
	}
	for i, entry := range []string{"two", "three"} {
		f.connect(t, entry)
		code, payload := f.finish(t, openHomeID, entry, finishBody("setup-"+entry))
		if code != http.StatusOK || staffingState(payload) != []string{openStaffingAdded, openStaffingJoined}[i] {
			t.Fatalf("staff %s: %d %v", entry, code, payload)
		}
	}
	previous, _ := f.store.Get("song-previous")
	if len(f.sharedAgents()) != 1 || len(previous.GetAgentInstances()) != 0 {
		t.Fatal("wanted one shared assistant and no retroactive staffing")
	}
	if code, _ := f.post(t, "/sharing", `{"request_id":"off","enabled":false}`, set); code != http.StatusOK {
		t.Fatalf("disable: %d", code)
	}
	if code, _ := f.post(t, "/sharing", body, set); code != http.StatusConflict || f.sharing(t).State != sharingOff {
		t.Fatalf("old first approval must not re-enable sharing: %d", code)
	}
}

// The review of a Base never asked about its assistant names who the first song
// would hire, before anything is granted, and that is who is hired.
func TestLibrarySharing_FirstApprovalPreviewNamesTheHire(t *testing.T) {
	f := newStaffingFixture(t, "previous")
	_, plan := f.read(t, "/staffing", f.handler.GetAssistantLibraryStaffing, "")
	name, _ := plan["agent_name"].(string)
	if plan["can_review_sharing"] != true || name == "" {
		t.Fatalf("a first-time review must name the hire: %v", plan)
	}
	if consent, _ := f.staffs.Consents().Read(openHomeID); consent != nil || len(f.sharedAgents()) != 0 {
		t.Fatal("reading the plan granted or hired something")
	}
	body := `{"request_id":"first","enabled":true,"first_approval":true,"team_digest":"` + openDigest + `"}`
	if code, payload := f.post(t, "/sharing", body, f.handler.SetAssistantLibrarySharing); code != http.StatusOK || sharingState(payload) != sharingOn {
		t.Fatalf("first approval = %d %v", code, payload)
	}
	if _, after := f.read(t, "/staffing", f.handler.GetAssistantLibraryStaffing, ""); after["plan"] != staffingCreate || after["agent_name"] != name {
		t.Fatalf("after the approval the plan must create %q: %v", name, after)
	}
	f.connect(t, "two")
	code, payload := f.finish(t, openHomeID, "two", finishBody("first-two"))
	if code != http.StatusOK || staffingState(payload) != openStaffingAdded {
		t.Fatalf("first song = %d %v", code, payload)
	}
	if agents := f.sharedAgents(); len(agents) != 1 || agents[0] != name {
		t.Fatalf("hired %v, the review named %q", agents, name)
	}
}

// D6: a plugin update changes the team. Open stops once and points at the
// Home; the review renews the consent with the same assistant; songs already
// open keep what they have.
func TestLibrarySharing_AChangedTeamIsReviewedOnceOnTheHome(t *testing.T) {
	f := newOpenFixture(t)
	team := f.withTeam(openDigest)
	f.grant(t)
	if code, payload := f.open(t, openHomeID, "two", `{"request_id":"r2"}`); code != http.StatusOK || payload["staffing"] != "added" {
		t.Fatalf("first open = %d %v", code, payload)
	}
	team.Digest = strings.Repeat("c", 64)
	if view := f.sharing(t); view.State != sharingStale || view.AgentName != "REAPER Assistant" {
		t.Fatalf("after the update = %+v", view)
	}
	for _, entry := range []string{"three", "one"} {
		if code, payload := f.open(t, openHomeID, entry, `{"request_id":"s-`+entry+`"}`); code != http.StatusConflict || payload["reason"] != "consent_stale" {
			t.Fatalf("%s while stale = %d %v", entry, code, payload)
		}
	}
	code, payload := f.post(t, "/sharing", `{"request_id":"renew","enabled":true,"team_digest":"`+team.Digest+`"}`, f.handler.SetAssistantLibrarySharing)
	if code != http.StatusOK || sharingState(payload) != sharingOn {
		t.Fatalf("review = %d %v", code, payload)
	}
	consent, _ := f.staffs.Consents().Read(openHomeID)
	if consent.TeamDigest != team.Digest || consent.Roles[0].AgentName != "REAPER Assistant" {
		t.Fatalf("renewed consent = %+v", consent)
	}
	// The song already open is untouched.
	song, _ := f.store.Get("song-two")
	if len(song.GetAgentInstances()) != 1 || song.GetAgentInstances()[0].Name != "REAPER Assistant" {
		t.Fatalf("an open song changed: %+v", song.GetAgentInstances())
	}
}

// 4.4: the assistant the consent created was deleted. Open still makes the
// song (no agent), and the Home's one action lets the next song get a new one.
func TestLibrarySharing_AMissingAssistantIsAddedAgainOnTheNextOpen(t *testing.T) {
	f := newOpenFixture(t)
	f.withTeam(openDigest)
	f.grant(t)
	if code, _ := f.open(t, openHomeID, "two", `{"request_id":"r2"}`); code != http.StatusOK {
		t.Fatal("first open failed")
	}
	// assistant-reads-projects FR13: once recorded and present, the Home lists it
	// as hired, also with its switch off (FR15).
	if view := f.sharing(t); !view.Hired || view.AgentName != "REAPER Assistant" {
		t.Fatalf("recorded assistant = %+v", view)
	}
	if code, _ := f.post(t, "/sharing", `{"request_id":"off","enabled":false}`, f.handler.SetAssistantLibrarySharing); code != http.StatusOK {
		t.Fatal("switching off failed")
	}
	if view := f.sharing(t); !view.Hired || view.State != sharingOff {
		t.Fatalf("switched off = %+v", view)
	}
	if code, _ := f.post(t, "/sharing", `{"request_id":"on","enabled":true,"team_digest":"`+openDigest+`"}`, f.handler.SetAssistantLibrarySharing); code != http.StatusOK {
		t.Fatal("switching on failed")
	}
	f.agents.mu.Lock()
	delete(f.agents.names, "REAPER Assistant")
	f.agents.mu.Unlock()
	if view := f.sharing(t); !view.AssistantMissing || view.State != sharingOn || view.Hired {
		t.Fatalf("after the delete = %+v", view)
	}
	code, payload := f.open(t, openHomeID, "three", `{"request_id":"r3"}`)
	if code != http.StatusOK || payload["staffing"] != agentworkspace.ProjectStaffingAssistantMissing || payload["created"] != true {
		t.Fatalf("open with the assistant gone = %d %v", code, payload)
	}
	code, payload = f.post(t, "/sharing/assistant", `{"request_id":"again"}`, f.handler.ReAddAssistantLibrarySharing)
	sharing, _ := payload["sharing"].(map[string]any)
	if code != http.StatusOK || sharing["assistant_missing"] == true || sharing["agent_name"] != nil {
		t.Fatalf("add again = %d %v", code, payload)
	}
	// The song opened first still holds its own copy named "REAPER Assistant",
	// so the replacement takes the next free name rather than one that would
	// make that old copy look like the new shared assistant.
	code, payload = f.open(t, openHomeID, "one", `{"request_id":"r1","selected_file":"Song 001.rpp"}`)
	if code != http.StatusOK || payload["staffing"] != "added" || payload["agent_name"] != "REAPER Assistant 2" {
		t.Fatalf("the next song = %d %v", code, payload)
	}
	consent, _ := f.staffs.Consents().Read(openHomeID)
	if consent.Roles[0].AgentName != "REAPER Assistant 2" {
		t.Fatalf("the new assistant was not recorded: %+v", consent.Roles[0])
	}
	// With nothing missing the action is an answer, not a change.
	if code, payload := f.post(t, "/sharing/assistant", `{"request_id":"noop"}`, f.handler.ReAddAssistantLibrarySharing); code != http.StatusOK || sharingState(payload) != sharingOn {
		t.Fatalf("nothing missing = %d %v", code, payload)
	}
}

// D5: no code on this branch selects anything but File-only or grants live
// control. The open path's only mode selection is SelectFileOnlyMode, and no
// changed file names a live-control grant.
func TestPortfolioPathsSelectOnlyFileOnly(t *testing.T) {
	root := filepath.Join("..", "..")
	files := []string{
		"internal/sessionhttp/assistant_library_open.go", "internal/sessionhttp/assistant_library_sharing.go",
		"internal/sessionhttp/portfolio_setup.go", "internal/foldersetup/portfolio.go", "internal/projectstaffing/service.go",
		"internal/server/folder_digest_portfolio.go",
	}
	for _, name := range files {
		body, err := os.ReadFile(filepath.Join(root, name)) // #nosec G304 -- fixed repository paths
		if err != nil {
			t.Fatal(err)
		}
		text := string(body)
		for _, forbidden := range []string{"assisted", "live_control", "LiveControlConfigured: true", "GrantLive", "ActionGrant"} {
			if strings.Contains(text, forbidden) {
				t.Errorf("%s mentions %q", name, forbidden)
			}
		}
	}
	open, err := os.ReadFile(filepath.Join(root, "internal/sessionhttp/assistant_library_open.go"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(open), "selectFileOnly(") {
		t.Fatal("opening a song must record File-only")
	}
}
