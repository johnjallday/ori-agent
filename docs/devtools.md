# Ori development-tool extraction contract

**Status: source ownership cutover, not installed activation.** Ori's workflow
and legacy Away entrypoints delegate to the selected companion. Embedded helper
sources, tool suites/prompts/templates and temporary migration fixtures have been
removed after the committed companion's compatibility gates passed.
Independent companion gates, fake-only Ori adapter checks and the paired Git
lifecycle pass. Offline runtime/staging and legacy-caller compatibility are now
covered; real installed-runtime activation remains NOT RUN. Source selection
alone does not authorize setup or a service update.

Independent CLI milestone: companion `ca5b6b3c4f743c0c79a163fdcd096a83c8831c02`
(`make build test test-race check cross` passed). This is not a runtime cutover
pin; the adapter/installed-caller gates below still apply.
Wrapper/adapter milestone: companion `9d78c085996666ee0a32a8805a00eecfad46c548`,
validated with the paired fixture lifecycle and same-shell candidate rollback.
Runtime compatibility milestone: companion
`8abec2e11f07e19f65adb7ca87de2d5e0a1574a5` (`make build test check`, race/cross,
app/worktree race and paired gates passed). Final companion delivery revision:
`0c7f0cf2231e8f6f9f651d3dbca79de5075c6a1f` (independent build/test/static/race/cross
and paired checks passed). Live activation is separate.

The approved destination is the separate, local-only `ori-devtools` repository at
`/Users/jjdev/Projects/ori/devtools`. No remote, publication, installer run, or
system-service update is implied. This remains personal **Ori-specific** tooling,
not a multi-project framework. Application builds must work without the toolbox.

## Three roots, never interchangeable

| Root | Owns | Resolution |
| --- | --- | --- |
| Tool source/assets | Workflow scripts, helper/daemon Go sources, prompts, plugin templates, tool tests/docs | Explicit `ORI_DEVTOOLS_HOME`, otherwise the one stable local location above |
| Target Ori worktree | Git/GitHub operations, `.herdr/devflow.toml`, `tasks/`, canonical task-planning skill, product adapters | Wrapper anchoring or explicit target as below; common Git directory supplies repository identity |
| Stable runtime/state | Installed helper/plugin, bridge state, logs, usage, continuation dispatcher | Existing `HERDR_DEVFLOW_HOME` / `--home`, otherwise `os.UserConfigDir()/herdr/ori-devflow` |

All roots must be absolute/canonical, including symlink ancestors. Runtime/state
must not be inside either source checkout. A tool Git directory must never supply
an Ori repository ID, GitHub context, branch inventory, or planning directory.
`--repo-root` and `HERDR_DEVFLOW_REPO_ROOT` always mean **Ori**, not build inputs.
`HERDR_DEVFLOW_CONFIG` remains an explicit config override, never target selection.
Stable installed commands that only use saved runtime state must not require a
checkout; setup/build and repository operations require the appropriate roots.

Preserve `ori.devflow`, bridge state schema 1, config schema 1, snapshot headers,
existing `HERDR_DEVFLOW_*` configuration overrides, and all wake identities.
The [accepted wake v1 contract](architecture/herdr-standalone-wake-v1-contract.md)
is unchanged. Away's `com.ori.wt-away-tick` owner is distinct from
`com.ori.herdr-wake`; neither may cancel the other's events.

## Selection and targeting

### Tool selection

1. A **set** `ORI_DEVTOOLS_HOME` selects exactly that trusted local checkout.
   Empty, relative, control-character-containing, missing, or malformed values
   are errors, not requests to try another installation.
2. With the variable absent, Ori wrappers and restored `wt` functions use only
   the approved stable path above. Directly invoking a companion script by path
   explicitly selects that script's own checkout; a conflicting override fails.
   Do not search sibling folders, `PATH`, installed plugins, or user shell startup files.
3. Before executing candidate code, check a small, inert, versioned contract
   file (`devtools-contract`, exact content `ori-devtools-v1` plus newline), the
   required entrypoint and module/assets. This is a compatibility assertion,
   **not** a security signature; only select source you trust. Reject unknown
   versions before Git, GitHub, agent, or state mutation.
4. A selected-but-invalid tool fails with its exact path and recovery guidance.
   Never fetch, install, update, or silently fall back. Normal Ori CI uses fake
   installations; paired tests select a candidate explicitly.

The stable path is intentionally one owner-selected local location, not a
registry/configuration language. A future move is an explicit selector change
with tests. No process persists a feature-worktree candidate selection into a
launchd job, installed plugin, global shell file, or runtime config.

### Ori target precedence

| Invocation | Target rule |
| --- | --- |
| Ori `scripts/devops.sh` / helper / Away compatibility entrypoints | Anchor to the containing Ori checkout, even from an unrelated CWD. An explicit target override must canonicalize to that same root or be rejected; use the external entrypoint to deliberately target another checkout. |
| External scripts / helper called directly | Explicit `--repo-root` (where accepted), then `HERDR_DEVFLOW_REPO_ROOT`, then caller's Git root. Conflicting explicit selections fail. Never use tool script location as target fallback. |
| Sourced `wt` | Resolve caller's current Ori Git root on **every invocation**, never the file's source-time location. Outside a checkout require an explicit valid target. Inside a checkout reject a conflicting target override rather than silently operating elsewhere. Navigation executes in the caller's shell. |
| Installed plugin / continuation dispatcher | Preserve fixed stable helper argv and runtime-only behavior. Repository-scoped operations use validated saved Ori feature paths or explicit target, not launchd CWD or toolbox location. |
| Legacy Away tick/support shims | Their Ori path supplies the target; the stable selector works with launchd's minimal environment. No interactive startup files. Preserve source-only dispatcher use where callers require functions, not just an executable. |

Validate a target as a real Git root with the Ori module identity
`github.com/johnjallday/ori-agent` and the necessary Ori files for the operation.
A missing operation-specific adapter on a migrated target is a refusal, not a
successful no-op. An arbitrary Git repository, including the toolbox itself,
is not a valid target. Historical roots that cannot establish Ori identity get
an actionable refusal. Do not require `.herdr` config for legacy Git-only reads;
bridge mutation still requires valid bridge configuration/compatibility.

Use argument arrays and `"$@"`, never `eval` or interpolated shell programs.
Preserve stdin/stdout/stderr and child status. Selection/usage errors return 2;
missing selected tools/dependencies return nonzero with recovery. Cleanup's
special occupancy status 20 must survive wrappers. Sourced wrappers must return,
not exit the caller's shell or hide `cd` in a subshell. All safety defaults,
including protected-worktree guards, must initialize inside restored functions.
Avoid cached target/source globals surviving a switch between worktrees.

### Source versus prebuilt helper

- `HERDR_DEVFLOW_USE_SOURCE=1` runs only selected companion source with
  `GOWORK=off`; no old Ori `bin/` or stable-runtime helper substitution. Go program
  arguments follow the package path directly, with no extra `--` token. Cleanup
  instead builds a private temporary executable and removes it on exit, preserving
  safety statuses 20/21 that `go run` would otherwise collapse to 1.
- An explicit `ORI_DEVTOOLS_HOME` is candidate mode: prefer its source by default
  so an ignored old binary cannot masquerade as the candidate. An explicit
  `HERDR_DEVFLOW_BINARY` may select a paired prebuilt only after its companion
  contract/revision evidence is verified; forced-source mode overrides it.
- `make build` in the companion stamps the helper's `build-info` with a SHA-256
  digest of the Go files, module files, and contract marker. The launcher checks
  that against the selected source before executing an explicit prebuilt. This
  is local compatibility evidence, not authentication of an untrusted binary.
- Without candidate/source forcing, a prebuilt from the selected tool may be
  used only with matching build provenance. Otherwise build selected source,
  not an unrelated install. An explicitly selected binary that fails is an
  error, not an excuse to choose another binary.
- Stable runtime installation and staged wake builds use **companion** source,
  never the target's module or ambient `go.work`. Target config/state identity
  remains Ori-owned. Installed plugin/dispatcher invocation continues to use
  the already-installed stable binary; source selection alone never refreshes it.

## Historical extraction manifest and retained ownership

Extraction source revision: `8c076a15bb32895c114705a1e3a2cdf72395572c` from
`https://github.com/johnjallday/ori-agent.git`. Preserve relative paths, the original
`LICENSE`, attribution, and exact source revision in companion provenance.
Copy tracked source only; no tasks/history, secrets, state, caches, binaries, or
installed copies. Do not rewrite Ori history. Unlisted application files stay.

| Current Ori paths | Final ownership / action |
| --- | --- |
| `scripts/devops.sh`, `scripts/wt.sh`, `scripts/herdr-devflow.sh` | Move implementations; retain thin Ori entrypoints, including sourced-zsh `wt` |
| `scripts/lib/devflow-common.sh`, `scripts/lib/devops-explore.sh`, `scripts/lib/devops-explore-launch.sh`, `scripts/lib/devops-explore-evidence.py`, `scripts/devops-prompts/` | Move complete workflow libraries/assets |
| `tools/herdr-devflow/` (all commands, internal packages/tests/testdata, manifest, plugin, launchd templates) | Move complete tree; independent module with no Ori import/replace/symlink |
| `scripts/away-dispatch.sh`, `scripts/away-tick.sh`, `scripts/away/` | Move implementation/templates/installers; keep legacy tick/dispatcher/support entrypoint shims in Ori. Installed privileged artifacts are not moved or edited. |
| `scripts/devops-cli.test.sh`, `scripts/devops-explore.test.py`, `scripts/herdr-devflow.test.sh`, `scripts/wt-config.test.sh`, `scripts/wt-herd.test.sh`, `scripts/wt-done-archive.test.sh`, `scripts/wt-done-repl.test.sh`, `scripts/away-dispatch.test.sh` | Move tool behavior coverage; split product-specific RC/provisioning/pre-PR assertions into retained adapter tests, not deleted coverage. RC assertions now also run independently in Ori's `scripts/devops-release-candidate.test.sh` |
| `scripts/wt-demo-codex.test.sh` | Retain Ori demo-isolation behavior coverage; companion adds forwarding-only tests |
| `scripts/lib/devops-release-candidate.sh`, release/installer/report/smoke scripts and tests, `docs/RELEASE_CHECKLIST.md`, `docs/RC_TEST_PROTOCOL.md` | Retain product mechanics. Expose narrow target-side RC invocation; companion retains menu/read-only release views. RC library currently relies on menu globals/functions: adapt deliberately, not by copying its implementation. |
| `scripts/demo-server.sh`, `scripts/build-folder-picker.sh`, `scripts/ci-local.sh`, `scripts/smoke.sh`, all other app build/test/CI/README-capture/release tooling | Retain in Ori |
| `wt_provision_worktree` post-Git setup; `wt demo`; `wt pr` check execution | Move project behavior into narrow Ori adapters; Git creation/navigation/confirmation/push/PR flow remains tool-owned |
| `.herdr/devflow.toml`, `.agents/skills/task-planning/`, `.claude/skills/task-planning/`, `internal/workspaceplan/`, `tasks/` | Retain unchanged ownership/defaults; add approved-task producer fixture assertion |
| `docs/herdr-devflow.md`, `docs/herdr-devflow-claude-usage-signal.md`, `docs/devops-explore.md`, `docs/away-dispatcher.md`, `docs/herdr-standalone-wake-dogfood.md`, `docs/architecture/herdr-standalone-wake-v1-contract.md` | Move tool-operating material; keep short compatibility links where callers need discovery. Move accepted wake contract verbatim. |
| `.agents/skills/setup-herdr/` | Move operating content/metadata with tools; keep a tested Ori delegating entrypoint, no global skill installation |
| `Makefile`, `go.mod`, `go.sum`, `scripts/list-unit-packages{,.test}.sh`, `.github/workflows/ci.yml` | Retain application ownership; transfer tool gates and remove only actually unused dependencies; ordinary Ori gates run fake-tool adapter tests |
| `AGENTS.md`, `CLAUDE.md`, `docs/README.md`, `scripts/README.md`, `scripts/check-backlog-docs.sh` | Retain, shorten/update links and structural expectations without losing safety/worktree rules |
| `scripts/run-test-command.test.sh` | Retain test-runner coverage; replace its tool-package example with an Ori-owned fixture |
| `scripts/readme-new-refresh-worktree.sh`, `scripts/demo.sh`, `docs/feature-discovery/{DOGFOODING,PLAYBOOK}.md` | Retain product/demo/readme ownership; audit references, don't relocate merely because they mention `wt` |
| `docs/devtools.md`, new selector/adapters/fake integration tests | Retain as the cross-repository contract, not a second workflow manual |
| `scripts/devtools-baseline.test.py` | Temporary pre-cutover characterization harness; retire or port it at deletion, never require embedded tool sources in normal post-cutover Ori tests |
| `internal/workspaceplan/devtools_fixture_test.go`, `internal/workspaceplan/testdata/devtools-approved-tasks.md` | Retain producer contract; companion carries identical Markdown and consumer assertion |

The table records **extraction-base paths**, not files still present in Ori.
The staged migration retained originals and immutable script fixtures until the
independent, paired and runtime-compatibility gates passed. Those temporary
copies and the baseline-only harness are now retired. An exact `git archive` of
baseline `8c076a15bb32895c114705a1e3a2cdf72395572c` remains historical recovery
independent of replaced wrappers; it is never an implicit runtime fallback.
Existing active worktrees keep their own files: no bulk edits, rebases or resets.

`make herdr-devflow`, `make test-herdr-devflow` and
`make test-herdr-devflow-cross` are explicit convenience delegation through
`scripts/devtools-make.sh`. They are not normal app build/test dependencies;
artifacts and tool/platform/race coverage belong to the companion. Ori's package
enumeration excludes the removed tool tree. Both extracted dependencies (TOML
and x/sys) are also used by the application, so no module removal is warranted.
`scripts/devtools-setup-skill.sh` resolves the one matching external operating
skill read-only; the retained Ori skill delegates without a harness-wide install.

## Adapter invariants

- **Provisioning:** tool owns Ori Git creation. Ori owns the local Claude profile
  (preserve existing settings; manage only the exact paired directories described
  below), the existing default deny floor, folder-picker build, `.env` copy
  only from dev when target absent (`cp -p`), and npm setup. Preserve actual
  warning/return behavior: the current function explicitly fails Git creation
  and warns on secret-copy failure; it has no explicit failure guard for
  picker/npm before its final `return 0`. Test caller shell options before
  changing that behavior. Use invented secret fixtures only.
- **Demo:** do not replace `wt demo` with a raw call to `demo-server.sh`.
  `wt demo` passes Codex home unless opted out and removes its sandbox on exit;
  the standalone script does neither automatically. Preserve port 8931, build
  in target, isolated HOME/data/CWD, desktop suppression, browser opt-in,
  Codex opt-out, exit status and guarded cleanup in an Ori-owned wrapper.
- **Pre-PR:** execute target `make ci-local` before push; failure pushes nothing;
  keep explicit `--skip-checks` visible. The old implementation skips a missing
  `ci-local.sh`; new tools must not apply that shortcut to a migrated checkout.
  After a successful push, run the target's `post-push` (_Local macOS gate_
  below); its failure never fails the delivery.
- **Cleanup:** never treat missing selected helper/config/adapter as proof of
  no agents or schedules. Preserve active-occupancy refusal, interactive
  unknown-state acknowledgement, trusted Issue membership and task archiving.
- **Release:** target-owned actions retain promotion confirmation, installer
  isolation and GitHub environment review. A toolbox Makefile/release script
  is never a substitute for target mechanics.

### Project adapter API (v1)

The companion invokes the target's `scripts/devtools-project.sh` with zsh and
separate argv: `v1 provision <dev-path> <permission-mode>`, `v1 demo [port]`,
`v1 pre-pr`, `v1 post-push`, `v1 demo-sandboxes list|remove`, `v1 plugin-permissions`,
`v1 plugin-worktrees plan|prepare <plan-root> <feature>`,
`v1 plugin-worktrees list|remove` and `v1 builder-scope <plan-root> <feature>`
(below). Ori validates the target and
same-repository provisioning source; its library owns permissions/secrets,
picker/npm, demo environment/cleanup, paired plugin worktrees, and target
`make ci-local`. No configuration/model defaults move to the companion.

An action the adapter does not know exits 2 (`Unknown project adapter action`).
For the optional actions (`post-push`, `demo-sandboxes`, `plugin-worktrees`,
`builder-scope`) the companion reads status 2 as an older checkout and behaves
as it did before the action existed, so `post-push`, `plugin-worktrees` and
`builder-scope` never exit 2 themselves.

### Prototype references at worktree creation

While the plan still lives in dev, `provision` snapshots its prototypes into
the new worktree. This uses the existing v1 call before the companion moves
planning Markdown and hands off to a builder. The feature's base must include
this adapter. Existing worktrees are unchanged.

- Link a reviewed screen from the task list or PRD as
  `[Prototype](prototypes/library/index.html)`. A path like
  `tasks/prototypes/library/index.html` also selects the whole `library`
  folder, including its screenshots, scripts and walkthroughs. A single file
  such as `prototypes/sketch.html` works too. Use letters, digits, dots, dashes
  and underscores for the top-level name, starting with a letter or digit.
- For a task list with a `PR map:` line, the map introduction and matching
  `Feature:` section may also name designs. Without a link, the adapter looks
  for `tasks/prototypes/<feature>/` or `tasks/prototypes/<feature>.html`.
  Only a linked `feature/<name>` checkout with a matching task list or PRD in
  dev qualifies. The adapter sees the same inputs for an ad-hoc checkout
  that reuses an already planned feature's exact name.
- The copy is independent and ignored by Git. Existing copies are kept.
  Hidden assets are skipped. A missing entry, link, special file or copy
  error produces a warning for that prototype. Symlinked planning directories
  stop provisioning. Issue snapshots never select files.
- `wt done` drops the worktree copy with the checkout. The original stays in
  dev, where another feature can still use it.

### Local macOS gate

`pre-pr` on a Mac leaves one line in the worktree's own Git directory
(`ori-local-gate`: the commit the gate passed on and the platform). Nothing is
written to the working tree. A gate that starts again removes the line first,
so a failed, interrupted or stale run leaves none.

`post-push` takes no argument. `wt pr` runs it in the target after its push
succeeds and before it opens the pull request, so the status is there when the
pull request's checks start. If the line names the checked-out commit, the
adapter posts the commit status `ci-local/macos` (state `success`) on it through
GitHub's REST API and removes the line. Ori's CI reads that status and runs
no hosted test for the pull request; one that changes how GitHub itself builds
and tests keeps its hosted Linux jobs, without the hosted Mac
([CI triage](CI_TRIAGE.md#reading-the-native-checks-and-queues)).

| Status | Meaning | Companion |
| --- | --- | --- |
| 0 | Reported (one line on stdout), or nothing to report: no gate ran here, it ran on another commit, or not on a Mac | Continues |
| 1 | GitHub did not take the status (one line on stderr); the line stays, and running the action again by hand retries | Continues: every hosted job runs, as for a commit without the status |
| 2 | An adapter without the action | Continues silently |

The status is posted as whoever `gh` is signed in as, and CI counts it only
from the repository owner. A fine-grained token needs the repository permission
_Commit statuses: Read and write_; a classic one needs the `repo` or
`repo:status` scope. Without it GitHub answers
`403 Resource not accessible by personal access token` and the action exits 1.

The push and the pull request stay the companion's. A companion without this
call leaves the line unread, and nothing else changes.

### Permission mode

`provision` takes one of three modes. Any other word is refused with status 2
before anything is written, and is never interpolated into JSON.

| Mode | `defaultMode` in a new profile | Paired plugin grant |
| --- | --- | --- |
| `inherit` | none: the builder starts in the person's own Claude Code default | yes |
| `acceptEdits` | `acceptEdits` | yes |
| `bypassPermissions` | `bypassPermissions` | no |

A feature's local profile can lower Claude Code's mode but not raise it. Claude
Code 2.1.354 reads `acceptEdits` from `.claude/settings.local.json` ahead of the
person's own settings, and ignores `auto` and `bypassPermissions` there. So
`acceptEdits` holds a builder in accept edits, where it stops at each command
outside the allow list, even when the person's own sessions run in `auto`. And
`bypassPermissions` skips nothing: the builder starts in the person's default,
without a plugin grant. `inherit` is the mode for a builder that should run as
the person's own sessions do, and the one an unattended run needs.

Every mode writes the deny floor. An existing profile keeps the mode it has;
only the paired directories in it are managed. `plugin-permissions` creates a
missing profile as `inherit` does. An adapter cut before `inherit` refuses it
with status 2; the companion then provisions that checkout with `acceptEdits`
and says so.

### Paired plugin worktrees

When the **same builder** (Claude, Codex or Pi) is assigned required plugin work, name only those
plugins immediately after the title of `tasks/tasks-<feature>.md`:

```markdown
# My feature

Paired plugins: `music-project-management, reaper-plugin`
```

Either ID works alone. This is owner-approved plan metadata, not an instruction
read from an Issue, PRD or arbitrary path; a flag, path or starter checklist names
no plugin. Each named plugin gets one linked worktree named `<feature>` on
`feature/<feature>`:

| ID | Prepared worktree under `$HOME/Projects/` |
| --- | --- |
| `music-project-management` | `ori/plugins/music-project-management-worktrees/<feature>` |
| `reaper-plugin` | `ori/plugins/reaper-plugin-worktrees/<feature>` |

`wt start` prepares them (see _Preparation_ below): its plan shows one Plugins
line per named plugin, and after the confirmation it creates the missing ones
from the plugin's freshly fetched `origin/main` with no upstream. One already
made by hand per the plugin's `AGENTS.md` is verified and kept. Planning and
the builder never create one.

An `inherit` or `acceptEdits` provision step adds only verified directories to
`permissions.additionalDirectories` in the **Ori feature** `.claude/settings.local.json`.
It checks the expected source origin, Git registration, branch and canonical
path, not just folder names, and runs the pairing check before adding a grant
(_One verified list for every builder_ below). Missing/unprepared plugins get no grant; unrelated
Ori work can continue. `provision` never creates a plugin worktree, so the remote
Start, which provisions but does not prepare, grants only what is already there.
No plugin command allowlist is imported, and no global permissions, installed
plugins or release pins change. `bypassPermissions` gets no grant.
This grant is how Claude Code receives the verified list. It is not OS-level
isolation, and Codex and Pi do not read it: they receive the same list
differently (_One verified list for every builder_ below).

If the header is added later, update the approved checklist **in the feature**
then run `zsh scripts/devtools-project.sh v1 plugin-permissions` there and start
a fresh Claude session. This prepares any missing named worktree exactly as a
start does, then recomputes just the two managed paths, granting the verified
ones even when another could not be prepared (it then exits 1). Remove the
header and refresh to revoke them; the worktrees stay. Recheck identity on
resume; do not retarget or reuse a granted directory during the feature. Never
override a single-tree handoff or older companion instructions that prohibit
paired editing. Use the separate builder until those owners adopt the
paired-worktree contract.

#### Preparation

Four `v1` actions, additions that leave `devtools-contract` at
`ori-devtools-v1` and `provision`/`plugin-permissions` arguments unchanged. All
of them read the header with the grant's parser and check a worktree with the
grant's identity check (`scripts/lib/feature-claude-profile.py`); there is no
second list of plugin paths. Each prints one TAB-separated line per named plugin,
in header order: `<state>\t<plugin id>\t<worktree path>\t<note>`, the note being
human text. A plan that names no plugin prints nothing.

| Action | Runs in | States |
| --- | --- | --- |
| `plugin-worktrees plan <plan-root> <feature>` | any checkout of the repository | `create`, `ready`, `blocked` |
| `plugin-worktrees prepare <plan-root> <feature>` | same | `created`, `ready`, `blocked` |
| `plugin-worktrees list` | the feature worktree (`feature/<dir name>`) | `merged`, `open`, `unmerged`, `dirty`, `unknown`, `unverified` |
| `plugin-worktrees remove` | same | `removed`, `failed` |

`<plan-root>` is the checkout whose `tasks/tasks-<feature>.md` holds the plan
(dev at a start, the feature afterwards) and must share the adapter's Git
repository. `list`/`remove` read the feature's own `tasks/`.

- **`plan`** changes nothing and fetches nothing. `ready`: the path passes the
  identity check (registered linked worktree of the verified checkout, on
  `feature/<feature>`, canonical path) and the pairing check. `create`: the
  checkout verifies, the path does not exist, the branch does not exist and no
  Ori checkout already grants the path. Otherwise `blocked`, the
  note saying why: the plugin checkout is missing, symlinked or not a Git
  checkout, or its `origin` is not `github.com/johnjallday/<id>`; something
  other than this feature's worktree is at the path (a folder, a symlink, another
  branch's worktree such as a kept candidate); `feature/<feature>` already
  exists in the plugin with nothing at the path; or the pairing check fails
  (a conflicting grant, or another process working in it). Status 0 even with `blocked`
  lines; 1 for a malformed header, a foreign plan root or bad arguments.
- **`prepare`** re-plans every named plugin first and creates nothing if any is
  blocked. It then fetches `origin main` for each one to create; a failed fetch
  bases it on the last fetched `origin/main` and says so in the note (no
  `origin/main` at all is `blocked`, again before anything is created). Last it
  runs `git worktree add --no-track -b feature/<feature> <path> <fetched commit>`
  per plugin, making the `-worktrees` folder if needed, and verifies the result.
  A failed add is `blocked` and deletes the branch the add left behind, but only
  while it still points at that commit and no worktree uses it. `ready` ones are
  never recreated, reset, switched or re-pointed. Status 0 only when every named
  plugin is `created` or `ready`; otherwise 1.
- **`list`** names only worktrees that exist at their path, in this order of
  precedence: `unverified` (fails the identity check), `dirty` (anything in
  `git status --porcelain`, untracked files included), then the plugin's pull
  requests from `feature/<feature>` as GitHub reports them (`gh pr list --repo
  johnjallday/<id> --head feature/<feature> --state all`): `open` if any is open,
  `merged` if a merged one's head commit is the branch head, `unmerged`
  otherwise (none opened, closed unmerged, or commits after the merged head),
  `unknown` when GitHub cannot be asked (no `gh`, offline, unreadable answer).
  Plugin pull requests are squash-merged, so ancestry is never taken as proof.
  Outside a `feature/<dir name>` worktree `list` and `remove` print nothing;
  status 1 for a malformed header.
- **`remove`** lists again and acts only on `merged`: `git worktree remove`
  without `--force` (ignored files go with it; untracked files refuse), then
  `git update-ref -d refs/heads/feature/<feature> <merged head>`, which deletes
  the local branch only if it has not moved. Never the remote branch, another
  feature's worktree, a main checkout or a kept candidate. Status 1 if any
  removal failed.

Nothing is ever created in a plugin's main working tree, a kept candidate or an
installed plugin; the fetch moves only the main checkout's `origin/*` refs, and
the worktree registration lives in its `.git/worktrees/`.

**Which adapter answers at a start.** The dev worktree's, with `<plan-root>` set
to dev: before the feature exists it is the only Ori checkout that is certain to
exist, and it holds the plan. The feature's adapter, cut from the freshly fetched
`origin/dev`, still does the grant. When dev's adapter lacks the actions (status
2), `wt start` behaves as it did before them: no Plugins line, and the grant
covers only worktrees already made by hand.

**Start order.** Each failure leaves a state from which `wt start <feature>` runs
again; prepared plugin worktrees then show as `ready`.

1. Plan (no change, no fetch): resolve the feature as before; if a task list is
   present, run dev's `plan`. Status 1 is refused with its reason before the
   preview. Show one Plugins line per result, `create` marked as a step that is
   not undone. Any `blocked` line refuses after the preview without asking, also
   with `--yes` or no terminal.
2. Confirm as before. Declining changes nothing, a fetch included.
3. Run dev's `prepare`. A failure stops the start before the Ori fetch, before
   the Ori worktree exists and before any builder.
4. Create the Ori worktree from the freshly fetched `origin/dev` and `provision`
   it, which grants the verified plugin worktrees from dev's plan.
5. Copy the planning documents, hand off to Herdr (or not, with `--no-herdr`),
   change directory: all as before.

A failure in step 4 after the Ori worktree exists is today's provisioning
failure, reported as before; the plugin worktrees are already prepared. `wt new`
has no task list and so no Plugins step.

**`wt done`.** Next to the demo-sandbox step, after the Ori worktree's own
confirmations and before it is removed (its task list is still there), `wt done`
runs the feature's `list`, names every non-`merged` line with its reason and
keeps it, asks once about the `merged` ones, and on yes runs `remove`. Status 2
skips silently; any other failure is reported and never stops the Ori worktree's
removal. `wt rm` is unchanged.

#### One verified list for every builder

`builder-scope <plan-root> <feature>` prints the plugin worktrees a builder may
be given, one line per named plugin in header order, in the same TAB-separated
shape. It is the one list a preview (dev as plan root), a launch and a resume
(the feature as plan root) read, whatever the builder. Ori stays kind-agnostic:
how a `verified` path is handed over is the companion's choice, per the
cross-repository contract (Claude: the grant above; Codex: one `--add-dir`
each, Ori staying the working root; Pi: named in its instructions only, since Pi
has no directory scope of its own).

| State | Meaning |
| --- | --- |
| `verified` | Identity and pairing checks pass; it may be handed to the builder |
| `create` | Not prepared yet; a start would create it (a preview only) |
| `in-use` | Identity verifies, but another process's working directory is inside it, or `lsof` cannot tell |
| `blocked` | Not this feature's verified worktree, or a conflicting grant; the note says why |

The **pairing check** is the grant module's, so `plan`, `prepare`, `provision`,
`plugin-permissions` and `builder-scope` agree. One writer per worktree:

- No other Ori checkout's `.claude/settings.local.json` grants the path (or a
  folder inside it). The match is exact, so an old feature's stale grant blocks
  even a worktree still to be created.
- This feature's own profile grants nothing else of the plugin: not its source
  checkout, another of its worktrees (a kept candidate, say) or a folder above
  them (`~/Projects/ori`). The person removes that entry; Ori never does.
- No other process works in it. The process asking, and the processes running
  it, are not counted, so a builder checking its own scope is not its own rival.

A start (`plan`, `prepare`) shows `in-use` as `blocked` and so refuses. The
checks gate only **adding** a grant. An existing grant stays while its identity
verifies, even when its builder now works there, and nothing is ever deleted,
reset or rewritten when a check fails. Revocation is unchanged: remove the
header, or let the identity check fail. On a resume, `in-use` means "decide
with the session's own identity". The companion compares the processes with its
bound builder before continuing, and never widens a running session to a
plugin it did not launch with. An older adapter answers 2, so the companion
keeps the existing single-worktree scope for every builder but Claude's
existing grant.

### Demo sandbox ownership

Every demo sandbox (`wt demo`, `scripts/demo-server.sh`) records the worktree
that made it in `.ori-demo-owner`. `demo-sandboxes list` prints one
`<kind><TAB><path>` line per `ori-demo.*` directory directly in `$TMPDIR`:
`owned` (this worktree's, no process running from it), `in-use` (this
worktree's, but a process's working directory is inside it, or `lsof` cannot
tell), or `unmarked` (no record, idle). Another worktree's sandboxes are never
listed. `demo-sandboxes remove` deletes only the `owned` ones, checking each
again, and prints `removed`/`failed` lines. `wt done` lists them, asks, and then
removes them before it removes the worktree; it never removes an `unmarked` one.

Creating work against a base without the adapter refuses before Git creation.
A migrated checkout missing its adapter also refuses pre-PR checks. An older
checkout without the selector may still run its existing `scripts/ci-local.sh`
through `make ci-local`; no gate at all refuses unless `--skip-checks` was
explicit. Missing demo/RC adapters refuse rather than load old workflow code.

`make test-devtools` tests wrappers/project mechanics with fake tools and invented
secrets, independently of the companion. It runs in `ci-local` and the CI
adapter job. `scripts/devtools-integration.test.sh --ori /absolute/ori --devtools
/absolute/tools` stages exact adapters/wrappers into temporary Git repositories
without embedded helpers. A temporary Go overlay exercises the companion's
retry classifier against the selected Ori workflow and the download wrapper
with a fake module transfer. `--fixtures-only` runs the paired contracts but
skips the disposable lifecycle. Neither command installs tools or touches live
state.

## Artifact fixture and compatibility matrix

Ori owns `internal/workspaceplan/testdata/devtools-approved-tasks.md`, rendered
from the minimal Bridge Plan characterized before extraction. The producer test
compares exact bytes; the companion carries an identical fixture and asserts the
next task is
`1.1 Wire the approved path — _unassigned_`, with no planning-starter marker.
The now-retired baseline harness characterized the original CLI before cutover.
Source-mode unknown commands exit 1 through `go run`, while prebuilt execution
returns 2; companion tests preserve that distinction. Cleanup is deliberately
separate: its selected-source temporary executable preserves safety codes 20/21.

Ori also owns `internal/workspaceplan/testdata/devtools-pr-map.md`, the PR map
that `wt map` is tested on. It is the example in the planning skill
([Part 3: PR map](../.agents/skills/task-planning/references/pr-map.md)), byte for byte, and
`internal/workspaceplan/pr_map_contract_test.go` fails when the two differ. The
skill states the lines `wt map` reads; change a line there, in the fixture and in
the companion's copy together. A map lives only in the dev worktree's `tasks/`,
and Ori has no reader of its own. Both sides are additive: an Ori checkout
without this fixture works with a companion that has `wt map`, and a companion
without the command prints its usage, as for any command it does not know.

`wt map go <name>` plans and starts the free PRs of a map. A person runs it; it
asks once, then stays in the foreground until each PR it took on is started,
stopped or given up with a reason. At most three PRs of a map are under way at
once; run it again for the rest. Ctrl-C ends the wait: planners go on and save
their lists, nothing more starts, and the next run goes on from there. It runs
`wt start` itself and answers that command's confirmation, so a planner needs
no permission to start anything. Planners open in Herdr.app, where `wt start`
puts builders, so Herdr.app must be running; the planner of `wt plan` still
opens in the Herdr CLI. Three things in Ori are read by it, and the same
contract test pins them:

- the heading `Map planning mode` in the planning skill, which a planner's
  prompt names. It is read from the dev worktree; without it there no planner is
  launched;
- the `planning-starter` marker, as for `wt plan`: the save that removes it is
  what starts the builder;
- the `Stopped: ` line of a planner that could not plan its PR. Its fixture is
  `internal/workspaceplan/testdata/devtools-map-planner-stopped.md`, also an
  example in the skill, byte for byte.

A companion without `go` refuses `wt map go <name>` as two map names and starts
nothing.

A merge moves a map. `wt map <name>` marks an open or building PR that is
behind a merged PR of the same map: both list a path in **Touches**, and its
branch does not contain that PR's merge commit. `wt map` fetches nothing, so a
merge this clone has not seen is `not confirmed`. `wt map go <name>` first
fetches `origin dev`, which moves no branch or checkout, then asks each such
PR's builder once, before it plans or starts anything. It types one prompt
into the builder's own Herdr.app terminal, and only when that builder was last
seen waiting for input. For an `idle` builder Herdr itself checks this at the
moment of the send; for one that has ended its turn (`done`) no such check
exists, so a person who resumes it in that instant gets the prompt queued. It
never starts an agent, and never merges, rebases or pushes a branch.
`wt done` on a PR of a saved map, when its merge is confirmed and a person is at
the terminal, says what the merge freed and what is now behind, and asks once.
Yes fast-forwards the dev checkout when that is safe (on `dev`, no changes to
tracked files, and nothing that `origin/dev` lacks), then goes on as
`wt map go <name>` does. No, or no terminal, prints that command and changes
nothing. A feature that no map names finishes exactly as before. Ori owns one
more word:

- the heading `Map catch-up` in the planning skill, which the catch-up prompt
  names. It is read from the builder's own worktree. A builder whose branch
  has no such heading is not asked, and `wt map go` names it instead.

A companion without this step finishes `wt done` as before and asks no builder.

A map can land on its own branch. The line ``Lands on: `epic/<name>` ``, on a
line of its own before the first PR section and naming the map's own name, marks
it. Its PRs are then cut from `epic/<name>` and opened into it. `wt pr` arms
GitHub's auto-merge on each one as a squash, and `wt map go` arms it on the PR
that takes `dev` into the epic as a merge commit. Each is armed only when
GitHub's rules for the epic require checks: `rules/branches/epic/<name>` lists
a `required_status_checks` rule from an `active` ruleset. The ruleset is a
person's to import, from `docs/epic-ruleset.json` (GitHub: Settings → Rules →
Rulesets → Import a ruleset). It covers `refs/heads/epic/**`, has no bypass,
and requires the five checks `dev` requires: `Lint`, `Frontend Lint`,
`Build (macos-latest, go.mod)`, `Unit Tests (macos-latest, go.mod)` and
`Unit Tests (ubuntu-latest, go.mod)`. The tool arms on any one required check,
so a ruleset made by hand must require all five. The tool arms auto-merge
through the GraphQL mutation and never through `gh pr merge`, which merges at
once when GitHub could merge the PR now.

For a marked map, `wt map go <name>` stays in the foreground until one PR from
the epic into `dev` is open. Nothing arms that PR, and a person merges it. A
map without the line reads and runs as before. Ori owns three more things here:

- the mark, and the marked map in the skill, byte for byte the same as
  `internal/workspaceplan/testdata/devtools-pr-map-epic.md`, the map
  `reading-list`;
- the heading `Map checks failed`, read from the builder's own worktree as
  `Map catch-up` is. The [selective retry contract](CI_TRIAGE.md#marked-map-retry-evidence)
  distinguishes a withheld retry, a refusal and a failed retry. If an older
  checkout can't receive the handoff safely, name the PR for a person instead;
- the rule that auto-merge is armed only on PRs into a marked map's epic, by
  `wt pr` and by `wt map go` on the PR that takes in `dev`.
  `TestAutoMergeIsArmedOnlyOnPRsIntoAMarkedEpic` counts every mention of
  auto-merge in any spelling and every word that arms something, and allows
  `--auto` nowhere and `gh pr merge` only where it is forbidden;
- the ruleset in `docs/epic-ruleset.json`, which the companion's line names
  when the rule is missing.

The final PR's description quotes the map as it stood when that PR opened, so
the person who reviews it reads what was wanted in the map's own words:
everything above the first PR section without the mark, and each PR's
`- **You get:** ` and `- **Check:** ` bullet beside its pull request. Nothing
keeps the map as it was first agreed, so a map edited during the run is quoted
as edited. Ori owns those words: the paragraph that begins `Why:` in both
fixtures, and the two bullets. `TestPRMapSaysWhyAndWhatTheFinalPRQuotes` pins
them in the skill's rules and in both examples. The companion decides nothing on
them and refuses nothing over them, so a map saved without them still runs and
its final PR says less. The description is as public as the repository, which
`tasks/` never was: the skill tells whoever writes a map so, and the companion
sets a name after `@` in code marks, so that GitHub notifies nobody. A final PR
a person opens by hand is theirs, and the companion writes nothing into it. A
companion that predates this names each PR with its pull request and nothing
more.

The final PR also repeats, under each PR, what its builder wrote for the person
who checks it: the words of the `## Start` and `## Try on this Mac` sections of
that pull request's description, and its `## Second read` folded below them.
Ori owns the three headings and their order. The companion finds each section
by its heading and reads it to the next heading of that level or above, so the
skill tells a builder to write the sections to stand alone and to begin what
follows them with a `## ` heading. The companion does not pass the words on as
Markdown. It sets them again as HTML it writes itself, with every character of
theirs escaped, so a slip in one pull request cannot hide what follows it in
the final PR: paragraphs, lists, code, bold and links come out as written, and
anything else is shown as it was typed. `testdata/devtools-pr-body.md` is one
description that follows the rules, the same bytes as the companion's own
copy, and `TestFinalPRRepeatsHowEachPRSaysToTryIt` pins the rules and its
shape. The companion reads each description once, when the final PR is about
to open, and waits while one cannot be read. A description without the
sections costs nothing: that PR is listed with what the map said. A companion
that predates this quotes the map and nothing from the pull requests.

A companion that predates the mark reads a marked map as a map into `dev`.
A `dev` that predates these rules sends a builder behind a merge to merge
`origin/dev`, not the epic, and the epic is cut from that `dev`. So mark a real
map only once `dev` holds these rules and the companion that reads the mark is
selected: after this change merges and its companion is promoted.

### Marked-map synchronization

This is the contract for the batching companion, not evidence that it is selected.
An older controller can still take in `dev` after every child. Use one controller
version for the whole run. No change to `ori-devtools-v1`, map syntax, protection
or unmarked maps. Preview reports the same decision as `wt map go` and the one
confirmed pass after `wt done`, but writes nothing. Unknown remote state is not
permission to act.

- **Deferred.** Finish merged children, notify siblings behind on shared files
  and start free work against the epic. A newer `dev`, overlapping paths, a red
  check or a planner's prose alone never requests a sync.
- **Needed early.** A person explicitly identifies a blocked child and the full
  `dev` commit it needs to proceed. Verify the child belongs to this map and is
  unfinished, and the commit is on fetched `dev` but not the epic. Show the
  request in the confirmation; don't parse a **Needs** note as authorization.
  Batch through the confirmed `dev` tip. The other trigger is a confirmed merge
  conflict between the fetched epic and `dev` tips (a three-way merge check,
  not a failed fetch or unknown mergeability). Show both tips and the conflict
  to a person; keep one protected intake PR for resolution. Never resolve it
  automatically. Hold dependent work, not unrelated child catch-up.
- **Final target.** Under one map lock, on the first confirmed pass that sees
  all approved children merged into this epic, save the freshly fetched `dev`
  SHA atomically **before** cleanup or remote effects, even with a sync open.
  Key it to the repository, marked map, epic and approved child identities in
  durable shared state, not a child checkout. Another pass, including from an
  older Ori checkout, must reuse it. An old record without a target captures
  once at that first confirmed observation; don't reconstruct it from dates.
  Preserve existing records. On unreadable state, changed membership, missing
  history, rewritten `dev` or failed persistence, stop and explain rather than
  silently choose a new target. Never mix in an older writer that ignores it.
- **Open or blocked.** Before creating a branch or PR, reconcile same-repository
  intake history for this exact base, head ref and full SHA. Keep a single open
  intake, even an older one; wait for it and recheck ancestry. A merged sync is
  not proof of containment. Never replace a manually closed, still-needed sync
  by advancing the SHA: ask a person to reopen or resolve it. Report collisions,
  multiple matches, failed checks and conflicts. After an interrupted write,
  reconcile the pinned `epic-intake/<name>/<sha-prefix>` ref and PR before
  continuing; if the outcome remains uncertain, wait. Do not duplicate a PR,
  move its head or push to the epic. Only protected merge commits bring in `dev`.
- **Ready.** If the target is missing, request that pinned commit, not the
  latest `dev`. If the fetched epic contains the target, no further sync is
  due. Recheck child merges, containment and any outstanding intake immediately
  before opening the one epic → `dev` PR. Reconcile existing and interrupted
  final PRs too; respect a person's closure or edits. Later `dev` commits don't
  restart the cycle. Report new conflicts for human resolution on the final PR;
  only a person merges it.

### Compatibility matrix

Optional paired validation compares fixture bytes/hashes between exact candidate
paths, and requires each named producer and consumer test to have run. It fails
against a companion that carries no copy of the PR map or of the stopped
starter. Never copy/import the renderer into the companion. A mismatch is a
cross-repository gate failure requiring review, not automatic fixture overwrite.

| Combination | Required behavior / evidence |
| --- | --- |
| Old Ori + its old scripts | Keep current behavior; no bulk mutation. Existing fixture coverage is baseline only. |
| New Ori wrappers + v1 candidate | Explicit independent roots, matching contract/fixture, fake-only normal tests plus paired candidate gate |
| New wrappers + absent/malformed/stale tool | Nonzero diagnostic, no fallback, no mutation |
| Candidate explicitly targets old Ori | Allow validated read-only paths; retained demo/CI/RC adapters may be used only where their tested contract exists. Refuse unsupported provisioning/demo/RC, missing CI or unverified cleanup with recovery. Never source an entire old `wt` as a fallback. |
| Legacy installed plugin / continuation dispatcher | Same stable helper and runtime-only argv; old installed binary remains unchanged until separately authorized setup |
| Legacy Away tick/support paths | Retained Ori shims resolve stable tool with sanitized environment; preserve source-only library contract |
| Forced-source cleanup | Build/run selected companion source against target Ori; never use stale Ori `bin/` or quietly skip guard |
| Toolbox or unrelated checkout as target | Reject before external calls or state writes |
| Existing feature/planner/schedule/overnight state | Same common-dir identity and schema; unknown/corrupt data fails closed; no reset, duplicate agent, or namespace migration |

These rows have offline fixture evidence, not live-system certification. The
old-script baseline remains historical evidence; active user worktrees were not
modified or re-run. Group-1 fixtures used inert Git metadata under the original
no-worktree rule.
The user subsequently authorized linked worktrees only inside disposable test
repositories. The lifecycle gates exercise these; existing user worktrees remain
untouched. Live agents, GitHub writes and platform operations remain untested.

## Recovery and cutover gate

The companion is a separate durable local repository, not an installed runtime.
An owner can select a known-good **durable** local candidate with
`ORI_DEVTOOLS_HOME`; unset it to return to the approved stable location. Validate
its contract, source revision, fixture hash and helper provenance before use.
A bad explicit selection must fail rather than appear to roll back successfully.
For an unavailable wrapper/selector, invoke the known-good companion script
explicitly with `HERDR_DEVFLOW_REPO_ROOT` set to the intended Ori root; for `wt`,
source that companion's `scripts/wt.sh` from the target checkout. These recovery
paths must pass the same integration tests before deleting embedded tooling.

Rollback selects source; it does **not** reinstall a helper, reset state, cancel
jobs, switch active agents, or modify root-owned wake files. Installed-runtime
refresh is a separate explicitly authorized operation. The selected companion's
`docs/cutover.md` is the detailed operator guide. From the intended Ori checkout:

```zsh
ori=$(git rev-parse --show-toplevel)
export ORI_DEVTOOLS_HOME=/Users/jjdev/Projects/ori/devtools
git -C "$ORI_DEVTOOLS_HOME" status --short
git -C "$ORI_DEVTOOLS_HOME" rev-parse HEAD
source "$ori/scripts/wt.sh"
```

For wrapper-independent recovery, set `HERDR_DEVFLOW_REPO_ROOT="$ori"`, invoke
`bash "$ORI_DEVTOOLS_HOME/scripts/herdr-devflow.sh" --repo-root "$ori" help`,
or source `"$ORI_DEVTOOLS_HOME/scripts/wt.sh"` directly. Select another reviewed
**durable** checkout to roll back source; unset `ORI_DEVTOOLS_HOME` to return to
the approved location. Do not rewrite that stable checkout underneath jobs.

An interactive export does not change an installed launchd job's environment.
Legacy Away jobs continue through the retained Ori path and fixed stable source;
plugin/continuation jobs continue through their stable installed binary. Preserve
those paths, queues and schedules. Inspect active consumers before any separately
authorized refresh; do not drain/cancel/reinstall automatically. All live
runtime/privileged capabilities remain **NOT RUN**.

Offline evidence includes the real candidate replaying unchanged plugin and
continuation argv against temporary version-1 state with source unavailable;
corrupt/future state is refused unchanged. The sanitized Away caller test uses a
fake installation and redirects only the disposable selector's fixed default.
Setup/wake tests assert separate build roots, `GOWORK=off`, failed-build retention,
private staging, digest/administrator argv, and unsupported-platform refusal.
Existing state/retry/locking, native-session and cleanup suites remain in the
companion; no schema, ID, wake ownership or state-reset operation was introduced.

Execution evidence and the checkout inventory are in the ignored active
`tasks/findings-extract-devflow-tooling.md`. The canonical planning protocol stays
in [task-planning](../.agents/skills/task-planning/SKILL.md).
