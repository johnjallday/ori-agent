package cliagent

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestClaudeStepArgs_VerboseStreamJSONAndPromptAfterDoubleDash(t *testing.T) {
	for _, tc := range []struct {
		name string
		req  StepRequest
		want []string
	}{
		{
			name: "no model or budget: the prompt still follows --, not the tool list",
			req:  StepRequest{Prompt: "# Workspace Run Execution Contract"},
			want: []string{"--print", "--verbose", "--output-format", "stream-json", "--permission-mode", "dontAsk",
				"--allowedTools", claudeTools, "--", "# Workspace Run Execution Contract"},
		},
		{
			name: "model and budget come before --",
			req:  StepRequest{Prompt: "--looks like a flag", Model: "sonnet", Budget: StepBudget{MaxCostUSD: 0.25}},
			want: []string{"--print", "--verbose", "--output-format", "stream-json", "--permission-mode", "dontAsk",
				"--allowedTools", claudeTools, "--model", "sonnet", "--max-budget-usd", "0.2500", "--", "--looks like a flag"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := claudeStepArgs(tc.req); !slices.Equal(got, tc.want) {
				t.Fatalf("args =\n%q\nwant\n%q", got, tc.want)
			}
		})
	}
}

// fakeClaude writes an executable that parses argv the way Claude Code 2.1.x
// does on the two points the adapter must respect: stream-json in print mode
// needs --verbose, and only what follows -- is the prompt (it records that
// prompt). It answers with a short stream-json transcript.
func fakeClaude(t *testing.T) (cliPath, promptFile string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake CLI is a POSIX shell script")
	}
	dir := t.TempDir()
	promptFile = filepath.Join(dir, "prompt.txt")
	script := `#!/bin/sh
verbose=0
after=0
prompt=""
for a in "$@"; do
  if [ "$after" = 1 ]; then prompt="$a"; continue; fi
  case "$a" in
    --verbose) verbose=1 ;;
    --) after=1 ;;
  esac
done
if [ "$verbose" != 1 ]; then
  echo "Error: When using --print, --output-format=stream-json requires --verbose" >&2
  exit 1
fi
if [ "$after" != 1 ]; then
  echo "the prompt was read as a value of --allowedTools" >&2
  exit 1
fi
printf '%s' "$prompt" > '` + promptFile + `'
printf '%s\n' '{"type":"system","subtype":"init"}'
printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"working"}]}}'
printf '%s\n' '{"type":"result","result":"done","usage":{"input_tokens":12,"output_tokens":3},"total_cost_usd":0.002}'
`
	cliPath = filepath.Join(dir, "claude")
	if err := os.WriteFile(cliPath, []byte(script), 0o700); err != nil { // #nosec G306 -- test-only executable in a temp dir
		t.Fatal(err)
	}
	return cliPath, promptFile
}

// A native CLI step reaches the CLI with its prompt intact and comes back
// completed, with and without a model (the case that used to fail).
func TestClaudeAdapterExecuteStep_PromptReachesTheCLI(t *testing.T) {
	cliPath, promptFile := fakeClaude(t)
	adapter := &ClaudeCLIAdapter{cliPath: cliPath, invoker: NewCLIInvoker()}
	for _, model := range []string{"", "sonnet"} {
		prompt := "# Workspace Run Execution Contract\n- Run ID: r1\n\n## User Prompt\n\nFix the build."
		result, err := adapter.ExecuteStep(context.Background(), StepRequest{
			StepNumber: 1, Prompt: prompt, Model: model, WorkingDir: t.TempDir(),
			Budget: StepBudget{Timeout: 20 * time.Second},
		})
		if err != nil {
			t.Fatalf("model %q: %v", model, err)
		}
		if result.Status != StepCompleted || result.Output != "done" || result.Error != "" {
			t.Fatalf("model %q: result = %+v", model, result)
		}
		if result.Usage.InputTokens != 12 || result.Usage.OutputTokens != 3 {
			t.Fatalf("model %q: usage = %+v", model, result.Usage)
		}
		got, err := os.ReadFile(promptFile)
		if err != nil || string(got) != prompt {
			t.Fatalf("model %q: the CLI got prompt %q (%v)", model, got, err)
		}
		if strings.Contains(string(got), claudeTools) {
			t.Fatalf("model %q: tool list leaked into the prompt", model)
		}
	}
}
