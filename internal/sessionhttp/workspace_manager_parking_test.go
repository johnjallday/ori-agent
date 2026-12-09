package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// parkingEnv is a handler wired like production for parking: a composite
// agent store (the Workspace Directory's Agents folder), a folder workspace
// store under $HOME so a move to the Trash is a rename, and the SyncStore.
type parkingEnv struct {
	h         *Handler
	baseDir   string
	agentRoot string
	dataDir   string
	trashed   []string
}

func newParkingEnv(t *testing.T) *parkingEnv {
	t.Helper()
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skipf("path-based trash round trip not supported on %s", runtime.GOOS)
	}
	h, cleanup := createTestHandler(t)
	t.Cleanup(cleanup)
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	baseDir, err := os.MkdirTemp(home, ".ws-manager-parking-test-*")
	if err != nil {
		t.Fatal(err)
	}
	env := &parkingEnv{h: h, baseDir: baseDir, agentRoot: t.TempDir(), dataDir: t.TempDir()}
	t.Cleanup(func() {
		_ = os.RemoveAll(baseDir)
		for _, path := range env.trashed {
			_ = os.RemoveAll(path)
		}
	})
	fs, err := agentworkspace.NewFileStore(baseDir)
	if err != nil {
		t.Fatal(err)
	}
	h.SetWorkspaceStore(fs)
	h.SetWorkspaceTaskStore(agentworkspace.NewSyncStore(session.NewWorkspaceStoreAdapter(h.store), fs))
	env.openAgents(t)
	return env
}

// openAgents (re)opens the composite agent store, as a restart would.
func (env *parkingEnv) openAgents(t *testing.T) *agentstore.CompositeStore {
	t.Helper()
	system, err := agentstore.NewFileStore(filepath.Join(env.dataDir, "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	composite, err := agentstore.NewCompositeStore(system, env.agentRoot, filepath.Join(env.dataDir, "agent_state"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	env.h.SetAgentStore(composite)
	return composite
}

// workspaceWithManager creates a workspace whose own manager made by its
// create operation is name, with one conversation.
func (env *parkingEnv) workspaceWithManager(t *testing.T, workspaceName, name string) string {
	t.Helper()
	id := createTestWorkspace(t, env.h, workspaceName)
	stampManagerEntry(t, env.h, id, name, id, agentworkspace.RoleSourceCreated)
	if err := env.h.store.CreateSession(context.Background(), &session.Session{ID: "chat-" + id, Title: "Plans", AgentName: name, FolderID: id}); err != nil {
		t.Fatal(err)
	}
	return id
}

func (env *parkingEnv) trash(t *testing.T, id, query string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	env.h.HandleWorkspaces(w, httptest.NewRequest(http.MethodDelete, "/api/workspaces/"+id+"?confirm=true"+query, nil))
	if w.Code == http.StatusOK {
		if row, err := env.h.store.GetWorkspace(context.Background(), id); err == nil {
			if _, trashedPath := workspaceTrashPaths(row); trashedPath != "" {
				env.trashed = append(env.trashed, trashedPath)
			}
		}
	}
	return w
}

func (env *parkingEnv) restore(t *testing.T, id string) (int, map[string]any) {
	t.Helper()
	w := httptest.NewRecorder()
	env.h.HandleWorkspaces(w, httptest.NewRequest(http.MethodPost, "/api/workspaces/"+id+"/restore", nil))
	var body map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	return w.Code, body
}

func (env *parkingEnv) sessionAgent(t *testing.T, sessionID string) string {
	t.Helper()
	got, err := env.h.store.GetSession(context.Background(), sessionID)
	if err != nil {
		t.Fatalf("session %s: %v", sessionID, err)
	}
	return got.AgentName
}

func (env *parkingEnv) hasAgent(name string) bool {
	_, ok := env.h.agentStore.GetAgent(name)
	return ok
}

// A Base's own manager that took the lead (base-lead-is-your-manager) keeps
// the "created" seat it had, so it is still the Base's own: it goes to the
// Trash with the Base. A manager that was assigned stays the user's.
func TestOwnManagerCandidatesKeepAnEquippedManager(t *testing.T) {
	roster := func(source string) []rosterEntry {
		return []rosterEntry{{Name: "Music Production Manager", RoleSource: source}, {Name: "Mix Engineer", RoleSource: agentworkspace.RoleSourceCreated}}
	}
	got := ownManagerCandidates("Music Production Manager", roster(agentworkspace.RoleSourceCreated))
	if len(got) == 0 || got[0] != "Music Production Manager" {
		t.Fatalf("candidates = %v", got)
	}
	for _, name := range ownManagerCandidates("Music Production Manager", roster(agentworkspace.RoleSourceAssigned)) {
		if name == "Music Production Manager" {
			t.Fatal("an assigned manager became the Base's own")
		}
	}
}

// Team and settings reads the Base's equip record: the manager holding the
// lead is marked equipped; a hired holder or an agent with no role is not.
func TestWorkspaceRosterAttachmentsMarkAnEquippedLead(t *testing.T) {
	base := agentworkspace.NewWorkspace(agentworkspace.CreateWorkspaceParams{Name: "Music Production"})
	base.AgentInstances = []agentworkspace.AgentInstance{
		{ID: "mgr", Name: "Music Production Manager", RoleID: "portfolio_manager", RoleSource: agentworkspace.RoleSourceCreated, EntryPoint: true},
		{ID: "mix", Name: "Mix Engineer", RoleID: "mix_engineer", RoleSource: agentworkspace.RoleSourceCreated},
		{ID: "helper", Name: "Helper"},
	}
	base.SetAssistantProgramState(&agentworkspace.AssistantProgramState{
		Declaration: &agentworkspace.AssistantProgramDeclaration{Roles: []agentworkspace.AssistantProgramRoleSpec{
			{ID: "portfolio_manager", Scope: agentworkspace.AssistantRoleScopeHome, Primary: true, Required: true},
			{ID: "mix_engineer", Scope: agentworkspace.AssistantRoleScopeHome, Required: true},
		}},
		HomeBindings: agentworkspace.AssistantRoleBindingSet{StateRevision: 2, Bindings: []agentworkspace.AssistantRoleBinding{
			{RoleID: "portfolio_manager", AgentInstanceID: "mgr", AgentName: "Music Production Manager"},
			{RoleID: "mix_engineer", AgentInstanceID: "mix", AgentName: "Mix Engineer"},
		}},
		HomeEquipped: []agentworkspace.AssistantEquippedRole{{RoleID: "portfolio_manager", AgentInstanceID: "mgr", AgentName: "Music Production Manager"}},
	})
	got := map[string]bool{}
	for _, attachment := range workspaceRosterAttachments(base) {
		got[attachment.Name] = attachment.Equipped
	}
	if !got["Music Production Manager"] || got["Mix Engineer"] || got["Helper"] {
		t.Fatalf("equipped = %v", got)
	}
}

func TestTrashParksTheOwnManagerAndUndoReturnsIt(t *testing.T) {
	env := newParkingEnv(t)
	id := env.workspaceWithManager(t, "Portfolio", "Portfolio Manager")

	if w := env.trash(t, id, ""); w.Code != http.StatusOK {
		t.Fatalf("trash = %d: %s", w.Code, w.Body.String())
	}
	if env.hasAgent("Portfolio Manager") {
		t.Fatal("the trashed workspace's own manager is still in Your Agents")
	}
	row, err := env.h.store.GetWorkspace(context.Background(), id)
	if err != nil || session.ParkedManagerName(row.SharedData) != "Portfolio Manager" {
		t.Fatalf("trashed row does not record its parked manager: %v %v", row.SharedData, err)
	}
	if got := env.sessionAgent(t, "chat-"+id); got != session.ParkedAgentName(id) {
		t.Fatalf("parked manager's conversation agent = %q, want the parked alias", got)
	}
	if got := env.h.proposeWorkspaceManagerName("Portfolio"); got != "Portfolio Manager" {
		t.Fatalf("a new Portfolio's manager would be %q, want the plain name", got)
	}

	code, body := env.restore(t, id)
	if code != http.StatusOK || body["manager_returned"] != true {
		t.Fatalf("restore = %d %v", code, body)
	}
	if !env.hasAgent("Portfolio Manager") {
		t.Fatal("restore did not return the manager")
	}
	if got := env.sessionAgent(t, "chat-"+id); got != "Portfolio Manager" {
		t.Fatalf("returned manager's conversation agent = %q", got)
	}
	ws, err := env.h.workspaceStore.Get(id)
	if err != nil || env.h.NeedsManagerSetup(ws) {
		t.Fatalf("the restored workspace asks to set up a Manager: %v", err)
	}
	row, _ = env.h.store.GetWorkspace(context.Background(), id)
	if _, still := row.SharedData[session.ParkedManagerSharedDataKey]; still {
		t.Fatal("the parked-manager record outlived the restore")
	}
}

func TestTrashLeavesManagersItDoesNotOwn(t *testing.T) {
	for _, scenario := range []string{"assigned", "another_workspace_lists_it"} {
		t.Run(scenario, func(t *testing.T) {
			env := newParkingEnv(t)
			id := createTestWorkspace(t, env.h, "House")
			source := agentworkspace.RoleSourceCreated
			if scenario == "assigned" {
				source = agentworkspace.RoleSourceAssigned
			}
			stampManagerEntry(t, env.h, id, "House Manager", id, source)
			if scenario == "another_workspace_lists_it" {
				otherID := createTestWorkspace(t, env.h, "Shed")
				other, _ := env.h.workspaceStore.Get(otherID)
				other.AgentInstances = []agentworkspace.AgentInstance{{ID: "shared", Name: "House Manager"}}
				if err := env.h.workspaceStore.Save(other); err != nil {
					t.Fatal(err)
				}
			}
			if w := env.trash(t, id, ""); w.Code != http.StatusOK {
				t.Fatalf("trash = %d: %s", w.Code, w.Body.String())
			}
			if !env.hasAgent("House Manager") {
				t.Fatalf("%s: a manager this workspace does not solely own was parked", scenario)
			}
			code, body := env.restore(t, id)
			if code != http.StatusOK || body["manager_returned"] != true {
				t.Fatalf("restore = %d %v", code, body)
			}
		})
	}
}

func TestTrashGroupWithContentsParksEveryManager(t *testing.T) {
	env := newParkingEnv(t)
	groupID := createTestGroup(t, env.h, "Client Work")
	stampManagerEntry(t, env.h, groupID, "Client Work Lead", groupID, agentworkspace.RoleSourceCreated)
	memberID := env.workspaceWithManager(t, "Brooklyn", "Brooklyn Manager")
	patchWorkspaceParent(t, env.h, memberID, groupID, http.StatusOK)

	if w := env.trash(t, groupID, "&delete_mode=contents"); w.Code != http.StatusOK {
		t.Fatalf("trash group = %d: %s", w.Code, w.Body.String())
	}
	for _, name := range []string{"Client Work Lead", "Brooklyn Manager"} {
		if env.hasAgent(name) {
			t.Fatalf("%s stayed in Your Agents after its group went to the Trash", name)
		}
	}
	member, _ := env.h.store.GetWorkspace(context.Background(), memberID)
	if session.ParkedManagerName(member.SharedData) != "Brooklyn Manager" {
		t.Fatalf("member row does not record its parked manager: %v", member.SharedData)
	}

	code, body := env.restore(t, groupID)
	if code != http.StatusOK || body["manager_returned"] != true {
		t.Fatalf("restore group = %d %v", code, body)
	}
	for _, name := range []string{"Client Work Lead", "Brooklyn Manager"} {
		if !env.hasAgent(name) {
			t.Fatalf("%s did not come back with its group", name)
		}
	}
	if got := env.sessionAgent(t, "chat-"+memberID); got != "Brooklyn Manager" {
		t.Fatalf("member manager's conversation agent = %q", got)
	}
}

func TestTrashGroupOnlyParksTheGroupsOwnManager(t *testing.T) {
	env := newParkingEnv(t)
	groupID := createTestGroup(t, env.h, "Client Work")
	stampManagerEntry(t, env.h, groupID, "Client Work Lead", groupID, agentworkspace.RoleSourceCreated)
	memberID := env.workspaceWithManager(t, "Brooklyn", "Brooklyn Manager")
	patchWorkspaceParent(t, env.h, memberID, groupID, http.StatusOK)

	if w := env.trash(t, groupID, "&delete_mode=group_only"); w.Code != http.StatusOK {
		t.Fatalf("trash group only = %d: %s", w.Code, w.Body.String())
	}
	if env.hasAgent("Client Work Lead") || !env.hasAgent("Brooklyn Manager") {
		t.Fatal("group-only delete must park the group's manager and leave the un-nested member's")
	}
	if code, body := env.restore(t, groupID); code != http.StatusOK || !env.hasAgent("Client Work Lead") {
		t.Fatalf("restore = %d %v", code, body)
	}
}

func TestRestoreSurvivesARestartBetweenDeleteAndRestore(t *testing.T) {
	env := newParkingEnv(t)
	id := env.workspaceWithManager(t, "Portfolio", "Portfolio Manager")
	if w := env.trash(t, id, ""); w.Code != http.StatusOK {
		t.Fatalf("trash = %d: %s", w.Code, w.Body.String())
	}
	env.openAgents(t)
	if env.hasAgent("Portfolio Manager") {
		t.Fatal("the parked manager reappeared after a restart")
	}
	if code, body := env.restore(t, id); code != http.StatusOK || body["manager_returned"] != true || !env.hasAgent("Portfolio Manager") {
		t.Fatalf("restore after restart = %d %v", code, body)
	}
}

func TestRestoreWithMissingParkedFilesStillRestoresTheWorkspace(t *testing.T) {
	env := newParkingEnv(t)
	id := env.workspaceWithManager(t, "Portfolio", "Portfolio Manager")
	if w := env.trash(t, id, ""); w.Code != http.StatusOK {
		t.Fatalf("trash = %d: %s", w.Code, w.Body.String())
	}
	if err := os.RemoveAll(filepath.Join(env.agentRoot, "Agents", ".parked", id)); err != nil {
		t.Fatal(err)
	}
	code, body := env.restore(t, id)
	if code != http.StatusOK {
		t.Fatalf("restore with the parked files gone = %d %v", code, body)
	}
	if body["manager_returned"] != false || body["manager_message"] != managerNotReturnedMessage {
		t.Fatalf("restore did not say the manager could not come back: %v", body)
	}
	row, _ := env.h.store.GetWorkspace(context.Background(), id)
	if row.Status != session.WorkspaceStatusActive {
		t.Fatalf("workspace status = %q, want active", row.Status)
	}
	ws, err := env.h.workspaceStore.Get(id)
	if err != nil || !env.h.NeedsManagerSetup(ws) {
		t.Fatalf("a workspace whose manager is gone must ask to set up a Manager: %v", err)
	}
}

// In production the roster also reads each trusted workspace's own copy of its
// agents. A manager that could not come back must not reappear through that
// copy: the workspace asks for a Manager, as its message says.
func TestRestoreWithMissingParkedFilesAsksForAManagerWithWorkspaceCopies(t *testing.T) {
	env := newParkingEnv(t)
	composite := env.h.agentStore.(*agentstore.CompositeStore)
	allowlist := agentworkspace.NewAllowlist(filepath.Join(env.dataDir, "allowlist.json"))
	composite.SetWorkspaceAgentSource(agentworkspace.NewTrustedWorkspaceAgentSource(env.h.workspaceStore, allowlist))
	id := env.workspaceWithManager(t, "Portfolio", "Portfolio Manager")
	if err := allowlist.Add(id); err != nil {
		t.Fatal(err)
	}
	folder, _ := env.h.workspaceStore.GetFolderPath(id)
	manager, _ := composite.GetAgent("Portfolio Manager")
	if err := agentworkspace.WriteWorkspaceAgentToFolder(folder, "Portfolio Manager", manager); err != nil {
		t.Fatal(err)
	}
	if w := env.trash(t, id, ""); w.Code != http.StatusOK {
		t.Fatalf("trash = %d: %s", w.Code, w.Body.String())
	}
	if env.hasAgent("Portfolio Manager") {
		t.Fatal("the trashed workspace's copy still shows its manager")
	}
	if err := os.RemoveAll(filepath.Join(env.agentRoot, "Agents", ".parked", id)); err != nil {
		t.Fatal(err)
	}
	code, body := env.restore(t, id)
	if code != http.StatusOK || body["manager_returned"] != false {
		t.Fatalf("restore = %d %v", code, body)
	}
	ws, err := env.h.workspaceStore.Get(id)
	if err != nil || !env.h.NeedsManagerSetup(ws) {
		t.Fatalf("the workspace's own copy stood in for a manager that could not come back: %v", err)
	}
}

func TestRestoreOfAWorkspaceTrashedBeforeParkingExisted(t *testing.T) {
	env := newParkingEnv(t)
	id := env.workspaceWithManager(t, "Portfolio", "Portfolio Manager")
	// A plain store parks nothing: this is how a workspace trashed by an
	// older build looks, with its manager still in Your Agents.
	composite := env.h.agentStore
	plain, _ := agentstore.NewFileStore(filepath.Join(t.TempDir(), "agents.json"), types.Settings{})
	env.h.SetAgentStore(plain)
	if w := env.trash(t, id, ""); w.Code != http.StatusOK {
		t.Fatalf("trash = %d: %s", w.Code, w.Body.String())
	}
	env.h.SetAgentStore(composite)
	if !env.hasAgent("Portfolio Manager") {
		t.Fatal("setup: the manager should not have been parked")
	}
	if code, body := env.restore(t, id); code != http.StatusOK || body["manager_returned"] != true {
		t.Fatalf("restore of a pre-parking trash = %d %v", code, body)
	}
}

func TestAgentStorePathParksNothing(t *testing.T) {
	env := newParkingEnv(t)
	plain, err := agentstore.NewFileStore(filepath.Join(t.TempDir(), "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	env.h.SetAgentStore(plain)
	id := env.workspaceWithManager(t, "Portfolio", "Portfolio Manager")
	if w := env.trash(t, id, ""); w.Code != http.StatusOK {
		t.Fatalf("trash = %d: %s", w.Code, w.Body.String())
	}
	if !env.hasAgent("Portfolio Manager") {
		t.Fatal("with AGENT_STORE_PATH a manager must stay where it is")
	}
	if got := env.sessionAgent(t, "chat-"+id); got != "Portfolio Manager" {
		t.Fatalf("conversation moved without parking: %q", got)
	}
	if code, body := env.restore(t, id); code != http.StatusOK || body["manager_returned"] != true {
		t.Fatalf("restore = %d %v", code, body)
	}
}

func TestTrashFailureAfterParkingPutsTheManagerBack(t *testing.T) {
	env := newParkingEnv(t)
	id := env.workspaceWithManager(t, "Portfolio", "Portfolio Manager")
	folder, err := env.h.workspaceStore.GetFolderPath(id)
	if err != nil {
		t.Fatal(err)
	}
	// The folder cannot move to the Trash once it is gone from disk.
	if err := os.RemoveAll(folder); err != nil {
		t.Fatal(err)
	}
	if w := env.trash(t, id, ""); w.Code == http.StatusOK {
		t.Fatalf("trash of a missing folder succeeded: %s", w.Body.String())
	}
	if !env.hasAgent("Portfolio Manager") {
		t.Fatal("a failed trash left the manager parked")
	}
	if got := env.sessionAgent(t, "chat-"+id); got != "Portfolio Manager" {
		t.Fatalf("a failed trash left the conversation under %q", got)
	}
	if _, err := os.Stat(filepath.Join(env.agentRoot, "Agents", ".parked")); !os.IsNotExist(err) {
		t.Fatal("a failed trash left a parked folder behind")
	}
}

func TestTrashRefusedWhileATicketRuns(t *testing.T) {
	env := newParkingEnv(t)
	id := env.workspaceWithManager(t, "Portfolio", "Portfolio Manager")
	row, err := env.h.store.GetWorkspace(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	row.TasksJSON, _ = json.Marshal([]agentworkspace.Task{{ID: "t1", Status: agentworkspace.TaskStatusInProgress}})
	if err := env.h.store.UpdateWorkspace(context.Background(), row); err != nil {
		t.Fatal(err)
	}
	w := env.trash(t, id, "")
	if w.Code != http.StatusConflict {
		t.Fatalf("trash while a ticket runs = %d: %s", w.Code, w.Body.String())
	}
	if !env.hasAgent("Portfolio Manager") {
		t.Fatal("a refused trash parked the manager")
	}
}
