package authdiscovery

import (
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// recordSecurity puts a stand-in security first on PATH. It saves its
// arguments and its standard input, prints reply and exits with status.
func recordSecurity(t *testing.T, reply string, status int) (args, stdin string) {
	t.Helper()
	dir := t.TempDir()
	args, stdin = filepath.Join(dir, "args"), filepath.Join(dir, "stdin")
	script := fmt.Sprintf("#!/bin/sh\nprintf '%%s\\n' \"$@\" >>'%s'\ncat >>'%s'\nprintf '%%s' '%s'\nexit %d\n", args, stdin, reply, status)
	if err := os.WriteFile(filepath.Join(dir, "security"), []byte(script), 0o750); err != nil { // #nosec G306 -- a test stand-in has to be executable
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("CODEX_HOME", t.TempDir())
	return args, stdin
}

func TestCodexKeychainWriteKeepsTheSignInOffTheCommandLine(t *testing.T) {
	args, stdin := recordSecurity(t, "", 0)
	payload := `{"tokens":{"access_token":"made-up-access","refresh_token":"made-up-refresh"}}`
	if err := writeCodexCredsToKeychain(getCodexHome(), []byte(payload)); err != nil {
		t.Fatal(err)
	}
	gotArgs, err := os.ReadFile(args)
	if err != nil {
		t.Fatal(err)
	}
	if string(gotArgs) != "-i\n" {
		t.Fatalf("security arguments = %q, want only -i", gotArgs)
	}
	line, err := os.ReadFile(stdin)
	if err != nil {
		t.Fatal(err)
	}
	want := fmt.Sprintf("add-generic-password -U -s \"Codex Auth\" -a \"%s\" -X %x\n", computeCodexKeychainAccount(getCodexHome()), payload)
	if string(line) != want {
		t.Fatalf("security input = %q, want %q", line, want)
	}
}

func TestCodexKeychainWriteErrorDoesNotRepeatTheSignIn(t *testing.T) {
	payload := `{"tokens":{"access_token":"made-up-access"}}`
	encoded := hex.EncodeToString([]byte(payload))
	recordSecurity(t, "unknown command "+encoded[10:], 1)
	err := writeCodexCredsToKeychain(getCodexHome(), []byte(payload))
	if err == nil || strings.Contains(err.Error(), encoded[10:30]) {
		t.Fatalf("error = %v, want one without the sign-in", err)
	}
}

func expiredJWT(padding int) string {
	claims := fmt.Sprintf(`{"exp":%d,"pad":"%s"}`, time.Now().Add(-time.Hour).Unix(), strings.Repeat("p", padding))
	return "e30." + base64.RawURLEncoding.EncodeToString([]byte(claims)) + ".sig"
}

// A refresh spends the stored refresh token, so one that could not be saved
// afterwards must not be made.
func TestCodexRefreshIsSkippedWhenItCouldNotBeSaved(t *testing.T) {
	long := &CodexTokens{AccessToken: expiredJWT(2000), IDToken: expiredJWT(1000), RefreshToken: "made-up-refresh"}
	short := &CodexTokens{AccessToken: expiredJWT(10), RefreshToken: "made-up-refresh"}
	t.Setenv("CODEX_HOME", t.TempDir())
	if CodexRefreshCanBeSaved(CodexSourceKeychain, long) {
		t.Fatal("a Keychain sign-in too long to write back may be refreshed")
	}
	if !CodexRefreshCanBeSaved(CodexSourceKeychain, short) {
		t.Fatal("a Keychain sign-in that fits may not be refreshed")
	}
	if !CodexRefreshCanBeSaved(CodexSourceFile, long) {
		t.Fatal("a sign-in kept in a file may not be refreshed")
	}
}
