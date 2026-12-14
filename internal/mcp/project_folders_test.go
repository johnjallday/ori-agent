package mcp

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The filesystem server reads anywhere inside its roots. A project folder in
// one (a song's work folder that holds its project) is named, never listed or
// read inside (side-by-side-songs 12).
func TestProjectFolders_FilesystemCallsNeverReachInsideOne(t *testing.T) {
	for _, call := range []struct {
		tool string
		args map[string]any
		ok   bool
	}{
		{"list_directory", map[string]any{"path": "/m/Night Drive"}, true},
		{"list_directory", map[string]any{"path": "/m/Night Drive/Night Drive.logicx"}, false},
		{"directory_tree", map[string]any{"path": "/m/Night Drive/Night Drive.logicx"}, false},
		{"read_text_file", map[string]any{"path": "/m/Night Drive/Night Drive.logicx/Alternatives/x"}, false},
		{"read_multiple_files", map[string]any{"paths": []any{"/m/a.txt", "/m/N.logicx/x"}}, false},
		{"get_file_info", map[string]any{"path": "/m/Night Drive/Night Drive.logicx"}, true},
		{"move_file", map[string]any{"source": "/m/A/N.logicx", "destination": "/m/B/N.logicx"}, true},
		{"move_file", map[string]any{"source": "/m/A/N.logicx/x", "destination": "/m/B/x"}, false},
		{"search_files", map[string]any{"path": "/m", "pattern": "x"}, true},
	} {
		err := refuseInsideProjectFolder(call.tool, call.args)
		if (err == nil) != call.ok || (err != nil && !errors.Is(err, ErrInsideProjectFolder)) {
			t.Errorf("%s %v: err=%v, want ok=%v", call.tool, call.args, err, call.ok)
		}
	}
}

func TestProjectFolders_ALinkToAProjectFolderIsRefusedAndAnyFilesystemServerIsGuarded(t *testing.T) {
	base := t.TempDir()
	project := filepath.Join(base, "Night Drive.logicx")
	if err := os.MkdirAll(filepath.Join(project, "Alternatives"), 0o750); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(base, "Glass")
	if err := os.Symlink(project, link); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{link, filepath.Join(link, "Alternatives")} {
		if err := refuseInsideProjectFolder("list_directory", map[string]any{"path": path}); !errors.Is(err, ErrInsideProjectFolder) {
			t.Fatalf("a link into a project folder was allowed: %s %v", path, err)
		}
	}
	if !filesystemServer(ServerConfig{Command: "npx", Args: []string{"-y", "@modelcontextprotocol/server-filesystem@2025.1.0", base}}) {
		t.Fatal("a pinned filesystem server is not guarded")
	}
	if filesystemServer(ServerConfig{Command: "npx", Args: []string{"-y", "some-other-server"}}) {
		t.Fatal("another server is guarded")
	}
}

func TestProjectFolders_RecursiveAnswersArePruned(t *testing.T) {
	found, err := pruneProjectFolders("search_files", "/m/Song/notes.txt\n/m/Song/N.logicx\n/m/Song/N.logicx/Alternatives/secret.txt")
	if err != nil || strings.Contains(found, "secret") || !strings.Contains(found, "N.logicx") || !strings.Contains(found, "notes.txt") {
		t.Fatalf("search: %q %v", found, err)
	}
	tree, err := pruneProjectFolders("directory_tree", `[{"name":"N.logicx","type":"directory","children":[{"name":"secret.txt","type":"file"}]},{"name":"notes.txt","type":"file"}]`)
	if err != nil || strings.Contains(tree, "secret") || !strings.Contains(tree, "N.logicx") || !strings.Contains(tree, "notes.txt") {
		t.Fatalf("tree: %q %v", tree, err)
	}
	if _, err := pruneProjectFolders("directory_tree", "not json, but N.logicx/secret.txt"); !errors.Is(err, ErrInsideProjectFolder) {
		t.Fatalf("an unreadable tree naming a project folder: %v", err)
	}
}
