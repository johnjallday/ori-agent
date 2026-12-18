# <img src="assets/logo-readme.svg" alt="Ori Agent logo" width="28" height="28" style="vertical-align: text-bottom;" /> Ori Agent

> **Your AI headquarters — on your machine. Workspaces work the missions. You triage the findings.**

A **local-first** base of autonomous AI workspaces, guardrailed by the autonomy policy you set.

![Version](https://img.shields.io/github/v/release/johnjallday/ori-agent?label=Version&color=blue)
[![View license terms](https://img.shields.io/badge/License-View%20terms-blue)](LICENSE)
![Platforms](https://img.shields.io/badge/Platforms-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey)
![Go](https://img.shields.io/github/go-mod/go-version/johnjallday/ori-agent?label=Go&color=00add8)

<p align="center">
  <img src="docs/images/hero.webp" alt="Workspace map beside Mira’s open assistant drawer, with a launch finding and a link to today’s brief." width="820" />
</p>
<p align="center"><em>See which workspaces are active, check what your assistant needs from you, and open today’s brief in Personal HQ.</em></p>

**Ori Agent** is a local-first **AI headquarters** that runs on your machine. A **Personal HQ** anchors your day — daily brief, email station, follow-ups, and a Watchtower view across everything else — while specialized **workspaces** around it pursue missions on a recurring schedule under an **autonomy policy** you set. Findings flow into one cross-workspace **Action Center** for triage. Your **personal assistant** sets those workspaces up from the folders you show it, each with named agents that have their own model, prompt, skills, and MCP tools. Everything stays local unless you opt into cloud LLMs.

## ⚙️ How it works

1. **Meet your assistant** — a short Welcome sets your name, timezone, and workspace folder; then you hire your personal assistant and choose the model it runs on.
2. **Build your HQ** — your Personal HQ is the assistant's home base, where it prepares your Daily Brief, tracks follow-ups, and keeps what it learns.
3. **Show it a folder** — a code project, a cluttered Downloads, a pile of research. The assistant works from a local snapshot of names and markers (not file contents) and proposes a setup: a workspace linked to that folder with its agent, goal, and first task, a File Janitor tidy, or a Home for a whole collection. Nothing is created until you review it and press **Set up**.
4. **See what it found** — the new agent takes one read-only first look and reports back, and anything that needs you lands in the assistant's **Needs you**. From there, workspaces keep working toward their goals on a schedule under the autonomy policy you set, and their findings collect in the **Action Center**, where you **open**, **snooze**, **resolve**, or **dismiss** them. A resolved issue that a later run re-detects re-surfaces automatically, so nothing gets silently buried.

### Autonomy policies

A mission's reach is bounded by the policy you choose for the workspace:

| Policy | What it can do |
|--------|----------------|
| **Watch** | Read-only tools. No writes anywhere — except workspace memory. |
| **Propose** | Reads plus workspace-internal writes (draft notes/artifacts, recommended-task drafts). External-effect tools stay denied. |

Each MCP/skill binding is classified by side effect (read / write / external), and the autonomy gate enforces the policy **per tool call** — so a mission can't take an action you haven't authorized for that workspace. The one exception is **workspace memory**: agents may record durable knowledge there under every policy (including Watch), so even a read-only mission can remember what it found and avoid re-reporting it next run.

## ✨ What you can do

- **Personal assistant** — one assistant that owns your ongoing work: show it a folder and it proposes the right workspace, sets it up once you confirm, and keeps **Needs you**, **Working on**, and **Done** in one drawer.
- **Personal HQ** — a home-base workspace that starts your day: daily brief, Gmail-backed email station with confirm-gated send, follow-up tracking, a journal, and a Watchtower view over every other workspace.
- **Missions & Action Center** — give a workspace a goal and let it work on a recurring cadence under an autonomy policy; its runs suggest Backlog tickets and send findings (“opportunities”) to one cross-workspace inbox for triage.
- **Workspaces** — group agents to collaborate, with shared notes, files, and tasks scoped to the workspace. The same agent can have different tool access in different workspaces.
- **Tasks & scheduling** — assign tasks to agents and run them on a cron-like schedule, with structured result storage (CSV/JSON output specs).
- **Multiple agents** — create named agents, each with its own provider/model, system prompt, skills, and MCP servers.
- **Multi-agent orchestration** — chain agents into workflows and combine their results.
- **MCP servers & Skills** — extend agents with external tools (MCP) and reusable prompt-based capabilities (Skills), bound per workspace.
- **Workspace memory** — each workspace keeps a curated `MEMORY.md` of durable knowledge (facts, decisions, dead ends, watch-state) that agents read at the start of every run and chat and update as they learn, so missions compound instead of restarting cold. Editable from a Memory tab; travels with the workspace folder.
- **Sessions** — persistent, searchable chat history with folders and tagging.
- **Private Vault** — local encrypted storage for secrets and sensitive records, backed by the OS keychain.
- **Usage & cost tracking** — monitor token usage and spend across providers.
- **Runs anywhere** — browser UI, HTTP API, or the macOS menu bar app.

## 📸 Screenshots

<p align="center">
  <img src="docs/images/action-center.webp" alt="Ori Agent Action Center in dark mode with three fictional workspace findings and their priorities." width="820" />
</p>
<p align="center"><em>Action Center gathers mission findings from every workspace for quick triage.</em></p>

| Workspace Map | Workspace Command |
| :---: | :---: |
| <img src="docs/images/workspace-map.webp" alt="Ori Agent Workspace Map in dark mode showing a Personal HQ landmark and multiple fictional workspaces." width="420" /> | <img src="docs/images/workspace.webp" alt="Product Launch workspace showing a launch checklist ticket in progress, two team members, and links to notes and files." width="420" /> |
| <sub>Workspace Map shows Personal HQ and the wider operating landscape at a glance.</sub> | <sub>Open the next ticket, see who’s on the team, and find notes and linked folders in the workspace overview.</sub> |

## 🚀 Quick start

### macOS (recommended)

1. Download the DMG from the [latest release](https://github.com/johnjallday/ori-agent/releases/latest).
2. Open it and drag **OriAgent.app** to Applications. Ori runs as a **menu bar app** that starts/stops the server and can auto-start on login.
3. Open the interface at **http://localhost:8765** and add an API key in Settings (or run a local provider — no key needed).

> First launch may show a Gatekeeper warning (normal for un-notarized open-source apps). Right-click the app → **Open**, or see [macOS install notes](docs/INSTALLATION_MACOS.md).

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

Then open **http://localhost:8765**.

**Other platforms:** [Linux (.deb / .rpm)](docs/INSTALLATION_LINUX.md) · [Windows](docs/INSTALLATION_WINDOWS.md)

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
- **Full docs index:** [docs/README.md](docs/README.md)

## 🧩 Extending Ori

Ori gets its tools from **MCP servers** (external tool processes) and **Skills** (reusable prompt-based capabilities), both bound per workspace so the same agent can have different access in different contexts. Skills are directories containing a `SKILL.md` with `name`/`description` frontmatter and a prompt body, compatible with the Claude/OpenAI skill format. See the [docs index](docs/README.md) for details.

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
