//go:build integration

package cliagent

// These tests drive the real CLIs: every step spends tokens on the account the
// CLI is logged in to, or on an API key in its environment. They build only
// with the integration tag, and each one skips when its CLI is not installed:
//
//	go test -tags integration -run TestIntegration -v ./internal/cliagent/
//
// ORI_CLIAGENT_IT_BACKEND (claude, codex or gemini) picks the backend
// TestIntegration_FullMicroStepTask runs on; without it, the first installed of
// claude, codex and gemini.

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
)

// integrationStepTimeout bounds one real CLI step: start-up, a tool call or
// two, and the answer.
const integrationStepTimeout = 2 * time.Minute

// TestIntegration_ClaudeCLIStep runs a real Claude CLI step and validates output parsing.
// Requires: `claude` installed and logged in, or an Anthropic API key in its environment.
func TestIntegration_ClaudeCLIStep(t *testing.T) {
	adapter, err := NewClaudeCLIAdapter(nil)
	if err != nil {
		t.Skipf("claude CLI not found, skipping integration test: %v", err)
	}
	runFileCreatingStep(t, adapter, "haiku", "Claude")
}

// TestIntegration_CodexCLIStep runs a real Codex CLI step with workspace-write sandbox.
// Requires: `codex` installed and logged in, or an OpenAI API key in its environment.
func TestIntegration_CodexCLIStep(t *testing.T) {
	adapter, err := NewCodexCLIAdapter(nil)
	if err != nil {
		t.Skipf("codex CLI not found, skipping integration test: %v", err)
	}
	runFileCreatingStep(t, adapter, "", "Codex")
}

// runFileCreatingStep asks the CLI to create one file in a temp folder and
// checks the step completed, the file exists, and usage was parsed.
func runFileCreatingStep(t *testing.T, adapter Adapter, model, label string) {
	t.Helper()
	tmpDir := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), integrationStepTimeout)
	defer cancel()

	result, err := adapter.ExecuteStep(ctx, StepRequest{
		StepNumber: 1,
		Prompt:     "Create a file called hello.txt containing 'Hello from " + label + " CLI integration test'",
		WorkingDir: tmpDir,
		Model:      model,
		Budget: StepBudget{
			MaxCostUSD: 0.25,
			Timeout:    integrationStepTimeout,
		},
	})
	if err != nil {
		t.Fatalf("ExecuteStep failed: %v", err)
	}
	if result.Status != StepCompleted {
		t.Fatalf("expected status %s, got %s (error: %s)", StepCompleted, result.Status, result.Error)
	}

	content, err := os.ReadFile(filepath.Join(tmpDir, "hello.txt"))
	if err != nil {
		t.Fatalf("expected hello.txt to be created: %v", err)
	}
	if len(content) == 0 {
		t.Error("hello.txt is empty")
	}
	if result.Usage.InputTokens == 0 && result.Usage.OutputTokens == 0 {
		t.Error("expected non-zero token usage")
	}
	t.Logf("%s step completed: %d input tokens, %d output tokens, cost $%.4f",
		label, result.Usage.InputTokens, result.Usage.OutputTokens, result.Usage.CostUSD)
}

// scriptedPlanner stands in for the planner's LLM, so the full-task test
// spends tokens only on the CLI under test: the whole task is one step, a
// step's summary is its output, and the task is done after that step.
type scriptedPlanner struct{ mockProvider }

func (p *scriptedPlanner) Chat(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
	switch {
	case strings.Contains(req.SystemPrompt, "task planner"):
		task := ""
		if len(req.Messages) > 0 {
			task = req.Messages[0].Content
		}
		plan := `[{"step_number": 1, "description": ` + jsonString(task) + `, "expected_outcome": "Both files exist."}]`
		return &llm.ChatResponse{Content: plan}, nil
	case strings.Contains(req.SystemPrompt, "Evaluate whether"):
		return &llm.ChatResponse{Content: `{"done": true, "rationale": "The single step ran."}`}, nil
	default:
		return &llm.ChatResponse{Content: "The step ran."}, nil
	}
}

func jsonString(s string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`).Replace(s) + `"`
}

// integrationBackend is the installed backend the full-task test uses.
func integrationBackend(t *testing.T, registry *CLIAgentRegistry) string {
	t.Helper()
	if chosen := strings.TrimSpace(os.Getenv("ORI_CLIAGENT_IT_BACKEND")); chosen != "" {
		if !registry.IsAvailable(chosen) {
			t.Skipf("ORI_CLIAGENT_IT_BACKEND=%s is not installed", chosen)
		}
		return chosen
	}
	for _, backend := range []string{BackendClaude, BackendCodex, BackendGemini} {
		if registry.IsAvailable(backend) {
			return backend
		}
	}
	t.Skip("no CLI agents available, skipping integration test")
	return ""
}

// TestIntegration_FullMicroStepTask runs a complete task through the
// micro-step executor against a real CLI, with a scripted planner.
// Requires: at least one CLI installed and logged in (or keyed).
func TestIntegration_FullMicroStepTask(t *testing.T) {
	registry := NewRegistry()
	registry.AutoDetect()
	backend := integrationBackend(t, registry)
	t.Logf("Using backend: %s", backend)
	model := ""
	if backend == BackendClaude {
		model = "haiku"
	}

	tmpDir := t.TempDir()
	eventLogger := NewEventLogger(t.TempDir())
	planner := NewStepPlanner(&scriptedPlanner{}, "scripted")
	executor := NewMicroStepExecutor(registry, planner, eventLogger, NewDiffDetector(), nil)

	ctx, cancel := context.WithTimeout(context.Background(), 2*integrationStepTimeout)
	defer cancel()

	result, err := executor.Execute(ctx, TaskConfig{
		CLIBackend:    backend,
		Model:         model,
		Prompt:        "Create two files: 1) math.py with a function add(a, b) that returns a+b, and 2) test_math.py that imports math and tests the add function",
		WorkingDir:    tmpDir,
		MaxSteps:      3,
		TokenBudget:   50000,
		CostBudgetUSD: 0.50,
	})
	if err != nil {
		t.Fatalf("Execute failed: %v", err)
	}
	t.Logf("Task result: status=%s, steps=%d, summary=%s", result.Status, result.StepsExecuted, result.Summary)

	if result.Status != TaskCompleted && result.Status != TaskMaxStepsReached {
		t.Errorf("unexpected status: %s (error: %s)", result.Status, result.Error)
	}
	if result.StepsExecuted == 0 {
		t.Error("expected at least one step to execute")
	}
	for _, name := range []string{"math.py", "test_math.py"} {
		if _, err := os.Stat(filepath.Join(tmpDir, name)); err != nil {
			t.Errorf("expected %s to exist: %v", name, err)
		}
	}
	if events := eventLogger.GetEvents(result.TaskID); len(events) == 0 {
		t.Error("expected events to be logged")
	}
	t.Logf("Total usage: %d input, %d output tokens, $%.4f",
		result.TotalUsage.InputTokens, result.TotalUsage.OutputTokens, result.TotalUsage.CostUSD)
}
