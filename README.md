# <img src="assets/logo-readme.svg" alt="Ori Agent logo" width="28" height="28" style="vertical-align: text-bottom;" /> Ori Agent

> **Your AI headquarters — on your machine. Workspaces work toward their goals. You triage the findings.**

A **local-first** base of autonomous AI workspaces, guardrailed by the autonomy policy you set.

![Version](https://img.shields.io/github/v/release/johnjallday/ori-agent?label=Version&color=blue)
[![View license terms](https://img.shields.io/badge/License-View%20terms-blue)](LICENSE)
![Installer: macOS on Apple Silicon](https://img.shields.io/badge/Installer-macOS%20%28Apple%20Silicon%29-lightgrey)
![Builds from source on macOS, Linux and Windows](https://img.shields.io/badge/From%20source-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey)
![Go](https://img.shields.io/github/go-mod/go-version/johnjallday/ori-agent?label=Go&color=00add8)

<p align="center">
  <img src="docs/images/hero.webp" alt="Workspace map beside Mira’s open assistant drawer, with a launch finding and a link to today’s brief." width="820" />
</p>
<p align="center"><em>See which workspaces are active, check what your assistant needs from you, and open today’s brief in Personal HQ.</em></p>

**Ori Agent** is a local-first **AI headquarters** that runs on your machine. A **Personal HQ** anchors your day — daily brief, email, calendar, notes, follow-ups, and a Watchtower view across everything else — while specialized **workspaces** around it pursue their goals on a recurring schedule under an **autonomy policy** you set. Findings flow into one cross-workspace **Action Center** for triage. Your **personal assistant** sets those workspaces up from the folders you show it, each with named agents that have their own model, prompt, skills, and MCP tools. Everything stays local unless you opt into cloud LLMs.

## ⚙️ How it works

1. **Meet your assistant** — a short Welcome sets your name, timezone, and workspace folder; then you hire your personal assistant and choose the model it runs on.
2. **Build your HQ** — your Personal HQ is the assistant's home base, where it prepares your Daily Brief, tracks follow-ups, and keeps what it learns.
3. **Show it a folder** — a code project, a cluttered Downloads, a folder of songs. The assistant starts from a local snapshot of names and markers (not file contents) and proposes a setup: a workspace linked to that folder with an agent to hire and a goal, a group with one workspace per folder, or a Base that holds a whole collection (a Music Production Base for your songs, for example). Nothing is created until you review the plan and confirm it.
4. **See what it found** — start the new agent's read-only first look and it reports back; anything that needs you lands in the assistant's **Needs you**. From there, give a workspace a goal and turn on its schedule, and it keeps working under the autonomy policy you set. Its findings collect in the **Action Center**, where you **open**, **snooze**, **resolve**, or **dismiss** them. A resolved finding that a later run detects again comes back as new.

### Autonomy policies

A goal run's reach is bounded by the policy you choose for the workspace:

| Policy | What it can do |
|--------|----------------|
| **Watch** | Read-only tools. No writes anywhere — except workspace memory. |
| **Propose** | Reads plus workspace-internal writes (draft notes/artifacts, recommended-task drafts). External-effect tools stay denied. |

Each MCP/skill binding is classified by side effect (read / write / external), and the autonomy gate enforces the policy **per tool call** — so a run can't take an action you haven't authorized for that workspace. The one exception is **workspace memory**: agents may record durable knowledge there under every policy (including Watch), so even a read-only run can remember what it found and avoid reporting it again next time.

## ✨ What you can do

- **Personal assistant** — one assistant that owns your ongoing work: show it a folder and it proposes the right workspace, sets it up once you confirm, and keeps **Needs you**, **Working on**, and **Done** in one drawer.
- **Personal HQ** — a home-base workspace that starts your day: daily brief, an email station that reads Gmail or IMAP mail and sends a reply only after you confirm it, a calendar, notes and a journal, follow-up tracking, and a Watchtower view over every other workspace.
- **Goals & Action Center** — give a workspace a goal and let it work on a recurring cadence under an autonomy policy; its runs suggest Backlog tickets and send findings to one cross-workspace inbox for triage.
- **Workspaces** — group agents to collaborate under a manager, with shared notes, files, and tickets scoped to the workspace. The same agent can have different tool access in different workspaces.
- **Everyday folders** — Quick setup puts Downloads, Documents, and Desktop on your map: a Mailroom for sorting new downloads, a Library for finding projects and records, and a Workbench for screenshots and loose files. On a Mac, **Away** runs one read-only review of them while you are out.
- **Tickets & scheduling** — give agents work as tickets, break a ticket into steps, and repeat it on a cron-like schedule, with structured result storage (CSV/JSON output specs).
- **Multiple agents** — create named agents, each with its own provider/model, system prompt, skills, and MCP servers.
- **Multi-agent orchestration** — chain agents into workflows and combine their results.
- **MCP servers & Skills** — extend agents with external tools (MCP) and reusable prompt-based capabilities (Skills), bound per workspace.
- **Plugins** — install Claude Code- and Codex-compatible plugins from a local folder, a git URL, or a marketplace. Ori shows what a plugin will run and access before anything is registered, and a plugin can add its own workspace pages, blueprints, and Bases.
- **Find, notes, and saved links** — **Find** searches Ori and your filenames from any page; **My Notes** is a notes folder of your own, with **Quick note** for capture; **Save to Ori** keeps links for later without opening or reading the page.
- **Workspace memory** — each workspace keeps a curated `MEMORY.md` of durable knowledge (facts, decisions, dead ends, watch-state) that agents read at the start of every run and chat and update as they learn, so runs compound instead of restarting cold. Editable from the workspace's Agent memory station; travels with the workspace folder.
- **Conversations** — chat history is kept with each workspace, so you can reopen a conversation and carry on where it stopped.
- **Personal Vault** — local encrypted storage for secrets and sensitive records, locked with a password that Ori cannot reset.
- **Usage & cost tracking** — monitor token usage and spend across providers.
- **Runs anywhere** — browser UI, HTTP API, or the macOS menu bar app.

## 📸 Screenshots

<p align="center">
  <img src="docs/images/action-center.webp" alt="Ori Agent Action Center in dark mode with three fictional workspace findings and their priorities." width="820" />
</p>
<p align="center"><em>Action Center gathers findings from every workspace for quick triage.</em></p>

| Workspace Map | Workspace Command |
| :---: | :---: |
| <img src="docs/images/workspace-map.webp" alt="Ori Agent Workspace Map in dark mode showing a Personal HQ landmark and multiple fictional workspaces." width="420" /> | <img src="docs/images/workspace.webp" alt="Product Launch workspace overview showing its goal, two team members, and stations for agent memory, notes, and stored files." width="420" /> |
| <sub>Workspace Map shows Personal HQ and the wider operating landscape at a glance.</sub> | <sub>Set a workspace’s goal, see who’s on the team, and open its tickets, notes, and files from the overview.</sub> |

## 🚀 Quick start

### macOS (recommended)

1. Download the DMG (`OriAgent-<version>-arm64.dmg`) from the [latest release](https://github.com/johnjallday/ori-agent/releases/latest). New releases ship an installer for Apple Silicon Macs only; on an Intel Mac, build from source.
2. Open it and drag **OriAgent.app** to Applications. Ori runs as a **menu bar app** that starts/stops the server and can auto-start on login.
3. From the menu bar icon, choose **Start Server**, then **Open Browser** (the interface is at **http://localhost:8765**). A short Welcome gets you started; add an API key in Settings, or run a local provider — no key needed.

> First launch may show a Gatekeeper warning (normal for un-notarized open-source apps). Right-click the app → **Open**, or allow it under **System Settings → Privacy & Security → Open Anyway**; see [macOS install notes](docs/INSTALLATION_MACOS.md).

### Build from source

```bash
git clone https://github.com/johnjallday/ori-agent.git
cd ori-agent
go mod tidy

# Pick a provider: set a cloud key…
export OPENAI_API_KEY="your-api-key"      # or ANTHROPIC_API_KEY / GEMINI_API_KEY
# …or run a local model (Ollama, LM Studio, MLX) — no key required.

./scripts/build-server.sh && ./bin/ori-agent
```

The server opens **http://localhost:8765** in your browser.

**Linux and Windows:** build from source as above. New releases publish no Linux or Windows installers; the [Linux](docs/INSTALLATION_LINUX.md) and [Windows](docs/INSTALLATION_WINDOWS.md) guides cover the packages attached to older releases.

## 🤖 Providers

Run fully local, or bring your own cloud key — Ori abstracts the provider so you can switch freely.

| Type | Provider | Configure with |
|------|----------|----------------|
| Cloud | OpenAI | `OPENAI_API_KEY` |
| Cloud | Anthropic Claude | `ANTHROPIC_API_KEY` |
| Cloud | Google Gemini | `GEMINI_API_KEY` |
| Local | Ollama | `OLLAMA_BASE_URL` (default `http://localhost:11434`) |
| Local | LM Studio | `LM_STUDIO_BASE_URL` (default `http://localhost:1234/v1`) |
| Local | MLX LM (Apple Silicon) | `MLX_LM_BASE_URL` (default `http://localhost:8080/v1`) |
| CLI | Codex · Claude Code | Auto-detected from an existing CLI login — no extra key |

## 📚 Documentation

- **Install:** [macOS](docs/INSTALLATION_MACOS.md) · [Linux](docs/INSTALLATION_LINUX.md) · [Windows](docs/INSTALLATION_WINDOWS.md)
- **API reference:** [docs/api/API_REFERENCE.md](docs/api/API_REFERENCE.md)
- **LLM provider guide:** [internal/llm/README.md](internal/llm/README.md)
- **Plugins:** [docs/plugins.md](docs/plugins.md)
- **Full docs index:** [docs/README.md](docs/README.md)

## 🧩 Extending Ori

Ori gets its tools from **MCP servers** (external tool processes) and **Skills** (reusable prompt-based capabilities), both bound per workspace so the same agent can have different access in different contexts. Skills are directories containing a `SKILL.md` with `name`/`description` frontmatter and a prompt body, compatible with the Claude/OpenAI skill format.

**Plugins** bundle the two. Ori installs Claude Code- and Codex-compatible plugins from Settings → Plugins (a local path, a git URL, a marketplace you add, or Anthropic's official directory), or from a repository link you paste into a workspace chat. Every install starts with a preview of what the plugin will register and run. See [docs/plugins.md](docs/plugins.md) and the [docs index](docs/README.md) for details.

## Open-Core Boundary

Ori Agent core is open-source and can be used commercially. Web3/token and marketplace payment services are not included in this repo and are operated privately.

Open-source core includes:
- Agent runtime, orchestration, MCP integration, and skills system
- UI, settings, and workspace management
- Web3 wallet UI for local metadata only (no on-chain operations)

Private services (not included):
- Ori Token issuance, daily credits, cashout, and anti-cheat
- Marketplace payments and Ori-specific monetization flows

Details: `docs/architecture/open-core-boundaries.md`

Additional terms:
- `ORI_SERVICES.md` (private services access)
- `TRADEMARKS.md` (branding and trademark use)

## 📄 License

See [LICENSE](LICENSE) for the terms that apply to Ori Agent. Sections 6 and 9 differ from the [standard Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

## 💬 Support

- 🐛 [Issues](https://github.com/johnjallday/ori-agent/issues) · 💡 Feature requests: open an issue with the `enhancement` label · 💬 [Discussions](https://github.com/johnjallday/ori-agent/discussions)
- This app is functional but moving fast — expect breaking changes, and feedback is welcome.
- ☕ Support development: [buymeacoffee.com/johnjallday](https://buymeacoffee.com/johnjallday)

---

Made with Go and modern web technologies.
