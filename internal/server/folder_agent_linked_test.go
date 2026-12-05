package server

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// linkedLookBuilder is one ordinary workspace led by its Manager, with an
// ordinary linked folder, a sample library and a second link to its anchor.
func linkedLookBuilder(t *testing.T) (*ServerBuilder, *workspace.InMemoryStore, map[string]string) {
	t.Helper()
	dirs := map[string]string{}
	for _, name := range []string{"Night Drive", "Samples", "Anchor"} {
		dirs[name] = filepath.Join(t.TempDir(), name)
		if err := os.MkdirAll(dirs[name], 0o750); err != nil {
			t.Fatal(err)
		}
	}
	ws := &workspace.Workspace{ID: "studio", Name: "Studio", Status: workspace.StatusActive,
		SharedData:     map[string]any{workspace.AnchorDirectoryReferenceIDKey: "anchor"},
		AgentInstances: []workspace.AgentInstance{{ID: "i-1", Name: "Studio Manager", NodeID: "n-1", EntryPoint: true}},
		DirectoryReferences: []workspace.DirectoryReference{
			{ID: "night", WorkspaceID: "studio", Name: "Night Drive", Path: dirs["Night Drive"]},
			{ID: "samples", WorkspaceID: "studio", Name: "Samples", Path: dirs["Samples"], Purpose: "sample_library"},
			{ID: "anchor", WorkspaceID: "studio", Name: "Anchor", Path: dirs["Anchor"]},
			{ID: "again", WorkspaceID: "studio", Name: "Anchor", Path: dirs["Anchor"]},
		}}
	store := workspace.NewInMemoryStore()
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	b := &ServerBuilder{workspaceStore: store, sessionHandler: sessionhttp.New(nil)}
	return b, store, dirs
}

func TestLinkedLookLead_IsTheOrdinaryWorkspacesCommander(t *testing.T) {
	b, _, _ := linkedLookBuilder(t)
	owner := userprofile.LocalUserID // a workspace saved without an owner is the local user's
	if lead, name, ok := b.linkedLookLead(owner, "studio"); !ok || lead != "Studio Manager" || name != "Studio" {
		t.Fatalf("lead = %q %q %v", lead, name, ok)
	}
	if _, _, ok := b.linkedLookLead("someone else", "studio"); ok {
		t.Fatal("another owner's workspace has a lead for them")
	}
	for name, change := range map[string]func(*workspace.Workspace){
		"group":        func(ws *workspace.Workspace) { ws.Kind = "group" },
		"personal HQ":  func(ws *workspace.Workspace) { ws.Designation = "personal_hq" },
		"trashed":      func(ws *workspace.Workspace) { ws.Status = workspace.StatusTrashed },
		"no agent":     func(ws *workspace.Workspace) { ws.AgentInstances = nil },
		"two Managers": func(ws *workspace.Workspace) { ws.AgentInstances = append(ws.AgentInstances, ws.AgentInstances[0]) },
		"in a Home": func(ws *workspace.Workspace) {
			ws.SetAssistantProjectLink(&workspace.AssistantProjectLink{StationWorkspaceID: "home"})
		},
	} {
		t.Run(name, func(t *testing.T) {
			b, store, _ := linkedLookBuilder(t)
			if err := store.Update("studio", func(ws *workspace.Workspace) error { change(ws); return nil }); err != nil {
				t.Fatal(err)
			}
			if lead, _, ok := b.linkedLookLead(owner, "studio"); ok {
				t.Fatalf("%s has lead %q", name, lead)
			}
		})
	}
}

// hire-starts-look: the links a hire or Look around may look at are the plain
// links in link order, never the anchor, a second link to it, a purpose-bound
// one, a folder inside the workspace's own folder or one Filing holds. A
// folder that is away is still listed (the folder agent leaves it out).
func TestLinkedLookLinks_PlainLinksInLinkOrderOnly(t *testing.T) {
	b, store, dirs := linkedLookBuilder(t)
	files, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := files.Save(&workspace.Workspace{ID: "studio", Name: "Studio", Status: workspace.StatusActive}); err != nil {
		t.Fatal(err)
	}
	own, err := files.GetFolderPath("studio")
	if err != nil {
		t.Fatal(err)
	}
	b.workspaceFileStore = files
	for name, parent := range map[string]string{"Inside": own, "Filed": filepath.Dir(dirs["Night Drive"]), "Away": t.TempDir(), "Later": t.TempDir()} {
		dirs[name] = filepath.Join(parent, name)
		if err := os.MkdirAll(dirs[name], 0o750); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.Update("studio", func(ws *workspace.Workspace) error {
		ws.DirectoryReferences = append(ws.DirectoryReferences,
			workspace.DirectoryReference{ID: "inside", WorkspaceID: "studio", Name: "Inside", Path: dirs["Inside"]},
			workspace.DirectoryReference{ID: "filed", WorkspaceID: "studio", Name: "Filed", Path: dirs["Filed"]},
			workspace.DirectoryReference{ID: "away", WorkspaceID: "studio", Name: "Away", Path: dirs["Away"]},
			workspace.DirectoryReference{ID: "later", WorkspaceID: "studio", Name: "Later", Path: dirs["Later"]},
		)
		ws.InstalledCapabilities = []workspace.InstalledCapability{{ID: workspace.CapabilityFileJanitor, Version: 1,
			OwnedResources: []workspace.CapabilityResource{{Kind: workspace.ResourceDirectoryReference, ID: "filed"}}}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(dirs["Away"]); err != nil {
		t.Fatal(err)
	}
	owner := userprofile.LocalUserID
	if got := b.linkedLookLinks(owner, "studio"); !slices.Equal(got, []string{"night", "away", "later"}) {
		t.Fatalf("links = %v", got)
	}
	// No lead is needed: a hire asks before it has one.
	if err := store.Update("studio", func(ws *workspace.Workspace) error { ws.AgentInstances = nil; return nil }); err != nil {
		t.Fatal(err)
	}
	if got := b.linkedLookLinks(owner, "studio"); len(got) != 3 {
		t.Fatalf("links without a lead = %v", got)
	}
	if got := b.linkedLookLinks("someone else", "studio"); len(got) != 0 {
		t.Fatalf("another owner's links = %v", got)
	}
	if err := store.Update("studio", func(ws *workspace.Workspace) error { ws.Kind = "group"; return nil }); err != nil {
		t.Fatal(err)
	}
	if got := b.linkedLookLinks(owner, "studio"); len(got) != 0 {
		t.Fatalf("a group's links = %v", got)
	}
}

// After a hand-off the link that looked becomes read only
// (linked-folder-becomes-place PRD 23); another owner's narrows nothing.
func TestFolderAgentPlaces_NarrowLinkMakesTheHandedOffLinkReadOnly(t *testing.T) {
	b, store, dirs := linkedLookBuilder(t)
	// A grant opens only the folder itself, never a path through a symlink.
	night, err := filepath.EvalSymlinks(dirs["Night Drive"])
	if err != nil {
		t.Fatal(err)
	}
	dirs["Night Drive"] = night
	if err := store.Update("studio", func(ws *workspace.Workspace) error {
		for i := range ws.DirectoryReferences {
			if ws.DirectoryReferences[i].ID == "night" {
				ws.DirectoryReferences[i].Path = night
			}
		}
		ws.MCPBindings = []workspace.MCPBinding{{ID: "files", ServerName: "filesystem", Alias: workspace.WorkspaceFilesBindingAlias, Enabled: true,
			Config: map[string]any{"linked_folders": map[string]any{"night": map[string]any{"path": night}}}}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if ws, _ := store.Get("studio"); !ws.AgentsCanChangeFolder(dirs["Night Drive"]) {
		t.Fatal("the fixture's link is not writable")
	}
	places := folderAgentPlaces{builder: b}
	if places.NarrowLink(t.Context(), "someone else", "studio", "night") {
		t.Fatal("another owner narrowed the link")
	}
	if !places.NarrowLink(t.Context(), userprofile.LocalUserID, "studio", "night") {
		t.Fatal("the link is still writable")
	}
	if ws, _ := store.Get("studio"); ws.AgentsCanChangeFolder(dirs["Night Drive"]) || ws.HasLinkedFolderWrite("night") {
		t.Fatal("the narrowed link still grants write access")
	}
	if _, err := store.Get("studio"); err != nil {
		t.Fatal(err)
	}
}

func TestLinkedLookFolder_OnlyAnOrdinaryLinkAndItsIdentity(t *testing.T) {
	b, _, dirs := linkedLookBuilder(t)
	owner := userprofile.LocalUserID
	root, witness, ok := b.linkedLookFolder(owner, "studio", "night")
	if !ok || root != dirs["Night Drive"] || witness == "" {
		t.Fatalf("night = %q %q %v", root, witness, ok)
	}
	for _, link := range []string{"samples", "anchor", "again", "unknown"} {
		if _, _, ok := b.linkedLookFolder(owner, "studio", link); ok {
			t.Fatalf("%s may be looked at", link)
		}
	}
	// Replaced at the same place: a different identity.
	if err := os.Rename(dirs["Night Drive"], dirs["Night Drive"]+" (old)"); err != nil {
		t.Fatal(err)
	}
	if _, w, ok := b.linkedLookFolder(owner, "studio", "night"); !ok || w != "" {
		t.Fatalf("missing folder witness = %q %v", w, ok)
	}
	if err := os.Mkdir(dirs["Night Drive"], 0o750); err != nil {
		t.Fatal(err)
	}
	if _, w, ok := b.linkedLookFolder(owner, "studio", "night"); !ok || w == "" || w == witness {
		t.Fatalf("replacement witness = %q (was %q) %v", w, witness, ok)
	}
	// A symlink at the place is not a folder Ori looks through.
	if err := os.Remove(dirs["Night Drive"]); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(dirs["Night Drive"]+" (old)", dirs["Night Drive"]); err != nil {
		t.Fatal(err)
	}
	if _, w, ok := b.linkedLookFolder(owner, "studio", "night"); !ok || w != "" {
		t.Fatalf("symlink witness = %q %v", w, ok)
	}
}
