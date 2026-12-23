package mcp

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

func TestIsBuiltinCommand(t *testing.T) {
	for cmd, want := range map[string]bool{
		"ori:mac-calendars":   true,
		" ori:mac-calendars ": true,
		"npx":                 false,
		"/usr/bin/ori":        false,
		"C:\\ori.exe":         false,
		"":                    false,
	} {
		if got := IsBuiltinCommand(cmd); got != want {
			t.Errorf("IsBuiltinCommand(%q) = %v, want %v", cmd, got, want)
		}
	}
}

// A built-in command is resolved each time its server starts, never when it
// is added, so the path comes from where the program is at that moment.
func TestRegistry_ResolvesABuiltinCommandEachTimeItStarts(t *testing.T) {
	reg := NewRegistry()
	missing := filepath.Join(t.TempDir(), "moved-away", "ori-calendar-helper")
	var resolved int
	reg.SetBuiltinCommand("ori:mac-calendars", func() (string, []string, error) {
		resolved++
		return missing, nil, nil
	})
	if err := reg.AddServer(ServerConfig{Name: "mac-calendars", Transport: TransportStdio, Command: "ori:mac-calendars", Args: []string{"mcp"}}); err != nil {
		t.Fatal(err)
	}
	if resolved != 0 {
		t.Fatal("the command was resolved when the server was added; it must wait until it starts")
	}
	for i := 1; i <= 2; i++ {
		err := reg.StartServer("mac-calendars")
		if err == nil || !strings.Contains(err.Error(), missing) {
			t.Fatalf("start %d: err=%v, want the resolved path in the error", i, err)
		}
		if resolved != i {
			t.Fatalf("start %d resolved %d times", i, resolved)
		}
	}
	if status, _ := reg.GetServerStatus("mac-calendars"); status != StatusError {
		t.Fatalf("status = %s, want error", status)
	}
}

func TestRegistry_BuiltinCommandThatCannotBeFoundDoesNotStart(t *testing.T) {
	reg := NewRegistry()
	reg.SetBuiltinCommand("ori:mac-calendars", func() (string, []string, error) {
		return "", nil, errors.New("sandboxed")
	})
	_ = reg.AddServer(ServerConfig{Name: "a", Command: "ori:mac-calendars"})
	_ = reg.AddServer(ServerConfig{Name: "b", Command: "ori:something-else"})

	if err := reg.StartServer("a"); err == nil || !strings.Contains(err.Error(), "not available here: sandboxed") {
		t.Fatalf("unresolvable: err=%v", err)
	}
	if err := reg.StartServer("b"); err == nil || !strings.Contains(err.Error(), "does not provide") {
		t.Fatalf("unregistered: err=%v", err)
	}
	if err := NewServer(ServerConfig{Name: "c", Command: "ori:mac-calendars"}).Start(); err == nil || !strings.Contains(err.Error(), "through the MCP registry") {
		t.Fatalf("outside a registry: err=%v", err)
	}
}
