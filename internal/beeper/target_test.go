package beeper

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const everyday = "/Users/dana"

// everydayOri is an Ori a person started with nothing special in its
// environment; change describes how another server differs from it.
func everydayOri(change func(env *environment, vars map[string]string)) environment {
	vars := map[string]string{"ORI_DATA_DIR": everyday + "/Library/Application Support/OriAgent"}
	env := environment{accountHome: everyday, home: everyday, tempDirs: []string{"/var/folders/xy/T", "/tmp"}}
	if change != nil {
		change(&env, vars)
	}
	env.getenv = func(name string) string { return vars[name] }
	return env
}

func TestResolve_EverydayOriHasOneAddress(t *testing.T) {
	cases := map[string]func(*environment, map[string]string){
		"nothing special": nil,
		"no data dir set": func(_ *environment, vars map[string]string) { delete(vars, "ORI_DATA_DIR") },
		// A stray line in a .env file must not send a real person's token to
		// whatever listens there.
		"a stand-in named":      func(_ *environment, vars map[string]string) { vars[EnvStandInPort] = "18373" },
		"a data dir of its own": func(_ *environment, vars map[string]string) { vars["ORI_DATA_DIR"] = everyday + "/ori-data" },
		"opening switched on":   func(_ *environment, vars map[string]string) { vars["ORI_NO_DESKTOP_OPEN"] = "0" },
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			got := resolve(everydayOri(change))
			if !got.Desktop() || got.Address() != "http://127.0.0.1:23373" {
				t.Fatalf("address = %q, want Beeper Desktop", got.Address())
			}
		})
	}
}

func TestResolve_IsolatedServersNeverGetBeeperDesktop(t *testing.T) {
	isolatedBy := map[string]func(*environment, map[string]string){
		"a Go test":                     func(env *environment, _ map[string]string) { env.inTest = true },
		"wt demo":                       func(_ *environment, vars map[string]string) { vars["ORI_NO_DESKTOP_OPEN"] = "1" },
		"a sandbox HOME":                func(env *environment, _ map[string]string) { env.home = "/var/folders/xy/T/ori-demo.1" },
		"demo-server.sh native picker":  func(env *environment, v map[string]string) { env.home = "/tmp/x"; v["ORI_NO_DESKTOP_OPEN"] = "0" },
		"an unreadable account home":    func(env *environment, _ map[string]string) { env.accountHome = "" },
		"no HOME":                       func(env *environment, _ map[string]string) { env.home = "" },
		"a branch server":               func(_ *environment, vars map[string]string) { vars["ORI_DATA_DIR"] = everyday + "/Test/.ori-data" },
		"the built server under a test": func(_ *environment, vars map[string]string) { vars["ORI_DATA_DIR"] = "/var/folders/xy/T/TestX/001" },
	}
	ports := map[string]string{
		"":                    "",
		"18373":               "http://127.0.0.1:18373",
		" 18373 ":             "http://127.0.0.1:18373",
		"23373":               "",
		"023373":              "",
		"0":                   "",
		"-1":                  "",
		"70000":               "",
		"example.com:80":      "",
		"127.0.0.1:18373":     "",
		"http://10.0.0.5:801": "",
	}
	for name, change := range isolatedBy {
		for port, want := range ports {
			t.Run(name+"/"+port, func(t *testing.T) {
				got := resolve(everydayOri(func(env *environment, vars map[string]string) {
					change(env, vars)
					vars[EnvStandInPort] = port
				}))
				if got.Desktop() || got.Address() != want {
					t.Fatalf("address = %q, want %q", got.Address(), want)
				}
			})
		}
	}
}

func TestResolve_ThisTestIsIsolated(t *testing.T) {
	t.Setenv(EnvStandInPort, "")
	if got := Resolve(); got != (Target{}) {
		t.Fatalf("a Go test may look at %q", got.Address())
	}
	if accountHome() == "" {
		t.Fatal("the account's home could not be read, so every server would count as isolated")
	}
}

// The branch server is recognised by the name of its data dir, and the sandbox
// scripts by the HOME or the switch they set. Renaming either would quietly
// give such a server the real Beeper.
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
