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

type unitMatrix struct {
	OS        []string `yaml:"os"`
	GoVersion []string `yaml:"go-version"`
	Shard     []string `yaml:"shard"`
}

type unitJob struct {
	Outputs         map[string]string `yaml:"outputs"`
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
	// The third trigger is the run the release gate starts on dev in place of a
	// push. Only someone who may write to the repository can start one, it runs
	// the chosen ref's own workflow, and it takes no input that could change
	// what a run tests.
	requested, startable := workflow.On["workflow_dispatch"]
	if len(workflow.On) != 3 || workflow.On["push"] == nil || workflow.On["pull_request"] == nil || !startable || requested != nil {
		t.Fatal("unit cache must not add privileged triggers/promotion, and a requested run takes no input")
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
	if !reflect.DeepEqual(gate.Needs, []any{"local-gate", "unit-scope", "test-unit-run", "macos-run"}) || gate.If != "${{ always() }}" {
		t.Fatal("required gate must report failure for failed, cancelled or skipped executions")
	}
	job := workflow.Jobs["test-unit-run"]
	scope := workflow.Jobs["unit-scope"]
	if scope.Env["FAST_PR"] != "${{ github.event_name == 'pull_request' && github.base_ref == 'dev' && !startsWith(github.head_ref, 'release/') && !startsWith(github.head_ref, 'release-') }}" || job.Needs != "unit-scope" || job.If != "needs.unit-scope.outputs.mode == 'full'" {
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
	// Lint must still report independently of (possibly slow) affected tests:
	// it waits for the local gate's answer and for nothing else.
	lint := workflow.Jobs["lint"]
	if lint.Name != "Lint" || lint.If != hostedTests || lint.Needs != "local-gate" || !reflect.DeepEqual(lint.Env, scope.Env) {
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
	wantExecution := unitMatrix{Shard: []string{"1", "2", "3", "4"}}
	if !reflect.DeepEqual(job.Strategy.Matrix, wantExecution) || job.RunsOn != "ubuntu-24.04" || job.Name != "Unit execution (ubuntu-latest, ${{ matrix.shard }})" {
		t.Fatal("full scope needs exactly the four Linux shards")
	}
	if job.Env["ORI_UNIT_SHARD"] != "${{ matrix.shard }}" || job.Env["ORI_UNIT_SHARD_COUNT"] != "4" || job.Env["ORI_SKIP_CACHE_PRUNE"] != "1" || job.Env["ORI_UNIT_RACE"] != "1" {
		t.Fatal("Linux shard, race or cache ownership drift")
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
	if strings.Contains(prefix, "\n") || !strings.HasPrefix(prefix, "ori-unit-build-v2-") || !strings.HasSuffix(prefix, "-${{ env.ORI_UNIT_RACE == '0' && 'norace' || 'race' }}-cover-atomic-${{ env.CACHE_SHARD }}-") {
		t.Fatal("unbounded build fallback or instrumentation drift")
	}
	wantKey := prefix + "${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}"
	if build.With["key"] != wantKey {
		t.Fatal("immutable build key cannot refresh each successful source/run attempt")
	}
	// Pushes publish, and so does the run the release gate starts on dev in
	// place of a push; pull requests only restore from their base. A PR's
	// archives are readable by that PR alone and crowded the quota, and so
	// would those of a run started by hand on any other branch.
	const publisher = " && (github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/dev'))"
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
	for _, file := range []string{"packages.txt", "all-packages.txt", "metadata.txt", "results.txt", "coverage.txt"} {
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
	wantEnv := map[string]string{
		"MODE": "${{ needs.unit-scope.outputs.mode }}", "SCOPE_RESULT": "${{ needs.unit-scope.result }}",
		"TARGET": "${{ matrix.os }}", "LINUX": "${{ needs.test-unit-run.result }}",
		"MACOS": "${{ needs.macos-run.result }}", "PLATFORM": "${{ needs.macos-run.outputs.platform }}",
		"BUILD": "${{ needs.macos-run.outputs.build }}", "LOCAL": "${{ needs.local-gate.outputs.passed }}",
		"HOSTED": "${{ needs.local-gate.outputs.hosted }}",
	}
	if gateOrder[guard.Name] != 0 || guard.If != "" || !reflect.DeepEqual(guard.Env, wantEnv) {
		t.Fatal("required gates must read the executor results and raw outcomes first")
	}
	// Where the local gate answers for the whole pull request no unit job was
	// asked for. Both labels then pass only if none of them ran: a scope, a
	// shard or a Mac that ran anyway, or was lost, is judged, not waved through.
	// That takes the owner's result and the selector's explicit "false"; either
	// one alone leaves the gates judging as before.
	for _, target := range wantMatrix.OS {
		none := map[string]string{"MODE": "", "SCOPE_RESULT": "skipped", "TARGET": target, "LINUX": "skipped", "MACOS": "skipped", "PLATFORM": "", "BUILD": "", "LOCAL": "true", "HOSTED": "false"}
		checkGate(t, guard, none, true)
		for _, key := range []string{"SCOPE_RESULT", "LINUX", "MACOS"} {
			for _, ran := range []string{"success", "failure", "cancelled", ""} {
				none[key] = ran
				checkGate(t, guard, none, false)
			}
			none[key] = "skipped"
		}
		for _, answer := range [][2]string{{"true", ""}, {"true", "true"}, {"", "false"}, {"false", "false"}, {"success", "false"}} {
			none["LOCAL"], none["HOSTED"] = answer[0], answer[1]
			checkGate(t, guard, none, false)
		}
	}
	// A pull request whose head carries the local gate's result skips the Mac,
	// which then publishes no outcomes. Only that skip is accepted in its place;
	// without it, or with a Mac that was lost, the gates judge as before.
	for _, target := range wantMatrix.OS {
		for _, mode := range []string{"full", "affected", "docs", "frontend", "devtools", "candidate", ""} {
			linux := "skipped"
			if mode == "full" {
				linux = "success"
			}
			valid := mode != "candidate" && mode != ""
			withoutMac := mode == "full" && target == "ubuntu-latest"
			env := map[string]string{"MODE": mode, "SCOPE_RESULT": "success", "TARGET": target, "LINUX": linux, "MACOS": "skipped", "PLATFORM": "", "BUILD": "", "LOCAL": "true"}
			checkGate(t, guard, env, valid)
			for _, local := range []string{"", "false", "success"} {
				env["LOCAL"] = local
				checkGate(t, guard, env, withoutMac)
			}
			env["LOCAL"] = "true"
			for _, mac := range []string{"failure", "cancelled", ""} {
				env["MACOS"] = mac
				checkGate(t, guard, env, withoutMac)
			}
			env["MACOS"] = "skipped"
			for _, lost := range []string{"failure", "cancelled", "skipped", ""} {
				if lost == linux {
					continue
				}
				env["LINUX"] = lost
				checkGate(t, guard, env, mode == "full" && target == "macos-latest")
			}
			env["LINUX"], env["SCOPE_RESULT"] = linux, "failure"
			checkGate(t, guard, env, false)
		}
	}
	for _, target := range wantMatrix.OS {
		for _, mode := range []string{"full", "affected", "docs", "frontend", "devtools", "candidate", ""} {
			linux, platform := "skipped", "skipped"
			if mode == "full" {
				linux, platform = "success", "success"
			}
			env := map[string]string{"MODE": mode, "SCOPE_RESULT": "success", "TARGET": target, "LINUX": linux, "MACOS": "success", "PLATFORM": platform, "BUILD": "success"}
			checkGate(t, guard, env, mode != "candidate" && mode != "")
			for key, good := range env {
				if key == "TARGET" || key == "MODE" {
					continue
				}
				for _, bad := range []string{"success", "failure", "skipped", "cancelled", ""} {
					if good == bad {
						continue
					}
					env[key] = bad
					independent := mode == "full" && (key == "BUILD" || (target == "ubuntu-latest" && (key == "MACOS" || key == "PLATFORM")) || (target == "macos-latest" && key == "LINUX"))
					checkGate(t, guard, env, independent)
				}
				env[key] = good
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
	if artifacts.If != "always() && steps.unit.outputs.artifact-dir != ''" || artifacts.Uses != "actions/upload-artifact@v4" || artifacts.With["retention-days"] != 7 || artifacts.ContinueOnError != true || !strings.Contains(artifacts.With["name"].(string), "env.CACHE_SHARD") {
		t.Fatal("timing evidence must survive test failures with bounded retention")
	}
	for _, name := range []string{"test-integration", "test-e2e"} {
		if !reflect.DeepEqual(workflow.Jobs[name].Needs, []any{"local-gate", "test-unit"}) {
			t.Fatalf("%s no longer depends on unit tests", name)
		}
	}
}

func checkGate(t *testing.T, step unitStep, env map[string]string, want bool) {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), "bash", "-eo", "pipefail", "-c", step.Run)
	for k, v := range env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	if got := cmd.Run() == nil; got != want {
		t.Fatalf("%s(%v) = %t; want %t", step.Name, env, got, want)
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
