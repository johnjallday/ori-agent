package ci

import (
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// Before this contract, every lighter Linux job restored the same setup-go key
// and whichever saved first (a ~24 MB archive from a job that compiled almost
// nothing) owned it. Only the Linux and native unit executors may publish
// the unit caches. Platform and instrumentation keep their keys disjoint.
func TestCacheNamespacesKeepOneExplicitWriter(t *testing.T) {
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
	owners := map[string]string{"test-unit-run": "${{ matrix.shard }}", "macos-run": "platform"}
	executions := map[string][]unitStep{}
	for id, job := range workflow.Jobs {
		shard, owner := owners[id]
		if owner && job.Env["CACHE_SHARD"] != shard {
			t.Fatalf("%s must own only %s caches", id, shard)
		}
		var saves []string
		for _, step := range job.Steps {
			publishes := strings.HasPrefix(step.Uses, "actions/cache/save@") || strings.HasPrefix(step.Uses, "actions/cache@")
			key := fmt.Sprint(step.With["key"]) + " " + fmt.Sprint(step.With["restore-keys"])
			if !owner && (publishes || strings.Contains(key, "ori-unit-")) {
				t.Fatalf("non-unit job %s (step %q) borrows a unit cache or publishes a new namespace", id, step.Name)
			}
			if publishes {
				saves = append(saves, step.Name)
			}
			if owner && (strings.HasPrefix(step.Uses, "actions/cache") || step.ID == "unit_cache_identity" ||
				step.Uses == "actions/setup-go@v6" || step.Name == "Trim unused build cache entries" ||
				step.Name == "Download dependencies" || step.Name == "Preserve unit timing evidence") {
				executions[id] = append(executions[id], step)
			}
		}
		if owner && strings.Join(saves, "|") != "Save unit modules|Save unit build cache" {
			t.Fatalf("%s cache saves = %v", id, saves)
		}
	}
	if len(executions) != 2 || !reflect.DeepEqual(executions["macos-run"], executions["test-unit-run"]) {
		t.Fatal("executors must use the same bounded restore/save, toolchain and timing steps")
	}
}
