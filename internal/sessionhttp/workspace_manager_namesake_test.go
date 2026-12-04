package sessionhttp

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/session"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// Group 2: a new manager with the same name never mixes with the parked one.

// ownManager makes "Portfolio Manager" the workspace's own manager in both workspace
// mirrors, with statistics, one conversation, a ticket it sent, and the
// workspace's own copy of it.
func (env *parkingEnv) ownManager(t *testing.T, workspaceName string) string {
	t.Helper()
	const name = "Portfolio Manager"
	id := createTestWorkspace(t, env.h, workspaceName)
	if _, err := env.h.agentStore.(agentstore.StaffingProfileCreator).CreateStaffingProfile(context.Background(), name, &agentstore.CreateAgentConfig{
		WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: id},
	}); err != nil {
		t.Fatal(err)
	}
	if err := env.h.agentStore.UpdateAgent(name, func(ag *agent.Agent) error {
		ag.Statistics = &types.AgentStatistics{MessageCount: 12}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := env.h.workspaceTaskStore.Update(id, func(ws *agentworkspace.Workspace) error {
		ws.AgentInstances = []agentworkspace.AgentInstance{{ID: "entry-" + id, Name: name, EntryPoint: true, RoleID: blankManagerRoleID, RoleSource: agentworkspace.RoleSourceCreated}}
		ws.Tasks = append(ws.Tasks, agentworkspace.Task{ID: "ticket-" + id, WorkspaceID: id, From: name, To: name, Status: agentworkspace.TaskStatusCompleted})
		return ws.SetEntryAgentName(name)
	}); err != nil {
		t.Fatal(err)
	}
	folder, _ := env.h.workspaceStore.GetFolderPath(id)
	profile, _ := env.h.agentStore.GetAgent(name)
	copyOf := *profile
	copyOf.Settings.SystemPrompt = "Workspace-only instructions for " + workspaceName
	if err := agentworkspace.WriteWorkspaceAgentToFolder(folder, name, &copyOf); err != nil {
		t.Fatal(err)
	}
	if err := env.h.store.CreateSession(context.Background(), &session.Session{ID: "chat-" + id, Title: "Plans", AgentName: name, FolderID: id}); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestNewManagerWithTheTrashedNameStartsCleanAndLeavesTheTwinWhole(t *testing.T) {
	env := newParkingEnv(t)
	oldID := env.ownManager(t, "Portfolio")
	if w := env.trash(t, oldID, ""); w.Code != http.StatusOK {
		t.Fatalf("trash = %d: %s", w.Code, w.Body.String())
	}

	// Start fresh: the plain name is free, and nothing old comes with it.
	if got := env.h.proposeWorkspaceManagerName("Portfolio"); got != "Portfolio Manager" {
		t.Fatalf("new manager would be %q", got)
	}
	newID := createTestWorkspace(t, env.h, "Portfolio Two")
	stampManagerEntry(t, env.h, newID, "Portfolio Manager", newID, agentworkspace.RoleSourceCreated)
	fresh, ok := env.h.agentStore.GetAgent("Portfolio Manager")
	if !ok || fresh.Statistics == nil || fresh.Statistics.MessageCount != 0 || !fresh.WorkspaceManager.ManagesWorkspace(newID) {
		t.Fatalf("the new manager inherited from the parked one: %+v", fresh)
	}
	listed, err := env.h.store.ListSessions(context.Background(), &session.SessionFilter{AgentName: "Portfolio Manager"}, nil)
	if err != nil || listed.Total != 0 {
		t.Fatalf("the new manager lists the old workspace's conversations: %+v %v", listed, err)
	}

	// Deleting the new workspace for good removes its manager: the trashed
	// twin's roster does not hold the name hostage.
	deleteWorkspacePermanently(t, env.h, newID, "")
	if env.hasAgent("Portfolio Manager") {
		t.Fatal("the new workspace's manager survived its permanent delete")
	}
	// Deleting any agent with the old name (here, by name, as the Agents page
	// does) cannot reach the parked manager's conversations.
	if _, err := env.h.store.DeleteSessionsByAgent(context.Background(), "Portfolio Manager"); err != nil {
		t.Fatal(err)
	}
	if got := env.sessionAgent(t, "chat-"+oldID); got != session.ParkedAgentName(oldID) {
		t.Fatalf("the trashed workspace's conversation = %q", got)
	}
	parker := env.h.agentStore.(agentstore.ManagerParker)
	if name, err := parker.ParkedWorkspaceManager(oldID); err != nil || name != "Portfolio Manager" {
		t.Fatalf("the parked manager was disturbed: %q %v", name, err)
	}
	if code, body := env.restore(t, oldID); code != http.StatusOK || body["manager_returned"] != true {
		t.Fatalf("restore = %d %v", code, body)
	}
	back, _ := env.h.agentStore.GetAgent("Portfolio Manager")
	if back == nil || back.Statistics.MessageCount != 12 || !back.WorkspaceManager.ManagesWorkspace(oldID) {
		t.Fatalf("returned manager = %+v", back)
	}
}

func TestRestoreUnderTheNextFreeNameCarriesTheWorkspaceWithIt(t *testing.T) {
	env := newParkingEnv(t)
	id := env.ownManager(t, "Portfolio")
	if w := env.trash(t, id, ""); w.Code != http.StatusOK {
		t.Fatalf("trash = %d: %s", w.Code, w.Body.String())
	}
	// Made by hand on the Agents page while the workspace was in the Trash.
	if err := env.h.agentStore.CreateAgent("Portfolio Manager", &agentstore.CreateAgentConfig{}); err != nil {
		t.Fatal(err)
	}

	code, body := env.restore(t, id)
	if code != http.StatusOK || body["manager_returned"] != true {
		t.Fatalf("restore = %d %v", code, body)
	}
	returned, ok := env.h.agentStore.GetAgent("Portfolio Manager 2")
	if !ok || !returned.WorkspaceManager.ManagesWorkspace(id) || returned.Statistics.MessageCount != 12 {
		t.Fatalf("manager did not come back as Portfolio Manager 2: %+v", returned)
	}
	handMade, _ := env.h.agentStore.GetAgent("Portfolio Manager")
	if handMade == nil || handMade.WorkspaceManager != nil {
		t.Fatalf("the hand-made agent was touched: %+v", handMade)
	}
	if got := env.sessionAgent(t, "chat-"+id); got != "Portfolio Manager 2" {
		t.Fatalf("conversation follows %q, want Portfolio Manager 2", got)
	}
	ws, err := env.h.workspaceTaskStore.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	if ws.EntryAgentName() != "Portfolio Manager 2" || ws.AgentInstances[0].Name != "Portfolio Manager 2" {
		t.Fatalf("roster still names the old name: entry=%q roster=%+v", ws.EntryAgentName(), ws.AgentInstances)
	}
	for _, task := range ws.Tasks {
		if task.ID == "ticket-"+id && (task.From != "Portfolio Manager 2" || task.To != "Portfolio Manager 2") {
			t.Fatalf("ticket still names the old manager: %+v", task)
		}
	}
	folder, _ := env.h.workspaceStore.GetFolderPath(id)
	copied, ok, err := agentworkspace.ReadWorkspaceAgentFromFolder(folder, "Portfolio Manager 2")
	if err != nil || !ok || copied.Settings.SystemPrompt != "Workspace-only instructions for Portfolio" {
		t.Fatalf("the workspace's own copy did not follow the new name: %+v ok=%v err=%v", copied, ok, err)
	}
	if _, err := os.Stat(filepath.Join(folder, agentworkspace.WorkspaceAgentsDir, "portfolio-manager")); !os.IsNotExist(err) {
		t.Fatal("the old copy is still there under the old name")
	}
	if env.h.NeedsManagerSetup(ws) {
		t.Fatal("the restored workspace asks for a Manager")
	}
}

func TestTwoTrashedNamesakesComeBackOneAfterTheOther(t *testing.T) {
	env := newParkingEnv(t)
	firstID := env.ownManager(t, "Portfolio")
	if w := env.trash(t, firstID, ""); w.Code != http.StatusOK {
		t.Fatalf("trash first = %d: %s", w.Code, w.Body.String())
	}
	secondID := env.ownManager(t, "Portfolio Copy")
	if w := env.trash(t, secondID, ""); w.Code != http.StatusOK {
		t.Fatalf("trash second = %d: %s", w.Code, w.Body.String())
	}
	if env.hasAgent("Portfolio Manager") {
		t.Fatal("both namesakes should be parked")
	}
	if code, body := env.restore(t, firstID); code != http.StatusOK || body["manager_returned"] != true {
		t.Fatalf("restore first = %d %v", code, body)
	}
	if code, body := env.restore(t, secondID); code != http.StatusOK || body["manager_returned"] != true {
		t.Fatalf("restore second = %d %v", code, body)
	}
	first, _ := env.h.agentStore.GetAgent("Portfolio Manager")
	if first == nil || !first.WorkspaceManager.ManagesWorkspace(firstID) {
		t.Fatalf("the first workspace's manager lost its name: %+v", first)
	}
	second, _ := env.h.agentStore.GetAgent("Portfolio Copy Manager")
	if second == nil || !second.WorkspaceManager.ManagesWorkspace(secondID) {
		t.Fatalf("the second manager did not come back under the next free name: %+v", second)
	}
	if got := env.sessionAgent(t, "chat-"+secondID); got != "Portfolio Copy Manager" {
		t.Fatalf("second conversation = %q", got)
	}
	if got := env.sessionAgent(t, "chat-"+firstID); got != "Portfolio Manager" {
		t.Fatalf("first conversation = %q", got)
	}
}

// A create that fails after making its manager rolls the manager back. A
// trashed twin that still lists the name must not stop that.
func TestFailedCreateRollbackIsNotBlockedByATrashedTwin(t *testing.T) {
	env := newParkingEnv(t)
	oldID := env.ownManager(t, "Portfolio")
	if w := env.trash(t, oldID, ""); w.Code != http.StatusOK {
		t.Fatalf("trash = %d: %s", w.Code, w.Body.String())
	}
	var seed seedAgentsResult
	if err := env.h.createSeededProfile(context.Background(), &seed, "Portfolio Manager", &agentstore.CreateAgentConfig{
		WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: "ws-never-made"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := env.h.rollbackOwnedProfile(context.Background(), seed, "Portfolio Manager"); err != nil {
		t.Fatalf("rollback blocked by the trashed twin: %v", err)
	}
	if env.hasAgent("Portfolio Manager") {
		t.Fatal("the failed create's manager was left behind")
	}
	if name, err := env.h.agentStore.(agentstore.ManagerParker).ParkedWorkspaceManager(oldID); err != nil || name != "Portfolio Manager" {
		t.Fatalf("the parked twin was disturbed: %q %v", name, err)
	}
}
