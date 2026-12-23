package mackeychain

import (
	"context"
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestAddCommandIsOneLineWithoutTheValueInTheClear(t *testing.T) {
	const value = "made-up \"key\" with 'quotes', \\ and\na second line -T /bin/sh"
	line, err := AddCommand("ori-agent", "default:openai_api_key", value)
	if err != nil {
		t.Fatal(err)
	}
	want := `add-generic-password -U -s "ori-agent" -a "default:openai_api_key" -X ` + hex.EncodeToString([]byte(value)) + "\n"
	if line != want {
		t.Fatalf("line = %q, want %q", line, want)
	}
}

func TestAddCommandRefusesWhatWouldSpillIntoASecondCommand(t *testing.T) {
	if _, err := AddCommand("ori-agent", "a", strings.Repeat("x", maxLine/2)); !errors.Is(err, ErrValueTooLong) {
		t.Fatalf("long value error = %v, want ErrValueTooLong", err)
	}
	for _, name := range []string{"", "a\"b", "a\nb", "a\\b"} {
		if _, err := AddCommand("ori-agent", name, "value"); err == nil {
			t.Fatalf("account %q was accepted", name)
		}
	}
}

func TestSafeOutputNeverRepeatsTheValue(t *testing.T) {
	const value = "made-up-key-0123456789"
	encoded := hex.EncodeToString([]byte(value))
	for _, output := range []string{"bad " + value, "unknown command " + encoded, "unknown command " + strings.ToUpper(encoded[9:])} {
		if got := SafeOutput(output, value); got != "" {
			t.Fatalf("SafeOutput(%q) = %q, want nothing", output, got)
		}
	}
	if got := SafeOutput(" User interaction is not allowed.\n", value); got != "User interaction is not allowed." {
		t.Fatalf("harmless output = %q", got)
	}
	if got := SafeOutput("returned 1", "k"); got != "returned 1" {
		t.Fatalf("short value: %q", got)
	}
}

// The line has to mean to the real security(1) what it means here, up to the
// longest line it is allowed to be. Uses a keychain file of its own, named in
// every call, and never the default one.
func TestAddCommandWithTheRealTool(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("needs macOS")
	}
	keychain := filepath.Join(t.TempDir(), "check.keychain-db")
	security := func(stdin string, args ...string) string {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "/usr/bin/security", args...)
		cmd.Stdin = strings.NewReader(stdin)
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("security %s: %v: %s", args[0], err, output)
		}
		return strings.TrimSuffix(string(output), "\n")
	}
	security("", "create-keychain", "-p", "check", keychain)
	t.Cleanup(func() { _ = exec.Command("/usr/bin/security", "delete-keychain", keychain).Run() })
	security("", "set-keychain-settings", keychain)
	security("", "unlock-keychain", "-p", "check", keychain)
	if _, err := os.Stat(keychain); err != nil {
		t.Fatal(err)
	}

	empty, err := addCommand("Codex Auth", "cli|0123456789abcdef", "", keychain)
	if err != nil {
		t.Fatal(err)
	}
	longest := strings.Repeat("v", (maxLine-len(empty))/2)
	for name, value := range map[string]string{
		"replaced later": "first",
		"quotes":         `{"tokens":{"access_token":"a 'b' \\ $HOME"}}`,
		"longest":        longest,
	} {
		line, err := addCommand("Codex Auth", "cli|0123456789abcdef", value, keychain)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if output := security(line, "-i"); output != "" {
			t.Fatalf("%s: security printed %d bytes", name, len(output))
		}
		if got := security("", "find-generic-password", "-s", "Codex Auth", "-a", "cli|0123456789abcdef", "-w", keychain); got != value {
			t.Fatalf("%s: read back %d bytes, want %d", name, len(got), len(value))
		}
	}
	// Callers judge a write by the exit status of `security -i`, so a command
	// that fails inside it has to show there. Without -U the entry above is a
	// duplicate. (Never test this with a missing keychain file: security then
	// writes to the default one and reports success.)
	line, err := addCommand("Codex Auth", "cli|0123456789abcdef", "refused", keychain)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/security", "-i")
	cmd.Stdin = strings.NewReader(strings.Replace(line, " -U", "", 1))
	output, err := cmd.CombinedOutput()
	if err == nil || !strings.Contains(string(output), "already exists") {
		t.Fatalf("a failed write: error %v, output %q; want a non-zero exit for a duplicate", err, output)
	}

	if _, err := addCommand("Codex Auth", "cli|0123456789abcdef", longest+"v", keychain); !errors.Is(err, ErrValueTooLong) {
		t.Fatalf("one byte more: %v, want ErrValueTooLong", err)
	}
}
