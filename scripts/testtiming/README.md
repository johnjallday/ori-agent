# Unit-test feedback and cache evidence

`../run-unit-tests.sh` runs the existing package selector once, captures one
fresh `go test -json -short -race -timeout 30m -count=1 -covermode=atomic` run,
and summarizes it with this standard-library-only tool. `RUNNER_OS=macOS`
selects `--platform`; all other values select the full suite by default.
`ORI_UNIT_SHARD=1 ORI_UNIT_SHARD_COUNT=4` selects one deterministic partition of
that full list. Both variables are required; invalid/empty partitions and
sharding the Darwin subset are errors. Race, short, fresh execution, atomic
coverage and the per-package timeout remain identical on every shard. No test
exclusion or retry is added.

`ORI_UNIT_RACE=0` drops `-race`, and only the Darwin subset may set it (any other
scope refuses it before running a test). CI sets it on macOS for pull requests:
the race detector was most of that leg's ~13 minutes, and the Ubuntu shards
already run every package, the platform ones included, under it. Pushes to dev
and release branches keep it on macOS too. The recorded `flags=` line is what
actually ran.

For full scope, `test-unit-run` starts four Ubuntu partitions. A separate
`macos-run` acquires one Mac for all scopes. It builds the server, runs the
Darwin subset only in full scope and runs the offline adapter contract unless
a successful classification explicitly exempts it. Build, platform and adapter
steps continue so each can report its own raw outcome. The build and adapter
checks run on pinned Linux and require both the executor and their own step to
succeed. No second Mac is needed for the adapter or for reporting.

Both `Unit Tests (OS, go.mod)` checks run on pinned Linux and require successful
scope selection. The Mac gate requires successful native execution and its
platform test result on full runs. The Ubuntu gate independently requires all
Linux executions. On a fast PR both gates verify the intentional unit omissions
and the required Mac build. Missing outputs, cancellations and unexpected
skips cannot pass.

After a successful Linux shard, `unit-shards.py record` compares package
completions in `events.json` with the assigned packages. Every package must
emit coverage unless Go reports no statements or no test files. A cached,
failed, repeated or missing result fails the step. The required `results.txt`
contains the SHA-256 of the atomic profile and the sorted observed packages.
The Linux gate re-enumerates the canonical list and checks each assignment,
revision, flags, successful exit, observed results and digest before merging.
It rejects absent or extra artifacts, duplicated packages or coverage blocks,
foreign coverage and malformed profiles.
Only the merged Linux profile is sent to Codecov, never partial shard/Darwin
coverage. Codecov delivery remains best-effort, but partition verification and
successful-shard artifact transfer are required parts of the gate.

To replay aggregation, use a Linux checkout of the exact tested revision
and download the four successful `unit-results-N` directories from a single
run into an otherwise empty directory. From that checkout, set `RESULTS`
to the directory and run the same verifier as CI.

```bash
set -euo pipefail
out=$(mktemp -d)
./scripts/list-unit-packages.sh > "$out/packages.txt"
python3 scripts/unit-shards.py merge --count 4 --directory "$RESULTS" \
  --packages "$out/packages.txt" --revision "$(git rev-parse HEAD)" > "$out/coverage.txt"
go tool cover -func="$out/coverage.txt" | tail -1
```

For the negative cases, `python3 -B scripts/unit-shards.test.py -v` removes
and corrupts files in disposable artifacts. `make test-unit-tools` additionally
exercises the Mac cancellation, missing outcome and provider eligibility paths.

`../unit-shards.py` uses deterministic longest-processing-time placement with
stable ties. `../unit-shard-weights.json` contains rounded-up package seconds
(only packages above the 10-second default) with that default for every other or
new package. Weights affect placement, not selection: the authoritative list
remains `list-unit-packages.sh`. Package times overlap and are not predicted
shard wall times.

### Four or six Linux jobs (provisional weights, 2026-12-11)

Use the median package `Elapsed` from seven successful first attempts on
Go 1.27.1, each with all 228 packages. PR runs were 48852438695, 48843337990,
48703226663 and 48685489253. Pushes to `dev` were 48857397677, 48782248312 and
48689122914. Before rounding up, scale only the five changed packages by their
[local whole-package after/before ratios](../../internal/testutil/testdb/README.md#ordinary-service-and-handler-fixtures-2026-12-11).
Those ratios are estimates for Linux. Refresh from fresh hosted runs once
available, using the `weights` command in `unit-shards.py`.

All 28 jobs peaked at four concurrent packages. For each run, schedule packages
in weight order onto four slots per job, using that run's individual elapsed
times with the five adjustments. Add observed time outside the package span
(including setup, compilation and cache transfer). Keep observed job creation,
queue, other checks, Mac execution and downstream time, allowing the full
eligible adapter duration on the shared Mac. Give two hypothetical extra jobs
that run's median overhead and warm caches.

| Event | Jobs | Estimated median slowest Linux job | Estimated median workflow including queues |
| --- | ---: | ---: | ---: |
| PR | 4 or 6 | 1,356 s | 1,421 s |
| Push to `dev` | 4 or 6 | 1,308 s | 1,554 s |

Keep four. Six did not shorten the modeled critical path in any replay.
`internal/server` alone took a median 1,216.5 seconds. Each extra job needs
another runner and cache transfer. Existing warm restores took 6–18 seconds
for roughly 512–650 MB per job, with queues of 1–3 seconds. The two new build
cache keys would start cold. Actual queue pressure, cold runs, and hosted
post-change comparisons are **NOT RUN**. Collect at least three comparable
runs per side and event, separate warm and cold runs and report first-attempt
elapsed from creation to completion and the retry fraction separately.

### Initial local trial (2026-10-13)

The actual wrapper ran all four shards concurrently on a shared 10-core Darwin
arm64 host, Go 1.26.0, with `GOMAXPROCS=2` per shard and existing local build
caches. Every one of the 192 selected packages completed exactly once:
191 passed, one failed. Shard wall times (including compilation/reporting) were
801.61 / 643.96 / 729.59 / 610.95 seconds; overall 801.61 seconds. This is a local
correctness trial, **not** an Ubuntu CI speedup comparison.

The only failing test was
`internal/server/TestAssistantOperations_RealHostConcurrentSavesAndStartsStayAtOne`:
a background task wrote after database shutdown and temporary-directory cleanup
reported `directory not empty`. The same failure appears in pre-change CI run
[38335452618](https://github.com/johnjallday/ori-agent/actions/runs/38335452618).
No assertion was removed or retry added. Real aggregation checks rejected both
the absent failed shard and its unsuccessful metadata, emitting no coverage.
The trial is **not green**; resolve the separate shutdown failure before relying
on a green full-suite result. Hosted cold/warm cache and timing trials remain
**NOT RUN**.

## Reporting and failure behavior

The wrapper builds the reporter, uses `run-test-command.sh` for sandbox
ownership/cleanup, and creates a **separate, new, private** `ori-unit.*` evidence
directory (mode 0700). `ORI_UNIT_ARTIFACT_PARENT` and then `RUNNER_TEMP` take
precedence. Without either, local linked worktrees on `<type>/<name>` branches
use the gitignored `.tmp/unit-reports/` at the worktree root. Reports stay
available after failed tests and disappear when `wt done` removes that tree.
CI and other checkouts keep using `TMPDIR` (or `/tmp`) as the fallback.
This does not move or delete reports left by earlier runs in system temp.
The wrapper does not change the caller's umask or test
filesystem permissions. It prints that path and sets the `artifact-dir` action
output. It never overwrites/removes a caller's directory. Raw JSON, stderr, coverage, package
selection, metadata and summaries are retained; the reporter executable is not
uploaded. CI attempts diagnostic timing-artifact upload with seven-day
retention; its failure is non-gating, while the inline step summary remains.
The separate successful-shard result upload is mandatory for aggregation. Local evidence
remains at the printed path until you remove it or its worktree; this is
not an OS sandbox, and existing tests remain responsible for fixture isolation.

Successful migration chatter stays in JSON instead of flooding the job log.
Failed-test and package output gets bounded diagnostic tails, with raw artifacts
as the complete source. Diagnostics quote control characters so test output
cannot become GitHub workflow commands; Markdown names escape HTML/table syntax.
Records up to 16 MiB are accepted (not Scanner's default 64 KiB). Larger records,
malformed JSON, missing completions and I/O failures are errors, not fake passes.
Unknown JSON fields are tolerated. Build failures, timeouts and incomplete
streams still produce summaries. Top-level and nested timings are separate,
**not additive**; cached-result replays are excluded from execution counts and
slow-test rankings. Package times overlap and must not be summed as job time.

The original nonzero test exit status wins over a reporter failure. A reporter
failure also fails an otherwise successful command. SIGINT/SIGTERM return
130/143; the wrapper signals only the process group it created for the existing
runner and its test descendants. The test stream is captured *inside* that
runner, so cleanup messages cannot corrupt JSON. No `tee`/pipeline can hide the
Go exit status. A fresh `-count=1` execution is mandatory even with a warm build
cache; a restored successful test result is never evidence of faster execution.

```sh
make test-unit-tools                  # reporter, shell, Python partition/merge and YAML contracts
GOTOOLCHAIN=go$(awk '/^go /{print $2}' go.mod) go test -race ./scripts/testtiming ./scripts/ci
# Re-summarize existing, pure go-test JSON without executing tests:
go run ./scripts/testtiming < events.json > summary.md
```

The wrapper's metadata distinguishes reporter-build wall seconds from the test
command's wall seconds (which includes any compilation). Go package/test events
report execution separately. Cache action logs and GitHub job timestamps supply
restore/save/transfer/setup and whole-job time; the reporter cannot infer those.
For compile-only experiments, use a **separate** `go test -run '^$' -exec true`
invocation against the same selected packages/instrumentation. Record whether
that invocation warmed the cache before the measured execution. Use only owned
caches; never clear another session's shared cache to manufacture a cold run.

### Local cache diagnostics

For local full units, the report checks the package results against the run order
and shows which of the 20 heaviest selections ran, failed, skipped or replayed.
For affected units, read Go's per-package output. Use `ORI_UNIT_TEST_CACHE=0`
to force fresh tests. To investigate a miss, run the same command twice with
`GODEBUG=gocachetest=1` both times and compare test IDs and input IDs in the
private `stderr.txt`. Changing GODEBUG itself changes the inputs. A different
binary, toolchain, test flag, environment read or fixture can invalidate a result.

The local unit gate takes its own numbered, private `ori-test-ci.N` slot. Node
and other test runs can take `ori-test-run.0` without changing the unit tests'
TMPDIR and GOTMPDIR. Kept or concurrent unit slots still force a different path.
The reset fixture blanks inherited variables with `t.Setenv`, which looks up
each previous value. That makes even changing launcher IDs inputs to Go. The
local unit wrapper removes only `CODEX_TOOL_CALL_ID`, `CODEX_SESSION_ID` and
`CODEX_THREAD_ID` before testing. It never edits Go's input log or reuses a
test directory. A test depending on one of these IDs should set it explicitly.

### Local disk limits

Run `make cache-report` to see available space, the managed cache size, how
much the next pass could reclaim and the expired temporary folders. Run
`make prune-test-cache` for an immediate idle pass. Neither command deletes
from the user-wide Go cache, module downloads, browser installations or model
folders. A pre-existing default Go cache can still take considerable space.
Go normally ages its unused entries out after about five days of inactivity,
on a subsequent Go command.

Local CI, the main demo launchers and the Mac's `make build`, Go test and
focus targets share one cache across worktrees. Its directory is
`ori-agent-go-v1` under `$XDG_CACHE_HOME`, falling back to `~/Library/Caches`
on macOS or `~/.cache` elsewhere. A shell-supplied `GOCACHE` or
`GOCACHEPROG` keeps its own policy. Hosted jobs keep their existing caches.
For a manual Go command use `python3 -B scripts/local_cache.py run go test ./internal/version`
to take the same lease. Do not point a bare Go command at the managed cache.
Raw Go commands otherwise continue to use Go's normal settings.

- A managed command holds a shared lock through execution. At most once per
  30 minutes under normal conditions, the next idle command takes the exclusive
  lock and measures the cache. At 120 GiB it removes the oldest entries toward
  80 GiB. The previous 12 hours of use plus an hour for Go's timestamp precision
  are protected, so this is a soft limit. Other worktrees can keep building
  together. A queued request holds no cache lock.
- Below 50 GiB free, maintenance is attempted immediately, even for a smaller
  cache. CI checks the checkout, cache and temporary volumes before the gates,
  after unit queue admission and before README capture. Below 20 GiB after
  maintenance it exits unsuccessfully. Free space and retry the original
  command. No test count, worker limit or delivery requirement changes.
  `ORI_SKIP_CACHE_PRUNE=1` disables cleanup but leaves disk checks in place.
- Each pass also expires idle, marked revision binaries, abandoned `wt demo`
  folders, fresh spec sandboxes and goal test folders after 72 hours. Each
  launcher holds its own marker lock. Older unmarked folders, explicitly
  kept demos, standalone demo profiles, numbered CI slots and third-party
  scratch directories stay outside this sweep. The revision build discards its
  exported source after linking. Reusing a marked spec folder renews its age.

Go stores test input logs alongside compiled packages. In one local sample,
a 254 MiB `internal/sessionhttp` package log recorded 2.85 million file
status checks. Each fresh run can record new fixture paths. Treat these
logs as cache entries during idle maintenance and preserve Go's input
tracking while running tests.

### Local package parallelism

Use `ORI_UNIT_TEST_PARALLEL=N` for an explicit positive concurrency limit.
The local default stays at half the online CPUs with a minimum of two, or
two when the CPU count is unavailable. Hosted jobs retain their own settings.

On 2026-12-11, ten bounded Go tests on Darwin arm64 (10 CPUs, Go 1.27.1)
ran with a warm build cache, `-short -race -count=1 -covermode=atomic`, in
three interleaved rounds per condition. Times below are elapsed seconds
per command, excluding warm-up and queueing. The busy condition added two
CPU workers. Other activity on the shared machine varied in both conditions.

| Packages | No added load, median (range) | Busy, median (range) |
| --- | --- | --- |
| 3 | 12.66 (10.90–13.97) | 10.73 (10.35–11.75) |
| 5 | 11.86 (10.18–14.12) | 12.88 (11.04–14.11) |
| 6 | 14.37 (11.55–20.76) | 11.70 (9.66–11.81) |

All 18 commands passed without timeouts. Overlapping ranges and different
winners give insufficient evidence to adjust the default based on load.
These samples cannot predict full-suite duration.

### SQLite and the race detector

`modernc.org/sqlite/lib` is SQLite's C source translated to Go, with its C
runtime (`modernc.org/libc`) and allocator (`modernc.org/memory`) beside it. To
`-race` it is ordinary Go, so every memory access SQLite makes is followed. A
cgo build of SQLite is never instrumented.

The local gate (`ci_local_race_skip` in `../ci-local.sh`) compiles those three
without race instrumentation, by giving each its own `-gcflags=<pattern>=-race=false`
after `-race`. Ori's packages, the standard library, `database/sql` and the Go
driver `modernc.org/sqlite` keep it. Not reported any more: a race between two
accesses that are both inside the library, and one between Ori's code and the
library on memory they share directly, such as a byte slice changed while a
statement reads it. Hosted runs are unchanged: every push, and every pull
request that takes the Linux matrix, instruments the library as before.
`ORI_UNIT_RACE_SQLITE=1` does so locally. `run-unit-tests.sh` refuses the
underlying `ORI_UNIT_RACE_SKIP` for a shard or the macOS platform leg.

Compiled packages and cached test results differ between the two settings, so
the first gate after switching compiles every package that depends on SQLite
again, and a hand-run `go test -race` shares the gate's results only when it
passes the same three flags.

Measured 2026-12-22 on Apple M5, 10 CPUs, Darwin arm64, Go 1.27.5, with other
worktrees' gates running throughout. `BenchmarkOpenFresh` and
`BenchmarkOpenClone` in `internal/testutil/testdb`, `-short -race -benchtime=3x
-count=2 -p 2` at low priority, the two settings minutes apart; seconds per
database, both samples:

| | Library instrumented | Not instrumented |
| --- | --- | --- |
| Fresh, in memory (123 migrations) | 4.67, 5.88 | 0.53, 0.56 |
| Fresh, file | 5.18, 5.39 | 0.62, 1.04 |
| Clone of the migrated image | 0.19, 0.22 | 0.029, 0.035 |
| Whole benchmark command | 70.5 | 10.5 |

One recorded full local suite (230 packages, 2,098 s on five workers) logged
`Running database migrations` 1,196 times in 65 packages.

### Sharing compiled packages between worktrees

Go's build cache keys a package outside GOROOT on the directory it is compiled
in (`dir <path>` in `buildActionID`, `cmd/go/internal/work/exec.go`), because
the object file records that path. Every worktree is a different directory, so
each compiled all of Ori's packages again, and only the standard library and
the module cache were shared. With `-trimpath` the key holds the module path
instead, and worktrees whose sources and dependencies match share the result.

The local gate passes `-trimpath` to the full and the affected run
(`ci_local_trimpath` in `../ci-local.sh`). `ORI_UNIT_TRIMPATH=0` turns it off.
Hosted runs are unchanged: a runner builds in the same directory every time,
and `run-unit-tests.sh` refuses `ORI_UNIT_TRIMPATH=1` for a shard or the macOS
platform leg.

What changes for a test:

- `runtime.Caller`, panics and `debug.Stack` name files by module path
  (`github.com/johnjallday/ori-agent/internal/mcp/x_test.go`), not by
  directory. A test that needs the repository walks up from its working
  directory to `go.mod`; `go test` starts every test binary in its package
  directory. `t.Errorf` output is unchanged: it never printed the directory.
- Compiled packages differ from a hand-run `go test -race`, which shares the
  gate's packages and cached results only with `-trimpath` and the three
  `-gcflags` above.
- A test result is shared between worktrees only when the test reads no file
  inside the checkout: Go keys a cached result on each such file's full path.

Measured 2026-12-22 on Apple M5, 10 CPUs, Darwin arm64, Go 1.27.5. Two
checkouts of one commit, all 236 unit packages, the gate's flags with
`-count=1 -run '^$' -p 5`: every test binary is compiled, linked and started,
and no test runs. Each command held the unit queue's lock, so no other suite
ran beside it. A private, empty `GOCACHE` per column:

| | Today's flags | With `-trimpath` |
| --- | --- | --- |
| First checkout, empty cache | 322 s | 286 s |
| Second checkout, same commit | 304 s | 105 s |
| Cache after the first checkout | 3.1 GB | 3.1 GB |
| Cache after the second | 5.2 GB | 3.1 GB |

The 105 s that remain are linking and starting 204 test binaries; Go does not
cache a test binary. Two checkouts of one commit are the best case: a branch
shares a package only while that package and everything it imports are
unchanged, so a change low in the import graph is compiled again above it.

### What the two heaviest packages spend their time on

Measured 2026-12-23 on Apple M5 (4 performance and 6 efficiency cores),
Darwin arm64, Go 1.27.5, the local gate's flags, `a02a8f6bb`.

**The suite is bound by its total work, not by its two longest packages.** In
one full local run the 234 package run times summed to 4,391 s inside a 986 s
stream, so all five workers were busy from the first minute to the last.
`internal/projectlibrary` (778 s) and `internal/server` (711 s) were a third
of that work. The same two packages run side by side on a quieter machine,
with nothing else from the suite beside them, took 466 s and 439 s: a package
runs about 1.6 times slower inside a full run than nearly alone.

Inside each package almost all the time is tests that run one after another:

| | `projectlibrary` | `server` |
| --- | ---: | ---: |
| Top-level tests | 632 | 953 |
| Serial tests, durations summed | 679 s of 778 s | 651 s of 711 s |
| Parallel tests, wall | 8 in 60 s | 79 in 32 s |
| Serial tests of 1 to 5 s | 144, 276 s | 237, 450 s |

Two costs were work only the real application needs, and both are gone:

- **A test server pinned the Time Machine reader's helper image.** Every
  `backuprecovery.NewService` on darwin/arm64 verifies this program's own
  image for the Time Machine reader, which reads and hashes the whole
  executable twice. The race and coverage build of the server test binary is
  247 MB, and the package builds 389 servers in a run. The check runs only on
  darwin/arm64 and only after the OS build matches the one
  `timemachine_reader_darwin_arm64.go` pins, so the Linux shards never paid
  it. The fixture now sets `ServiceOptions.NoTimeMachine`
  (`tryBuildFixtureServer` in `internal/server/server_fixture_test.go`), and
  `TestOnlyTheFixtureLeavesTheTimeMachineReaderOut` keeps one build with it.
- **Every save forced the drive to flush.** Go's `(*os.File).Sync` is
  `F_FULLFSYNC` on macOS. The workspace store's save (temporary file, sync,
  rename, sync of the directory) took 9 to 12 ms here with the two syncs and
  0.14 ms without them. One run made 22,946 syncs in `projectlibrary` and
  14,133 in `server`; 21,640 and 7,842 of them were that save. Those stores
  now call `durable.Sync` (`internal/durable`), which does nothing in a test
  binary.

Both packages side by side, each in its own `go test` command, one variant at
a time, the unit queue's lock held (no other suite; other work on the machine
varied, and the unchanged `projectlibrary` in the third row shows by how much):

| Variant | `projectlibrary` | `server` |
| --- | ---: | ---: |
| As it was | 466 s | 439 s |
| Every `(*os.File).Sync` left out | 417 s | 407 s |
| No Time Machine reader in fixture servers | 562 s (unchanged code) | 368 s |

Before and after test binaries of one package started at the same moment, at
low priority beside another session's gate, so both saw the same machine. In
the first and third rows the Mac went to sleep after the "after" binary
finished and before the "before" one did, so the row says how far the
"before" binary had got at that moment, and its serial tests' durations summed
(the tests' own clock, which stands still during sleep):

| Pair | Before | After |
| --- | --- | --- |
| `server`: Time Machine reader left out | 683 of 874 serial tests done at 594 s; serial tests 805 s in all | all 954 tests in 594 s |
| `server`: then syncs through `durable.Sync` | all tests in 555 s | all tests in 479 s |
| `projectlibrary`: syncs through `durable.Sync` | 551 of 624 serial tests done at 675 s; serial tests 701 s in all | all 632 tests in 675 s; serial tests 595 s |

What is left in `projectlibrary` has no single cause. Its tests read, change
and write `workspace.json` through the real store under the race detector,
and 425 of its 632 tests take between 0.2 and 5 s each. One test,
`TestArrangementPopulatedFlow_InvestigateReviewApplyRestart`, took 95 s.

How the costs were found, for the next package:

- `go test -json` events give each test's duration and whether it paused
  (`pause` and `cont` mark a parallel test). Summing package run times
  against the stream's length says whether the workers were ever idle.
- A CPU profile (`-cpuprofile`, with `-o` to keep the binary) found the
  helper check. It also showed 48 s inside directory opens that a direct
  timing put at 10 microseconds each: on macOS the profile gives system calls
  more than their share. Confirm a lead by removing the cost and timing the
  package again.
- `go test -overlay` can replace a file of the standard library for one
  build. A copy of `os/file_posix.go` that counted `Sync` by caller, in a
  private `GOCACHE`, gave the per-site counts above.
- On a machine that other sessions share, compile the before and the after
  test binary (`go test -c`) and start both at once from the package
  directory through `run-test-command.sh`. Both see the same load.

The twelve next-heaviest packages, run once with the stores above already
converted, made 2,194 more direct syncs, 1,784 of them in
`internal/resetstate`. Those calls are unchanged.

### Adaptive local unit queue

**Keep serialization for ordinary runs.** When expecting contention, set
`ORI_CI_LOCAL_ADAPTIVE=1` in **each** participating shell before `make ci-local`,
`make ci-local-quick` or `wt pr`. Unset it (or use `0`) to run alone. This only
changes local package scheduling, not which tests run, cache eligibility, race
or coverage flags, or the checks required to push.

- On Macs with at least ten CPUs, the opt-in budget is six package workers.
  `ORI_CI_LOCAL_BUDGET=5` is the smaller trial setting; the lowest participating
  budget wins. Each full gate gets up to three workers, affected up to two,
  possibly fewer if slots are occupied. At most two gates run when any is full,
  or three when all are affected. `ORI_UNIT_TEST_PARALLEL=N` requests exactly
  N: wait for room, run alone if oversized. A grant is fixed through exit.
  `go test -p` counts package/build workers, **not** reserved cores. Each binary
  still has its own `-parallel` (normally GOMAXPROCS) and can start children.
- Adding a gate requires three consecutive CPU intervals of at least a second
  each with **at least 30% idle in each**, normal VM pressure and nominal
  thermal state. A changed set of running gates or gap over five seconds
  restarts sampling. A memory warning pauses even the first admission. Raised
  thermal state or missing/unreliable readings allow only serialized execution.
  Pressure never kills or resizes a running command.
- The queue alternates classes in arrival order within each. Smaller requests
  cannot jump a selected head waiting for capacity. Look for `queued behind`,
  the worker allocation and remaining budget (or serialization reason), then
  `unit queue` and `execution` seconds. Separate checkouts never share a result.
  The same checkout cannot overlap itself. Duplicate or superseded requests,
  cancellation and lock errors fail the caller.
- A failed unit command leaves its checkout a pass (`rerun-<hash>` in the queue
  directory). The next request from that checkout within
  `ORI_CI_LOCAL_RERUN_WINDOW` seconds (3600 by default, `0` for off) is chosen
  ahead of every waiting request, in both modes, and prints `keeps its place`.
  It still waits for the running suite and for capacity. The pass is spent when
  the rerun starts. A rerun that fails earns none, so a checkout that keeps
  failing goes to the front at most every other run. Cancellation, a lost
  launcher and a refused request earn none either. A gate started from a
  checkout that predates this rule does not know the pass, so the request at
  the head of the arrival order may still take its turn before the rerun.
- Keep the same `$TMPDIR` and system time zone across gates. Older exclusive
  locks and ad hoc `ci_local_with_unit_lock` commands exclude overlap. A
  short-lived process waits on the suite lock to keep the old symlink PID
  valid across exits. Each runner inherits its own locked ticket and the suite
  lock, so killing a launcher does not free its workers early. There is no
  installed service. Adaptive runs remove only their own temporary sandbox.
  A dead CI sandbox owner alone does not prove its children exited. Automatic
  sweeps skip numbered unit slots; a leftover slot can shift the cache path
  until explicit cleanup. Check that no gate or child still uses a slot
  before removing it. Loss of the symlink or its guard invalidates the run.
  Do not disable locking to enable overlap.

#### Bounded local trial, 2026-12-18

Apple M5, 10 CPUs, 32 GiB, Darwin arm64, Go 1.27.5, merged #1116 and #1118
(`dbe98d82b`), independent source exports. Each command ran 18 tests across
`server`, `sessionhttp` and `projectlibrary`, including parallel tests and real
server builders, with UTC, private HOME/data, `-short -race -count=1 -timeout
30m -covermode=atomic`. These are **queue classes on identical bounded work**,
not timings for all packages or for delivery. Three runs per row, seconds
median (range), numbered by admission, not by checkout. Elapsed includes queue,
remaining build/link work and both exits; desktop is the per-run p95 in ms of
100 ms timer wakeup lag plus a WindowServer round trip (on-screen window IDs,
no content collected). This measures latency, not subjective responsiveness.

| Mode | Wait 1 | Run 1 | Wait 2 | Run 2 | Elapsed | Desktop p95 ms |
| --- | --- | --- | --- | --- | --- | --- |
| Serial pair | .01 (.01–.01) | 28.14 (24.52–30.45) | 30.05 (26.05–32.06) | 23.20 (21.52–28.54) | 54.75 (51.66–55.34) | 11.32 (10.19–12.13) |
| Adaptive 5 | .01 (.01–.02) | 28.40 (22.71–33.04) | 3.04 (3.02–4.02) | 39.01 (34.42–45.59) | 42.12 (37.51–49.71) | 11.56 (11.03–11.70) |
| Adaptive 6 | .01 (.01–.01) | 29.67 (26.74–30.54) | 3.02 (3.02–3.03) | 26.73 (24.41–27.71) | 30.59 (27.51–30.84) | 10.90 (9.32–14.52) |
| Serial single | .01 (0–.01) | 19.89 (19.70–20.30) | — | — | 19.97 (19.84–20.39) | 12.56 (10.50–15.15) |
| Adaptive single | .01 (.01–.01) | 31.45 (20.89–37.06) | — | — | 31.54 (21.02–37.18) | 11.10 (10.95–12.35) |

Six won on combined time, not just wait. But the single-run target was
**missed** and the desktop ranges overlap. The first controls ran before the
adaptive trials on a shared machine. This does not isolate compilation from
execution or establish that lowering `-p` always helps. Keep overlap opt-in.
Pair median idle was 48–53% per serial trial but only 18–25% with six workers;
30% is an admission threshold, not a floor. A three-affected probe granted
2+2+2 at .01/3.02/6.05 s; one mixed probe granted 3+2 at .01/4.02 s and saw
a VM warning during the run. One earlier observer aborted on a stale counter;
invalid intervals are now counted separately, never treated as idle. All 29
completed trial commands matched the 18 passing test identities and 3,781
nonzero coverage ranges; no test-cache replays, races or timeouts. The
five-minute wait target is unproven for unfiltered suites.

**Interleaved confirmation.** With the current queue on both sides, repeat
three rounds of single then pair, reversing mode order in round two. Same
exports, units and method; shared-host load varied, including other focused
checks. `ORI_CI_LOCAL_ADAPTIVE=1` uses six here. Compare by admission order:

| Mode | Wait 1 | Run 1 | Wait 2 | Run 2 | Elapsed | Desktop p95 ms |
| --- | --- | --- | --- | --- | --- | --- |
| Serial pair | .01 (0–.01) | 21.37 (19.94–22.62) | 22.08 (20.08–23.09) | 24.46 (20.25–30.19) | 47.67 (40.44–52.35) | 14.28 (10.89–14.40) |
| Adaptive pair | .01 (.01–.01) | 29.72 (26.67–36.82) | 3.02 (3.02–3.03) | 27.93 (24.92–36.08) | 31.00 (28.04–39.25) | 10.50 (10.31–17.03) |
| Serial single | .01 (0–.01) | 21.35 (18.72–23.32) | — | — | 21.46 (18.82–23.47) | 10.75 (10.03–18.59) |
| Adaptive single | .01 (.01–.01) | 22.48 (19.94–28.52) | — | — | 22.61 (20.03–28.67) | 11.32 (9.25–16.57) |

Individual commands often took longer, but paired median elapsed fell 35%.
Build and other time **outside** the union of package start/pass intervals
was 5.32/8.37 s per serial pair member vs 10.55/6.37 s adaptive (medians);
this cannot separate compilation overlapping execution. All 18 confirmation
commands passed the same tests. One adaptive command covered 3,780 instead
of 3,781 ranges: `internal/server/builder_handlers.go:533` selects a default
model only when the first usable provider has one. `ListProviders` iterates a
Go map. Observed hits varied from zero to four; the union matched, not every
individual profile. No selection, verification or assertion was relaxed.

**Execution without compilation.** Also tested five prebuilt race/atomic
binaries, so a single run could occupy all five workers. Build separately in
both exports with `go test -c -race -covermode=atomic -p 5 -o "$bin/"` for
`./internal/{server,sessionhttp,projectlibrary,workspaceplan,workspacerun}`
(12.48/12.31 s, excluded). From each export, use the current queue with
`full '' --workers 5` and current sandbox runner. In that sandbox dispatch
those packages in that order with `xargs -P "$ORI_UNIT_TEST_PARALLEL" -n1`.
From each package directory run its binary with `-test.v -test.short
-test.count=1 -test.timeout=30m`, distinct absolute `-test.coverprofile` paths
and `-test.run` set to the probe's `CASES` for the first three, `^TestDraft`
and `^TestHandler` respectively for the last two. Same three interleaved
rounds and desktop measurement. Includes startup (first launch was slow),
sandbox work and cleanup; no Go compiler, linker or result cache in the timed
commands. This is a diagnostic, never a replacement for `go test` at delivery.

| Mode | Wait 1 | Run 1 | Wait 2 | Run 2 | Elapsed | Desktop p95 ms |
| --- | --- | --- | --- | --- | --- | --- |
| Serial pair | .01 (.01–.01) | 16.11 (15.35–27.44) | 17.08 (16.06–28.10) | 16.54 (16.23–16.83) | 33.77 (33.00–44.47) | 11.93 (9.35–14.90) |
| Adaptive pair | .02 (.01–.02) | 17.34 (16.51–29.99) | 7.04 (3.03–8.05) | 19.36 (17.40–37.81) | 26.54 (25.57–41.00) | 11.73 (8.22–13.21) |
| Serial single | .01 (.01–.02) | 19.00 (17.04–45.35) | — | — | 19.21 (17.13–45.48) | 11.03 (9.51–13.06) |
| Adaptive single | .02 (.01–.02) | 15.56 (15.50–16.01) | — | — | 15.73 (15.63–16.15) | 9.58 (9.31–10.07) |

All 18 commands had the same 33 passes and 4,579 nonzero ranges. Paired
medians favored overlap, but ranges overlapped and the last two selections
were light. This is not evidence that reducing five heavy workers to three
is free. The earlier three-package trials used the exported sandbox launcher
with fresh slots; the prebuilt trial and current probe use the branch's runner.

Reproduce from the repository root on a quiet Mac. Use fresh output paths,
not a shared Git worktree. Warm compilation separately under the same queue
(`-exec true` warmups here: 33.87/33.15/37.14 s, not cold builds). Then alternate
modes for at least three rounds, comparing the JSON test outcomes and sets of
covered `file:range` entries, not profile byte counts.

```bash
set -euo pipefail
out=$(mktemp -d)
runner="$PWD/scripts/run-test-command.sh"
export GOTOOLCHAIN=go1.27.5 GOWORK=off
for tree in a b c; do
  mkdir "$out/$tree"
  git archive dbe98d82b | tar -xf - -C "$out/$tree"
  (cd "$out/$tree"; ORI_SKIP_CACHE_PRUNE=1 ORI_CI_LOCAL_UNIT_SANDBOX=1 \
    python3 scripts/ci-unit-queue.py full '' env TZ=UTC "$runner" \
    go test -short -race -count=1 -covermode=atomic -timeout 30m -p=5 \
    -run '^$' -exec true ./internal/{server,sessionhttp,projectlibrary})
done
probe=scripts/testtiming/local-load.py
python3 -B "$probe" --baseline "$out/serial" "$out/a" "$out/b"
export ORI_CI_LOCAL_ADAPTIVE=1
for n in 5 6; do
  ORI_CI_LOCAL_BUDGET=$n python3 -B "$probe" "$out/pair$n" "$out/a" "$out/b"
done
python3 -B "$probe" --kinds full "$out/single" "$out/a"  # also with --baseline
python3 -B "$probe" --kinds full,short "$out/mixed" "$out/a" "$out/b"
python3 -B "$probe" --kinds short,short,short "$out/three" "$out/a" "$out/b" "$out/c"
```

`--baseline` uses the exported queue. Omit it and set `ORI_CI_LOCAL_ADAPTIVE=0`
for a serialized control using the current queue. `python3 -B scripts/ci-unit-queue.test.py`
exercises refusals, pressure transitions, allocation and recovery with private
locks, real child processes and controlled readings.

### Finding candidates for `t.Parallel()`

Rank top-level tests in a fresh timing artifact, then follow their helpers through
shutdown. For example, in the four successful Linux shards of [dev run
50059964699](https://github.com/johnjallday/ori-agent/actions/runs/50059964699)
(`05e22efa9`, Go 1.27.5 linux/amd64, `-short -race -count=1 -covermode=atomic`,
30-minute timeout), each of these packages had a different bottleneck:

| `internal/` package | Package seconds | Pass / skip incl. subtests | Covered / total blocks | What to inspect |
| --- | ---: | ---: | ---: | --- |
| `projectlibrary` | 1061.31 | 963 / 12 | 8033 / 9792 | Large catalogs, persisted queries and scans |
| `sessionhttp` | 1027.90 | 1573 / 3 | 11075 / 16119 | Directory imports with independent installations |
| `settingsreset` | 1278.60 | 310 / 1 | 1413 / 1784 | Reset and recovery change process state |
| `server` | 734.46 | 1519 / 9 | 8474 / 13623 | Full builders change HOME and the working directory |

This is one diagnostic sample, not a speed comparison. The macOS execution
was cancelled. `events.json` gives the package and test times; count nonzero
`coverage.txt` ranges for the exact package, not the entire shard.

**Check ownership before opting in.** Call `t.Parallel()` at the start of an
independent top-level test, before setup. Go pauses it until sequential tests
finish. Follow the helpers: allocate a private root, stores and connections per
test, not just a new handler pointing at shared state. Register cleanup in
reverse shutdown order so writers stop, the owning store joins its workers and
closes its database, and `t.TempDir` removes files last. Close reopened indexes
too. For example, `newContinuityInstallationAt` uses real migrations and drives
preparation synchronously; its hybrid store owns database shutdown.

Leave environment, cwd and global mutations sequential, including helpers
such as `resetfixture.New` and `newDailyBriefTestServerWithHome`. In the library,
`TestSongFactsFill_NamesAreCutToTheLibraryBudget` replaces `maxLibraryNamesBytes`;
`TestQuery_BoundedRevisionCursorAtThousandRecords` measures process-wide
allocations. Neither should overlap other tests. Also exclude latency probes,
shared subtest fixtures and workers whose shutdown you cannot prove.

### Measuring within-package parallelism (2026-12-17)

`-p` limits package concurrency. `-parallel` limits opted-in tests **per test
binary** and defaults to GOMAXPROCS. Increasing both can raise contention.
Keep `-p=1` for this experiment. Use the [controlled local procedure](#reproducible-baseline-and-comparison-procedure)
below on both revisions, with a fresh events file and coverage profile for
each command. For the sweep, select every test that opted in on the candidate.
At this revision, each call is directly below the top-level test declaration:

```bash
pkg=sessionhttp  # also projectlibrary and server
names=$(git grep -h -B1 -F 't.Parallel()' 535a54b64 -- "internal/$pkg/*_test.go" |
  awk -F'[ (]' '/^func Test/{print $2}' | paste -sd '|' -)
cases="^(${names:?no parallel cases})$"
# One sample. Rotate 1, 2, 3, 4 and default for each seed (811, 812, 813).
# Omit -parallel entirely for the default. Omit -run for a whole package.
source scripts/ci-local.sh
out=$(mktemp -d)
export GOTOOLCHAIN=go$(awk '/^go /{print $2}' go.mod)
ci_local_with_unit_lock env TZ=UTC ORI_SKIP_CACHE_PRUNE=1 \
  ./scripts/run-test-command.sh bash -c 'events=$1; shift; exec go test "$@" > "$events"' \
  sample "$out/events.json" -json -short -race -count=1 -covermode=atomic \
  -coverprofile="$out/coverage.txt" -timeout 30m -p=1 -shuffle=811 \
  -parallel=2 -run "$cases" "./internal/$pkg"
go run ./scripts/testtiming < "$out/events.json"
```

Local Darwin arm64, 10 CPUs, Go 1.27.5, UTC, `-short -race -count=1
-covermode=atomic -timeout 30m`. Baseline `05e22efa9` (original test files via
Go overlay) vs `535a54b64`, three fresh executions per condition. Median
package seconds (range), **excluding** queue and build time:

| Selection | Baseline | Candidate, Go default (10) |
| --- | ---: | ---: |
| `projectlibrary` | 542.80 (541.79–600.35) | 495.38 (465.53–495.95) |
| `sessionhttp` | 417.44 (384.08–551.34) | 332.50 (329.85–357.60) |
| `server` two opted-in tests only | 11.45 (11.41–11.64) | 8.75 (8.68–8.90) |

Candidate sweep, **opted-in tests only**, same units and three seeds:

| `-parallel` | `projectlibrary` (8) | `sessionhttp` (16) | `server` (2) |
| --- | ---: | ---: | ---: |
| 1 | 82.93 (82.67–83.55) | 122.35 (119.21–124.20) | 11.75 (11.57–11.85) |
| 2 | 52.67 (46.34–54.90) | 86.04 (83.39–86.35) | 8.77 (8.75–8.90) |
| 3 | 35.84 (35.53–40.75) | 69.26 (68.32–69.71) | 9.19 (8.79–9.27) |
| 4 | 35.04 (33.13–35.61) | 68.27 (65.41–69.17) | 9.12 (9.10–9.15) |
| default (10) | 35.88 (35.85–36.82) | 67.25 (66.57–69.77) | 8.75 (8.68–8.90) |

Four slots were slightly faster than the default for the library; the HTTP
ranges overlap, and only two server tests can overlap. This is not evidence
for a new global limit. No CI setting changed.

Whole-package before/after test identities, skips and covered block sets
matched: `projectlibrary` 963 pass / 12 skip / 8,032 blocks, `sessionhttp`
1,578 / 3 / 11,249, `server` 1,525 / 7 / 8,517 (one full pair for parity
only). Compile-only warm-ups took 37.77 → 30.42, 48.33 → 23.18 and 41.66 →
20.85 seconds respectively. Shared-host load varied; individual samples waited
up to 8,250 seconds in the queue. These are not end-to-end or hosted CI gains.

### Server fixture costs after #1116

On the merged `2717d6855` baseline, a fresh `internal/server` run (Darwin
arm64, Go 1.27.5, seed 911, flags above) took 847.59 s. Of 348 successful
server initializations, 221 came from draft tests, 56 from other daily brief
users and 50 from the route helpers. Their top-level tests took about 517,
90 and 61 s respectively, **including** the work after startup. Count each
parent once; draft calls through daily brief, not the other way around.

In a separate six-test probe, timestamping fixture setup, the existing
`Database initialized` / `Server initialized successfully` events and cleanup
showed where to start. After the one-time schema build, a fresh ordinary root
cost 115–121 ms to prepare: it opened a clone, checkpointed, closed and copied
it, only for the builder to reopen it. Another 0.32–0.34 s got to the builder's
session database and 0.35–0.43 s from there to the initialization log. The
legacy route check then took 20 ms to reach cleanup; the draft save took
337 ms to hire and build HQ and 302 ms more to reach cleanup. Shutdown and
store closure took 5–11 ms. These are local phase samples, not a CI estimate.

A full build uses relative paths (`settings.json`, `app_state.json`,
`session_files`), HOME, operator overrides and a process-wide memory observer.
A clone alone cannot make it parallel-safe. Keep these builds and reset,
startup and recovery checks serial; look for independent store-backed handlers
and services instead.

### Why server builders still run in one process

After the fixture changes (`4de5024b0`), a local probe used the same
race/atomic server test binary for eight expensive builder tests, once in
one process and once as two concurrent groups of four with separate sandbox
roots. Seeds 951–953, alternating order, same machine as above. Wall seconds
through the **last** exit, including sandbox setup and cleanup but not linking:
60.50 (55.71–87.05) vs 32.63 (30.91–32.92), median (range). This is a subset,
not a package or hosted speedup. All three pairs reproduced the 35 test and
subtest outcomes and the union of 2,593 covered ranges.

The existing gate verifies **packages**, not groups. Feeding just one successful
half to `unit-shards.py record` satisfied the package list; concatenating both
was rejected as a duplicate. The profiles also overlapped on 2,054 covered
ranges. Joining them safely would require enforcing a complete, disjoint test
assignment, checking every child exit and cancellation and combining atomic
counts before reporting one result. Don't weaken the gate or hand-maintain
filters for that tradeoff. Keep one `go test` package result, with Go scheduling
only the independently owned fixtures concurrently.

### Whole server package after fixture isolation (2026-12-18)

Local `go version go1.27.5 darwin/arm64`, 10 CPUs, UTC, merged #1116
(`2717d6855`) vs the `internal` Git tree `b6d96b12ad` (check with
`git rev-parse HEAD:internal`). Use the controlled procedure below with a fresh
HOME and data directory inside each sandbox, `-p=1`, default `-parallel`,
`-short -race -count=1 -covermode=atomic -timeout 30m -json`, a new coverage
profile and **no** `-run` filter. Three runs per side with `-shuffle=911`
through 913, plus seeds 914–916 with two CPU workers running during the
command. Baseline repeats used a Go overlay of the original tests and testdb
sources. Other load varied on this shared host.

Seconds, median (range). Package = Go's `Elapsed`; build/other = Go command
wall minus package execution, not just compiler time. Queue is the separate
unit lock wait. Build warm-ups (`-run '^$'`) took 76.15 and 5.54 s on a shared
build cache, not a cold-build comparison. No cached test results.

| Load | Revision | Package | Build/other | Queue |
| --- | --- | ---: | ---: | ---: |
| Normal | Before | 847.59 (827.06–867.72) | 10.25 (10.09–11.86) | 90.30 (0–1176.62) |
| Normal | After | 633.18 (629.58–634.58) | 7.37 (3.49–30.99) | 0 (0–0) |
| Busy | Before | 818.18 (776.59–837.48) | 8.54 (6.98–12.70) | 0 (0–94.22) |
| Busy | After | 635.64 (634.38–646.94) | 15.82 (13.21–30.71) | 0.01 (0–0.01) |

Median execution fell 25.3% normally and 22.3% under load. No final run
beat 10 minutes; the normal median missed by 33.18 s. These are package
results, **not** queue or delivery improvements. End-to-end local and
hosted speed comparisons: **NOT RUN**.

All twelve runs passed without a race or timeout. Each candidate preserved
all 1,528 passing identities (including subtests), seven skips and 8,351
covered production ranges, adding three passing tests and six ranges. Compare
sets: an early trial had equal totals but lost two secret-store error branches
and a model-list guard. A corrupt private fallback file and duplicate model
now exercise those paths independent of installed providers or native secrets.
Top-level parallel cases rose from 2 to 79. Keep checkout walks sequential:
with a repository-local TMPDIR, concurrent fixture cleanup can remove a
directory during traversal. Writing the sealed image straight
to each ordinary fixture's private `sessions.db` reduced database initializations
from 878 to 541 even with the extra tests. Real migrations stayed at 27 and
full builds rose from 348 to 350. The reporter accepted a complete stream but
returned nonzero for the same stream without its last event and for an actual
failed run.

## Dedicated unit caches

Only unit execution jobs disable setup-go caching. Other Go jobs retain their
existing behavior. Explicit restore/save actions own two non-overlapping paths:

- `GOMODCACHE`: `ori-unit-mod-v1`, keyed by OS/architecture/image family, actual
  `go env GOVERSION`, and both dependency files. No broad restore fallback.
- `GOCACHE`: `ori-unit-build-v2`, with those same compatibility dimensions plus
  the instrumentation (`race-cover-atomic`, or `norace-cover-atomic` for a
  race-free Darwin pull request) and shard identity (including `platform` for
  Darwin).
  The primary key ends in source SHA / run ID / attempt. Restore uses exactly
  one compatible shard prefix, never another Go version, image family,
  dependency hash, instrumentation or workflow namespace. Each successful run
  can publish new compilation instead of hitting an immutable key forever.
  Siblings cannot replace each other's useful compilation. The v2 namespace
  starts cold; measure compatible-warm runs separately, and monitor the larger
  total cache footprint/evictions before claiming a job-level speedup.

**Who publishes.** Pushes publish both namespaces; pull requests only restore
their base branch's archives. A PR's archives are only ever readable by that
PR, and on 2026-12-09 they had pushed the repository past its 10 GB quota
(about 5 GB of Linux build archives per PR push), evicting dev's module cache so
that every shard downloaded from the module proxy at once. A PR's macOS leg runs
without the race detector, so no push-made archive fits it and it compiles
cold: measured at 323 s against 186–575 s for recent warm runs, which did not
justify the 1.7 GB archive each open PR would keep.

**Trim before save.** Each run restores the previous archive and adds to it,
and Go keeps unused entries for five days, so an archive would carry days of
superseded compilation. `scripts/ci-trim-go-build-cache.sh` runs just before the
build save, under the save's own condition, and removes the entries this run
did not use, following Go's own trim: Go refreshes an entry's modification time
when it uses it (at most once an hour), so anything older than an hour before
the job started was not used. The step logs the archive size before and after.

**Prune superseded archives.** On pushes only, the `prune-unit-caches` job
keeps the newest archive of each kind on its branch (per shard and
instrumentation, across runs and dependency hashes) and deletes the rest. It
has `actions: write`, so it never runs for a pull request, checks out nothing
and runs no repository code; a refused delete is a warning.

**Downloads.** `scripts/ci-go-mod-download.sh` replaces a bare
`go mod download` in every CI job and retries a dropped proxy transfer (three
attempts, 15 s then 30 s apart): Go moves to the next `GOPROXY` entry only on
404/410, never on a reset stream.

`ImageOS` identifies the image family (for example ubuntu24), with `RUNNER_OS`
as a fallback; it is not the changing weekly `ImageVersion`. Go's own content
hashing still validates individual build entries. All tests execute freshly.
Both saves require successful tests **and** reporting, and skip exact-key hits.
Cache restore/save and diagnostic timing-artifact upload are best-effort.
Successful Linux result artifacts are mandatory: without them the required
gate cannot prove completeness. `unit-results-N` names are scoped to the current
workflow run, overwritten only by successful reruns, and checked against the
aggregation checkout revision. Rerunning failed jobs may reuse successful
siblings from the same run/revision; other workflow runs are never downloaded.
Saves also require a successful restore step, so they cannot run with a missing
primary key.
Failed/cancelled jobs cannot publish partially compiled work. The repository's
own cache maintenance (`ORI_SKIP_CACHE_PRUNE`: stale test artifacts and an
oversized shared Go cache) stays disabled in this ephemeral CI job so it cannot
erase restored work before save; the trim above removes only entries the run
did not use.

The unit job has only `contents: read`; native GitHub cache ref rules govern
access. PR merge-ref caches are not promoted to the base/default branch. There
is no `pull_request_target`, privileged `workflow_run` or cross-workflow
prefix; the only cache deletion is `prune-unit-caches` on its own ref. Other
jobs cannot be the first writer of these unit keys.

Unique build entries trade freshness for cache quota/transfer cost. They remain
subject to the repository's existing GitHub quota and eviction policy. **Hosted
archive size, transfer time, eviction pressure and next-run persistence must be
measured before claiming a job-level benefit.** Record cold and compatible-warm
runs separately, including actual Go/runner/image, source, selected-package hash,
cache keys/hits, archive bytes, restore/save durations, compile-only timings,
package execution, test identities/skips/coverage and full-job duration. Compare
repeated matched medians; local Darwin fixture speedups are not Ubuntu evidence.
If transfer/eviction outweighs reuse, revise this unit-only policy from that
measurement rather than adding an incompatible fallback or deleting shared
caches. Actions changes alone cannot demonstrate cache persistence.

### Linux application-build cache: measured, not shipped

A dedicated cache for the Linux server build (the `build` job as the one writer, an eligible
`test-e2e` as a restore-only consumer) was designed and then measured before being added.
In an owned, empty-cache `golang:1.26.0` container (linux/arm64 VM, a bound and not hosted
evidence), `make build` took 70 s cold, 7 s warm and 17 s after a one-package edit, and the cache it
would archive was 1.14 GiB raw, about 250 MiB compressed, per distinct source. Against that: `Build`
(~150 s) is never the slowest job (the slowest Linux unit job runs 1,233-1,702 s), `test-e2e` is skipped
when no provider key is configured (none is), and the repository's cache is already near its quota
with critical-path unit archives of 0.6-1.1 GB. A new archive per pushed source would add eviction
pressure for no median critical-path gain, so none was added.

Revisit it only when provider keys are configured (then E2E's ~100 s build is on the critical path).
The safe shape: one Linux writer (`build`, `push` events only, so PR merge refs do not publish),
restore-only consumers gated on eligibility with byte-identical key and path strings, save only after a
successful build and on a miss, a key with Go version, OS/arch/image family, dependency hash, non-race
mode and source freshness, `continue-on-error` on restore and save, and no overlap with the
`ori-unit-*` namespaces. Judge it from a hosted comparison of compatible runs (archive bytes,
restore/save seconds, hit rates, and whether the unit caches still hit), and revert it if transfer or
eviction costs more than the compilation it saves.

`scripts/ci/cache_ownership_workflow_test.go` keeps the existing ownership one-sided: only
`test-unit-run` and `macos-run` publish caches, with disjoint platform and shard identities.

## Reproducible baseline and comparison procedure

Use this when a change claims to make tests or CI faster. It reuses the tools above (the
wrapper's artifacts, `go run ./scripts/testtiming`, `unit-shards.py`, the Actions API); no new
reporter is needed. Its purpose is to attribute a difference to the real source, not to machine
load, a warm cache or a lucky run.

**1. Label every number.** State the source revision (a PR run's `metadata.txt` `revision` is
the *merge* revision, not the feature head), the environment class (hosted Ubuntu amd64, hosted
macOS arm64, local native Darwin arm64, local Linux container, emulated), the actual `go version`
line (not the matrix label), the flags, the sample count, and the median and range. Never mix
classes in one comparison. A local timing is never a hosted saving, and package seconds are never
added into job time.

**2. Hosted comparison** (the only evidence for CI time). Download artifacts with
`gh run download <run-id> --dir <new empty dir>` (7-day retention; summarize before they expire)
and read job and step timestamps with
`gh api 'repos/<owner>/<repo>/actions/runs/<run-id>/jobs?per_page=100'`. Keep these apart:

- *queue delay*: each job's `started_at` minus its own `created_at`. Also report the lag from
  workflow creation until the first job exists. Measure total elapsed time from workflow
  creation through completion, including both waits and dependencies;
- *active time*: `completed_at` minus `started_at`; compare the slowest Linux
  `Unit execution` and `macOS execution` jobs, aggregation and eligible downstream work;
- *compile versus execute*: the wrapper's `test_command_seconds` includes compilation, `events.json`
  has execution per package; cache restore/save/transfer come from the action logs;
- *cold versus compatible-warm cache*: record the cache keys, hit/miss and archive bytes;
- *source versus fixture versus scheduling changes*: compare per package, not only per job.

Compare **medians by event type** (pull-request runs with pull-request runs, `dev` pushes with `dev`
pushes) over at least three candidate runs against the pre-change baseline. Hosted runs vary a lot
on identical code, so a single run proves nothing.

**3. Controlled local before/after** (fixture and test changes). Pin the toolchain CI uses:
`GOTOOLCHAIN=go$(awk '/^go /{print $2}' go.mod)` (CI follows `go.mod`'s exact patch; a newer local Go is a different
environment). Take one sample per package, sequentially. Source `scripts/ci-local.sh` in Bash
and use `ci_local_with_unit_lock env TZ=UTC ./your-sample-script`. Let only the child
set its time zone. Older worktrees compare raw local clock strings and can
mistake a different time zone for a dead process. The new queue uses kernel
locks and checks the actual process start against legacy acquisition time.
Legacy waiters cannot participate in alternation or honor the new kernel lock.
Keep the same system time zone across old gate callers until all worktrees update.
Wait until no other `ori-test-run.*` or `ori-test-ci.*` test binary exists and the
one-minute load is low. Record `uptime` and top CPU processes before and after.
Watch for another active sandbox and flag or repeat samples taken under contention.
Run each sample inside the owned sandbox with
`ORI_SKIP_CACHE_PRUNE=1 ./scripts/run-test-command.sh bash -c 'exec go test "$@" > events.json' sample ...`
so wrapper messages cannot corrupt the JSON, with the CI flags
`-json -short -race -count=1 -covermode=atomic -coverprofile=<file> -timeout 30m [-run <regex>] <pkg>`,
then `go run ./scripts/testtiming < events.json`. Do a compile-only warm-up first
(`go test -race -covermode=atomic -count=1 -run '^$' <pkg>`) and record its seconds, so execution
is not charged for compilation. Repeat each representative sample at least three times and report
median and range; a difference inside the range of one condition is not a result. A "cold" sample
uses an empty `GOCACHE` owned by the sample, never a cleared shared cache. A restored test result
is not execution.

**4. Parity, not only a percentage.** Compare, for the same package and flags, the set of test and
subtest identities with their outcomes and skips, the migration chatter (`Running database
migrations` / `Database initialized` events) and the covered production blocks as sets of
`file:range` entries with a nonzero count. Normalize the random digits of `t.TempDir()` that some
subtest names embed (for example `go-tmp/Test...<N>`), or every run looks different. Repeat the
baseline to learn its own noise before judging a delta, and explain any remaining difference.

**5. Sequencing.** Complete offline contracts and controlled local comparisons,
then run `wt pr` for the required `make ci-local` gate. After it pushes, the pull-request trigger supplies the first
hosted candidate run (there is no dispatch trigger, and none is added to get one early). Collect at
least three compatible candidate runs (normal pushes, or reruns an operator authorizes), compare
medians as in step 2, and mark anything not yet observed NOT RUN. Never push early, never use
`--skip-checks`, and never turn a local estimate into a claimed percentage.

### Hosted baseline for CI performance and reliability (2026-12-11)

The 100 CI runs from December 7–11 through [48857397677](https://github.com/johnjallday/ori-agent/actions/runs/48857397677)
included 51 PR runs and 45 pushes to `dev`. For successful first attempts,
median workflow creation to completion was 1,291 s for PRs (37 runs) and
1,555 s for `dev` (27 runs). The corresponding targets are 900 s and 1,080 s.
Of the 51 PR runs, 13 needed another attempt (25.5%, target below 5%).
Five first attempts lacked a Mac runner, eight had Linux test failures,
and one of those eight also had a dependency download failure.

Compare new first attempts separately by event and cache condition. The
seven runs used for the weight model above are a warm subset. The overall
baseline includes all cache conditions. Post-change hosted medians and
retry rates are **NOT RUN** until enough comparable runs are available.

### Hosted baseline before the throughput change (2026-11-12)

Twelve successful `ci.yml` runs from 2026-11-11 and 2026-11-12, all after the last workflow edit
(2026-11-04), six `dev` pushes and six pull requests, four Linux shards each (canonical list: 210
packages, split 51/53/53/53; the macOS leg runs 9). Medians (dev / PR): slowest Linux unit job
1,569 / 1,572 s, wall (first job created to last completion) 1,735 / 1,743 s, E2E 134 / 139 s,
Integration 25 / 28 s. Observed noise on identical code: the slowest Linux unit job 1,233-1,702 s,
one shard 900-1,442 s, `personalassistant` 852-1,437 s, and covered blocks up to about 11 per shard
(shard 2 covered 42,764-42,775 of 63,964 blocks with unchanged source). The slowest Linux shard
was shard 2 in 7 of the 12 runs. One run's macOS aggregation leg waited 300 s for a runner while
Integration/E2E waited behind it (`needs: test-unit`); that is queue delay, not execution. The
curated tables and the per-run inventory are in the feature's findings and PR description.

### Local before/after of the throughput change (2026-11-12) and what is still pending

Controlled local samples (steps 3 and 4 above): Darwin arm64 (10 CPUs), `go1.26.0`, `TZ=UTC`,
`-short -race -count=1 -covermode=atomic`, pristine export of base `292a4e41b` against this tree,
alternating sides under the unit lock, no overlapping test run, compile warm-up excluded.

Whole-package, one sample per side (package `go test -json` Elapsed): `personalassistant` 522.4 ->
239.8 s (125 -> 1 migrations), `personalhq` 119.7 -> 11.6 s (44 -> 1), `learningmissions` 305.1 ->
49.1 s (105 -> 7), `projectlibrary` 442.7 -> 344.5 s, `testutil/testdb` 16.2 -> 15.2 s (unchanged
by design). Test identities 1,379/59/215/663/25 -> 1,380/60/219/664/25 with no outcome change, and
covered blocks equal (one extra block in `personalassistant`, inside the hosted noise above).

Repeated (three interleaved samples per side, medians) on the slowest tests of each package, so the
ratios are larger than the whole-package ones: the two `projectlibrary` hot tests 160.1 -> 51.1 s,
six `personalassistant` tests 50.5 -> 10.6 s, three `learningmissions` tests 47.4 -> 7.2 s, three
`personalhq` tests 17.6 -> 5.3 s; ranges within about 2-4% of the median, identities and covered
blocks equal in every pair. In the full-library test the fixture construction fell from about 110 s
to about 20 s while the save under test stayed at about 13.5 s.

Limits: these are local timings on a different architecture and OS from the Ubuntu runners; one
whole-package sample per side is parity evidence, not a benchmark; package seconds overlap and are
not job time. **Hosted performance verification is pending**: the PR's own runs must supply at least
three compatible candidate samples (same event type), compared by median against the baseline above,
with the slowest Linux unit job and the end-to-end critical path as the acceptance measure. The
shard weights are provisional until then, and `go run ./scripts/testtiming` plus
`unit-shards.py weights` is the refresh path.

