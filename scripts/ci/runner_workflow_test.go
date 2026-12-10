package ci

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"gopkg.in/yaml.v3"
)

const unitShardRunner = "${{ matrix.shard == 'platform' && 'macos-latest' || 'ubuntu-24.04' }}"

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
				case "ubuntu-24.04", "macos-latest", "macos-15", unitShardRunner:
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
		Jobs map[string]unitJob `yaml:"jobs"`
	}
	if err := yaml.Unmarshal(data, &workflow); err != nil {
		t.Fatal(err)
	}
	if _, ok := workflow.Jobs["build"]; ok {
		t.Fatal("standalone Linux/Windows build matrix is retired; the platform shard owns the macOS build")
	}
	linux, mac := workflow.Jobs["devtools-contract"], workflow.Jobs["devtools-contract-macos"]
	if linux.If != "" || linux.Needs != nil || mac.Needs != "unit-scope" || mac.If != "${{ !cancelled() && (needs.unit-scope.result != 'success' || needs.unit-scope.outputs.macos_adapter != 'false') }}" {
		t.Fatal("only an explicit unrelated PR classification may omit native adapter coverage; Linux always runs")
	}
	for _, test := range []struct {
		id     string
		name   string
		matrix unitMatrix
		runner string
	}{
		{"devtools-contract", "Ori workflow adapter contract (ubuntu-latest)", unitMatrix{}, "ubuntu-24.04"},
		{"devtools-contract-macos", "Ori workflow adapter contract (macos-latest)", unitMatrix{}, "macos-latest"},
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
