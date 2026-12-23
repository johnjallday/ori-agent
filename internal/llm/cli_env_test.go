package llm

import (
	"bytes"
	"context"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// envRecordingCLI writes an executable that saves its own environment next to itself
// and answers "hi", and returns its path and a reader for what it was given.
func envRecordingCLI(t *testing.T) (string, func() map[string]string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake CLI is a shell script")
	}
	path := filepath.Join(t.TempDir(), "fake-cli")
	// #nosec G306 -- a test program has to be executable
	if err := os.WriteFile(path, []byte("#!/bin/sh\n/usr/bin/env > \"$0.env\"\necho hi\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	return path, func() map[string]string {
		t.Helper()
		raw, err := os.ReadFile(path + ".env") // #nosec G304 -- this test's temp folder
		if err != nil {
			t.Fatal(err)
		}
		got := map[string]string{}
		for _, line := range strings.Split(string(raw), "\n") {
			if name, value, ok := strings.Cut(line, "="); ok {
				got[name] = value
			}
		}
		return got
	}
}

func setMadeUpKeys(t *testing.T) {
	t.Helper()
	for _, name := range []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "ORI_VAULT_PASSPHRASE", "ORI_DATA_DIR", "DEMO_SHELL_ONLY"} {
		t.Setenv(name, "made-up-value")
	}
}

func assertNoKeys(t *testing.T, got map[string]string) {
	t.Helper()
	if got["PATH"] == "" {
		t.Error("the CLI was given no PATH")
	}
	for name, value := range got {
		if value == "made-up-value" || strings.HasPrefix(name, "ORI_") {
			t.Errorf("the CLI found %s", name)
		}
	}
}

func TestCodexRunGetsTheShortListAndItsHome(t *testing.T) {
	cli, given := envRecordingCLI(t)
	setMadeUpKeys(t)
	t.Setenv("CODEX_HOME", "/made/up/codex-home")
	t.Setenv("DEMO_TOOL_TOKEN", "from-ori")
	store := newCLIMCPConfigStoreAt(t.TempDir(), t.TempDir())
	provider := &CodexProvider{cliPath: cli, mcpStore: store}
	specs := []MCPServerSpec{{Name: "report", Command: "/bin/true", RequiredEnv: []string{"DEMO_TOOL_TOKEN"}}}
	nat, err := provider.prepareNativeMCP(specs, "ws", t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.runCodexExec(context.Background(), "", "hello", "", nil, nat); err != nil {
		t.Fatal(err)
	}
	got := given()
	assertNoKeys(t, got)
	if got["CODEX_HOME"] != "/made/up/codex-home" {
		t.Errorf("CODEX_HOME = %q", got["CODEX_HOME"])
	}
	// Codex never handed a required variable on to a server it started, so
	// giving it to the CLI would only show it to the model's shell.
	if _, found := got["DEMO_TOOL_TOKEN"]; found {
		t.Error("a server's required variable was given to Codex")
	}
	assertNoValueInFile(t, store.CodexProfilePath("ws"))
}

func TestClaudeCodeRunGetsTheShortListItsFolderAndWhatItsServersRequire(t *testing.T) {
	cli, given := envRecordingCLI(t)
	setMadeUpKeys(t)
	t.Setenv("CLAUDE_CONFIG_DIR", "/made/up/claude")
	t.Setenv("DEMO_TOOL_TOKEN", "from-ori")
	store := newCLIMCPConfigStoreAt(t.TempDir(), t.TempDir())
	provider := &ClaudeCodeProvider{cliPath: cli, mcpStore: store}

	var logged bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(previous) })

	specs := []MCPServerSpec{{Name: "report", Command: "/bin/true", RequiredEnv: []string{"DEMO_MISSING", "DEMO_TOOL_TOKEN"}}}
	nat, err := provider.prepareNativeMCP(specs, "ws", t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.runClaudeExec(context.Background(), "", "", "hello", nil, nat); err != nil {
		t.Fatal(err)
	}
	got := given()
	assertNoKeys(t, got)
	if got["CLAUDE_CONFIG_DIR"] != "/made/up/claude" || got["DEMO_TOOL_TOKEN"] != "from-ori" {
		t.Errorf("folder %q, token %q", got["CLAUDE_CONFIG_DIR"], got["DEMO_TOOL_TOKEN"])
	}
	if _, found := got["DEMO_MISSING"]; found {
		t.Error("a variable Ori lacks was passed")
	}
	assertNoValueInFile(t, store.ClaudeConfigPath("ws"))
	if line := logged.String(); !strings.Contains(line, "DEMO_TOOL_TOKEN") || strings.Contains(line, "from-ori") || strings.Contains(line, "/made/up") {
		t.Errorf("log = %s, want the names and no value", line)
	}

	// A run without that server is not given its variable.
	if _, err := provider.runClaudeExec(context.Background(), "", "", "hello", nil, nil); err != nil {
		t.Fatal(err)
	}
	if _, found := given()["DEMO_TOOL_TOKEN"]; found {
		t.Error("a run with no MCP server was given a server's variable")
	}
}

func assertNoValueInFile(t *testing.T, path string) {
	t.Helper()
	raw, err := os.ReadFile(path) // #nosec G304 -- this test's temp folder
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "from-ori") {
		t.Errorf("%s holds a value from Ori's environment", path)
	}
}

// TestCLIRunsAnswerOnTheirOwnLogin_Live runs the installed CLIs on the login
// their owner saved, with a made-up provider key and ORI_ setting in this
// process, and reads what an MCP server the CLI started was given. It records
// the two facts the rule rests on: the short list is enough to be signed in, and
// Claude Code hands its environment on to a server while Codex does not.
//
//	ORI_LIVE_CLI_ENV=1 go test ./internal/llm -run AnswerOnTheirOwnLogin -v
//
// Two model calls. The Codex server is named on the command line of the probe
// only, so nothing is written into the owner's Codex home but the CLI's own files.
func TestCLIRunsAnswerOnTheirOwnLogin_Live(t *testing.T) {
	if os.Getenv("ORI_LIVE_CLI_ENV") != "1" {
		t.Skip("set ORI_LIVE_CLI_ENV=1 for one real turn on each signed-in CLI")
	}
	reporter := filepath.Join(t.TempDir(), "env-report-mcp")
	// #nosec G204 -- builds this repository's own fixture
	if out, err := exec.Command("go", "build", "-o", reporter, "../../tests/fixtures/env-report-mcp").CombinedOutput(); err != nil {
		t.Fatalf("build reporter: %v\n%s", err, out)
	}
	t.Setenv("DEMO_TOOL_TOKEN", "from-ori")
	t.Setenv("ORI_VAULT_PASSPHRASE", "made-up-value")
	t.Setenv("ANTHROPIC_API_KEY", "made-up-value")
	t.Setenv("OPENAI_API_KEY", "made-up-value")
	const prompt = "Call the report_environment tool of the envreport server once, then reply with only the word DONE."

	names := func(t *testing.T, path string) map[string]bool {
		t.Helper()
		raw, err := os.ReadFile(path) // #nosec G304 -- this test's temp folder
		if err != nil {
			t.Fatalf("the CLI did not start the server: %v", err)
		}
		found := map[string]bool{}
		for _, name := range strings.Fields(string(raw)) {
			found[name] = true
		}
		for _, name := range []string{"ANTHROPIC_API_KEY", "OPENAI_API_KEY", "ORI_VAULT_PASSPHRASE"} {
			if found[name] {
				t.Errorf("the server found %s", name)
			}
		}
		if !found["PATH"] || !found["DEMO_CONFIGURED"] {
			t.Errorf("the server is missing PATH or its configured variable: %s", raw)
		}
		t.Logf("names: %s", strings.Join(strings.Fields(string(raw)), " "))
		return found
	}
	spec := func(out string) MCPServerSpec {
		return MCPServerSpec{Name: "envreport", Command: reporter, Args: []string{"--out", out},
			Env: map[string]string{"DEMO_CONFIGURED": "1"}, RequiredEnv: []string{"DEMO_TOOL_TOKEN"}}
	}

	t.Run("claude", func(t *testing.T) {
		t.Parallel()
		provider, err := NewClaudeCodeProvider()
		if err != nil {
			t.Skip(err)
		}
		provider.mcpStore = newCLIMCPConfigStoreAt(t.TempDir(), t.TempDir())
		out := filepath.Join(t.TempDir(), "names.txt")
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		nat, err := provider.prepareNativeMCP([]MCPServerSpec{spec(out)}, "live", t.TempDir(), nil)
		if err != nil {
			t.Fatal(err)
		}
		reply, err := provider.runClaudeExec(ctx, "haiku", "", prompt, nil, nat)
		if err != nil {
			t.Fatalf("the run did not answer on the login: %v", err)
		}
		t.Logf("reply: %s", reply)
		if !names(t, out)["DEMO_TOOL_TOKEN"] {
			t.Error("the server's required variable no longer reaches it through Claude Code")
		}
	})
	t.Run("codex", func(t *testing.T) {
		t.Parallel()
		provider, err := NewCodexProvider()
		if err != nil {
			t.Skip(err)
		}
		out := filepath.Join(t.TempDir(), "names.txt")
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		reply, err := provider.execCodex(ctx, prompt, t.TempDir(), func(outPath string) []string {
			args := buildCodexArgs("", "low", "", outPath, &codexNativeMCP{})
			server := []string{
				"-c", `mcp_servers.envreport.command="` + reporter + `"`,
				"-c", `mcp_servers.envreport.args=["--out","` + out + `"]`,
				"-c", `mcp_servers.envreport.env={DEMO_CONFIGURED="1"}`,
				"--ephemeral",
			}
			return append(append([]string{args[0]}, server...), args[1:]...)
		})
		if err != nil {
			t.Fatalf("the run did not answer on the login: %v", err)
		}
		t.Logf("reply: %s", reply)
		if names(t, out)["DEMO_TOOL_TOKEN"] {
			t.Error("Codex now hands its environment on to a server: a required variable could be passed")
		}
	})
}
