package store

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
)

func allowAll(*agent.Agent) bool { return true }

// createManager makes a workspace's own manager in the root, with a skill file
// and some statistics, and returns where its folder is.
func createManager(t *testing.T, c *CompositeStore, f compositeFixture, name, workspaceID string) string {
	t.Helper()
	if _, err := c.CreateStaffingProfile(context.Background(), name, &CreateAgentConfig{
		WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: workspaceID},
	}); err != nil {
		t.Fatalf("create manager %s: %v", name, err)
	}
	folder := filepath.Join(f.root, "Agents", name)
	if err := os.MkdirAll(filepath.Join(folder, "skills", "notes"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(folder, "skills", "notes", "SKILL.md"), []byte("# notes\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := c.UpdateAgent(name, func(ag *agent.Agent) error {
		ag.Statistics = &types.AgentStatistics{MessageCount: 7}
		return nil
	}); err != nil {
		t.Fatalf("record statistics: %v", err)
	}
	return folder
}

func TestParkedManagerIsInvisibleAndKeepsEverything(t *testing.T) {
	f := newCompositeFixture(t)
	c := f.open(t)
	folder := createManager(t, c, f, "Portfolio Manager", "ws-portfolio")
	definition, err := os.ReadFile(filepath.Join(folder, "agent_settings.json"))
	if err != nil {
		t.Fatal(err)
	}

	parked, err := c.ParkWorkspaceManager(context.Background(), "Portfolio Manager", "ws-portfolio", allowAll)
	if err != nil || !parked {
		t.Fatalf("park = %v, %v; want parked", parked, err)
	}
	if _, ok := c.GetAgent("Portfolio Manager"); ok {
		t.Fatal("a parked manager is still returned by GetAgent")
	}
	for _, name := range c.ListAgents() {
		if name == "Portfolio Manager" {
			t.Fatal("a parked manager is still listed")
		}
	}
	for _, profile := range ReadStaffingSnapshot(context.Background(), c).Profiles {
		if profile.Name == "Portfolio Manager" {
			t.Fatal("a parked manager is in the staffing snapshot")
		}
	}
	if _, err := os.Stat(folder); !os.IsNotExist(err) {
		t.Fatalf("the live folder is still there: %v", err)
	}
	slot := filepath.Join(f.root, "Agents", ".parked", "ws-portfolio", "Portfolio Manager")
	got, err := os.ReadFile(filepath.Join(slot, "agent_settings.json"))
	if err != nil || !bytes.Equal(got, definition) {
		t.Fatalf("parked definition changed or missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(slot, "skills", "notes", "SKILL.md")); err != nil {
		t.Fatalf("parked skills missing: %v", err)
	}
	if name, err := c.ParkedWorkspaceManager("ws-portfolio"); err != nil || name != "Portfolio Manager" {
		t.Fatalf("ParkedWorkspaceManager = %q, %v", name, err)
	}

	// A restart still does not see it.
	reopened := f.open(t)
	if _, ok := reopened.GetAgent("Portfolio Manager"); ok {
		t.Fatal("a parked manager came back after a restart")
	}
}

func TestNewManagerWithTheParkedNameStartsClean(t *testing.T) {
	f := newCompositeFixture(t)
	c := f.open(t)
	createManager(t, c, f, "Portfolio Manager", "ws-old")
	if parked, err := c.ParkWorkspaceManager(context.Background(), "Portfolio Manager", "ws-old", allowAll); err != nil || !parked {
		t.Fatalf("park = %v, %v", parked, err)
	}
	if got := workspacemanager.Propose("Portfolio", workspacemanager.TakenIn(c.ListAgents())); got != "Portfolio Manager" {
		t.Fatalf("a new manager would be named %q, want the plain name", got)
	}
	if _, err := c.CreateStaffingProfile(context.Background(), "Portfolio Manager", &CreateAgentConfig{
		WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: "ws-new"},
	}); err != nil {
		t.Fatalf("strict create of the parked name: %v", err)
	}
	fresh, ok := c.GetAgent("Portfolio Manager")
	if !ok || fresh.Statistics == nil || fresh.Statistics.MessageCount != 0 {
		t.Fatalf("the new manager inherited statistics: %+v", fresh)
	}
	if _, err := os.Stat(filepath.Join(f.root, "Agents", "Portfolio Manager", "skills", "notes")); !os.IsNotExist(err) {
		t.Fatal("the new manager inherited the parked one's skills")
	}
}

func TestUnparkReturnsTheManagerWithItsStatistics(t *testing.T) {
	f := newCompositeFixture(t)
	c := f.open(t)
	createManager(t, c, f, "Portfolio Manager", "ws-portfolio")
	if _, err := c.ParkWorkspaceManager(context.Background(), "Portfolio Manager", "ws-portfolio", allowAll); err != nil {
		t.Fatal(err)
	}
	c = f.open(t) // across a restart
	parkedName, name, err := c.UnparkWorkspaceManager(context.Background(), "ws-portfolio", nil)
	if err != nil || parkedName != "Portfolio Manager" || name != "Portfolio Manager" {
		t.Fatalf("unpark = %q, %q, %v", parkedName, name, err)
	}
	back, ok := c.GetAgent("Portfolio Manager")
	if !ok || back.Statistics == nil || back.Statistics.MessageCount != 7 {
		t.Fatalf("returned manager lost its statistics: %+v", back)
	}
	if !back.WorkspaceManager.ManagesWorkspace("ws-portfolio") {
		t.Fatal("returned manager lost its provenance")
	}
	if _, err := os.Stat(filepath.Join(f.root, "Agents", "Portfolio Manager", "skills", "notes", "SKILL.md")); err != nil {
		t.Fatalf("returned manager lost its skills: %v", err)
	}
	if _, err := os.Stat(filepath.Join(f.root, "Agents", ".parked")); !os.IsNotExist(err) {
		t.Fatal("the empty parked folder was left behind")
	}
	if _, err := c.ParkedWorkspaceManager("ws-portfolio"); !errors.Is(err, ErrNoParkedManager) {
		t.Fatalf("after unpark ParkedWorkspaceManager = %v", err)
	}
}

func TestUnparkUnderTheNextFreeNameWhenTheNameIsTaken(t *testing.T) {
	f := newCompositeFixture(t)
	c := f.open(t)
	createManager(t, c, f, "Portfolio Manager", "ws-portfolio")
	if _, err := c.ParkWorkspaceManager(context.Background(), "Portfolio Manager", "ws-portfolio", allowAll); err != nil {
		t.Fatal(err)
	}
	// Someone made an agent with that name by hand meanwhile.
	if err := c.CreateAgent("portfolio manager", &CreateAgentConfig{}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := c.UnparkWorkspaceManager(context.Background(), "ws-portfolio", nil); !errors.Is(err, ErrStaffingNameTaken) {
		t.Fatalf("same-name-only unpark of a taken name = %v", err)
	}
	propose := func(taken func(string) bool) string { return workspacemanager.Propose("Portfolio", taken) }
	parkedName, name, err := c.UnparkWorkspaceManager(context.Background(), "ws-portfolio", propose)
	if err != nil || parkedName != "Portfolio Manager" || name != "Portfolio Manager 2" {
		t.Fatalf("unpark = %q, %q, %v", parkedName, name, err)
	}
	back, ok := c.GetAgent("Portfolio Manager 2")
	if !ok || back.Statistics.MessageCount != 7 || !back.WorkspaceManager.ManagesWorkspace("ws-portfolio") {
		t.Fatalf("returned manager = %+v", back)
	}
}

func TestParkRefusesAnAgentThatIsNotThisWorkspacesOwnManager(t *testing.T) {
	f := newCompositeFixture(t)
	c := f.open(t)
	createManager(t, c, f, "Other Manager", "ws-other")
	if err := c.CreateAgent("Helper", &CreateAgentConfig{}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Other Manager", "Helper", "Nobody"} {
		if parked, err := c.ParkWorkspaceManager(context.Background(), name, "ws-portfolio", allowAll); parked || err != nil {
			t.Fatalf("park %s = %v, %v; want (false, nil)", name, parked, err)
		}
	}
	// Still used elsewhere: allow says no.
	if parked, err := c.ParkWorkspaceManager(context.Background(), "Other Manager", "ws-other", func(*agent.Agent) bool { return false }); parked || err != nil {
		t.Fatalf("park while still used = %v, %v", parked, err)
	}
	if _, ok := c.GetAgent("Other Manager"); !ok {
		t.Fatal("a refused park removed the agent")
	}
}

func TestParkTakesAnOnDiskEditAsItIs(t *testing.T) {
	f := newCompositeFixture(t)
	c := f.open(t)
	folder := createManager(t, c, f, "Portfolio Manager", "ws-portfolio")
	edited := []byte("{\n  \"role\": \"general\",\n  \"Settings\": {\"model\": \"edited-by-hand\"},\n  \"workspace_manager\": {\"workspace_id\": \"ws-portfolio\"}\n}\n")
	if err := os.WriteFile(filepath.Join(folder, "agent_settings.json"), edited, 0o600); err != nil {
		t.Fatal(err)
	}
	if parked, err := c.ParkWorkspaceManager(context.Background(), "Portfolio Manager", "ws-portfolio", allowAll); err != nil || !parked {
		t.Fatalf("park after an on-disk edit = %v, %v", parked, err)
	}
	got, err := os.ReadFile(filepath.Join(f.root, "Agents", ".parked", "ws-portfolio", "Portfolio Manager", "agent_settings.json"))
	if err != nil || !bytes.Equal(got, edited) {
		t.Fatalf("the on-disk edit was not parked as it is: %s %v", got, err)
	}
}

func TestUnparkLeavesAnUnreadableSlotAlone(t *testing.T) {
	f := newCompositeFixture(t)
	c := f.open(t)
	if _, _, err := c.UnparkWorkspaceManager(context.Background(), "ws-none", nil); !errors.Is(err, ErrNoParkedManager) {
		t.Fatalf("unpark with no slot = %v", err)
	}
	slot := filepath.Join(f.root, "Agents", ".parked", "ws-broken", "Broken Manager")
	if err := os.MkdirAll(slot, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(slot, "agent_settings.json"), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := c.UnparkWorkspaceManager(context.Background(), "ws-broken", nil); !errors.Is(err, ErrParkedManagerUnreadable) {
		t.Fatalf("unpark of an unreadable slot = %v", err)
	}
	if _, err := os.Stat(filepath.Join(slot, "agent_settings.json")); err != nil {
		t.Fatal("an unreadable slot was moved or removed")
	}
}

func TestSetAgentRefusesToRecreateAParkedManager(t *testing.T) {
	f := newCompositeFixture(t)
	c := f.open(t)
	createManager(t, c, f, "Portfolio Manager", "ws-portfolio")
	live, _ := c.GetAgent("Portfolio Manager")
	if _, err := c.ParkWorkspaceManager(context.Background(), "Portfolio Manager", "ws-portfolio", allowAll); err != nil {
		t.Fatal(err)
	}
	if err := c.SetAgent("Portfolio Manager", live); !errors.Is(err, ErrManagerParked) {
		t.Fatalf("SetAgent of a parked manager = %v", err)
	}
	if _, err := os.Stat(filepath.Join(f.root, "Agents", "Portfolio Manager")); !os.IsNotExist(err) {
		t.Fatal("SetAgent re-created the parked manager")
	}
}

func TestPlainFileStoreParksNothing(t *testing.T) {
	st, err := NewFileStore(filepath.Join(t.TempDir(), "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := st.(ManagerParker); ok {
		t.Fatal("a plain (AGENT_STORE_PATH) store offers parking")
	}
}
