package sessionhttp

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// A workspace folder that moves keeps the folders linked to it: only the
// workspace's own roots are rewritten, and what agents may change elsewhere on
// the machine is recorded apart from them.
func TestRebaseKeepsLinkedFolderAccess(t *testing.T) {
	base := t.TempDir()
	oldPath, newPath, demos := filepath.Join(base, "old"), filepath.Join(base, "new"), filepath.Join(base, "Demos")
	refs, _ := json.Marshal([]workspaceDirectoryReference{
		{ID: "own", WorkspaceID: "ws", Name: "studio", Path: oldPath},
		{ID: "demos", WorkspaceID: "ws", Name: "Demos", Path: demos},
	})
	grants := map[string]any{"demos": map[string]any{"path": demos}}
	bindings, _ := json.Marshal([]agentworkspace.MCPBinding{{ID: "files", ServerName: "filesystem", Alias: workspaceFilesMCPAlias, Enabled: true,
		Config: map[string]any{"roots": []string{oldPath}, "linked_folders": grants}}})
	ws := &session.Workspace{ID: "ws", Name: "Studio", FolderSlug: "studio", DirectoryReferencesJSON: refs, MCPBindingsJSON: bindings}
	if err := updateManagedWorkspaceReferences(ws, oldPath, newPath); err != nil {
		t.Fatal(err)
	}
	got, err := decodeWorkspaceMCPBindings(ws.MCPBindingsJSON)
	if err != nil || len(got) != 1 {
		t.Fatalf("bindings=%+v err=%v", got, err)
	}
	if roots := workspaceMCPBindingRoots(got[0]); !reflect.DeepEqual(roots, []string{newPath}) {
		t.Fatalf("roots=%v", roots)
	}
	if !reflect.DeepEqual(got[0].Config["linked_folders"], grants) {
		t.Fatalf("linked folders=%+v", got[0].Config["linked_folders"])
	}
	kept, err := decodeDirectoryReferences(ws.DirectoryReferencesJSON)
	if err != nil || len(kept) != 2 || kept[1].Path != demos {
		t.Fatalf("refs=%+v err=%v", kept, err)
	}
}

// The page learns what agents can do in each linked folder, whether it is
// there, and what a new link would allow, for an ordinary workspace as for an
// anchored one.
func TestWorkspaceDetailDescribesLinkedFolders(t *testing.T) {
	h, cleanup := createTestHandler(t)
	defer cleanup()
	files, err := agentworkspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h.SetWorkspaceStore(files)
	outside, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	demos, gone := filepath.Join(outside, "Demos"), filepath.Join(outside, "Gone")
	if err := os.Mkdir(demos, 0o750); err != nil {
		t.Fatal(err)
	}
	stored := agentworkspace.NewWorkspace(agentworkspace.CreateWorkspaceParams{Name: "Studio"})
	stored.ID = "ws-linked"
	if err := files.Save(stored); err != nil {
		t.Fatal(err)
	}
	own, err := files.GetFolderPath(stored.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := files.Update(stored.ID, func(ws *agentworkspace.Workspace) error {
		ws.DirectoryReferences = []agentworkspace.DirectoryReference{
			{ID: "own", WorkspaceID: ws.ID, Name: "studio", Path: own},
			{ID: "demos", WorkspaceID: ws.ID, Name: "Demos", Path: demos},
			{ID: "ref", WorkspaceID: ws.ID, Name: "Gone", Path: gone},
		}
		ws.MCPBindings = []agentworkspace.MCPBinding{{ID: "files", ServerName: "filesystem", Alias: workspaceFilesMCPAlias, Enabled: true,
			Config: map[string]any{"roots": []string{own}, "linked_folders": map[string]any{"demos": map[string]any{"path": demos}}}}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	stored, err = files.Get(stored.ID)
	if err != nil {
		t.Fatal(err)
	}
	refs, _ := json.Marshal(stored.DirectoryReferences)
	row := &session.Workspace{ID: stored.ID, Name: "Studio", DirectoryReferencesJSON: refs}
	payload := map[string]any{}
	h.addWorkspaceFolderPresentation(payload, row)
	got := map[string][3]any{}
	for _, ref := range payload["directory_references"].([]map[string]any) {
		got[ref["id"].(string)] = [3]any{ref["access"], ref["missing"], ref["internal"]}
	}
	want := map[string][3]any{
		"own":   {"write", false, true},
		"demos": {"write", false, false},
		"ref":   {"read", true, false},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("directory_references=%+v", got)
	}
	if preview, ok := payload["link_access"].(agentworkspace.LinkedFolderPreview); !ok || preview.Access != agentworkspace.LinkedFolderWrite {
		t.Fatalf("link_access=%+v", payload["link_access"])
	}
	if _, exists := payload["anchor"]; exists {
		t.Fatal("an ordinary workspace gained an anchor")
	}
	if _, err := os.Stat(gone); !os.IsNotExist(err) {
		t.Fatal("presentation created a missing folder")
	}
}

// Relinking the anchor onto a folder linked earlier for agents to change leaves
// that folder read-only: it is the anchored folder now.
func TestAnchorRelinkNarrowsAnEarlierWritableLink(t *testing.T) {
	old, next := canonicalAnchorTestDir(t), canonicalAnchorTestDir(t)
	ws := &agentworkspace.Workspace{ID: "anchored", Name: "Inbox", Status: agentworkspace.StatusActive,
		SharedData: map[string]any{agentworkspace.AnchorDirectoryReferenceIDKey: "anchor"},
		DirectoryReferences: []agentworkspace.DirectoryReference{
			{ID: "anchor", Name: "Inbox", Path: old}, {ID: "demos", Name: "Demos", Path: next},
		},
		MCPBindings: []agentworkspace.MCPBinding{{ID: "links", ServerName: "filesystem", Alias: workspaceFilesMCPAlias, Enabled: true,
			Config: map[string]any{"linked_folders": map[string]any{"demos": map[string]any{"path": next}}}}}}
	if !ws.AgentsCanChangeFolder(next) {
		t.Fatal("fixture: the folder was not writable")
	}
	if names := ws.NarrowLinkedFolders(next); !reflect.DeepEqual(names, []string{"Demos"}) || ws.AgentsCanChangeFolder(next) {
		t.Fatalf("narrowed=%v", names)
	}
	// The connection existed only for that link.
	if len(ws.MCPBindings) != 0 {
		t.Fatalf("bindings=%+v", ws.MCPBindings)
	}
}

// A folder a group's map already draws as a member workspace is marked, so it
// gets no second building; another linked folder is not.
func TestGroupFolderDrawnAsAMemberIsMarked(t *testing.T) {
	h, cleanup := createTestHandler(t)
	defer cleanup()
	files, err := agentworkspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h.SetWorkspaceStore(files)
	outside, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	song, other := filepath.Join(outside, "Song"), filepath.Join(outside, "Other")
	for _, dir := range []string{song, other} {
		if err := os.Mkdir(dir, 0o750); err != nil {
			t.Fatal(err)
		}
	}
	group := agentworkspace.NewWorkspace(agentworkspace.CreateWorkspaceParams{Name: "Album"})
	group.ID, group.Kind = "album", "group"
	group.DirectoryReferences = []agentworkspace.DirectoryReference{
		{ID: "song", WorkspaceID: "album", Name: "Song", Path: song},
		{ID: "other", WorkspaceID: "album", Name: "Other", Path: other},
	}
	member := agentworkspace.NewWorkspace(agentworkspace.CreateWorkspaceParams{Name: "Song"})
	member.ID, member.ParentID = "song-ws", "album"
	member.SharedData = map[string]any{agentworkspace.AnchorDirectoryReferenceIDKey: "anchor"}
	member.DirectoryReferences = []agentworkspace.DirectoryReference{{ID: "anchor", WorkspaceID: "song-ws", Name: "Song", Path: song + "/"}}
	// A member without an anchor is drawn from its own workspace folder (the
	// g6a demo linked one to its group and got a second building).
	plain := agentworkspace.NewWorkspace(agentworkspace.CreateWorkspaceParams{Name: "Mixdown"})
	plain.ID, plain.ParentID = "mixdown", "album"
	if err := files.Save(group); err != nil {
		t.Fatal(err)
	}
	if err := files.Save(plain); err != nil {
		t.Fatal(err)
	}
	own, err := files.GetFolderPath(plain.ID)
	if err != nil {
		t.Fatal(err)
	}
	group.DirectoryReferences = append(group.DirectoryReferences,
		agentworkspace.DirectoryReference{ID: "mixdown-folder", WorkspaceID: "album", Name: "mixdown", Path: own})
	for _, ws := range []*agentworkspace.Workspace{group, member} {
		if err := files.Save(ws); err != nil {
			t.Fatal(err)
		}
	}
	refs, _ := json.Marshal(group.DirectoryReferences)
	payload := map[string]any{}
	h.addWorkspaceFolderPresentation(payload, &session.Workspace{ID: "album", Name: "Album", DirectoryReferencesJSON: refs})
	marked := map[string]any{}
	for _, ref := range payload["directory_references"].([]map[string]any) {
		marked[ref["id"].(string)] = ref["on_map"]
	}
	if !reflect.DeepEqual(marked, map[string]any{"song": true, "other": nil, "mixdown-folder": true}) {
		t.Fatalf("on_map=%+v", marked)
	}
}
