package main

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/isolation"
	"github.com/johnjallday/ori-agent/internal/maccontacts"
)

// The helper's second guard. The address book here is a marker: nothing in this
// test opens a real one, and the built program is never started.
func TestStoreFor(t *testing.T) {
	const everyday = "/Users/dana"
	reached := maccontacts.UnsupportedStore{Reason: "reached"}
	for name, c := range map[string]struct {
		change func(env *isolation.Environment, vars map[string]string)
		own    bool
	}{
		"a person's own Ori": {func(*isolation.Environment, map[string]string) {}, true},
		"wt demo":            {func(_ *isolation.Environment, vars map[string]string) { vars["ORI_NO_DESKTOP_OPEN"] = "1" }, false},
		"a sandbox HOME":     {func(env *isolation.Environment, _ map[string]string) { env.Home = "/tmp/sandbox" }, false},
		"a branch server": {func(_ *isolation.Environment, vars map[string]string) {
			vars["ORI_DATA_DIR"] = everyday + "/Test/.ori-data"
		}, false},
		"a Go test": {func(env *isolation.Environment, _ map[string]string) { env.InTest = true }, false},
	} {
		vars := map[string]string{"ORI_BEEPER_STANDIN_PORT": "18373", maccontacts.EnvStandIn: "/tmp/stand-in"}
		env := isolation.Environment{AccountHome: everyday, Home: everyday, TempDirs: []string{"/tmp"}}
		c.change(&env, vars)
		env.Getenv = func(name string) string { return vars[name] }
		opened := false
		store := storeFor(env, func() maccontacts.Store { opened = true; return reached })
		if opened != c.own {
			t.Errorf("%s: opened an address book: %v", name, opened)
		}
		if got := store.Access(); !c.own && got != (maccontacts.Status{Access: maccontacts.AccessUnsupported, Reason: maccontacts.ReasonSandboxed}) {
			t.Errorf("%s: %+v", name, got)
		}
	}
}
