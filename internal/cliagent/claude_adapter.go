package cliagent

import (
	"context"
	"fmt"
	"os/exec"
)

// ClaudeCLIAdapter implements CLIAgentAdapter for the Claude CLI.
type ClaudeCLIAdapter struct {
	cliPath string
	invoker *CLIInvoker
}

// NewClaudeCLIAdapter creates a ClaudeCLIAdapter that uses the given invoker for
// process execution. If invoker is nil, a default invoker is created.
func NewClaudeCLIAdapter(invoker *CLIInvoker) (*ClaudeCLIAdapter, error) {
	cliPath, err := exec.LookPath("claude")
	if err != nil {
		return nil, fmt.Errorf("claude CLI not found: %w", err)
	}
	if invoker == nil {
		invoker = NewCLIInvoker()
	}
	return &ClaudeCLIAdapter{cliPath: cliPath, invoker: invoker}, nil
}

// Backend returns the backend identifier.
func (a *ClaudeCLIAdapter) Backend() string { return BackendClaude }

// IsAvailable checks whether the Claude CLI is installed.
func (a *ClaudeCLIAdapter) IsAvailable() bool {
	return a.cliPath != ""
}

// Capabilities returns Claude CLI capabilities.
func (a *ClaudeCLIAdapter) Capabilities() Capabilities {
	return Capabilities{
		SupportsTools:     true,
		SupportsStreaming: true,
		MaxContextWindow:  200000,
		SupportedFormats:  []string{"text", "stream-json"},
	}
}

// AvailableModels returns the known Claude model aliases.
func (a *ClaudeCLIAdapter) AvailableModels() []string {
	return []string{"opus", "sonnet", "haiku"}
}

// claudeTools is the tool list a native CLI step may use.
const claudeTools = "Bash Edit Read Write Glob Grep"

// claudeStepArgs is the claude argv for one step. Two things Claude Code
// (2.1.x) insists on:
//
//   - `--print --output-format stream-json` is refused without `--verbose`.
//   - `--allowedTools` takes any number of values, so a prompt that follows
//     the tool list directly (no --model or budget flag in between) is read
//     as one more tool name. `--` ends option parsing before the prompt, which
//     also keeps a prompt that starts with "-" from being read as a flag.
func claudeStepArgs(req StepRequest) []string {
	args := []string{
		"--print",
		"--verbose",
		"--output-format", "stream-json",
		"--permission-mode", "dontAsk",
		"--allowedTools", claudeTools,
	}
	if req.Model != "" {
		args = append(args, "--model", req.Model)
	}
	if req.Budget.MaxCostUSD > 0 {
		args = append(args, "--max-budget-usd", fmt.Sprintf("%.4f", req.Budget.MaxCostUSD))
	}
	return append(args, "--", req.Prompt)
}

// ExecuteStep runs a single micro-step via the Claude CLI.
func (a *ClaudeCLIAdapter) ExecuteStep(ctx context.Context, req StepRequest) (*StepResult, error) {
	if a.invoker == nil {
		return nil, fmt.Errorf("claude adapter: invoker not initialized")
	}

	args := claudeStepArgs(req)

	timeout := req.Budget.Timeout
	if timeout == 0 {
		timeout = DefaultStepTimeout
	}

	invocation := CLIInvocation{
		CLIPath:    a.cliPath,
		Args:       args,
		WorkingDir: req.WorkingDir,
		Timeout:    timeout,
		Format:     FormatClaudeStreamJSON,
	}

	raw, err := a.invoker.Invoke(ctx, invocation)
	if err != nil {
		return &StepResult{
			StepNumber: req.StepNumber,
			Status:     StepFailed,
			Error:      err.Error(),
		}, nil
	}

	return mapRawToStepResult(req.StepNumber, raw), nil
}
