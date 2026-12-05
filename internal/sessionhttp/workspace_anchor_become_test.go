package sessionhttp

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/directoryid"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// becomeFixture is a blank workspace "test" led by "test Manager", with one
// folder linked for writing through the workspace's own file connection, the
// way the Link a folder dialog leaves it.
type becomeFixture struct {
	h      *Handler
	id     string
	folder string
	link   string
}

func newBecomeFixture(t *testing.T) *becomeFixture {
	t.Helper()
	h, _, _, cleanup := templateTestEnv(t)
	t.Cleanup(cleanup)
	response, payload := postCreateWorkspace(t, h, `{"name":"test"}`)
	if response.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", response.Code, response.Body.String())
	}
	id := payload["folder"].(map[string]any)["id"].(string)
	folder := filepath.Join(canonicalAnchorTestDir(t), "Ori Music Demo")
	if err := os.MkdirAll(folder, 0o750); err != nil {
		t.Fatal(err)
	}
	f := &becomeFixture{h: h, id: id, folder: folder, link: "albums"}
	f.addLink(t, f.link, folder, true)
	if err := h.anchorStore().Update(id, func(ws *agentworkspace.Workspace) error {
		ws.OwnerUserID = userprofile.LocalUserID
		if ws.EntryAgentName() == "" {
			ws.AgentInstances = append(ws.AgentInstances, agentworkspace.AgentInstance{ID: "lead", Name: "test Manager", NodeID: "n-lead", EntryPoint: true})
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return f
}

// addLink links folder to the workspace; writable adds the grant the Link a
// folder dialog records on the workspace's own file connection.
func (f *becomeFixture) addLink(t *testing.T, id, folder string, writable bool) {
	t.Helper()
	if err := f.h.anchorStore().Update(f.id, func(ws *agentworkspace.Workspace) error {
		if err := ws.AddDirectoryReference(agentworkspace.DirectoryReference{ID: id, WorkspaceID: f.id, Name: filepath.Base(folder), Path: folder}); err != nil {
			return err
		}
		if !writable {
			return nil
		}
		for i := range ws.MCPBindings {
			if ws.MCPBindings[i].Alias != workspaceFilesMCPAlias {
				continue
			}
			grants, _ := ws.MCPBindings[i].Config["linked_folders"].(map[string]any)
			if grants == nil {
				grants = map[string]any{}
			}
			grants[id] = map[string]any{"path": folder}
			ws.MCPBindings[i].Config["linked_folders"] = grants
			return nil
		}
		return errors.New("the blank workspace has no file connection")
	}); err != nil {
		t.Fatal(err)
	}
}

func (f *becomeFixture) workspace(t *testing.T) *agentworkspace.Workspace {
	t.Helper()
	ws, err := f.h.anchorStore().Get(f.id)
	if err != nil {
		t.Fatal(err)
	}
	return ws
}

func (f *becomeFixture) become(t *testing.T) error {
	t.Helper()
	info, err := os.Lstat(f.folder)
	if err != nil {
		t.Fatal(err)
	}
	return f.h.BecomeLinkedFolderPlace(t.Context(), userprofile.LocalUserID, f.id, f.link, f.folder, directoryid.Witness(info), "test Manager")
}

// 1.0 (a): a workspace that became a folder's place is the workspace feeding
// that folder would have produced (shape, anchor, primary folder, claim),
// apart from its own folder, its history and the write access its link had.
func TestBecome_MatchesAFedWorkspaceExceptHistoryAndAccess(t *testing.T) {
	f := newBecomeFixture(t)
	owner := userprofile.LocalUserID
	if check := f.h.LinkedPlaceCheck(owner, f.id, f.link, "Ori Music Demo"); !check.Become || !check.Writable {
		t.Fatalf("check = %+v", check)
	}
	before := f.workspace(t)
	if !before.HasLinkedFolderWrite(f.link) || before.IsAnchored() {
		t.Fatalf("blank workspace: write %v anchored %v", before.HasLinkedFolderWrite(f.link), before.IsAnchored())
	}
	if err := f.become(t); err != nil {
		t.Fatal(err)
	}
	became := f.workspace(t)

	// The fed path on a second folder of the same kind.
	fedFolder := filepath.Join(canonicalAnchorTestDir(t), "Second Library")
	if err := os.MkdirAll(fedFolder, 0o750); err != nil {
		t.Fatal(err)
	}
	response, payload := postCreateWorkspace(t, f.h, `{"name":"Second Library","anchor_path":"`+fedFolder+`"}`)
	if response.Code != http.StatusCreated {
		t.Fatalf("fed create: %d %s", response.Code, response.Body.String())
	}
	fed, err := f.h.anchorStore().Get(payload["folder"].(map[string]any)["id"].(string))
	if err != nil {
		t.Fatal(err)
	}

	for name, ws := range map[string]*agentworkspace.Workspace{"fed": fed, "became": became} {
		anchor, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
		if err != nil || anchor == nil || ws.Shape() != agentworkspace.ShapeAnchored ||
			ws.SharedData[agentworkspace.PrimaryDirectoryIDKey] != ws.AnchorDirectoryReferenceID() {
			t.Fatalf("%s: shape %s anchor %+v shared %+v", name, ws.Shape(), anchor, ws.SharedData)
		}
		// The folder is claimed: no other workspace may anchor on it.
		if _, refusal := f.h.validateAnchorPath(anchor.Path, ""); refusal == nil || refusal.Code != "anchor_already_owned" {
			t.Fatalf("%s: a second anchor on its folder = %v", name, refusal)
		}
	}
	// The link's own reference became the anchor, so its grant stands.
	if became.AnchorDirectoryReferenceID() != f.link || !became.HasLinkedFolderWrite(f.link) || !became.AgentsCanChangeFolder(f.folder) {
		t.Fatalf("became: anchor %q write %v", became.AnchorDirectoryReferenceID(), became.HasLinkedFolderWrite(f.link))
	}
	// The fed workspace's folder stays read only (requirement 38).
	fedRoot, _ := fed.GetDirectoryReference(fed.AnchorDirectoryReferenceID())
	if fed.AgentsCanChangeFolder(fedRoot.Path) {
		t.Fatal("the fed workspace's anchored folder became writable")
	}
	// No second, read-only connection on the became folder (1.0 c): its one
	// writable connection already reaches it.
	for _, b := range became.MCPBindings {
		if b.Alias == anchorFolderMCPAlias {
			t.Fatalf("became has an anchor-folder connection: %+v", b)
		}
	}
	// History: its own folder, connections and references stay.
	if len(became.MCPBindings) != len(before.MCPBindings) || len(became.DirectoryReferences) != len(before.DirectoryReferences) {
		t.Fatalf("became lost history: bindings %d→%d refs %d→%d", len(before.MCPBindings), len(became.MCPBindings),
			len(before.DirectoryReferences), len(became.DirectoryReferences))
	}
	own, err := f.h.workspaceStore.GetFolderPath(f.id)
	if err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{"files", "notes"} {
		if _, err := os.Stat(filepath.Join(own, dir)); err != nil {
			t.Fatalf("became lost its %s: %v", dir, err)
		}
	}
	// Nothing was written in the folder.
	if entries, err := os.ReadDir(f.folder); err != nil || len(entries) != 0 {
		t.Fatalf("the folder was written: %v %v", entries, err)
	}
	// Becoming is done once: the workspace no longer may.
	if check := f.h.LinkedPlaceCheck(owner, f.id, f.link, ""); check.Become {
		t.Fatal("a became workspace may become again")
	}
}

func TestBecome_ReadOnlyLinkStaysReadOnly(t *testing.T) {
	f := newBecomeFixture(t)
	f.link = "plain"
	other := filepath.Join(canonicalAnchorTestDir(t), "Plain")
	if err := os.MkdirAll(other, 0o750); err != nil {
		t.Fatal(err)
	}
	// Only the read-only link this time.
	if err := f.h.anchorStore().Update(f.id, func(ws *agentworkspace.Workspace) error {
		return ws.DeleteDirectoryReference("albums")
	}); err != nil {
		t.Fatal(err)
	}
	f.folder = other
	f.addLink(t, f.link, other, false)
	if check := f.h.LinkedPlaceCheck(userprofile.LocalUserID, f.id, f.link, ""); !check.Become || check.Writable {
		t.Fatalf("check = %+v", check)
	}
	if err := f.become(t); err != nil {
		t.Fatal(err)
	}
	if ws := f.workspace(t); ws.AnchorDirectoryReferenceID() != "plain" || ws.AgentsCanChangeFolder(other) {
		t.Fatalf("anchor %q writable %v", ws.AnchorDirectoryReferenceID(), ws.AgentsCanChangeFolder(other))
	}
}

func TestBecome_RefusedWhereTheWorkspaceMayNotBecomeThePlace(t *testing.T) {
	for name, change := range map[string]func(t *testing.T, f *becomeFixture){
		"a second folder linked": func(t *testing.T, f *becomeFixture) {
			second := filepath.Join(canonicalAnchorTestDir(t), "Second")
			if err := os.MkdirAll(second, 0o750); err != nil {
				t.Fatal(err)
			}
			f.addLink(t, "second", second, false)
		},
		"another workspace anchored on it": func(t *testing.T, f *becomeFixture) {
			response, _ := postCreateWorkspace(t, f.h, `{"name":"Taken","anchor_path":"`+f.folder+`"}`)
			if response.Code != http.StatusCreated {
				t.Fatalf("create: %d %s", response.Code, response.Body.String())
			}
		},
		"a group": func(t *testing.T, f *becomeFixture) {
			if err := f.h.anchorStore().Update(f.id, func(ws *agentworkspace.Workspace) error { ws.Kind = "group"; return nil }); err != nil {
				t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newBecomeFixture(t)
			change(t, f)
			if check := f.h.LinkedPlaceCheck(userprofile.LocalUserID, f.id, f.link, ""); check.Become {
				t.Fatalf("check = %+v", check)
			}
			var refusal *FolderAgentRefusal
			if err := f.become(t); !errors.As(err, &refusal) {
				t.Fatalf("become = %v", err)
			}
			if f.workspace(t).IsAnchored() {
				t.Fatal("the workspace was anchored")
			}
		})
	}
}

func TestBecome_RefusedWhenTheFolderOrTheLeadChanged(t *testing.T) {
	f := newBecomeFixture(t)
	info, _ := os.Lstat(f.folder)
	witness := directoryid.Witness(info)
	owner := userprofile.LocalUserID
	var refusal *FolderAgentRefusal
	if err := f.h.BecomeLinkedFolderPlace(t.Context(), owner, f.id, f.link, f.folder, witness, "Someone Else"); !errors.As(err, &refusal) || refusal.Code != "lead_changed" {
		t.Fatalf("another lead = %v", err)
	}
	if err := os.Rename(f.folder, f.folder+" (old)"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(f.folder, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := f.h.BecomeLinkedFolderPlace(t.Context(), owner, f.id, f.link, f.folder, witness, "test Manager"); !errors.As(err, &refusal) || refusal.Code != "folder_unavailable" {
		t.Fatalf("replaced folder = %v", err)
	}
	if f.workspace(t).IsAnchored() {
		t.Fatal("the workspace was anchored")
	}
}

// The rename tick renames the workspace the way Settings does: its own folder
// moves with the name, and what points inside it follows, while the anchored
// folder and its write access stay as they were (PRD 13, 43).
func TestBecome_RenameMovesTheOwnFolderAndKeepsTheWriteAccess(t *testing.T) {
	f := newBecomeFixture(t)
	if err := f.become(t); err != nil {
		t.Fatal(err)
	}
	oldFolder, err := f.h.workspaceStore.GetFolderPath(f.id)
	if err != nil {
		t.Fatal(err)
	}
	name, manager, failed := f.h.RenameBecamePlace(t.Context(), userprofile.LocalUserID, f.id, "Ori Music Demo", "", "")
	if name != "Ori Music Demo" || manager != "" || failed != "" {
		t.Fatalf("rename = %q %q %q", name, manager, failed)
	}
	newFolder, err := f.h.workspaceStore.GetFolderPath(f.id)
	if err != nil || newFolder == oldFolder {
		t.Fatalf("folder %q → %q (%v)", oldFolder, newFolder, err)
	}
	ws := f.workspace(t)
	if ws.Name != "Ori Music Demo" || ws.AnchorDirectoryReferenceID() != f.link {
		t.Fatalf("name %q anchor %q", ws.Name, ws.AnchorDirectoryReferenceID())
	}
	for _, b := range ws.MCPBindings {
		if b.Alias != workspaceFilesMCPAlias {
			continue
		}
		roots := workspaceMCPBindingRoots(b)
		if len(roots) != 1 || roots[0] != newFolder {
			t.Fatalf("own connection roots = %v, want [%s]", roots, newFolder)
		}
	}
	if !ws.HasLinkedFolderWrite(f.link) || !ws.AgentsCanChangeFolder(f.folder) || !ws.AgentsCanChangeFolder(newFolder) {
		t.Fatalf("write access after rename: anchor %v own %v", ws.AgentsCanChangeFolder(f.folder), ws.AgentsCanChangeFolder(newFolder))
	}
	anchor, _ := ws.GetDirectoryReference(f.link)
	if anchor == nil || anchor.Path != f.folder {
		t.Fatalf("anchor moved: %+v", anchor)
	}
}

// The workspace's own Manager, still named after it, takes the new name with
// the workspace: its profile moves, and the workspace's roster and entry follow
// (PRD 8, 13). A Manager another workspace also uses is left alone.
func TestBecome_RenameTakesTheWorkspacesOwnDefaultNamedManagerAlong(t *testing.T) {
	f := newBecomeFixture(t)
	if err := f.h.agentStore.CreateAgent("test Manager", &agentstore.CreateAgentConfig{
		WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: f.id}}); err != nil {
		t.Fatal(err)
	}
	owner := userprofile.LocalUserID
	check := f.h.LinkedPlaceCheck(owner, f.id, f.link, "Ori Music Demo")
	if check.ManagerFrom != "test Manager" || check.ManagerTo != "Ori Music Demo Manager" {
		t.Fatalf("check = %+v", check)
	}
	// A Manager whose name the person changed is not offered the rename.
	if from, to := f.h.defaultManagerRename(&agentworkspace.Workspace{ID: f.id, Name: "studio",
		AgentInstances: []agentworkspace.AgentInstance{{ID: "x", Name: "test Manager", EntryPoint: true}}}, "Ori Music Demo"); from != "" || to != "" {
		t.Fatalf("renamed Manager offered %q → %q", from, to)
	}
	if err := f.become(t); err != nil {
		t.Fatal(err)
	}
	name, manager, failed := f.h.RenameBecamePlace(t.Context(), owner, f.id, "Ori Music Demo", check.ManagerFrom, check.ManagerTo)
	if name != "Ori Music Demo" || manager != "Ori Music Demo Manager" || failed != "" {
		t.Fatalf("rename = %q %q %q", name, manager, failed)
	}
	if _, ok := f.h.agentStore.GetAgent("test Manager"); ok {
		t.Fatal("the old profile is still there")
	}
	profile, ok := f.h.agentStore.GetAgent("Ori Music Demo Manager")
	if !ok || !profile.WorkspaceManager.ManagesWorkspace(f.id) {
		t.Fatalf("renamed profile = %+v %v", profile, ok)
	}
	if ws := f.workspace(t); ws.EntryAgentName() != "Ori Music Demo Manager" {
		t.Fatalf("entry agent = %q", ws.EntryAgentName())
	}
	// A rename that cannot happen is said in one sentence; nothing rolls back.
	_, _, failed = f.h.RenameBecamePlace(t.Context(), owner, f.id, "Ori Music Demo", "Nobody", "Somebody")
	if failed != "Nobody kept its name: Ori could not rename it. Rename it in Settings if you want to." {
		t.Fatalf("failed = %q", failed)
	}
}

// A hand-off's ticked line: the new, fed workspace's agents can change files in
// its anchored folder through one grant on its anchor's reference; the
// creation's read-only connection stays, over the same one folder (PRD 44).
func TestGrantAnchorWrite_AFedWorkspacesAgentsCanChangeItsFolder(t *testing.T) {
	h, _, _, cleanup := templateTestEnv(t)
	defer cleanup()
	folder := filepath.Join(canonicalAnchorTestDir(t), "Second Library")
	if err := os.MkdirAll(folder, 0o750); err != nil {
		t.Fatal(err)
	}
	response, payload := postCreateWorkspace(t, h, `{"name":"Second Library","anchor_path":"`+folder+`"}`)
	if response.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", response.Code, response.Body.String())
	}
	id := payload["folder"].(map[string]any)["id"].(string)
	if ws, _ := h.anchorStore().Get(id); ws.AgentsCanChangeFolder(folder) {
		t.Fatal("a fed workspace's folder is writable before the grant")
	}
	if err := h.anchorStore().Update(id, func(ws *agentworkspace.Workspace) error { return ws.GrantAnchorWrite() }); err != nil {
		t.Fatal(err)
	}
	ws, _ := h.anchorStore().Get(id)
	if !ws.AgentsCanChangeFolder(folder) || !ws.HasLinkedFolderWrite(ws.AnchorDirectoryReferenceID()) {
		t.Fatal("the grant did not open the anchored folder")
	}
	aliases := map[string]bool{}
	for _, b := range ws.MCPBindings {
		aliases[b.Alias] = true
		if b.Alias == workspaceFilesMCPAlias && len(workspaceMCPBindingRoots(b)) != 0 {
			t.Fatalf("the writable connection has roots of its own: %v", workspaceMCPBindingRoots(b))
		}
	}
	if !aliases[anchorFolderMCPAlias] || !aliases[workspaceFilesMCPAlias] {
		t.Fatalf("connections = %v", aliases)
	}
}

func TestDefaultManagerName_OnlyTheNameMadeFromTheWorkspace(t *testing.T) {
	for name, want := range map[string]bool{
		"test Manager": true, "Test Manager": true, "test Manager 2": true,
		"Max": false, "test Manager two": false, "test Managers": false,
	} {
		if got := defaultManagerName(name, "test"); got != want {
			t.Errorf("%q = %v, want %v", name, got, want)
		}
	}
}
