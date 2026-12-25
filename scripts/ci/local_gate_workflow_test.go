package ci

import (
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// A job that tests is skipped only on the selector's explicit "false", which is
// asked only for a head commit with the owner's local gate result. A local gate
// job that failed or said nothing publishes neither, and the job runs.
const (
	hostedTests   = "${{ !cancelled() && needs.local-gate.outputs.hosted != 'false' }}"
	providerTests = "needs.local-gate.outputs.hosted != 'false'"
)

// `wt pr` passes make ci-local on a Mac before it pushes, and Ori ships for the
// Mac alone. A pull request whose head carries that result runs no hosted test,
// unless it changes how GitHub itself builds and tests, which only a hosted run
// can answer for. Every job says which of the two it is.
func TestAPullRequestTheLocalGateAnswersForRunsNoHostedTest(t *testing.T) {
	jobs := loadCIJobs(t)
	const (
		macosRun     = "${{ !cancelled() && needs.local-gate.outputs.passed != 'true' }}"
		baseline     = "${{ !cancelled() && needs.local-gate.outputs.hosted != 'false' && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository }}"
		macosAdapter = "${{ always() && (needs.unit-scope.result != 'success' || needs.unit-scope.outputs.macos_adapter != 'false') }}"
		// A condition another contract pins, so two tests never disagree about it.
		ownCondition = "pinned by the job's own contract"
	)
	reporter := []any{"local-gate", "unit-scope", "macos-run"}
	want := map[string]struct {
		needs any
		when  string
	}{
		// Runs first and on every event; its steps decide what it asks.
		"local-gate": {nil, ""},
		// Tests: skipped on the selector's "false".
		"devtools-contract": {"local-gate", hostedTests},
		"release-contract":  {"local-gate", hostedTests},
		"lint":              {"local-gate", hostedTests},
		"frontend-lint":     {"local-gate", hostedTests},
		"unit-scope":        {"local-gate", hostedTests},
		"security":          {[]any{"local-gate", "security-baseline"}, hostedTests},
		"security-baseline": {"local-gate", baseline},
		"test-integration":  {[]any{"local-gate", "test-unit"}, providerTests},
		"test-e2e":          {[]any{"local-gate", "test-unit"}, providerTests},
		// Follows the scope job, so it is skipped with it.
		"test-unit-run": {"unit-scope", "needs.unit-scope.outputs.mode == 'full'"},
		// The hosted Mac is left out for the local gate's result alone, whatever
		// the selector says: a Mac already built and tested this commit.
		"macos-run": {[]any{"local-gate", "unit-scope"}, macosRun},
		// The gates always report: a required check name that never appears
		// leaves a pull request waiting, and a skipped matrix has no names.
		"build-macos":             {reporter, "${{ always() }}"},
		"devtools-contract-macos": {reporter, macosAdapter},
		"test-unit":               {[]any{"local-gate", "unit-scope", "test-unit-run", "macos-run"}, "${{ always() }}"},
		// Not tests: caches are pruned where they are published, and every pull
		// request is asked what its dependency changes bring in, which the local
		// gate has nothing for. The pruning job's own contract owns when it runs
		// (cache_prune_workflow_test.go); here it only must not read the local gate.
		pruneJob:            {[]any{"test-unit-run", "macos-run"}, ownCondition},
		"dependency-review": {nil, "github.event_name == 'pull_request'"},
	}
	for id, job := range jobs {
		expected, known := want[id]
		if !known {
			t.Errorf("%s: a new job must say what it does for a pull request the local gate answers for", id)
			continue
		}
		if expected.when == ownCondition {
			if strings.Contains(job.If, "local-gate") {
				t.Errorf("%s: if=%q reads the local gate", id, job.If)
			}
			expected.when = job.If
		}
		if !reflect.DeepEqual(job.Needs, expected.needs) || job.If != expected.when {
			t.Errorf("%s: needs=%#v if=%q; want needs=%#v if=%q", id, job.Needs, job.If, expected.needs, expected.when)
		}
	}
	if len(jobs) != len(want) {
		t.Errorf("workflow has %d jobs, this contract knows %d", len(jobs), len(want))
	}

	gate := jobs["local-gate"]
	if gate.Name != "Local gate" || gate.RunsOn != "ubuntu-24.04" || gate.ContinueOnError != nil || gate.Env["MERGE_BASE_PARENT"] != "HEAD^1" {
		t.Fatalf("the local gate job must be required and classify the tested merge against its own base: %#v", gate)
	}
	if !reflect.DeepEqual(gate.Outputs, map[string]string{"passed": "${{ steps.local.outputs.verified }}", "hosted": "${{ steps.hosted.outputs.hosted }}"}) {
		t.Fatalf("local gate outputs = %#v", gate.Outputs)
	}
	if len(gate.Steps) != 4 {
		t.Fatalf("local gate has %d steps; want the lookup, the checkout, the selector and the report", len(gate.Steps))
	}
	// Everything after the lookup runs only for the owner's result, so the
	// selector's answer can never stand without it. Each may fail without
	// failing the job: no answer leaves the hosted jobs running.
	const verified = "steps.local.outputs.verified == 'true'"
	checkout, ask, report := gate.Steps[1], gate.Steps[2], gate.Steps[3]
	if checkout.Uses != "actions/checkout@v5" || checkout.If != verified || checkout.With["fetch-depth"] != 2 || checkout.ContinueOnError != true {
		t.Fatalf("checkout changed: %#v", checkout)
	}
	// The base's selector, so an edit to it cannot exempt its own pull request,
	// and the only thing this job runs: nothing from the checkout is executed.
	if ask.ID != "hosted" || ask.If != verified || ask.Shell != "bash" || ask.ContinueOnError != true ||
		ask.Run != `git show "$MERGE_BASE_PARENT:scripts/pr-unit-scope.py" | python3 - hosted "$MERGE_BASE_PARENT"` {
		t.Fatalf("selector step changed: %#v", ask)
	}
	if report.If != verified || report.Shell != "bash" || !reflect.DeepEqual(report.Env, map[string]string{"HOSTED": "${{ steps.hosted.outputs.hosted }}"}) {
		t.Fatalf("report step changed: %#v", report)
	}
	summary := filepath.Join(t.TempDir(), "summary")
	for hosted, said := range map[string]string{
		"false": "Hosted tests — none.",
		"true":  "Hosted tests — the Linux jobs run, without a hosted Mac.",
		"":      "Hosted tests — the Linux jobs run, without a hosted Mac.",
	} {
		if err := os.WriteFile(summary, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		cmd := exec.CommandContext(t.Context(), "bash", "-eo", "pipefail", "-c", report.Run)
		cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOSTED=" + hosted, "GITHUB_STEP_SUMMARY=" + summary}
		if err := cmd.Run(); err != nil {
			t.Fatal(err)
		}
		text, err := os.ReadFile(summary)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Count(string(text), "\n") != 1 || !strings.HasPrefix(string(text), said) {
			t.Fatalf("summary for hosted=%q: %q", hosted, text)
		}
	}
}

// The scope job runs only when hosted tests are owed, and then selects as it
// did before there was a local gate: by path for an ordinary pull request into
// dev, the full matrix for everything else. It reads no commit status.
func TestUnitScopeSelectsOnlyWhenHostedTestsAreOwed(t *testing.T) {
	scope := loadCIJobs(t)["unit-scope"]
	if !reflect.DeepEqual(scope.Permissions, map[string]string{"contents": "read"}) {
		t.Fatalf("scope permissions = %#v; the local gate job reads the status, this one only the code", scope.Permissions)
	}
	wantOutputs := map[string]string{
		"mode":          "${{ steps.affected.outputs.mode || steps.paths.outputs.mode || 'full' }}",
		"macos_adapter": "${{ steps.paths.outputs.macos_adapter }}",
	}
	if !reflect.DeepEqual(scope.Outputs, wantOutputs) {
		t.Fatalf("scope outputs = %#v; an affected run must win, and no answer must stay the full matrix", scope.Outputs)
	}
	steps := map[string]unitStep{}
	for _, step := range scope.Steps {
		key := step.Name
		if key == "" {
			key = step.Uses
		}
		steps[key] = step
	}
	// A pull request into an epic is not classified by path, so it has no
	// checkout or toolchain of its own.
	if got := steps["actions/checkout@v5"].If; got != "env.FAST_PR == 'true'" {
		t.Fatalf("checkout runs when %q", got)
	}
	if got := steps["actions/setup-go@v6"].If; got != "steps.paths.outputs.mode == 'candidate'" {
		t.Fatalf("Go is set up when %q", got)
	}
	report := steps["Report selected unit scope"]
	if !reflect.DeepEqual(report.Env, map[string]string{"MODE": wantOutputs["mode"]}) {
		t.Fatalf("the summary must name the published scope: %#v", report.Env)
	}
	summary := filepath.Join(t.TempDir(), "summary")
	cmd := exec.CommandContext(t.Context(), "bash", "-eo", "pipefail", "-c", report.Run)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "MODE=affected", "GITHUB_STEP_SUMMARY=" + summary}
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	if text, err := os.ReadFile(summary); err != nil || string(text) != "Unit test scope — affected\n" {
		t.Fatalf("summary = %q, %v", text, err)
	}
}
