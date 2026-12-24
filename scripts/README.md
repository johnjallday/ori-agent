# Scripts

Application-owned development and CI scripts for Ori Agent. Run from the
project root unless noted otherwise. Personal workflow implementations live in
the separate local toolbox; see [the boundary contract](../docs/devtools.md).

> Tool capabilities are provided via MCP servers and skills — the legacy gRPC
> plugin system has been removed. There are no plugin build/clean scripts.

## Build

### `build.sh` — Full local build

```bash
./scripts/build.sh
```

Builds `bin/ori-agent` and, on macOS, `bin/ori-menubar`, embedding version, Git
commit and build date. `BUILD_MENUBAR=false` skips the menu bar app;
`GOOS` / `GOARCH` select a cross-compile target.

### `build-server.sh` — Server only

```bash
./scripts/build-server.sh
```

Builds just `bin/ori-agent` for faster iteration.

### `build-folder-picker.sh` — Native folder-picker helper

```bash
./scripts/build-folder-picker.sh
```

Builds the workspace launcher's platform helper; also used by release/smoke
workflows and Ori's worktree provisioning adapter.

### Opt-in development restart

Use `make run-dev-managed PORT=8765` for a stable local build that restarts after
an accepted destructive Settings reset. A plain `make run-dev` still needs a
full manual restart. For an isolated check, use `ORI_DEMO_MANAGED_RESTART=1 wt demo`
or `./scripts/demo-server.sh --managed-restart`. Keep the same status tab open.
The supervisor won't stop an unrelated port owner or retry a failed launch.

## Release

[RELEASE_CHECKLIST.md](../docs/RELEASE_CHECKLIST.md) is authoritative.

- `release.sh candidate [--force]`: confirm/dispatch RC preparation. A frozen
  release branch lets `dev` keep accepting feature PRs.
- `release.sh candidate vX.Y.Z`: build the next RC after stabilization fixes.
- `release.sh promote vX.Y.Z-rc.N`: explicitly approve the exact tested RC.
- `release.sh status`: read-only JSON of where the lifecycle stands (gate count,
  candidate, check states, pending promotion, merge-back) with a one-line next
  step; the shared starting point for people, the `release-ops` agent and
  `docs/CI_TRIAGE.md`.
- `create-release.sh vX.Y.Z-rc.N`: promotion compatibility wrapper; no direct
  stable tagging.
- `release-ready.sh`: read readiness without pushing/publishing.
- `release-candidate.py`: Actions lifecycle, exact refs, green workflow evidence,
  atomic tagging/promotion, the auto-merged release merge-back PR, `react`
  (re-cut, sync-PR merge and promotion request on finished workflow runs) and
  `status`.
- `rc_test_report.py`: generate the pinned RC's blank manual test card without
  overwriting evidence or awarding PASS. Follow `docs/RC_TEST_PROTOCOL.md`.
- `smoke-installed.py`: verify a downloaded installer's health/exact version
  using disposable application state.
- `pre-release-check.sh`: legacy aggregate checks, not a release driver. Do not
  use its version-bump/autocommit behavior on shared/live profiles.
- `make test-release`: offline lifecycle/probe regressions.
- `devops-release-candidate.test.sh`: retained product RC adapter coverage. The
  external DevOps menu delegates to Ori's `lib/devops-release-candidate.sh`.

## Testing & diagnostics

- `ci-local.sh` / `make ci-local`: CI-equivalent gates with pinned scoped checks;
  `make ci-local-quick` is the mid-work subset. Both run `make test-release`
  before lint and build for workflow, packaging, installer and release inputs,
  including deleted paths and either end of a rename. Known unrelated changes
  skip it on ordinary dev branches. Empty or ambiguous scope, unfamiliar paths
  and epic children select it: comparing a child with dev can hide deletions
  relative to its epic. A missing diff stops the gate. `--dry-run` shows the
  decision. The hosted Release
  lifecycle contract still runs independently, including actionlint.
- `reaper-demo.sh`: build/verify the coordinated local REAPER plugin and launch
  isolated Ori. `test` runs coordinated browser specs; `artifact` refreshes only
  the root binary. This separate integration is not devflow tooling.
- `demo-server.sh`: standalone isolated HOME/data server, browser opt-in.
  `wt demo` uses Ori's separate adapter preserving Codex pass-through/opt-out,
  default port 8931 and automatic sandbox cleanup; they are not interchangeable.
  For Claude credentials hidden by the demo HOME, explicitly opt in with
  `ORI_CLAUDE_CREDENTIALS_DIR="$HOME/.claude" wt demo 8943`. Ori reads only
  `.credentials.json` from that directory. On macOS, the read-only `security`
  child also uses the login user's native HOME to find the active Keychain;
  Ori, Claude settings/sessions and the mirror installer remain sandboxed.
  No credentials are copied, refreshed or written. Keychain discovery runs
  first: an expired fallback file does not mean the CLI is signed out.
  `ORI_USAGE_LIMITS_DEBUG=1` logs sanitized discovery outcomes and usage-response
  status/schema keys/types, never credentials or response values.
- `software-folder-seed.sh <sandbox> [--ori]`: put disposable software-project
  folders under a demo sandbox's Documents, Desktop and Downloads, where its
  folder chips reach them (a sandboxed server has no native folder dialog). It
  refuses any directory outside `$TMPDIR` and runs no git command that creates
  a repository, worktree or clone. `demo-software-folder.mjs` then drives the
  folder card against that sandbox and checks every seeded folder is unchanged.
- `test-all-installers.sh`: build and probe the Apple Silicon release installer (`make smoke-test`). For historical Linux package checks use the tooling from their release tag.
- `test-with-ollama.sh`: provider-backed suite, opt-in.
- `diagnose-test-failures.sh`: summarize failing Go tests.
- `run-test-command.sh`: run-owned temp sandbox for Go/Node/Playwright, removed
  on success/failure/interruption. `ORI_KEEP_TEST_SANDBOX=1` preserves it. On
  exit the wrapper cleans stale Ori-owned temp artifacts older than 24 hours
  (`ORI_STALE_ARTIFACT_HOURS` overrides the age), not the Go build cache.
  `ORI_SKIP_CACHE_PRUNE=1` skips the stale scan, not run-owned sandbox cleanup.
- `make cache-report` (`prune-test-cache.sh --dry-run`): preview stale artifact
  cleanup and report whether the selected Go build cache exceeds the limit,
  without deleting anything.
- `make prune-test-cache`: explicitly remove stale Ori-owned temp artifacts and
  clear the selected Go build cache only above 60 GiB (`ORI_GO_CACHE_MAX_KIB`
  or the helper's `--max-go-cache-kib` overrides the limit). Before running it,
  verify no build or test in any worktree is using that cache; the command does
  not enforce machine-wide idleness. It leaves module/browser caches alone.
  `ORI_SKIP_CACHE_PRUNE=1` also skips explicit maintenance.
- `clean-test-artifacts.sh`: dry-run by default; `--delete` or
  `make clean-test-artifacts` cleans known Ori-owned prefixes. Manual cleanup
  has no age guard unless `--older-than-hours` is set.
- `list-unit-packages.sh`: application package/platform selection shared by CI
  and local tests. External tool packages are not part of this module.
- `check-cross-platform.sh`, `check-go-version.sh`: app build/toolchain checks.
- `feature-explore-snapshot.sh`: read-only evidence snapshot for the
  feature-explore skill (`.agents/skills/feature-explore/SKILL.md`): the previous
  discovery report, every worktree with its commits, checklist progress and
  branch PR state, PRs to dev, open Issues, and the commits since the last
  report, in one command. Reports and archived plans are read from the
  planning checkout on `dev` from any worktree. It never fetches or writes;
  exit 1 means GitHub could not answer and the run is incomplete.
  `make test-devtools` covers it.

## Lint & maintenance

- `make lint-new`: changed-code ratchet, not whole-tree legacy findings.
- `fix-all-lint.sh`: opt-in linter/fix aggregate.
- `fix-orihttp-errcheck.sh` / `.go`: opt-in (`FIX_ORIHTTP_ERRCHECK=1`) response
  error-handling helper.
- `merge-dependabot.sh`: batch-merge Dependabot PRs (an explicit remote write).
- `update-readme.sh`: release version/Go badges only, not product screenshots.
- `readme-refresh.sh`: staged screenshot capture/cleanup; use `make readme-audit`,
  `readme-capture`, `readme-propose`, `readme-check` with
  `docs/README_MAINTENANCE.md`. `pre-release-check.sh` checks that contract before
  badge updates.
- `check-backlog-docs.sh`: prevent retired file-backed workflow instructions.

## Assets

`generate-app-icon.sh` and `generate-menubar-icons.sh` produce application assets.

## Workflow compatibility entrypoints

```zsh
source scripts/wt.sh
wt status
wt map             # the saved multi-PR maps; wt map <name> shows where each PR stands
                   # wt map go <name> plans and starts the free ones, after one question;
                   # wt done offers it after a PR of a map merges
./scripts/devops.sh ready
```

`wt.sh` is sourced zsh so navigation changes the caller's directory. `devops.sh`,
`herdr-devflow.sh`, `away-dispatch.sh`, `away-tick.sh` and `away/*.sh` are thin
compatibility paths. Implementations, prompts, platform templates and operating
docs belong to the selected toolbox, not hidden copies in Ori. Read
[docs/devtools.md](../docs/devtools.md) before selection, setup or recovery.
The established command names remain; missing/incompatible source fails without
fetching or falling back. Legacy Away paths remain available to installed jobs.

Ori owns `devtools-project.sh` / `lib/devtools-project.zsh`: same-repository
local Claude profile provisioning, the [paired plugin worktrees](../docs/devtools.md#paired-plugin-worktrees)
`wt start` prepares and `wt done` removes, and the one verified list of them every
builder receives (`builder-scope`; `lib/plugin-worktrees.py`; the harnesses
find them through `lib/paired-plugin-source.sh`), non-overwriting secret copy,
picker/npm setup, isolated demo, and target pre-PR gates. Release implementation stays here. The canonical
planning protocol and `.herdr/devflow.toml` also remain Ori-owned.

- `make test-devtools`: normal offline wrapper/adapter coverage using fake tools;
  no companion checkout or installation required.
- `devtools-integration.test.sh --ori /absolute/ori --devtools /absolute/tools`:
  optional exact-candidate artifact/lifecycle checks with disposable Git and
  fake outward effects; `--fixtures-only` narrows to producer/consumer bytes.
- `make herdr-devflow`, `make test-herdr-devflow`, `make test-herdr-devflow-cross`:
  explicit convenience delegation to selected companion build/test/cross gates.
  Never prerequisites of normal app build/test. Binaries stay in the toolbox.
- `devtools-setup-skill.sh`: read-only resolver for the matching setup skill; no
  agent, installation or global harness change.

The selected toolbox's `docs/herdr-devflow.md`, `docs/devops-explore.md`,
`docs/away-dispatcher.md` and `docs/cutover.md` own command details and runtime
procedures. Source rollback does not reset state, reinstall helpers or cancel
jobs. Live/privileged changes require their own authorization.

## Requirements

Go toolchain installed (see `check-go-version.sh`); run from the project root.
External workflow commands additionally require the explicitly selected local
source and their documented dependencies. Application commands do not.
