package ci

import (
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

const pruneJob = "prune-unit-caches"

func loadCIJobs(t *testing.T) map[string]unitJob {
	t.Helper()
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
	return workflow.Jobs
}

// Unit keys are unique per run, so without pruning every run adds archives
// until GitHub evicts something, which was dev's module cache: every shard
// then downloaded from the module proxy at once. The pruning job may delete
// caches, so it is the only job that does, it runs only where a run publishes
// (a push, or the run the release gate starts on dev, so no pull request run
// holds a deleting token), it runs
// no repository code, and it touches only the unit namespaces on its own ref.
func TestUnitCachePruneIsTheOnlyDeleterAndRunsNoRepositoryCode(t *testing.T) {
	jobs := loadCIJobs(t)
	job, ok := jobs[pruneJob]
	if !ok {
		t.Fatalf("job %s missing", pruneJob)
	}
	if job.Name != "Prune superseded unit caches" || job.RunsOn != "ubuntu-24.04" || !reflect.DeepEqual(job.Needs, []any{"test-unit-run", "macos-run"}) ||
		job.If != "${{ (github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/dev')) && !cancelled() }}" || job.ContinueOnError != nil {
		t.Fatalf("prune job identity, dependency or failure handling changed: %#v", job)
	}
	if !reflect.DeepEqual(job.Permissions, map[string]string{"actions": "write"}) {
		t.Fatalf("prune job permissions = %#v; it needs exactly actions: write", job.Permissions)
	}
	if len(job.Steps) != 1 || job.Steps[0].Uses != "" {
		t.Fatal("the job holding a cache-deleting token must not check out or run anything but its own step")
	}
	step := job.Steps[0]
	wantEnv := map[string]string{"GH_TOKEN": "${{ github.token }}", "GH_REPO": "${{ github.repository }}", "CACHE_REF": "${{ github.ref }}"}
	if !reflect.DeepEqual(step.Env, wantEnv) || step.Shell != "bash" {
		t.Fatalf("prune step env/shell = %#v %q", step.Env, step.Shell)
	}
	for _, want := range []string{`--ref "$CACHE_REF"`, "--key ori-unit-"} {
		if !strings.Contains(step.Run, want) {
			t.Fatalf("prune step must stay scoped (%s):\n%s", want, step.Run)
		}
	}
	for id, other := range jobs {
		for _, s := range other.Steps {
			if id != pruneJob && strings.Contains(s.Run, "cache delete") {
				t.Fatalf("job %s (step %q) deletes caches; only %s may", id, s.Name, pruneJob)
			}
		}
	}
}

// The step keeps the newest archive of each kind (per shard and
// instrumentation, regardless of run or dependency hash) and deletes the rest;
// a refused delete warns and the others still go.
func TestUnitCachePruneKeepsTheNewestArchiveOfEachKind(t *testing.T) {
	jqPath, err := exec.LookPath("jq")
	if err != nil {
		t.Skip("jq not installed; the GitHub runner has it")
	}
	step := loadCIJobs(t)[pruneJob].Steps[0]

	const (
		sum    = "c3703ce866e3f377be3cacbff4057e41b91786a8c785636b08a9763f9d537e41"
		oldSum = "0000000000000000000000000000000000000000000000000000000000000000"
		linux  = "ori-unit-build-v2-linux-amd64-ubuntu24-go1.27.1-"
		mac    = "ori-unit-build-v2-darwin-arm64-macos26-go1.27.1-"
		mods   = "ori-unit-mod-v1-linux-amd64-ubuntu24-go1.27.1-"
		shaA   = "f3f76f29cfcc282be33f58ad3fb16ecabaf42e4f"
		shaB   = "e64c5495495c600092fd6468956c0b895838f568"
	)
	// Listed out of date order: the step must sort by creation, not trust order.
	caches := `[
	 {"id": 12, "key": "` + linux + sum + `-race-cover-atomic-1-` + shaB + `-200-1", "createdAt": "2026-12-09T18:00:00Z"},
	 {"id": 11, "key": "` + linux + sum + `-race-cover-atomic-1-` + shaA + `-100-1", "createdAt": "2026-12-09T17:00:00Z"},
	 {"id": 10, "key": "` + linux + oldSum + `-race-cover-atomic-1-` + shaA + `-90-2", "createdAt": "2026-12-08T17:00:00Z"},
	 {"id": 21, "key": "` + linux + sum + `-race-cover-atomic-2-` + shaA + `-100-1", "createdAt": "2026-12-09T17:00:00Z"},
	 {"id": 33, "key": "` + mac + sum + `-norace-cover-atomic-platform-` + shaB + `-201-1", "createdAt": "2026-12-09T19:00:00Z"},
	 {"id": 31, "key": "` + mac + sum + `-norace-cover-atomic-platform-` + shaA + `-101-1", "createdAt": "2026-12-09T17:00:00Z"},
	 {"id": 32, "key": "` + mac + sum + `-norace-cover-atomic-platform-` + shaA + `-101-2", "createdAt": "2026-12-09T17:30:00Z"},
	 {"id": 41, "key": "` + mac + sum + `-race-cover-atomic-platform-` + shaA + `-102-1", "createdAt": "2026-12-09T16:00:00Z"},
	 {"id": 51, "key": "` + mods + oldSum + `", "createdAt": "2026-12-01T10:00:00Z"},
	 {"id": 52, "key": "` + mods + sum + `", "createdAt": "2026-12-09T10:00:00Z"}
	]`

	work := t.TempDir()
	cachesPath := filepath.Join(work, "caches.json")
	logPath := filepath.Join(work, "gh.log")
	for path, body := range map[string]string{cachesPath: caches, logPath: ""} {
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// A stub gh: "cache list" applies the step's --jq to the fixture as gh
	// would (raw strings) and logs its other arguments; "cache delete" logs
	// the id and refuses STUB_REFUSE.
	bin := t.TempDir()
	stub := `#!/bin/sh
if [ "$1 $2" = "cache list" ]; then
	shift 2
	expr=""
	while [ $# -gt 0 ]; do
		case "$1" in
		--jq) expr="$2"; shift 2 ;;
		*) printf 'list-arg %s\n' "$1" >>"$STUB_LOG"; shift ;;
		esac
	done
	exec jq -r "$expr" "$STUB_CACHES"
fi
if [ "$1 $2" = "cache delete" ]; then
	printf 'delete %s\n' "$3" >>"$STUB_LOG"
	[ "$3" != "$STUB_REFUSE" ]
	exit
fi
exit 9
`
	if err := os.WriteFile(filepath.Join(bin, "gh"), []byte(stub), 0o600); err != nil {
		t.Fatal(err)
	}
	// #nosec G302 -- the stub must be executable; it lives in this test's private temp directory.
	if err := os.Chmod(filepath.Join(bin, "gh"), 0o700); err != nil {
		t.Fatal(err)
	}

	env := []string{
		"PATH=" + bin + ":" + filepath.Dir(jqPath) + ":/usr/bin:/bin",
		"STUB_LOG=" + logPath, "STUB_CACHES=" + cachesPath, "STUB_REFUSE=31",
		"GH_TOKEN=token", "GH_REPO=owner/repo", "CACHE_REF=refs/heads/dev",
	}
	out, status := bashCI(t, step.Run, env, step.Shell)
	if status != 0 {
		t.Fatalf("a refused delete must not fail the job (status %d):\n%s", status, out)
	}
	logged, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	var deleted, listArgs []string
	for line := range strings.SplitSeq(strings.TrimSpace(string(logged)), "\n") {
		if id, ok := strings.CutPrefix(line, "delete "); ok {
			deleted = append(deleted, id)
		} else if arg, ok := strings.CutPrefix(line, "list-arg "); ok {
			listArgs = append(listArgs, arg)
		}
	}
	slices.Sort(deleted)
	// Shard 1: 12 is newest (10 has an older dependency hash). Shard 2: one.
	// macOS race-free: 33 is newest; the race build (41) is another kind.
	// Modules: 52 is newest.
	if want := []string{"10", "11", "31", "32", "51"}; !slices.Equal(deleted, want) {
		t.Fatalf("deleted %v, want %v\n%s", deleted, want, out)
	}
	if !strings.Contains(out, "::warning title=Unit cache not pruned::") || !strings.Contains(out, "Deleted superseded") {
		t.Fatalf("a refused delete must warn and the rest must be reported:\n%s", out)
	}
	if args := strings.Join(listArgs, " "); !strings.Contains(args, "--ref refs/heads/dev") || !strings.Contains(args, "--key ori-unit-") {
		t.Fatalf("the listing must be scoped to this ref and the unit namespaces: %s", args)
	}
}

// Shell behaviour of the download retry and the build cache trim.
func TestCIGoCacheScripts(t *testing.T) {
	command := exec.CommandContext(t.Context(), "bash", "../ci-go-cache-scripts.test.sh")
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("CI Go cache scripts: %v\n%s", err, output)
	}
}
