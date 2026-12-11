package ci

import (
	"os"
	"os/exec"
	"reflect"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

type unitStep struct {
	workflowStep `yaml:",inline"`
	ID           string `yaml:"id"`
	Shell        string `yaml:"shell"`
}

type unitShard struct {
	OS    string `yaml:"os"`
	Shard string `yaml:"shard"`
}

type unitMatrix struct {
	OS        []string    `yaml:"os"`
	GoVersion []string    `yaml:"go-version"`
	Include   []unitShard `yaml:"include"`
	Shard     string      `yaml:"shard"`
}

type unitJob struct {
	Name            string            `yaml:"name"`
	RunsOn          string            `yaml:"runs-on"`
	Needs           any               `yaml:"needs"`
	If              string            `yaml:"if"`
	Permissions     map[string]string `yaml:"permissions"`
	Env             map[string]string `yaml:"env"`
	ContinueOnError any               `yaml:"continue-on-error"`
	Strategy        struct {
		Matrix   unitMatrix `yaml:"matrix"`
		FailFast *bool      `yaml:"fail-fast"`
	} `yaml:"strategy"`
	Steps []unitStep `yaml:"steps"`
}

func TestUnitWorkflowPreservesLabelsScopeCoverageAndCacheBoundaries(t *testing.T) {
	data, err := os.ReadFile("../../.github/workflows/ci.yml")
	if err != nil {
		t.Fatal(err)
	}
	var workflow struct {
		On   map[string]any     `yaml:"on"`
		Jobs map[string]unitJob `yaml:"jobs"`
	}
	if err := yaml.Unmarshal(data, &workflow); err != nil {
		t.Fatal(err)
	}
	if len(workflow.On) != 2 || workflow.On["push"] == nil || workflow.On["pull_request"] == nil {
		t.Fatal("unit cache must not add privileged triggers/promotion")
	}
	gate := workflow.Jobs["test-unit"]
	// Both required gates only read the executions' result (and the Ubuntu one
	// merges coverage), so both run on pinned Linux: the macOS-named gate asking
	// for a macOS runner only added a chance of the scarce pool never acquiring it.
	// The check names come from the matrix below, not from the runner.
	if gate.Name != "Unit Tests" || gate.RunsOn != "ubuntu-24.04" {
		t.Fatal("required-check identity changed, or a gate asks for a macOS runner it does not use")
	}
	wantMatrix := unitMatrix{OS: []string{"ubuntu-latest", "macos-latest"}, GoVersion: []string{"go.mod"}}
	if !reflect.DeepEqual(gate.Strategy.Matrix, wantMatrix) {
		t.Fatalf("matrix renamed required contexts: %#v", gate.Strategy.Matrix)
	}
	if !reflect.DeepEqual(gate.Needs, []any{"unit-scope", "test-unit-run"}) || gate.If != "${{ always() }}" {
		t.Fatal("required gate must report failure for failed, cancelled or skipped executions")
	}
	job := workflow.Jobs["test-unit-run"]
	scope := workflow.Jobs["unit-scope"]
	if scope.Env["FAST_PR"] != "${{ github.event_name == 'pull_request' && github.base_ref == 'dev' && !startsWith(github.head_ref, 'release/') && !startsWith(github.head_ref, 'release-') }}" || job.Needs != "unit-scope" || job.If != "${{ !cancelled() }}" {
		t.Fatal("fast unit path must be limited to ordinary dev PRs; full mode requires all shards")
	}
	// A depth-two checkout contains the tested merge and its parents, not
	// necessarily the older base SHA recorded on the PR event.
	if scope.Env["MERGE_BASE_PARENT"] != "HEAD^1" {
		t.Fatal("classify the tested merge relative to its own base parent")
	}
	stages := map[string]string{}
	for _, step := range scope.Steps {
		stages[step.ID] = step.Run
	}
	for _, id := range []string{"paths", "affected"} {
		if !strings.Contains(stages[id], `"$MERGE_BASE_PARENT"`) || !strings.Contains(stages[id], `git show "$MERGE_BASE_PARENT:scripts/pr-unit-scope.py"`) {
			t.Fatalf("%s must use the tested merge's base and its trusted selector", id)
		}
	}
	// Lint must still report independently of (possibly slow) affected tests.
	lint := workflow.Jobs["lint"]
	if lint.Name != "Lint" || lint.If != "" || lint.Needs != nil || !reflect.DeepEqual(lint.Env, scope.Env) {
		t.Fatal("Lint must keep its required name, parallel execution and ordinary-dev-PR policy")
	}
	lintSteps := map[string]unitStep{}
	for _, step := range lint.Steps {
		lintSteps[step.Name] = step
	}
	paths := lintSteps["Classify the complete merge diff"]
	if paths.ID != "paths" || paths.If != "env.FAST_PR == 'true'" || paths.Run != stages["paths"] || !strings.Contains(paths.Run, `git show "$MERGE_BASE_PARENT:scripts/pr-unit-scope.py"`) {
		t.Fatal("Lint and units must use the tested merge base's path classifier")
	}
	for _, name := range []string{"Set up Go", "Run go fmt", "Run go vet", "Run golangci-lint"} {
		if lintSteps[name].If != "steps.paths.outputs.mode != 'devtools'" {
			t.Fatalf("%s may skip only an explicitly classified devtools PR", name)
		}
	}
	if step := lintSteps["Check generated Wails binding file modes"]; step.If != "" || step.Run != "make check-wails-modes" {
		t.Fatal("Wails mode check should still run")
	}
	wantExecution := unitMatrix{Shard: `${{ fromJSON(needs.unit-scope.outputs.mode == 'full' && '["1","2","3","4","platform"]' || '["platform"]') }}`}
	if !reflect.DeepEqual(job.Strategy.Matrix, wantExecution) || job.RunsOn != unitShardRunner {
		t.Fatal("only full scope may request the four Linux shards; every scope needs exactly one Mac for the build and platform tests")
	}
	if job.Name != "${{ matrix.shard == 'platform' && 'Build (macos-latest, go.mod)' || format('Unit execution (ubuntu-latest, {0})', matrix.shard) }}" {
		t.Fatal("the platform shard must report the original macOS Build check")
	}
	if job.Env["ORI_UNIT_SHARD"] != "${{ matrix.shard != 'platform' && matrix.shard || '' }}" || job.Env["ORI_UNIT_SHARD_COUNT"] != "${{ matrix.shard != 'platform' && '4' || '' }}" || job.Env["ORI_SKIP_CACHE_PRUNE"] != "1" {
		t.Fatal("unit scope or cache ownership drift")
	}
	// Only the macOS leg, and only on pull requests, drops the race detector; the
	// Ubuntu shards and every push keep it (the runner also refuses 0 elsewhere).
	if job.Env["ORI_UNIT_RACE"] != "${{ matrix.shard == 'platform' && github.event_name == 'pull_request' && '0' || '1' }}" {
		t.Fatalf("race detector scope drift: ORI_UNIT_RACE=%q", job.Env["ORI_UNIT_RACE"])
	}
	for _, j := range []unitJob{job, gate} {
		if !reflect.DeepEqual(j.Permissions, map[string]string{"contents": "read"}) || j.ContinueOnError == true {
			t.Fatal("unit job permissions expanded or failures hidden")
		}
		if j.Strategy.FailFast == nil || *j.Strategy.FailFast {
			t.Fatal("unit siblings must finish and preserve failure evidence")
		}
	}
	steps := map[string]unitStep{}
	order := map[string]int{}
	for i, step := range job.Steps {
		steps[step.Name] = step
		order[step.Name] = i
		if step.ContinueOnError == true {
			switch step.Name {
			case "Restore unit modules", "Restore unit build cache", "Save unit modules", "Trim unused build cache entries", "Save unit build cache", "Preserve unit timing evidence":
			default:
				t.Fatalf("%s hides failure", step.Name)
			}
		}
	}
	setup := steps["Set up Go"]
	if setup.Uses != "actions/setup-go@v6" || setup.With["go-version-file"] != "go.mod" || setup.With["cache"] != "${{ needs.unit-scope.outputs.mode != 'full' }}" {
		t.Fatal("actual toolchain or exclusive cache ownership changed")
	}
	for _, name := range []string{"Resolve unit cache identity", "Restore unit modules", "Restore unit build cache", "Run unit tests"} {
		if steps[name].If != "needs.unit-scope.outputs.mode == 'full'" {
			t.Fatalf("build-only Mac should not run %s", name)
		}
	}
	nativeBuild := steps["Build macOS server"]
	if nativeBuild.If != "runner.os == 'macOS'" || nativeBuild.Run != "make build" || order[nativeBuild.Name] <= order["Download dependencies"] || order[nativeBuild.Name] >= order["Run unit tests"] {
		t.Fatal("the same Mac must build the server in every scope, before any platform tests")
	}
	identity := steps["Resolve unit cache identity"]
	for _, field := range []string{"go env GOVERSION", "go env GOOS", "go env GOARCH", "ImageOS", "go env GOMODCACHE", "go env GOCACHE", `echo "started=$(date +%s)"`} {
		if !strings.Contains(identity.Run, field) {
			t.Fatalf("cache identity missing %s", field)
		}
	}
	// A dropped transfer from the module proxy must not fail a shard outright.
	if download := steps["Download dependencies"]; download.Run != "./scripts/ci-go-mod-download.sh" || download.Shell != "bash" {
		t.Fatalf("module download must go through the retrying script: %#v", download)
	}
	modules, build := steps["Restore unit modules"], steps["Restore unit build cache"]
	for _, step := range []unitStep{modules, build} {
		if step.Uses != "actions/cache/restore@v4" {
			t.Fatal("restore/save must be explicit, not a post-action race")
		}
		if step.ContinueOnError != true {
			t.Fatal("optional cache restore failure must not break test correctness")
		}
		key, ok := step.With["key"].(string)
		if !ok {
			t.Fatal("missing cache key")
		}
		for _, identity := range []string{"steps.unit_cache_identity.outputs.platform", "steps.unit_cache_identity.outputs.go", "hashFiles('go.mod', 'go.sum')"} {
			if !strings.Contains(key, identity) {
				t.Fatalf("missing key identity %s", identity)
			}
		}
	}
	if modules.With["path"] != "${{ steps.unit_cache_identity.outputs.modules }}" || build.With["path"] != "${{ steps.unit_cache_identity.outputs.build }}" {
		t.Fatal("cache paths overlap or ownership changed")
	}
	if !strings.HasPrefix(modules.With["key"].(string), "ori-unit-mod-v1-") || modules.With["restore-keys"] != nil {
		t.Fatal("unbounded module cache fallback")
	}
	prefix := strings.TrimSpace(build.With["restore-keys"].(string))
	// The instrumentation is part of the identity, so race-free and race
	// compilations never restore or overwrite each other.
	if strings.Contains(prefix, "\n") || !strings.HasPrefix(prefix, "ori-unit-build-v2-") || !strings.HasSuffix(prefix, "-${{ env.ORI_UNIT_RACE == '0' && 'norace' || 'race' }}-cover-atomic-${{ matrix.shard }}-") {
		t.Fatal("unbounded build fallback or instrumentation drift")
	}
	wantKey := prefix + "${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}"
	if build.With["key"] != wantKey {
		t.Fatal("immutable build key cannot refresh each successful source/run attempt")
	}
	// Pushes publish; pull requests only restore from their base. A PR's
	// archives are readable by that PR alone and crowded the quota.
	const publisher = " && github.event_name == 'push'"
	for _, pair := range [][2]string{{"Save unit modules", "unit_modules"}, {"Save unit build cache", "unit_build"}} {
		save := steps[pair[0]]
		if save.Uses != "actions/cache/save@v4" || save.If != "success() && steps.unit.outcome == 'success' && steps."+pair[1]+".outcome == 'success' && steps."+pair[1]+".outputs.cache-hit != 'true'"+publisher || save.ContinueOnError != true {
			t.Fatal("failed/cancelled tests could publish cache, or a pull request publishes Linux caches only it can read")
		}
		if save.With["key"] != "${{ steps."+pair[1]+".outputs.cache-primary-key }}" {
			t.Fatal("save key differs from restore primary key")
		}
		if order[pair[0]] <= order["Run unit tests"] {
			t.Fatal("save precedes successful tests")
		}
	}
	// The archive keeps what this run used, trimmed after the tests and just
	// before the save, under exactly the save's condition.
	trim := steps["Trim unused build cache entries"]
	if trim.If != steps["Save unit build cache"].If || trim.Shell != "bash" ||
		trim.Run != `./scripts/ci-trim-go-build-cache.sh "$GO_BUILD_CACHE" "$JOB_STARTED"` ||
		trim.Env["GO_BUILD_CACHE"] != "${{ steps.unit_cache_identity.outputs.build }}" ||
		trim.Env["JOB_STARTED"] != "${{ steps.unit_cache_identity.outputs.started }}" ||
		order[trim.Name] <= order["Run unit tests"] || order[trim.Name] != order["Save unit build cache"]-1 {
		t.Fatalf("build cache trim drifted from its save: %#v", trim)
	}
	unit := steps["Run unit tests"]
	if unit.ID != "unit" || strings.TrimSpace(unit.Run) != "./scripts/run-unit-tests.sh" {
		t.Fatal("unit orchestration drift")
	}
	if order["Restore unit build cache"] >= order["Run unit tests"] || order["Restore unit modules"] >= order["Download dependencies"] {
		t.Fatal("restore occurs after compilation/download")
	}
	publication := steps["Publish successful unit shard"]
	if publication.If != "success() && runner.os == 'Linux'" || publication.Uses != "actions/upload-artifact@v4" || publication.With["name"] != "unit-results-${{ matrix.shard }}" || publication.With["overwrite"] != true || publication.With["if-no-files-found"] != "error" || publication.ContinueOnError == true {
		t.Fatal("successful shard results must be mandatory, isolated and rerunnable")
	}
	for _, file := range []string{"packages.txt", "all-packages.txt", "metadata.txt", "coverage.txt"} {
		if !strings.Contains(publication.With["path"].(string), "/"+file) {
			t.Fatalf("shard results lack %s", file)
		}
	}
	if _, ok := steps["Upload coverage to Codecov"]; ok {
		t.Fatal("partial shard coverage must not be uploaded")
	}
	gateSteps := map[string]unitStep{}
	gateOrder := map[string]int{}
	for i, step := range gate.Steps {
		gateSteps[step.Name], gateOrder[step.Name] = step, i
		if step.ContinueOnError == true && step.Name != "Upload coverage to Codecov" {
			t.Fatalf("required gate %s hides failures", step.Name)
		}
	}
	guard := gateSteps["Require selected unit executions"]
	if gateOrder[guard.Name] != 0 || guard.If != "" || guard.Env["UNIT_RESULT"] != "${{ needs.test-unit-run.result }}" || guard.Env["SCOPE_RESULT"] != "${{ needs.unit-scope.result }}" || guard.Env["MODE"] != "${{ needs.unit-scope.outputs.mode }}" {
		t.Fatal("required gate must reject every non-success result before any other work")
	}
	for _, scope := range []string{"success", "failure", "skipped", "cancelled"} {
		for _, mode := range []string{"full", "affected", "docs", "frontend", "devtools", "candidate", ""} {
			for _, result := range []string{"success", "failure", "skipped", "cancelled"} {
				cmd := exec.CommandContext(t.Context(), "bash", "-c", guard.Run)
				cmd.Env = []string{"SCOPE_RESULT=" + scope, "MODE=" + mode, "UNIT_RESULT=" + result}
				want := scope == "success" && result == "success" && (mode == "full" || mode == "docs" || mode == "frontend" || mode == "affected" || mode == "devtools")
				if got := cmd.Run() == nil; got != want {
					t.Fatalf("gate(%s,%s,%s) = %t; want %t", scope, mode, result, got, want)
				}
			}
		}
	}
	receive := gateSteps["Receive successful unit shards"]
	// Both gates run on Linux, so the Ubuntu-only work keys on the matrix label.
	const ubuntuGate = "needs.unit-scope.outputs.mode == 'full' && matrix.os == 'ubuntu-latest'"
	for _, name := range []string{"Checkout code", "Set up Go"} {
		if gateSteps[name].If != ubuntuGate {
			t.Fatalf("%s must run only in the Ubuntu gate", name)
		}
	}
	if receive.Uses != "actions/download-artifact@v4" || receive.If != ubuntuGate || receive.With["pattern"] != "unit-results-*" || receive.With["merge-multiple"] == true {
		t.Fatal("all separate result manifests must reach the Linux gate")
	}
	merge := gateSteps["Verify complete partition and merge coverage"]
	for _, fragment := range []string{"set -euo pipefail", "./scripts/list-unit-packages.sh", "python3 scripts/unit-shards.py merge --count 4", "--packages", "--directory", "--revision", "git rev-parse HEAD"} {
		if !strings.Contains(merge.Run, fragment) {
			t.Fatalf("coverage aggregation missing %s", fragment)
		}
	}
	if merge.If != ubuntuGate || gateOrder[receive.Name] >= gateOrder[merge.Name] {
		t.Fatal("Linux-only coverage verification must follow artifact download")
	}
	coverage := gateSteps["Upload coverage to Codecov"]
	if coverage.If != ubuntuGate || coverage.Uses != "codecov/codecov-action@v4" || coverage.With["flags"] != "unittests" || coverage.With["file"] != "${{ runner.temp }}/unit-coverage.txt" || coverage.ContinueOnError != true || gateOrder[merge.Name] >= gateOrder[coverage.Name] {
		t.Fatal("Linux coverage upload must follow successful full-suite verification")
	}
	artifacts := steps["Preserve unit timing evidence"]
	if artifacts.If != "always() && steps.unit.outputs.artifact-dir != ''" || artifacts.Uses != "actions/upload-artifact@v4" || artifacts.With["retention-days"] != 7 || artifacts.ContinueOnError != true || !strings.Contains(artifacts.With["name"].(string), "matrix.shard") {
		t.Fatal("timing evidence must survive test failures with bounded retention")
	}
	for _, name := range []string{"test-integration", "test-e2e"} {
		if workflow.Jobs[name].Needs != "test-unit" {
			t.Fatalf("%s no longer depends on unit tests", name)
		}
	}
}

func TestPRUnitScope(t *testing.T) {
	command := exec.CommandContext(t.Context(), "python3", "-B", "../pr-unit-scope.test.py")
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("PR unit scope: %v\n%s", err, output)
	}
}

// Shell behavior is part of the existing Go unit gate, not a manual-only test.
func TestUnitWrapperContract(t *testing.T) {
	command := exec.CommandContext(t.Context(), "bash", "../run-unit-tests.test.sh")
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("unit wrapper contract: %v\n%s", err, output)
	}
}
