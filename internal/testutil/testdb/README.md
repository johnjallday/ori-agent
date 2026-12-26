# Isolated pre-migrated test databases

`testdb.Open(t)` allocates a **new, independently owned** database for ordinary
CRUD/service/handler tests. Once per test process, the helper opens a private
file through production `database.Open`, runs the current migrations, verifies
a complete WAL checkpoint, closes it, reads its bytes and removes its directory.
Only immutable bytes survive. Each fixture writes a private copy and calls real
`database.Open` again, retaining production guards, pragmas and connection setup.
There is no shared mutable database, checked-in schema snapshot, driver hook,
production test-mode switch or caller-supplied path.

Schema changes need no fixture regeneration: migrations are the source of truth.
Initialization errors are shared consistently by concurrent callers; a partial
image is never published. Failed copies are removed without changing the image.
All directories/files belong to the test/helper, with directory mode 0700 and
file mode 0600. Initialization does not use HOME, CWD or ORI_DATA_DIR to select
application state, nor does it consult native credentials.

## Shutdown ownership

For direct use or a store that borrows its connection, `OpenWithCleanup`
registers a checked close immediately. Test cleanup runs before `t.TempDir`
removes the database directory.

```go
store := personalassistant.NewSQLiteStore(testdb.OpenWithCleanup(t))
```

For an owning store that joins workers and flushes queued writes, use `Open`.
It registers directory removal only. Register **only the store's close**.

```go
db := testdb.Open(t)
store := session.NewHybridStoreWithDB(db, 50)
t.Cleanup(func() {
    if err := store.Close(); err != nil {
        t.Error(err)
    }
})
```

If an existing fixture also returns an explicit cleanup function, wrap it in
`sync.OnceFunc` and register the same function with `t.Cleanup`. Register writer
and request cleanup afterwards (cleanup is LIFO), so work drains before the
store closes and its directory disappears. Do not close a fixture owned by
another test or reuse its connection after cleanup.

## Eligibility and intentional differences

Use for incidental database setup, not tests whose subject is opening a database.
Keep real `database.Open` in migration/upgrade, initialization timestamp, startup,
reset, retained-vault refusal, default-path, memory-storage and close/reopen tests.
Keep `resetfixture`'s installation seeding and lifecycle isolation unchanged.
Do not blanket-parallelize environment/CWD-mutating consumer tests.

Unlike the old `InMemory: true` fixtures, clones have a real temporary path,
WAL journaling and file-backed mmap (64 MiB). The single open/idle connection,
foreign keys, busy timeout 0 (matching existing literal fixture configs),
synchronous NORMAL, cache size -8000 and temp_store MEMORY come from production
Open. This is **not** a replacement for explicitly testing memory-vs-file or
locking behavior. Seed/migration timestamps denote template initialization,
not each call; ordinary fixture writes still have their own timestamps/state.

Regression tests compare all schema objects and seed rows to a real fresh open
(normalizing initialization timestamps), plus constraints, preference triggers,
FTS insert/update/delete/search, pool/pragmas, concurrency, mutation/close
isolation, first-caller lifetime and failure cleanup. The package is included
by the existing full unit-package selector, not a manual-only gate.

## Ordinary fixture adoption

`assistantops.newFixture` and `setupjourney.openTestStore` now also use private
clones. Their service/CRUD assertions and test identities are unchanged;
explicit lifecycle/reopen/connection/storage-mode fixtures still use real fresh
initialization. These consumers do not share a connection or mutable state.

A local Darwin arm64 Go 1.26.0 comparison used fresh `-short -race -count=1
-covermode=atomic` runs before and after this adoption:

| Package | Before | After |
| --- | ---: | ---: |
| `internal/assistantops` | 351.101 s | 14.415 s |
| `internal/setupjourney` | 391.744 s | 62.629 s |

All 343 test/subtest completion identities and outcomes matched. Statement
inventories were unchanged, with no previously covered blocks lost in this
sample (assistantops 754 → 756 of 880 statements; setupjourney 3431 → 3432 of
4314). These are single-run local package timings, not Ubuntu CI or whole-job
speedup evidence. Compilation is excluded and package executions overlap.
Hosted cold/warm measurements and repeated samples remain necessary.

`backuprecovery.newLocalStoreFixture`, `workspacecontinuity.localFixture` and
the SQLite-primary fixtures in `projectlibrary` followed on 2026-10-22, after
the macOS unit leg's profile showed `database.(*DB).migrate` taking ~3 s of
every ~3.4 s test under the race detector. `workspacecontinuity` keeps a
`freshLocalFixture` for its three close/reopen and reset tests; `projectlibrary`
keeps real opens for its reopen round trip and the cross-process fence
contract. Same local Darwin arm64 Go 1.26.0 method, one package per run:

| Package | Before | After |
| --- | ---: | ---: |
| `internal/backuprecovery` | 596.571 s | 93.931 s |
| `internal/workspacecontinuity` | 117.603 s | 31.255 s |
| `internal/projectlibrary` | 519.473 s | 396.085 s |

All 495, 92 and 440 test/subtest outcomes matched, and covered coverage blocks
were unchanged (backuprecovery 2074 → 2075 of 3137, projectlibrary 3412 of
4357). projectlibrary's remaining time is in catalog and arrangement stress
tests that never open a database.

### Service fixtures (`ci-test-throughput`, 2026-11-12)

`personalassistant`, `personalhq` and `learningmissions` paid the full migration
chain for every ordinary service fixture (125, 44 and 105 matched `Running
database migrations` events per race run on the base). Their ordinary fixtures now
use private clones:

- `personalassistant`: `openTestDB(t)` (a `testdb.Open` plus a checked close
  registered as the sole owner) backs `newTestStore`, the hire-record and
  hire-proposal helpers and the second-brain harness. The harness keeps its
  knowledge database and its follow-up database as two separate clones, and
  joins the follow-up service's workers (`t.Cleanup(service.Wait)`) before the
  database closes.
- `personalhq`: `newTestHarness` opens one clone per harness.
- `learningmissions`: `testStore`, `testService`, `workFixture` and
  `reviewFixture` take a clone and re-apply the original 5,000 ms busy timeout
  (`fixtureBusyTimeoutMillis`) because clones default to 0 ms. Production
  connection setup still runs; only that one pragma is added.

**Deliberately still fresh.** `freshTestStore`, `freshTestService`,
`freshWorkFixture` and `freshReviewFixture` keep the real `database.Open` on
the original path for the restart/reopen matrix, the full-app reset matrix and
the reload test. `requireFreshlyInitialized` asserts that a caller routed to
the fresh path really has the original (non-WAL) storage, so a lifecycle test
cannot drift onto a clone unnoticed. `TestFixtureDatabasesKeepTheirStorageContract`
and `TestOrdinaryFixturesAreIndependentDatabases` pin both routes; the other two
packages each have a test that two fixtures never share a database.

Single interleaved before/after samples on a local Darwin arm64 machine with Go
1.26.0 (`-short -race -count=1 -covermode=atomic`, base `292a4e41b` exported with
`git archive` versus this tree, same lock and background conditions):

| Package | Migrations before → after | Package time before → after | Identities | Covered blocks (of total) |
| --- | ---: | ---: | ---: | ---: |
| `internal/personalassistant` | 125 → 1 | 522.4 s → 239.8 s | 1379 → 1380 | 8680 → 8681 (11445) |
| `internal/personalhq` | 44 → 1 | 119.7 s → 11.6 s | 59 → 60 | 259 → 259 (334) |
| `internal/learningmissions` | 105 → 7 | 305.1 s → 49.1 s | 215 → 219 | 1296 → 1296 (1843) |
| `internal/testutil/testdb` | 4 → 4 | 16.2 s → 15.2 s | 25 → 25 | 24 → 24 (30) |

No test identity disappeared and no outcome changed; the added identities are the
guard tests named above. The remaining migrations are the per-process template
builds and `learningmissions`' fresh lifecycle fixtures. These are one-run local
timings, not Ubuntu CI evidence and not whole-job savings: package executions
overlap and compilation is excluded. The hosted comparison stays a review
criterion.

### Ordinary service and handler fixtures (2026-12-11)

Home upgrade reviews and commits use a private clone per harness. Interrupted
claims, recovery and the display-word recovery test use `newRecoveryHarness`
with fresh in-memory initialization. The chat handler fixtures let the hybrid
session store own its clone and use the same idempotent close for explicit
shutdown and test cleanup. Profile stores borrow their connection.

Map layout edits (including position reset), daily brief CRUD and ledger
transfers use separate clones. The map file-lock test needs a real non-WAL
file. The daily brief reset admission test retains fresh in-memory storage.
Migration, startup, installation reset and reopen tests still exercise their
original initialization paths.

Measured on Darwin arm64 with Go 1.27.1, comparing an export of `ba41895f0`
with the fixture changes under the shared unit lock. Each package ran alone
once per side after a compile warmup with `-short -race -count=1 -covermode=atomic`.
The last column is the median of three additional fresh runs of three ordinary
tests in the package, including the cost of building the template each time.

| Package | Migrations | Whole package (s) | Three tests (s) |
| --- | ---: | ---: | ---: |
| `homeupgrade` | 123 → 10 | 358.51 → 70.03 | 9.75 → 5.22 |
| `chathttp` | 100 → 1 | 263.42 → 25.80 | 9.29 → 5.75 |
| `workspacemap` | 54 → 2 | 158.38 → 14.56 | 8.80 → 4.46 |
| `dailybrief` | 63 → 2 | 157.09 → 14.67 | 8.78 → 4.44 |
| `economy` | 58 → 1 | 141.06 → 10.63 | 8.67 → 4.27 |

All 1,235 previous test and subtest outcomes matched, including the single
skipped live conversation test. Two new guard tests passed. Both runs covered
the same 6,472 of 8,962 production blocks. Package times exclude compilation
and queueing. They overlap in CI, so measure hosted duration separately.

### Away review fixture (2026-12-26)

`awayreview.fixture`, which every other fixture in that package builds on, took
a fresh in-memory database for each test. On the hosted Mac's push run, which
keeps the race detector, that was 186 migration runs: 1,157 of the package's
1,294 seconds in one run (6.2 seconds a run) and 1,534 of 1,761 in another
(8.3), and the package reached the 30-minute test timeout on a slower runner
([run 51885647845](https://github.com/johnjallday/ori-agent/actions/runs/51885647845)).
The fixture now borrows a private clone through `OpenWithCleanup`. No test in
the package is about opening a database: the restart tests make a second
service on the same connection.

One run each on a local Darwin arm64 machine with Go 1.27.5, `-short -race
-count=1`, the package alone but with other work running on the machine:

| Package | Migrations | Whole package (s) |
| --- | ---: | ---: |
| `awayreview` | 186 → 1 | 1,124.4 → 214.9 |

All 210 test and subtest identities and outcomes matched (209 passed, and
`TestMacSignals` skipped both times). These are local timings, not the hosted
run's; the hosted Mac's own events gave the share above.

## Measurement

`BenchmarkOpenFresh` retains the real production initialization path for memory
and test-owned files. `BenchmarkOpenClone` excludes one-time template creation.
Both include allocation, a local-user seed check and close; neither asserts a
wall-clock threshold. Run a bounded comparison from the module root:

```sh
ORI_SKIP_CACHE_PRUNE=1 GOTOOLCHAIN=go$(awk '/^go /{print $2}' go.mod) ./scripts/run-test-command.sh \
  go test -short -race -timeout 30m -run '^$' -bench '^BenchmarkOpen(Fresh|Clone)$' \
  -benchtime=3x -count=3 ./internal/testutil/testdb

ORI_SKIP_CACHE_PRUNE=1 GOTOOLCHAIN=go$(awk '/^go /{print $2}' go.mod) ./scripts/run-test-command.sh \
  go test -short -race -count=5 -shuffle=on ./internal/testutil/testdb
```

Compilation is outside `ns/op`; measure end-to-end command time separately.
Compare the same OS/architecture, actual Go version, instrumentation and cache
condition. Repeated `-count` samples execute afresh; cached successful results
are not evidence of faster execution. Use a newly allocated `GOCACHE` for a
cold-build comparison, never clear a shared developer cache. Microbenchmarks
are feasibility evidence, not a substitute for comparable full Ubuntu job
measurements, including compilation and cache transfer.
