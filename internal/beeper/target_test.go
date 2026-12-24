package beeper

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/isolation"
)

const everyday = "/Users/dana"

// everydayOri is an Ori a person started with nothing special in its
// environment; change describes how another server differs from it.
func everydayOri(change func(env *isolation.Environment, vars map[string]string)) isolation.Environment {
	vars := map[string]string{"ORI_DATA_DIR": everyday + "/Library/Application Support/OriAgent"}
	env := isolation.Environment{AccountHome: everyday, Home: everyday, TempDirs: []string{"/var/folders/xy/T", "/tmp"}}
	if change != nil {
		change(&env, vars)
	}
	env.Getenv = func(name string) string { return vars[name] }
	return env
}

func TestResolve_EverydayOriHasOneAddress(t *testing.T) {
	cases := map[string]func(*isolation.Environment, map[string]string){
		"nothing special": nil,
		"no data dir set": func(_ *isolation.Environment, vars map[string]string) { delete(vars, "ORI_DATA_DIR") },
		// A stray line in a .env file must not send a real person's token to
		// whatever listens there.
		"a stand-in named":      func(_ *isolation.Environment, vars map[string]string) { vars[EnvStandInPort] = "18373" },
		"a data dir of its own": func(_ *isolation.Environment, vars map[string]string) { vars["ORI_DATA_DIR"] = everyday + "/ori-data" },
		"opening switched on":   func(_ *isolation.Environment, vars map[string]string) { vars["ORI_NO_DESKTOP_OPEN"] = "0" },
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
	isolatedBy := map[string]func(*isolation.Environment, map[string]string){
		"a Go test":      func(env *isolation.Environment, _ map[string]string) { env.InTest = true },
		"wt demo":        func(_ *isolation.Environment, vars map[string]string) { vars["ORI_NO_DESKTOP_OPEN"] = "1" },
		"a sandbox HOME": func(env *isolation.Environment, _ map[string]string) { env.Home = "/var/folders/xy/T/ori-demo.1" },
		"demo-server.sh native picker": func(env *isolation.Environment, v map[string]string) {
			env.Home = "/tmp/x"
			v["ORI_NO_DESKTOP_OPEN"] = "0"
		},
		"an unreadable account home": func(env *isolation.Environment, _ map[string]string) { env.AccountHome = "" },
		"no HOME":                    func(env *isolation.Environment, _ map[string]string) { env.Home = "" },
		"a branch server": func(_ *isolation.Environment, vars map[string]string) {
			vars["ORI_DATA_DIR"] = everyday + "/Test/.ori-data"
		},
		"the built server under a test": func(_ *isolation.Environment, vars map[string]string) {
			vars["ORI_DATA_DIR"] = "/var/folders/xy/T/TestX/001"
		},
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
				got := resolve(everydayOri(func(env *isolation.Environment, vars map[string]string) {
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
}
