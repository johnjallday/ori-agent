package isolation

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCurrent_ThisTestIsIsolated(t *testing.T) {
	if !Current().Isolated() {
		t.Fatal("a Go test counts as a person's own Ori")
	}
	if Current().AccountHome == "" {
		t.Fatal("the account's home could not be read, so every server would count as isolated")
	}
}

// The branch server is recognised by the name of its data dir, and the sandbox
// scripts by the HOME or the switch they set. Renaming either would quietly
// give such a server the real Beeper and the real address book.
func TestSandboxScriptsStillCarryTheirSigns(t *testing.T) {
	scripts := filepath.Join("..", "..", "scripts")
	branch, err := os.ReadFile(filepath.Join(scripts, "branch-server.sh")) // #nosec G304 -- a fixed path in this repository
	if err != nil {
		t.Fatal(err)
	}
	starts := 0
	for line := range strings.SplitSeq(string(branch), "\n") {
		if !strings.Contains(line, "exec env ORI_DATA_DIR=") {
			continue
		}
		starts++
		if !strings.Contains(line, `ORI_DATA_DIR="$root/`+branchDataDirName+`"`) {
			t.Errorf("branch-server.sh starts a server in another data dir: %s", strings.TrimSpace(line))
		}
	}
	if starts == 0 {
		t.Error("branch-server.sh no longer starts a server the way this test reads")
	}
	// Its Mac app mode hands the same folder over in another way.
	if !strings.Contains(string(branch), `--env "ORI_DATA_DIR=$data"`) || !strings.Contains(string(branch), "\tdata=\"$root/"+branchDataDirName+"\"\n") {
		t.Error("branch-server.sh no longer gives its Mac app the data dir this test reads")
	}
	for _, name := range []string{"demo-server.sh", "e2e-fresh.sh", "reaper-demo.sh", "smoke.sh"} {
		script, err := os.ReadFile(filepath.Join(scripts, name)) // #nosec G304 -- fixed names in this repository
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(script), "HOME=") {
			t.Errorf("%s no longer gives its server a HOME of its own", name)
		}
	}
}
