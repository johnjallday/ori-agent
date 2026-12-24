# CLAUDE.md

This file provides product architecture guidance to Claude Code (claude.ai/code).
`AGENTS.md` is authoritative for repository safety, validation and worktrees.
Personal workflow implementations live in a separate local repository; read
`docs/devtools.md` for the retained entrypoints, selection and recovery contract.

## Project Overview

**Ori Agent** is a modular framework for building tool-calling AI agents. The system provides multi-agent orchestration, workspace collaboration, MCP (Model Context Protocol) integration, skills management, and HTTP interfaces for building autonomous AI systems.

**Key Design Philosophy**: Tool capabilities are provided via MCP servers and skills. Plugins are bundles of those: Ori installs Claude Code- and Codex-compatible plugins (`internal/plugin/`), registering their MCP servers and skills, plus an optional sandboxed Workspace Surface. The old gRPC plugin system that ran tools in-process is gone; see `docs/plugins.md`.

## Build & Development Commands

```bash
make deps          # Download/tidy modules
make build         # Server -> bin/ori-agent (or ./scripts/build-server.sh)
make menubar       # macOS menu bar app -> bin/ori-menubar
make all           # deps + server + menubar
make run-dev       # go run ./cmd/server
make run           # Build, then run the binary
make run-menubar   # Build and run the menu bar app (macOS)
make help          # Every target

PORT=9000 go run ./cmd/server   # Default port is 8765
```

`make run` and `make run-dev` stop unless `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` is set (`make check-env`). Keys can also be saved in Settings; a saved key wins over the environment variable (`GetAPIKey` in `internal/config/config.go`).

**Branch worktrees and `~/Test`**: `scripts/branch-server.sh start` runs `go run ./cmd/server` against a throwaway workspace directory (`ORI_BRANCH_WORKSPACE_ROOT`, else `WT_TEST_WORKSPACE_DIR`, else `~/Test`) that it **empties on every start**. The server's data dir goes inside it (`<root>/.ori-data`), the root is pre-confirmed, and onboarding is marked done (`ORI_BRANCH_ONBOARDING=1` keeps the wizard). A branch starts in one of two states:
- **Empty** (default): onboarding done and nothing else. No assistant, no Default model, no HQ.
- **On Boarded** (`ORI_BRANCH_START=onboarded go run ./cmd/server`): once the server this start launched answers, the branch's own API hires the personal assistant on your real Ori's Default model (provider and model name only; keys still come from the checkout's `.env`) and builds the HQ, with no stations and its brief schedule off. The browser opens on that Home. A failed step is named in one line with what is in place, and the server keeps running.

Choose On Boarded to check anything that needs a hired assistant or the HQ, and Empty for first-run surfaces. On Boarded is refused before anything is emptied when combined with `ORI_BRANCH_ONBOARDING=1` or when your real Ori names no Default model. Opening Home there asks for today's brief, which is one model turn, as in your real Ori. `TestBranchServerOnBoarded_*` in `internal/server` sends the replay's own requests to the branch's real routes, so a change that breaks them fails CI.

Source `scripts/branch-server.zsh` from `~/.zshrc` and a plain `go run ./cmd/server` is routed there automatically in any checkout other than `ori-agent-dev` or one on `dev`/`main`. Other `go` commands, `make run-dev`, and Claude Code shells (`CLAUDECODE` set) are left alone, so agents keep using the isolated smoke recipe below. Never point a demo or smoke sandbox at that directory. On macOS, `ORI_BRANCH_MAC_APP=1 go run ./cmd/server` runs the same branch server as a small app (`build/branch-app/OriAgent Branch.app`, built by `scripts/mac-app-bundle.sh` with the calendar helper inside), so macOS asks for calendar access in the app's name; from a plain `go run` the server has no helper and macOS never shows the dialog. Ctrl-C stops the app. Both starts work in Mac app mode.

### Testing

```bash
make test-unit                              # Fast Go tests (-short)
make test                                   # Main Go suite
go test ./internal/llm/ -run TestName -v    # One package, one test
make test-js                                # JS unit tests (node --test)
make fmt
make vet
make lint-new                               # CI's changed-code ratchet; not the whole-tree baseline
make ci-local                               # Optional full run. wt pr owns the required gate.
```

`npm test` is the Playwright browser suite (`tests/*.spec.ts`), not the JS unit tests. Those are `make test-js`, or `npm run test:modules` for the module tests alone.

## Architecture Overview

### Core Technology Stack

- **Language**: Go; the version is pinned in `go.mod`
- **Tool System**: MCP (Model Context Protocol) servers + Skills, bundled by plugins
- **LLM Providers**: OpenAI, Claude, Gemini, the Codex and Claude Code CLIs, and local servers (Ollama, LM Studio, MLX-LM), behind one provider interface (pattern 4 below)
- **Tool Interface**: `internal/toolapi/` defines the internal tool interface
- **UI**: HTML/CSS/JavaScript (Bootstrap-based), templates and static files embedded from `internal/web/`
- **Desktop helpers**: macOS menu bar app (`cmd/menubar`) and a Wails folder picker (`cmd/folder-picker`)

### Key Architectural Patterns

**1. MCP + Skills Tool System**
- Tool capabilities are provided via **MCP servers** (external processes speaking Model Context Protocol) and **Skills** (reusable prompt-based capabilities)
- MCP servers are configured per workspace and managed via `internal/mcp/`
- Skills are managed via `internal/skills/` and `internal/skillshttp/`
- Internal tool interface: `toolapi.Tool` in `internal/toolapi/tool.go`
- **Plugins** (`internal/plugin/`, `internal/pluginhttp/`, `internal/pluginworkspace/`) install Claude Code-/Codex-compatible bundles from a path, git URL or marketplace. Their MCP servers and skills go into the registries above; a plugin may also contribute a Workspace Surface (sandboxed UI behind Ori's host broker, protocol in `docs/architecture/plugin-workspace-surfaces-v1.md`). Plugins also provide Homes and blueprints, and the update checker keeps them current. See `docs/plugins.md`.
- The legacy gRPC plugin system (in-process tool binaries) has been removed; do not confuse it with the plugin installer above

**2. Modular HTTP Handler Pattern**

Each domain has its own handler package under `internal/*http/`; `ls -d internal/*http` is the current list, and `internal/http` holds the shared request, error and middleware helpers. Most names say what the package does. The ones that do not:
- `sessionhttp` - Session and workspace data management
- `fileshttp` - Session file management; `filehttp` - File serving and preview
- `actioncenterhttp` - Cross-workspace triage for workspace mission findings (Action Center)
- `memoryhttp` - Workspace memory (MEMORY.md) CRUD for the Memory station (with `in_prompt`: which entries agents are shown), plus Promote to global memory (the Personal HQ's reviewed memory, read only by the personal assistant)
- `pluginhttp` - Plugin install/uninstall, marketplaces, per-workspace enablement

**3. Server Wiring** (`internal/server/`)
- `builder.go` - `ServerBuilder.Build()` constructs the server; `builder_core.go` and the other `builder_*.go` files hold the per-domain steps, and `builder_handlers.go` (`initializeHandlers`) creates the HTTP handlers
- `facades.go` - `Server` exposes its dependencies as six facades: `Core` (LLM factory, client factory, config, cost tracker), `Storage` (agent, workspace and session stores), `Workflow` (task and step executors, scheduler, event bus), `Integration` (MCP registry, update manager), `UI` (template renderer) and `Handlers` (the HTTP handlers)
- `routes.go` - `registerRoutes` calls one `register<Domain>Routes(mux, s)` function per domain
- `initialization.go` - `registerLLMProviders`, agent store creation and the agent store migrations

**4. LLM Provider Abstraction** (`internal/llm/`)
- Provider interface: `provider.go`; registry: `factory.go`; cost tracking: `cost_tracker.go`
- `registerLLMProviders` registers them at startup: `openai`, `claude` and `gemini` when their API key is set; `codex` and `claude_code` (the CLIs on the user's own login) when they are installed and signed in on a plan, not with an API key; `ollama`, `lmstudio` and `mlx_lm` always
- `internal/plantools` holds that rule for the two CLIs. `GET`/`POST /api/settings/plan-tools` looks by it and connects one while Ori runs, so a tool installed or signed in since start needs no restart
- Saving a key in Settings registers that provider without a restart (`APIKeyHandler` in `internal/settingshttp/handlers.go`)
- See `internal/llm/README.md` for detailed usage patterns

**5. Agent Isolation & Workspaces**
- **Workspace shapes**: [Anchored folder workspaces](docs/architecture/anchored-folder-workspace.md) separates external work folders from Ori's sidecar state; existing workspaces are never migrated.
- **The user's agents live in the Workspace Directory**: `<root>/Agents/<Name>/agent_settings.json`, one folder per agent, next to the workspaces. The folder also holds the agent's uploaded image, `skills/`, `skills_state.json`, and `mcp_servers.json`, so copying or syncing the root carries the agents with it. There is no index file there.
- `agent_settings.json` holds only the **definition** (role, capabilities, settings, metadata, appearance, paused). Runtime state — status, statistics, evolution — goes to `<data dir>/agent_state/<root key>/<Name>.json`, so ordinary use never rewrites a synced file. Writes are per agent, change-only, and atomic; an edit made on disk since Ori loaded the agent is a 409 (`agent_changed_on_disk`), never silently overwritten.
- The data dir keeps a **system store** (`agents.json` + `agents/<Name>/`) for older data-dir copies. Ori's retired protected assistant ("Ask Ori") is no longer seeded; an existing profile's marked record stays there untouched but hidden from every list, lookup and route (identified by its `ori:system-assistant` marker, never by name). Each Blank workspace gets its own manager instead (`internal/workspacemanager`). `store.CompositeStore` presents both as one `store.Store`, plus a read-only view of trusted workspaces' own agent copies (`<workspace>/agents/<slug>/`); editing one of those is a 409 (`workspace_owned_agent`) until it is added to your agents.
- A one-time startup migration moves older data-dir agents into `<root>/Agents/` (backup in `<data dir>/recovery/agents-to-root-<UTC>/`, marker `agents_migrated_to_root.json`). `AGENT_STORE_PATH` keeps the old single data-dir store and skips all of this.
- The top-level workspace slug `agents` is reserved, so no workspace can occupy `<root>/Agents`.
- **A workspace's own manager goes to the Trash with it** (`internal/store/manager_parking.go`, `internal/sessionhttp/workspace_manager_parking.go`). Parked, it lives at `<agents dir>/.parked/<workspace id>/<Name>/` inside the member store that held it, with its runtime state at `<state dir>/.parked/<workspace id>/<Name>.json`; every store reader skips dot-folders, so it is out of every list, lookup and name check. Its conversations carry the alias `parked/<workspace id>` and the trashed row records `shared_data._parked_manager`. Restore returns it, under the next free name if its own was taken. Ownership is `workspace_manager.workspace_id`, never the name. Only `CompositeStore` parks, so `AGENT_STORE_PATH` parks nothing. Leftovers from older deletes are tidied once at start (marker `workspace_managers_tidied.json`); a creation over a restorable same-name workspace in the Trash is refused (`trash_twin`) until the request says `start_fresh`.
- **Workspace System** (`internal/workspace/`): Multi-agent collaboration
  - Workspace-scoped MCP bindings and skill bindings
  - Workspace-scoped tools for notes, tasks, sessions, files
  - Folder-based storage with file sync
  - Task delegation and execution
  - Scheduled tasks with cron-like scheduling
  - Event bus for inter-agent communication

**6. Communication & Orchestration**
- `internal/agentcomm/`: Inter-agent communication system
- `internal/orchestration/`: Multi-agent workflow orchestration
- `internal/orchestration/templates/`: Pre-built orchestration templates

**7. macOS Menu Bar App** (`cmd/menubar/`, `internal/menubar/`)

Starts and stops the server, shows its status, opens the browser and can start at login. `cmd/menubar/main.go` is the systray entry point; `internal/menubar/` holds `controller.go` (server lifecycle), `launchagent.go` (LaunchAgent plist for auto-start), `settings.go` (preferences in `app_state.json`) and `icons.go` (embedded status icons).

### Tool Execution Flow

```
Chat Message → LLM Provider → Tool Call Decision → MCP Server / Workspace Tool →
Tool Execution → Result → UI Rendering
```

## Important File Locations

### Configuration Files
- `settings.json` - Global settings, API keys, LLM provider config
- `app_state.json` - Onboarding and application state
- `<root>/Agents/<Name>/agent_settings.json` - Each of the user's agents (definition only), in the Workspace Directory
- `<data dir>/agent_state/<root key>/<Name>.json` - Each agent's runtime state (status, statistics, evolution)
- `<data dir>/agents.json` + `<data dir>/agents/<Name>/` - The system store: older data-dir copies and the hidden retired assistant record (and every agent when `AGENT_STORE_PATH` is set)
- `<data dir>/agent_avatars/` - Uploaded images of agents outside the Workspace Directory; a root agent's image is in its own folder

### Source Code Organization
- `cmd/server/` - Main server entry point; `cmd/menubar/`, `cmd/folder-picker/`, `cmd/test-cli/` and `cmd/readme-updater/` are the other binaries
- `internal/server/` - Server construction, dependency wiring and route registration (pattern 3 above)
- `internal/*http/` - HTTP handlers (modular by domain)
- `internal/llm/` - LLM provider abstraction layer
- `internal/toolapi/` - Internal tool interface definitions
- `internal/mcp/` - MCP server integration
- `internal/skills/` - Skills management
- `internal/plugin/` - Plugin installer, marketplaces, Workspace Surfaces, update checks
- `internal/workspace/` - Multi-agent workspace system
- `internal/orchestration/` - Multi-agent orchestration
- `internal/web/` - Web server, templates, static files
- `tests/` - Playwright specs

## Key Development Patterns

### Adding a New LLM Provider

1. Implement the interface from `internal/llm/provider.go` in a new `internal/llm/<name>_provider.go`
2. Register it in `registerLLMProviders` (`internal/server/initialization.go`):
   ```go
   factory.Register("provider-name", newProvider)
   ```
3. If it needs an API key, also register it where Settings saves that key (`APIKeyHandler` in `internal/settingshttp/handlers.go`)
4. Add tests following the pattern in `internal/llm/*_test.go`

See `internal/llm/README.md` for the complete provider implementation guide.

### Adding a New API Endpoint

1. Write the handler method in the domain's package (`internal/<domain>http/`)
2. Register it in that domain's `register<Domain>Routes` function in `internal/server/routes.go`:
   ```go
   mux.HandleFunc("/api/new-endpoint", s.Handlers.Domain.NewEndpoint)
   ```
3. A new handler type is constructed in `initializeHandlers` (`internal/server/builder_handlers.go`) and added to `HandlerFacade` (`internal/server/facades.go`)
4. Every listening server puts the request guard (`internal/http/request_guard.go`, wired in `internal/server/request_guard.go`) in front of all routes: it refuses other machines, unknown `Host` headers and cross-origin browser requests. A route another site must reach needs an entry there: an OAuth redirect target goes in `oauthCallbackPaths`, and a route loaded from inside a sandboxed frame goes under `workspaceSurfaceFramePrefix`. `Server.Handler()` has no guard; only `HTTPServer` does
5. `TestGoldenRouteTable` pins the routing class (handled, not found, method not allowed, redirect) of a fixed route matrix. If your change moves one, review the diff and regenerate: `go test ./internal/server -run TestGoldenRouteTable -update-golden`

## Testing Strategy

### Smoke Testing (manual verification against a running server)

**Always isolate smoke servers from real app data.** `DefaultWorkspaceRoot()` resolves to `$HOME/Ori Workspaces` and does NOT respect `ORI_DATA_DIR` (which only scopes the database, vaults, and templates). A smoke server started without isolation will write workspaces into the user's real tree — **and agents too**: the user's agents live in `<workspace root>/Agents/`, so a smoke server without a `HOME` override reads, edits, migrates into, and (on an Agents reset) deletes the real `~/Ori Workspaces/Agents/` folder.

**Prefer `wt demo [port]`** (from `scripts/wt.sh`, default port 8931). It builds the current worktree and launches the isolated recipe for you — sandboxed temp `HOME`/`ORI_DATA_DIR`, started from *inside* the sandbox so the plugin store is isolated too. One deliberate exception: `wt demo` passes your real Codex home (`$CODEX_HOME`, else `~/.codex`, when it exists) so Ori's `codex` provider — the Codex CLI on your own login — can drive the assistant; each turn then writes a session log into that home's `sessions/`. Set `ORI_DEMO_NO_CODEX=1` for a fully isolated demo. `scripts/demo-server.sh` and `e2e-fresh.sh` stay fully isolated unless you set `CODEX_HOME` yourself. Demo servers do not open a browser tab by default; open the printed URL yourself, set `ORI_DEMO_OPEN=1` for `wt demo`, or pass `--open` to `scripts/demo-server.sh` to opt in. Use it for the per-group **Demo:** checkpoint (see the manual-test protocol): drive every new user-visible surface in a real browser before its PR opens.

By hand, when you need a second sandbox or a non-default port:

```bash
SMOKE_DIR="$TMPDIR/smoke-$$"
mkdir -p "$SMOKE_DIR"
# HOME override redirects "Ori Workspaces" (and its Agents/); ORI_DATA_DIR redirects DB/vaults/templates/agent_state
# ORI_NO_DESKTOP_OPEN keeps the server from launching desktop apps under the fake HOME
HOME="$SMOKE_DIR" ORI_DATA_DIR="$SMOKE_DIR" PORT=8931 ORI_NO_DESKTOP_OPEN=1 ./bin/ori-agent
```

**Always set `ORI_NO_DESKTOP_OPEN=1` on a server with an overridden `HOME`.** A desktop app that the server opens (a `.rpp` after "open after create", a folder, "Reveal in Finder") inherits the fake `HOME`. REAPER then can't find `~/Library/Application Support/REAPER` and writes a portable config (`reaper.ini`, `Effects/`, `Scripts/`, …) next to `REAPER.app` in `/Applications`, and keeps using it on every later launch until those files are deleted. With the switch set, each launch is skipped and logged as `Skipped desktop launch`. Every sandbox script in `scripts/` (`wt demo`, `demo-server.sh`, `e2e-fresh.sh`, `reaper-demo.sh`, the RC check) already sets it.

**Do NOT use `$(mktemp -d)` here.** Agent sandboxes deny it, and the failure is silent: `SMOKE_DIR` ends up empty, so `HOME=""` and `ORI_DATA_DIR=""` resolve the data dir to the **current working directory** and the server starts writing `sessions.db`, `agents.json`, and `model_categories.json` into your worktree. Those files are gitignored, so `git status` will not show the damage — but a polluted worktree fails `TestSetupWizardRegistry_MatchesTheAuthorableAdapters` (its stale `sessions.db` breaks migration 13, the session store dies, and several adapters never register) while a clean checkout passes. `$TMPDIR` is always set and always writable.

Rules:
- Start the server as a tracked background process (`run_in_background`) and stop it by PID — never `pkill -f <pattern>`. `./scripts/stop-demo-server.sh [port]` does this in one command and only stops an `ori-agent` on that port. `./scripts/wait-demo-server.sh [port] [seconds]` waits until the server answers (it builds first), instead of an inline polling loop.
- Keep every smoke artifact under `$SMOKE_DIR`; cleanup is then a single `rm -rf "$SMOKE_DIR"` of a temp path. Nothing under the real `$HOME` should ever need deleting after a smoke test.
- `scripts/demo-server.sh` never removes its sandbox, and a killed `wt demo` cannot. Both record the worktree in the sandbox (`.ori-demo-owner`), and `wt done` lists that worktree's leftover `$TMPDIR/ori-demo.*` sandboxes and offers to remove them, skipping any a process still runs from.
- Verify the sandbox exists before starting the server. An empty `$SMOKE_DIR` is the failure above, not a no-op.
- Run destructive commands (`rm`, `kill`) as standalone commands, not chained with `&&`/`;` onto safe ones — chaining forces a permission prompt for the whole compound and a denial kills the safe parts too.

### Unit, JS and Browser Tests

- Go tests live beside their packages as `*_test.go`; the pre-PR gate and its scoping are in `AGENTS.md`
- JS unit tests are `*.test.js` beside the modules in `internal/web/static/js/modules/`
- Playwright specs are in `tests/`
- Provider-backed integration, e2e and user suites are opt-in and need an API key or `USE_OLLAMA=true`; they are not part of CI's unit gate

## Common Issues & Solutions

### "cannot load module X listed in go.work file"
There is a `go.work` file in the parent directory. Edit it and remove non-existent module references.

### Port already in use
Look before you stop anything: the holder may be another session's server.

```bash
lsof -i :8765                     # Who holds the port
PORT=9000 go run ./cmd/server     # Use another port instead
```

Stop only a server you started, by its tracked PID or with `./scripts/stop-demo-server.sh [port]`.

## Shell Discipline (for AI agents)

Most stalled tool calls in this repo come from command *shape*, not from missing
permissions. Complex shell gets decomposed into fragments and re-prompted per
fragment, and heredocs additionally trip a content-safety analyzer that no
allowlist entry can pre-approve. Keep bash simple and the friction disappears.

**Never write file content through bash.** Use the Write/Edit tools.
- ❌ `cat > foo.js <<'EOF' ... EOF`, `cat >> foo.js <<'EOF' ... EOF`
- ❌ `echo '...' > foo.js`, `printf ... > foo.js`
- ✅ `Write` for a new/replaced file, `Edit` for a partial change

Writes under `Projects/ori/**` are already blanket-allowed with
`defaultMode: acceptEdits`, so the tools cost zero prompts while the heredoc
equivalent is a guaranteed stop.

**Never read file slices through bash.** Use `Read` with `offset`/`limit`.
- ❌ `sed -n '1330,1420p' internal/foo/bar.go`, `head -80 f | tail -20`
- ✅ `Read(file_path, offset: 1330, limit: 90)`

`sed` is deliberately absent from the allowlist so both of the above stay
friction-y. `awk`/`rg`/`grep` remain allowed for genuine stream filtering.

**Wrap real multi-step shell in a checked-in script.** Compound one-liners with
`for` / `if` / `&&` / `$(...)` fragment differently every time, so approving one
never covers the next. A script is one stable token.
- ❌ a 10-line inline `for`-loop pipeline
- ✅ `scripts/thing.sh`, allowlisted once as `Bash(./scripts/thing.sh:*)`

**Keep the allowlist generalizable.** Prefer commands that match a stable prefix
(`kill:*`, `ps:*`, `staticcheck:*`) over ones baked around a PID, line number,
or temp path — those can never match a second time and just bloat
`.claude/settings.local.json`.

**Do not use `pkill -f <pattern>`** to stop smoke servers; track the PID and
`kill` it (see Smoke Testing above). `pkill` is intentionally not allowlisted.

## Git Workflow

Feature branches, one worktree per change, and PRs into `dev`, never `main`
(`main` only advances through a release; see `docs/RELEASE_CHECKLIST.md`). The
agent opens the PR and a person merges it. Feature PRs land as **merge
commits**, not squashes, so every commit on the branch stays in `dev`'s history.
`AGENTS.md` is authoritative for worktrees, the pre-PR gate and merging.

**Quick reference for branches**:
- `feature/` - New functionality
- `fix/` - Bug fixes
- `refactor/` - Code restructuring
- `docs/` - Documentation updates
- `test/` - Test additions/improvements
- `chore/` - Maintenance tasks

**Commands**:
- Implement in an isolated worktree via `wt new` or `wt start`, not a branch
  switch in shared `ori-agent-dev`; see `AGENTS.md`.
- Source Ori's `scripts/wt.sh` in zsh. The implementation is external; selection
  failure must not become a reason to work in shared dev or bypass safety.
- Prefer `git switch` over `git checkout` only inside the appropriate isolated
  checkout; never switch the shared planning/review checkout.

**Commit messages**: Conventional Commits, as `AGENTS.md` requires and the
`git-commit-message` skill writes.
- ✅ `fix(chat): refresh the workspace's notes when a reply saves or changes one`
- ✅ `feat(workspace): add skill bindings`
- ❌ "Fixed stuff", "WIP", "Updates"

Nothing is squashed away at merge, so each message is permanent. Write every
commit on a PR branch as one you want in `dev`.

**Branch prefix = intent, not size.** A one-line change can be `feature/`; a large change can be `fix/`. Pick the prefix from what you're doing, not how big it is:
- New UI element/screen/interaction that didn't exist → `feature/`
- Correcting broken UI (misaligned, overflowing, wrong color, doesn't render) → `fix/`
- Restructuring UI code with no visible change → `refactor/`

**Batching small UI changes**: a PR has no minimum size — it has a *coherence* requirement. Several small UI changes that share a theme are **one PR, not many**. Don't split a session of tiny tweaks into a PR each.
- **Same area, mixed work** → one themed PR. Nav-wrap fix + dark-mode contrast fix + a new tooltip, all on the templates page → `fix/templates-ui-polish` (or `feature/` if additions dominate). The scope says "this page's UI"; the prefix says the dominant intent.
- **Different areas, same kind of work** → a "sweep" PR. Unrelated small visual fixes across the app → `fix/ui-polish` or `chore/ui-polish`.
- The **branch/PR prefix** names the whole bundle — choose the type that best summarizes it (all fixes → `fix/`; polish/maintenance → `chore/`; new UI dominates → `feature/`). Each commit inside keeps its own type.
- **Tell for "split into 2 PRs":** if you can't write one sentence that honestly covers the whole branch, it's two themes — split it.

## Additional Resources

- `README.md` - Main project documentation
- `docs/README.md` - Documentation index
- `docs/api/API_REFERENCE.md` - HTTP API endpoint reference
- `docs/testing/TEST_CHEATSHEET.md` - Quick testing commands
- `docs/testing/TESTING_SETUP_SUMMARY.md` - Testing infrastructure overview
- `internal/llm/README.md` - LLM provider abstraction guide

## Skills

When I use these words/phrases, invoke the corresponding skill:

| Trigger | Skill |
|---------|-------|
| "commit", "commit this", "commit changes" | `/git-commit-message` (git-commit-message) |
