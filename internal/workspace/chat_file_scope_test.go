package workspace

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestChatManagedFileWriteRequiresEveryRealLocationInside(t *testing.T) {
	root := t.TempDir()
	own := filepath.Join(root, "own")
	linked := filepath.Join(root, "linked")
	for _, p := range []string{own, linked} {
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
	}
	for name, target := range map[string]string{"shortcut": linked, "dangling": filepath.Join(linked, "absent")} {
		if err := os.Symlink(target, filepath.Join(own, name)); err != nil {
			t.Fatal(err)
		}
	}
	b := MCPBinding{ID: "b", ServerName: "filesystem", Alias: WorkspaceFilesBindingAlias, ManagedFiles: true}
	ws := &Workspace{}
	test := func(tool string, values map[string]string, want bool) {
		t.Helper()
		args, _ := json.Marshal(values)
		got, _ := ws.ChatFileWriteScope(b, own, tool, string(args))
		if got != want {
			t.Fatalf("%s %s direct=%v want %v", tool, args, got, want)
		}
	}
	local := filepath.Join(own, "draft")
	other := filepath.Join(linked, "verse")
	for _, p := range []string{local, filepath.Join(own, "new", "chapter")} {
		test("write_file", map[string]string{"path": p}, true)
	}
	for _, p := range []string{other, "relative", filepath.Join(own, "shortcut", "verse"), filepath.Join(own, "dangling", "verse"), own + "-other"} {
		test("write_file", map[string]string{"path": p}, false)
	}
	test("move_file", map[string]string{"source": local, "destination": other}, false)
	test("move_file", map[string]string{"destination": local, "source": other}, false)
	test("move_file", map[string]string{"destination": local}, false)
	test("move_file", map[string]string{"source": local, "destination": local + "2"}, true)
	test("write_file", map[string]string{"path": local, "target": other}, false)
	test("unknown", map[string]string{"path": local}, false)
	b.ManagedFiles = false
	test("write_file", map[string]string{"path": local}, false)
}
