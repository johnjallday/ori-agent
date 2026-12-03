package server

import (
	"os"
	"path/filepath"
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
