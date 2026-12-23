package cliagent

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Every CLI this package starts gets the short list and the variables its own
// saved login is found by: no provider key, no ORI_ setting, and no other CLI's
// folder.
func TestInvoke_GivesEachCLITheShortListAndItsOwnSignIn(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake CLI is a shell script")
	}
	for _, name := range []string{"ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "ORI_VAULT_PASSPHRASE", "DEMO_SHELL_ONLY"} {
		t.Setenv(name, "made-up-value")
	}
	folders := []string{"CODEX_HOME", "CLAUDE_CONFIG_DIR", "GEMINI_CLI_HOME"}
	for _, name := range folders {
		t.Setenv(name, "/made/up")
	}
	for format, own := range map[OutputFormat]string{
		FormatClaudeStreamJSON: "CLAUDE_CONFIG_DIR",
		FormatCodexJSONL:       "CODEX_HOME",
		FormatGeminiStreamJSON: "GEMINI_CLI_HOME",
		"":                     "", // an unknown CLI: the short list alone
	} {
		t.Run("format "+string(format), func(t *testing.T) {
			cli := filepath.Join(t.TempDir(), "fake-cli")
			// #nosec G306 -- a test program has to be executable
			if err := os.WriteFile(cli, []byte("#!/bin/sh\n/usr/bin/env > \"$0.env\"\n"), 0o700); err != nil {
				t.Fatal(err)
			}
			if _, err := NewCLIInvoker().Invoke(context.Background(), CLIInvocation{CLIPath: cli, Format: format}); err != nil {
				t.Fatal(err)
			}
			raw, err := os.ReadFile(cli + ".env") // #nosec G304 -- this test's temp folder
			if err != nil {
				t.Fatal(err)
			}
			environ := "\n" + string(raw)
			if !strings.Contains(environ, "\nPATH=") || strings.Contains(environ, "made-up-value") {
				t.Errorf("environment:\n%s", environ)
			}
			for _, folder := range folders {
				if got := strings.Contains(environ, "\n"+folder+"="); got != (folder == own) {
					t.Errorf("%s passed = %v", folder, got)
				}
			}
		})
	}
}
