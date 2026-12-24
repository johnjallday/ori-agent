package authdiscovery

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// fakeSecurity puts an invented `security` first on PATH, in an empty HOME, and
// returns the file it adds a line to on every call.
func fakeSecurity(t *testing.T, script string) (home, calls string) {
	t.Helper()
	if runtime.GOOS != "darwin" {
		t.Skip("the Keychain is read on macOS only")
	}
	home, bin := t.TempDir(), t.TempDir()
	calls = filepath.Join(bin, "calls")
	body := "#!/bin/sh\necho \"$@\" >> '" + calls + "'\n" + script + "\n"
	// #nosec G306 -- a stand-in for a system tool has to be executable.
	if err := os.WriteFile(filepath.Join(bin, "security"), []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("HOME", home)
	for _, key := range []string{"CODEX_HOME", "CLAUDE_CONFIG_DIR", "ORI_CLAUDE_CREDENTIALS_DIR"} {
		t.Setenv(key, "")
	}
	return home, calls
}

// macOS may ask the person each time a Keychain entry is read, so the start
// reads the Codex one once for both of its uses.
func TestStartAsksForTheCodexKeychainEntryOnce(t *testing.T) {
	_, calls := fakeSecurity(t, `echo '{"auth_mode":"chatgpt","tokens":{"access_token":"invented"}}'`)
	creds, source, status, err := DiscoverCodexAtStart()
	if err != nil || source != CodexSourceKeychain || creds.AccessToken != "invented" {
		t.Fatalf("source %q, err %v", source, err)
	}
	login, err := status(context.Background())
	if err != nil || !login.SignedIn || login.APIKey {
		t.Fatalf("status %+v, err %v", login, err)
	}
	data, err := os.ReadFile(calls)
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(string(data), "\n"); n != 1 {
		t.Fatalf("the Keychain was asked %d times", n)
	}
}

func TestARefusedCodexKeychainEntryIsNotReadAgainAtStart(t *testing.T) {
	_, calls := fakeSecurity(t, "exit 128")
	_, _, status, err := DiscoverCodexAtStart()
	if err == nil {
		t.Fatal("found a sign-in nobody let it read")
	}
	if _, err := status(context.Background()); err == nil {
		t.Fatal("a refused read was called signed out")
	}
	data, _ := os.ReadFile(calls)
	if n := strings.Count(string(data), "\n"); n != 1 {
		t.Fatalf("the Keychain was asked %d times", n)
	}
}

// A person needs longer than a second to answer macOS.
func TestReadClaudeLoginWaitsAsLongAsItsCaller(t *testing.T) {
	fakeSecurity(t, `sleep 1.3; echo '{"claudeAiOauth":{"accessToken":"invented"}}'`)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if login, err := ReadClaudeLogin(ctx); err != nil || login.AccessToken != "invented" {
		t.Fatalf("err %v", err)
	}
	if _, err := DiscoverClaudeOauthContext(ctx); err == nil {
		t.Fatal("the usage card waited longer than its second")
	}
}

func TestClaudeHasAPIKeyLogin(t *testing.T) {
	home, calls := fakeSecurity(t, "exit 44")
	ctx := context.Background()
	if ClaudeHasAPIKeyLogin(ctx) {
		t.Fatal("found a key where there is none")
	}
	config := filepath.Join(home, ".claude.json")
	for body, want := range map[string]bool{
		`{"primaryApiKey":"invented"}`: true, `{"primaryApiKey":""}`: false, `{"other":1}`: false, `broken`: false,
	} {
		if err := os.WriteFile(config, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := ClaudeHasAPIKeyLogin(ctx); got != want {
			t.Fatalf("%s: %v", body, got)
		}
	}
	data, _ := os.ReadFile(calls)
	if strings.Contains(string(data), "-w") {
		t.Fatal("the key itself was read from the Keychain")
	}
	fakeSecurity(t, "exit 0")
	if !ClaudeHasAPIKeyLogin(ctx) {
		t.Fatal("missed the Keychain entry")
	}
}
