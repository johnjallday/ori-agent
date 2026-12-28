package workspace

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/pathselection"
)

// linkFixture is one workspace on disk, the page's handler, and a runtime
// resolver over the same store.
type linkFixture struct {
	t          *testing.T
	store      *FileStore
	handler    *HTTPHandler
	selections *pathselection.Store
	registry   *mcp.Registry
	resolver   *AgentRuntimeResolver
	own        string
	outside    string
	paths      *linkPaths
}

// linkPaths stands in for the typed-path rules: it resolves, and refuses what
// the test protects.
type linkPaths struct {
	foreign   bool
	protected string
}

func (p *linkPaths) Allow(*http.Request) error {
	if p.foreign {
		return errors.New("another site")
	}
	return nil
}

func (p *linkPaths) Check(raw string) (TypedFolderPath, error) {
	resolved, err := filepath.EvalSymlinks(raw)
	if err != nil {
		return TypedFolderPath{}, err
	}
	if p.protected != "" && folderContains(resolved, p.protected) {
		return TypedFolderPath{}, errors.New("That folder holds passwords or keys. Choose a different folder.") //nolint:staticcheck // the shape of the real sentence
	}
	return TypedFolderPath{Path: resolved}, nil
}

func realDir(t *testing.T, parts ...string) string {
	t.Helper()
	path := filepath.Join(parts...)
	if err := os.MkdirAll(path, 0o750); err != nil {
		t.Fatal(err)
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	return resolved
}

func newLinkFixture(t *testing.T) *linkFixture {
	t.Helper()
	// The workspace folder sorts after the folders linked to it, so a sorted
	// root list would put a linked folder first.
	store, err := NewFileStore(realDir(t, t.TempDir(), "zz-workspaces"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	f := &linkFixture{t: t, store: store, outside: realDir(t, t.TempDir()), paths: &linkPaths{}, selections: pathselection.NewStore(), registry: mcp.NewRegistry()}
	ws := newTestWorkspace("ws-1", "Studio")
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	f.own, err = store.GetFolderPath("ws-1")
	if err != nil {
		t.Fatal(err)
	}
	f.update(func(ws *Workspace) {
		ws.DirectoryReferences = []DirectoryReference{{ID: "own", WorkspaceID: ws.ID, Name: "studio", Path: f.own}}
		ws.MCPBindings = []MCPBinding{{ID: "files", ServerName: "filesystem", Alias: WorkspaceFilesBindingAlias, Enabled: true,
			Config: map[string]any{"roots": []string{f.own}}}}
		ws.AgentInstances = []AgentInstance{{ID: "inst-1", Name: "Manager", NodeID: "node-1", EntryPoint: true}}
	})
	f.handler = NewHTTPHandler(store, nil, nil)
	f.handler.SetTrustedPathSelectionIssuer(f.selections)
	f.handler.SetTypedFolderPathChecker(f.paths)
	f.resolver = NewAgentRuntimeResolver(&resolverAgentStoreStub{agents: map[string]*agent.Agent{"Manager": {}}}, store, f.registry,
		&templateLookupStub{servers: map[string]mcp.ServerConfig{"filesystem": {Name: "filesystem", Command: "npx", Transport: "stdio",
			Args: []string{"-y", "@modelcontextprotocol/server-filesystem", "/"}}}})
	f.handler.SetFilesystemConnectionRefresher(f.resolver)
	return f
}

func (f *linkFixture) update(fn func(*Workspace)) {
	f.t.Helper()
	if err := f.store.Update("ws-1", func(ws *Workspace) error { fn(ws); return nil }); err != nil {
		f.t.Fatal(err)
	}
}

func (f *linkFixture) current() *Workspace {
	f.t.Helper()
	ws, err := f.store.Get("ws-1")
	if err != nil {
		f.t.Fatal(err)
	}
	return ws
}

type linkResponse struct {
	status int
	body   string
	Dir    struct {
		ID     string `json:"id"`
		Path   string `json:"path"`
		Access string `json:"access"`
	} `json:"directory"`
	Note string `json:"note"`
}

// link presses a door: the picker's selection, plus what the door asks for.
func (f *linkFixture) link(path, access string) linkResponse {
	f.t.Helper()
	token, err := f.selections.IssueFor(path, "ws-1")
	if err != nil {
		f.t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]string{"selection_token": token, "access": access})
	res := createDirectory(f.t, f.handler, "ws-1", string(body))
	out := linkResponse{status: res.Code, body: res.Body.String()}
	_ = json.Unmarshal(res.Body.Bytes(), &out)
	return out
}

func (f *linkFixture) unlink(id string) {
	f.t.Helper()
	req := httptest.NewRequest(http.MethodDelete, "/", nil)
	req.SetPathValue("workspaceID", "ws-1")
	req.SetPathValue("dirId", id)
	res := httptest.NewRecorder()
	f.handler.DeleteDirectory(res, req)
	if res.Code != http.StatusOK {
		f.t.Fatalf("unlink: %d %s", res.Code, res.Body)
	}
}

// agentRoots are the folders the Manager's write tools reach, as a turn would
// resolve them, and the tools it may call there.
func (f *linkFixture) agentRoots(bindingID string) ([]string, []string) {
	f.t.Helper()
	resolved, err := f.resolver.ResolveAgentForWorkspace("Manager", "ws-1", "node-1")
	if err != nil {
		f.t.Fatal(err)
	}
	name := RuntimeMCPServerName("ws-1", "filesystem", bindingID)
	if !slices.Contains(resolved.MCPServers, name) {
		return nil, nil
	}
	return f.serverRoots(name), resolved.MCPToolAllowlist[name]
}

func (f *linkFixture) serverRoots(name string) []string {
	f.t.Helper()
	server, err := f.registry.GetServer(name)
	if err != nil {
		return nil
	}
	args := server.GetConfig().Args
	return args[2:]
}

func TestLinkedFolderWrite_IsGrantedOnlyByADoorThatAsks(t *testing.T) {
	f := newLinkFixture(t)
	before := f.current()
	demos := realDir(t, f.outside, "Demos")

	// Every other caller, and every older one, gets what it always got.
	for name, access := range map[string]string{"no access named": "", "read": LinkedFolderRead} {
		folder := realDir(t, f.outside, "ref "+name)
		res := f.link(folder, access)
		if res.status != http.StatusCreated || res.Dir.Access != LinkedFolderRead || res.Note != "" {
			t.Fatalf("%s: %d %s", name, res.status, res.body)
		}
	}
	if got := f.current().MCPBindings; !reflect.DeepEqual(got[0].Config["roots"], before.MCPBindings[0].Config["roots"]) || got[0].Config[linkedFoldersConfigKey] != nil {
		t.Fatalf("a read-only link changed the file connection: %+v", got)
	}
	if roots, _ := f.agentRoots("files"); !reflect.DeepEqual(roots, []string{f.own}) {
		t.Fatalf("a read-only link is reachable for writing: %v", roots)
	}

	res := f.link(demos, LinkedFolderWrite)
	if res.status != http.StatusCreated || res.Dir.Access != LinkedFolderWrite || res.Note != "" {
		t.Fatalf("write link: %d %s", res.status, res.body)
	}
	// One more folder on the connection the agents already write through, after
	// the workspace's own folder: relative paths keep meaning the workspace.
	roots, allowed := f.agentRoots("files")
	if !reflect.DeepEqual(roots, []string{f.own, demos}) || allowed != nil {
		t.Fatalf("agent roots=%v allowlist=%v", roots, allowed)
	}
	if bindings := f.current().MCPBindings; len(bindings) != 1 {
		t.Fatalf("linking made another connection: %+v", bindings)
	}
}

func TestLinkedFolderWrite_NeedsAFolderChosenInOri(t *testing.T) {
	f := newLinkFixture(t)
	demos := realDir(t, f.outside, "Demos")
	spelled, _ := json.Marshal(map[string]string{"name": "Demos", "path": demos, "access": LinkedFolderWrite})
	if res := createDirectory(t, f.handler, "ws-1", string(spelled)); res.Code != http.StatusForbidden {
		t.Fatalf("a spelled-out path got write access: %d %s", res.Code, res.Body)
	}
	if res := f.link(demos, "everything"); res.status != http.StatusBadRequest {
		t.Fatalf("unknown access: %d %s", res.status, res.body)
	}
	f.paths.foreign = true
	if res := f.link(demos, LinkedFolderWrite); res.status != http.StatusForbidden {
		t.Fatalf("another site's request got write access: %d %s", res.status, res.body)
	}
	if refs := f.current().DirectoryReferences; len(refs) != 1 {
		t.Fatalf("a refused request left a link: %+v", refs)
	}
}

// FR-65: the link, its access and the running connection end together, whoever
// removes the link.
func TestLinkedFolderWrite_EndsWithTheLink(t *testing.T) {
	f := newLinkFixture(t)
	demos, other := realDir(t, f.outside, "Demos"), realDir(t, f.outside, "Other")
	res, kept := f.link(demos, LinkedFolderWrite), f.link(other, LinkedFolderWrite)
	f.agentRoots("files")
	name := RuntimeMCPServerName("ws-1", "filesystem", "files")
	if roots := f.serverRoots(name); !slices.Contains(roots, demos) {
		t.Fatalf("the connection never had the folder: %v", roots)
	}

	f.unlink(res.Dir.ID)
	// Already gone from the connection, before any turn resolves it again.
	if roots := f.serverRoots(name); !reflect.DeepEqual(roots, []string{f.own, other}) {
		t.Fatalf("after unlink the running connection reaches %v", roots)
	}
	ws := f.current()
	if ws.hasLinkedFolderGrant(res.Dir.ID) || !ws.hasLinkedFolderGrant(kept.Dir.ID) || ws.AgentsCanChangeFolder(demos) {
		t.Fatalf("access after unlink: %+v", ws.MCPBindings)
	}
	if _, err := os.Stat(demos); err != nil {
		t.Fatalf("unlinking touched the folder: %v", err)
	}

	// A link removed by something other than the page: the record of access
	// cannot outlive it even if that code knew nothing about it.
	f.update(func(ws *Workspace) {
		ws.DirectoryReferences = slices.DeleteFunc(ws.DirectoryReferences, func(ref DirectoryReference) bool { return ref.ID == kept.Dir.ID })
	})
	if roots, _ := f.agentRoots("files"); !reflect.DeepEqual(roots, []string{f.own}) {
		t.Fatalf("an orphaned grant opens %v", roots)
	}
}

// FR-58: the access is the folder the person chose, not whatever its name leads
// to later.
func TestLinkedFolderWrite_FollowsTheFolderNotItsName(t *testing.T) {
	f := newLinkFixture(t)
	target, secret := realDir(t, f.outside, "Target"), realDir(t, f.outside, "Secret")
	alias := filepath.Join(f.outside, "Alias")
	if err := os.Symlink(target, alias); err != nil {
		t.Fatal(err)
	}
	res := f.link(alias, LinkedFolderWrite)
	if res.status != http.StatusCreated || res.Dir.Path != target {
		t.Fatalf("link through a symbolic link: %d %s", res.status, res.body)
	}
	if err := os.Remove(alias); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secret, alias); err != nil {
		t.Fatal(err)
	}
	if roots, _ := f.agentRoots("files"); !reflect.DeepEqual(roots, []string{f.own, target}) {
		t.Fatalf("roots=%v", roots)
	}
	// The folder itself replaced by a symbolic link grants nothing.
	if err := os.Remove(target); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secret, target); err != nil {
		t.Fatal(err)
	}
	if roots, _ := f.agentRoots("files"); !reflect.DeepEqual(roots, []string{f.own}) {
		t.Fatalf("a replaced folder still opens %v", roots)
	}
}

// A folder that is away costs its agents nothing else, and its label does not
// change because a drive is unplugged.
func TestLinkedFolderWrite_FolderAway(t *testing.T) {
	f := newLinkFixture(t)
	demos := realDir(t, f.outside, "Demos")
	res := f.link(demos, LinkedFolderWrite)
	if err := os.Rename(demos, demos+" moved"); err != nil {
		t.Fatal(err)
	}
	if roots, _ := f.agentRoots("files"); !reflect.DeepEqual(roots, []string{f.own}) {
		t.Fatalf("roots=%v", roots)
	}
	ws := f.current()
	ref, _ := ws.GetDirectoryReference(res.Dir.ID)
	if view := ws.ViewLinkedFolder(*ref, f.own); !view.Missing || view.Access != LinkedFolderWrite || view.Internal {
		t.Fatalf("view=%+v", view)
	}

	// Relinked to its new place, through the same checks.
	body, _ := json.Marshal(map[string]string{"name": "Demos", "path": demos + " moved"})
	relink := func(folder string) linkResponse {
		body, _ = json.Marshal(map[string]string{"name": "Demos", "path": folder})
		req := httptest.NewRequest(http.MethodPut, "/", strings.NewReader(string(body)))
		req.SetPathValue("workspaceID", "ws-1")
		req.SetPathValue("dirId", res.Dir.ID)
		rec := httptest.NewRecorder()
		f.handler.UpdateDirectory(rec, req)
		out := linkResponse{status: rec.Code, body: rec.Body.String()}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out
	}
	if out := relink(demos + " moved"); out.status != http.StatusOK || out.Dir.Access != LinkedFolderWrite || out.Note != "" {
		t.Fatalf("relink: %d %s", out.status, out.body)
	}
	if roots, _ := f.agentRoots("files"); !reflect.DeepEqual(roots, []string{f.own, demos + " moved"}) {
		t.Fatalf("after relink roots=%v", roots)
	}
	// Relinked onto a folder Ori protects: the link follows, the access does not.
	f.paths.protected = realDir(t, f.outside, "Keys")
	out := relink(f.paths.protected)
	if out.status != http.StatusOK || out.Dir.Access != LinkedFolderRead || !strings.Contains(out.Note, "read-only") {
		t.Fatalf("relink onto a protected folder: %d %s", out.status, out.body)
	}
	if roots, _ := f.agentRoots("files"); !reflect.DeepEqual(roots, []string{f.own}) {
		t.Fatalf("after a refused relink roots=%v", roots)
	}
}

// FR-62: a new link never loosens access that was narrowed on purpose.
func TestLinkedFolderWrite_OverlapIsReadOnlyWithTheReason(t *testing.T) {
	readTools := []string{"list_directory", "get_file_info"}
	for _, tc := range []struct {
		name, code, says string
		narrow           func(f *linkFixture, folder string)
	}{
		{"this workspace's anchored folder", LinkedFolderRefusedAnchored, "anchored folder", func(f *linkFixture, folder string) {
			f.update(func(ws *Workspace) {
				ws.SharedData = map[string]any{AnchorDirectoryReferenceIDKey: "anchor"}
				ws.DirectoryReferences = append(ws.DirectoryReferences, DirectoryReference{ID: "anchor", WorkspaceID: ws.ID, Name: "Inbox", Path: folder})
				ws.MCPBindings = append(ws.MCPBindings, MCPBinding{ID: "anchor", ServerName: "filesystem", Alias: AnchorFolderMCPAlias, Enabled: true,
					AllowedTools: readTools, Config: map[string]any{"roots": []string{folder}}})
			})
		}},
		{"another workspace's anchored folder", LinkedFolderRefusedAnchored, "Songs’s anchored folder", func(f *linkFixture, folder string) {
			other := newTestWorkspace("ws-2", "Songs")
			other.SharedData = map[string]any{AnchorDirectoryReferenceIDKey: "anchor"}
			other.DirectoryReferences = []DirectoryReference{{ID: "anchor", WorkspaceID: "ws-2", Name: "Songs", Path: folder}}
			if err := f.store.Save(other); err != nil {
				f.t.Fatal(err)
			}
		}},
		{"a folder a connection narrows", LinkedFolderRefusedRestricted, "may only read", func(f *linkFixture, folder string) {
			f.update(func(ws *Workspace) {
				ws.MCPBindings = append(ws.MCPBindings, MCPBinding{ID: "mine", ServerName: "filesystem", Alias: "archive", Enabled: true,
					AllowedTools: readTools, Config: map[string]any{"roots": []string{folder}}})
			})
		}},
		{"a capability's own root", LinkedFolderRefusedRestricted, "browsing only", func(f *linkFixture, folder string) {
			f.update(func(ws *Workspace) {
				ws.DirectoryReferences = append(ws.DirectoryReferences, DirectoryReference{ID: "samples", WorkspaceID: ws.ID, Name: "Samples", Path: folder, Purpose: "sample_library"})
			})
		}},
		{"a folder already linked read-only", LinkedFolderRefusedLinked, "already linked read-only", func(f *linkFixture, folder string) {
			f.update(func(ws *Workspace) {
				ws.DirectoryReferences = append(ws.DirectoryReferences, DirectoryReference{ID: "old", WorkspaceID: ws.ID, Name: "Old", Path: folder})
			})
		}},
		{"a folder Ori protects", LinkedFolderRefusedProtected, "passwords or keys", func(f *linkFixture, folder string) { f.paths.protected = folder }},
	} {
		for place, chosen := range map[string]func(folder string) string{
			"the folder itself": func(folder string) string { return folder },
			"a folder around it": func(folder string) string {
				return filepath.Dir(folder)
			},
			"a folder inside it": func(folder string) string { return filepath.Join(folder, "Inner") },
		} {
			t.Run(tc.name+"/"+place, func(t *testing.T) {
				f := newLinkFixture(t)
				narrowed := realDir(t, f.outside, "Around", "Narrowed")
				realDir(t, narrowed, "Inner")
				tc.narrow(f, narrowed)
				before := f.current()
				res := f.link(chosen(narrowed), LinkedFolderWrite)

				if tc.code == LinkedFolderRefusedProtected && place == "a folder inside it" {
					// The typed-path rules answer for that themselves.
					return
				}
				if tc.code == LinkedFolderRefusedLinked && place == "the folder itself" {
					if res.status != http.StatusConflict || !strings.Contains(res.body, "already linked read-only") {
						t.Fatalf("second link to one folder: %d %s", res.status, res.body)
					}
					if len(f.current().DirectoryReferences) != len(before.DirectoryReferences) {
						t.Fatal("a refused link left a reference")
					}
					return
				}
				if res.status != http.StatusCreated || res.Dir.Access != LinkedFolderRead ||
					!strings.HasPrefix(res.Note, "Linked ") || !strings.Contains(res.Note, "as read-only") || !strings.Contains(res.Note, tc.says) {
					t.Fatalf("%d %s", res.status, res.body)
				}
				after := f.current()
				if !reflect.DeepEqual(bindingsJSON(t, before), bindingsJSON(t, after)) || after.hasLinkedFolderGrant(res.Dir.ID) {
					t.Fatalf("a read-only link changed a connection:\n%s\n%s", bindingsJSON(t, before), bindingsJSON(t, after))
				}
			})
		}
	}
}

func bindingsJSON(t *testing.T, ws *Workspace) string {
	t.Helper()
	type view struct {
		ID, Alias string
		Config    map[string]any
		Tools     []string
	}
	var out []view
	for _, b := range ws.GetMCPBindings() {
		out = append(out, view{b.ID, b.Alias, b.Config, b.AllowedTools})
	}
	data, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// A different spelling or a symbolic link does not hide an overlap.
func TestFoldersOverlap(t *testing.T) {
	base := realDir(t, t.TempDir())
	music, songs, beside := realDir(t, base, "Music"), realDir(t, base, "Music", "Songs"), realDir(t, base, "Music 2")
	alias := filepath.Join(base, "alias")
	if err := os.Symlink(songs, alias); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		a, b string
		want bool
	}{
		{music, music, true}, {music, songs, true}, {songs, music, true}, {music, alias, true}, {alias, music, true},
		{music, beside, false}, {songs, beside, false}, {alias, beside, false},
		{filepath.Join(music, "Gone"), music, true}, {music, strings.ToUpper(songs), true}, {"relative", music, false},
	} {
		if got := foldersOverlap(tc.a, tc.b); got != tc.want {
			t.Errorf("foldersOverlap(%q, %q) = %v, want %v", tc.a, tc.b, got, tc.want)
		}
	}
}

// FR-64: the link and its access are one save.
func TestLinkedFolderWrite_NothingIsLeftWhenItCannotBeSaved(t *testing.T) {
	f := newLinkFixture(t)
	demos := realDir(t, f.outside, "Demos")
	f.handler.store = failingUpdateStore{Store: f.store}
	if res := f.link(demos, LinkedFolderWrite); res.status != http.StatusInternalServerError || !strings.Contains(res.body, "Nothing was linked") {
		t.Fatalf("%d %s", res.status, res.body)
	}
	ws := f.current()
	if len(ws.DirectoryReferences) != 1 || ws.MCPBindings[0].Config[linkedFoldersConfigKey] != nil {
		t.Fatalf("a failed link left %+v / %+v", ws.DirectoryReferences, ws.MCPBindings)
	}
}

type failingUpdateStore struct{ Store }

func (s failingUpdateStore) Update(id string, fn func(*Workspace) error) error {
	ws, err := s.Get(id)
	if err != nil {
		return err
	}
	if err := fn(ws); err != nil {
		return err
	}
	return errors.New("disk full")
}

// A second link to the same writable folder is refused rather than doubled.
func TestLinkedFolderWrite_AlreadyLinked(t *testing.T) {
	f := newLinkFixture(t)
	demos := realDir(t, f.outside, "Demos")
	f.link(demos, LinkedFolderWrite)
	res := f.link(demos, LinkedFolderWrite)
	if res.status != http.StatusConflict || !strings.Contains(res.body, "Demos is already linked here") {
		t.Fatalf("%d %s", res.status, res.body)
	}
}

// The person turned file changes off: linking a folder is no way around it, and
// the doors say so beforehand.
func TestLinkedFolderWrite_FileToolsOff(t *testing.T) {
	for name, narrow := range map[string]func(*MCPBinding){
		"switched off":     func(b *MCPBinding) { b.Enabled = false },
		"narrowed to read": func(b *MCPBinding) { b.AllowedTools = []string{"read_text_file"} },
	} {
		t.Run(name, func(t *testing.T) {
			f := newLinkFixture(t)
			f.update(func(ws *Workspace) { narrow(&ws.MCPBindings[0]) })
			if preview := f.current().PreviewLinkedFolder(); preview.Access != LinkedFolderRead || preview.Commander || !strings.Contains(preview.Reason, "turned off") {
				t.Fatalf("preview=%+v", preview)
			}
			res := f.link(realDir(t, f.outside, "Demos"), LinkedFolderWrite)
			if res.status != http.StatusCreated || res.Dir.Access != LinkedFolderRead || !strings.Contains(res.Note, "turned off") {
				t.Fatalf("%d %s", res.status, res.body)
			}
			if f.current().hasLinkedFolderGrant(res.Dir.ID) {
				t.Fatal("a grant was recorded on a connection the person narrowed")
			}
		})
	}
}

// FR-68: linking works before anyone is hired, and the preview says who could
// change files.
func TestLinkedFolderWrite_PreviewAndNoAgents(t *testing.T) {
	f := newLinkFixture(t)
	if preview := f.current().PreviewLinkedFolder(); preview.Access != LinkedFolderWrite || !preview.Commander {
		t.Fatalf("preview with a commander=%+v", preview)
	}
	f.update(func(ws *Workspace) { ws.AgentInstances = nil })
	if preview := f.current().PreviewLinkedFolder(); preview.Access != LinkedFolderWrite || preview.Commander {
		t.Fatalf("preview with no agent=%+v", preview)
	}
	if res := f.link(realDir(t, f.outside, "Demos"), LinkedFolderWrite); res.status != http.StatusCreated || res.Dir.Access != LinkedFolderWrite {
		t.Fatalf("%d %s", res.status, res.body)
	}
	// An agent whose Toolbox leaves file tools out: nobody can change files, so
	// nothing says they can.
	f.update(func(ws *Workspace) {
		ws.AgentInstances = []AgentInstance{{ID: "inst-1", Name: "Manager", NodeID: "node-1", EntryPoint: true}}
		assignToolbox(t, ws, "inst-1", "Reader", nil, []ToolboxMCPRef{{BindingID: "files", AllowedTools: []string{"read_text_file"}}})
	})
	ws := f.current()
	if preview := ws.PreviewLinkedFolder(); preview.Access != LinkedFolderRead || !strings.Contains(preview.Reason, "No agent here has file tools") {
		t.Fatalf("preview=%+v", preview)
	}
	ref := ws.DirectoryReferences[1]
	if view := ws.ViewLinkedFolder(ref, f.own); view.Access != LinkedFolderRead {
		t.Fatalf("view=%+v", view)
	}
}

// An anchored workspace has no file connection that writes. Linking makes one
// for the linked folder alone; the anchored folder keeps its own (FR-61), and
// only agents whose tools were never narrowed gain it.
func TestLinkedFolderWrite_AnchoredWorkspace(t *testing.T) {
	f := newLinkFixture(t)
	anchor, demos := realDir(t, f.outside, "Inbox"), realDir(t, f.outside, "Demos")
	anchorTools := []string{"list_directory", "read_text_file"}
	f.update(func(ws *Workspace) {
		ws.SharedData = map[string]any{AnchorDirectoryReferenceIDKey: "anchor"}
		ws.DirectoryReferences = []DirectoryReference{{ID: "anchor", WorkspaceID: ws.ID, Name: "Inbox", Path: anchor}}
		ws.MCPBindings = []MCPBinding{{ID: "anchor", ServerName: "filesystem", Alias: AnchorFolderMCPAlias, Enabled: true,
			DefaultSideEffect: SideEffectRead, AllowedTools: anchorTools, Config: map[string]any{"roots": []string{anchor}}}}
		ws.AgentInstances = []AgentInstance{
			{ID: "inst-1", Name: "Manager", NodeID: "node-1", EntryPoint: true},
			{ID: "inst-2", Name: "Reader", NodeID: "node-2"},
		}
		plan := PlanToolboxMigration(ws, nil, nil)
		if err := ApplyToolboxMigrationPlan(ws, plan, "test"); err != nil {
			t.Fatal(err)
		}
		// Someone chose the Reader's tools.
		assignment, _ := ws.GetToolboxAssignment("inst-2")
		edited, err := ws.SaveToolboxVersion(assignment.ToolboxID, nil, []ToolboxMCPRef{{BindingID: "anchor", AllowedTools: []string{"list_directory"}}}, ToolboxProvenanceUser, "person")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := ws.SetToolboxAssignment(AgentToolboxAssignment{AgentInstanceID: "inst-2", ToolboxID: edited.ID, ToolboxVersion: edited.Version, Provenance: ToolboxProvenanceUser}); err != nil {
			t.Fatal(err)
		}
	})
	if preview := f.current().PreviewLinkedFolder(); preview.Access != LinkedFolderWrite || !preview.Commander {
		t.Fatalf("preview=%+v", preview)
	}
	res := f.link(demos, LinkedFolderWrite)
	if res.status != http.StatusCreated || res.Dir.Access != LinkedFolderWrite {
		t.Fatalf("%d %s", res.status, res.body)
	}
	ws := f.current()
	if len(ws.MCPBindings) != 2 || !reflect.DeepEqual(ws.MCPBindings[0].AllowedTools, anchorTools) {
		t.Fatalf("bindings=%+v", ws.MCPBindings)
	}
	made := ws.MCPBindings[1]
	for _, tool := range append(slices.Clone(workspaceFilesReadTools), workspaceFilesWriteTools...) {
		if !made.ToolAllowed(tool) {
			t.Errorf("the linked folder's connection lacks %s", tool)
		}
	}
	if made.ToolAllowed("delete_file") {
		t.Error("the linked folder's connection can delete")
	}
	if roots, allowed := f.agentRoots(made.ID); !reflect.DeepEqual(roots, []string{demos}) || !slices.Contains(allowed, "write_file") {
		t.Fatalf("manager roots=%v tools=%v", roots, allowed)
	}
	if roots, allowed := f.agentRoots("anchor"); !reflect.DeepEqual(roots, []string{anchor}) || !reflect.DeepEqual(allowed, anchorTools) {
		t.Fatalf("anchor roots=%v tools=%v", roots, allowed)
	}
	if ws.instanceReaches("inst-2", made, "write_file") {
		t.Fatal("an agent whose Toolbox a person chose gained the folder")
	}
	if ws.AgentsCanChangeFolder(anchor) {
		t.Fatal("the anchored folder became writable")
	}

	// FR-66: a read-limited run reads there and cannot write there.
	h := &LLMTaskHandler{workspaceStore: f.store}
	for tool, watch := range map[string]bool{"read_text_file": true, "list_directory": true, "write_file": false, "append_file": false,
		"edit_file": false, "move_file": false, "copy_file": false, "create_directory": false} {
		for policy, allow := range map[AutonomyPolicy]bool{AutonomyWatch: watch, AutonomyPropose: true} {
			if err := h.evaluateMissionGate(missionGateTask("ws-1", policy), tool); (err == nil) != allow {
				t.Errorf("%s under %s: %v", tool, policy, err)
			}
		}
	}

	// The connection made for the link goes with it, and the agents still run.
	f.unlink(res.Dir.ID)
	if bindings := f.current().MCPBindings; len(bindings) != 1 || bindings[0].ID != "anchor" {
		t.Fatalf("after unlink: %+v", bindings)
	}
	if roots, _ := f.agentRoots("anchor"); !reflect.DeepEqual(roots, []string{anchor}) {
		t.Fatalf("after unlink the manager reaches %v", roots)
	}
	if _, err := f.registry.GetServer(RuntimeMCPServerName("ws-1", "filesystem", made.ID)); err == nil {
		t.Fatal("the linked folder's server is still registered")
	}
}

// A folder that cannot be reached leaves its agents runnable when it was the
// only folder on its connection.
func TestLinkedFolderWrite_AnchoredFolderAwayStillRuns(t *testing.T) {
	f := newLinkFixture(t)
	anchor, demos := realDir(t, f.outside, "Inbox"), realDir(t, f.outside, "Demos")
	f.update(func(ws *Workspace) {
		ws.SharedData = map[string]any{AnchorDirectoryReferenceIDKey: "anchor"}
		ws.DirectoryReferences = []DirectoryReference{{ID: "anchor", WorkspaceID: ws.ID, Name: "Inbox", Path: anchor}}
		ws.MCPBindings = []MCPBinding{{ID: "anchor", ServerName: "filesystem", Alias: AnchorFolderMCPAlias, Enabled: true,
			AllowedTools: []string{"list_directory"}, Config: map[string]any{"roots": []string{anchor}}}}
	})
	f.link(demos, LinkedFolderWrite)
	if err := os.RemoveAll(demos); err != nil {
		t.Fatal(err)
	}
	if roots, _ := f.agentRoots("anchor"); !reflect.DeepEqual(roots, []string{anchor}) {
		t.Fatalf("roots=%v", roots)
	}
}

// A workspace with no file connection of its own already hands every linked
// folder to its agents. A new writable link does not rely on that, and does not
// change what the folders linked earlier allow.
func TestLinkedFolderWrite_WithoutAFileConnection(t *testing.T) {
	f := newLinkFixture(t)
	old, demos := realDir(t, f.outside, "Old"), realDir(t, f.outside, "Demos")
	f.update(func(ws *Workspace) {
		ws.MCPBindings = nil
		ws.DirectoryReferences = append(ws.DirectoryReferences, DirectoryReference{ID: "old", WorkspaceID: ws.ID, Name: "Old", Path: old})
	})
	before, allowed := f.agentRoots(synthesizedFilesystemBindingID)
	if len(before) != 2 || allowed != nil || !f.current().AgentsCanChangeFolder(old) {
		t.Fatalf("fixture: roots=%v tools=%v", before, allowed)
	}
	res := f.link(demos, LinkedFolderWrite)
	if res.status != http.StatusCreated || res.Dir.Access != LinkedFolderWrite {
		t.Fatalf("%d %s", res.status, res.body)
	}
	ws := f.current()
	if len(ws.MCPBindings) != 1 {
		t.Fatalf("bindings=%+v", ws.MCPBindings)
	}
	want := append(slices.Clone(before), demos)
	slices.Sort(want)
	roots, allowed := f.agentRoots(ws.MCPBindings[0].ID)
	if !reflect.DeepEqual(roots, want) || allowed != nil {
		t.Fatalf("roots=%v want %v tools=%v", roots, want, allowed)
	}
	// Unlinking an earlier folder still ends what its agents could do there.
	f.unlink("old")
	if f.current().AgentsCanChangeFolder(old) {
		t.Fatal("an unlinked folder is still writable")
	}
}

// NarrowLinkedFolders is what Filing and an anchor relink call when a folder
// becomes theirs.
func TestNarrowLinkedFolders(t *testing.T) {
	f := newLinkFixture(t)
	demos, other := realDir(t, f.outside, "Inbox", "Demos"), realDir(t, f.outside, "Other")
	f.link(demos, LinkedFolderWrite)
	f.link(other, LinkedFolderWrite)
	f.update(func(ws *Workspace) {
		if names := ws.NarrowLinkedFolders(filepath.Join(f.outside, "Inbox")); !reflect.DeepEqual(names, []string{"Demos"}) {
			t.Fatalf("narrowed %v", names)
		}
	})
	if roots, _ := f.agentRoots("files"); !reflect.DeepEqual(roots, []string{f.own, other}) {
		t.Fatalf("roots=%v", roots)
	}
	if len(f.current().DirectoryReferences) != 3 {
		t.Fatal("narrowing removed a link")
	}
}

// A grant is this machine's: it never travels with the workspace.
func TestLinkedFolderWrite_IsNotPortable(t *testing.T) {
	f := newLinkFixture(t)
	demos := realDir(t, f.outside, "Demos")
	f.link(demos, LinkedFolderWrite)
	portable, _, err := splitWorkspaceLocalConfig(f.current())
	if err != nil {
		t.Fatal(err)
	}
	for _, b := range portable.MCPBindings {
		if len(linkedFolderGrants(b)) != 0 || len(b.Config) != 0 {
			t.Fatalf("portable binding carries access: %+v", b)
		}
	}
}

// The page is told, for each linked folder, what agents can do and whether it
// is there, and what a new link would allow.
func TestLinkedFolderWrite_IsReported(t *testing.T) {
	f := newLinkFixture(t)
	demos, ref := realDir(t, f.outside, "Demos"), realDir(t, f.outside, "Ref")
	f.link(demos, LinkedFolderWrite)
	f.link(ref, "")
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.SetPathValue("workspaceID", "ws-1")
	rec := httptest.NewRecorder()
	f.handler.ListDirectories(rec, req)
	var list struct {
		Directories []directoryView     `json:"directories"`
		LinkAccess  LinkedFolderPreview `json:"link_access"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	got := map[string]LinkedFolderView{}
	for _, dir := range list.Directories {
		got[dir.Name] = dir.LinkedFolderView
	}
	want := map[string]LinkedFolderView{
		"studio": {Access: LinkedFolderWrite, Internal: true},
		"Demos":  {Access: LinkedFolderWrite},
		"Ref":    {Access: LinkedFolderRead},
	}
	if !reflect.DeepEqual(got, want) || !list.LinkAccess.Commander {
		t.Fatalf("directories=%+v link_access=%+v", got, list.LinkAccess)
	}

	rec = httptest.NewRecorder()
	f.handler.GetFilesLayout(rec, req)
	var layout struct {
		Folders []filesLink `json:"folders"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &layout); err != nil {
		t.Fatal(err)
	}
	access := map[string]string{}
	for _, folder := range layout.Folders {
		access[folder.Name] = folder.Access
	}
	if !reflect.DeepEqual(access, map[string]string{"Demos": LinkedFolderWrite, "Ref": LinkedFolderRead}) || strings.Contains(rec.Body.String(), f.outside) {
		t.Fatalf("layout=%s", rec.Body)
	}

	// The agent is told too, and told which tools to use.
	if ws := f.current(); !ws.HasLinkedFolderWrite(ws.DirectoryReferences[1].ID) || ws.HasLinkedFolderWrite(ws.DirectoryReferences[2].ID) {
		t.Fatal("HasLinkedFolderWrite does not follow the grants")
	}
	prompt := buildSnapshotForTest(t, f)
	if strings.Count(prompt, `access="write"`) != 2 || !strings.Contains(prompt, LinkedFolderPromptGuide) {
		t.Fatalf("prompt=%s", prompt)
	}
}

func buildSnapshotForTest(t *testing.T, f *linkFixture) string {
	t.Helper()
	h := &LLMTaskHandler{workspaceStore: f.store}
	return h.buildTaskWorkspaceSnapshot(t.Context(), Task{WorkspaceID: "ws-1", To: "Manager"})
}

func TestBaseGuideReusesFolderAndReportsInheritedAccess(t *testing.T) {
	f := newLinkFixture(t)
	parent := realDir(t, f.outside, "Renovation")
	grant := f.link(parent, LinkedFolderWrite)
	if grant.Dir.Access != LinkedFolderWrite {
		t.Fatal("missing parent grant")
	}
	child := realDir(t, parent, "Contracts")
	other := realDir(t, f.outside, "Design")
	for path, want := range map[string]string{parent: LinkedFolderWrite, child: LinkedFolderWrite, other: LinkedFolderRead} {
		id := ""
		for range 2 {
			token, err := f.selections.IssueFor(path, "ws-1")
			if err != nil {
				t.Fatal(err)
			}
			body, _ := json.Marshal(map[string]any{"selection_token": token, "reuse_existing": true})
			out := createDirectory(t, f.handler, "ws-1", string(body))
			var data struct {
				Directory directoryView `json:"directory"`
				Reused    bool          `json:"reused"`
			}
			already := id != "" || path == parent
			if err := json.Unmarshal(out.Body.Bytes(), &data); err != nil || data.Reused != already || data.Directory.Access != want || data.Directory.ID == "" || (id != "" && id != data.Directory.ID) {
				t.Fatalf("unexpected link for %s: %d %s", path, out.Code, out.Body)
			}
			id = data.Directory.ID
			if path != parent && f.current().hasLinkedFolderGrant(id) {
				t.Fatal("a selection granted write access")
			}
		}
	}
	if refs := f.current().DirectoryReferences; len(refs) != 4 {
		t.Fatalf("unexpected links: %v", refs)
	}
}
