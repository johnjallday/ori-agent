package ci

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

func TestWorkflowsPinUbuntuRunners(t *testing.T) {
	paths, err := filepath.Glob("../../.github/workflows/*.y*ml")
	if err != nil || len(paths) == 0 {
		t.Fatalf("find workflows: %v (%d files)", err, len(paths))
	}
	for _, path := range paths {
		t.Run(filepath.Base(path), func(t *testing.T) {
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var workflow struct {
				Jobs map[string]struct {
					RunsOn string `yaml:"runs-on"`
					Uses   string `yaml:"uses"`
				} `yaml:"jobs"`
			}
			if err := yaml.Unmarshal(data, &workflow); err != nil {
				t.Fatal(err)
			}
			for name, job := range workflow.Jobs {
				switch job.RunsOn {
				case "ubuntu-24.04", "macos-latest", "macos-15":
				case "":
					if job.Uses == "" {
						t.Errorf("%s: missing runner or reusable workflow", name)
					}
				default:
					t.Errorf("%s: unreviewed runner %q; keep Linux on ubuntu-24.04 until migration is tested", name, job.RunsOn)
				}
			}
		})
	}
}

func TestCIRunnerPinsPreserveCheckNames(t *testing.T) {
	data, err := os.ReadFile("../../.github/workflows/ci.yml")
	if err != nil {
		t.Fatal(err)
	}
	var workflow struct {
		Jobs        map[string]unitJob `yaml:"jobs"`
		Concurrency map[string]string  `yaml:"concurrency"`
	}
	if err := yaml.Unmarshal(data, &workflow); err != nil {
		t.Fatal(err)
	}
	if workflow.Concurrency["group"] != "ci-${{ github.workflow }}-${{ github.ref }}${{ github.ref == 'refs/heads/dev' && format('-{0}', github.sha) || '' }}" ||
		workflow.Concurrency["cancel-in-progress"] != "${{ github.ref != 'refs/heads/dev' && github.ref != 'refs/heads/main' }}" {
		t.Fatal("only dev partitions runs by exact SHA; preserve main/dev protection and PR cancellation")
	}
	if _, ok := workflow.Jobs["build"]; ok {
		t.Fatal("standalone Linux/Windows build matrix is retired; the native executor owns the macOS build")
	}
	linux, mac := workflow.Jobs["devtools-contract"], workflow.Jobs["devtools-contract-macos"]
	if linux.If != "" || linux.Needs != nil || !reflect.DeepEqual(mac.Needs, []any{"unit-scope", "macos-run"}) || mac.If != "${{ always() && (needs.unit-scope.result != 'success' || needs.unit-scope.outputs.macos_adapter != 'false') }}" {
		t.Fatal("only an explicit unrelated PR classification may omit native adapter coverage; Linux always runs")
	}
	for _, test := range []struct {
		id     string
		name   string
		matrix unitMatrix
		runner string
	}{
		{"devtools-contract", "Ori workflow adapter contract (ubuntu-latest)", unitMatrix{}, "ubuntu-24.04"},
		{"devtools-contract-macos", "Ori workflow adapter contract (macos-latest)", unitMatrix{}, "ubuntu-24.04"},
		{"build-macos", "Build (macos-latest, go.mod)", unitMatrix{}, "ubuntu-24.04"},
		// The unit gates only read the executions' result, so both run on pinned
		// Linux; their check labels still come from the unchanged matrix.
		{"test-unit", "Unit Tests", unitMatrix{
			OS: []string{"ubuntu-latest", "macos-latest"}, GoVersion: []string{"go.mod"},
		}, "ubuntu-24.04"},
	} {
		t.Run(test.id, func(t *testing.T) {
			job := workflow.Jobs[test.id]
			if job.Name != test.name || !reflect.DeepEqual(job.Strategy.Matrix, test.matrix) {
				t.Fatalf("check identity changed: name=%q matrix=%#v", job.Name, job.Strategy.Matrix)
			}
			if job.RunsOn != test.runner {
				t.Fatalf("runner = %q, want %q; keep check labels unchanged and Linux pinned", job.RunsOn, test.runner)
			}
		})
	}
}

func TestNativeExecutionRequiresIndependentOutcomes(t *testing.T) {
	jobs := loadCIJobs(t)
	for name, job := range jobs {
		if strings.Contains(job.RunsOn, "macos") && name != "macos-run" {
			t.Fatalf("extra native runner for %s", name)
		}
	}
	native := jobs["macos-run"]
	if native.RunsOn != "macos-latest" || native.Needs != "unit-scope" || native.If != "${{ !cancelled() }}" || native.Strategy.FailFast != nil || !reflect.DeepEqual(native.Strategy.Matrix, unitMatrix{}) {
		t.Fatal("the single Mac must run for every scope, even after a scope failure")
	}
	if native.Env["ORI_UNIT_RACE"] != "${{ github.event_name == 'pull_request' && '0' || '1' }}" || native.Env["ORI_UNIT_SHARD"] != "" || native.Env["ORI_UNIT_SHARD_COUNT"] != "" || native.Env["ORI_SKIP_CACHE_PRUNE"] != "1" {
		t.Fatal("native scope, race mode or cache ownership changed")
	}
	if !reflect.DeepEqual(native.Outputs, map[string]string{"build": "${{ steps.build.outcome }}", "platform": "${{ steps.unit.outcome }}", "adapter": "${{ steps.adapter.outcome }}"}) {
		t.Fatal("emit raw native outcomes, never conclusions")
	}
	for _, id := range []string{"macos-run", "build-macos", "devtools-contract-macos"} {
		if !reflect.DeepEqual(jobs[id].Permissions, map[string]string{"contents": "read"}) || jobs[id].ContinueOnError != nil {
			t.Fatalf("%s must stay read-only and required", id)
		}
	}
	steps := map[string]unitStep{}
	order := map[string]int{}
	for i, s := range native.Steps {
		steps[s.ID] = s
		order[s.Name] = i
	}
	build, platform, adapter := steps["build"], steps["unit"], steps["adapter"]
	if build.If != "" || build.Run != "make build" || platform.If != "needs.unit-scope.outputs.mode == 'full'" || platform.Run != "./scripts/run-unit-tests.sh" ||
		order[build.Name] <= order["Download dependencies"] || order[build.Name] >= order[platform.Name] {
		t.Fatal("build in all scopes, then run the platform subset only in full scope")
	}
	if adapter.If != "needs.unit-scope.result != 'success' || needs.unit-scope.outputs.macos_adapter != 'false'" || adapter.Shell != "bash" || !strings.Contains(adapter.Run, "brew install ripgrep") || !strings.HasSuffix(strings.TrimSpace(adapter.Run), "make test-devtools") {
		t.Fatal("only an explicitly unrelated PR may omit the native adapter")
	}
	for _, s := range []unitStep{build, platform, adapter} {
		if s.ContinueOnError != true {
			t.Fatalf("%s must let siblings report", s.Name)
		}
	}
	if jobs["build-macos"].If != "${{ always() }}" || jobs["build-macos"].Needs != "macos-run" {
		t.Fatal("always report the required build, even if the Mac never started")
	}
	for gate, output := range map[string]string{"build-macos": "build", "devtools-contract-macos": "adapter"} {
		job := jobs[gate]
		if len(job.Steps) != 1 {
			t.Fatalf("unexpected steps in %s", gate)
		}
		step := job.Steps[0]
		if step.If != "" || step.ContinueOnError != nil || step.Env["EXECUTOR"] != "${{ needs.macos-run.result }}" || step.Env["OUTCOME"] != "${{ needs.macos-run.outputs."+output+" }}" {
			t.Fatalf("%s is not checking its own native result", gate)
		}
		results := []string{"success", "failure", "cancelled", "skipped", ""}
		for _, executor := range results {
			for _, outcome := range results {
				checkGate(t, step, map[string]string{"EXECUTOR": executor, "OUTCOME": outcome}, executor == "success" && outcome == "success")
			}
		}
	}
}
