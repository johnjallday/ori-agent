package sessionhttp

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/session"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
)

// Group 4: managers left behind by deletes made before parking existed are
// tidied once on the next start, and labelled when their workspace can no
// longer come back.

// trashWithoutParking trashes a workspace the way an older build did, leaving
// its manager in Your Agents.
func (env *parkingEnv) trashWithoutParking(t *testing.T, id string) {
	t.Helper()
	composite := env.h.agentStore
	plain, err := agentstore.NewFileStore(filepath.Join(t.TempDir(), "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	env.h.SetAgentStore(plain)
	if w := env.trash(t, id, ""); w.Code != http.StatusOK {
		t.Fatalf("trash = %d: %s", w.Code, w.Body.String())
	}
	env.h.SetAgentStore(composite)
}

func (env *parkingEnv) setStatus(t *testing.T, id string, status session.WorkspaceStatus) {
	t.Helper()
	row, err := env.h.store.GetWorkspace(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	row.Status = status
	if err := env.h.store.UpdateWorkspace(context.Background(), row); err != nil {
		t.Fatal(err)
	}
}

func TestTidyParksRestorableLeftoversAndLabelsTheGone(t *testing.T) {
	env := newParkingEnv(t)
	ctx := context.Background()

	restorable := env.workspaceWithManager(t, "Portfolio", "Portfolio Manager")
	env.trashWithoutParking(t, restorable)

	unrestorable := env.workspaceWithManager(t, "Emptied", "Emptied Manager")
	env.trashWithoutParking(t, unrestorable)
	row, _ := env.h.store.GetWorkspace(ctx, unrestorable)
	_, trashedPath := workspaceTrashPaths(row)
	if err := os.RemoveAll(trashedPath); err != nil {
		t.Fatal(err)
	}

	live := env.workspaceWithManager(t, "Live", "Live Manager")
	missing := env.workspaceWithManager(t, "Offline", "Offline Manager")
	env.setStatus(t, missing, session.WorkspaceStatusMissing)

	if _, err := env.h.agentStore.(agentstore.StaffingProfileCreator).CreateStaffingProfile(ctx, "Gone Manager", &agentstore.CreateAgentConfig{
		WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: "ws-record-gone"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := env.h.agentStore.CreateAgent("Helper", &agentstore.CreateAgentConfig{}); err != nil {
		t.Fatal(err)
	}
	agentsBefore := len(env.h.agentStore.ListAgents())

	dataDir := t.TempDir()
	at := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	report := env.h.TidyLeftoverManagers(ctx, dataDir, func() time.Time { return at })
	if report == nil || !report.Complete {
		t.Fatalf("tidy report = %+v", report)
	}
	if len(report.Parked) != 1 || report.Parked[0] != "Portfolio Manager" {
		t.Fatalf("parked = %v", report.Parked)
	}
	if len(report.Labelled) != 2 || report.Labelled[0] != "Emptied Manager" || report.Labelled[1] != "Gone Manager" {
		t.Fatalf("labelled = %v", report.Labelled)
	}
	if env.hasAgent("Portfolio Manager") {
		t.Fatal("a restorable workspace's leftover manager was not parked")
	}
	for _, name := range []string{"Emptied Manager", "Gone Manager", "Live Manager", "Offline Manager", "Helper"} {
		if !env.hasAgent(name) {
			t.Fatalf("the tidy removed %s", name)
		}
	}
	if got := len(env.h.agentStore.ListAgents()); got != agentsBefore-1 {
		t.Fatalf("agents after the tidy = %d, want %d (one parked, none deleted)", got, agentsBefore-1)
	}
	if _, err := os.Stat(filepath.Join(report.Backup, "Portfolio Manager", "agent_settings.json")); err != nil {
		t.Fatalf("no recovery copy of the parked manager: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, ManagerTidyMarker)); err != nil {
		t.Fatalf("no marker: %v", err)
	}
	if got := env.sessionAgent(t, "chat-"+restorable); got != session.ParkedAgentName(restorable) {
		t.Fatalf("the parked leftover's conversation = %q", got)
	}

	// The label follows the same rule on every page load.
	for name, want := range map[string]bool{
		"Emptied Manager": true, "Gone Manager": true, "Live Manager": false, "Offline Manager": false,
	} {
		ag, _ := env.h.agentStore.GetAgent(name)
		if got := env.h.ManagerOfDeletedWorkspace(ctx, ag.WorkspaceManager); got != want {
			t.Fatalf("label for %s = %v, want %v", name, got, want)
		}
	}
	_ = live

	// A second start changes nothing.
	if again := env.h.TidyLeftoverManagers(ctx, dataDir, nil); again != nil {
		t.Fatalf("a second start ran the tidy again: %+v", again)
	}

	// Restoring the parked leftover's workspace returns it.
	if code, body := env.restore(t, restorable); code != http.StatusOK || body["manager_returned"] != true || !env.hasAgent("Portfolio Manager") {
		t.Fatalf("restore after the tidy = %d %v", code, body)
	}
}

func TestTidyOnAProfileWithNoLeftoversChangesNothing(t *testing.T) {
	env := newParkingEnv(t)
	env.workspaceWithManager(t, "Live", "Live Manager")
	dataDir := t.TempDir()
	report := env.h.TidyLeftoverManagers(context.Background(), dataDir, nil)
	if report == nil || len(report.Parked) != 0 || len(report.Labelled) != 0 || report.Backup != "" {
		t.Fatalf("report = %+v", report)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "recovery")); !os.IsNotExist(err) {
		t.Fatal("a tidy with nothing to move left a recovery folder")
	}
	if !env.hasAgent("Live Manager") {
		t.Fatal("the tidy removed a live workspace's manager")
	}
}

func TestTidyKeepsALeftoverAnotherWorkspaceStillLists(t *testing.T) {
	env := newParkingEnv(t)
	id := env.workspaceWithManager(t, "Portfolio", "Portfolio Manager")
	// Another workspace was given this manager as its own assigned manager.
	otherID := createTestWorkspace(t, env.h, "Shed")
	stampManagerEntry(t, env.h, otherID, "Portfolio Manager", id, "assigned")
	env.trashWithoutParking(t, id)

	report := env.h.TidyLeftoverManagers(context.Background(), t.TempDir(), nil)
	if report == nil || len(report.Parked) != 0 {
		t.Fatalf("a manager another workspace lists was parked: %+v", report)
	}
	if !env.hasAgent("Portfolio Manager") {
		t.Fatal("the shared manager left Your Agents")
	}
}

func TestTidyWaitsForAnUnavailableWorkspaceDirectory(t *testing.T) {
	env := newParkingEnv(t)
	id := env.workspaceWithManager(t, "Portfolio", "Portfolio Manager")
	env.trashWithoutParking(t, id)
	if err := os.RemoveAll(env.agentRoot); err != nil {
		t.Fatal(err)
	}
	dataDir := t.TempDir()
	if report := env.h.TidyLeftoverManagers(context.Background(), dataDir, nil); report != nil {
		t.Fatalf("the tidy ran without the Workspace Directory: %+v", report)
	}
	if _, err := os.Stat(filepath.Join(dataDir, ManagerTidyMarker)); !os.IsNotExist(err) {
		t.Fatal("the tidy marked itself done without the Workspace Directory")
	}
}
