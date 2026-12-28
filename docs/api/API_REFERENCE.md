# 🌐 API Reference

This document provides comprehensive API documentation for Ori Agent, including all endpoints, request/response formats, and examples.

> In Ori's interface this kind of workspace is called a **Base** ("Music Production Base"). Keys, routes, code and stored data still call it `home` (`assistant_program_homes`, `home_sheet_v1`), and so does this document where it names them.

## Base URL

All API endpoints are relative to the base URL:
```
http://localhost:8765/api
```

## Table of Contents

- [Authentication](#authentication)
- [Response Formats](#response-formats)
- [Error Handling](#error-handling)
- [Agents API](#agents-api)
- [Home Assistant Routing API](#home-assistant-routing-api)
- [Settings API](#settings-api)
- [Vault API](#vault-api)
- [Chat API](#chat-api)
- [Updates API](#updates-api)
- [Tags API](#tags-api)
- [Tickets API](#tickets-api)
- [Anchored Workspaces](#anchored-workspaces)
- [Workspace Updates](#workspace-updates)
- [Workspace Groups](#workspace-groups)
- [Workspace Build Sessions API](#workspace-build-sessions-api)
- [Personal Assistant Folder Digest API](#personal-assistant-folder-digest-api)
- [Personal Assistant Second Brain API](#personal-assistant-second-brain-api)
- [External Memory API](#external-memory-api)
- [Home Library: Open a Song and the Shared Assistant](#home-library-open-a-song-and-the-shared-assistant)
- [Workspace Outputs API](#workspace-outputs-api)
- [Scheduled Task Schedules and Events](#scheduled-task-schedules-and-events)
- [Workspace Map Activity API](#workspace-map-activity-api)
- [Custom Workflows API](#custom-workflows-api)
- [Blueprint Intake API](#blueprint-intake-api)
- [Saved Links API](#saved-links-api)
- [Examples](#examples)

## Authentication

Ori Agent has no login: a request that reaches the server acts as the user. API keys are managed through the settings endpoints and stored locally, with new writes preferring the configured secure secret store over plaintext settings files when available.

### Requests the server refuses

Because there is no login, every request passes a guard before any route runs. A refused request gets `403`, the reason in an `X-Ori-Request-Refused` header, and:

```json
{ "code": "request_refused", "message": "…", "details": { "reason": "cross_origin" } }
```

| `reason` | Refused when |
|----------|--------------|
| `remote_peer` | The server listens for this computer only (the default) and the request comes from another machine. |
| `host` | The `Host` header is not `localhost`, `127.0.0.1`, `::1` or a name listed in `ORI_ALLOWED_HOSTS`. With `--allow-network`, any IP address and the machine's own hostname are accepted too. |
| `cross_origin` | The browser marks the request as coming from another origin: an `Origin` header that is not the server's own, or `Sec-Fetch-Site` other than `same-origin` or `none`. |

Scripts and tools that send neither `Origin` nor `Sec-Fetch-Site` (curl, an SDK, an MCP server) are unaffected, as long as they call `localhost` from the same computer. Another site may still open one of Ori's pages with a link (a top-level `GET` outside `/api`), and an identity provider may redirect to an OAuth callback. An origin listed in `allowed_origins` in `settings.json` is trusted and may call the API cross-origin. Plugin surface frames are sandboxed with no origin of their own, so their asset route (`GET /api/workspace-surfaces/frames/…`) is exempt from the origin rule; its frame token authorizes it.

To serve Ori through a reverse proxy or tunnel, set `ORI_ALLOWED_HOSTS` to the hostname the browser uses (comma separated for several). See [SECURITY.md](../../SECURITY.md) for what the server does and does not protect against.

## Response Formats

All API responses use JSON format. Successful responses typically include:

```json
{
  "success": true,
  "data": { /* response data */ },
  "message": "Operation completed successfully"
}
```

Error responses include:
```json
{
  "success": false,
  "error": "Error message",
  "code": "ERROR_CODE"
}
```

## Error Handling

Common HTTP status codes:
- `200` - Success
- `400` - Bad Request (invalid input)
- `404` - Not Found
- `500` - Internal Server Error
- `502` - Bad Gateway (plugin errors)

## Agents API

### List Agents

Get all available agents.

**Endpoint:** `GET /api/agents`

**Response:**
```json
{
  "agents": ["Ori", "my-agent", "test-agent"]
}
```

### Create Agent

Create a new agent with the specified name and optional configuration.

**Endpoint:** `POST /api/agents`

**Request Body:**
```json
{
  "name": "my-new-agent",
  "model": "gpt-4o-mini",
  "temperature": 0.7,
  "system_prompt": "You are a helpful assistant."
}
```

**Parameters:**
- `name` (required): Name of the agent
- `model` (optional): Model to use (e.g., `"gpt-4o-mini"`, `"claude-3-haiku-20240307"`). Defaults to system defaults.
- `temperature` (optional): Temperature setting (0.0-2.0). Defaults to system defaults.
- `system_prompt` (optional): Custom system prompt. Defaults to the agent template or empty.

**Response:**
```json
{
  "success": true,
  "message": "Agent 'my-new-agent' created successfully"
}
```

### Switch Agent

Switch to a different agent.

**Endpoint:** `PUT /api/agents?name=<agent_name>`

**Parameters:**
- `name` (query): Name of the agent to switch to

**Response:**
```json
{
  "success": true,
  "message": "Switched to agent 'my-agent'"
}
```

### Delete Agent

Delete an existing agent and all its configuration.

**Endpoint:** `DELETE /api/agents?name=<agent_name>`

**Parameters:**
- `name` (query): Name of the agent to delete

**Response:**
```json
{
  "success": true,
  "message": "Agent 'my-agent' deleted successfully"
}
```

### Where agents live, and the roster list

The user's agents are stored in the Workspace Directory at
`<root>/Agents/<Name>/` (`agent_settings.json` plus sidecar files); the
built-in assistant stays in the app data dir. Runtime state (status,
statistics, evolution) is kept in `<data dir>/agent_state/`. Agents that only
a trusted workspace holds (its own copy under `<workspace>/agents/`) are read
in place and appear in the roster too.

**Endpoint:** `GET /api/agents/dashboard/list` (also `GET /api/agents` and
`GET /api/agents/{name}/detail` for the `origin` object)

Each stored agent carries an `origin` object. `source` on the entry itself is
unchanged (`user` or `cli`) because it also seeds the generated appearance.

```json
{
  "agents": [
    {
      "name": "Scout",
      "source": "user",
      "origin": {
        "source": "roster",
        "customised_in": [{ "id": "ws-1", "name": "Studio" }]
      }
    },
    {
      "name": "Stranger",
      "source": "user",
      "origin": { "source": "workspace", "workspace_id": "ws-1", "workspace_name": "Studio" }
    }
  ],
  "agent_root": {
    "path": "/Users/me/Ori Workspaces/Agents",
    "available": true,
    "migration": { "status": "done", "skipped": [] }
  }
}
```

- `origin.source`: `system` (the built-in assistant), `roster` (the user's
  own agent), or `workspace` (only a trusted workspace holds it).
- `origin.customised_in`: workspaces holding their own copy of a `system` or
  `roster` agent.
- `agent_root.available` is false with `reason` `missing` when the Workspace
  Directory cannot be found, or `occupied_by_workspace` when a workspace named
  "Agents" holds that folder. `agent_root.migration.status` is one of `done`,
  `blocked_by_workspace`, `not_writable`, `backup_failed`, `incomplete`,
  `root_missing`.
- An agent whose `agent_settings.json` is not valid JSON is still listed, with
  `"state": "unreadable"` and `"file": "<path>"`, so it can be fixed by hand.
  Ori never loads, overwrites, or deletes it.

**Errors on writes to an agent:**
- `409` `{"code": "agent_changed_on_disk"}` — the definition file was edited
  outside Ori; Ori reloaded it. Review it and try again.
- `409` `{"code": "agent_unreadable", "file"}` — the definition file is not
  valid JSON; fix or remove that file.
- `409` `{"code": "workspace_owned_agent", "workspace_id", "workspace_name"}` —
  only a workspace holds this agent; edit it there, or add it to your agents.
- `503` `{"code": "agent_root_unavailable"}` — the Workspace Directory was not
  found.

### Show an Agent's Folder

Opens `<root>/Agents/<Name>/` in Finder (macOS only). The folder comes from the
agent store by name; no path is taken from the request.

**Endpoint:** `POST /api/agents/{name}/reveal`

**Responses:** `200` `{"success": true, "path": "/Users/me/Ori Workspaces/Agents/Scout"}`;
`404` for an agent with no folder in the Workspace Directory (the built-in
assistant, a workspace-only agent); `501` on other platforms.

### Agent Images

`POST|DELETE /api/agents/{name}/appearance/upload` stores an uploaded image in
the agent's own folder (`<root>/Agents/<Name>/<Name>.png`) for the user's
agents, or in `<data dir>/agent_avatars/` for the built-in assistant.
`GET /avatars/{filename}` finds the agent whose appearance names that file and
serves it from that agent's folder; only image files are served, and a missing
file is a `404` (the page then shows the generated appearance).

### Add a Workspace's Agent to Your Agents

Copy an agent that only a trusted workspace holds into the user's own agents
(`<root>/Agents/<Name>/`). Nothing does this automatically.

**Endpoint:** `POST /api/agents/add-from-workspace`

**Request Body:**
```json
{ "workspace_id": "ws-1", "name": "Stranger" }
```

**Responses:** `201` `{"success": true, "name": "Stranger", "origin": {...}}`;
`404` when that workspace holds no such agent; `409` `{"code": "agent_exists"}`
when one of your agents already has the name.

## Home Assistant Routing API

### Route Home Assistant Task

Classify a home page assistant prompt and find the best matching existing agent.

**Endpoint:** `POST /api/home-assistant/route`

**Request Body:**
```json
{
  "prompt": "Plan my 3 day trip in LA"
}
```

**Parameters:**
- `prompt` (required): Natural language task prompt from the home page assistant.

**Response:**
```json
{
  "intent": "travel_planning",
  "intent_label": "travel planning",
  "matched_agent": "Travel Planner",
  "score": 8,
  "requires_creation": false,
  "reasons": [
    "matches \"trip\"",
    "has plugin support for weather"
  ],
  "suggested_agent_name": "Travel Planner"
}
```

**Response fields:**
- `intent`: Detected intent key (`travel_planning`, `email_check`, `general_task`).
- `intent_label`: Human-readable label for the detected intent.
- `matched_agent`: Name of the best existing agent (present when a match is found).
- `score`: Match score for the selected agent.
- `requires_creation`: `true` when no suitable existing agent is found.
- `reasons`: Short explanation list for why the agent was matched.
- `suggested_agent_name`: Suggested name when creating a new agent.

**No-match example:**
```json
{
  "intent": "email_check",
  "intent_label": "email triage",
  "score": 0,
  "requires_creation": true,
  "suggested_agent_name": "Email Assistant"
}
```

### Ask Home Assistant (Inline Harness)

Answer an app-introspection or app-navigation prompt inline. The server builds a
cross-workspace **home snapshot** (the agent roster, workspaces, windowed task
activity, recent sessions, open Action Center opportunities, usage), runs the
Default model with read-only `home_*` tools, and returns a written answer plus
grounded next-step actions. Used by the home page "Ask Ori" panel when
`/api/home-assistant/route` classifies the prompt as `app_introspection` or
`app_navigation` (route mode `home_inline`).

The agent section lists each agent's type, role, model, and the workspaces that
use it, so the assistant can answer questions like "what agents do I have", "what
can agent X do", and "which agents aren't used anywhere". The read-only tools the
model may call are `home_workspaces`, `home_tasks`, `home_sessions`,
`home_opportunities`, `home_usage`, and `home_agents`.

**Endpoint:** `POST /api/home-assistant/ask`

**Request Body:**
```json
{
  "prompt": "Summarize this week's task activity",
  "intent": "app_introspection",
  "date_window": "this_week",
  "context": { "surface": "home", "page_path": "/" }
}
```

**Parameters:**
- `prompt` (required): Natural language question about the user's own Ori data, or a navigation request.
- `intent` (optional): `app_introspection` or `app_navigation`. Defaults to `app_introspection`.
- `date_window` (optional): `today`, `this_week`, or `this_month`. When omitted, the server picks a default from prompt phrasing (recap/summary asks → `this_week`; status asks → `today`).
- `context` (optional): Same shape as `/api/home-assistant/route` (`surface`, `page_path`, `workspace_id`, …).
- `confirmed_action` (optional): Present only when re-submitting a confirmed mutation (see confirmation flow below).

**Response:**
```json
{
  "response": "This week you have 2 active workspaces and 5 tasks: 3 completed, 2 in progress…",
  "intent": "app_introspection",
  "snapshot_meta": {
    "window": "this_week",
    "window_label": "this week (Jun 1 – Jun 8)",
    "workspace_count": 2,
    "task_count": 5,
    "session_count": 4,
    "opportunity_count": 1,
    "agent_count": 3,
    "degraded": [],
    "truncated": []
  },
  "actions": [
    { "id": "open-ws-ws-1", "type": "open_workspace", "label": "Open Launch Plan", "href": "/workspaces/ws-1", "workspace_id": "ws-1" },
    { "id": "nav-action-center", "type": "navigate", "label": "Review 1 opportunity", "href": "/action-center" }
  ]
}
```

**Response fields:**
- `response`: The assistant's written answer. Always present and renderable, even on degraded data or when the model is unavailable.
- `intent`: The intent the harness answered as.
- `snapshot_meta`: Section counts plus `degraded` (sections whose data source was unavailable) and `truncated` (sections capped — more is available via the tools).
- `actions`: Validated next-step action descriptors (see schema below). Navigation/`open_*` actions are read-only; `create_*` / `start_task` carry `requires_confirmation`.
- `requires_confirmation` / `confirmation`: Present when the prompt is an explicit mutation request awaiting confirmation.

**Action schema:**
- `id`: Stable action id.
- `type`: One of `navigate`, `open_workspace`, `open_task`, `open_session`, `create_workspace`, `create_task`, `start_task`, `assign_agent`, `create_agent`, `remove_agent`, `ask_followup`, `open_setup_quest`.
- `open_setup_quest` opens a guided setup and is attached by the host, never by the model: when a hired-assistant turn's message names an integration Ori has reviewed (whole word, case-insensitive, from the reviewed registry), or the model read the reviewed list and its reply names an entry, and that integration still has a guided setup to open. It carries no `href`; `arguments` name the quest by key: `quest_id`, `display_name`, `source` (`host` for the install quest, `plugin` for the installed plugin's own quest) and, for `plugin`, `plugin_id`. The label is "Open Guided Setup: <name>" or, once the plugin is installed, "Continue setup: <name>". The reply itself opens with a sentence naming the integration and its install state, and that sentence is part of the saved conversation; the action is not. A panel message that names such an integration is routed to the assistant conversation even when it starts with "set up", "install" or "connect".
- `label`: Button label.
- `href` (optional): Destination for navigation/`open_*` actions.
- `workspace_id` / `task_id` / `session_id` (optional): Resolved target ids.
- `requires_confirmation` (optional): `true` for state-changing actions.
- `confirmation_summary` / `arguments` (optional): Confirmation copy and payload.

**Confirmation flow (mutations):**
An explicit mutation request returns a confirmation instead of acting. Three
mutations are recognized from natural language, each requiring confirmation:

| Action | Example prompt | Arguments |
| --- | --- | --- |
| `create_workspace` | `"create a workspace called Q3 Planning"` | `name` |
| `create_task` | `"create a task to summarize Q2 sales in Q3 Planning"` | `workspace_id`, `description` |
| `start_task` | `"start the deploy task in Operations"` | `workspace_id`, `task_id` |
| `assign_agent` | `"add agent Scout to Operations"` / `"assign Scout to Operations"` | `workspace_id`, `agent_name` |
| `create_agent` | `"create an agent called Atlas"` | `name` |
| `remove_agent` | `"remove agent Scout from Operations"` | `workspace_id`, `agent_name` |

Task and agent mutations resolve the named workspace (and the target task or
agent) against real state before proposing; an unresolved workspace/task/agent, an
empty description, or an ambiguous task match falls through to the normal answer
path rather than guessing. `start_task` uses the workspace's sole runnable task
when the prompt doesn't name one. `assign_agent` / `remove_agent` only resolve
agents that exist in the user's roster, and the server re-validates before
mutating (`create_agent` rejects a duplicate name; `remove_agent` cannot remove a
workspace's required entry agent). Agent management covers the lifecycle: create a
new agent, add it to a workspace, and remove it.

```json
{
  "response": "Create a new workspace named \"Q3 Planning\"?",
  "intent": "app_introspection",
  "requires_confirmation": true,
  "confirmation": {
    "action_id": "create-workspace",
    "action_type": "create_workspace",
    "summary": "Create a new workspace named \"Q3 Planning\"?",
    "arguments": { "name": "Q3 Planning" }
  }
}
```
The client confirms by re-calling the endpoint with `confirmed_action` set to a `HomeAction` of that type and arguments. The server executes only known mutation types after confirmation; the model is never given write tools. `start_task` runs the task through the same orchestrator path as the workspace UI (coordinator assignment and the delegation loop apply), executing asynchronously so the response returns immediately.

When the Personal Assistant can build a workspace with the user (see [Workspace Build Sessions API](#workspace-build-sessions-api) — hired, with a model), a `create_workspace` request is proposed as `build_workspace` instead, and the store is never written:

```json
{
  "requires_confirmation": true,
  "confirmation": {
    "action_id": "build-workspace",
    "action_type": "build_workspace",
    "summary": "Build this workspace with Atlas? You'll see it set up the form and check it before anything is created.",
    "arguments": { "name": "Q3 Planning", "first_message": "create a workspace called Q3 Planning" }
  }
}
```

The client does not send `build_workspace` back. Confirm opens Create Workspace in build mode (entry point `personal_assistant_ask`) with `first_message` as the assistant's first turn. If build mode stopped being available in the meantime, the client opens the ordinary dialog seeded with `name` instead.

### Assistant Conversations, Saved Drafts, and Remember…

With a hired assistant and a Personal HQ, an everyday writing request (route
intent `assistant_conversation`) is answered as a turn of a stored
conversation. The behavior and its limits are specified in
[`docs/architecture/personal-assistant-foundation-contract.md`](../architecture/personal-assistant-foundation-contract.md)
("Assistant conversations", "Saving a draft to the HQ backlog", "Remembering a
fact from a conversation"); this section lists the routes.

**Conversation turn:** `POST /api/home-assistant/ask` with two more optional
request fields:

- `conversation`: `{ "id": "<conversation id>" }` to continue a conversation, or `{}` to start one. The ID is validated against the current assistant and Personal HQ on every request; it is never taken from the browser's chat session.
- `draft`: `{ "ticket_id": "<ticket id>" }` when the conversation is working on a saved draft, so the turn reads that draft's current text. A turn never writes it.

and these response fields:

- `conversation`: `id`, `title`, `started`, `stored`, `user_message_id`, `assistant_message_id`, `history_truncated`, or `error` (`conversation_not_found`, `conversation_out_of_scope`, `conversation_unavailable`, `link_context_unavailable`). Only an answered turn is stored. When `stored` is false nothing was saved and the client returns the text to the composer.
- `model_unavailable`: `true` when no model could answer. Arrangement mode also uses this input-preservation flag for a rejected result or failed save; inspect `arrangement_error` for the reason.
- `draft_review`: present when the prompt asked to save the draft ("save this draft and put it in my todo list"). It is the same object `POST …/drafts/review` returns. Nothing has been written.
- `memory_review`: present when the prompt asked to remember something. `{ "text", "destination", "max_bytes" }` — editable starting text (empty when no fact was stated). Nothing has been written, no model was called, and the request is not stored as a turn.
- `draft_context`: `{ "ticket_id", "available", "display_number", "version" }` — whether the saved draft named in `draft` could be read for this turn.

**Needs you and snooze (Personal Assistant panel only):** Ask recognizes
“What needs me today?” on Home or in the designated Personal HQ with no other
project pinned. A saved reply adds `today` with `health` (`available`,
`healthy_empty`, `partial`, or `unavailable`), `truncated`, and up to eight
ordered `rows` (`title`, `kind`, optional `owner` and safe `href`). When
available, `today.view` identifies that live list, and only eligible HQ rows
carry an opaque `selection`. History contains readable text, not controls or
selection references. This read does not call a model, create a brief, or mark
one seen.

Ask “Snooze until Monday” (or name an item) with
`today_selection: { "view": "…", "selection": "…" }`; `selection` may be
omitted to match the current list. Ambiguous matches return `snooze.status:
choose` and owner-labelled choices. `POST /api/home-assistant/today/action`
accepts `context` and `conversation` plus one of:

| `action` | Other fields | Effect |
|---|---|---|
| `review` | `view`, `selection`, `when` | Resolve the selected HQ follow-up and a future weekday or `YYYY-MM-DD HH:MM` in the saved HQ timezone. Return `review`, `until`, `until_label`, and `can_confirm`; no write. |
| `cancel` | `review` | Retire the review without changing the follow-up. |
| `confirm` | `review` | Consume once and apply only the reviewed instant if owner, relationship, conversation and row revision still match. |

Results are `no-store`; inspect `status` (`review`, `choose`, `clarify`,
`handoff`, `cancelled`, `saved`, `stale`, `conflict`, or `unknown`). Only
`saved` verifies a write. Never retry `confirm` automatically; reopen the
owning record if the result is uncertain. Views expire after 15 minutes and
reviews after at most five. They disappear on restart and cannot be recovered
from saved replies. This is independent of legacy `confirmed_action` and of
the manual follow-up endpoints. No new transcript turn, reminder, run, or
Daily Brief schedule change is made by confirmation.

**Conversations (read only):**

| Endpoint | Returns |
|---|---|
| `GET /api/home-assistant/conversations` | `conversations` (`id`, `title`, `message_count`, `updated_at`) that belong to the current assistant in the current Personal HQ, and `manage_href`. |
| `GET /api/home-assistant/conversations/{id}` | `conversation`, `messages` (`id`, `role`, `content`, `created_at`, `imported`), `truncated`, and `saved` — the Ticket drafts saved from it (or `saved_unavailable`). Canonical arrangement history is separate: `arrangements` (bounded record/message references) or `arrangements_unavailable`. |
| `GET /api/home-assistant/conversations/{id}/arrangements/{arrangement_id}` | One saved `arrangement` summary, `conversation_id`, `message_id`, and `context_current`; no query arguments. A PA proposal also returns `execution`: `{ state, reviewable, declinable, groups[] }`, each group `{ operation, name, members, state, offer_id?, route?, workspaces? }`. |

Conversations are canonical Sessions; they are renamed and deleted through the
Sessions API. Deleting one never deletes a saved Ticket or a remembered fact.

**Organize inside a Home (handoff):** `GET /api/assistant-program/library-homes`
(owner-only, `no-store`, no arguments) returns `homes: [{ id, name, route }]` for
the owner's active program Homes whose library is initialized. The PA's Suggest
arrangement panel links to each Home's **Organize library**; nothing is shared,
planned, initialized or read from a catalog.

**PA arranged groups (owner-only, `Cache-Control: no-store`):**

| Endpoint | Request | Effect |
|---|---|---|
| `POST /api/home-assistant/conversations/{id}/arrangements/{arrangement_id}/group-review` | `{ "revision": "<current folder revision>", "expected_record_revision": 1, "operation": 0 }` | Opens the existing conversation-bound folder setup review for one `create_group` intention and returns `conversation`, `folder_context` (new revision and `offer_id`) and `arrangement_review`. Creates nothing and calls no model. |
| `POST /api/home-assistant/conversations/{id}/arrangements/{arrangement_id}/decline` | `{ "expected_record_revision": 1 }` | Marks a current, unapplied proposal `cancelled` (revision + 1), closes its open group review, and returns the cancelled history. Nothing is undone. |

Unknown fields are refused. A group review requires: the proposal is open
(`draft`/`needs_more_evidence`) at that record revision, it is local and not
imported, the assistant state version is current, the conversation's current
folder event is the proposal's own observation, no other setup review is open
(`folder_review_pending`), the model-authored record's provider/model/registered
instance is unchanged (`arrangement_runtime_changed`), and the held scan still
holds every selected item (`arrangement_source_unavailable`). The review is a
version-2 `structure` with an `arrangement` binding (`record_id`,
`record_revision`, `operation`): exactly the selected immediate subfolders, all
plain workspaces, no threshold, no omitted tail and no Adjust. A member that is
already a workspace, moved, or became a link, a taken group name, the root, or
more than 24 folders returns `arrangement_group_unavailable` with that reason.
**Set up** on that review is the only confirmation: the existing
`POST /api/personal-assistant/folder-digest/offers/{offerID}/setup` digest check
covers the arrangement binding, and its guard rechecks the canonical record,
revision, binding and runtime before the run. A confirmed group is never
re-reviewed (`arrangement_group_confirmed`); declining after any group was
confirmed returns `arrangement_effects_applied`, and declining while a group's
review cannot be read back returns `arrangement_effects_unverified`. Only a
still-open review blocks the next group; a finished one does not. History's
`execution.declinable` says whether a decline may be requested. Group `state` is read from that
group's own review: `not_reviewed`, `awaiting_user_review`, `applying`,
`partially_applied` (use Continue on its card), `completed` (with the read-back
group `route` and `workspaces` count), or `closed` (nothing created).

**PA arrangement planning:** Add folder → Suggest arrangement → enter a goal →
explicitly choose bounded metadata sharing → Send organizing goal. Ordinary Send
remains discussion. Ask may explicitly request
`arrangement: { "share_held_metadata": true }` with a current conversation/draft
and live `folder_context`. This acknowledges additional bounded held-metadata
sharing, not discovery or execution. Picking a folder alone calls no model.
Only supported API transports run; CLI, historical/focused references and mixed
approvals are refused. A successful typed proposal is saved with its canonical
answered turn before the response includes an `arrangement` summary. No Apply
capability is exposed. The sharing object accepts only an exact boolean
`share_held_metadata` field and optional paired nonempty `expected_provider` /
`expected_model` strings (at most 160 bytes each). The PA browser sends both
runtime pins from its disclosure; a changed configured provider/model returns
`stale_context` before metadata sharing. Duplicate/aliased keys, an incomplete
pin pair and unrelated approvals are rejected. An explicit null, duplicated or case-aliased top-level `arrangement`
field returns HTTP 400 instead of falling through to ordinary chat/tools. An
absent field preserves ordinary Ask behavior. Goals follow the single-line,
2,000-UTF-8-byte intent bound.

Once arrangement mode is entered, refusals return `arrangement_error: { "code", "message" }` with safe host-authored
recovery guidance, never raw provider/database errors. Codes distinguish
`sharing_required`, `invalid_request`, `invalid_goal`, `source_required`,
`historical_source`, `focused_source`, `source_unavailable`,
`provider_unavailable`, `unsupported_transport`, `storage_unavailable`, `busy`,
`stale_context`, `cancelled`, `timed_out`, `limit_reached`, `storage_limit`,
`invalid_reply`, `save_failed`, and `planning_failed`. No refusal switches
providers, scans a source, applies effects or automatically retries. After an
uncertain save, reopen canonical history before retrying. Cleanup may remove only
the unchanged, unanswered conversation created by that failed first turn—not a
committed draft or another tab's work. See [the arrangement contract](../architecture/workspace-arrangement.md).

Owner-only Home history uses
`GET /api/workspaces/{workspaceID}/assistant-program/library/arrangements` and
`GET /api/workspaces/{workspaceID}/assistant-program/library/arrangements/{arrangementID}`.
**Home Organize library:** the initialized library shelf has an explicit planning
entry. `GET /api/workspaces/{workspaceID}/assistant-program/library/arrangements/context`
returns `home_id`, `revision`, `schema_version`, `agent_name`, `provider`, `model`
and `context_pin` for the owner's exact bound Manager. It checks pinned installed
guidance but calls no model, reads no catalog source files and performs no setup
or migration. Missing prerequisites refuse; role staffing alone does not silently
trust a workspace skill binding. The response is `no-store` and accepts no query arguments.

`POST /api/workspaces/{workspaceID}/assistant-program/library/arrangements/plan`
accepts only `goal`, `expected_revision`, `share_catalog_metadata` (must be `true`),
`allow_upgrade` (required `true` for a v1 library), and optional `expected_context`
(64 hexadecimal characters). To revise an existing Home proposal, also supply the
paired `revise_arrangement_id` and positive `expected_record_revision` fields.
These identify canonical intent, never a caller-supplied draft. The browser always sends the disclosed context pin;
a different current runtime/catalog refuses before metadata reaches the model.
This pin is a comparison value, not approval or a replacement for owner authorization. Duplicate/aliased fields,
null choices, caller-supplied identities and query arguments are rejected.
The authenticated owner invokes the actual bound local Manager's supported API
model with pinned installed role/skill guidance and the shared bounded Planner.
No general/native tools, global-agent fallback, scan, initialization or effects
are enabled. A successful response is the same canonical history projection as
GET; clarification is saved as discussion, not a proposal. Failed preparation,
drift or save returns a safe `arrangement_error`, never raw provider errors or an
unsaved result. A lost-response retry with the old revision conflicts without a
second model call; reopen history. The browser keeps the goal, separately requests
upgrade consent, and renders only canonical saved outcomes. Planning never applies
anything; the separate metadata and activation-selection review/confirmation path is documented below.

A revision rebinds the authorized prior proposal's exact membership to fresh
bounded selection handles and shares that proposal plus any pending question
with the disclosed model. Both catalog and proposal revisions are CAS-fenced;
a late response cannot overwrite a newer correction/commit or invalidate an
unrelated current review. A new proposal retains its canonical ID and increments
its revision, invalidating old approval. `revision_diff` contains only compact
operation-slot/member-reference change counts, exclusion/question flags and
base/new revisions—not old labels or member IDs, and not executed effects.
A clarification instead preserves the complete typed proposal and saves a
`revision_discussion` (requested goal, answer, provider/model, revision and time)
in the same envelope. The original `arrangement.goal` still describes the retained
intent; `revision_discussion.goal` describes the current request. Such references
carry `revision_discussion_pending: true` and cannot enter collection review
until a subsequent proposal resolves the question. Forget clears discussion;
removing a referenced collection stales its proposal and clears the pending
question. No model calls or automatic retries occur when choosing a revision
or reopening its history; fresh explicit sharing is required.

The list returns at most 32 record references; detail returns `arrangement` and
`catalog_current`. Home list/detail also includes `kind` (`proposal` or
`clarification`); a clarification detail includes bounded `clarification` text
unless Forget has redacted it. Clarifications contain no selected members or
proposed effects, and do not imply a saved actionable draft. The complete Home
detail projection is capped at 64 KiB. PA and Home arrangement history responses
use `Cache-Control: no-store`. These reads accept no query arguments, never initialize or
upgrade a library, and do not run or impersonate its Manager. An uninitialized
library returns 409.

The shared summary contains origin, saved timestamps, ID/revision/state, goal, rationale,
unknowns, coverage, proposed-operation names/counts and review questions. Explicit
unchanged/needs-review counts are not a partition of the full inventory. The
projection is capped at 64 KiB and omits member IDs, live handles and authority
fingerprints. `context_current`/`catalog_current` compare saved context only;
**`review_available` remains false**, even for a current record. Historical or
redacted records never restore source permission. This is not a compiled review.
Home references additionally carry `catalog_revision`. Completed metadata/selection
history may include `collection_receipt`: opaque per-effect consequences tied to
canonical operation/review witnesses, without copied entry labels or membership.
A `select_activation` consequence has `queue_id`, `selected_count` (1–100), an
empty `collection_id` and zero before/after collection revisions. It records queue
preparation, not project activation. History replay never resumes a discarded queue.

**Browse saved logical collections:** owner-only, no-store GETs under
`/api/workspaces/{workspaceID}/assistant-program/library/collections`.
The list returns at most 20 `collections` (ID, name, revision, member count and
optional originating arrangement ID), `revision`, `context_pin`, `offset`,
`total` and optional `next_offset`. Further list pages require
`?context_pin=…&offset=20` (offset multiples of 20).
`GET /collections/{collectionID}?context_pin=…&offset=0` returns at most 50
exact members, the collection card, and the same paging fields; member offsets
are multiples of 50. Rows contain ID, saved catalog name, format,
`last_observed_availability` and optional observation timestamp—not paths,
workspace-private state, song facts, grants or activation controls. Responses
are capped at 64 KiB and stale pins fail rather than mixing snapshots.
Refresh the list to obtain a current comparison pin; it grants no authority.
Unknown/duplicate query fields are rejected. These reads do not initialize,
migrate, scan or resolve a Manager/model; provider loss does not hide saved
metadata. Legacy v1 libraries return an empty collection list without upgrading.

**Home collection metadata and activation-selection review/confirmation:** these owner-only, no-store
routes do not call a model, scan sources, create workspaces/links or activate
projects. The actual Manager and current provider/runtime are independently
reauthorized; callers cannot supply them. Collection changes and one
`select_activation` intention may be saved atomically. Unsupported creator intent,
multiple activation selections, an existing active queue or selected linked
entries are rejected whole. Queue preparation grants no per-project approval. Base: `/api/workspaces/{workspaceID}/assistant-program/library/arrangements/{arrangementID}`.

- `POST /decline`: exact JSON `{ "expected_revision": N,
  "expected_record_revision": N }`. Closes a current unapplied proposal as
  `cancelled`, retaining its typed intent and any saved revision question. It
  never resolves a model, changes collections/queues, or undoes confirmed effects.
  Owner/Manager binding and both current catalog/proposal pins are checked; stale,
  foreign, completed and already-declined requests fail. An older proposal cannot
  invalidate another live review. Late model replies and old approval tokens
  cannot revive the declined proposal. Returns canonical history; uncertain
  responses require reopening history, not an automatic retry. Plugin/Manager
  authorization is still required, even though no model is needed.
- `POST /collection-review`: exact JSON `{ "expected_revision": N,
  "expected_record_revision": N }`. Persists a ten-minute review witness and
  returns its first membership page; does not change collections.
- `GET /collection-review/{reviewToken}?operation=0&offset=0`: read an exact
  effect's before/after membership, at most 50 entries. Offset must be a multiple
  of 50; `next_offset` identifies the next page. Unknown/duplicate query fields
  are rejected. All pages include exact effect names/counts, goal/rationale,
  coverage, unknowns, unchanged counts and outstanding review reasons. Member
  rows contain only ID, name, last-observed availability and before/after flags.
  A `select_activation` effect has `queue_id`, an empty `collection_id`, zero before
  members and the exact selected count as after members. Its pages show the future
  queue in stable ID order. Each project still needs independent exact-file,
  provider/grant/staffing review and explicit creation confirmation.
- `GET /collection-review/{reviewToken}/candidates?operation=0&offset=0&query=…`:
  owner-only saved-member picker, 20 entries per page with literal name search
  (at most 160 UTF-8 bytes). Offsets are multiples of 20. Returns review/catalog
  pins, operation, echoed query, total, ID/name/availability rows and `next_offset`.
  Supports create/set-members collection intentions and activation selections.
  Excludes existing proposed members, global unchanged selections and unresolved
  selections. Activation candidates additionally exclude already-linked entries.
  The token freezes the catalog and proposal; reads never discover,
  scan, grant access, call a model or mutate state. Unknown/duplicate fields fail.
- `POST /collection-correction`: exact JSON `{ "review_token": "…",
  "operation": 0, "name": "Optional new name", "exclude_ids": ["…"],
  "add_ids": ["…"] }`.
  Saves a **new proposal revision**, not collection effects. Name edits apply
  only to create/rename intentions; exclusions apply to create/set-members or
  activation-selection intentions and must be at most 50 distinct currently proposed IDs.
  Additions apply to those same membership intentions and accept at most 50
  distinct current Home catalog IDs not already selected. Activation corrections
  must retain 1–100 catalog-only entries; linked additions and an empty final
  selection are rejected atomically. They neither prepare a queue nor approve
  project creation, and leave other collection intentions unchanged. Global unchanged and
  unresolved selections cannot be overridden by this local editor. Local exclusions
  can be re-added in a later revision. Add/exclude overlap is refused. Any edit
  field may be omitted, but no-op, foreign-member and unsupported edits fail whole. A current, unconsumed review is required. The old token becomes
  unusable after correction; obtain and explicitly confirm a fresh review.
  There is no implicit expansion, model call, filesystem access or activation.
  Instead of member edits, exactly one structural intent change may be sent:
  `"convert": "catalog_only"` removes the activation-selection intention named
  by `operation` (those projects stay catalog-only; collections are unchanged);
  `"convert": "select_activation"` adds one activation selection of the named
  create/set-members intention's current catalog-only members (1–100, linked
  entries excluded; refused if any activation or group intention exists);
  `"resolve_question": N, "resolution": "unchanged" | "dismiss"` settles
  unresolved question N, moving its items to explicit unchanged or leaving them
  unmentioned; `"release_unchanged": true` releases every explicit global
  unchanged item so a later correction may add it. Each saves a new revision
  with a count/flag-only `collection_correction` (`converted`, `resolved`,
  `released`) and requires a fresh review; none prepares a queue or applies.
  The response is canonical history with `collection_correction` (latest revision,
  operation index, rename flag, exclusion/addition counts and timestamp), retaining original
  authorship with distinct owner-correction attribution and no copied old names
  or excluded IDs. A failed/lost response requires canonical history recovery.
- `POST /collection-commit`: exact JSON `{ "review_token": "…",
  "idempotency_key": "…", "confirm": true }`. Atomically consumes the review,
  writes compiled collection metadata and an optional activation-review queue atomically,
  then returns canonical arrangement
  history with a receipt. Same-key retries return the stored outcome; a different
  key cannot reuse approval. No partial application of unsupported effects.

POSTs reject query arguments, duplicate/unknown/case-aliased fields, nulls,
coercions and trailing JSON. Review pages are bounded to 64 KiB; stale/expired
reviews refuse. A failed/lost commit response is not evidence that nothing was
saved: reopen canonical history before a fresh review. History remains readable
after provider loss; historical receipts never authorize another apply.

**Attached link (the composer's Add link):** one link per conversation, read
once by the host and held in memory, by id, for 30 minutes after its last use
(at most 20 per user). The observation is the same record the build pane keeps
(see [Attach a Link](#attach-a-link)); nothing behind the address is read.

| Endpoint | Body | Returns |
|---|---|---|
| `GET /api/home-assistant/link-context/availability` | — | `{ "available": true }` when the link observer is wired. |
| `POST /api/home-assistant/link-context/select` | `{ "url", "replaces"? }` | `{ "link_id", "observation" }`; `replaces` lets the previous link go. A refused address is `422` with `code: link` and a sentence to show. |
| `POST /api/home-assistant/link-context/detach` | `{ "link_id" }` | `{ "detached": true }`. Harmless twice. |

A turn carries `link_context`: `{ "link_id" }` on both `POST /api/home-assistant/route`
(which then routes it to the conversation, like a folder) and `POST /api/home-assistant/ask`.
The model gets the observation as untrusted reference data. An answered reply
returns `link_context` (`link_id`, `observation`) and one host action,
`{ "type": "workspace_build_from_link", "label": "Set up a workspace from this link", "arguments": { "url" } }`,
which the browser runs: it starts or joins the user's build (`POST /api/workspaces/build-sessions`
with no first message), attaches the same address (`POST …/{id}/link`), and opens
Create Workspace on it; when the build was already in progress the pane says the
link was added to it. The server never executes it. A route refusal other than a
lost link is `409 conversation_unavailable`, and the drawer keeps the link. A link that is no longer
held (expired, detached, a restart) refuses the turn before any model call:
`conversation.error` is `link_context_unavailable` and the client keeps the message.
A link never rides a confirmed action.

**Assistant operations ("Operate Ori"):** an explicit request such as "open the
Album workspace and select Mixer" lets the assistant ask Ori to carry out a
named operation in the app. The contract is
[`docs/architecture/assistant-operations.md`](../architecture/assistant-operations.md).

A conversation turn may send `operation`: `{ "tab_id", "watch" }` — which tab is
asking and whether it chose to let its view be moved. Neither is authority. The
response may carry:

- `operation`: the operation the stored turn requested, as the asking tab may
  see it (`id`, `kind`, `status`, `revision`, `context`, `watching`, `pending`,
  `commands`, `draft`, `receipts`, `expires_at`). `commands` are named actions
  (`open_workspace`, `select_agent`, `open_task_draft`) with host-resolved
  references; they are present only for the watching tab. A `kind: task`
  operation is `prepared` and carries `draft` (`revision`, `title`, `brief`,
  `agent_name`, `agent_node_id`): a proposal shown in the task form, not a
  task. No task exists until the user saves that form.
- `operation_error`: why a requested operation was not recorded
  (`turn_not_saved`, or an operation error code). Nothing will open.
- `operation_capability`: `{ "available", "reason" }`.

| Endpoint | Body | Effect |
|---|---|---|
| `GET /api/home-assistant/operations/capability` | — | `{ available, reason }`: `operations_unavailable`, `model_not_configured` or `provider_cannot_run_ori_tools` when unavailable. The same answer is in `GET /api/personal-assistant` as `availability.operations`. |
| `GET /api/home-assistant/operations/{id}?tab=<tab id>` | — | Returns `operation` as that tab may see it. An ended operation stays readable for a day. |
| `POST /api/home-assistant/operations/{id}/ack` | `command_id`, `revision`, `tab_id`, `outcome` (`acknowledged` or `unavailable`), `observed` (`path`, `agent_key`, `draft_revision`), `reason` | Records what the watching tab observed for one step. Steps are reported in order; a repeat of a recorded outcome changes nothing. It is view evidence only. |
| `POST /api/home-assistant/operations/{id}/watch` | `tab_id`, `revision`, `watch`, `adopt` | Turns watching on or off for that tab. Taking it from another tab needs `adopt`. Off cancels nothing. |
| `POST /api/home-assistant/operations/{id}/cancel` | `tab_id`, `revision` | Dismisses the operation. No workspace, agent or task is touched. |
| `POST /api/home-assistant/operations/{id}/start` | `tab_id` | The user's Start for the task this operation created. Start is claimed once: a repeat, another tab or a retry returns the current `operation` and starts nothing. `200` means claimed (`start_requested`) or already running (`started`), never "finished". A refusal is `409` with `operation_start_refused` or `operation_assignee`, the reason as `message` and `details.operation`; the task is untouched. |

**Saving a prepared task.** The task form saves a prepared draft through
`POST /api/orchestration/tasks` with two extra fields, `assistant_operation_id`
and `assistant_draft_revision`. They name the operation to bind and authorize
nothing. The create is validated as any other, the assignee must be one agent
in that workspace's own roster (never added, never replaced by the entry
agent), and the created task carries `assistant_operation_id`. One operation
creates one task: a repeated request answers `200` with
`{ "success": true, "task", "already_created": true }`. A create that names an
operation and carries a schedule, a parent or input tasks is refused with
`operation_not_plain`; one whose operation ended is refused and creates
nothing. After a bound save the operation is `reviewed` and its snapshot
carries `task` (`task_id`, then `run_id` and `claimed_at`). A task's run is
reported only from the task: `run_id` is the first run the task itself showed.

A started operation's snapshot also carries `outcome`, read from the task for
that response and never stored: `run` (`running`, `waiting`, `stopped`,
`succeeded`, `failed`, `cancelled`, `interrupted`, `unknown`), `result`
(`current`, `history`, `gone`, `none`) and `later_runs`. `result` is `current`
only when the task's present result is that of the operation's own execution;
after a rerun it is `history` or `gone`, so a later run's output is never
presented as the operation's. The operation's own execution is marked on the
task as `assistant_operation_run` (`pending`, then `executed_at` of its
record), written only by the task owner. A task the user started from its own
controls has no mark, and the operation reports no `outcome` for it.

Refusals are `{ "code", "message" }`: `operation_not_found` (404, also another
user's operation), `operation_conflict`, `operation_tab_mismatch`,
`operation_ended`, `operation_assignee`, `operation_start_refused`,
`operation_create_in_flight` (409), `operation_expired`,
`operation_invalidated` (410), `operation_invalid`, `operation_not_plain` (400)
and `operation_unavailable` (503). All responses are `Cache-Control: no-store`.

**Saved drafts:**

| Endpoint | Body | Effect |
|---|---|---|
| `POST /api/home-assistant/drafts/review` | `conversation_id`, `message_id` | Writes nothing. Returns `review`: `operation_id`, suggested `title`, exact `body`, `target` (the current Personal HQ), `source`, `placement`, `notes`, `limits`. |
| `POST /api/home-assistant/drafts/save` | `operation_id`, `title`, `body`, `target_workspace_id`, `source` | Creates one unassigned, unscheduled Backlog Ticket. Returns `receipt` (`ticket_id`, `display_number`, `version`, `href`, `created`, `changed_since`). The same request again returns the same Ticket with `created: false`. |
| `GET /api/home-assistant/drafts/{ticketID}` | — | Read only. Returns `draft` — the Ticket's current title, text, `digest`, state, `version`, `editable`, its source conversation and message, `newer_replies`, and `matches_source` (absent when the source reply could not be read) — and `conversation` (`id`, `available`, `reason`): whether its source conversation can still be continued. |
| `POST /api/home-assistant/drafts/{ticketID}/review` | `conversation_id`, `message_id` | Writes nothing. Returns `update`: `current` (what is saved now, with its `version` and `digest`) beside the proposed `title` and `body`. |
| `POST /api/home-assistant/drafts/{ticketID}/update` | `if_version`, `if_digest`, `title`, `body`, `target_workspace_id` | Changes the title and text of that Ticket only. `if_version` and `if_digest` — the reviewed `current.version` and `current.digest` — are both required. Returns `receipt` with `applied` (false when this exact update had already been applied). |

Refusals are JSON with `error` (a code) and a `message` written for the user,
plus `field` when one input is at fault: `assistant_not_ready`,
`draft_save_unavailable`, `target_unavailable`, `target_changed`,
`source_message_not_found`, `source_not_savable`, `invalid_draft`,
`operation_conflict` (409: the same review ID with different text),
`saved_draft_not_found`, `saved_draft_changed` (409: the Ticket's version or
text changed since the review; `current` carries what is saved now and nothing
is overwritten), and `saved_draft_not_editable` (409: work has started or the
Ticket is closed). An `operation_conflict` carries `saved`, the Ticket the
earlier save created. These routes read and edit saved assistant drafts only; an
ordinary Ticket is not found through them.

**Remember…** adds no route. The reviewed fact is saved with the existing
`POST /api/personal-assistant/knowledge/explicit` (`state_version`,
`request_id`, `category`, `text`) and is edited or forgotten through the
existing reviewed-memory routes.

## Settings API

### Get Agent Settings

Get configuration settings for the requested agent context. When `agent` is omitted, the server uses the Assistant runtime (`Ori`) if present, otherwise the first available agent.

**Endpoint:** `GET /api/settings`

**Response:**
```json
{
  "model": "gpt-4o",
  "temperature": 0.7,
  "plugins": {
    "math": {
      "version": "1.0.0",
      "path": "uploaded_plugins/math.so"
    }
  }
}
```

### Update Agent Settings

Update configuration for the requested agent context. When `agent` is omitted, the server uses the Assistant runtime (`Ori`) if present, otherwise the first available agent.

**Endpoint:** `POST /api/settings`

**Request Body:**
```json
{
  "model": "gpt-4o-mini",
  "temperature": 0.5
}
```

**Response:**
```json
{
  "success": true,
  "message": "Settings updated successfully"
}
```

### Get API Key Info

Get masked information about the current API key.

**Endpoint:** `GET /api/api-key`

**Response:**
```json
{
  "api_key_set": true,
  "api_key_preview": "sk-...abc123",
  "source": "settings_file"
}
```

### Update API Key

Set or update the OpenAI API key.

**Endpoint:** `POST /api/api-key`

**Request Body:**
```json
{
  "api_key": "sk-your-new-api-key-here"
}
```

**Response:**
```json
{
  "success": true,
  "message": "API key updated successfully"
}
```

### Use a ChatGPT or Claude Plan

`GET /api/settings/plan-tools` looks now for Codex and Claude Code signed in on a
plan. It only reads, and ends within 25 seconds.

```json
{ "tools": [ { "provider": "codex", "state": "found" },
             { "provider": "claude_code", "state": "not_installed" } ] }
```

`state` is `found`, `not_installed`, `not_signed_in`, `unreadable` (there may be a
sign-in, but it could not be read) or `api_key` (signed in with a key, which is
not a plan). Neither route ever returns a sign-in, an account or a path.

`POST /api/settings/plan-tools` with `{"provider": "codex"}` or
`{"provider": "claude_code"}` looks for that tool again and, when it is found,
connects it without a restart:
`{"provider": "codex", "state": "found", "connected": true}`. It saves nothing;
the Default model is saved by `POST /api/settings/system-model` or by the hire.
That save is refused with `400` `{"code": "plan_tool_gone"}` when the tool is no
longer on this computer.

### Run AI on This Computer

`GET /api/device/local-ai` answers without asking any program:

```json
{ "memory_known": true, "memory": "16 GB",
  "suggested": { "name": "qwen3.5:9b", "memory_gb": 16, "download_gb": 7.6 },
  "download": { "state": "idle", "completed": 0, "total": 0 } }
```

`suggested` is the largest model on Ori's list that this memory allows, and
`null` below the list's first line or when the memory could not be read.

The list is `internal/device/local_models.json`. Ori carries a copy, and
`POST /api/device/local-ai/opened`, sent when the person opens the local choice,
can bring a newer one: Ori fetches that file from `main` of this repository on
GitHub, at one fixed address, at most once in 24 hours, and says nothing about the
person, the computer or its version. It answers as the `GET` does, whether or not
that worked. A fetched list holds for those 24 hours, also after a restart and in
`GET /api/device/capabilities`. A list that is not well formed, is of another
format version or did not arrive leaves the one Ori carries. A failed attempt
counts too. `local_model_suggestions.json` in the data directory keeps both.

`GET /api/device/local-ai/programs` looks now for Ollama, LM Studio and MLX-LM at
the addresses their providers use (`OLLAMA_BASE_URL`, `LM_STUDIO_BASE_URL`,
`MLX_LM_BASE_URL`), and only reads:

```json
{ "programs": [ { "provider": "ollama", "state": "ready", "models": ["qwen3.5:9b"], "can_open": false } ] }
```

`state` is `ready` (it answers and has a model), `empty` (it answers and has
none), `closed` (installed, and it does not answer), `absent`, or `unknown` (it does not
answer, and Ori cannot tell whether it is installed: always so for MLX-LM, and
for apps on Windows and Linux). `can_open` says its app was found.

`POST /api/device/local-ai/open-ollama` opens Ollama's app: `{"opened": true}`, or
`false` when `ORI_NO_DESKTOP_OPEN` skipped it, and `409` when it failed.

`/api/device/local-ai/download` is the one download Ori has Ollama make. `GET`
says where it stands, `POST` starts it or goes on with it, `DELETE` stops it, and
each answers `{state, model, completed, total, reason}`. `state` is `idle`,
`downloading`, `stopped`, `failed` or `done`; `reason`, on a failure, is
`ollama_closed`, `ollama_old`, `network`, `no_space` or `other`. Ori chooses the model:
the one that was stopped or failed, or else the one it suggests. `POST` needs
`?shown=<name>`, the model the page named, and is refused with `409` when Ori would
download another one or none, so a suggestion that changed never starts under an
older name. Ori keeps this state in memory, so it is `idle` after a restart, while
Ollama keeps the parts that finished. Nothing here saves the Default model.

### Reset: Confirming the Agents Folder

A reset is reviewed first (`GET /api/reset/preview?intent=...&category=...`)
and then confirmed (`POST /api/reset` with `preview_id`, `request_id`, and
`"confirmation": "RESET"`). When the reviewed scope removes the user's agents
from their Workspace Directory (the `agents` category, or Start Fresh), the
preview carries:

```json
"agents_folder": {
  "path": "/Users/me/Ori Workspaces/Agents",
  "notice": "This folder is in your Workspace Directory, ... Other files there are kept.",
  "confirmation_required": true
}
```

and the confirmation must repeat that path:

```json
{ "preview_id": "...", "request_id": "...", "confirmation": "RESET",
  "confirm_agents_folder": "/Users/me/Ori Workspaces/Agents" }
```

Without it, or with any other path, the reset is refused before anything is
admitted: `409` `{"code": "agents_folder_confirmation_required"}`. The reset
removes each agent folder (one holding `agent_settings.json`) and all runtime
state in `<data dir>/agent_state/`; every other file in `Agents/` is kept.

### Start Fresh workspace folders

Settings initially requests
`GET /api/reset/preview?intent=start_fresh&workspace_folders=trash`.
The response includes `workspace_folders.root`, a list of direct child names
in `workspace_folders.folders`, and the count of registered workspaces left
in place in `workspace_folders.kept`. Each listed folder moves intact, including
any verified nested workspaces. An empty list grants no move authority.

For a nonempty list the client must explicitly confirm the move and send
`confirm_workspace_trash` equal to that preview's `scope_digest` on
`POST /api/reset`, alongside the usual confirmations. A missing or mismatched
confirmation returns 409 with `workspace_trash_confirmation_required`.
The operation reports `workspace_trash.count` and `workspace_trash.outcome`
separately from the app data categories.

To keep folders, request a new preview with `workspace_folders=keep` and
omit the move confirmation. Omitting the option preserves legacy behavior.
The option is exclusive to Start Fresh and cannot be combined with
`archive_personal_hq`. The client never supplies folder paths for a move.

## Vault API

Vault endpoints manage encrypted private records, workspace-scoped persistent grants, and password-protected exports.

### Who may read contents

A vault being unlocked is not enough to read it. Contents (a record's `payload`
and its attached files) are answered only to the browser that sent the vault's
password to this running server, with `POST /api/vault/unlock`, by making a
vault, or by importing into a new one. That answer sets a session cookie for
`/api/vault` that is `HttpOnly` and `SameSite=Strict`. It is good for that vault
only and ends when the vault is locked or Ori restarts. It is ignored on a
request that `Sec-Fetch-Site` says came from another site or another port.

It also ends once it has not been used for the idle time, 15 minutes unless the
person chose otherwise. Use is a read of contents or a change to that vault that
carries the cookie; status, the vault list and lists of names are not. The vault
itself stays open. `contents_ended: "idle"`, beside `contents_access` and in the
`details` of a refusal, says that this is why the password is needed again.

`GET`/`POST /api/settings/vault-idle` reads and saves the idle time for every
vault. Send `{"minutes": 30}` (1 to 1440) or `{"never": true}`; the answer is
`{"minutes": 30, "never": false, "default_minutes": 15}`. It holds at once, for
browsers that already sent a password too.

`contents_access` says what the calling browser may do. It is in the answers of
`/api/vault/status`, unlock and lock, and on each vault in `/api/vault/vaults`:

- `granted`: this browser may read contents.
- `password`: it has to send the vault's password first.
- `never`: Ori opens this vault itself and shows its contents to nobody.

A refused read or export is `403`, holds no contents, and is recorded in the
vault's audit log. A locked vault answers `423`.

```json
{
  "code": "vault_password_needed",
  "message": "Enter this vault's password in the Vaults page to see what is in it.",
  "details": {
    "record": { "id": "record-123", "vault_id": "vault-1", "type": "secret", "label": "Door code", "folder_path": "Home", "tags": ["home"] }
  }
}
```

For the vault Ori opens itself the code is `vault_contents_withheld`.
`actor_type` and `actor_id` in a request change nothing.

### New passwords

A password needs at least 12 characters where it is chosen: `vault_password` in
`POST /api/vault/vaults`, the new vault's in `POST /api/vault/import`
(`create_vault.vault_password`, or `create_vault_password` in a form; checked in
a preview too) and `bundle_password` in `POST /api/vault/export`. A shorter one
is `400` with the rule in words, and nothing is made. Characters are counted as
a person sees them, not as bytes, and space around the password does not count.
A password that already exists is not measured: an older vault with a short
password unlocks and exports, and an older file with one imports.

### Get Vault Status

Return the current vault status, secure-storage backend, lock state, and record count.

**Endpoint:** `GET /api/vault/status`

**Response:**
```json
{
  "available": true,
  "locked": false,
  "writable": true,
  "requires_passphrase": false,
  "message": "using passphrase-protected fallback secret store",
  "record_count": 3,
  "secret_store": {
    "backend": "passphrase_fallback",
    "available": true,
    "writable": true,
    "locked": false
  }
}
```

### Unlock Vault

Unlock a vault with its password, and give this browser the proof that lets it
read contents. Sending the password for a vault that is already open does the same.

**Endpoint:** `POST /api/vault/unlock`

**Request Body:**
```json
{
  "vault_password": "my-vault-password"
}
```

Five wrong passwords for a vault are answered at once. After that every try for
that vault waits before it is checked: 2 seconds, then 4, 8, 16, 32 and at most
60, whoever sends it. An export's `current_vault_password` counts as a try too.
The right password ends the count, and so does a restart of Ori. From the fifth
wrong password on, the answer says how long:

```json
{
  "error": "That is not this vault’s password. Too many wrong passwords for this vault: this try waited 2 seconds, and the next one waits 4 seconds.",
  "code": "vault_password_wait",
  "details": { "checked": true, "waited_seconds": 2, "wait_seconds": 4 }
}
```

Tries wait one after another. One that would have to wait more than a minute in
all is not checked: the answer is `429` with `Retry-After`, the same `code` and
`checked: false`. While a try waits, `password_wait_seconds` in the vault's
status says how long the last one still has to.

### Lock Vault

Clear the current in-memory vault unlock state.

**Endpoint:** `POST /api/vault/lock`

### List Vault Records

List saved vault entries. Results include decrypted metadata such as label and tags, but not the sensitive payload body.

**Endpoint:** `GET /api/vault/records`

**Optional Query Parameters:**
- `workspace_id` or `studio_id`: Restrict records to one workspace
- `type`: Restrict records to a single record type

**Response:**
```json
{
  "records": [
    {
      "id": "record-123",
      "type": "email_snippet",
      "workspace_id": "ws-finance",
      "label": "Tax Email",
      "tags": ["email", "private"],
      "source": "manual",
      "retention_policy": "keep_until_revoked",
      "created_at": "2026-03-24T10:30:00Z",
      "updated_at": "2026-03-24T10:30:00Z"
    }
  ],
  "count": 1
}
```

### Create Vault Record

Create a new encrypted vault entry. The answer describes it without its contents.

**Endpoint:** `POST /api/vault/records`

**Request Body:**
```json
{
  "type": "personal_note",
  "workspace_id": "ws-1",
  "label": "Passport",
  "tags": ["travel", "private"],
  "source": "manual",
  "retention_policy": "keep_until_revoked",
  "payload": {
    "number": "X1234567"
  }
}
```

### Get Vault Record

Fetch a single vault record, including the decrypted payload. It needs the proof
described under [Who may read contents](#who-may-read-contents).

**Endpoint:** `GET /api/vault/records/{id}`

An attached file (`GET /api/vault/records/{id}/attachments/{attachment_id}`)
needs it too. Pictures, PDF, plain text, audio and video open in the browser;
any other type is a download.

### Update Vault Record

Update encrypted record metadata and, optionally, the payload body. A payload
replaces the whole stored one. The answer describes the record without its
contents. Changing `type` to or from `email_account`, `mcp_oauth` or
`plugin_key`, which Ori uses itself, needs the proof.

**Endpoint:** `PATCH /api/vault/records/{id}`

**Request Body Example:**
```json
{
  "label": "Passport Updated",
  "tags": ["travel", "private"],
  "payload": {
    "number": "X7654321"
  }
}
```

### Delete Vault Record

Delete a saved vault record.

**Endpoint:** `DELETE /api/vault/records/{id}`

### List Persistent Grants

List workspace-scoped persistent grants.

**Endpoint:** `GET /api/vault/grants`

**Optional Query Parameters:**
- `workspace_id` or `studio_id`

### Create Persistent Grant

Grant a workspace agent or plugin persistent access to a vault capability.

**Endpoint:** `POST /api/vault/grants`

**Request Body:**
```json
{
  "workspace_id": "ws-finance",
  "actor_type": "agent",
  "actor_id": "finance-agent",
  "capability": "vault.email.read_saved",
  "record_type": "email_snippet"
}
```

### Delete Persistent Grant

Revoke a persistent grant by ID.

**Endpoint:** `DELETE /api/vault/grants/{id}`

### Export Vault

Create an encrypted export bundle. An export needs the proof described under
[Who may read contents](#who-may-read-contents), the vault's own password, a
password for the exported file, and explicit confirmation. The vault Ori opens
itself cannot be exported.

`vault_password`, which used to mean the exported file's password, is refused.

**Endpoint:** `POST /api/vault/export`

**Request Body:**
```json
{
  "workspace_id": "ws-finance",
  "current_vault_password": "my-vault-password",
  "bundle_password": "password-for-the-file",
  "confirm": true
}
```

**Response:**
```json
{
  "version": 1,
  "workspace_id": "ws-finance",
  "salt": "base64-salt",
  "nonce": "base64-nonce",
  "ciphertext": "base64-ciphertext",
  "exported_at": "2026-03-24T10:45:00Z",
  "record_count": 1,
  "grant_count": 1
}
```

## Chat API

### Send Message

Send a message to the Assistant or a session-pinned specialist and get a response.

**Endpoint:** `POST /api/chat`

**Request Body:**
```json
{
  "question": "What is 2 + 2?"
}
```

**Response:**
```json
{
  "response": "2 + 2 equals 4.",
  "toolCalls": [
    {
      "function": "math",
      "args": "{\"operation\": \"add\", \"a\": 2, \"b\": 2}",
      "result": "4"
    }
  ]
}
```

**Attachments:** `files` is a list of `{"name", "type", "size", "content"}`, with
`content` in base64 for a binary file and as plain text for a text file. The whole
body may be up to 56 MB; every other JSON endpoint reads up to 1 MB.

A picture (JPEG, PNG, GIF, WebP, and on a Mac HEIC or HEIF) of up to 10 MB and
50 megapixels reaches the model as an upright JPEG copy without metadata, at most
1,568 px on its long edge. The file itself is never sent. Agents on Claude, Gemini,
OpenAI and the Claude Code CLI take pictures, and so do Ollama and the Codex CLI with a
model that has vision. LM Studio and MLX do not.

**Not sent:** when the agent's model cannot take pictures, or a picture cannot be
read, nothing is stored and no model is asked. The answer is `422` (`413` for a body
over the limit) with a line to show:

```json
{
  "code": "validation_error",
  "message": "Not sent. This model cannot take pictures.",
  "details": { "not_sent": true }
}
```

**Special Commands:**

Send special commands for system information:

```json
{
  "question": "/agent"
}
```

Response includes agent status dashboard.

```json
{
  "question": "/tools"
}
```

Response includes available tools and functions.

## Updates API

### Check for Updates

Check if software updates are available.

**Endpoint:** `GET /api/updates/check`

**Response:**
```json
{
  "update_available": true,
  "current_version": "v0.0.2",
  "latest_version": "v0.0.3",
  "release_notes": "Bug fixes and performance improvements"
}
```

### List Available Releases

Get a list of all available releases.

**Endpoint:** `GET /api/updates/releases`

**Response:**
```json
{
  "releases": [
    {
      "version": "v0.0.3",
      "release_date": "2024-01-15",
      "notes": "Bug fixes and performance improvements"
    },
    {
      "version": "v0.0.2",
      "release_date": "2024-01-01",
      "notes": "Initial release"
    }
  ]
}
```

### Download Update

Download and install a software update.

**Endpoint:** `POST /api/updates/download`

**Request Body:**
```json
{
  "version": "v0.0.3"
}
```

**Response:**
```json
{
  "success": true,
  "message": "Update downloaded and installed successfully"
}
```

### Get Version Information

Get current version information.

**Endpoint:** `GET /api/updates/version`

**Response:**
```json
{
  "version": "v0.0.2",
  "build_time": "2024-01-01T12:00:00Z",
  "git_commit": "abc123def456"
}
```

## Blueprint Intake API

Blueprint Intake routes are workspace-scoped. `{intakeKey}` must name an intake
copied into the workspace's template provenance. A manifest selects no runtime
behavior: collection, parsing, consent, execution, validation, review, and
application are host-owned. File text, skill output, and labelled text/link
setup answers are untrusted input; only a reviewed proposal hash can authorize
record creation. Text and link setup answers never reach scaffolded files. A
URL setup answer that names this intake appears as a prefilled link but is not
fetched until consent.
Proposals may contain `ticket`, `memory`, `note`, and `calendar_event` items. Invalid memory entries remain visible as unusable. Calendar items remain visible but disabled when the workspace has no connected calendar with `create_event` mapped. Re-intake proposals classify items as `new`, `changed`, `unchanged`, or `no_longer_found`; changed records may require an explicit `conflict_resolution` of `keep_current` or `use_proposed`. Applying selected items returns an independent `created`, `updated`, `failed`, or `skipped` result for each item.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/workspaces/{workspaceID}/blueprint-intakes/pending` | List pending proposals for the Command-view review banner. |
| `GET` | `/workspaces/{workspaceID}/blueprint-intakes/{intakeKey}` | Read sources, consent, skill readiness, run progress, and the current proposal. |
| `POST` | `/workspaces/{workspaceID}/blueprint-intakes/{intakeKey}/sources/files` | Add one multipart file source. |
| `POST` | `/workspaces/{workspaceID}/blueprint-intakes/{intakeKey}/sources/links` | Fetch and snapshot one consented public HTTP(S) page. Body: `{"url":"https://…"}`. |
| `POST` | `/workspaces/{workspaceID}/blueprint-intakes/{intakeKey}/sources/folder` | Read supported immediate files from a consented native-picker selection. Body: `{"selection_token":"…"}`. |
| `POST` | `/workspaces/{workspaceID}/blueprint-intakes/{intakeKey}/consent` | Accept the host-authored provider disclosure. |
| `POST` | `/workspaces/{workspaceID}/blueprint-intakes/{intakeKey}/skill/trust` | Trust and enable the reviewed bundled skill, with an explicit `existing` or `bundled` choice on collision. |
| `POST` | `/workspaces/{workspaceID}/blueprint-intakes/{intakeKey}/run` | Start one tool-less entry-agent task per parsed source. |
| `POST` | `/workspaces/{workspaceID}/blueprint-intakes/{intakeKey}/run/cancel` | Cancel unfinished source runs while preserving returned results. |
| `GET` | `/workspaces/{workspaceID}/blueprint-intakes/{intakeKey}/proposal` | Read the current pending, applied, or skipped proposal. |
| `POST` | `/workspaces/{workspaceID}/blueprint-intakes/{intakeKey}/proposal/apply` | Apply selected reviewed items. Requires `proposal_hash` and an `items` array. |
| `POST` | `/workspaces/{workspaceID}/blueprint-intakes/{intakeKey}/proposal/skip` | Explicitly skip the reviewed proposal. Requires `proposal_hash`. |

## Saved Links API

Save to Ori and Saved on Home. Links are owner-scoped rows in Ori's own
database. Ori never requests a saved address to save, list, search or open it.
Two presses do. One is Fill in details, the two `details` routes below; Find
pictures on the board is the page calling the first of them, one save at a time.
The other is See what's there, or Read again, on a page of the person's own: the
two `read` routes under [Pages of yours](#pages-of-yours). Bringing in likes
from a file requests nothing: see [Likes from a file](#likes-from-a-file). The
owner comes from the server on every request (`401 owner_unavailable` when
it cannot be resolved); an item of another owner is `404 not_found`. Changes
need Ori's own `Origin` and `Content-Type: application/json`. Search is done by
the page, so no query reaches the server.

An item is `{ "id", "url", "host", "openable", "readable", "title", "note",
"mark", "liked_at"?, "pinned", "picture", "revision", "created_at",
"collections": [{ "id", "name" }] }`. `mark` is how the save is the person's:
`made`, for what they kept from a page of theirs, `liked`, for what they kept
from a file of their likes, or `saved`, for every other. Saving an address again
never changes its mark, and no route sets one on a save that exists. `liked_at`
is when they liked it, and is left out for every other save and for a like whose
file gave no time that can be believed. `created_at` is when it was kept, for a
like too. `host` is the ASCII host a browser would contact. `openable` is false, and
`host` empty, when the stored address no longer passes the address check.
`readable` is false when a `details` read of it would be refused. `picture` is
the version of its kept picture, or `""` when it has none; no list carries the
picture itself. `pinned` is false, and `picture` empty, on every
new item, however it was made. A pin does not change the order of `items`: the
page puts pinned saves first when it shows Saved.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/saved-links` | `{ "items": [...], "places": [...], "pages": [...] }`, each newest first and read at one moment. |
| `POST` | `/api/saved-links` | Body `{ "url", "title"?, "note"?, "collection"? }`. `201` with `created: true`; or `200` with `created: false` and the existing item, unchanged, when the identical address is already saved. An unsafe or credential-bearing address is `422 unsafe_address`. Text over a limit is `400 invalid`, never shortened: address 8,000 bytes, title 200 characters, note 4,000, collection 60. |
| `PATCH` | `/api/saved-links/{id}` | Body `{ "title", "note", "revision" }`. `409 changed` with the current `item` when the revision is stale. |
| `DELETE` | `/api/saved-links/{id}` | `204`. Removes only that item. A place it was on stays, without it. |
| `PUT` | `/api/saved-links/{id}/pin` | Body `{ "on" }`. Pins the item or takes the pin off, and leaves the revision. Harmless twice. |
| `POST` | `/api/saved-links/{id}/collections` | Body `{ "name" }`. Reuses a collection of that name, ignoring letter case. Harmless twice. |
| `DELETE` | `/api/saved-links/{id}/collections/{collectionID}` | Takes the item out of one collection. A collection goes with its last link or place. |
| `GET` | `/api/saved-links/{id}/open` | Checks the stored address again, then `303` to exactly that address with no referrer; `422` and no redirect when it is unsafe. |
| `GET` | `/api/saved-links/{id}/picture` | The kept picture, a JPEG, with `no-store`. `404 not_found` when there is none. |
| `PUT` | `/api/saved-links/{id}/picture` | Body `{ "data", "expected" }`: the picture in base64, and the `picture` version the person saw. Requests nothing. Stores Ori's own small copy of it, never the bytes sent, and leaves the revision. Harmless twice. `409 changed` with the current `item` when it has another picture now. `400 invalid` when it is not a JPEG, PNG, GIF or WebP that Ori can use. |
| `DELETE` | `/api/saved-links/{id}/picture` | Takes the picture off and deletes the copy. Leaves the revision. Harmless twice. |
| `POST` | `/api/saved-links/{id}/details` | No body, or `{ "picture": true }` to ask for the page's picture too. Reads that link once and writes nothing. |
| `POST` | `/api/saved-links/details` | Body `{ "url" }`: the same read for a link that is not saved yet. |

A `details` read sends one request and follows at most three redirects, with no
cookies and no retry, and stops at the end of the page's head. It answers `200`
with `{ "host", "title", "address"?, "problem"? }`. `host` is the site that
answered. `address` is given only when a link led to another Google Maps
address, exactly as it arrived. `problem` says why there is no title:
`sign_in`, `no_title`, `refused`, `timeout`, `unreachable`, `too_far` when there
were more redirects than that, or `blocked` when one led to an address Ori does
not contact. `host` is then the site that failed. Nothing is requested for
`422 unsafe_address`, nor for `422 unreadable_address`, an address Saved keeps
but the reader refuses, such as one over 2,000 bytes.

With `"picture": true` the answer also has `picture`, when the page itself was
read: `{ "host", "data" }`, a JPEG of at most 480 pixels on its long side and
128 KiB, in base64, and the site it came from; `{ "host", "same": true }` when
the save has it already; or `{ "problem" }`. It is the first picture the page's
head names, Open Graph before a Twitter card. Its address passes the same check
as any other, and is fetched once, with no cookies, no referrer and no retry,
over at most three redirects, up to 5 MiB. Read and fetch together end within 12
seconds. A picture's `problem` is `none`, `blocked`, `too_large`, `unusable`,
`timeout`, `refused` or `unreachable`, and never costs the title. Nothing is
stored, and the picture's address is neither returned nor logged.

### Pages of yours

A public page the owner hands over as theirs, and what was posted there. The
owner, origin and reset rules above apply.

A page is `{ "id", "url", "host", "read_at" }`. `read_at` is when Ori made the
read the owner last kept something from. A missing page is `404 page_not_found`.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `POST` | `/api/saved-pages/read` | Body `{ "url" }`. Reads that page once and, when it names a feed, that feed once. Writes nothing. |
| `POST` | `/api/saved-pages/{id}/read` | No body. The same read of a listed page, whose stored address is checked again. Writes nothing. |
| `POST` | `/api/saved-pages` | Keep. Body `{ "url", "read_at", "entries": [{ "url", "title" }] }`, 1 to 100 entries. Requests nothing. Makes a save marked `made` of every entry not in Saved yet, in that order, leaves those that are as they were, and lists the page: all of it or nothing. `200` with `{ "items", "places", "pages", "made" }`. `409 limit` with the `room` left when it would not fit, `409 page_limit` at 200 pages. Harmless twice. |
| `DELETE` | `/api/saved-pages/{id}` | Forget. `204`. The saves kept from the page stay. |

A read answers `200` with `{ "host", "title"?, "problem"?, "read_at", "feed"? }`.
The page is read as `details` reads one, to the end of its head and at most 2
MiB, and `problem` has the same values, with `no_feed` for a page that names no
feed. Nothing is taken from a page's body, so a site that names its feed only
there gives `no_feed`; YouTube's channel pages do. When the address given is
itself a feed, that is the list and nothing more is requested.

`feed` is `{ "host", "problem", "entries": [{ "url", "host", "title", "date",
"saved" }], "unusable", "more" }`. It is the first RSS or Atom feed the head
names, leaving out one for comments. Its address passes the same check as any
other, and is fetched once, with no cookies, no referrer and no retry, up to 4
MiB. A press asks for no address twice, follows at most three redirects for each
of the two, and ends within 12 seconds. Entries keep the feed's order. `date` is
the calendar day the feed wrote, or `""`. `saved` says that the identical
address is in Saved. `unusable` counts entries without a link Ori would keep, and
`more` says that there are more than 100 not in Saved, or more than Ori reads. A
feed's `problem` is `refused`, `timeout`, `unreachable`, `blocked`, `too_far`,
`too_large`, `unreadable` or `empty`. Nothing is stored, and the feed's address
is neither returned nor logged.

### Likes from a file

The export Instagram gives a person of their own information, as a ZIP. Ori's
page opens it in the browser and reads one entry of it,
`your_instagram_activity/likes/liked_posts.json`. The file, its captions and
hashtags, and the accounts that were not ticked never reach the server, and
nothing records that a file was read. The owner, origin and reset rules above
apply.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `POST` | `/api/saved-likes` | Keep. Body `{ "likes": [{ "url", "title", "liked_at"? }] }`, 1 to 5,000 likes. Requests nothing. Makes a save marked `liked` of every one not in Saved yet, in that order, and leaves those that are as they were, mark included: all of it or nothing. A `liked_at` in the future is not kept, and the like is. `200` with `{ "items", "places", "pages", "made" }`. `409 limit` with the `room` left when it would not fit. Harmless twice. |

### Saved places

My Places, inside Saved. A place is something the owner named, joined to their
own saved links. The owner, origin and reset rules above apply. A missing place
is `404 place_not_found`. No route here reads a link or looks anything up; Fill
in details on a card uses the saved link's own `details` route.

A place is `{ "id", "name", "area", "note", "want_to_go", "visited",
"favorite", "revision", "created_at", "destination", "posts", "collections" }`.
`destination` is the id of the saved link that leads there, or `""`; `posts` are
the ids of its other links. A link is the destination of at most one place, and
is then on no other place; a post can be on several. A link is given as
`{ "url" }`, reusing an item already in Saved unchanged, or as `{ "link_id" }`.

When a change would put a destination on a second place, the answer is `409
taken` with the `place` that has it, and nothing is written. Changes answer
`{ "place", "links" }`, with every link the place names.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `POST` | `/api/saved-places` | Body `{ "id", "name", "area"?, "note"?, "collection"?, "destination"?, "post"? }`. The page makes `id`, a UUID, because two places may share a name and area. `201` with `created: true`, or `200` with the unchanged place when that `id` was already used. |
| `PATCH` | `/api/saved-places/{id}` | Body `{ "name", "area", "note", "revision" }`. `409 changed` with the current `place` when the revision is stale. |
| `DELETE` | `/api/saved-places/{id}` | `204`. Its links stay in Saved. |
| `PUT` | `/api/saved-places/{id}/marks/{mark}` | Body `{ "on" }`. `mark` is `want_to_go`, `visited` or `favorite`. Sets that mark only and leaves the revision. |
| `PUT` | `/api/saved-places/{id}/destination` | Body is a link and `expected`, the destination id the person saw. `409 changed` when it is another one now. The replaced link stays in Saved. |
| `POST` | `/api/saved-places/{id}/links` | Body is a link. Adds it as a post. Harmless twice. |
| `DELETE` | `/api/saved-places/{id}/links/{linkID}` | Takes a link off the place, whichever it is. It stays in Saved. Harmless twice. |
| `POST` | `/api/saved-places/{id}/collections` | Body `{ "name" }`, as for a link. |
| `DELETE` | `/api/saved-places/{id}/collections/{collectionID}` | Takes the place out of one collection. |
| `POST` | `/api/saved-places/{id}/join` | Body `{ "name", "area", "note", "revision", "keep_destination", "other", "other_revision", "other_destination", "destination" }`. The `keep_` and `other_` destinations are the ones shown on each place, and `destination` is the one to keep. Makes `other` part of this place, with the text as confirmed and the links, collections and marks of both. `409 changed` when either text or either destination is not what was shown. |
| `GET` | `/api/saved-places/{id}/search` | `303` to a Google Maps search for the name and area only, with no referrer. Stores nothing. |
| `GET` | `/api/saved-places/{id}/directions` | `303` to Google Maps directions with the name and area only as the destination, no origin and no referrer. `409` for a place that has no destination. Stores nothing. |
| `POST` | `/api/saved-places/import/review` | Body `{ "lists": [name], "rows": [{ "url", "title", "note", "lists": [position] }] }`. Says what each row would do, as `rows` in the same order, with the `items` and `places` that was worked out from and the room left, `places_left` and `links_left`. Writes nothing. |
| `POST` | `/api/saved-places/import` | The same body with only the rows to save, and `id`, a UUID the page makes. Each row adds `expect`, the outcome the review gave it, and for a question `same` (a place id) or `another: true`. Saves every row or none and answers `{ "items", "places" }`. `409 changed` when a row would now do something else. Harmless twice. |

The import routes take lists the page has read from a Google Takeout file. The
file itself is never sent. They accept a body of up to 16 MiB, 500 lists and
5,000 rows. An outcome's `do` is `new` (a place), `place` (add the lists to the
one with this destination), `ask` (it may be one of `offers`), `link` (not a
Google Maps link, so a link in Saved), `done` (all there already) or `out`
(left out, with the reason in `why`).

## Examples

### Complete Workflow Example

Here's a complete example of creating an agent and chatting with it:

```bash
# 1. Create a new agent
curl -X POST -H "Content-Type: application/json" \
  -d '{"name": "my-test-agent"}' \
  http://localhost:8765/api/agents

# 2. Switch to the new agent
curl -X PUT http://localhost:8765/api/agents?name=my-test-agent

# 3. Chat with the agent
curl -X POST -H "Content-Type: application/json" \
  -d '{"question": "What is 10 + 15?"}' \
  http://localhost:8765/api/chat
```

### JavaScript Client Example

```javascript
class OriAgentClient {
  constructor(baseUrl = 'http://localhost:8765/api') {
    this.baseUrl = baseUrl;
  }

  async createAgent(name) {
    const response = await fetch(`${this.baseUrl}/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name })
    });
    return response.json();
  }

  async chat(question) {
    const response = await fetch(`${this.baseUrl}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question })
    });
    return response.json();
  }

  async getAgentStatus() {
    return this.chat('/agent');
  }

  async getAvailableTools() {
    return this.chat('/tools');
  }
}

// Usage
const client = new OriAgentClient();

// Create and use agent
await client.createAgent('my-agent');
const response = await client.chat('Hello, how can you help me?');
console.log(response.response);
```

### Python Client Example

```python
import requests
import json

class OriAgentClient:
    def __init__(self, base_url='http://localhost:8765/api'):
        self.base_url = base_url

    def create_agent(self, name):
        response = requests.post(
            f'{self.base_url}/agents',
            json={'name': name}
        )
        return response.json()

    def chat(self, question):
        response = requests.post(
            f'{self.base_url}/chat',
            json={'question': question}
        )
        return response.json()

    def get_agent_status(self):
        return self.chat('/agent')

    def get_available_tools(self):
        return self.chat('/tools')

# Usage
client = OriAgentClient()

# Create agent and chat
client.create_agent('python-agent')
response = client.chat('What tools do you have available?')
print(response['response'])
```

## Error Handling

When working with the API, always check for errors:

```javascript
async function safeApiCall(apiFunction) {
  try {
    const response = await apiFunction();
    if (!response.success) {
      console.error('API Error:', response.error);
      return null;
    }
    return response.data || response;
  } catch (error) {
    console.error('Network Error:', error);
    return null;
  }
}

// Usage
const result = await safeApiCall(() => client.chat('Hello'));
if (result) {
  console.log(result.response);
}
```

## Project Templates

Project templates are folder skeletons that can be instantiated into a new workspace as its **project** (recorded as the workspace's `project_path`, a path relative to the workspace folder). The mechanism is domain-blind: the server copies bytes and substitutes `{{name}}` and `{{date}}` in file/folder **names only** — all domain specificity lives in the template's contents. See [Project Templates](../features/project-templates.md) for authoring details.

**List the template library:**

```http
GET /api/project-templates
```

```json
{
  "templates": [
    {
      "id": "research-project", "name": "Research Project", "description": "Synthesis docs...",
      "icon": "📚", "behavior_profile": "research", "builtin": true, "has_skeleton": false,
      "tags": ["research"],
      "starter_tasks": [{ "description": "Build the synthesis doc", "details": "..." }],
      "tools": { "skills": [], "mcp_servers": [], "plugins": [] }
    },
    {
      "id": "reaper-song", "name": "Reaper Song", "description": "A minimal REAPER project...",
      "icon": "🎵", "behavior_profile": "general", "builtin": true, "has_skeleton": true,
      "project_entry": {
        "relative_path": "{{name}}.rpp",
        "open_after_create_default": true
      }
    }
  ],
  "templates_root": "/path/to/templates"
}
```

The library directory is configurable via the `templates_root` setting (then the `ORI_TEMPLATES_DIR` environment variable, then `<data dir>/templates`). Every immediate subfolder is a template. The optional `template.json` carries declarative metadata: `name`, `description`, `tags`, `icon`, `behavior_profile` (`general` | `research` | `software_project`), `starter_tasks` (each task may set `setup: true`; at most one per template — it auto-starts on the workspace's first open), `tools`, `agents`, `project_entry`, `builtin`, and `builtin_version`. `project_entry.relative_path` must be a portable path to a regular scaffold file and may use only `{{name}}` and `{{date}}`; `open_after_create_default` controls the initial Create Workspace checkbox state. Invalid hand-authored entry metadata is warned and omitted from normalized output. A legacy `onboarding` block from the removed intake engine is ignored, surfaced as a load-time warning, and stripped on the next authoring save. `has_skeleton` is derived (false ⇒ a metadata-only template that scaffolds no project folder). Built-ins (`builtin: true`) are read-only.

**Create a workspace with a project** — `POST /api/workspaces` accepts three additional optional fields:

```json
{
  "name": "Song X",
  "description": "...",
  "template_id": "reaper-song",        // library template, or:
  "template_path": "/any/folder",      // arbitrary folder as template (mutually exclusive with template_id)
  "project_name": "Midnight"           // optional; defaults to the workspace name
}
```

The project folder is created inside the workspace folder as a sibling of `files/` and `notes/`, and `project_path` is persisted in `workspace.json` (its canonical store). A verified entry is resolved with the same filename tokens and stored as the portable relative value `shared_data.project_entry_path` in that same canonical workspace record. Instantiation failures are **non-fatal**: the workspace is still created and the response carries a `project_warning` string. An entry-only verification or persistence failure also returns `project_warning` but keeps the successfully scaffolded project. The field is absent when there is no warning. Group workspaces reject template fields with `400`. A `project.created` event is published on success.

**Chat tools** — workspace chats expose `workspace_project_templates` (list) and `workspace_create_project` (`template_id`, optional `name`), which instantiate into the *current* workspace through the same engine. The create tool refuses when the workspace is a group or already has a project.

**Add a project to an existing workspace:**

```http
POST /api/workspaces/:id/project
{ "template_id": "reaper-song", "project_name": "Midnight" }   // or "template_path"
```

Responds `201` with `project_path` and the refreshed workspace; when entry-only verification fails, the successful response also includes `project_warning`. Returns `409` when the workspace already has a project and `400` for groups/invalid templates. The created project is also registered as the workspace's primary linked directory. This endpoint records entry metadata but never launches an application.

**Open the persisted project entry in the system default application:**

```http
POST /api/workspaces/:id/project/open
```

The request must come from a direct IPv4 or IPv6 loopback peer and must have no request body or caller-supplied path. Forwarded headers cannot turn a remote request into a local one; a loopback proxy that explicitly identifies a remote client is rejected. The server reads only canonical `project_path` and `shared_data.project_entry_path`, resolves the workspace folder through workspace storage, and immediately revalidates relative paths, containment, regular-file type, and symlink boundaries before invoking the operating-system file opener.

A successful request returns `200` with an acceptance message. Acceptance means the OS open request was issued; it does not prove the target application finished loading or that its automation/control interface is ready. Common errors are `400` for a body or unsafe/malformed persisted metadata, `403` for a non-local peer, `404` for missing workspace/project/entry data or file, `405` for another method, `503` when folder/opening support is unavailable, and `500` when the operating-system opener fails. Errors never mutate or delete the workspace.

**Template setup task (first-open auto-start):**

```http
POST /api/workspaces/:id/template-setup/start
```

Called by the workspace detail page on load. Finds the seeded starter task marked `setup: true` that has not yet auto-started, stamps a once-only consumed marker in the task's context (`template_setup_autostart_consumed_at`), and starts it through the same path as a manual task start. Responds `{ "success": true, "started": true, "task_id": "..." }` on the first open, and `{ "started": false, "reason": "already_consumed" | "no_setup_task" | "unassigned" | "start_failed" | ... }` otherwise — idempotent by design, so reloads and concurrent tabs never re-run setup. An unassigned setup task (created with `create_template_agents: false`) is left unconsumed until an agent joins and the claim sweep assigns it.

**Managing the library:**

```http
POST   /api/project-templates                 { "name": "Display Name" }   // create a blank (metadata-only) template
POST   /api/project-templates/import          { "path": "/any/folder", "name": "Display Name" }
POST   /api/project-templates/:id/duplicate   { "name": "..." }   // editable copy (a built-in's copy is never builtin)
PUT    /api/project-templates/:id             { "name", "description", "tags", "icon", "behavior_profile", "starter_tasks", "project_entry" }
DELETE /api/project-templates/:id             → { "success": true, "trashed": true|false }
POST   /api/project-templates/reveal          { "id": "..." }   // empty id opens the library root (local-first)
```

Mutating a built-in template (`PUT`/`DELETE`, file edits, tools/agents) is rejected with `403` — duplicate it first. For `project_entry`, omission preserves the current value, an object validates/replaces it, and `null` clears it; invalid values return `400`. The same `template.json` config (`behavior_profile`, `starter_tasks`, `tools`, `agents`, `project_entry`) is also editable via the `/templates` page; see [Project Templates](../features/project-templates.md).

Import copies the folder **verbatim** (no token substitution — `{{name}}` in file names is preserved for instantiation time; symlinks skipped). Delete prefers the system Trash; deleted starter templates are re-materialized on the next server start. Metadata updates preserve unknown `template.json` fields.

**Settings:** `GET`/`POST /api/settings/templates-root` mirrors the workspace/vault root endpoints (`templates_root`, `effective_templates_root`, `default_templates_root`, `source`). Changing the root materializes the library (including absent starters) in the new location.

## Tags API

Tags form one normalized vocabulary (trimmed, lowercased, ≤64 chars, ≤20 per entity) shared by **workspaces**, **chat sessions**, **notes**, **tasks**, and **project template manifests**. Workspaces, notes, and tasks accept a `tags` array on their create/update endpoints; sessions keep their dedicated `PUT /api/sessions/:id/tags`. Workspace tags live canonically in `workspace.json`, note tags are mirrored into the note file's YAML frontmatter (`tags:` list, Obsidian-compatible), and task tags appear in the task markdown metadata (`tags=` key).

**List tags:**

```http
GET /api/tags                  // sessions-only (legacy shape, unchanged)
GET /api/tags?scope=all        // unified pool across all sources
```

```json
{
  "tags": [
    {
      "name": "music",
      "counts": { "workspaces": 2, "sessions": 1, "notes": 3, "tasks": 1, "templates": 1 },
      "total": 8
    }
  ]
}
```

The unified pool is computed on request (no caches to refresh), counts each entity once per tag, and is sorted by `total` descending, then name. It powers the shared tag-input suggestions and the Settings → Tags management table.

**Usage preview** (for confirmation dialogs):

```http
GET /api/tags/usage?tag=music
```

```json
{ "tag": "music", "counts": { "...": 0 }, "total": 8, "templates": ["Reaper Song"] }
```

`templates` lists the display names of library templates whose manifest declares the tag.

**Rename a tag globally:**

```http
POST /api/tags/rename
{ "from": "musci", "to": "music" }
```

```json
{ "success": true, "from": "musci", "to": "music", "renamed": { "workspaces": 1, "sessions": 2, "notes": 1, "tasks": 0 } }
```

Renaming applies to workspaces, sessions, notes, and tasks — including their synced files (`workspace.json`, note frontmatter, task markdown). Renaming onto an existing tag **merges** (per-entity dedupe). Template manifests are **read-only**: they are never modified, so new workspaces created from a declaring template reintroduce the original tag.

**Delete a tag globally:**

```http
POST /api/tags/delete
{ "tag": "obsolete" }
```

```json
{ "success": true, "tag": "obsolete", "removed": { "workspaces": 1, "sessions": 0, "notes": 2, "tasks": 1 } }
```

Both mutations return per-source affected counts; an unknown tag is a no-op `200` with zero counts. `400` for missing fields, an over-long `to`, or `from == to`.

## Tickets API

A ticket is work a workspace owns. Its routes name the owning workspace in the path.

### Create a ticket

`POST /api/workspaces/{id}/tickets`

| Field | Meaning |
| --- | --- |
| `state` | Required. `backlog` or `ready`. |
| `title` | Required. One line. |
| `description`, `due_date`, `tags`, `priority`, `reference_url` | Optional. |
| `source`, `source_id` | Optional provenance. `source` defaults to `manual`. |
| `assignee` | Optional agent in this workspace. Refused on `backlog`. |
| `start` | Optional. Starts one run once the ticket exists. Needs `ready` and an `assignee`. |
| `idempotency_key` | Optional. A repeated request returns the same ticket. |

The rules Give work follows:

- With nobody chosen, send `backlog`.
- With an agent, send `ready`. The ticket waits: naming an agent does not start it.
- With `start`, the ticket is created `ready` and one run begins.

Responses:

- `201` with the ticket, or `200` with the existing ticket when `idempotency_key` repeats. A repeat
  whose ticket has moved on still returns it. The same key with a different title is `409`.
- With `start`, the ticket carries `start: { "started": bool, "error": "..." }`. A refused start is
  not a failed create: the ticket stays `ready`, `error` says why, and repeating the request with the
  same key tries again without creating a second ticket or a second run. The run begins
  asynchronously, so `state` can still read `ready` in a response where `started` is true.
- `400` with `details.field` for what the rules forbid: `assignee` for a start with nobody or an
  agent outside the workspace, `state` for an assignee or a start on `backlog`.

### Counts

`GET /api/workspaces/{id}/tickets` returns `counts`, the workspace's own tickets by state, ignoring
filters, `limit` and roll-up: `{ "backlog", "ready", "in_progress", "review", "done", "cancelled" }`.
`GET /api/orchestration/workspace?id={id}` and the workspace lists carry the same object as
`ticket_counts`. The product's count line reads Review, In Progress and Ready from it.

The tickets response and `GET /api/workspaces/{id}/mission` also carry `waiting_suggestions`: how many
of the workspace's own Backlog tickets a goal run suggested (`source` is `goal_suggestion`). Filters do
not change it either. The Goal card shows it.

Both also carry `answers_to_plan`: how many of the workspace's own answered questions no goal run has
been given yet, `0` while a question is open or without a goal. The tickets response adds
`goal_run_in_flight`. The page says "The manager can plan the next step" from the two. In `mission_runs`,
a run's `answers` lists what it was given: `ticket_id`, `question`, `answer` and `own_words`. The event
`goal.run_changed` says a run started or ended (`running`), whoever started it.

### Start this

`POST /api/workspaces/{id}/tickets/{ticketID}/start` with `{ "assignee": "<agent>" }`.

Moves a `backlog` ticket to `ready` through the recorded transition, names the agent, and starts
one run. `assignee` may be empty when the ticket already has someone.

- `200` with the ticket and `start: { "started": bool, "error": "..." }`, as for create. A repeat
  within 30 seconds answers `started` without starting again, because the run begins asynchronously.
- `400` with `details.field`: `assignee` when nobody is named (the client asks who), or an agent
  outside the workspace; `state` for a ticket past `ready`.

### Where a ticket came from

The ticket carries `source` and `source_id`. Two sources link to other records:

- `followup`: made from a follow-up; `source_id` is the follow-up's ID.
- `note_item`: made from an open line in a project's notes; `source_id` is the line's ID. When that
  line is later ticked, marked DONE or removed, the ticket keeps its state and carries
  `source_note` saying so. Ori never edits the note.

A ticket a goal run suggested (`source` is `goal_suggestion`) carries the run's reason as
`suggestion: { "why", "evidence", "first_step", "details_edited" }`; a part the run left empty is
absent. `description` still holds the same reason as Markdown. `details_edited` is true once a person
has changed that text: show `description` then, not the parts. A suggested ticket stored without a
reason has no `suggestion`.

### Follow-ups and tickets

- `POST /api/personal-hq/followups/ticket` with `{ "id", "workspace_id" }` makes a `backlog` ticket
  from a follow-up and links it. `workspace_id` defaults to the follow-up's own workspace; for one
  held in Personal HQ it is required, and leaving it out is `400` with `details.field:
  workspace_id`. A workspace that does not exist, is not active or is someone else's is `404`.
  `201` with `{ followup, ticket, created: true }`; a repeat is `200` with the same ticket and
  `created: false`.
- `GET /api/personal-hq/followups/item?id=` returns one follow-up.
- Follow-up lists carry `related_ticket: { id, workspace_id, display_number, state, state_label,
  href }` with the ticket's current state, and `href` to open the follow-up. Closing either side
  leaves the other open.

### A workspace's follow-ups

`GET /api/workspaces/{id}/followups` returns `{ followups: [...] }`, the open follow-ups that
workspace owns, for its follow-ups panel. Each row is the follow-up as above plus a read-time
`presentation` that names where it came from. Nothing in it is stored, and `detail` is returned as
stored.

```json
{ "source_label": "Studio", "source_name": "Album Release", "link": "obsidian://open?vault=Studio&file=..." }
```

| `source.type` | `source_label` | `source_name` | `link` |
| --- | --- | --- | --- |
| `note_item` | The connected notes folder's name, or `Notes` when it cannot be read | The note's file name without `.md`/`.markdown` | The note's link, only when it starts with `obsidian://open?` |
| `email_thread` | `Email Ops` | The counterparty | Empty |
| `journal` | `Journal` | Empty | Empty |
| `manual` and anything else | Empty | Empty | Empty |

`GET /api/personal-hq/followups` and the Home projection do not carry `presentation`.

### Retired

`DELETE /api/orchestration/tasks/bulk` and `POST /api/workspaces/{id}/tasks/{taskID}/execute` had
no remaining caller and were removed.
Any other method or path under `/api/workspaces/{id}/tasks` that is not listed here is `404`.

## Anchored Workspaces

`POST /api/workspaces` accepts `anchor_path` for an explicitly selected existing
folder. Omitting it retains ordinary managed creation. Advanced Import Folder is
a separate operation; it is not an anchor. Normal staffing/review requirements
still apply.

```json
{ "name": "Client", "anchor_path": "/Users/example/Documents/Client" }
```

Creation returns the ordinary `folder` response with derived `shape: "anchored"`.
All workspace list/detail responses expose `shape` as `managed`, `anchored` or
`imported`. The portable identity is
`shared_data.anchor_directory_reference_id`, also recorded as
`shared_data.primary_directory_id`; the path belongs to that directory reference.
No existing workspace is converted automatically.

`GET /api/workspaces/anchor/check?path=<URL-encoded path>` is observational. On
success it returns `success`, `normalized_path`, and optionally a
`related_workspace` (`workspace_id`, `name`, `slug`) for the closest parent
anchor. Nested anchors are allowed; this hint offers an alternative, not a grant
or a refusal. `~` is expanded server-side. Symlink paths are refused.

Specific anchor errors have an `error` sentence and `code`; ownership conflicts
also carry `duplicate: { workspace_id, name, slug? }` for Open it.

| Code | HTTP | Meaning |
| --- | --- | --- |
| `anchor_invalid_path` | 400 | Empty or unresolvable path |
| `anchor_not_directory` | 400 | Missing, inaccessible or non-directory path |
| `anchor_symlink` | 400 | The selected path differs from its resolved real path |
| `anchor_inside_workspace_root` | 400 | Inside the Workspace Directory |
| `anchor_incompatible_options` | 400 | Group, custom sidecar location or project-connection combination |
| `anchor_contains_workspace` | 409 | Contains `workspace.json`; use Import Folder |
| `anchor_already_owned` | 409 | Exact folder is already owned by another workspace |
| `anchor_changed` | 409 | Relink's expected reference/path is stale |
| `anchor_sidecar_failed` | 409 | Sidecar creation failed; creation is rolled back |
| `anchor_unavailable` | 503 (500 for a failed sidecar lookup) | Required storage/ownership checks are unavailable |

`GET /api/workspaces/{id}` adds local, non-persisted presentation:

```json
{
  "shape": "anchored",
  "anchor": {
    "directory_reference_id": "folder-id",
    "path": "/Users/example/Documents/Client",
    "missing": false
  },
  "sidecar_path": "/Users/example/Ori Workspaces/client",
  "home_directory": "/Users/example"
}
```

The anchor entry in `directory_references` also has `missing`. Lightweight lists
have `shape`, not existence probes. Display shortening must never change paths
submitted to the server.

`PUT /api/workspaces/{id}/anchor` relinks an already anchored workspace:

```json
{
  "directory_reference_id": "folder-id",
  "expected_path": "/Users/example/Documents/Client",
  "path": "/Users/example/Projects/Client"
}
```

It reuses creation's path/ownership validation, rejects stale state, and returns
the updated workspace detail. Default access retains its ID, tools and disabled
or removed state; unrelated user grants are unchanged. Generic directory PUT
cannot change an anchor path.

See [Anchored folder architecture](../architecture/anchored-folder-workspace.md)
for the single-binding rule, sidecar-only deletion/backup and no-migration policy.

## Workspace Updates

Quiet saved lead messages are independent of ticket
attention and library proposals. All three routes are trusted-current-owner scoped
and return `Cache-Control: no-store`; callers cannot supply another owner.

- **`GET /api/workspaces/{workspaceID}/updates`** accepts no query parameters.
  Returns `workspace_id`, canonical `folder_slug`, `name`, `observed_at`, and
  independent `welcome` / `review` objects. It neither delivers nor marks a message
  seen, and never starts setup, scanning, inference or file moves.
- **`GET /api/workspace-updates?after=<workspaceID>&limit=100`** returns
  `{items, has_more, next_after?}`. `limit` is 1–100 (default 100); `after` is an
  opaque workspace-ID keyset cursor, not an acknowledgement or delivery receipt.
  Only these two singular query fields are accepted. Continue explicitly while
  `has_more` is true; an empty raced page can still have a continuation. No page
  implies all workspaces are clear unless coverage is complete.
- **`POST /api/workspaces/{workspaceID}/updates/seen`** takes closed JSON, at most
  1 KiB, with the exact delivered identity:

  ```json
  { "session_id": "saved-session-id", "message_id": "saved-message-id", "revision": 1 }
  ```

  Only revision 1 (introduction) or 2 (eligible later assessment) is valid. An
  idempotent/monotonic server-time acknowledgement applies only to that current
  saved message and returns the current summary. It never acknowledges later
  messages or files. No query parameters, client timestamp, owner or seen cursor.
  Clients send this only after actual qualified transcript exposure, not a GET,
  page entry, hidden hydration or preview.

`welcome.state` is `ready`, `not_applicable` or `unavailable`. Ready data includes
safe lead/session identity, `unread_count`, and delivered `messages` with exact
message ID/revision and delivery/seen times. These are host welcomes, not all chat
replies. The compatibility field `review.state` is `not_applicable`.
Saved reviews are no longer part of workspace updates.
Unknown is not zero; retained last-known observations cannot authorize navigation.

Responses: `200` success; `400` malformed/unsupported fields or invalid exact
identity; `404` missing/foreign/inactive workspace (`updates_not_found`); `405`
wrong method; `409` changed/stale saved identity (`update_changed`); `503` service,
owner or canonical scope cannot be verified (`updates_unavailable`). Partial
source failures can instead return `200` with that source `unavailable`.

The existing `POST /api/workspaces/{workspaceID}/lead-conversation/open` remains
the guarded quiet on-entry fallback for eligible legacy workspaces; it is not an
updates GET or a seen acknowledgement. Historical messages are not unread-backfilled.
See [Workspace updates architecture](../architecture/workspace-updates.md).

## Workspace Groups

A **group** is a workspace whose `kind` is `"group"`. Groups are full workspaces that can additionally contain member workspaces (physical folder nesting under `sub-workspaces/`). They support everything a concrete workspace supports — chat sessions, notes, tasks, agents, MCP/skill bindings, settings, and `project_path` — with one structural rule: **only groups can be parents** (`parent_id` must reference a group).

**Creating a group:**

```http
POST /api/workspaces
Content-Type: application/json

{
  "name": "Client Work",
  "kind": "group",
  "description": "Shared client initiative",
  "group_roster": true,
  "create_template_agents": true,
  "template_agent_review": {
    "version": 1,
    "plan_revision": "<revision returned by template-agent-plan>",
    "expectations": [
      { "index": 0, "name": "Client Work Manager", "action": "create" }
    ]
  }
}
```

Ordinary **Create Group** uses **Details → Group Roster → Review**. It first requests `POST /api/workspaces/template-agent-plan` with `{"group_roster":true,"group_name":"Client Work"}`, then presents the required, editable `"<Group Name> Manager"` entry agent (type `general`, role `orchestrator`) and optional saved teammates. No agent is created while the roster is edited. The final Create request supplies `group_roster: true`, `create_template_agents: true`, the plan revision/expectations, any `template_agent_overrides`, and selected `existing_agent_names`.

Ordinary wizard-created Groups require that reviewed roster. The server rejects a missing roster, `create_template_agents: false`, missing/stale review, project `team_intent`/`role_staffing`, or project template before creating anything. It then atomically creates or reuses exactly the reviewed definitions; an existing matching manager is an explicit reviewed reuse, not a collision-suffixed automatic agent. `create_template_agents` retains its ordinary template-team meaning for non-Group workspaces.

Group folders are provisioned with `sub-workspaces/` (members), plus their own `files/` and `notes/` directories. The `workspace-files` filesystem MCP binding is **scoped to `files/` and `notes/` only** — member sub-workspaces are never exposed to the group's agents. Groups created before this behavior existed are upgraded automatically by an idempotent backfill at server startup.

**Group Templates:** Create Group can also create — or reuse — the one Assistant Program Home an eligible project blueprint declares. See [Group Templates](../architecture/group-templates.md) for eligibility, identity and lifecycle.

```http
GET  /api/workspaces/group-templates
POST /api/workspaces/group-templates/review   {"group_template_id","revision","name"}
POST /api/workspaces/group-templates/commit   {"group_template_id","revision","name","group_review_token","idempotency_key"}
GET  /api/workspaces/{workspaceID}/group-template
```

- `GET /api/workspaces/group-templates` is read-only. It returns `group_templates` (General first, then `managed_home` entries with `id`, `revision`, `name`, `description`, `provider`, `proposed_group_name`, `home_roles` (each with `role_id`, `label`, `description`, `required`, `primary` and `default_name`), `project_roles_note`, `availability {state, reason, actions}`, `home {state, workspace_id, name}` and `required_home_roles`), plus `catalog_unavailable` and `dependency_state_unavailable`.
- Review and commit bodies are strict (4 KiB, unknown fields and trailing data → `400`). The server derives owner, source and program; General, a parent, a project template or team fields → `400`; a stale revision or source → `409`. Review creates nothing and returns `group_template_review {reuse, home_workspace_id?, home_name, summary, review_token, expires_at}`. Commit creates or reuses exactly one Home with no agents or project and returns `group_template {state: "home_ready", home_workspace_id, home_name, home_created, created_by_this_operation, name_applied, idempotent_replay}`. Retry a lost response with the identical body.
- `GET /api/workspaces/{workspaceID}/group-template` is read-only. For a group it returns `group_template {kind, name, template, provider, group, team, integration}`: `team.state` is `ready|incomplete|unverified|migration_required` from verified bindings only, and `integration.state` is `available|unavailable|unknown` with a `reason`. Ordinary groups report `kind: "ordinary_group"` (General). Non-groups → `400`.
- Group entries in `GET /api/workspaces` carry `group_template {kind, name, provider_kind, plugin_id}` only for program Homes.

**Listing and membership:** the flat `GET /api/workspaces` list includes groups (check `kind` to distinguish them); `GET /api/workspaces?tree=true` returns the nested tree. **Group selected** posts `{"kind":"group","name":"Client work","unstaffed_group":true}` to `/api/workspaces` (only `parent_id` may be added). It then moves the top-level selected members using `PATCH /api/workspaces/:id` with `parent_id` and `order_index`. A partial move leaves the group and each successful move intact; a lost reply is reconciled by refresh, not by creating another group. Members retain their own managers and can be opened directly. Until `PUT /api/workspaces/:id/roles/group-manager` fills the group's manager slot, its roster reports `manager_setup_required: true`, its page shows only setup, and group agent work is refused.

**Renaming through the generic update:** a `name` field on `PUT`/`PATCH /api/workspaces/:id` renames the workspace exactly like the dedicated `POST /api/workspaces/:id/rename` endpoint — it moves the backing folder (and any nested/linked members) to the new slug, rewrites path-keyed references, and rolls SQLite back to the pre-rename name and slug if the folder rename fails. A blank name (after trimming) is rejected with `400 name is required`; a slug already owned by another workspace is rejected with `409` and leaves the existing name, slug, and folder untouched. Sending `name` together with `parent_id` in one request applies the move first, then the rename, so the workspace ends up in exactly one folder at the new parent with the new slug.

**Deleting a group** uses a two-mode flow:

```http
DELETE /api/workspaces/:id?confirm=true&delete_mode=group_only   (default)
DELETE /api/workspaces/:id?confirm=true&delete_mode=contents
```

- `group_only` — un-nests direct members back to the workspaces root (they stay active), then moves the group folder — with its own sessions, notes, and files — to the system Trash. Responds `{ "success": true, "id": "...", "trashed": true }`; restore with `POST /api/workspaces/:id/restore`. With `delete_sessions=true` (or on platforms without Trash support) the group is removed permanently instead.
- `contents` — moves the whole folder tree (group + members) to the Trash and marks every row trashed; restore reactivates the entire subtree. `delete_sessions=true` forces a permanent delete of everything including sessions.

Both modes hard-block with `409 Conflict` while any workspace in the group has active task work.

**Deleting a detached Required-template workspace** adds one lifecycle review without creating a separate deletion owner:

```http
POST   /api/workspaces/{id}/group-requirement/delete/review
       {"delete_sessions":false}
DELETE /api/workspaces/{id}?confirm=true
       X-Ori-Group-Requirement-Review: <review_token>
```

An unreviewed `DELETE` returns `409` with code `group_requirement_review_required`. The review is inert and expires after 15 minutes. It succeeds only when the canonical Required contract is structurally valid and the project has no live child link, Home reciprocal membership, or Assistant Home state. The returned impact names whether the exact request will use Trash or permanent deletion. The repeated `DELETE` consumes a token bound to the owner, workspace ID, complete contract snapshot, immutable contract operation digest, `delete_sessions` choice, and Trash/permanent mode. Changing any of those facts requires a new review. Ordinary Assistant disconnect/Home-removal review still runs first, and the existing external-folder deletion boundary remains unchanged.

## Workspaces in the Trash: their managers and same-name creates

**A workspace's own manager goes to the Trash with it.** Every move to the Trash (a single workspace, a group with its contents, a group on its own, a reviewed Required workspace, a reviewed Home removal, the Personal HQ shortcut) parks the manager that workspace's create operation made, in the same operation. Ownership is `workspace_manager.workspace_id` in the agent's definition, never its name; an assigned manager, or one another workspace still lists, stays in Your Agents. A parked manager is out of every agent list, lookup and name check, so a new workspace with the same name gets the plain `"<Workspace> Manager"` name. Its conversations move to an internal alias (`parked/<workspace id>`), so a later agent with the old name neither lists nor deletes them. The trashed row records `shared_data._parked_manager = {"name": ...}`. With `AGENT_STORE_PATH` set nothing is parked. The permanent delete (`delete_sessions=true`) is unchanged.

Every move to the Trash now refuses with `409` while a ticket in the workspace (or anything nested in it) is running, as the group-only delete always has. The refusal comes before a Required review token is consumed. If the manager cannot be parked, nothing moves and the `500` says so.

**Restore** (`POST /api/workspaces/{id}/restore`) returns each restored workspace's parked manager, under its old name when free, otherwise under the next free name by the rule that names a new manager (`"Portfolio Manager 2"`); the workspace's roster, tickets, own copy of the agent and conversations follow the new name. The answer adds:

```json
{ "success": true, "id": "...", "home_restored": false, "manager_returned": true }
```

When a manager could not come back (its parked files are gone), the workspace is still restored, in the "set up a Manager" state, and the answer carries `"manager_returned": false`, `"manager_message"` (a sentence to show) and `"managers_not_returned"` (workspace IDs). A restore refuses with `503`, before anything moves, while the Workspace Directory holding the parked manager is not there.

**Creating over a twin.** A create (`POST /api/workspaces`, and the review step of `POST /api/workspaces/create-operations`) whose name matches a *restorable* workspace of the same kind in the Trash (same name ignoring case and outer spaces, or the same folder name) is refused before anything is made:

```json
{
  "success": false,
  "code": "trash_twin",
  "error": "\"Portfolio\" is in the Trash. Bring it back, or start fresh.",
  "conflict": {
    "type": "trash_twin",
    "twin": { "id": "...", "name": "Portfolio", "kind": "workspace", "deleted_at": "2026-12-02T09:30:00Z", "anchored": false }
  },
  "workspace_name": "Portfolio"
}
```

`anchored: true` means the workspace worked in a folder outside the Workspace Directory: deleting it removed it from Ori and that folder is still on the Mac. When several twins exist, the most recently deleted is named. A workspace in the Trash whose folder is gone (emptied from Finder's Trash), or a member trashed with its group, is never a twin.

To continue, send the same request with `"trash_twin": "start_fresh"`; any other value is `400`. "Bring it back" is the ordinary restore of `twin.id`, which creates nothing. While the new workspace uses the name, the old one cannot be restored (the existing folder-name `409`). Flows that create a workspace with nobody naming it at that moment (templates, hires, setup journeys, folder setups, the assistant's builds) send `start_fresh` themselves; none restores on its own.

```http
GET /api/workspaces/trash-twin?name=Portfolio&kind=workspace&folder_slug=portfolio
```

Read-only; returns `{"twin": {...}}` or `{"twin": null}`. Create screens ask with it before submitting; the create still refuses on its own.

**Leftover managers.** On the first start with a confirmed Workspace Directory, Ori tidies managers left by earlier deletes once: a manager whose workspace is restorable in the Trash is parked with it (a recovery copy goes to `<data dir>/recovery/manager-tidy-<UTC>/`); nothing is deleted or renamed. The marker is `<data dir>/workspace_managers_tidied.json`; a run that could not read everything runs again next start. `GET /api/agents` marks an own manager whose workspace record is gone, or is in the Trash and cannot come back, with `"deleted_workspace_manager": true`, worked out on each list and only for an agent nothing else lists; the Agents page shows "Manager of a deleted workspace" with Remove (the ordinary `DELETE /api/agents?name=`). A `missing` workspace, or one Ori could not read, is never labelled.

## Workspace Build Sessions API

"Build with your assistant" (`tasks/prd-build-with-your-assistant.md`, architecture in `docs/architecture/workspace-build-sessions.md`): the Personal Assistant fills the Create Workspace wizard through a conversation in a pane beside it. A build session is a server-held draft that **is** the create request. The model proposes; the host validates every field; the wizard renders it through its own setters; the user confirms with ordinary Create (`POST /api/workspaces` with `build_session_id`). Ordinary draft/turn/folder endpoints create nothing.

Bodies are capped at 256 KiB and must be one JSON object with only the fields named below (`400` otherwise). Errors carry a stable `code`:

| Status | `code` | Meaning |
| --- | --- | --- |
| `409` | `unavailable` | The assistant cannot build now (`reason`: `assistant_not_ready` or `no_model`), or the session store failed outside a turn. The client steps aside and the wizard stays manual. |
| `409` | `version` | The session changed since this `version` was read. Reload it (`POST /api/workspaces/build-sessions` returns the open one) and retry. |
| `409` | `closed` | The session was created or abandoned. |
| `409` | `choice` | The chip id is not the one currently offered. |
| `404` | `not_found` | Unknown session id. |
| `503` | `unavailable` | A turn could not be stored; it can be retried. |

### Check Availability

**Endpoint:** `GET /api/workspaces/build-sessions/availability`

```json
{ "available": false, "reason": "no_model" }
```

`available` is true when the assistant's relationship is `active` or `paused` and a model resolves: the assistant's own global agent profile (provider and model), then the Default model. `reason` (only when unavailable) is `assistant_not_ready` or `no_model`. When available, `folders` says whether the pane may offer Add folder (the composer's folder chooser is wired for builds), and `links` whether it may offer Add link (the link observer is wired). The dialog reads this and `GET /api/personal-assistant` when an eligible opener shows it; nothing else is requested before build mode starts.

### Create or Resume

**Endpoint:** `POST /api/workspaces/build-sessions`

```json
{ "entry_point": "home_cockpit_create", "parent_id": "group-7", "first_message": "a newsletter from my research notes" }
```

- `entry_point` (required): `home_cockpit_create`, `workspace_map_build`, `workspace_hub_create`, or `personal_assistant_ask`. Any other opener is `400`.
- `parent_id` (optional): the group the opener was inside; kept only when it is one of the user's groups.
- `first_message` (optional, ≤ 2,000 characters): run as the first turn (the sentence typed in the assistant's composer).

There is at most one open build per user. When one is open it is returned unchanged with `200` and `"resumed": true`, and `first_message` is not run (the client asks Resume or Start over). Otherwise `201` with the new session:

```json
{
  "session": {
    "id": "7f0c…",
    "status": "open",
    "version": 3,
    "entry_point": "home_cockpit_create",
    "assistant": { "display_name": "Atlas", "appearance": { "…": "…" } },
    "draft": { "template_id": "content-production", "name": "Newsletter Desk", "description": "…" },
    "transcript": [
      { "role": "user", "text": "a newsletter from my research notes", "at": "…" },
      {
        "role": "assistant",
        "text": "I picked Content Production. Who should staff it?",
        "choices": [ { "id": "c1-1", "label": "Assign Luna as Content Lead" } ],
        "at": "…"
      }
    ],
    "pending_question": { "question": "Who should staff it?", "choices": [ "…" ], "allow_free_text": true },
    "applied": ["blueprint", "name", "description"],
    "team_patch": null,
    "team_state": null,
    "why": [ { "section": "blueprint", "text": "…" } ],
    "rejections": [],
    "needs_home": null,
    "furthest_step": 2,
    "ready": false,
    "create_now": false,
    "turn_count": 1
  }
}
```

- `draft` holds only create-request keys: `template_id`/`blank`, `name`, `description`, `mission` (the form's Goal), `blueprint_inputs`, `parent_id`, `color`, `tags`, `workspace_preset`, `workspace_bootstrap`, `project_connection`, `team_intent`, `role_staffing`, `template_agent_overrides`, `template_agent_review`, `existing_agent_names`, `entry_agent_name`, `create_template_agents`.
- `transcript` entries have `role` `user`, `assistant`, or `form` (the user's own form edits, said in plain words). Chip ids are the server's (`c<turn>-<n>`, plus the reserved `try_again`, `folder_choose`, `folder_none`); an answered question records `chosen`. The transcript keeps the last 40 entries and 32 KiB.
- `applied` names what the last turn set on the form (`blueprint`, `name`, `description`, `goal`, `inputs`, `parent`, `color`, `tags`, `team`); a `goal` is at most 300 characters and lands in `draft.mission`; `team_patch` is the assistant's staffing (`mode`, `roles[]` with `role_id`, `mode` `assign`/`create`, `agent_name`, and optional `provider`/`model`/`system_prompt`, `saved_agents[]`). `team_state` is the serialized Team step, restored on resume.
- `rejections` are the fields the host refused on the last turn, with a reason; the assistant sees them on its next turn and the transcript says so.
- `ready` is the model's opinion only; the wizard's own gates decide Create. `create_now` means the user said "create it": the client runs the ordinary Create submit and reports a closed gate in the pane instead of submitting. It is never set on the first turn, even when the first message asks to create — the user always sees a filled form first.

### Send a Turn

**Endpoint:** `POST /api/workspaces/build-sessions/{id}/turns`

```json
{ "text": "only a Content Lead", "version": 3 }
```

or

```json
{ "choice_id": "c1-1", "version": 3 }
```

Exactly one of `text` (≤ 2,000 characters) or `choice_id`. A chip is answered with its label. `"auto": true` marks the turn the client sends on its own after the user switched the blueprint on the form; it is never recorded as the user's request. Fields the user edited on the form while the model was working keep the user's value; the rest of the reply still applies. The user's turn is stored before the model runs, so a failed model call keeps it: the transcript then carries the fixed line "I couldn’t reach my model just now. Keep going on the form, or try again." with a `try_again` chip. A reply that neither changes the form nor asks a question is retried once, then replaced with "Which of these is closest?" and three blueprint chips — except a reply that answers "create it" with `create_now` alone after the first turn, which is the user's instruction carried out and stands as it is. `folder_choose` is `400` (choosing a folder happens on the form). Returns `200` with `{ "session": … }`.

### Report Form Edits

**Endpoint:** `PATCH /api/workspaces/build-sessions/{id}/draft`

```json
{ "draft": { "template_id": "research-project", "name": "Field Notes" }, "team_state": { "…": "…" }, "step": 2, "version": 4 }
```

The client sends the form's current create payload (only the draft keys above) about half a second after the user stops editing. The server keeps a blueprint only if this user can create from it. Each change is written once to the transcript as a `form` entry ("You renamed it to Field Notes"), which the assistant reads on its next turn. `"sync": true` marks a write that only reports what applying the assistant's own turn did to the form; it is recorded but never said back. `step` (1–4) records the furthest wizard step for resume; `team_state` is at most 32 KiB. The response is `{ "session": …, "blueprint_changed": true|false }`; the client answers a changed blueprint with an automatic turn so the assistant re-staffs the team.

### Folder Choices

**Endpoint:** `GET /api/workspaces/build-sessions/folder-choices`

```json
{ "available": true, "chips": [{ "id": "documents", "label": "Documents" }], "picker_available": false, "picker_note": "Pick a folder from the list for now." }
```

What the pane's Add folder sheet can offer: the composer's known-folder chips, whether the native folder dialog can open here, and the sentence that explains a missing one. `available` is false when the folder chooser is not wired for builds. Read only.

### Attach a Folder

**Endpoint:** `POST /api/workspaces/build-sessions/{id}/folder`

```json
{ "mode": "chip", "chip": "documents", "version": 3 }
```

`mode` is `chip` (with `chip`), `picker` (the server opens its folder dialog), or `selection` (with `selection_token`, the receipt `POST /api/folder-picker/select-path` issued for a typed path it checked). **No path is accepted** (`400`). The server looks at the folder the way the assistant's composer does — names, kinds, counts, project markers, last-changed dates, coverage; it never reads a file — and stores the path-free observation on the session as `folder.observation`, with a `form` transcript entry ("You attached the folder “X”. It will be linked to the workspace when you create it.") the assistant hears on its next turn. The model then sees the observation and may not ask its own folder question. `version` is checked before the dialog opens; the pick itself then stands. A cancelled dialog returns `200` with `{ "session": …, "cancelled": true }` and changes nothing. A refused folder (too broad, unreadable, the dialog off, a pick still running) is `409` with `code: folder` and a sentence to show; `code: version`, `closed`, and `not_found` as elsewhere. Returns `{ "session": … }`.

Ordinary attachment also opens the build's local review. Its server-private folder authority survives pauses/restarts while that exact review and build owner remain valid; plan reads create no review and renew no scan evidence. Valid retained reviews omit `folder_expires_at`; loss exposes `folder_needs_pick_reason` (`moved`, `changed`, or `lost`). Ordinary views omit `folder_path`. Explicit re-pick of the verified original, including after a move/rename, returns `resumed_review` (the existing offer ID) without replacing the observation, draft or transcript. The browser does not automatically ask the model for another suggestion. Inbox-placement handoffs retain their separately fenced contract.

### Remove the Folder

**Endpoint:** `POST /api/workspaces/build-sessions/{id}/folder/detach`

```json
{ "version": 4 }
```

Clears the attached folder and says so in the transcript. Removing twice is harmless. Retires the detached observation's undecided review and private paths; accepted work is never rolled back. Returns `{ "session": … }`.

### Attach a Link

**Endpoint:** `POST /api/workspaces/build-sessions/{id}/link`

```json
{ "url": "https://github.com/golang/go", "version": 3 }
```

One link per build; attaching another replaces it. The server reads what the address says about itself, once, and stores the bounded observation on the session as `link.observation`:

```json
{
  "version": 1, "id": "…", "url": "https://github.com/golang/go", "host": "github.com",
  "kind": "github_repo", "title": "golang/go", "description": "The Go programming language",
  "readable": true, "fetched_at": "2026-10-17T09:00:00Z",
  "repo": { "owner": "golang", "name": "go", "full_name": "golang/go", "language": "Go",
            "topics": ["go"], "default_branch": "master", "open_issues": 10354,
            "pushed_at": "2026-10-16", "reachable": "yes" }
}
```

- `kind` is `github_repo` (`github.com/owner/name`, any trailing path, or `git@github.com:owner/name.git`; read through the GitHub REST API with the stored GitHub token when connected and unlocked, anonymously otherwise; `reachable` is `yes`, `no` for a 404/403, or `unknown` for a rate limit or outage, and the link still attaches by name), `document` (a PDF, known by its address and never downloaded), or `page` (anything else: the `<title>` and meta or Open Graph description from the document head only).
- `readable: false` means only the address could be read (an image, an empty or script-only page, an error).
- Nothing behind the address — page text, README, issues — is read or kept. The observation is at most 4 KiB; title and description at most 200 characters.
- Refused (`422`, `code: link`, with a sentence to show): not http/https, longer than 2,000 characters, a private, loopback, link-local or `.internal`-style host, a non-default port, credentials or a token/key/signature in the address, or a redirect to any of those (each of up to three hops is checked).

The transcript gets a `form` entry naming the link by validated parts only — "You attached the GitHub repository owner/name." or "You attached a link to host." — never by its title, because the model hears form entries as the user's own words; the title appears only inside the untrusted observation. The model sees the observation as untrusted data and is told to name the workspace after it (never with a slash), set the Goal naming the source, and, for a repository, ask "Triage its issues" or "Work on the code" (Code Project asks for the folder; nothing is ever cloned). `code: version`, `closed`, and `not_found` as elsewhere. Returns `{ "session": … }`.

**At Create:** a `github_repo` link on a GitHub Ops build binds that repository to the new workspace's GitHub MCP binding (`scope.repo`), after the template's tool step, whether or not GitHub is connected yet; every link is added to the workspace's `Sources` note (its title with all Markdown punctuation escaped, its address, its kind, the date; never the page's description); and "How this was set up" gets a `link` decision that names the link by its validated parts. None of these can fail the create.

### Remove the Link

**Endpoint:** `POST /api/workspaces/build-sessions/{id}/link/detach`

```json
{ "version": 4 }
```

Clears the attached link and says so in the transcript. Removing twice is harmless. Returns `{ "session": … }`.

### Abandon

**Endpoint:** `POST /api/workspaces/build-sessions/{id}/abandon`

```json
{ "version": 5 }
```

Ends an open build without creating anything (Start over, or Discard from Today). Abandoning twice is harmless. A created or abandoned build keeps only its id, status, name, and counters; its conversation and draft are dropped. Closing the dialog never abandons: the build stays open for a week from its last change and is offered again from any eligible opener and from the assistant's Today view ("Finish building …").

### Create from a Build

`POST /api/workspaces` accepts `build_session_id`. After the workspace is created the session is marked `created` and a short summary is stored in the workspace's `template_provenance.build_summary`: `assistant_name`, `session_id`, `created_at`, `turn_count`, `user_request` (the first thing the user asked for), and `decisions` (one `{section, text}` per section — blueprint, details, team, placement). The team line describes the team in the create request, not the model's claim, and the assistant's reason for a section the user later changed on the form is left out. The build is named in the create request only once its draft is on the form: while "Resume building …?" is unanswered, a workspace made by hand is not tied to the paused build. `GET /api/orchestration/workspace?id=…` and the sessionhttp workspace detail return it as `build_summary`, and the workspace page shows it under "How this was set up". An unknown or ordinary closed `build_session_id` does not block ordinary create. An old scan preparation cannot be resumed or reused to create a workspace.

When the named build has an attached folder, Create links that folder to the new workspace in place — as a linked directory reference, and as its primary directory unless the create already set one outside the workspace folder — and the summary gains a `folder` decision. The folder is resolved through the build's canonical open review before anything is created, including private path-and-identity restoration after a restart. An unavailable or replaced source is `409` with `conflict.type: "build_folder"` and an `error` to show, and nothing is created. Unreviewed selections still have their separate 30-minute lifetime. Nothing is copied, moved, or read in the linked folder.

### What Every Session Response Also Carries

Besides the stored session, each response reads a few things fresh; none is stored:

- `folder.recognition` (stored with the folder): `verdict` `project`, `collection` or `none`; for a project its `label` ("<integration> project"), `marker_noun`/`marker_count` (the session files that say so), the suggested `blueprint_id`/`blueprint_label`, the integration and Home provider (`integration_name`, `home_provider_name`, `home_name`) and `home_exists`; for a collection `project_count`. Read from the attach's own scan; nothing is rescanned.
- `plan` — a recognized single project's setup plan, exactly as Home's folder card plans the same folder: `lines` (`kind`, `name`, `detail`), `digest`, `needs` (`kind`, `name`, `state` = `ready` | `install` | `enable` | `update`), `home` (`name`, `status` `new` | `existing`), `placement`, `evidence`, `ready`; or `ready: false` with `unavailable` (a reason code such as `provider_not_installed`) and `unavailable_subject` (the plugin it waits on).
- `plan.entry_name` / `plan.entry_candidates` — the reviewed bare project filename and, for multiple files, up to 64 candidates in newest-modification order (ties by name). One file needs no chooser. The chosen name participates in the plan digest.
- `folder_expires_at` — omitted for a valid retained ordinary review; legacy unreviewed picks keep their deadline. `folder_needs_pick_reason` reports a lost retained source without exposing its path.
- `setup_run` — while Set it up runs or after it stopped: the run's `lines` with their `state`, `status`, `stop_reason`, `entry_name`, `entry_candidates` (a late file question), and canonical `plan_digest` for retries.
- `group_prerequisite` — when the drafted blueprint must be created inside a group and no ready plan sets it up (and no `install_provider` is offered: once installed, the plan sets the group up): the form's own group-requirement projection (`state` `home_creation_review_required` with `home.proposed_name`, or `ready_grouped` with `home.workspace_id`/`home.name`, plus `summary` and `actions`).
- `install_provider` — `{ "name": "<Home provider name>" }` while the build is open and its plan waits on that plugin (`unavailable` `provider_not_installed` or `provider_unverified`) and the server can install it; the pane then offers Install (see below).

A settled Set it up also stores `home_workspace_id` and `setup_receipt` on the session.

### Read a Build

**Endpoint:** `GET /api/workspaces/build-sessions/{id}`

Returns `{ "session": … }` for one of this user's builds, read-only; the client follows a running Set it up with it. `404` for any other id.

### Choose a Build's Project File

**Endpoint:** `POST /api/workspaces/build-sessions/{id}/entry`

```json
{ "version": 6, "plan_digest": "9b1c…", "entry_name": "Take Two.rpp" }
```

Edits only the current open ordinary build's reviewed file choice and returns
`{ "session": … }` with the new plan/digest. Requires the current version,
canonical folder-review owner, and a filename offered by that plan. The browser
flushes draft edits first. It does not change the draft or transcript, claim
setup, run a model, or create resources. Paths, `open`, and extra authority are
not accepted. Stale versions or plans return `409` (`version` or `plan_changed`);
read the returned/current session before confirming again.

### Set It Up (a Recognized Folder)

**Endpoint:** `POST /api/workspaces/build-sessions/{id}/setup`

```json
{ "version": 6, "plan_digest": "9b1c…", "entry_name": "Take Two.rpp", "brief": "Mix the chorus first." }
```

Runs the build's ready `plan` as Home's own setup journey on the build's held folder; the build does not post the wizard's create request. `plan_digest` must be the plan the user saw (a different current plan is `409` `plan_changed` with the fresh plan in the session); `entry_name` (optional) echoes the reviewed selection or answers a stopped run's explicit file question. Omitting it keeps the plan/run's selected file. A different listed selection requires a new review rather than silently retargeting setup; an unlisted/unsafe name is invalid. A retry sends `setup_run.plan_digest`, including the rebound digest after a late file answer. A ready `plan` carries `hire` (`mode` `create`, `bind` or `pending`, `agent_name`, `role_label`, `model`) and `brief_default`, outside its digest: the pane presents it as a hire (**Hire and build**) with the one question "What should it do with it?". `brief` (optional, at most 300 characters, line breaks folded) is that answer and becomes the new workspace's goal; an empty one takes `brief_default`, a plan with no question ignores it, and a retry keeps the brief the run started with. The session becomes `preparing` with a `setup` claim and the response returns it; nothing is installed or created before this call. A draft with no name is set up under the recognized project's own name, as the plan says and as Home's card does. Refusals are `409` with `code` and an `error` to show: `no_plan`, `review_pending` (another folder setup is waiting for an answer on Home), `declined`, `build_folder` (the pick is lost), `version`, `closed`. When the run finishes the build is `created` with `created_workspace_id`, `home_workspace_id` and `setup_receipt` ("Created <Home> and <workspace> inside it. Linked folder “<folder>”."), the draft's description and extra teammate are applied to the workspace (and its goal, only when the run had no brief: the brief is the goal), first-task execution follows Home's policy (an optional folder summary stays seeded until explicitly started), and its `build_summary` is written from the plan lines and the receipt. A stopped run leaves the build open with its `setup_run.stop_reason`, ready for a retry.

### Install the Folder's Home Plugin

**Endpoint:** `POST /api/workspaces/build-sessions/{id}/home-provider`

```json
{ "version": 6, "confirm": false }
```

For a recognized folder whose `plan` waits on its Home's plugin. The request names only the build: the plugin is the one the folder's recognition names, and the release is the one Home's folder card would install, through the same reviewed-release service. A preview (`confirm` false, no `reviewed_version`) installs nothing and returns `{ "session": …, "home_provider": { "name", "plugin_id", "version", "source", "disclosure", "ready", "installed", "update", "installed_version", "development_copy" } }`, where `disclosure` is the plugin manager's trust report. A confirmation (`"confirm": true, "reviewed_version": "0.3.0"`) installs and enables exactly that release, adds the host line "Installed <name> <version>. Hire and build can run the plan now." to the transcript, and returns the same shape with a fresh `plan`. Refusals carry `code` and an `error` to show: `400` for `reviewed_version` without `confirm`; `409` `no_provider` (the plan is not waiting on a plugin), `provider_changed` (the reviewed release is no longer the one the host would install; nothing was installed), `home_upgrade_required` (a Home is pinned to the installed release); `503` `provider_unavailable`; `version`, `closed`, `not_found` as elsewhere.

### Reviewed folder manager hire

For a fresh assistant inbox hire the reviewed placement confirms **Hire and create
workspace**: the roster, linked folder and original source are bound to the claim.
The outcome is `hired`, not `prepared`. It grants no file access and starts no
scan. A retired preparation, stale draft or earlier review revision cannot
authorize a new workspace or a grant.

## Folder Agent API

"Hire an agent for <folder>" (`tasks/prd-folder-agent-evolution.md`). Every entry that shows a folder (Home's Explore a folder, the composer's Add folder, Create Workspace's assisted pane) shows the same card. Its Hire step names who is hired before anything exists. Hire & build then creates an anchored workspace on the folder, the hired agent in it, and its first ticket `Look around <folder>`. The agent then walks the folder (metadata only), takes one bounded look and reports. **No request carries a filesystem path.** The folder is chosen on the server, and Start names only the server's choice token. Bodies are capped at 8 KiB and refuse unknown fields with `400`. Every error is flat, `{"error": "<one sentence>"}`, and the card shows the sentence unchanged. Some errors add `code`, `duplicate` or `repair: "choose_folder"`. `503` means the feature is not wired.

Base path: `/api/personal-assistant/folder-agent`.

### Choose a Folder

**Endpoint:** `POST /api/personal-assistant/folder-agent/choose`

The body is one of `{ "chip": "downloads" }`, `{ "picker": true }` or `{ "selection_token": "<token from POST /api/folder-picker/select-path>" }`. Nothing is created and nothing is read. A cancelled dialog answers `{ "cancelled": true }`. Otherwise:

```json
{
  "card": {
    "choice_token": "…",
    "folder_name": "Ori Music Demo",
    "title": "Hire an agent for Ori Music Demo",
    "field": "What should it do?",
    "brief": "Find out what's here and set it up",
    "brief_max": 300,
    "action": "Hire & build",
    "action_existing": "Assign & build",
    "note": "…",
    "hire": {
      "agent_name": "Ori Music Demo Manager",
      "character": "project-coordinator",
      "mandate": "",
      "provider": "claude",
      "model": "claude-sonnet-5-5",
      "models": [ { "provider": "claude", "model": "claude-sonnet-5-5", "label": "claude-sonnet-5-5 (claude)", "default": true } ],
      "agents": [ { "name": "Journal", "model": "…" } ],
      "existing": "",
      "name_max": 60
    }
  }
}
```

`hire` is the card's Hire step: who is hired before anything is created.
- `models` lists the models a new agent can have. Only tool-capable providers are included. Cloud and CLI providers appear only with credentials. A local server appears only when the system model is on it.
- `provider` and `model` are the system model (`default: true`). Both are empty when no system model is set; the card then preselects "No model yet".
- `agents` lists the owner's own agents, idle agents first then by name. Each optional `runs` names the workspaces where it is the entry agent, skipping trash (for example `Albums` or `Albums and 2 more`). The built-in assistant and agents that only a workspace holds are left out.
- `existing` preselects a saved agent that already has the default name, so it is reused rather than hired twice.
- `character` suggests a working catalog ID, choosing the least-worn faces first, then the folder's affinity (Downloads: operations-keeper; Desktop: automation-specialist; Documents: research-archivist; other: project-coordinator), then catalog order. Only active character appearances count. An absent suggestion offers the generated face.

### Start (Hire & build)

**Endpoint:** `POST /api/personal-assistant/folder-agent/start`

```json
{
  "choice_token": "…",
  "brief": "Find out what's here and set it up",
  "hire": { "name": "Ori Music Demo Manager", "provider": "claude", "model": "claude-sonnet-5-5", "mandate": "Keep these songs moving", "character": "project-coordinator" }
}
```

or, to reuse one of the owner's agents, `"hire": { "existing": "Journal" }`.

`hire.character` selects a working catalog ID for a new agent; omitted or empty means the generated face. The server assigns the catalog entry version. A reused agent ignores this field and keeps its own appearance. No image upload is part of a hire.

`201` with `{ "success": true, "folder_agent": <view> }` in state `looking`. The brief and the mandate must each be one line, without paths, under 300 characters (`400` otherwise). An empty mandate uses the brief. An empty model hires the agent without one, and the report still runs without a model.

Hire refusals change nothing and keep the choice token:
- `agent_name_taken` (`409`): a new name that an agent already has.
- `agent_name_invalid` (`400`): longer than 60 characters, or contains a slash or a colon.
- `agent_model_unknown` (`400`): a model the card did not offer.
- `agent_character_unknown` (`400`): an unknown or unassignable character ID. Message: "That face is not available here. Choose another."
- `agent_unknown` (`400`): an `existing` agent that is not the owner's.

A new agent is created with the role orchestrator, the chosen model, the mandate as its description, and the host's explorer prompt plus the mandate. A missing `hire` hires a new agent with the default name and no model.

An expired token answers `410` with `repair: "choose_folder"`. A folder already inside a workspace's anchor is refused with `duplicate: { "name": "…" }`, so the card can point at that workspace instead.

### Guided Documents return

`/folder-agent/choose` optionally accepts `guided_hq` and `guided_attempt`. The host binds matching navigation context to the confirmed hire; neither field grants access. Under `/api/personal-assistant/folder-agent/{workspaceID}` the following local-origin, current-user operations use **only** the specified workspace. Responses use `Cache-Control: no-store`.

| Method and suffix | Input | Result |
|---|---|---|
| `GET /documents-offer` | `hq`, `attempt` query | `offer: null` or opaque `report`, `projects`/`vaults` with `ref`, `name`, `location`, `kind`, `evidence`; optional writable/setup flags or decision (`dismissed`, `pending`, `saved`, `unverified`). No file text. |
| `POST /documents-draft/review` | `{hq, attempt, report, candidate, name, answer}` | `draft: {name, body, rel, notebook, review}`. No write. |
| `POST /documents-draft/save` | same fields plus `review`, `request_id` | generation- and payload-bound create-only result; conflict rather than retarget or overwrite. |
| `POST /documents-draft/setup-review` and `/documents-draft/setup` | review fields; setup additionally requires the returned `review` | reviewed default `setup_path`; explicit setup alone returns a `generation` for a new draft review. Does not save the project. |
| `POST /documents-draft/vault` | `{hq, attempt, report, candidate}` | temporary Notes-only `selection_token`; `/second-brain/connect` revalidates the member on read-only confirmation. Replacement is not allowed. |
| `POST /documents-draft/dismiss` | `{hq, attempt, report, candidate}` | narrow dismissal, not a Notes setup decision. |
| `POST /documents-draft/recover` and `/documents-draft/open` | `{hq, attempt, request_id}` | recover verifies publication to complete its receipt, never writes a note. Open returns the proven note text, not a directory link. |

### The Report (view)

**Endpoints:** `GET /api/personal-assistant/folder-agent` (every folder agent, `{ "folder_agents": [<view>…] }`, for the map's tile lines) and `GET /api/personal-assistant/folder-agent/{workspaceID}` (`{ "folder_agent": <view> }`). A workspace that was not started from a folder answers `{ "folder_agent": null }`.

```json
{
  "workspace_id": "…", "workspace_name": "Ori Music Demo", "route": "/workspaces/ori-music-demo",
  "folder_name": "Ori Music Demo", "agent_name": "Ori Music Demo Manager", "ticket_id": "…",
  "brief": "…",
  "state": "looking | reported | kept | setting_up | set_up | failed",
  "receipt": "Looking around…",
  "progress": { "entries": 412, "folders_left": 0 },
  "progress_line": "Looking around · 412 entries · 3 folders left",
  "facts_line": "8 songs across Albums and Picker Songs; Filed is empty",
  "stage": "folder | tools | group | home",
  "stage_line": "…",
  "candidates": [ { "id": "…", "kind": "…", "name": "…", "source": "table | installed_app | installed | search", "action": "…", "why": "…", "required": false, "ranked": true, "…": "…" } ],
  "next_folders": ["Albums"], "large_folders": ["Stems"],
  "what_it_is": "…", "suggested_goal": "…", "first_ticket": "…", "first_ticket_why": "…",
  "question": "…", "ask_folders": [ { "name": "Albums", "…": "…" } ],
  "model_sentence": "…", "tools_sentence": "…",
  "actions": ["set_up", "keep", "look_further"],
  "look_offer": { "case": "retry | told | question | ask_lead | folders", "label": "Look in these 3 folders", "line": "Not opened yet: Albums, Demos, Stems.", "folders": 3 },
  "looked_at": "2026-12-06T14:05:00Z",
  "plan": {
    "stage": "tools", "lines": [ { "kind": "workspace", "name": "Connects REAPER tools to Albums", "detail": "…", "step": "reaper-tools" } ],
    "digest": "…", "runnable": true, "unavailable": "",
    "source": "agent | default",
    "words": "Put every song on the shelf and connect REAPER tools. Leave the Logic sketch where it is.",
    "steps": [ { "handle": "reaper-tools", "kind": "integration", "title": "Connect REAPER tools to Albums", "why": "…", "label": "", "default": true, "chosen": true, "excludes": "" } ],
    "selected": ["reaper-tools"],
    "excluded": "", "default_reason": ""
  },
  "setup": { "stage": "tools", "lines": [ { "…": "…" } ], "status": "running | done | stopped", "stop_reason": "", "started_at": "…", "finished_at": "…" },
  "next_ticket": { "id": "…", "title": "…", "started": false },
  "left_out": { "<candidate id>": "<why it was left out>" },
  "nested": { "id": "…", "name": "…" },
  "failure": "",
  "updated_at": "…"
}
```

Fields with nothing to say are left out. `what_it_is`, `suggested_goal`, `first_ticket`, `question` and the ranked part of `candidates` come from the agent's turn. They carry provenance on the record (`source: first_look_model`, the model and the ticket id). Without a model the report keeps the host's walk and facts, and `model_sentence` says why. The turn's own receipt (`finished`, or `skipped(no_model | provider_unavailable | interrupted)`, with `step_limit`, `time_limit` or `token_limit` as the reason a finished turn stopped) is kept on the record. `receipt` is only the card's line while the agent looks. `actions` lists only what the report allows now. `start_next` comes first once Set it up has created the next ticket.

**The look a report offers.** `look_offer` is set exactly when `look_further` is among `actions`: another look can be sent from the card. Its `case` is the first that holds: `retry` (the look failed; `label` "Try again", the card's primary button), `told` (the owner answered "It's something else" and no look has followed; no `label`: the "Tell <agent> what it is" line sends it), `question` (the agent asked; no `label`: its folders and answer line send it), `ask_lead` (the turn was skipped, or ran out of time or reached its limit before the agent's sentence, or the report was carried over from another look; `label` "Ask <agent> to look"), `folders` (folders left unopened; `label` "Look in these 3 folders" when `next_folders` names every one, else "Look in 12 more folders"; `folders` is that count). `line` says the job in one sentence for the Commander's drawer. A report in none of the cases has no `look_offer` and no `look_further`; a linked folder that no longer verifies has neither, whatever its case. `next_folders` lists only folders a look will open; a folder too large for any look is in `large_folders`. `looked_at` is when Ori last walked the folder for this report (the map's own stamp, carried with a report carried over), set on `reported`, `kept` and `set_up` reports and left out while it looks, on a failed look, on a place receipt and when unknown. The card shows it as "Looked today at 14:05" or "Looked on 6 December".

### Report Actions

All take the workspace id from the path and answer `{ "folder_agent": <view> }`. A report that has moved on answers `409` ("The report has moved on. Reload to see where it stands").

- `POST …/{workspaceID}/premise` with `{ "answer": "confirmed" | "something_else" }`: answers "This looks like a <kind> folder" (see **The premise** below). Any other answer is `400`; the same answer again is a no-op; a different answer once one is recorded is `409`.
- `POST …/{workspaceID}/keep`: puts the report aside (state `kept`).
- `POST …/{workspaceID}/look-further` with `{ "folders": ["Albums"], "hint": "…" }`: starts a new walk and turn, looking at the named folders (from `next_folders` / `ask_folders`) first. `hint` is the owner's typed answer to the agent's question. Every button and reply named by `look_offer` sends this same request; it is accepted from the same states as before, whatever the card shows.
- `POST …/{workspaceID}/plan` with `{ "selected": ["<step handle>"] }`: answers `{ "plan": <plan> }` for the steps the owner left ticked (a candidate id is accepted in place of its handle), with the `digest` that Set it up must confirm.
- `POST …/{workspaceID}/setup` with `{ "plan_digest": "…", "selected": ["…"], "hire_faces": { "Portfolio Manager": "automation-specialist", "App Assistant": "" } }`: runs the confirmed plan in the background (state `setting_up`, then `set_up`, or a stopped `setup` with Retry). A plan that changed since it was shown answers `409` with `plan_changed: true` and the current view; the digest covers `plan.installs`, so a plan whose plugins or releases changed is refused too. While the premise is unanswered (or answered "something else" with no look since) it answers `409` with `code: "premise_owed"` and the current view. A plan with nothing to run answers `409`. `hire_faces` sends every face shown in `plan.hires` by its stable `key` (exact hire names remain accepted for older clients): a working character id, or an empty string for generated. At most 16 entries are accepted; names not hired by this plan are ignored. Unknown or reserved characters return `400` `agent_character_unknown` before anything starts. Confirmed faces survive a stopped run; existing agents are never changed. Faces are presentation only, excluded from the digest. Older clients that omit faces keep saved retry choices, or use generated faces on first setup. Legacy `use_goal` and `goal` fields are accepted but ignored; the goal is offered after setup. The card follows the run by polling the view; when a run it watched ends with `setup.status` `done`, it says "Opening <workspace>…" and opens `route`. A stopped run stays on the card.
- `POST …/{workspaceID}/start-next`: starts the next ticket from the receipt (Start this). It never starts on its own.

**Pending agent edits.** Both `/plan` and `/setup` accept optional `hire_edits`: `{ "<plan.hires[].key>": { "name": "Aster", "provider": "claude", "model": "<offered model>" } }`. Keys and `role_id` are host-owned identities, independent of editable names; older reports without them are refused (`hire_not_editable`) until a look rebuilds them: the refusal names the report's look button when it has one ("Press “Ask <agent> to look” to refresh this older report before editing its planned agents.") and none when it has none ("This older report's planned agents cannot be edited."). `/plan` is read-only: it creates no profile, Home, reservation, access grant or sidecar draft. It returns the reviewed names/models and their material digest, plus `plan.hire_models` picker choices; hires carry `provider` and `model_id` for form prefill. Confirm with the same choices and digest in `/setup`. Faces remain outside the digest. A model-less edited hire remains a non-runnable preview until a model is chosen. A common model is shown once; differing models appear per hire.

Edits contain only name/provider/model: role, instructions, skills, access, path and existing-agent fields are not accepted. Names use 1–60 ASCII letters, numbers, spaces, underscores or hyphens, matching the shared create form; control/format characters and path punctuation are refused. Unknown hire keys, unavailable models, duplicate team names and saved-name collisions are refused before setup starts. Setup never adopts or overwrites a saved profile. Confirmed create settings persist for stopped-run retries; omission preserves them, while changing an already-started team's material draft returns `409 hire_draft_locked`. Existing/hired agents open the normal `/agents/{name}` editor, retaining its version checks and shared-edit confirmation; setup itself sends no profile PATCH.

**Who plans.** `plan.steps` is every step Ori can run for this folder, in the host's words, each with a short handle. The agent writes its plan freely (the `Plan:` section of its turn) and names a handle wherever it wants Ori to act. Ori keeps the handles it offered, in the agent's order (`source: "agent"`; `words` are the agent's sentences with the handles removed, and whatever in them is not a step is simply its words, never run), drops anything else, and sets aside the second of two steps that cannot run together (`excluded` says which; the card itself unticks the partner when the owner ticks the other). With no handle named, a dropped plan, or no model, Ori's own plan is shown (`source: "default"`, `default_reason` when a model ran). `selected` always lists the handles in effect; the owner can tick or untick any step. Each of `plan.lines` (and of `setup.lines` once Set it up runs) carries the `step` it belongs to, so the card shows the steps with their actions under them; the assurance line carries none.

**The premise.** When the walk recognises a portfolio a Home can hold, the view carries `premise`: `{ "state": "asked", "sentence": "This looks like a music production folder: 7 REAPER songs and 1 Logic Pro song.", "names": ["Album-1", "Album-2", "Album-3"], "names_more": 5, "outcome": "I'll plan turning Albums into a group: a workspace for each song.", "nothing_yet": "Nothing is installed or created until you approve the plan.", "confirm": "Yes, show me the plan", "other": "It's something else" }`. The sentence is the host's (the kind word is the capability table's Home name without "Home"); the plan is still prepared, but the card shows only the question until it is answered. While it is asked, `names` are the first three songs of the portfolio's shape in the order the folder was walked (a song's name is the name of the folder that holds its project file, cut at 40 characters, control characters dropped; plain text, never markup) and `names_more` is how many more there are (`names` and `names_more` are left out when there are none). `outcome` is one sentence written from the plan the view carries, so it cannot promise what the plan after "Yes, show me the plan" lacks: it names the Home when the plan chose the Home step ("I'll plan a Music Production Home for Albums: a card for each song, and agents to keep track of them." for a new one, "I'll plan adding Albums to your Music Production Home: a card for each song." for one that exists; the agents clause only when the plan hires), the group when it chose the group step, and is left out when it chose neither (only tools, say) or cannot run. A new Home that is only offered is never named. `nothing_yet` is always present while asked. Confirming changes none of the plan: its digest and selection are the same as before the answer. Confirmed, `state` is `confirmed` and `sentence` is one plain line. Answered `something_else`, `state` is `something_else` with `withdrawn: true`, `plan` is left out and `actions` are `keep` and `look_further` (the card offers "Keep it as a plain workspace" and a one-line "Tell <agent> what it is" for a look with a `hint`); once that look finishes the report returns without the premise line, and Ori's default plan leaves the Home step and every plugin install unticked until the owner ticks one. The answer is kept with the Home provider it was given for; a later look that recognises another provider's kind asks again. Not asked: a single project, loose files, a folder fed from inside the Home that would hold it (`POST …/choose` accepts `from_workspace_id`, the page the folder is fed from; the server decides whether it is one of the owner's Homes), and records created before the premise existed.

**The report in the Commander's chat.** A look that ends with a question, a plan or a failure is posted once as the Commander's message in its thread, and the view carries `chat`: `{ "session_id", "message_id", "unread", "lead"? }`, the message's place (`POST …/{workspaceID}/chat/seen` with `{ "message_id" }` marks it seen). While the first question is asked, `lead` is the words the drawer shows for the message in place of its stored text ("I looked around Albums. One question first:"), with the card under it carrying the question, so the owner reads the question once. The stored message says the question and its two answers too, and the agent reads that on its next turn. Once the owner has answered, that message describes a card that no longer has buttons, so `lead` is then what the look found ("I looked around Albums. A folder of six songs…"); a later look's report is posted after the answer and has no `lead`. `lead` is also left out for a plan and a failure, and the message is then drawn as stored. The drawer loads the thread again when the view names a message the shown thread lacks.

**Installs.** `plan.installs` lists the plugins the ticked steps download and install, in run order: `{ "step", "line", "name", "version", "publisher", "source_label", "source_url", "search", "marketplace", "why", "app_sentence" }`. `line` is the kind of that step's plan line the run marks (`integration`, `provider`, `add_on`), so the card follows each row through `setup.lines`. A plugin already installed, enabled and at the reviewed release is not listed. Before confirmation, the card shows the team before the "Downloads and installs N plugins" block; each plugin leads with its name and benefit and ends with muted source attribution. Its primary button reads "Install plugins & set up" (or "Set it up" when N is 0). `plan.assurance` is the card's promise without a recount of the visible blocks; existing song-detail read consent remains disclosed. Historical run/report lines retain their full wording. `plan.hires[].character` is the suggested or confirmed working character id (empty for generated); a common model is shown once in the team's heading line; differing models are shown per row. `plan.reorder_note` is set when Ori ran a tools step ahead of where the agent's plan named it.

**Defaults.** A step marked `default` is in Ori's own plan: the project's tools; the Home for a portfolio it can hold, whether the owner has one yet or not (a new Home's plugin and agents are named in `plan.installs` and `plan.hires`, and nothing is installed or created before the owner confirms the plan); a group whenever several projects sit in their own folders and no Home takes them; add-ons the agent ranked. Where a Home is offered the group is its alternative, listed last, so the tools run before either shape is built.

**Two shapes.** Where a folder of many projects can become a group or go on a Home's shelf, the two steps exclude one another and each carries `gist`, what it makes in a few words ("One workspace per song", "One shelf for every song"). The card draws them as one choice above the plan, the one not chosen listed in `plan.alternatives` with its `tradeoff`, and marks the one with `default` **Recommended** whichever is chosen (never over an agent's own plan, `source: "agent"`). A plan line that makes or includes one member of a group carries `member`, the workspace's name the card draws its tile with. A plan whose chosen step is a Home carries `plan.shelf: { "home", "folder", "count", "noun", "new" }`: the Home's name, the folder that goes on its shelf, how many projects it lists and their noun, and `new: true` when the Home is created by this plan; the card draws it in the Home's row in place of the row's outcome line. `gist`, `member` and `shelf` are display only: like `step` and `outcome`, none is part of the digest. Once the run is over the members as they were made (a taken name gets a number) are `setup.receipt.members`.

A look with pending layout suggestions adds a `keep-rules` step and `plan.rule_choices` (`id`, `text`). When previewing a selection, keep the step handle and add `omit-rule:<id>` for each unchecked choice. Confirm the returned digest and selection normally. A linked folder's `place` step excludes this step as well. Keeping the folder without setup approves nothing.

What Set it up runs depends on `stage`, which follows the chosen steps:

- **folder** (rules only): saves the checked suggestions as workspace rules, without running any stage inferred from the folder's contents.
- **tools**: installs or connects the checked tools and pins the agent's toolbox.
- **home**: registers the folder as a root of the user's existing Home, runs the root scan, then commits scoped scans for the scopes the library itself issued, down the tree under the one consent. Scope ids never come from the client. The folder workspace moves into the Home.
- **group**: promotes the workspace to a group in place and creates one anchored member workspace per project at any depth (at most 24), moving existing anchored subfolders in. Running work refuses the promotion.

### Linked folders

A folder linked to an ordinary workspace has its own report, kept apart from the workspace's own. The look starts from the link itself: `POST /api/workspaces/{id}/directories` with `{ "selection_token": "…", "access": "write", "look": true }` (the two doors send `look` when the workspace's `link_access.look` is `true`, which both `GET /api/workspaces/{id}` and `GET /api/workspaces/{id}/directories` report). `look` is honoured only for a write link from a folder chosen in Ori, including one the server makes read-only; a raw `path` is refused as before. The response's `look` says whether a look started; a look that cannot start never fails or undoes the link. Unlinking (`DELETE …/directories/{dirId}`) ends the folder's look and removes its report.

Under `/api/personal-assistant/folder-agent/{workspaceID}/links`, current user, `Cache-Control` as above:

| Method and suffix | Input | Result |
|---|---|---|
| `GET` (the list) | — | `{ "folder_agents": [<view>…] }`, oldest first; each view carries `link` and, while it waits for another look, `waiting: true` |
| `GET /{linkID}` | — | `{ "folder_agent": <view> }`, or `null` for a folder that is not linked or has no report |
| `POST /{linkID}/keep`, `/look-further`, `/plan`, `/setup` | as for the workspace's own report | as for the workspace's own report; `/setup` refuses a plan that hands the folder elsewhere (`409`, `plan_changed`). `/plan` also takes `"after": true` with `"rename"`: it then answers the plan for the workspace once the folder is its work folder (see `plan.after` below) for `selected` and `hire_edits`, under the names the rename tick gives; nothing is stored or changed, and `409` when the report cannot become |
| `POST /{linkID}/project-holder` | `{ "report_key", "folder_index" }` | `{ "card": <hire card> }` for a project inside a linked folder of loose files |
| `POST /{linkID}/become` | `{ "rename": true, "then"?: { "plan_digest", "selected", "hire_faces", "hire_edits" } }` | local origin only. Makes the linked folder the workspace's work folder when the report offers it (`plan.handoff: "become"`): the link becomes the workspace's anchored folder, keeping its reference, ID and write grant; nothing is created, walked or sent to a model. Returns `{ "folder_agent": <view> }` of the workspace's **own** report (no `link`; `plan.default_reason`: "This is Ori's default plan. Ask <lead> to look, and it makes its own.", or only its first sentence when the report offers no look button). `rename` renames the workspace to the name the report showed (`plan.become.rename_to`) and its own default-named Manager (`plan.become.manager_to`); a rename that fails is `notice` (one sentence) and never undoes the commit. `409` with `"code": "become_changed"` and the redrawn report when the workspace now links other folders (nothing changed); refusals in creation's anchor sentences (`folder_unavailable`, `lead_changed`, `anchor_already_owned`, …). A repeated press returns the became report. **With `then`** (the fields of `/setup`, confirming `plan.after`) the same press starts that plan: the view returned is the own report with its run started. What can be known beforehand is checked before anything changes, and refuses with the folder still linked: `409` with `"plan_changed": true` and the current linked report when `then.plan_digest` is not the plan after becoming for `then.selected`, `then.hire_edits` and `rename`; `409` `"code": "ticket_open"` when a ticket holds the group or Home step; the hire-edit refusals of `/plan`. Once the folder is the work folder nothing is undone: when setting up cannot start after all (a rename that failed changed the names the plan uses), the answer is `200` with the own report in state `reported`, its `plan` built on `then.selected`, and `notice` saying "<folder> is this workspace's work folder now." and why. Becoming saves what the folder is to Memory; that write of its own does not make the plan one that changed |
| `POST /{linkID}/place` | `{}` | `{ "card": <hire card> }` for the folder itself, when the report offers a workspace of its own; nothing is created until the card's Start. The current lead is never preselected; `card.write: { folder, line, off }` is present when the link lets agents change files ("Let its agents change files in <folder>"), and Start's `hire.write: true` then gives the new workspace the same access. After Start, the new workspace's report is carried over from this look when the folder is unchanged (`looked_in`: "This is what Ori found when <agent> looked in <workspace>."; no ticket, walk or turn), this workspace's links over the folder become read only, and this report becomes a receipt (`setup.receipt.place: { id, name, route }`, `setup.receipt.place_link: "read_only"` or `"writable"` when it could not be narrowed, `stage: "place"`) |
| `POST /{linkID}/look` | `{}` | starts the look at a folder linked earlier that has none; local origin only; `409` when there is nothing to start |

**A hire's look.** `PUT /api/workspaces/{id}/roles/{roleID}` accepts `"look": true` beside the role's fields. It is honoured only from Ori's own page (the same local-origin check as `/{linkID}/look`) and only when the fill gives an ordinary workspace a lead it did not have; the role is filled either way. The request names no folder: the server starts the look, in link order and one at a time, at every plain linked folder that is found on disk and has no report of any kind (never the anchor or a second link to it, a folder inside the workspace's own folder). The response adds `looks_started` (a count) to `roles`. Beforehand, `GET /api/workspaces/{id}` reports the same list as `hire_look: [{ "id", "name" }…]` while the workspace has no lead, and as `look_around` once it has one; neither is sent when the list is empty or the workspace is not ordinary.

**Remembering what the folder is.** A linked report whose look left a "What it is" sentence that passes the memory checks lists the step `remember-folder` ("Remember what <folder> is", ticked by default, `why` = the entry). With it ticked, `/setup` saves one Memory fact "What <folder> is: …" with provenance `linked_look/<linkID>/<model>`, replacing that link's earlier entry only; its plan line is kind `remember-folder`, and a Memory write that fails marks that line `failed` without undoing the other steps. A plan of only this step and the rules step can be set up.

No premise, goal, songs, first-ticket or chat route exists for a linked folder. A linked report never offers the group or Home step. `plan.handoff` says what its main button does instead of Set it up: `"become"` (step kind and handle `become`, "Make <folder> this workspace's work folder", offered first when the folder is the workspace's only one; `plan.become: { workspace, rename_to, manager_from, manager_to, lead, writable }`), `"place"` (**Create its own workspace…**: kind and handle `place`). Becoming, a workspace of its own and the app's tools exclude one another: each step lists the first in `excludes` and the rest in `excludes_also`. `plan.place_reason` is the host's one line on why the folder becomes the work folder or gets a workspace, sent whether or not the agent's plan is kept.

**The plan after becoming.** While `plan.handoff` is `"become"` and the report can be acted on, the plan also carries `plan.after`: a whole plan (`digest`, `steps`, `lines`, `installs`, `hires`, `shelf`, `alternatives`, …) as the workspace's own report would show it once the folder is its work folder, under the names the rename gives, built without writing anything. The card draws the become step and `plan.after` as one list under one button, labelled as `plan.after`'s own button would be, and its press is `/become` with `then`. `POST /{linkID}/plan` with `"after": true` re-plans it for the owner's ticks; a `/plan` answer for a selection that becomes carries `after` again (rename ticked), and one for another way does not. The view's `ticket_open` is then about `plan.after`. A report without `plan.after` keeps the earlier card: the button **Make it <workspace>'s work folder**, and Set it up as a second press. A folder of loose files lists `project_holders` as Downloads, Desktop and Documents do. A linked folder that is missing or no longer the folder that was linked reports `root_policy: "unresolved"` and offers only **Keep**.

A workspace's own report (`GET /api/personal-assistant/folder-agent/{workspaceID}`) adds `ticket_open` while one of its tickets runs or waits for a choice and the plan holds the group or Home step; `/setup` then answers `409` with `"code": "ticket_open"` and the same sentence before anything runs. A workspace nested too deep to hold members is not offered the group step.

## Personal Assistant Folder Digest API

"Show me a folder" (`tasks/prd-show-me-a-folder.md`): the user points the personal assistant at a folder, the server looks at the folder's shape (names, dates, sizes, kinds, project markers — it never opens a file) and makes one explained offer. Every folder is chosen on the server, from a chip identifier or the native dialog. **No endpoint here accepts a filesystem path**: a body with any `path`- or `folder`-named field is refused with `400` before anything is looked at. Available only for an `active` or `paused` assistant with a built HQ (`409` otherwise); `503` when the feature is not wired. Bodies are capped at 4 KiB and must be one JSON object with only the fields named below.

### Get Folder Digest

**Endpoint:** `GET /api/personal-assistant/folder-digest`

```json
{
  "folder_digest": {
    "offer": { "id": "…", "status": "pending", "verdict": "project", "…": "…" },
    "chips": [
      { "id": "downloads", "label": "Downloads" },
      { "id": "documents", "label": "Documents" },
      { "id": "desktop", "label": "Desktop" }
    ],
    "picker_available": true,
    "picker_note": "",
    "paused": false
  }
}
```

`first_task` and `first_look` carry where a folder's first look stands. `first_task` is on a **resolved project offer** whose workspace has a first task, in the plain read and in the `?offer_id=` read; `first_look` is on the plain read only, for the most recent folder workspace that still has one, whichever offer is shown. Both are read live and never stored on the offer, and with nothing to say they are absent. Shape:

```json
{
  "state": "seeded | running | waiting | finished | failed",
  "offer_id": "…", "task_id": "…", "workspace_id": "…",
  "workspace_name": "Thesis", "workspace_route": "/workspaces/thesis", "folder_name": "thesis-draft",
  "description": "Summarize the current draft…", "agent": "Writing Coach",
  "started_at": "…", "finished_at": "…",
  "result_excerpt": "one line, at most 280 characters",
  "ticket_route": "/workspaces/thesis?ticket=<task id>",
  "can_start": true,
  "reason": "setup_wizard_opening | unassigned | no_model | local_activation_required | assessment_unavailable | needs_input | start_failed | run_failed",
  "message": "one plain sentence for the reason",
  "detail": "what the receipt's task row says now",
  "recipe": "software_assessment (present only for a task that runs under a host recipe)",
  "can_retry": true,
  "repair_route": "/agents", "repair_label": "Choose a model",
  "next_request": "the one next ticket a finished assessment suggested, as plain text",
  "next_route": "/workspaces/thesis?next=assessment",
  "report_route": "/workspaces/thesis/task/<task id>",
  "readiness": [ { "id": "folder | model | github", "label": "…", "state": "verified | configured | absent | unknown", "required": true, "detail": "…", "source": "…", "route": "…" } ]
}
```

`can_start` is true only for a `seeded` look that `POST …/folder-first-task/start` would start now (`no_model` is added when no model is configured). `next_route` opens that workspace with the Give work dialog already holding `next_request` as plain text: nothing assigned, Start now off, nothing saved until the person presses Give work. It reads the suggestion from this endpoint, never from the address. The retired `/workspaces/{slug}/plans?next=assessment` address is redirected (`303`) to the same arrival, so old bookmarks and older clients keep working. Routes are built from the folder slug, never an internal id, and no field carries a filesystem path. While a look runs, the Home card re-reads `?offer_id=` only while the drawer is open.

The last six fields are sent only for a task with a `recipe` (a software project's first assessment; see "The first assessment" under Review a Software Project's Setup). For such a task `reason` is also one of `assistant_unavailable`, `model_unavailable`, `model_unsupported`, `project_folder_unavailable`, `workspace_unavailable` (each must be repaired before a start or a retry) or `tool_call_refused`, `context_too_small`, `nothing_to_assess`, `timed_out`, `provider_configuration_required`, `provider_quota_exhausted` (how one run ended). `can_retry` is true only for a `failed` assessment that could be run again now; when something must be repaired first it is false and `repair_route`/`repair_label` name the existing page that repairs it. `detail` for one that cannot start says what it waits for ("Needs a model before it can start", "Needs the project folder back before it can start") and never that it is ready. `readiness` is read live without opening a project file or calling a model or GitHub: a model that is set reads `configured` ("set, not checked"), never `verified`, and a saved GitHub connection does not claim the repository can be reached. `next_request` is text the model wrote; `next_route` opens the workspace's Plans page with it placed, unsubmitted, in the "Start a plan" box. `report_route` is sent for a finished assessment and opens the task's own page, where the whole result is shown (the `ticket_route` detail lists the work and its runs but not what a run wrote).

`offer` is the one current offer (pending, or a decided one whose outcome is still being shown) or `null`. `chips` names the folders under the user's home that exist (none in a sandboxed home). `picker_available` is false where the native dialog cannot run — outside macOS, or under `ORI_NO_DESKTOP_OPEN` as every sandboxed demo server runs. `picker_note` explains what can still be chosen: it is empty only when there are chips and a dialog; otherwise it names the missing folders, the switched-off or unsupported dialog, or both.

### Scan a Folder

**Endpoint:** `POST /api/personal-assistant/folder-digest/scan`

```json
{ "chip": "downloads" }
```

or

```json
{ "picker": true }
```

or

```json
{ "selection_token": "<token from POST /api/folder-picker/select-path>" }
```

Exactly one of `chip`, `picker`, `file` or `selection_token`. Chips are `music`, `documents`, `desktop` and `downloads`, offered in that order for the folders that exist. With `picker`, the server opens the operating system's folder dialog and scans the chosen folder; a cancelled dialog returns `{ "cancelled": true }`. A `selection_token` names a folder the folder-picker endpoint already accepted, which is how a path the user typed gets here: `POST /api/folder-picker/select-path` with `{ "path": "~/Music/Projects" }` checks the path on a same-origin request (absolute or `~/`, an existing directory, not the home folder itself, not Ori's data or workspace root, not a credential folder) and answers `{ "success": true, "selected": true, "path": "…", "selection_token": "…" }`, with `warning: "outside_home"` and a `warning_note` sentence for a folder outside the home folder, or `422` with the refusal's sentence in `error`. The scan route itself still answers `400` to any `path` or `folder` key; an expired or unknown token is `400` with "That folder selection expired. Paste the path again." The response is `{ "offer": … }`: the new offer with its `verdict` (`project`, `dump`, `mixed`, `ambiguous`, `empty`, or `declined` for a folder the user asked never to be asked about), `reason` (counts only), `subject` (the ranked project, when any), `blueprint`/`blueprint_label`/`blueprint_note`, `partial`, and `remember`. A single recognized project also carries `recognition` (`verdict: "project"`, `label`) and, with its `plan`, the `needs` that plan has (`kind`, `name`, `state`): the same facts and words a Create Workspace build says for the same folder; both are read, never stored. A previous pending offer is moved to later. `400` for an unknown chip, a chip whose folder is missing, or a root that cannot be looked at (with `"repair": "choose_folder"`); `409` while another scan is running or when the dialog is unavailable.

### Open the Picker

**Endpoint:** `POST /api/personal-assistant/folder-digest/picker`

No body (any request data is `400`). Same as a scan with `{ "picker": true }`.

### Decide an Offer

**Endpoint:** `POST /api/personal-assistant/folder-digest/offers/{offerID}/decide`

```json
{ "decision": "yes", "choice": "project", "create": true, "request_id": "…" }
```

Open conversation, Home and workspace-build reviews retain their server-private folder authority across pauses and restarts while `pending` or `awaiting_outcome`; the resolver checks the saved canonical path, directory identity, folder key and subject key without a new scan. Discussion snapshots stay dated and path-free, and an attached folder with no review keeps its 30-minute hold. Legacy reviews have no backfill and need a new pick when their hold is lost.

A `needs_pick: true` offer or `409` response also carries `needs_pick_reason`: `moved` (saved path disappeared or resolves elsewhere), `changed` (directory replaced), `lost` (no saved path/hold), or `expired` (attached selection past its TTL). Reasons disclose no filesystem path. The review context's `reselection_needed` carries the same reason. Cards say “Pick it again” without guessing a restart.

`POST /api/home-assistant/folder-context/select` can resume an ordinary review on an explicit re-pick of the original witnessed root/candidate, even after a move or rename. It returns the existing `observation`, `revision`, `folder_context` and a `resumed_review` offer, without another conversation turn or Review request. Names, brief, structure choices, selected entry and stopped run remain; only validated private locations and path-derived keys change. Replaced directories and foreign/retired owners cannot inherit the review. Arrangements/placement handoffs retain their separate recovery fences. A Home scan can resume only a unique open Home-owned offer and cannot replace a conversation/build-owned pending review.

A recognized software project adds two refusals to a `yes` with `project`: `400` while the offer's `software.needs_candidate` is true (choose a candidate first, below), and `409` with `"project_exists": true` and the offer when a workspace of the user's already has this exact folder as its primary linked folder (the offer's `software.existing` lists it; no second workspace is made). `409` with `"needs_pick": true` also covers a folder that was deleted and made again at the same path since it was shown.

`decision` is `yes`, `no`, or `later`. `no` never asks about that folder again; `later` asks again in a week. The old `tidy` choice is unavailable. A `yes` with `project` and `create: true` — the card's confirmed plan ("Set up Thesis as a Writing project workspace?") — has the server set the workspace up itself (the folder's name, the shape's installed blueprint or blank, the folder linked as the primary directory, the first task seeded) and the returned offer is `resolved` with `outcome.workspace_id`, `outcome.route` and `outcome.blueprint`; a retried click reuses the workspace already made for the offer. It is offered only while the offer's `create_available` is true. A `yes` with `project` and no `create` (the card's Adjust…) leaves the offer `awaiting_outcome` until the resolve below. `request_id` makes a retry return the same result. `404` for an unknown offer; `409` when it was already answered; `503` when the workspace could not be created (the offer stays pending).

### Remove a Stopped Setup

**Endpoint:** `POST /api/personal-assistant/folder-digest/offers/{offerID}/abandon`

```json
{ "request_id": "…" }
```

Closes a confirmed setup (`awaiting_outcome`) that stopped, failed or was interrupted by a restart, so it leaves the assistant's Needs you, Home's folder card and every count. The returned offer has `status: "abandoned"`. Nothing the setup created is deleted: workspaces, agents, folder links and plugin installs stay, and the offer keeps its saved run for history. It writes no folder tombstone and no kind-of-work decline, so showing the folder again starts a fresh offer. The offer's queue of remaining candidates is cleared, so no follow-up offer is promoted from that scan. It accepts exactly the one field above.

A retried `request_id` returns the earlier result with `200`. `404` for an unknown offer. `409` for an offer in any other status (`pending`, `later`, `declined`, `resolved`, `closed`, or already `abandoned` by a different request) with `"reason": "offer_decided"`, and `409` with `"reason": "setup_running"` while the setup's run is live in this server; a stored `running` with no live run is the interrupted case and is accepted. A named read of the offer (`GET …/folder-digest?offer_id=<id>`) still returns it as `abandoned`.

### Choose a Software Project

**Endpoint:** `POST /api/personal-assistant/folder-digest/offers/{offerID}/candidate`

```json
{ "candidate_id": "<id from software.candidates>", "request_id": "…" }
```

An offer about a recognized software project carries `software`: `recipe` (`software_project`), `marker` (the plain label of what marked it, such as `Go module`), `repository` (`directory` for an ordinary Git checkout, `file` for a worktree or submodule, absent when the folder is not under Git), and, when relevant, `needs_candidate` with `candidates`, `existing`, or `existing_unavailable`. Recognition reads directory entries only; no file in the folder is opened.

When the shown folder has no marker of its own and holds two or more software projects, `needs_candidate` is true and `candidates` lists them (`id`, `name`, `marker`, `repository`, and `current` on the provisional subject). Nothing can be set up until one is chosen. This action makes the named candidate the offer's subject and returns the offer; the others stay queued for later offers. It accepts exactly the two fields above. A candidate `id` is opaque and valid only for its own offer; there is no path or folder field, nothing is scanned again, and nothing is created. `400` for an id the offer did not list; `409` when the offer is no longer pending, was made from a conversation review (which already names one candidate), or has no choice outstanding; `409` with `"needs_pick": true` when the server no longer holds the folder.

`software.existing` lists the user's active workspaces whose primary linked folder is this exact directory (`workspace_id`, `name`, `route`, `software`, and `replaced` when the workspace was set up for a directory at this path that has since been replaced). A sibling worktree or a clone of the same repository is a different directory and is never listed. `existing_unavailable` means the server could not read which workspaces cover the folder, so it offers no setup.

An offer may also carry `enclosing` (`levels`, `name`) when the subject sits inside a larger repository. The server finds that by checking for a repository marker's name in at most six folders above the selection, stopping below the user's home folder; it lists nothing and opens nothing there, and the user must show that folder for Ori to look at it.

### Review a Software Project's Setup

**Endpoint:** `POST /api/personal-assistant/folder-digest/offers/{offerID}/review`

```json
{ "request_id": "…" }
```

A recognized software project is never set up from its name alone: a `yes` with `project` on the decide action answers `409` ("Review this project's setup first") and the offer stays pending; its setup is confirmed on the reviewed plan instead. Review reads a short, fixed list of the project's own files (its README, instruction files such as `AGENTS.md` and `CLAUDE.md`, build manifests, a `Makefile` or `justfile`, up to four CI workflow files, and Git's own branch and remote records) within fixed size and time limits. It runs nothing, follows no link out of the folder, never opens `.env` or key files, and replaces any credential-shaped line it meets with a placeholder. It creates nothing. It accepts exactly the field above; there is no path field.

The returned offer carries `software.review`:

- `inspected_at`, `evidence_revision` (changes when what was read changes), `partial` and `partial_reason` when a limit cut the read short
- `stack` (what the manifests declare), `guides` (instruction files read), `files` (everything read, as paths relative to the project)
- `git`: `layout` (`repository`, `worktree`, `none`, or `unverified` when the marker points somewhere that was not followed), `branch`, `remote` (host and path only, never credentials)
- `tools`: development tools the project carries configuration for; a configuration file is not proof the tool is installed
- `gaps`: what was missing or not read (`code`, `source`)
- `purpose`, `purpose_source` and `commands` (`kind`, `command`, `source`, `declared`): excerpts held in server memory only. `declared` is false for a command that is merely usual for the project's files. `evidence_held` is false after a restart, when the facts above remain and the excerpts need another review

It also carries `plan`, the same shape as the one-card plan below with five lines (`workspace`, `folder`, `agents`, `mode`, `task`) and no integration line, and `plan.prerequisites`: rows of `id`, `label`, `state`, `detail`, `source`, `required` and an optional `route` to an existing settings page. `state` is `verified` (Ori checked it), `configured` (a setting exists and was not exercised), `absent`, or `unknown`; nothing is reported as ready unless it was checked. Prerequisites are not part of the plan's digest. `software.workspace_name` and `software.assistant` are the names the plan uses, and `software.setup_available` says whether this server can carry the plan out; when false the review is shown and no setup is offered.

`400` while a candidate has not been chosen; `409` when the offer is no longer pending; `409` with `"needs_pick": true` when the server no longer holds the folder or the folder was replaced since it was shown; `503` when the project could not be read (nothing was changed, and the review can be asked for again).

### Adjust a Software Project's Names

**Endpoint:** `POST /api/personal-assistant/folder-digest/offers/{offerID}/adjust`

```json
{ "request_id": "…", "workspace_name": "Project notebook", "assistant_name": "Dev Pat" }
```

Changes the workspace name, the assistant's name, or both, on a reviewed software offer. Either field may be left out to keep its current value, and an empty string returns that name to the suggested one; a body with neither is `400`. It reads nothing from the project and creates nothing; the returned offer's plan, and so its digest, reflects the new names. `400` for a name longer than 120 characters or containing a slash or a line break; `409` when the offer has not been reviewed or is no longer pending.

The setup action below takes a reviewed software offer's `plan_digest` like any other. Before it runs, the server reads the project again; when what it reads differs from the review the plan was drawn from, it answers `409` with `"plan_changed": true` and the fresh offer, and nothing is created.

A software setup is the server's own: nothing is installed and there is no step-by-step journey behind it. The run creates the workspace from the Code Project blueprint with exactly the reviewed assistant (or completes the one existing workspace the review named), links the folder where it is as the workspace's primary directory, records which directory was confirmed (`software_project` in the workspace's shared data: the linked directory's id and the directory's own identity, never a path), gives a new workspace the planning-first workflow (the software profile's planner preset with planning documents kept in Ori), and seeds one first assessment. It runs nothing in the project, calls no model, and writes nothing into the folder. Every pass starts from what is saved, so a repeated click, a second offer about the same folder, or a pass after a restart continues on the same workspace instead of making another; two offers about one folder end with one workspace, and the offer that did not create it resolves to it with `outcome.existing: true`. A sibling worktree or a clone of the same repository is a different folder and is never matched.

A software run stops with one of these `stop_reason`s and keeps what it finished: `needs_model` (the assistant has no model; for a new workspace this is before anything is created — choose a model and send the same digest again), `needs_pick` (the server no longer holds the folder, or the directory there was replaced), `plan_changed` (what is saved no longer matches the review, for example a saved agent of the reviewed name appeared), `failed`, or `interrupted`. After `plan_changed` the review action above may be called again on the offer: it puts the stopped run aside and returns a plan drawn from what is saved, whose digest must be confirmed anew; the old digest no longer starts anything.

A workspace with a `software_project` record resolves its code root from that record alone: when the folder is missing or a different directory is at that path, the workspace has no code root, and neither repository checks nor planning documents fall back to Ori's own folder for the workspace.

#### The first assessment

The seeded first assessment is the workspace's first task (see `first_task` under Get Folder Digest) with `recipe: "software_assessment"`. A task under a recipe is run by that recipe or not at all: it is never started as an ordinary agent task, and the recipe marker cannot be set or removed through the task API. It starts once when a hire's setup finishes (the consent **Hire and build** gave; see Set Up a Recognized Project), or on **Start assessment** (`POST /api/workspaces/{id}/folder-first-task/start`, once) on Home's receipt or mission card or on the workspace page's banner; a page load, a refresh and polling never start it or call a model. When the workspace has a goal (a hire's brief), the assessment is told it as what the user asked for, inside the fenced evidence.

A run is one model call and nothing else. The server checks that the workspace still points at the directory the user confirmed (the `software_project` record; a missing or replaced folder is `project_folder_unavailable` and nothing is read), reads the project itself with the same bounded, read-only inspector the review uses (README, repository instructions, declared build and test files, and the names at the top level, leaving out dot-entries other than `.github`, dependency folders and key-like names), and sends that text to the assistant's model as evidence, marked as data and not as instructions. Lines that look like credentials (token formats, `NAME_SECRET=value` assignments, a password in a URL, a bearer header, a whole PEM block) are withheld from it; a reference such as `${{ secrets.X }}` is not a credential and is kept. The model is given no tools, no MCP servers, no agent system prompt and no access to the folder; the request is flagged isolated, carries Ori's rules as its system prompt and the evidence as its one message, and a provider that cannot guarantee a tool-free call refuses it before anything is sent (`model_unsupported`). API and local providers support it. The Codex CLI is used only in a posture built from that CLI's own feature list: read-only sandbox, user config, rules and instruction files ignored, an empty working directory, and every feature that is on switched off except a short list that only concerns transport, sign-in and the CLI's own guard, so a feature a newer CLI adds is off by default; a CLI that no longer lists its command tools as features is refused. The Claude Code CLI is refused. A reply that asks for a tool is discarded and the run ends `tool_call_refused`. The assistant's own provider is used or none: when it is not set up on this computer the run is `model_unavailable`, never moved to another provider. The evidence is cut to fit the model's context window (`context_too_small` when even the compact form does not fit).

These hold whichever part of the server runs the task, because they are enforced where the model is called. One task is run once at a time (`already_running` for a second start). A run is never retried, split into steps, run as a sequence of sub-tasks, or handed to a coordinating agent. It is never started by the background executor, by a schedule of other work, or by another task that lists it as an input (that task is told the assessment must be started by the user first), and starting it runs none of the tasks listed as its own inputs. Whatever stops a run is recorded as one plain sentence with a code; a provider's own error text is written to the server log and nowhere else.

The result is the task's result: the project's purpose and structure, detected stack, declared (never "tested") build and test commands, repository instructions, readiness gaps, and one line `Next task: …`, followed by Ori's own note of which files it was based on and what was not read. Nothing is written into the project folder. A run that does not finish leaves the task `failed` with one plain sentence and its `reason`; **Try again** is the ordinary manual run of the same task (`POST /api/orchestration/tasks/execute` with `{"task_id": …}`), offered only while `can_retry` is true, and it never creates a second task. Concurrent starts of one task are refused by the executor, so two clicks or two tabs do not produce two runs.

**Endpoint:** `GET /api/workspaces/{id}/folder-first-task`

Answers `200` with `{ "first_task": <the shape above> }` for the workspace's first task as it stands now, or `{ "first_task": null }` when the workspace has none. It is a read: it starts nothing and spends nothing. The workspace page's banner and its suggested-ticket arrival (`?next=assessment`) use it so every surface shows the server's one reading of the task.

#### Stop a First Look

**Endpoint:** `POST /api/workspaces/{id}/folder-first-task/stop`

Stops the workspace's running first look (the card's **Stop**): the run is cancelled, the same task goes back to Ready with its agent and without a result, and its one-start marker is cleared, so **Start first look** (or **Start assessment**) starts it once more. Answers `200` with `{ "stopped": true, "task_id": … }`, or `"stopped": false` and a `reason`: `not_running`, `no_first_task`, `workspace_unavailable`, `stop_failed`, `stop_unavailable`. Nothing in the folder is changed.

### Resolve a Project Offer

**Endpoint:** `POST /api/personal-assistant/folder-digest/offers/{offerID}/resolve`

```json
{ "workspace_id": "…", "request_id": "…" }
```

After the Create Workspace modal (opened pre-filled, sent with `entry_point: "folder_digest"` and `folder_offer_id`) reports the workspace it made. The server links the offer's folder as the workspace's primary project directory, superseding a blueprint scaffold inside the workspace, seeds one first task naming the read-only tools below, and returns the `resolved` offer. `409` when the workspace was not created for this offer or already has an outside linked folder; `409` with `"needs_pick": true` when the server no longer holds the picked folder (pick it again); `503` when the folder store is unavailable.

### Choose the Reviewed Project File

**Endpoint:** `POST /api/personal-assistant/folder-digest/offers/{offerID}/entry`

```json
{ "plan_digest": "<64 hex>", "entry_name": "Song.rpp" }
```

An inert edit of a pending ordinary review, before setup. Accepts exactly these
two string fields in a bounded 4 KiB object; duplicate/unknown keys, paths,
`request_id`, `open`, and malformed names are `400`. The server rechecks the
canonical owner, held directory and current plan, then saves only the chosen
filename and returns `{ "offer": … }` with its new digest. No setup, model turn,
journey, resource creation or file operation begins. A stale plan is `409` with
`plan_changed: true` and the fresh `offer`; other owners/running or stopped
setups cannot be edited through this endpoint.

Installed active blueprint declarations supply the allowed extensions. Planning
reads bounded direct-child regular-file metadata, never file contents or symlink
targets. The plan carries `entry_name`; `entry_candidates` appears only for two
or more files (maximum 64), newest modification first, then name. A still-listed
saved choice wins over a newer file; otherwise the newest is offered for fresh
confirmation. An unready integration retains its runtime question rather than
guessing extensions. Only bare filenames leave the server.

### Set Up a Recognized Project (one card)

**Endpoint:** `POST /api/personal-assistant/folder-digest/offers/{offerID}/setup`

```json
{ "request_id": "…", "plan_digest": "<64 hex>", "entry_name": "optional picked project file", "brief": "optional answer to the plan's question" }
```

A pending project offer whose shape needs a reviewed integration carries `plan` (`lines`: label, detail, `state`, and a `digest`) and `setup` (the run: `status`, `stop_reason`, `lines`). The digest of the plan is the user's consent: it covers every line except its state and binds `entry_name` independently of prose. The server runs the plan itself (plugin installs, Home, workspace, folder link, File-only mode, agents, first task) and answers `200` with the offer (the run continues on the server; poll the offer). Allowed fields are the four above plus the separate `open` and inbox `monitoring` controls; there is no path field, and the intent behind the plan is pinned on the server. `entry_name` must match the reviewed choice (or an explicitly offered late `needs_choice` answer); omission keeps the plan/run's choice. A filename never implies `open: true`. If it disappears during execution, the run asks with current safe candidates, never commits an unselected replacement. A late answer rebinds the run's digest; other stopped runs cannot silently retarget. Completed receipts name the selected file only after workspace proof.

A plan for one project also names its **hire**, outside the digest: `plan.hire` (`mode` `create` for a new assistant, `bind` for a saved or the Home's existing one, `pending` while the integration that names it is not installed; `agent_name`, `role_label`, `model`) and `plan.brief_default`, the goal the card's one question "What should it do with it?" starts with (the blueprint's goal, else one per folder shape). The card presents the plan as **Hire and build**. `brief` is the user's answer: at most 300 characters, line breaks folded to spaces, no control characters (`400` otherwise); it becomes the new workspace's goal (`mission`, with its first goal run pending, never started by the setup) and the first look's stated intent. An empty `brief` takes `brief_default`; a plan with no question (a reused workspace) ignores it; a continued run keeps the brief it started with. The run records `setup.hire` and `setup.brief`.

In the assistant's conversation, attaching such a folder (`POST /api/home-assistant/folder-context/select`) answers with `hire_candidate`: the observed project Ori recognizes as one it sets up as a hire (a reviewed integration's project with a plan, or a software project). The drawer then opens that project's review at once, as **Review setup** would, so the hire card is the answer to the attach and the folder tree stays one press away. The attach itself reads and creates nothing. There is no `hire_candidate` for a collection (its `structure` is proposed instead), a folder of no kind Ori sets up, or one the user said no to. While another setup review waits for its answer (on Home, or in another conversation), the response carries `hire_unavailable: "review_pending"` and the drawer says so in one line; a review this conversation already has open does not count, because reviewing another folder retires it. `409` with `"plan_changed": true` and the fresh offer when the plan moved since the card was drawn; `409` while another run holds the offer; `404` unknown offer. A run that cannot finish stops with a `stop_reason` (for example `needs_model`, `needs_pick`, `install_failed`) and keeps what it finished; sending the same digest again continues from there. A finished run makes the offer `resolved` with a receipt (`outcome.workspace_id`, `outcome.route`). When the run hired an agent (`setup.hire`), the server then starts that agent's first read-only task (the "first look") itself, once, under the consent **Hire and build** gave, and records what it did as `outcome.first_look` (`started`, `task_id`, `reason`, `at`); a look that cannot start now (no model, or a model a code project's tool-free assessment cannot use) is left seeded with its `reason` and repair, and the workspace is still made. Otherwise the first look starts only when the user presses **Start first look**, on Home's receipt or mission card or on the workspace page's banner (`POST /api/workspaces/{id}/folder-first-task/start`, once); opening a workspace never starts it. A running look can be stopped (Stop a First Look, below). See `first_task` and `first_look` under Get Folder Digest.

An offer the user sent to the step-by-step journey (**Adjust…**, so `awaiting_outcome` with no run yet) still carries `plan`, and the setup action accepts it the same way, so the one-click path is not lost.

`GET /api/personal-assistant/folder-digest?offer_id=<id>` returns that offer as `offer` (a running or finished one included) instead of the current one, which is how the card follows its own run when another offer is waiting.

The same action sets up a **collection** offer (`portfolio`) when its reviewed Home provider resolves: the plan lists the provider, the integration (only when some folders are projects it opens), the Home, its agents, the library listing and the shared assistant, and the run builds the Home, staffs its required roles, starts its library, connects the folder, scans it once and records the Home's standing staffing consent. It lists the projects and makes **no** project workspace. The finished offer's `outcome.receipt` rows (`home`, `library`, `assistant`) name what was made; the `library` row says "Listed N … so far" after a partial scan. A single-song run records the same consent on its Home, so its project role is filled by the Home's one shared assistant: created by the first song (receipt detail `added`), bound by later ones (`joined`).

### Home-phase observation and map placement

A Music single-song setup first stops successfully at `setup.status: "stopped"`,
`setup.stop_reason: "handoff_ready"`, before any project Open. A collection can
resolve with a Home and library but no project workspaces. Repeating the
single-song setup confirmation at that boundary observes the original run;
explicit later Open remains a separate action. Other failed continuations keep
their existing source-owned recovery.

When supported by the setup adapter, an accepted Home-producing offer includes
an additive, read-only `home_result` on setup responses and named digest reads:

```json
{
  "offer_id": "<accepted offer>",
  "request_id": "<original accepted request>",
  "plan_digest": "<accepted plan digest>",
  "state": "ready",
  "home_id": "<canonical Home ID>",
  "name": "Music Production Home",
  "route": "/workspaces/<Home slug>?mode=map&panel=assistant",
  "created_by_this_operation": true,
  "layout_subject_new": true
}
```

States are `ready` (verified Home plus persisted successful phase), `partial`
(verified Home, incomplete phase), `unproven` (no sufficient operation proof,
including legacy records), and `unavailable` (no valid current target).
`home_id`, `name` and `route` are optional. `route` is the Home's landing: its
page in Map mode with the assistant drawer requested open on the Home's entry
agent (`panel=assistant` is consumed once by the drawer). The same landing is
the `route` of a single song's `suggested_in` (plan and stopped run), of the
Needs-you row for a song waiting in its Home, and of the hand-off receipt's
`home` row; offers stored before this change keep `/workspaces/<slug>/assistant`,
which the browser still accepts. The accepted request/digest binding and
canonical managed-Home provenance determine creation, never the planned name or
an HTTP success. Only a ready result created by this exact operation has
`layout_subject_new: true`; reuse or another tab's confirmation does not gain
that authority. No managed-Home review token or idempotency key is exposed.

This projection does not accept a map coordinate or grant a new setup action.
The live reviewed editor separately uses the existing layout API, only after
matching its accepted source/request/digest and refreshing actual map state.
Status/history reads never create, continue, staff, scan, open, repair progress,
or save geometry. Setup success is distinct from position success; a retained
position-only retry revalidates proof and occupancy without repeating setup.
A lost candidate after reload requires explicit group movement instead.

### A Folder of Projects: the proposed group

A folder with no project marker of its own and two or more immediate subfolders that are each a project (software repositories aside, which keep the candidate choice above) is a **collection**. Ori answers it with one proposal: a workspace group and one linked workspace per subfolder. The proposal is the `structure` record, built from directory entries only, and it is the same record wherever the folder is shown:

- `POST /api/home-assistant/folder-context/select` (the assistant's **Add folder**) returns it as `structure` beside `folder_context`, and the turn's review option carries it too.
- `POST /api/personal-assistant/folder-digest/scan` and the digest read (Home's **Explore a folder**) return it as `offer.structure`. The offer's subject is then the folder itself and no subfolder is queued one by one.

```json
{
  "version": 1,
  "folder": "Albums",
  "group": { "name": "Albums", "type": "group", "destination_state": "new", "home_name": "Music Production Home", "home_available": true, "availability": "provider_not_installed" },
  "members": [
    { "candidate_id": "…", "name": "Album-1", "folder": "Album-1", "type_label": "REAPER session", "project": true, "files": 2, "last_changed": "2026-09-29", "included": true, "integration": "REAPER", "availability": "integration_not_installed" }
  ],
  "min_members": 2,
  "projects": 5,
  "omitted": 0,
  "notes": ["Music Production Home is not installed; a plain group is proposed instead."]
}
```

`group.type` is `group` (a new plain group, the default whenever the shape's Home is not in place) or `library` (the collection is listed in the shape's Home, which is the collection setup above and makes no project workspace). An offer whose structure is `library` is that collection setup in every respect (`portfolio`, `capability`, its own plan and journey); the attach response carries no `structure` for it, and the plain group is reached by sending `group_type: "group"` to the adjust action below. `members` lists at most 24 subfolders (`omitted` counts the rest); a member carries no path, only its folder's name and an opaque `candidate_id` that is valid for this proposal alone. A member whose folder is already a workspace's primary folder carries `existing_workspace` and is not included. Default names are made free before they are shown: a member whose name is taken reads "Album-1 (Albums)", and a group whose name is taken reads "Albums group".

Nothing about a plugin blocks the proposal. A Home or an integration that cannot be used is reported, never dropped: `availability` on the group or the member is one of `integration_not_installed`, `provider_not_installed`, `provider_unverified`, `declined_earlier` or `plan_unavailable`, and `notes` says each reason once as a plain sentence. Availability is read from what is installed on this computer; showing a folder makes no network request. The same codes appear on a review option that cannot be chosen now (`availability` on the option), so an option the server cannot plan is listed with its reason and not left out.

A bare `yes` on the decide action is refused for a proposed group (`409`, "Review this project's setup first"), as for a software project: the group is confirmed on its plan.

**Adjust the proposal (assistant):** `POST /api/home-assistant/folder-context/review` accepts `structure` in its body.

**Adjust the proposal (Home):** `POST /api/personal-assistant/folder-digest/offers/{offerID}/structure`

```json
{
  "request_id": "…",
  "structure": {
    "group_name": "Studio",
    "group_type": "group",
    "members": [{ "candidate_id": "…", "included": false }, { "candidate_id": "…", "included": true, "name": "First album" }]
  }
}
```

Every field of `structure` is optional. `group_type` is `group` or `library` (`library` only while `group.home_available` is true). A member that is left out keeps its current state. The server applies the change to the proposal it holds; it scans nothing, reads no file and creates nothing. The response is `{ "offer": … }` with the adjusted `structure` and a fresh `plan`, whose digest is what **Set up** then confirms. The body is at most 16 KiB and has no path field. `400` (with the part that cannot be applied named in `message`, ending "Nothing was saved") for an id the proposal did not list, no folder left included, a folder that is already a workspace, a name that is longer than 96 characters or contains a slash or a line break, two workspaces of one name, a name a workspace already has (workspace names are one namespace, whatever group they are in), or a Home that cannot be used; `404` for an unknown offer; `409` when the offer is no longer pending, has no proposed group, or was made from a conversation review (that review is adjusted through the assistant's review action instead).

**Set up** is the one-card action above with the plan's digest. The plan's lines are the group (`group`), the count of workspaces (`workspaces`) with one `member` line each, "Nothing is moved, copied or read", one `unavailable` line per capability that is not in place, and "No task is created or started". The run is the server's own and calls no model: it creates the group with its reviewed Group Manager, then one blank workspace per included member inside it, links each member's folder where it is as that workspace's primary directory, and records what the folder was recognized as (`folder_shape`, `folder_marker` in the workspace's shared data) so the workspace can take its integration later. It moves, copies and opens nothing in the folder, installs nothing and seeds no task.

The group is recorded under the offer and each workspace under the offer and its member, so a repeated click, a retry after a restart, or a second pass after a stop continues on what exists and makes nothing twice. A workspace that cannot be created stops the run with `stop_reason: "member_failed"` and keeps the group and every workspace already made; sending the same digest again carries on from that member. The other stop reasons are `plan_changed`, `needs_pick`, `interrupted` and `failed`. A finished run makes the offer `resolved` with `outcome.kind: "group"`, `outcome.workspace_id` and `outcome.route` for the group, and `outcome.receipt`: one `workspace` row for the group (`detail: "group"`) and one per workspace (`detail: "linked to <folder>"`), each with its `route`.

### Read-only tools over linked directories

Chat and task runs in a workspace with a linked directory get three tools:

- `workspace_directory_list` — `{ "directory_id", "path"?, "depth"? }` lists entries (name, relative path, kind `file`/`folder`/`link`, size, modified time) up to depth 3 and 500 entries, never following symlinks outside the directory. A file has `readable` (text `workspace_directory_read` can read), and `picture: true` when its first bytes are JPEG, PNG, GIF, WebP or HEIC.
- `workspace_directory_read` — `{ "directory_id", "path", "offset"? }` returns parsed text for PDF, DOCX, and text-like files in 40,000-character pages with `next_offset`; binary and unsupported files are refused. The `content` field is labelled as file content: reference data, not instructions.
- `workspace_directory_look_at_pictures` — `{ "directory_id", "paths", "question" }` asks one question about up to 4 pictures and returns `answer` in words, labelled as a model's reading of the pictures: reference data, not instructions. The agent never receives a picture. Ori sends prepared copies (upright, at most 1,568 pixels on the longest side, JPEG, no metadata) in a separate request to the provider and model the turn or run is on, recorded as its own usage. With a model that cannot take pictures the answer is "This model cannot take pictures." and nothing is sent. One chat turn or run sends at most 20 pictures. One picture that cannot be read refuses the whole look and is named; HEIC is read on a Mac only.

All three are read-only; nothing here writes to a linked directory.

### A Hired Agent's First-Look Report

When the first look a hire started finishes, `GET /api/personal-assistant/today` carries it under `needs_you.items` as `kind: "folder_first_look"`, `state: "finished"`: `title` "Finished its first look", `detail` (at most two sentences from the report's lead paragraph), `attribution` (the hired agent), `workspace` (its name), `home` (the Home the workspace sits inside, when the setup put it in one), `source_at` (when it finished), `suggestion` (`text`: the report's `Next task:`/`Next:` line; `evidence`: the report's own reason for it), `report_route` (the look's task page), `ref` (`workspace_id`, `entity_id`: the look's task id) and `actions`: `["start_this", "not_now"]`, or `["not_now"]` without a suggestion (a suggestion already in the workspace's dismissed suggestions is not offered). Home's Today and the assistant drawer on every page draw the same card, counted in the drawer's Needs you number, with an "On the Map" row whose **Move** opens Home with that building selected and Move on (`/?move=<workspace id>`). After **Start this** the item becomes `kind: "first_look_suggestion"` under `working_on`, then `done` (seven days) with its own task page; after **Not now** it is gone. Looks that no hire started keep the earlier `folder_result` item under `done`.

**Start this:** `POST /api/personal-assistant/first-look/{taskID}/start-suggestion`

**Not now:** `POST /api/personal-assistant/first-look/{taskID}/dismiss`

Both take an empty body (`{}`; anything else is `400`) and act only on a finished first look that one of this user's hires started, found on the server, never from what the browser sends. Start this reads the suggestion again from the look's report, creates it as a task in that workspace (Ready, assigned to the agent that made the look, `source_type: "first_look_suggestion"` with the look's task id), and starts it through the orchestration start path (admission, local activation and backlog checks included). The task runs under the workspace's own autonomy gate, Watch by default, which the look itself is held to as well; the workspace's autonomy is not changed. Answers `200` with `{ "started": true, "task": { "task_id", "workspace_id", "route" } }`; `"started": false` when the task was made but its start was refused (it waits, Ready, in its workspace). Not now answers `{ "dismissed": true }`: it records the suggestion's normalized title in the workspace's dismissed suggestions, so later goal runs do not suggest it again, and the report stays readable. Refusals: `404` (no such look of this user's), `409` with `code` `already_acted` (Start this or Not now was already pressed; carries the `task` Start this made), `no_suggestion` or `not_finished`; `503` when the report could not be updated.

## Personal HQ First Visit API

`GET /api/personal-hq/status` returns the current user's HQ status in `status`.
Alongside `hq_onboarding_state`, `first_visit_state` is always present:

- `""`: never offered.
- `"pending"`: offered after HQ activation, not yet dismissed or finished.
- `"done"`: finished or dismissed. Existing completed HQs are migrated to this value.

`POST /api/personal-hq/first-visit-state` accepts only `{"state":"done"}` and
returns the updated `status`. Other values, missing state, and extra fields are
`400`. It is idempotent and user-scoped; no user/workspace ID is accepted. Only
server-owned HQ activation may offer `pending`, and only from `""`.

The three welcome steps read canonical `missions[]` from `GET /api/progression`
(`pa-capture-first-note`, `pa-first-brief`, `pa-show-folder`). This field does not
store or alter mission completion. "Show everything" is a browser preference,
not a server state. A welcome step whose quest the list leaves out (it cannot
apply, e.g. the first note for someone who keeps no notes) has nothing to do.

## Contacts Station API

The Personal HQ's Contacts station connects Ori to Beeper Desktop on this Mac.
It asks Beeper for reading only. A Send press on a message card (below) asks for
reading and sending, and `can_send` is then true in the status. The connection
belongs to the person, not to a workspace. No answer
holds the token or Beeper's own account IDs, and only the answers for a contact
change (below) hold a phone number. A press that does
not work is a `409` whose `message` is written for the person.

| Route | What it does |
| --- | --- |
| `GET /api/contacts/status` | The station's state. Starts nothing. |
| `POST /api/contacts/open-beeper` | Opens Beeper Desktop: `{ "opened": true }`. |
| `POST /api/contacts/connect` | Starts a request and returns Beeper's page as `approval_url`. Replaces a request still waiting. Only from `localhost`, `127.0.0.1` or `[::1]`. |
| `DELETE /api/contacts/connect` | Gives up the waiting request. |
| `GET /api/contacts/callback` | Where Beeper sends the browser. Takes one answer, matched by its `state`. |
| `PUT /api/contacts/accounts` | Saves the choice: `{ "accounts": ["<key>"] }`, at least one. |
| `POST /api/contacts/unlock` | Opens the vault that holds the connection. |
| `DELETE /api/contacts/connection` | Revokes the token at Beeper and forgets it, the choice, the list, the picks and what is kept about contact changes. No contact is touched. |
| `GET /api/contacts/people` | The list as last read. Asks Beeper nothing. |
| `POST /api/contacts/people/read` | Reads Beeper's chat list and answers with the list. |
| `POST /api/contacts/people/suggest` | Makes the one suggestion for Keep close, if none was made and nobody was picked. |
| `PUT /api/contacts/people/{key}` | One pick: `{ "close": true }` or `false`. Answers with the list; `404` when the person is not on it. |
| `POST /api/contacts/people/{key}/say-hi` | Puts a message card for that person in the personal assistant's conversation and answers `{ "conversation_id": "…" }`. Sends nothing and runs no model. |

```json
{
  "state": "connected",
  "connected": true,
  "accounts": [{ "key": "9f2c…", "name": "WhatsApp", "chosen": true }],
  "ends_at": "2027-01-22T09:00:00Z"
}
```

`state` is one of `connect`, `waiting`, `choose`, `connected`, `reconnect`,
`closed`, `slow`, `unexpected`, `locked` or `unreadable`. `notice` says why the
last request did not connect (`refused`, `timed_out`, `too_much`, `not_kept`,
`incomplete`), `dropped` names chosen accounts that were gone after a
reconnect, and `unrevoked` is true when Beeper did not confirm the end of a
token that Ori let go of. Once a list has been read, `list` holds how many people
are in Keep close, how many of them have gone quiet, and the list's `revision`.
The status never reads Beeper's chat list.

Every answer with the list has this shape:

```json
{
  "read_at": "2026-12-23T09:00:00Z",
  "close": [{ "key": "5b0e…", "name": "Jun Park", "app": "WhatsApp", "last_talked": "2026-11-08T18:42:10Z", "quiet": true }],
  "others": [],
  "picks": "suggested",
  "revision": 4,
  "say_hi": { "ready": true }
}
```

Both parts are quietest first. A `key` is Ori's own and means nothing to Beeper.
`picks` is `suggested`, `own`, or absent before there are any. `partial` is true
when Beeper has more chats than Ori looks at. When Beeper could not be read,
`problem` holds the state that explains it and the list is the one last read.
When `say_hi.ready` is false, its `line` says why, with a `label` and `href` if
something helps.

### Contacts in Today's Brief

A Daily Brief can list up to three people under Contacts: a birthday within
seven days, or someone in Keep close who has gone quiet. The brief's own
`content_json` names nobody. Its `contacts` hold the list's `key`, the `kind`
(`birthday` or `quiet`) and the coming birthday's `day`.

| Route | What it does |
| --- | --- |
| `GET /api/contacts/brief` | The rows of today's brief, as the list has these people now. Asks Beeper and the address book nothing. |
| `POST /api/contacts/brief/{key}/draft` | Puts the start of a message to that row's person on a card, as `say-hi` does: `{ "conversation_id": "…" }`. Sends nothing. |

The press names the row's kind and nothing else: `{ "kind": "birthday" }`. The
words are Ori's own, and no model runs. A second press finds the card that
waits. A row that is no longer in the brief, someone written to today, and a
closed Beeper are a `409` with a line to show.

```json
{
  "today": "2026-12-23",
  "rows": [
    { "key": "5b0e…", "kind": "birthday", "name": "Mina Cho", "app": "Signal", "day": "2026-12-26" },
    { "key": "77ad…", "kind": "quiet", "name": "Jun Park", "app": "WhatsApp", "last_talked": "2026-11-08T18:42:10Z" }
  ],
  "say_hi": { "ready": true }
}
```

`say_hi` says whether the assistant can take a message, and what to do when it
cannot, as in `GET /api/contacts/people`. `rows` is empty without a brief for
today, after Disconnect, and whenever the list cannot be read. A person who is
off the list or no longer quiet has no row.
`wrote_today` is true once a message card for them was sent today.

### Contact Changes

A number of someone in Keep close that no contact holds can be added to your
Mac's Contacts app, one press each. Ori works out the change; the page names it
by its `key`, and no request body is read. No agent, tool or model has a way to
these routes' data.

| Route | What it does |
| --- | --- |
| `GET /api/contacts/changes` | The line as of the last look. Starts nothing. |
| `POST /api/contacts/changes/look` | Reads the numbers in Beeper and the address book, and answers with the line. Never makes macOS ask. |
| `POST /api/contacts/changes/allow` | Makes macOS ask for access and answers once the person did. The only route that asks. |
| `POST /api/contacts/changes/privacy-settings` | Opens System Settings at Contacts: `{ "opened": true }`. |
| `GET /api/contacts/changes/review` | The line, the changes to decide on and those Ori made. |
| `POST /api/contacts/changes/{key}/not-now` | Puts a change away for good. |
| `POST /api/contacts/changes/{key}/add` | Writes the change, at most once for a `key`. |
| `POST /api/contacts/changes/{key}/undo` | Takes back what that `key` added, when it is still as Ori wrote it. |

The line is `{ "state": "ready", "count": 3 }`, with `undoable` when Ori added
something that can be taken back. `state` is `none`, `no_helper`, `ask`,
`asking`, `denied`, `restricted`, `failed`, `numbers` (Beeper gave none),
`unreadable` or `ready`; the count is 0 in every state but `ready`. The review
adds:

```json
{
  "changes": [{ "key": "0d9c…", "kind": "number", "name": "Dana Kim", "number": "+15550199142", "app": "WhatsApp", "account": "iCloud" }],
  "added": []
}
```

`kind` is `number` (onto the one contact of that name) or `contact` (a new one).
`account` is absent when macOS reports no name a person would know. A press
answers with the review and an `outcome`: `put_away`, `added`, `removed`,
`found` (it is there, but Ori got no answer and offers no Undo), `changed` (the
address book is another by now, nothing was written), `refused`,
`no_access`, or `unclear` (Ori cannot tell; it does not write again by itself).
A `key` that stands for no change is `404`.

### Message Card

When the person asks the personal assistant to message someone, the reply carries
a `write_card` whose one call has a `message`. Sending has no route of its own:
the card is answered like every other card of the chat, by
`POST /api/chat/write-card` with the conversation in `X-Session-ID`.

```json
{ "id": "<card>", "choice": "send", "text": "Ten minutes late, sorry!", "person": "<key>" }
```

`choice` is `status`, `send` or `decline`. `text` and `person` go with `send`
only, and `person` is a `key` from the card's own `people`. Any other card refuses
both fields.

The answer is `{ "write_card": … }`. While the card waits for the person's yes on
Beeper's page, `message.asking` is true and the answer also has `approval_url`,
which is not saved. One card sends at most one message. Its call ends as `Sent`,
`Not sent` or `Unknown` (Ori cannot tell); a message that certainly did not go leaves the
card `Waiting`, with the reason in `message.line` and the way back in
`message.fix`.

## Quests (`GET /api/progression`)

`missions[]` is the Quests list behind Home's and Personal HQ's **Quests**
buttons (`tasks/prd-quests-one-list.md`), in list order. Each entry carries
`section` (`firsts`, shown as "Things to try", `this_week`, shown as "This
week", or `milestones`, shown as "Milestones"), `status` (`completed`,
`available`, or `skipped` for a quest put off with "Do this later"; a put-off
quest is an open quest), `locked` with `locked_reason` and an optional
`locked_action` (`{kind, label}`, e.g. `hq_card` / "Build My HQ"), and
`reward_craft`. A quest that cannot apply to this person is absent, and is not
counted in `total_count`. `completed_count` counts shown, completed quests;
`all_complete` is true only when every shown quest is completed. `next_quest`
is what Home's "Next up" card offers: the first open quest that can start, else
a put-off one, else the first lock with a fix; absent when nothing is open.
These counts, `all_complete` and `next_quest` are the firsts' alone.

The `this_week` quests (`tasks/prd-quests-this-week.md`) follow the firsts:
Read three Daily Briefs (`week-read-three-briefs`), Finish two tickets
(`week-finish-two-tickets`) and Review a Farm's results
(`week-review-farm-results`), 5 Craft each. Each carries `progress` and
`target` ("1 of 3"); `status` is `completed` once `progress` reaches `target`
this week, and `available` otherwise. The week runs from Monday 00:00 to the
next Monday 00:00 on the server's clock and is worked out on every read.
`week` is `{key, resets_at, earned, total}`: the Monday's date, the next
Monday 00:00, and how many shown weekly quests are done this week; it is absent
when no weekly quest applies (no HQ, no workspace with an agent, no Farm). A
weekly quest pays once per week: the ledger reference is
`<quest id>@<key>`, reason `weekly_quest`. Progress counts only acts, each once
a week: a ticket run by hand (not a Farm's run), one day's brief shown in the
HQ's Daily Brief panel, a Farm's new results opened. Reset Getting Started
leaves this week's progress as it is.

The `milestones` (`tasks/prd-quests-milestones.md`) come last. Each is reached
once and stays reached: `status` is `completed` when reached, `available`
otherwise; a milestone is never locked or put off, and is not counted with the
firsts. Finish 10 tickets (`ms-finish-ten-tickets`, 10 Craft) carries
`progress` and `target` ("4 of 10") from the tickets whose status is completed
in every active workspace; both are absent when that count cannot be read, and
a reached one shows `10` of `10` whatever the count later is. The other ten
keep their tier IDs and pay 5 Craft each: Add a second agent
(`t3-second-agent`, a workspace holding two agents), Give an agent a ticket
(`t3-delegate`), See an agent finish a ticket (`t3-agent-task-done`), Enable a
skill (`t4-enable-skill`), Connect an MCP server (`t4-connect-mcp`), Run a
ticket that uses a tool (`t4-tool-task`), Set up a trigger or schedule
(`t5-create-trigger`, a ticket's schedule turned on), Get your first unattended
result (`t5-unattended-run`), Run a multi-agent orchestration
(`t6-orchestrate`) and Write to workspace memory (`t6-memory`). A milestone
pays once (ledger reference `<quest id>`, reason `milestone`), and
`earned_craft` on a reached one says what it paid; one reached before
milestones paid shows no `earned_craft` and is never paid. Reset Getting Started
keeps every milestone reached.

`POST /api/onboarding/preferred-tools` takes an optional `review`; with
`"recent-use"` it records the choice reviewed from a recent-apps scan (an empty
`names` list is "Save none") and completes Scan recent apps. Any other `review`
value is `400`.

## Personal Assistant Second Brain API

Connect your second brain: the user's notes (an Obsidian vault found in Obsidian's own vault list, or a Markdown folder chosen through the folder picker) connected read-only to the Personal HQ. Contract: [docs/architecture/second-brain.md](../architecture/second-brain.md).

Every route refuses a request that did not come from Ori's own page (`connectionshttp.OriginGuard`: `403`), reads included, since a status names the folder. Bodies are closed: an unknown field is `400`, and any key naming a path or folder is `400` "This action does not accept a folder path". No route accepts a path; a folder is named by a detected vault's `id` or by a `selection_token` from `POST /api/folder-picker/select-path`. `request_id` (`[A-Za-z0-9._:-]{1,128}`) makes every write idempotent: a replay returns what the first call did, and an id reused for another action is `409`.

| Method and route | Body | Result |
|---|---|---|
| `GET /api/personal-assistant/second-brain` | none | `second_brain`: `{status: not_connected\|connected\|missing, detected: [{id, name, parent, path}], source?: {id, kind: obsidian\|markdown, name, path, connected_at, origin: connected\|created_by_ori, open_link?}, written_by_ori?: {count, by_kind?: {capture, seed, journal, facts, person, project, follow_up}, last_at?}, fill_in?: {state: allowed\|pending\|later, offer, project_ask?: answered\|skipped, written, user_owned, stale, last_at?}, projects?: [{name, rel, path, ori_note?}], inbox_count?, today_note?: {date, state: ori\|user\|none, link?}, last_look?: {id, at, open_items, headline, acted, people, stale, decisions, handled}, ask: {state: pending\|shown\|deferred\|declined, offer_again?}, nudge?: {stale, days, came_due}, setup_preview?: {follow_ups, people, facts, project}, version}`. `setup_preview` comes only while nothing is connected: what a setup would seed now (`project` is true only when the question is already answered on record). `ask.state` `shown` is not answered: the ask keeps showing until a decision, and `offer_again` is true from the seventh local day after Not now. `nudge` comes only while the stale-notes rule holds for a connected folder (the `second_brain_stale` Today row below), so the Notes station and Today agree. `written_by_ori`, `fill_in`, `projects`, `inbox_count` and `today_note` come only with a second brain Ori set up. `fill_in.state` is `allowed` for a setup made with the fill-in, `pending` for an older one not yet asked, `later` after Not now; `offer` is true when the consent card belongs under Needs you; `user_owned` counts notes the user took over, which Ori no longer updates |
| `POST …/second-brain/fill-in` | `{decision: "allow"\|"later", request_id}` | the consent card's answer: whether Ori keeps People, a note per project and what it knows about you up to date. Returns `second_brain`. `allow` starts a sync. A replay of the same `request_id` changes nothing, a later answer after `allow` is ignored, `409` for a folder the user connected or nothing connected, `400` for another decision |
| `POST …/second-brain/project` | `{name, answer, request_id}` | the drawer's project question: writes `Projects/<name>/README.md` (the answer as its first paragraph) and records the question as answered. Returns `project: {name, rel, link?}`. A replay of the same `request_id` returns the same note and writes nothing; `409` for nothing connected, a folder the user connected, or a setup that has not yet let Ori keep project notes, or a README already there that is not exactly as Ori wrote it; `400` for a name that is not one plain folder name, or an empty or secret-like answer |
| `POST …/second-brain/project/skip` | `{request_id}` | records the project question as skipped, once; it is never asked again in the drawer. A skip after an answer leaves the answer standing. Returns `second_brain`. `409` for nothing connected or a folder the user connected |
| `POST …/second-brain/week/dismiss` | `{request_id}` | records that the first-week recap row was put away, so it does not return. Returns `second_brain`. `409` for nothing connected or a folder the user connected |
| `POST …/second-brain/nudge/dismiss` | `{request_id}` | the stale-notes nudge's "Not now": records `nudge_dismissed_at`, so the `second_brain_stale` row stays away until a look finishes after it. Returns `second_brain`. A replay of the same `request_id` changes nothing; `409` for nothing connected or a `request_id` used for something else |
| `POST …/second-brain/prompted` | `{request_id}` | records that the ask was shown (once) |
| `POST …/second-brain/ask` | `{decision: "later"\|"none", request_id}` | Not now (defers seven local days; on the re-offer, another seven) / Don't ask again (declined, mission skipped) |
| `POST …/second-brain/connect` | `{detected_id}` or `{selection_token}`, `request_id`, optional `replace: true` | `second_brain` and `look_id`; the first look starts. `400` `no_notes` "No Markdown notes found in {name}.", `400` `repair: choose_folder` for a refused folder, `409` `needs_pick` for an expired token, `404` for a vault no longer listed, `409` `needs_confirm` when another folder is connected and `replace` was not sent |
| `POST …/second-brain/create` | `{selection_token, name, request_id}`: the token names the parent the folder picker returned, `name` is one folder name (no slashes). With no token the folder is the status read's `setup_default.path` (`{Workspace Directory}/Second Brain`) and `name` is ignored; with no `setup_default` it is `409` `needs_pick`. Optional `project: {name, answer}`, a closed object: `name` one folder name by the `/project` rule, `answer` at most 500 characters, folded to one line | Sets up a second brain: makes `{parent}/{name}`, writes `Projects/{project.name}/README.md` inside the same creation when `project` is sent, seeds it, connects it with `origin: created_by_ori`, records `fill_in.project_ask` (`answered`, or `skipped` without `project`), and starts the first look, whose rules-only headline names the project note. `400` for a bad project name, an empty, over-long or secret-like answer, or a field other than `name` and `answer` inside `project`, before anything is made. Returns `second_brain` and `look_id`. A replay of the same `request_id` returns the first call's result. `400` `repair: choose_folder` with one sentence when the target already has content or the parent is refused, `409` `needs_pick` for an expired token, `409` when a notes folder is already connected. A failure after the folder was made removes what the request made |
| `POST …/second-brain/capture` | `{text, request_id}`: 1 to 4,000 characters | `capture`: `{note: "Inbox/<YYYYMMDD-HHMM>-<slug>.md", name, link?}`. Writes one new note to Inbox; only for a second brain Ori set up (`409` otherwise). A replay of the same `request_id` returns the first note; a name already taken gets a number, never an overwrite. `400` for an empty or over-long note and for text that looks like a credential (nothing is written or repeated) |
| `GET …/second-brain/look` | none | `look`: `{state: running\|finished\|failed\|none, look_id, result?}`; `result` holds `headline`, `headline_by` (`rules`\|`model`), `also_noticed`, `counts`, `items` (`id`, `text`, `note`, `line`, `due`, `suggested`, `in_decision`, `seeded`, `link`, `acted_as`: `follow_up`\|`done`\|`dismissed`, `acted_at`, `accepted`: a follow-up made from this line exists in any state, read fresh on every response and never stored; an accepted line is not `suggested`), `people` (`name`, `note`, `mentions`, `link`), `stale` (`note`, `title`, `open`, `modified`, `link`), `decisions` (`note`, `title`, `open`, `link`) (each at most 20), `new_since`, `done_since`, or `failure` |
| `POST …/second-brain/look` | `{request_id}` | Look again; `429` with `retry_after_seconds` within 10 minutes of the last look |
| `POST …/second-brain/look/{lookID}/follow-ups` | `{items: "suggested"}` or `{items: [id, …]}` (1–500), `request_id` | `follow_ups`: `{look_id, created, skipped}`; items already captured are skipped |
| `POST …/second-brain/look/{lookID}/dismiss` | `{request_id}` | takes a waiting result off Needs you |
| `POST …/second-brain/look/{lookID}/items/{itemID}` | `{action: "follow_up"\|"done"\|"dismiss", request_id}` | `look`, as `GET …/look`. Triage one open item; no note is edited. `follow_up` makes the follow-up (same dedup as `/follow-ups`); `done` completes the item's follow-up if it has one and is otherwise remembered in Ori until a look finds the line ticked or gone; `dismiss` hides it until the next look. A replay of the same `request_id` changes nothing. `404` for an unknown look or item, `409` for `follow_up` on a seeded item or a `request_id` used for something else |
| `GET …/second-brain/inbox` | none | `inbox`: `{notes: [{name, kind: capture\|seed\|follow_up\|user, title, modified, link, owned_by_ori}], total, partial}`, newest first, at most 100. Only for a second brain Ori set up (`404` otherwise). Reads at most 4 KB per note, follows no link, stores nothing; a listing is reused for 30 seconds and a capture drops it |
| `POST …/second-brain/open-folder` | `{request_id}` | `{opened: true}`. Opens the connected folder (either origin) in the OS file manager; with `ORI_NO_DESKTOP_OPEN` set nothing launches and the server logs "Skipped desktop launch". A request id seen recently opens nothing again. `409` for nothing connected, `503` for a folder that is gone |
| `GET …/second-brain/preview/{kind}/{name}` | none; `kind` is `inbox`, `daily` or `project`; `name` is one component (an Inbox or Daily file name ending in `.md`, or a project folder name) | `preview`: `{name, kind, title, body, truncated, link?}`, at most 4 KB of the note's text, `Cache-Control: no-store`. Only for a note in a folder Ori set up whose marker proves Ori wrote it as it is; `403` "That note is yours; open it in your editor." otherwise (and always for a folder the user connected); `404` for a note that is not there; `400` for another kind, a slash, a dot prefix, a non-Markdown name or a query string, before anything is read. Opens through the pinned root with no link followed; stores nothing |
| `GET …/second-brain/people` | none | `people`: `{people: [{name, kind: person\|seed\|user, link?}], partial?}`, `People/*.md` by file name, at most 100, sorted; the kind is read from the marker's first bytes and nothing else. Only for a second brain Ori set up (`404` otherwise) |
| `POST …/second-brain/disconnect` | `{request_id, if_version}` | removes the connection (follow-ups stay); `409` on a stale `if_version` |

`409` "Build Personal HQ before connecting your notes" before the HQ exists. Errors carry either `{error}` or `{code, message}`.

## Folder Protection API

Stored-only reads of whether adopted folders are in a backup Ori observes (see
`docs/backup-and-recovery.md`). None of them reads a backup provider, checks a
drive, or returns a path, volume or repository identifier.

### Today's protection line

`GET /api/personal-assistant/today` carries at most one item of `kind`
`backup_coverage` in `backups.items` (and `needs_you.items`), outside the cap
of five per-configuration problems: `title` (fixed wording, e.g. `"3 project
folders have no backup Ori can see"` or `"1 of your 2 project folders is not
covered by a backup Ori observes"`), `detail` (up to three workspace names,
then `+N more`), `attribution` `"Backup & Recovery"`, `state` `"not_covered"`,
`actions` `["not_now"]`, and `route`: `/?protect=folders` (the chooser) when no
Backup & Recovery workspace is in scope, otherwise
`/workspaces/{slug}?panel=backup-recovery&tab=overview&section=coverage`.

### Today's second-brain rows

For a second brain Ori set up, the `done` section of `GET /api/personal-assistant/today`
can carry two rows, both linking (`route`) to the Notes station
(`/workspaces/{hq}?station=second-brain`) and neither reading a note:

- `second_brain_written`: "Ori added 2 people and a project to your notes",
  collapsing every write since it was last seen; it leaves a day after it is first
  shown.
- `second_brain_week`: "This week your notes gained 4 facts, 2 people,
  1 project and 5 captures." (a quiet week says "Your notes had a quiet
  week: nothing new was added."), with `actions` `["dismiss"]`. It appears from
  the seventh local day after `source.connected_at`, once: never for a setup more
  than two weeks past that day, for seven days after it is first shown, and not
  again after `POST /api/personal-assistant/second-brain/week/dismiss`. The counts
  are the fill-in ledger's notes by kind and the written-by-Ori listing's captures
  and journal entries, plus the facts the facts note lists.

For any connected folder, the `needs_you` section can carry one more row:

- `second_brain_stale`: "Your notes were last read 8 days ago", "2 items in your
  notes came due", or both ("Your notes were last read 8 days ago · 2 items came
  due"), with `route` to the Notes station and `actions` `["not_now"]`, which is
  `POST /api/personal-assistant/second-brain/nudge/dismiss`. It appears when the
  last finished look is more than 7 days old, or when an untouched dated line of
  that look has a date after the look's day and on or before today. It never
  shows while a look runs or while that look's result row (`second_brain_result`)
  still waits, and not after "Not now" until the next look finishes. It is read
  from the stored look alone; no note is read and no look starts. A look that
  finished with nothing to add (every line seeded, already a follow-up or a
  ticket, or triaged) is acted at finish, so it never has a `second_brain_result`
  row.

While nothing is connected, for an active relationship, `needs_you` can carry:

- `second_brain_ask`: "Set up your notes" while the ask is `pending`
  or `shown`, or "Still want to set up your notes?" once `offer_again` is
  true after Not now, with `route` `/?quest=second-brain` (which opens the ask).
  It goes when the user decides, and never shows after Don't ask again.

### Decline the Protection Line

**Endpoint:** `POST /api/personal-assistant/today/backup-coverage/decline`

No body (`{}` is accepted; any other data is `400`). Records "Not now" for the
domain `backup` in the folder digest. The server reads the current uncovered
count itself: a first decline below five revives once when five folders are
uncovered; a decline at five or more, or a second decline, is final. `503`
when the decline cannot be recorded.

### Protection Options

**Endpoint:** `GET /api/personal-assistant/protection-options`

```json
{ "protection_options": { "time_machine": { "platform_supported": true }, "restic": { "platform_supported": true } } }
```

Build facts for the "Protect your folders" chooser: no drive, folder or OS
query.

### Workspace Protection Fact

**Endpoint:** `GET /api/workspaces/{workspaceID}/protection`

```json
{
  "protection": {
    "state": "covered",
    "reason": "completed_backup_observed",
    "provider": "time_machine",
    "provider_label": "Time Machine",
    "covering": { "id": "…", "slug": "backup-recovery", "name": "Backup & Recovery" },
    "last_completed_at": "2026-10-18T19:00:00Z",
    "observed_at": "2026-10-19T08:00:00Z",
    "fresh": true,
    "sentence": "Protected by Time Machine in Backup & Recovery, last completed backup 14 h ago",
    "route": "/workspaces/backup-recovery?panel=backup-recovery&tab=overview&section=coverage",
    "route_label": "Open Backup & Recovery",
    "as_of": "2026-10-19T09:00:00Z"
  }
}
```

`state` is `covered`, `not_covered` or `unknown`; `reason` is a fixed code
(`completed_backup_observed`, `no_configuration`, `not_in_any_source`,
`no_completed_backup_observed`, `source_excluded`, `evidence_stale`,
`evidence_unavailable`, `configuration_unavailable`, `permission_required`).
`protection` is `null` for a workspace with no adopted folder. Computed over
the saved Daily Brief scope plus this workspace. `404` for another owner's or
an unknown workspace; `Cache-Control: no-store`. `observed_at` is when the stored
evidence was read, `as_of` when this answer was made. `overdue` is true for a
covered folder whose last backup is older than its policy allows; `fresh` is
covered and not overdue.

### Settle Ori's Backup Check

**Endpoint:** `POST /api/workspaces/{workspaceID}/tickets/{ticketID}/backup-check`

```json
{ "how": "own_word", "version": 3 }
```

Closes the ticket a goal run added as Ori's backup check (`"backup_check": true`)
as Done, from any open state, on a person's press. `how` is `own_word`, or
`observed` for a backup Ori saw: the server then reads the stored evidence itself.
Returns the ticket, with `backup_check_settled` saying how. Going on without a
backup is the ordinary transition to `cancelled`.

`403` `person_only` when the body says it is not a person's press: an `actor`
other than `user`, an `actor_id` or a `run_id`.

`409` codes: `not_backup_check` for any other ticket, `no_fresh_backup` when Ori
sees no fresh backup now, and the usual version conflict with `current`.

### Answer a Goal Run's Question

A suggestion that came with two to four choices is a question. Its ticket has
`question`: `choices`, and `answer` (`text`, `own_words`, `at`) once a person gave
one. Its `kind` stays `list`. No agent starts it; each start path refuses it.

**Endpoint:** `POST /api/workspaces/{workspaceID}/tickets/{ticketID}/answer`

```json
{ "choice": 0, "version": 3 }
```

Closes the question as Done from any open state, on a person's press. `choice` is
the place of a choice in the ticket's own list, and the server takes the words from
there. For the person's own answer send `text` instead: one line of at most 300
characters. Returns the ticket. The same answer again returns the same ticket.
Reopening the ticket clears the answer.

`400` for no answer, a choice that is not there, or a line that is too long. `403`
`person_only` as for the backup check. `409` codes: `not_question` for any other
ticket, and the usual version conflict with `current`, also when the question was
closed with another answer or none.

### A Ticket's Own Move

Every ticket has a `kind`, read from its record: `backup_check`, `move` for a goal
run's suggestion that came with a move inside the work folder, or `list`. A `move`
ticket also has `move`: `folder`, `cannot` when the suggestion could never run,
`moved` saying what went where once it ran, and `note` when a press moved nothing.
No agent starts a `move` ticket; each start path refuses it.

**Endpoint:** `GET /api/workspaces/{workspaceID}/tickets/{ticketID}/move`

Checks the move against the disk now, as Files checks one by hand, and moves nothing.
`runnable` is false with one `reason` when anything is in the way. Otherwise it gives
`folder` (`workspace_id`, `dir_id`, `name`), `total`, `lines` (`into`, `what`, `new`),
`items` (`path`, `into`; names inside the folder) and `songs`. With `?review=1` it
also gives `review`, which names what this answer showed.

**Endpoint:** `POST /api/workspaces/{workspaceID}/tickets/{ticketID}/move`

```json
{ "review": "…" }
```

A person's press on Move: local Mac and exact origin only. The server moves what that
review showed and nothing else; the body never carries items or destinations. An item
or a folder that changed since stays and is named. The answer is a move's answer in
Files (`move_id`, `moved`, `total`, `message`, `outcomes`, `undo`) with `ticket` and
`in_review`. The ticket goes to Review only when something moved. A second press gets
the first answer. Undo is Files' `undo-move`, which also returns the ticket.

`403` `person_only` for an `actor` other than `user`, an `actor_id` or a `run_id`.
`409` codes: `not_move_ticket`, `move_held` (below), and `review_again` when the
review is not known any more, for one after a restart.

**The hold.** A ticket's move waits for the backup check. While the workspace that
holds the ticket has a work folder of its own, Ori sees no fresh backup of it, and no
person has said they back it up themselves or go on without one, the press is refused:
`409` `move_held`, nothing moved and nothing written on the ticket. The server reads
the stored evidence at the press; a read that fails holds too. Only that press is
held: not a second press after a move that ran, not Undo, not a move by hand.

A held `move` ticket carries `hold` where a ticket is listed, read, updated, moved
between states, reordered, settled as a backup check or linked to a note, and
`GET …/move` carries the same: `{ "held": true, "sentence": "Not in any backup Ori
observes.", "check": { "workspace_id", "id", "number" } }`. The `current` ticket of a
version conflict and the summaries of a note's tickets do not carry it. `sentence` is
the Protection fact's own; for a folder Ori covers but did not read it is the backup
check's reason instead, and for a read that failed it is "Ori cannot tell whether this
folder has a backup." with `"unread": true`, since no goal run offers a check while
that read fails. `check` is the workspace's open backup check, absent when none is
open. A held move is still `runnable` and its review is still named, so a review
opened while held runs once the hold is gone; `GET …/move` without `review=1` names no
review and is what a page asks to see whether an open review is still held. An open
backup check carries `"holds_moves": true` while it holds at least one such ticket. A
ticket whose move ran, or can never run, has no `hold`.

### Backup & Recovery provider selection

`GET /api/workspaces/{workspaceID}/backup-recovery/settings` adds `provider`
(the saved one) and `providers`: `[{ "id": "time_machine", "label": "Time
Machine", "available": true }, { "id": "restic", … }]`, with `reason`
`platform_unsupported` or `reader_unavailable` when one cannot be used.
`POST …/backup-recovery/review` accepts `"provider": "time_machine"` with
`source_selections` (or `use_saved_selection`) only; any credential, volume or
repository selection is `400`. Status gains `provider` and, for Time Machine,
`time_machine` (`permission_required`, `destinations`, `mounted_destinations`,
`excluded_sources`, `unknown_sources`, `running`, `source_states`).

## Personal Assistant Interview API

The optional three-question interview (contract in `docs/architecture/personal-assistant-foundation-contract.md`). Its first question, "What's the main thing you're working on right now?", can be answered by showing the assistant a folder: the scan proposes wording, the user confirms or edits it, and nothing is saved before the wizard's Save (`POST /api/personal-assistant/knowledge/interview/save`). Available only once Personal HQ is built (`409` otherwise).

### Get the Interview

**Endpoint:** `GET /api/personal-assistant/knowledge/interview`

```json
{
  "questions": [{ "id": "priority", "prompt": "…", "hint": "…", "category": "projects", "destination": "personal_hq" }],
  "status": "offered",
  "state_version": 3,
  "profile": { "updated_at": "…", "preferences": { "response_style": "", "units": "", "language": "" } },
  "suggestion": {
    "text": "Thesis, a LaTeX manuscript",
    "folder": "Thesis",
    "alternates": [{ "text": "website, a Node.js package", "folder": "website" }]
  },
  "remembered_project": "You are working on a project in the folder Thesis."
}
```

A pure read: it offers nothing, saves no draft and scans no folder. Two fields are optional and come from folders the user already showed the assistant:

- `suggestion` — wording for question 1 from a folder offer still waiting on Home (pending, or set aside with **Later**). It is sent only when the offer names a project; a dump, an empty or unclassified folder and a whole collection give none, and so does a whole Downloads, Documents or Desktop named as the project itself. `alternates` (at most three) are the folder's other projects. `folder` is a base name, never a path. A project the user has since said **no** to is not proposed.
- `remembered_project` — the current text of the newest project fact approved from a folder (a **yes** on Home) that is still live: the dossier's own test, so a fact shown there as needing review (its folder or workspace is gone, or its canonical line changed) is not reported. A remembered project is never proposed again: the folder's next project takes its place as the `suggestion`, and it is left out of `alternates`.

Both are left out when there is nothing to report or the record behind them cannot be read; the rest of the response is unaffected. The wizard prefills question 1 from `suggestion` only on a fresh open: a stored draft always wins.

### Suggest an Answer from a Folder

**Endpoint:** `POST /api/personal-assistant/knowledge/interview/suggest`

```json
{ "chip": "documents" }
```

Exactly one of `{ "chip": "<id>" }`, `{ "picker": true }` or `{ "file": true }`: the same body as [Scan a Folder](#scan-a-folder), with the same refusal of every other field (a `path`- or `folder`-named field is `400` before anything is looked at). It runs the one folder scan Home runs, so the scan reads file names, types and dates only, **and it records the same offer**: the folder's setup suggestion is then waiting on Home, and an offer that was already pending there moves to later. No workspace is created and no fact is saved.

```json
{ "suggestion": { "text": "Thesis, a LaTeX manuscript", "folder": "Thesis", "alternates": [] } }
```

A folder with no project to propose answers `200` with an explicit null and a message to show:

```json
{ "suggestion": null, "message": "I couldn't tell what this folder is for. Type your answer instead." }
```

The same rules as the snapshot's `suggestion` apply, so a project already remembered from a folder is skipped in favour of the folder's next project. When every project in the folder is already remembered the message is "I already remember the project in this folder. Add anything that matters more right now, or skip."

A cancelled native dialog answers `{ "cancelled": true }` and records nothing. Errors read as they do for a scan (`400` unknown chip, missing folder or a root that cannot be looked at; `409` when the dialog is unavailable or Personal HQ is not built), except a scan that is still running, which is `409` with "I'm still looking at the last folder. Try again in a moment."

## Global Memory API

Global memory is the Personal HQ's `MEMORY.md` together with its reviewed-knowledge sidecar (`.ori/personal-assistant-knowledge.json`). There is no other store. Only the hired personal assistant reads it (Home, the HQ page, and the assistant drawer on workspace pages), under the prompt heading `## Global memory (Personal HQ, user-approved)`. Workspace agents never receive it; to give a workspace's agents a fact, copy it into that workspace (below).

Without a hired assistant and a Personal HQ, every global-memory control answers with the same message: "Global memory needs a personal assistant with a Personal HQ. Set one up from Home."

### Propose a fact from any workspace (agent tool)

Agents in every workspace's chat and task runs have the workspace tool `memory_propose_global`, allowed under every autonomy policy, including Watch, because it writes no canonical memory. The model supplies only `text` (one line, at most 500 characters, the same rules as `memory_write`) and `category` (`how_you_work`, `people`, `projects`, `routines`, `sources`). The server fills the workspace, agent and task from the verified execution context; any other argument is ignored.

A proposal becomes a review candidate (source kind `workspace_agent`) with evidence `{source_kind: "workspace_agent", source_id: <workspace ID>, summary: "<workspace> · <agent> · task <id>" | "… · chat"}`. It never writes `MEMORY.md`. Proposals are keyed by normalized text, so the same fact from two workspaces is one item. Workspace proposals have their own quota: 10 pending and 10 per rolling 24 hours, separate from the folder-scan and saved-app sources.

The tool replies `{"status", "message"}`:

| `status` | Meaning |
|---|---|
| `proposed` | Sent for the user's review on the Profile page; not active until approved |
| `already_pending` | The same fact is already waiting for review |
| `already_known` | Global memory already holds the fact (an approved item or an HQ `MEMORY.md` line) |
| `refused` | The user rejected or forgot this wording, the queue is full, or the assistant is paused; the message says not to retry |
| `unavailable` | No hired assistant with a Personal HQ |

Agents on the CLI providers (`codex`, `claude_code`) call it through the brokered tool protocol, in workspace chat and in task runs alike: the CLI names the tool and Ori runs it. A CLI's own native MCP servers have no route to it.

### Review items carry their source

`GET /api/personal-assistant/knowledge` items have a `source` object: `kind` for every item (`interview` marks an explicit fact saved from the assistant's interview). For a workspace agent's proposal, or a fact the user promoted from a workspace, it also has `workspace_id`, the workspace's current `workspace_name` and `workspace_slug` (omitted when the workspace is gone), and, for a proposal, `agent`, `task_id` (absent for a chat) and `observed_at`. Approving a `workspace_agent` proposal is not revalidated against its source workspace: the user approved the exact wording.

### Copy a fact into a workspace

**Endpoint:** `POST /api/personal-assistant/knowledge/{item_id}/copy`

```json
{ "workspace_id": "album-3", "if_version": 2 }
```

Appends one ordinary entry `- [fact, <today>, global:<item-id>] <text>` to that workspace's `MEMORY.md`, with the text read from the canonical HQ line. `if_version` must be the version of the approved fact the user is looking at. Repeating the copy changes nothing. The copy is ordinary workspace memory from then on: editable, deletable, and never updated or removed when the global fact changes.

```json
{ "created": true, "workspace_id": "album-3", "href": "/workspaces/album-3?station=memory" }
```

`400` for the Personal HQ itself or a malformed request, `404` for an unknown or unavailable workspace or fact, `409` when the fact is not approved or its version changed, and `409` with the shared message when there is no Personal HQ.

### List the workspaces holding a copy

**Endpoint:** `GET /api/personal-assistant/knowledge/{item_id}/copies`

```json
{ "copies": [{ "workspace_id": "album-3", "name": "Album 3", "slug": "album-3", "href": "/workspaces/album-3?station=memory" }] }
```

Scans active workspaces' `MEMORY.md` files for `global:<item-id>` provenance, on demand and read-only. It also works after the fact is forgotten, so the Profile page can show where copies live on.

### Remove a copy

**Endpoint:** `DELETE /api/personal-assistant/knowledge/{item_id}/copies/{workspace_id}`

Deletes that workspace's copied line and nothing else. Returns `{"removed": true, "workspace_id": …}`; `404` when the workspace holds no copy.

## External Memory API

Ori keeps a read-only mirror of what other agents remember about the user (and, from a paste, their Claude account; see below): Codex CLI (`codex`, `$CODEX_HOME/memories`, else `~/.codex/memories`), Claude Code (`claude_code`, `$CLAUDE_CONFIG_DIR/projects/*/memory/*.md`, else under `~/.claude`; each file's front matter gives its title, type and date, and the project key is decoded back to its folder) and Gemini CLI (`gemini_cli`, `~/.gemini/GEMINI.md` plus the `GEMINI.md` of each project in `~/.gemini/projects.json`). The mirror lives in `<data dir>/external_memory/` (`sources.json` and `entries/<source>.json`), so `ORI_DATA_DIR` scopes it. Ori never writes under a source's folder. Every source is off until the user enables it on the Profile page; nothing is read before that.

**Who reads it.** Only the hired personal assistant, wherever it answers: Home and the workspace-page assistant drawer (`/api/home-assistant/ask`), and its own Personal HQ workspace chat. Its prompt gets a short block of profile-grade entries (Codex user profile and general preferences, Claude Code `user` facts, global Gemini instructions, Claude account identity/preference/instruction/career entries) under `## External memory (other agents' memory, read-only)`, delimited and labeled as data, capped at the global-memory budget; on Home it travels in the turn's user data as `<untrusted_external_memory>`. It also gets the `memory_recall` tool (`query`, optional `source`, `folder`, `since`, `limit` ≤ 25), which searches every visible entry and returns delimited results with source, title, excerpt, folder, date, origin and id. Workspace agents, task runs (manual, scheduled, orchestrated) and every other chat get neither; a paused assistant gets neither. Entries with secret-like text are left out of the block and withheld in recall results.

A sync reads each enabled source, splits it into entries with stable ids, and compares content hashes: unchanged entries are untouched, changed ones are updated, new ones are added, and entries no longer present are marked `removed` (kept, hidden from every reader). One sync runs at a time. Syncs run in the background once the server is serving (only when the last completed sync is a day old or there has never been one), then 24 hours after the last completed sync, when a source is enabled or an enabled source's exclusions change, and on **Sync now**.

### List sources

**Endpoint:** `GET /api/external-memory/sources`

```json
{
  "sources": [{
    "id": "codex", "label": "Codex", "kind": "files",
    "enabled": true, "available": true,
    "location": "/Users/me/.codex/memories", "location_display": "~/.codex/memories",
    "exclusions": ["~/Projects/private"],
    "entry_count": 109, "folder_count": 5,
    "folders": [{ "folder": "/Users/me/Projects/chart-lab", "display": "~/Projects/chart-lab", "count": 43 }],
    "last_sync_started": "2026-10-19T09:00:00Z", "last_sync_finished": "2026-10-19T09:00:00Z",
    "last_result": "ok", "skipped_files": 0,
    "last_changes": { "added": 0, "updated": 1, "removed": 0 },
    "next_due": "2026-10-20T09:00:00Z"
  }],
  "sync": { "running": false },
  "last_completed_sync": "2026-10-19T09:00:00Z",
  "next_sync_due": "2026-10-20T09:00:00Z",
  "sync_interval_hours": 24
}
```

`entry_count`, `folder_count` and `folders` count active entries outside the exclusions, whether or not the source is on. `last_result` is `ok`, `partial` (some files skipped; `skipped_files` says how many, the server log names them), `error` (`last_error` says why; the mirror is left as it was) or `unavailable` (the folder is gone; its entries are marked removed). `store_full` is set when the mirror reached its 200 MB cap and new entries were left out. Entry bodies are never logged.

### Change a source

**Endpoint:** `PATCH /api/external-memory/sources/{source}`

```json
{ "enabled": true, "exclusions": ["~/Projects/private", "/Volumes/Work/client"] }
```

Both fields are optional. Each exclusion is a folder prefix, a full path or one starting with `~/`; entries whose folder is at or under it are not mirrored, and they disappear from every reader at once. Turning a source off hides its entries at once without deleting the mirror. Turning one on, or changing an enabled source's exclusions, queues a background sync. Answers with the same body as `GET`; `400` for a relative exclusion or more than 100, `404` for an unknown source.

### Sync now

**Endpoint:** `POST /api/external-memory/sync`

Runs a sync of every enabled source and answers `200` with the same body as `GET`. When a sync is already running it answers `202` at once, with `sync.running`, `sync.reason` (`startup`, `schedule`, `enabled`, `manual`) and `sync.started_at` describing it.

### Search entries

**Endpoint:** `GET /api/external-memory/entries?q=&source=&category=&folder=&since=&limit=&offset=`

Searches the entries any reader may see: active, from enabled sources, outside each source's exclusions. `q` holds keywords and optional `"quoted phrases"`; matching ignores case and works inside words, so a Korean stem finds the word with its particle attached. Results rank phrase matches first, then the number of distinct terms matched, then newest first; an empty `q` lists everything newest first. `folder` keeps entries at or under that folder (`~/` expands), `since` keeps entries dated on or after `YYYY-MM-DD`. `limit` defaults to 25, at most 100.

```json
{
  "entries": [{
    "id": "4f0c…", "source": "codex", "source_label": "Codex",
    "title": "Exits on an EMA20 close below EMA50 beat a fixed 3% stop…",
    "excerpt": "…at most 600 characters around the best match…",
    "category": "reusable-knowledge",
    "folder": "/Users/me/Projects/chart-lab", "folder_display": "~/Projects/chart-lab",
    "date": "2026-10-05",
    "origin": "/Users/me/.codex/memories/MEMORY.md#chart-lab-…/reusable-knowledge/…",
    "origin_display": "~/.codex/memories/MEMORY.md",
    "promoted_item_id": "",
    "suggested_text": "Exits on an EMA20 close below EMA50 beat a fixed 3% stop once fees reach 0.6% per side.",
    "suggested_category": "projects"
  }],
  "total": 4, "offset": 0, "limit": 25,
  "facets": { "sources": { "codex": 3, "claude_code": 1 }, "categories": { "reusable-knowledge": 2, "task": 2 } }
}
```

`facets` count the matches by source and category ignoring the `source` and `category` filters. `folder_unverified` marks a Claude Code project key that could not be decoded to an existing folder (`folder` is then the raw key); `truncated` marks a body cut at 64 KB.

### Promote an entry to global memory

**Endpoint:** `POST /api/external-memory/entries/{id}/promote`

```json
{ "text": "Report backtests net of fees.", "category": "how_you_work" }
```

Both fields are optional and default to the entry's `suggested_text` and `suggested_category`. The text becomes an approved explicit Personal HQ fact through the same path as Promote to global on a workspace Memory entry: one safe line of at most 500 characters, category `how_you_work`, `people`, `projects` or `routines`. The fact's evidence is `{source_kind: "external_memory", source_id: "external:<source>:<entry id>", summary: <entry title>}`; the origin path stays in the mirror entry, never in the evidence. The entry records the item it became (`promoted_item_id`), and promoting it again links that item instead of creating another, unless the item was forgotten. In `GET /api/personal-assistant/knowledge`, such an item's `source` carries `external` (the source id) and `external_entry_id`.

```json
{ "status": "promoted", "created": true, "item_id": "…", "href": "/profile#personalHQKnowledge",
  "message": "Promoted to global memory. Your assistant now knows it as your own fact.", "entry": { "…": "…" } }
```

`status` is `promoted`, `already_known` or `already_pending`. `400` for a wording or category that is not allowed, `404` for an id that is not visible (unknown, removed, or from a source that is off), `409 global_memory_unavailable` without a hired assistant and a Personal HQ, `409 global_memory_changed` when global memory changed or is full.

### Add the Claude account paste

**Endpoint:** `POST /api/external-memory/sources/claude_account/paste`

```json
{ "text": "## Preferences\n[2026-10-17] - Prefers plain language.\n- Lead with the result." }
```

The Claude account (`claude_account`, kind `paste`) keeps its memory on Anthropic's servers, with no API, so the user copies it from claude.ai (Settings › Memory, or Settings › Capabilities › "View and edit your memory", or by asking Claude to write its memories out verbatim) and pastes it here. The text replaces the previous paste, turns the source on, and is split at once: each bullet, numbered item, paragraph, or `[YYYY-MM-DD] - …` line is one entry; the nearest heading is its category (slugged, `account` when there is none); a leading `[YYYY-MM-DD]` is its date. An entry's id comes from its text, so a line that is unchanged in the next paste keeps its id and its promoted link; lines no longer present are marked removed. The paste is kept in `<data dir>/external_memory/paste/` and never logged. Answers with the same body as `GET /api/external-memory/sources` (the card's `paste_date` and counts updated); `400` for an empty paste or one over 256 KB ("split it and add it in parts"). The account source has no schedule and is not part of the daily sync.

### Copy for Claude import

**Endpoint:** `GET /api/external-memory/export/claude`

Returns `text/plain` (no caching): the user's approved Personal HQ facts and profile in claude.ai's five-category import format, one `[YYYY-MM-DD] - text` line per fact, oldest first, `[unknown]` when undated. Every heading is present even when empty:

```
## Instructions
[2026-09-30] - Response style: Plain language, no jargon
## Identity
[2026-09-30] - Name: Sam
## Career
## Projects
[2026-10-05] - chart-lab: fee-aware backtests of EMA exit rules.
## Preferences
[2026-08-01] - Reports backtests net of fees.
```

Mapping: the profile's saved preferences go to Instructions; its name, role, time zone (the profile records no place) and locale go to Identity; its specializations and About text go to Career; `projects` facts and facts promoted from a workspace go to Projects; every other approved fact goes to Preferences. Email is never exported, and neither is anything from the external mirror. Without a hired assistant the export holds the profile only. `503` when the profile or global memory cannot be read.

## Home Project Library Notifications API

After a reviewed library scan completes, a program Home keeps a small, model-free digest of what the scan found, may ask its bound Manager for at most three inert suggestions, and shows both through navigation-only entry points (PRD `library-manager-notifications`; contract in `docs/architecture/project-library.md`). Every route below is for the authenticated owner of that exact Home: any other owner, a linked project's ID, or a Home without an assistant program gets `404`. No route here scans, reads a folder, grants anything or changes notes.

### Get the Library Summary

**Endpoint:** `GET /api/workspaces/{workspaceID}/assistant-program/library/summary`

No query string (any is `400`).

```json
{
  "initialized": true,
  "revision": 12,
  "digest": {
    "scan_id": "…", "root_id": "…", "scanned_at": "2026-09-30T00:09:19Z", "coverage": "complete",
    "projects": 6, "new": 6, "updated": 0, "unavailable": 0,
    "unsupported_format": 1, "activatable": 5
  },
  "ready_proposals": 1,
  "proposal_run": { "scan_id": "…", "status": "skipped", "reason": "no_model", "proposals": 0, "started_at": "…", "finished_at": "…" },
  "feedback": [ { "kind": "next_action", "accepted": 1, "dismissed": 1, "updated_at": "…" } ],
  "route": "/workspaces/music-production-home/assistant#projectLibraryProposals",
  "words": { "source": "package", "noun": "Song", "noun_plural": "Songs", "roster_title": "Songs and assistants",
             "facts": [ { "kind": "track_count", "unit": "tracks", "unit_one": "track" } ],
             "fields": [ { "id": "key", "label": "Key", "kind": "text" } ] }
}
```

`words` is always present: the Home's pinned package words from its `project_card` section (`source: "package"`), or `source: "neutral"` with "Project", "Projects", "Projects and assistants" and empty `facts` and `fields` (see "Song Card, Roster and Field Suggestions" below).

An uninitialized library returns `{"initialized": false, "digest": null, "ready_proposals": 0, …}`. `digest` is the latest `complete` or `partial` scan's counts, or `null` when there is none or its folder was disconnected; it never carries a path or file name. When no compatible installed integration can be checked, `activatable` and `unsupported_format` are `0` and `setup_note` names why (`setup_check_unavailable`, `home_provider_unavailable`, `project_provider_unavailable`, or `provider_ambiguous` when every file type any team opens is opened by two). Each song is counted by its own team, the one whose file types include its listed format's (plain-song-team): a song whose type two teams open counts in neither. Each project folder of a folder of several of one app side by side is a song of its own and counts once; a row that still lists several of them as one song counts in neither until a reviewed scan lists its songs. `activatable` is guidance from saved state; a setup review repeats every check. `ready_proposals` counts ready suggestions among the shelf's newest 20. `proposal_run` is the Manager review receipt for the digest's scan: `started`, `finished` (reason empty or `proposal_limit`, `time_limit`, `token_limit`, `step_limit`, `model_error`) or `skipped` (`no_manager`, `no_model`, `provider_unavailable`, `unavailable`, `superseded`, `model_error`, `time_limit`, `interrupted`). `rules` (omitted when 0) is how many of the Home's approved rules the turn's model calls carried: a count, never their text; a turn that ran without them (none approved, or Memory unreadable) and a receipt from before the count was kept have none. `tokens` is the provider's total, rules included. `feedback` counts the owner's answers per suggestion kind; it is shown only and never reaches a prompt.

`POST …/library/roots/{rootID}/scans/review` (`{ if_revision, include_subfolders?, scope_id? }`) also answers `splits` when its scan would list a row of several side-by-side project folders as their songs (side-by-side-songs): `[{ entry_id, name, line, songs, continues?, tags?, dropped?: [{ field, label }] }]`, where `line` is "<row>: 1 song becomes N songs.", `continues` names the song that keeps a row that held one project folder, `tags` go to every song, and `dropped` names everything else written on a replaced row (a field the package declares by its own label). Nothing is read inside a project folder and nothing is written but the review. `POST …/scans/commit` applies them only with `apply_splits: true`, exactly as reviewed, in the scan's own write; a folder or row that changed since is `409` (`reason: "split_changed"`) and nothing is applied. Without `apply_splits` such a row stays one row.

Formats and backup folders (fl-studio-pro-tools-songs): a listed song's `format` is a host-table name, now `reaper`, `logic`, `ableton`, `fl-studio` (a folder with an `.flp` file) or `pro-tools` (a `.ptx` file; `.ptf` and `.pts` are not songs), in that order of precedence; the format filter and the formats line take the same names and the table's words. A folder holding files of two of them is one row that asks for a file choice. No scan of any kind, nor the first look behind Set up Base, lists an app's own backup folder or goes into it: Live's `Backup` and Pro Tools' `Session File Backups` directly inside a song folder of that app, and FL Studio's `Backup` anywhere, each only while it holds that app's project files. A scan never offers one it listed as a `known_scopes` choice, and a scoped scan started in one (a folder a top-level scan saw only from above) lists nothing; a row a Base already holds for one turns `unavailable` at the next complete scan and keeps its fields. An Ori without these formats answers `404` for a Base that lists such a song and writes nothing to it.

New songs with no tags (lead-brings-up-tags): `new_untagged` (omitted when 0) is how many of the songs the digest's scan created still have no tags and were not passed in a tagging round. Only a Base whose installed, enabled package declares a tags field and that can be changed now has one; a disconnected digest folder has none. It is drawn on every read and is a count only: the songs' IDs (`new_songs` in the library document) never ride on the summary. The suggestions list, the map badge ("N to tag") and the Action Center card show it.

Library upkeep (PRD `library-upkeep`): `last_complete_scan_at` is when the newest **complete** scan of a connected root finished (omitted when there is none; a partial or failed scan never moves it). The digest may also carry `moved` (songs this scan found at a new folder and relinked to their record) and `relink_conflicts` (folders left alone because more than one record matched); both are omitted when zero. Search rows (`GET …/library/projects`) and the detail row carry `moved: { root_id, relative_folder, from_root_id, from_relative_folder }` while the root's newest complete scan is the one that found the move.

### Set Stage, Status, Priority or Tags for Several Songs

**Endpoint:** `POST /api/workspaces/{workspaceID}/assistant-program/library/projects/fields/bulk`

```json
{
  "entries": [{ "entry_id": "…", "if_fields_revision": 3 }],
  "patch": { "status": "active" },
  "idempotency_key": "library-bulk-fields-…"
}
```

Owner only, strict JSON. `entries`: 1–100 unique songs, each with the fields revision the shelf showed. `patch` may name only `stage`, `status`, `priority` (0–5), `clear_priority` and `tags`; anything else (`extra` included), an empty patch, or `priority` with `clear_priority` is `400`. `tags: { id, add?, remove?, set? }` (home-songs-style) changes the Home's declared tags field (kind `tags`): `add` appends tags a song does not hold yet, `remove` takes tags away (matched with capitals, `#` and spaces aside), and `set` (what Undo sends) replaces a song's tags and cannot be combined with the others; every other plugin field stays as each song has it. A tag is 1–32 characters, no comma; a song holds at most 8, and one that would hold more is skipped with `too_many_tags`. An `id` that is not the Home's tags field, or a Home whose words declare none (its package turned off included), is `400`. Tags are stored with a leading `#` dropped, trimmed and inner spaces collapsed, in the spelling the Home's other songs already use for the same tag. The selected song's pane sends one entry. There is no review step. Each song is updated or skipped on its own, in one Home update:

```json
{
  "updated": [{ "entry_id": "…", "fields": { "status": "active", "revision": 4, "author": "…", "source": "reviewed_user", "updated_at": "…" } }],
  "skipped": [{ "entry_id": "…", "reason": "revision_changed" }],
  "replay": false
}
```

`reason` is `revision_changed` (edited since the shelf loaded), `not_found` or `too_many_tags`. The same `idempotency_key` with the same request returns the first outcome with `"replay": true`; with a different request, or once its outcome has aged out (the last 16 are kept), it is `409`. Each `fields` shows the song's declared plugin fields in `extra`.

The owner's list (`GET …/library/projects?folder_sections=1`) of a Home whose words declare a tags field carries each row's `tags` and, on the page, `tags: [{ value, count }]`: every tag in use over all the Home's songs (not only the filtered rows), one per tag, with how many songs hold it, most used first; `group=tags` groups by them. The agent read carries neither. A fields suggestion naming the tags field is refused with a message that only the owner sets it, and the Edit dialog's `patch.extra` may not name it (`409`; its stored tags are carried over).

**A tagging round's press (home-songs-tagging).** Each entry may instead carry its own `tags: { id, add?, remove?, set? }` and/or `pass: true | false`, with no shared `patch` (a request is one shape or the other; an entry with neither is `400`, and every `tags.id` must be the Home's tags field). This is how one press saves a batch whose songs get different tags, and how its Undo puts each back (`set: []`, `pass: false`). `pass: true` marks the song passed in the round, kept with it in the Home's library; it changes no field and neither revision, but is checked against `if_fields_revision` like a tag edit, and is refused (`400`) on a Home without a tags field. A tag new to the Home is kept in the first spelling the request gives it. Each `updated` item adds `tags_passed` when the song has any pass. A fresh `pass: true` also returns `undo_pass: { at, previous? }`: send it back with `pass: false` to restore the previous pass only if `at` is still current. Replays do not move the pass or issue another Undo. The owner's list page also carries `untagged`: every kept song with no tags, including passed songs. `tags_passed` on a row suppresses the question after Open; neither it nor `untagged` is on the agent read.

### Tagging Round

**Endpoints:**

- `GET /api/workspaces/{workspaceID}/assistant-program/library/tags/round?sitting=new&time_zone=<IANA zone>` → `{ sitting, left, passed, batch?: { by: folder | year | undated, label?, folder_label?, left, rows: [ …list row, entry_revision, from_name? ] }, tags: [{ value, count }], revision, read_only, lead?, details?, names? }`. Echo the returned `sitting` (server RFC3339 timestamp, including fractional seconds) to continue; `new` starts another sitting without a write. `left` counts the kept, untagged songs still eligible. Never-passed songs come first, then earlier passes oldest first; `passed` counts only untagged songs passed since the sitting started. Batches contain up to eight consecutive songs in one folder (or one save year for loose songs), using newest group save, then newest song save for ties. `batch.left` counts all remaining eligible songs in that group. `from_name` lists tags in use found as whole words in the song or folder name. Omitting `sitting` retains the legacy never-passed-only read. `first=new` (the lead's suggestions-list line, lead-brings-up-tags) puts the songs the last scan created that still have no tags and no pass first, in the round's own order among themselves and never in a batch with other songs; send it on every read of that sitting. Any other `first` value is `400`. Invalid query parameters return `400`; a Home without a declared tags field returns `409`.
- `POST …/library/tags/round/ask` (owner only) with the same `sitting` timestamp, `time_zone` and optional `first=new` query and `{ lead, details?, names?, rows: [{ id, entry_revision, fields_revision }] }` from that read, in batch order. `lead` is the bound lead on a writable Base. `details` and `names` echo what the owner saw, not permission. Ori verifies the batch and current consent and asks once, using the Base's list and aggregate counts. Project details and, separately, track names, markers and regions require the corresponding consent. → `{ suggestions?: { "<song ID>": ["<list word>", …] } }`; an empty answer, model error or timeout gives no picks. `409` with `reason: no_manager | no_model | busy | changed | unavailable` for a refused ask. No song, list or proposal is written. Keep picks in the current draft only; Save still uses `…/library/projects/fields/bulk`.
- Legacy explicit reset (not used by Go through them again): `POST …/library/tags/round/again` with `{ idempotency_key }` takes back the passes of every song still without tags, so the round goes through them again. → `{ cleared, replay }`. `400` on a Home without a tags field.
- Shortlist (Music Base only, owner only): `POST …/library/projects/{entryID}/star` with `{ starred: true | false }` stars or unstars one song by its ID in this Base. It sets the value, so a repeat changes nothing; it keeps the library's revision, and opens, links and creates nothing. `404` on another kind of Base; `409` with `reason: not_current` for a song no linked folder or connected workspace holds (its star may still be taken off). The owner's list (`GET …/library/projects?folder_sections=1`) then carries `starred` and `can_star` on rows and `shortlist` (how many current songs are starred in the whole Base), and accepts `view=shortlist` and `view=current` (only songs that can be starred now). The agent read carries none of it.
- Ideas and references (Music Base only, owner only): `GET …/assistant-program/collected?offset=N` returns `{ collected: { total, items, next_offset? } }`, newest first; an item is `{ id, kind: idea | reference, title, text?, clipped?, address?, host?, updated_at, song?: { name, entry_id? } }`. `address` is present only while the saved text passes Ori's address check, and `song.entry_id` only while the song is current. `POST …/assistant-program/collected` with `{ id, kind, title, text?, address?, entry_id? }` saves one as a note of the Base tagged `owner-only` and `song-idea` or `song-reference`; `id` is a UUID the caller chooses, so a repeat saves nothing twice. The address is checked as text and never contacted. `POST …/assistant-program/collected/{noteID}/song` with `{ entry_id }` changes the related song (`""` for none). Refusals carry `reason`: `title`, `text`, `address`, `not_current`, `already_saved`, `read_only`, `invalid`. In any workspace, a note tagged `owner-only` is left out of the note lists agents are given and has no Markdown file in the workspace's `notes/` folder; removing the tag shares it.
- Tags by kind (tags-by-kind): when the Base's tags field declares kinds, the owner's list read (`…/library/projects?folder_sections=1`) and the round also carry `tag_list: { revision, kinds: [{ id, label?, words: [{ value, count, starter? }] }] }` (declared kinds in order, then `other` with no label when it holds a word); a field without kinds carries none. The tag write (`…/library/projects/fields/bulk`) takes an optional `list_add: [{ value, kind }]`: words typed at a kind's "+" that the same write adds, recorded under that declared kind for each one a song got, unless the list already holds the word (`400` on a Base without kinds).
- `POST …/library/tags/list` (owner only, strict JSON, body up to 3 MiB) with `{ action: add | remove | move | restore | put_back, value, kind?, if_list_revision, if_count?, taken_from?, idempotency_key }` is one Edit list change. `add`, `move` and `restore` change the list only, never a song's tags. `add` needs a declared kind; `move`, `restore` and `put_back` also accept `other`. → `{ value, kind?, refused?: in_use | elsewhere | here | missing, count?, untagged?, taken_from?, list, replay? }`: a refusal writes nothing (`in_use` carries how many kept songs hold the word and, in `untagged`, how many of them hold no other tag; `elsewhere` the kind it is under). A `remove` of a word kept songs hold is refused as `in_use` (the question) unless it carries `if_count`, the number the question showed: when no more kept songs hold it now, the word comes off every song the library stores (left-out songs included) and off the list in one write, and the answer's `count` is how many kept songs it came off and `taken_from: [{ entry_id, if_fields_revision, at, value? }]` the songs for its Undo (not kept by Ori); when more do, it is refused as `in_use` again with the new count. `put_back` (that Undo) sends `taken_from` back as received with `kind` where the word was: the word goes back on each song still at `if_fields_revision`, at `at`, spelled `value` or as `value` at the top, and on the list under `kind`; `count` is how many kept songs got it back, and a song changed since keeps what it has. A retry with the same key replays and reports no songs. A page that read another list revision gets `409` with `reason: tag_list_changed`; nothing is merged or written. `if_count` on any other action, `taken_from` on any action but `put_back`, or a `put_back` without it is refused with `409` (as any malformed change is). `400` on a Base without kinds.
- `GET …/library/folders/match?time_zone=<IANA zone>` (home-songs-folders) → `{ folders: [{ root_id, label, moves, unable? }], read_only }`: each connected linked folder whose loose songs would move into year folders or Older versions, and how many. `unable` says why they cannot move from this request: `read_only`, `not_this_mac`, `not_browsable`, `away`, `protected`. Reads the saved list only; nothing is written.
- `GET …/library/folders/match/picture?root=<root_id>&time_zone=<IANA zone>` → `{ root_id, label, id, scanned_at?, folders: [{ name, songs }], loose, destinations: [{ id, name, kind: year | older, new?, holds?, songs: [{ name, set_up? }] }], stays: [{ name, reason, into?, older?, set_up? }], left_out?, moves, pairs?, unable?, read_only }`: one linked folder now and after the move. `reason` is `away`, `no_save_date`, `pair`, `name_taken`, `song_named` or `limit` (one move takes at most 500 folders). `404` for a linked folder the Home does not have connected.
- `POST …/library/folders/match` with `{ root_id, picture, time_zone, unticked: [destination id] }` moves the ticked folders as one move through Files' mover (local Mac only, exact origin) and answers with the move's answer: `{ move_id, moved, total, destination_label, message, outcomes: [{ name, path, result, message? }], unmatched?, undo?: { workspace_id, dir_id, move_id, text, … } }`. Undo is Files' `POST /api/workspaces/{workspace_id}/directories/{dir_id}/undo-move`. A picture the saved list no longer draws is `409` with `reason: picture_changed` (nothing moved); a Home that cannot be written `409 read_only`; an unknown tick or nothing ticked `400`. The same picture and ticks get the first answer.

### Readings of the Fed Folders

A reading says which of a fed folder's listed candidates the Home keeps and how they group (contract in [docs/architecture/home-sheet.md](../architecture/home-sheet.md)). The summary above carries `reading: { waiting, left_out }` only when the Home has one; read the rest only then. Owner only, strict JSON, and every branch is named by an ID the server issued: no path is accepted or returned. Search and detail rows carry `group`, the name of the folder a confirmed reading marks as the row's group; a left-out candidate is in no list, count or by-ID read.

**Endpoints:**

- `GET /api/workspaces/{workspaceID}/assistant-program/library/readings` → `{ revision, left_out_total, folders: [{ root_id, folder, rulings, left_out: [{ …ruling, folders: [{ id, name }], total }], suggestion?: { id, suggested_by, created_at, rulings }, cleared?, can_clear? }] }`. A ruling is `{ id, name, inside?, verdict: kept | left_out, reason?, note?, candidates, groups?, stays?, out_of_date?, suggested_by? }`. No query string (any is `400`).
- `POST …/library/roots/{rootID}/reading/confirm` with `{ suggestion_id, ruling_ids, idempotency_key, confirm: true }` applies the ticked rulings of the waiting suggestion and records the others as the owner's choice. → `{ applied, declined, out_of_date, replay }`.
- The readings also carry, per folder, `review?: { suggestion_id?, suggested_by?, created_at?, shown, count, loose_digest?, pictures: [{ id, kind: groups | left_out | pairs | loose, count, rulings?, out_of_date?, leaves?, returns?, kept_back?, stays?, sentence?, name?, inside?, level?, tiles?, more_tiles?, reason?, folders?, more_folders?, pairs?: [{ id, members: [{ id, name, inside?, saved?, set_up?, leaves? }], keep?, why? }], saved? }] }`, and for the Home `asked?: { status, reason?, agent_name?, started_at, finished_at? }` and `rules?: { approved, max, revision }` (docs/architecture/home-sheet.md, "The review").
- `POST …/library/roots/{rootID}/reading/confirm` also takes `suggestion_id: ""` for a review of what Ori found, `loose_digest`, `pairs: [{ id, keep }]`, `pairs_ticked`, and `rules: { revision, sentences }`. The reading is saved first; → adds `seen, unread, loose_out_of_date, pairs_left, pairs_kept, pairs_out_of_date, confirm_key` and, with sentences, `rules: { saved, already?, refused?: [{ text, reason }], approved, max, not_saved?, error?, reason?: full | changed | too_many | unavailable }`. A save that would record more than 256 rulings is `409` (`reason: "reading_full"`) and saves nothing.
- `POST …/library/roots/{rootID}/reading/rules` with `{ confirm_key, revision, sentences }` saves again the sentences a saved review could not make rules; only for that folder's last saved review (else `409`). → the `rules` object above.
- `POST …/library/reading/ask` with `{ note?, idempotency_key }` asks the Home's manager to read the linked folders now (no scan). → `202 { status: "started", started_at }`; `409` with `reason` `no_manager`, `no_model`, `no_guidance`, `busy`, `nothing` or `unavailable`. The summary's `reading` carries `uncovered` and `asked`.
- `POST …/library/roots/{rootID}/reading/put-back` with `{ id, idempotency_key }` keeps a left-out branch, or one left-out folder, again. → `{ replay }`.
- `POST …/library/roots/{rootID}/reading/clear` with `{ idempotency_key, confirm: true }` removes the folder's confirmed rulings. → `{ replay }`.

A suggestion that was replaced or already confirmed, an ID that is not left out, and a reused key with another request are `409` (`reason: "stale_review"`); an unknown root is `404`.

### Fill the Home's Sheet

**Endpoint:** `POST /api/workspaces/{workspaceID}/assistant-program/library/fill` with `{ request_id }`

`proposal_run` carries `reason: "filling"` when the Manager's turn asked for a fill and `"not_filled"` when it did not, and `after_fill: { fill_id, status, reason?, model?, tokens?, rules?, started_at, finished_at? }` for the second turn that writes the brief when a fill has ended (`rules`: that turn's own count; it reads the rules again when it starts).

The owner asks the Home's app assistant to fill in every row that needs it (contract in [docs/architecture/home-sheet.md](../architecture/home-sheet.md)). Nothing is scanned and no model of the manager's is called. Owner only, strict JSON; a retried `request_id` (1–100 characters) returns the request it first made, and while one works that one is returned. Answers `{ fill }`, the same projection the summary carries. With the Home's details off, or a Home nothing installed can fill, it is `409` (`reason: "fill_refused"`).

`fill` in the summary is present only for a Home the hand-off reaches while its details are on: `{ request?, unfilled, reason?, update? }`. `unfilled` is how many rows a request made now would fill. `reason` is why one would need the owner first, looked at now (`no_model`, `no_assistant`, `assistant_missing`, `plugin_update`, `package_update`), and `update` names what to update. `request` is the newest request: `{ id, request_key, boot_id, started_by: manager | owner, starter_name?, filler_name?, model?, columns, rows, state, reason?, counts: { filled, empty?, too_large, unreadable, changed, failed, left }, failed_rows?: [{ row, reason }], tokens?, created_at, started_at?, ended_at? }`, with `state` one of `submitted`, `working`, `needs_owner`, `completed`, `stopped` (`plugin_failed`, `time_limit`, `restarted`, `no_call`, `model_error`) or `canceled` (`details_off`). `empty` is how many of the `filled` rows were read and held nothing. It names no row by name, no path and no value.

`fill_offer: { rows }` is there instead on a writable Home that was never asked about its details, when a fill could run and `rows` songs need one. It reads nothing; answering it is `song-details` with `learn: true` below.

### Dismiss a Suggestion

**Endpoint:** `POST /api/workspaces/{workspaceID}/assistant-program/library/proposals/{proposalID}/dismiss`

```json
{ "confirm": true, "idempotency_key": "…" }
```

Strict JSON: exactly these fields, no duplicates. Marks one waiting suggestion (any kind, including `fields`) dismissed and remembers its (project, kind) for seven days so a scan review does not suggest it again; nothing else changes. Allowed while the Home provider or Manager is unavailable (the suggestion then reads `unavailable`). Returns `{ "proposal_id", "dismissed_at", "replay" }`; repeating the same key replays. `400` without `confirm: true` or for any other body; `404` for an unknown suggestion; `409` when it is no longer waiting (already dismissed under another key, confirmed, stale or expired).

### List Home Library Cards

**Endpoint:** `GET /api/action-center/library`

```json
{
  "items": [
    {
      "home_id": "…", "home_name": "Music Production Home",
      "route": "/workspaces/music-production-home/assistant#projectLibraryProposals",
      "scanned_at": "…", "coverage": "complete",
      "projects": 6, "new": 6, "activatable": 5, "ready_proposals": 0, "new_untagged": 3
    }
  ],
  "total": 1
}
```

One derived card per Home the current owner holds whose digest has `activatable > 0`, that has ready suggestions, or whose last scan's new songs still have no tags (`new_untagged`, omitted when 0), newest scan first, at most 20. Cards are not opportunities: they have no dismiss, snooze or resolve and disappear once nothing is ready. A missing or failing source returns an empty list.

### Event and Setting

A completed or partial scan publishes one in-process `library.scan_completed` event (`home_id`, `scan_id`, `root_id`, `coverage` and the digest counts only); failed, cancelled, interrupted and replayed scans publish nothing. The optional `library_manager_token_budget` in `settings.json` lowers the token cap of the Manager's review turn below the default and maximum of 20,000.

## Home Library: Open a Song and the Shared Assistant

Every route is for the authenticated owner of that exact Home (`404` otherwise) and takes a strict JSON body: unknown fields are `400`, and any `path` or `folder` field is refused (the browser never names a folder).

### Open a Listed Project

**Endpoint:** `POST /api/workspaces/{homeID}/assistant-program/library/projects/{entryID}/open`

```json
{ "request_id": "open-7f3a", "selected_file": "Song 001 alt.rpp" }
```

Makes the project's workspace (or uses the one it already has), records File-only mode, fills its required project roles under the Home's standing staffing consent and seeds its first task. `selected_file` names one of a folder's project files; a folder with several files of one app needs none (the newest saved is attached), and a folder with project files of more than one app does. Answers `200` with `{ entry_id, workspace_id, route, created, staffing, agent_name, first_task }`, where `staffing` is `added` (the shared assistant was created), `joined` (bound), `already` (the role was filled), `off` (switched off: no agent), `none` (no consent), `not_shared`, `consent_stale`, `assistant_missing`, or one of the stops listed under "Add the Shared Assistant to a Connected Project" (`failed`, `unsettled`, `reconcile`, `needs_model`, `invalid`, `read_only`, `unavailable`, `unavailable_target`): a failed write is reported as such, never as `none`. The same `request_id` finishes a half-done open instead of making a second workspace. `409 needs_choice` with `project_files` when the folder has project files of more than one app and no `selected_file`; `409 consent_stale` (before anything is made) when the installed blueprint's team changed since the consent; `409 needs_model` before the workspace is made when the assistant would be created and no model is set. Search rows carry `can_open` for the rows this can open: a catalog row whose format exactly one installed song team takes (plain-song-team). The owner's list (`folder_sections=1`) also carries `song_formats: { one, ambiguous? }`, the formats exactly one team takes and those two or more do; the Songs dialog offers Put on the map by it. Each song's team is the one whose file types include its format's; a song whose type two teams take is `provider_ambiguous`. A song that is one project folder of several side by side (several Logic projects in one folder) goes on the map by itself: its workspace's work folder is that project folder alone, nothing inside it is listed or read, and a second song of the same folder goes on the map too. A row that still lists such a folder as one song is `projects_side_by_side` and not put on the map until a reviewed scan lists each project as its own song. A song's first look is seeded only for a format the host table has a saved-file summary for.

### Add the Shared Assistant to a Connected Project

Library activation (`…/activation/review` and `…/commit`) only connects a project; it never adds an agent. A confirmed bulk setup, a repair of projects already on the map and the project's own empty roster add the shared assistant of the project's own song team (a Base holds one per team: REAPER's team's assistant for REAPER songs, the Song Assistant for songs from apps with no plugin of their own; plain-song-team) through this staffing-only finish, under the consent the owner already gave. It never grants or renews consent, turns sharing on, replaces a deleted assistant, writes a ticket, selects a mode, seeds work, reads a project file or calls a model. Bodies are strict (unknown, duplicate and trailing fields are `400`; `request_id` ≤ 120 characters).

**Endpoint:** `GET /api/workspaces/{homeID}/assistant-program/library/staffing`

Inert preview for projects not yet connected: `{ sharing, plan, agent_name, role_label, message, blueprint_id?, others? }`. `plan` is `create` (the first project makes the shared assistant), `join` (it exists), or a reason it cannot be added (below), with `message`. It reserves nothing. It is the Base-level team's plan; `?entry_id=` makes it that song's own team's (the team its file type names). `blueprint_id` names the plan's team the way a song's activation read does (`plugin:<plugin>:<blueprint>`). `others` are the same plans for the Base's other teams, so a review of several songs can say which assistant each one gets: a song of another team joins that team's assistant only when the Base already has it and it is switched on.

**Endpoint:** `GET /api/workspaces/{homeID}/assistant-program/library/projects/{entryID}/staffing`

Inert per-row status: `{ entry_id, connected, workspace_id, filled, shared, agent_name, role_label, plan, message }`. `shared` says whether a filled role is held by the shared assistant or the project's own agent; a role bound to a deleted shared assistant reads `filled: false` with `plan: assistant_missing`.

**Endpoint:** `POST /api/workspaces/{homeID}/assistant-program/library/projects/{entryID}/staffing`

```json
{ "request_id": "staffing-9c1", "team_digest": "…" }
```

`team_digest` is the `sharing.team_digest` the person confirmed; the consent of the song's own team must still be for exactly that team inside the operation (`409 sharing_changed` otherwise). In a review of several songs the digest is the Base-level team's; a song of another team then gets that team's assistant only when it is already approved, on and hired (a join, never a create). Answers `200` `{ entry_id, workspace_id, staffing: { state, agent_name, role_label, shared, warning? } }` for `added`, `joined` and `already`, and `409 { reason, error, workspace_id, staffing, sharing }` for every other state. A `request_id` reused for another project or approval is `409 request_reused`; `409 not_connected` for a row not on the map. The finish converges on current state, so repeating a request (after a lost answer or a restart) only fills what is missing.

| state | meaning |
| --- | --- |
| `added` / `joined` / `already` | role filled by a new shared agent / the existing one / was already filled (own or shared). `warning: copies_untracked` when the agent was recorded but tracking this project's copy failed |
| `none` / `off` / `consent_stale` / `unavailable` / `invalid` | no consent / switched off / older team (consent, installed and the project's pinned digests differ) / no installed blueprint / unreadable record: review sharing on the Home |
| `not_shared` | no shared role for this project, or the consent covers another blueprint |
| `assistant_missing` | the recorded shared agent is gone: use the re-add above, then retry |
| `needs_model` | a new assistant needs a configured model (checked before anything is reserved; joining needs none) |
| `reconcile` | an agent no project proves the consent created already holds the reserved name: the owner renames or removes it, then retries |
| `failed` | a write failed and the role is still empty; retry |
| `unsettled` | the assistant is bound but not yet recorded as the shared one; retry completes it |
| `read_only` / `unavailable_target` | the Home's integration is unavailable / the Home or project is not active or not the caller's |

**Endpoints:** `GET` and `POST /api/workspaces/{workspaceID}/library-staffing`

The same status and finish from a project's own workspace. The server resolves the workspace's Home and the one catalog row linked to it; the body of the POST is the same (`request_id`, `team_digest`). `GET` answers `{ eligible: false }` for a workspace that is not a library project of the caller's Home, has no or more than one catalog link; `POST` answers `409 not_eligible`. Another owner's workspace is `404`. When eligible, `GET` adds `home_id`, `home_name` and `team_digest` to the row status.

### The Staffing Switch

`GET /api/workspaces/{homeID}/assistant-program/library/roots` includes `sharing`: `{ state: none | on | off | stale | unavailable, role_label, agent_name, assistant_missing, team_digest, hired?, offer_dismissed?, reads_nothing? }`. `hired` is true while the Home has its shared assistant (the consent records it and the agent exists), whether it was hired by the folder agent's Set up or by the offer below; `offer_dismissed` is true once the owner answered "Not now" to the one offer for a Home set up before the assistant was hired at setup. `sharing` is the Base-level team's (the one song team another package provides, or the Base's own when it is the only one); `more_sharing` lists the same view for each other song team, each with its own switch and its own "Not now" (plain-song-team). `reads_nothing` marks the Base's own team's assistant (the Song Assistant), which never reads project files. Every call below names a team by `team_digest`; none is the Base-level team's, and each answer carries both `sharing` and `more_sharing`.

**Endpoint:** `POST /api/workspaces/{workspaceID}/assistant-program/library/sharing/offer`

`{ "request_id": "…", "team_digest": "…"? }` — the owner's "Not now" to the Home's offer to add a team's shared assistant. It is remembered on the Home and nothing is granted or hired; the switch stays as it is. Asking again is a no-op. Accepting the offer is the same call as turning the switch on above.

**Endpoint:** `POST /api/workspaces/{homeID}/assistant-program/library/sharing`

```json
{ "request_id": "switch-1", "enabled": false, "team_digest": "…" }
```

`enabled: false` switches the consent off (it keeps its assistant; opening a song then adds no agent). `enabled: true` records a fresh consent (`source: home_switch`) and must echo the `team_digest` the switch showed (`409 sharing_changed` otherwise); this is also how a Home made before the consent existed opts in, and how a changed team is re-confirmed once.

**Endpoint:** `POST /api/workspaces/{homeID}/assistant-program/library/sharing/assistant`

`{ "request_id": "…", "team_digest": "…"? }` — after a team's shared assistant was deleted, clears it from that team's consent so the next song of the team opened creates a new one (the next free name) and records it.

### Song Details (tempo, length, track count)

`GET /api/workspaces/{homeID}/assistant-program/library/roots` also includes `song_details`: `{ state: none | on | off, names, app_name, reader_name?, reader_notice?, reader_update? }`. `reader_name` is the reviewed list's name for the installed app plugin that reads the project files (omitted when none does); the page's approval words say "<reader_name> reads … and Ori keeps only those". `reader_notice` is true only while the consent is on, a reader is named and the Home approved before the plugin read the files and was never told. `reader_update` is the reviewed list's name for an installed, enabled app plugin that declares no reader (omitted when one does, or none is installed): the switch's note says "Update <reader_update> to read songs". Ori has no reader of its own, so with neither field nothing reads these songs. The folder agent's `songs_offer` likewise carries `update` (the plugin's name) in place of the offer to learn the songs when the plugin that owns the songs' format cannot read them yet; there is then nothing to answer. Once a reading has ended, its `learning` carries the same `update` (left out when the reading stopped because the plugin cannot read, whose own sentence says so): the card says "Update <update> to read songs" with the update, and `not_read` then names only the songs no plugin reads. `none` means the Home never agreed (it was made before this, or step by step) and has no switch. `names` is true while the switch is on and its consent also covers track names, markers and regions (the owner's yes to the folder agent's offer to learn the songs, or to the switch's own question); the folder card's consent covers the numbers only. Search rows (`GET …/library/projects`) and detail sources carry `facts: { tempo_bpm, tempo_varies, length_seconds, track_count }` when known and the switch is on; unknown parts are left out. A project's own detail (`GET …/library/projects/{entryID}`) and the song's own card (`GET /api/workspaces/{workspaceID}/song-card`) also carry `learned` (track names, markers and regions, or why the song was not read) under a names consent; no list, search or roster response ever does.

**Endpoint:** `POST /api/workspaces/{homeID}/assistant-program/library/song-details`

```json
{ "request_id": "song-details-1", "enabled": false }
{ "request_id": "song-details-2", "enabled": true, "names": true }
{ "request_id": "learn-1", "enabled": true, "names": true, "learn": true }
```

`enabled: false` stops later scans from reading project files and clears every stored fact (numbers, track names, markers and regions) and the collection brief in the same Home write; the folder agent then also drops the summary and goal it wrote from them. `enabled: true` turns it back on and is the owner's new answer: `names: true` is the full wording (the numbers, track names, markers and regions) and makes the consent cover names, a new and broader grant; `names: false` (or no `names`) resumes the numbers only; an answer no wider than the consent changes nothing. No scan starts; facts return with the next one. Answers `200` with `{ song_details: { state, names, app_name, reader_name?, reader_notice? } }`; setting the current state is a no-op. Turning it on with `names: true` is the answer to the question that names the reader, so it also records that the owner was told. `learn: true` is the owner's first answer on a Home with no consent record, taken only while the summary's `fill_offer: { rows }` stands (there is something to fill, and something installed to fill it): it records the consent of the folder agent's offer and reads nothing, and the page then asks for the fill. It needs `enabled` and `names` (`400` otherwise), changes nothing on a Home whose details are on, and is refused with `409 song_details_off` on one whose switch is off. `409 song_details_not_granted` when the Home has no consent record and no such answer may be given; `409 provider_unavailable` for `enabled: true` on a read-only Home (off still works). A scan review on a Home whose switch is on discloses the read: `reads_song_facts: true` and a `scope` that names what is read (the three numbers, or the three numbers and the track names, markers and regions).

**Endpoint:** `POST /api/workspaces/{homeID}/assistant-program/library/song-details/notice`

`{ "request_id": "…" }` — the owner saw the one notice that the app plugin, not Ori itself, now reads the project files (shown while `song_details.reader_notice` is true). It records the time on the Home's consent and changes nothing else: not the scope, the source, the offer or the switch. Answers `200` with `{ song_details }`, where `reader_notice` is now absent. Asking again is a no-op; a Home with no consent answers `200` with `state: none` and gets no consent from it. `400` for a missing or oversized `request_id`.

### The Manager's Collection Brief

`GET /api/workspaces/{homeID}/assistant-program/library/proposals` also returns `manager_label` (the Home's Manager role label) and, on a Home whose switch is on, `brief: { scan_id, text, agent_name, model, created_at }` when the Manager's post-scan turn wrote one for the latest scan. The brief is plain text (at most three sentences and 500 characters, no paths or links), never a suggestion: it adds nothing to `ready_proposals`. `GET …/library/summary`'s `proposal_run` carries `mode: "brief"` for such a turn.

### Edits to the Shared Assistant

`PATCH /api/agents/{name}` that changes the model, provider, reasoning effort, temperature, max tokens or system prompt is carried into every project copy the consent tracks for that agent, except a copy changed in its own project. The response then includes `carried: { updated: [{id, name}], customised: [{id, name}] }`. `GET /api/agents/{name}/detail` adds `workspace_count` and `workspaces`, and leaves copies that are still in step out of `origin.customised_in`. A chat answered by a workspace's own copy never writes that copy back to the user's agent.

## Song Card, Roster and Field Suggestions

A linked song's card, the Home's roster, and owner-reviewed field suggestions from the Home Manager or a song's keeper (PRD #792; contract in `docs/architecture/project-library.md`, "Song card and roster projection" and "Card fields and agent suggestions"; words in `docs/architecture/independent-program-homes.md` §3.2). Nothing here scans, reads a project file or calls a model, and no agent has an HTTP route: agents suggest only through the `home_library_propose_fields` and `project_card_propose_fields` tools. Every response's `words` has the shape shown under "Get the Library Summary"; plugin fields appear only under IDs those words declare, and a stored ID the package no longer declares is never sent.

### Get a Song Card

**Endpoint:** `GET /api/workspaces/{workspaceID}/song-card` (the song's own workspace; owner only, `404` otherwise; no query string)

```json
{
  "linked": true, "home_id": "…", "entry_id": "…", "title": "Night Drive",
  "facts": { "tempo_bpm": 92, "length_seconds": 221, "track_count": 14 }, "facts_state": "on",
  "keeper_agent_name": "Song Assistant", "open_work_counts": { "…": 0 },
  "fields": { "stage": "mixing", "status": "active", "next_action": "Print the vocal stems",
              "blockers": ["Waiting on the bass take"], "deliverables": [], "milestones": [],
              "extra": { "key": ["F minor"] }, "revision": 7 },
  "suggestions": [ { "id": "…", "agent_name": "Song Assistant", "proposer_kind": "keeper",
                     "created_at": "…", "expires_at": "…",
                     "proposed_fields": { "next_action": "Comp the chorus vocal" }, "reason": "…" } ],
  "words": { "source": "package", "noun": "Song", "…": "…" },
  "home_name": "Music Production Home", "status_line": "14 tracks · 92 BPM · 3:41 · …",
  "home_route": "/workspaces/{slug}", "home_entry_route": "/workspaces/{slug}/assistant#projectLibraryPanel"
}
```

`{ "linked": false }` for a workspace that is not a Home's song. `fields` and `suggestions` appear only for a connected entry (none for a broken or diverged link). `suggestions` are the entry's `ready` `fields` suggestions, newest first; `reason` is untrusted agent text. A song whose Home is gone keeps a card with neutral `words`.

### Get the Home Roster

**Endpoint:** `GET /api/workspaces/{workspaceID}/assistant-program/library/roster` (Home owner only; no query string)

Returns `{ rows, total, words }`. Each row: `workspace_id`, `entry_id`, `title`, `keeper_agent_name`, `last_session`, `last_saved_at`, `facts`, `open_work_counts`, `workspace_route`, and the entry's raw `stage` and `next_action` (omitted when unset; the browser labels and shortens them).

### Suggestions: List, Review and Commit

**Endpoint:** `GET /api/workspaces/{workspaceID}/assistant-program/library/proposals`

`{ revision, rows: [{ proposal, name, status }], total, manager_label, brief? }`, newest 20. A `fields` row's `proposal` carries `kind: "fields"`, `proposed_fields` (`next_action`, `blockers`, `deliverables`, `milestones`, `extra`; only the named ones), `proposer_kind` (`manager` or `keeper`), `proposer_workspace_id`, `fields_revision` and, once replaced by a newer suggestion from the same proposer kind, `withdrawn_at`. `status` is `ready`, `stale`, `expired`, `dismissed`, `withdrawn` or `unavailable`; only `ready` offers Accept.

**Endpoints:** `POST …/library/proposals/{proposalID}/review` (body `{}`), `POST …/library/proposals/{proposalID}/commit` (`{ "review_token", "idempotency_key", "confirm": true }`)

Both route by the saved suggestion's kind (next action or `fields`; any other kind is `409`) and build the patch from the saved suggestion, never the request. Review returns the usual field review (`token`, `entry_id`, `before`, `after`, `expires_at`); commit returns `{ entry_id, fields, replay }`. The written fields are the owner's (`source: "reviewed_user"`). A `fields` suggestion naming a plugin field the Home's package no longer declares, or one that is not `ready`, is `409`. Accept and dismiss are counted in `feedback` under kind `fields`.

**Endpoints:** `POST …/library/projects/{entryID}/fields/review` and `…/fields/commit` (the owner's own edit) accept `patch.extra`: declared IDs only, 1 to 16 lines of 1 to 240 characters each, one line for a `text` field (`409` otherwise). It replaces the declared map (`{}` clears it); stored IDs the package no longer declares are carried over unchanged. `GET …/library/projects/{entryID}` shows the declared extras in `fields.extra`.

## Home Profile API

What a Home knows about where its owner works, under the rows the Home's installed package declares in `home_profile` (contract: `docs/architecture/independent-program-homes.md` §3.2; states: `docs/architecture/music-setup-onboarding.md` S4c). Every route is for the authenticated owner of that exact Home: a linked project, another person's Home or any other workspace is `404`. Request bodies are strict JSON (an unknown or duplicate key is `400`) and carry a `request_id`; repeating one replays the earlier result (`replayed: true`) instead of writing again. Nothing here is an agent tool.

**Endpoint:** `GET /api/workspaces/{homeID}/assistant-program/profile`

Detects nothing and reads no folder. Takes no query string.

```json
{
  "available": true,
  "read_only": false,
  "title": "Your studio",
  "intro": "What Ori knows about where you make music. Detected values are hints until you confirm them.",
  "fields": [{ "id": "apps", "kind": "apps", "label": "DAWs on this Mac" }],
  "revision": 3,
  "profile": {
    "schema_version": 1,
    "revision": 3,
    "declared_by": { "plugin_id": "music-project-management", "version": "0.2.0", "title": "Your studio", "labels": { "main_app": "Main DAW" } },
    "detected_at": "…",
    "apps": [{ "id": "reaper", "name": "REAPER", "detected": true, "detected_at": "…", "version": "7.28", "confirmed_at": "…" }],
    "main_app": { "id": "reaper", "source": "detected", "reason": "only_app", "confirmed_at": "…" },
    "templates": {
      "consent": { "granted_at": "…", "source": "home_review" },
      "read_at": "…",
      "app_id": "reaper",
      "items": [{ "name": "Band Session", "kind": "project", "file": "Band Session.RPP", "modified_at": "…" }]
    },
    "defaults": { "tempo_bpm": 120, "time_signature": "4 4", "sample_rate_hz": 48000, "bit_depth": 24, "source": "owner", "confirmed_at": "…" }
  },
  "choices": { "min_tempo": 40, "max_tempo": 240, "time_signatures": [{ "value": "4 4", "label": "4/4" }], "sample_rates": [44100, 48000, 88200, 96000, 176400, 192000], "bit_depths": [16, 24, 32] },
  "templates": { "state": "listed", "app_id": "reaper", "app_name": "REAPER", "folders": ["ProjectTemplates", "TrackTemplates"], "consented": true },
  "facts_operation": true
}
```

- `available: false` (and nothing else) for an owner's Home whose installed package declares no profile.
- `read_only: true` when the Home's provider is unavailable for changes: values stay readable and every write below is `409 home_read_only`.
- `profile` is `null` and `revision` is `0` before anything was detected or saved. Request receipts are never returned.
- Every value says where it came from: `source: "detected"` is a hint until `confirmed_at` is set; `source: "owner"` is the owner's instruction. `main_app.reason` is `only_app` or `library_majority` on a detected value. A hidden application has `hidden: true` and is never shown to agents.
- `templates.state` is one of `detect_first`, `other_app`, `plugin_missing`, `update_plugin`, `not_read`, `listed`, `empty`, `problem` (with `problem: read_failed | operation_unavailable`) or `unsupported`. `items` holds at most 64 names with a bare file name each, never a path; `truncated: true` means the list is not everything: the folders hold more, some sit in subfolders, a name could not be shown as one plain visible line, or a folder could not be read. With no items at all, `empty` plus `truncated` reads "Nothing could be listed…" on the card, not "No templates were found".
- `profile.templates.empty_reason` says why a read that worked listed nothing, when that is not simply empty folders: `no_folders` (the application has no templates folders at all; the card says "<app> has no templates folders yet… Save a template in <app>, then press Read again.") or `app_not_found` (the project plugin did not find the application where it looks). It is cleared by the next read that lists something and by Forget.
- `GET /api/workspaces/{id}/assistant-program` carries `home_profile_title` on the Home itself when its installed package declares a card. The Home's workspace page uses it for a link, named by that title, to `/workspaces/{slug}/assistant#homeProfilePanel`; arriving there scrolls to the card and focuses its heading.
- `templates.consented` is `true` while the record holds an agreement that was not taken back, whatever the state. A list read earlier stays on the record (and in the agents' context) when no new read can happen (`other_app`, `plugin_missing`, `update_plugin`, `unsupported`); the card shows it and offers Forget in every one of those states. `problem` with `operation_unavailable` is reached only once the plugin can list templates again: it is a setup card's read that met a plugin too old to list them, and Read again retries it under the same consent.
- `time_signatures` are the options of the `time_signature` input on the blueprint the Home's projects are created from; empty when that plugin is not installed.

**Endpoint:** `POST /api/workspaces/{homeID}/assistant-program/profile/detect`

`{ "request_id": "…" }` — looks for installed applications (bundle names from the host tool table in `/Applications` and `~/Applications`; no symlink is followed and nothing inside a bundle is read) and asks the project plugin's facts operation for the application's version only. Records what it finds as hints, keeps everything the owner confirmed, hid or chose, and proposes a main application when the owner has not said: the only one found, or with several the one whose project format has strictly the most entries in the Home's library, otherwise none. Answers with the card.

**Endpoint:** `POST /api/workspaces/{homeID}/assistant-program/profile/fields`

```json
{ "request_id": "…", "if_revision": 3, "main_app": "reaper", "confirm_apps": ["reaper"], "hide_apps": ["logic-pro"], "show_apps": [], "defaults": { "tempo_bpm": 96, "time_signature": "3 4" } }
```

Every part but `request_id` and `if_revision` is optional; what is absent is left as it is. `main_app` equal to the proposed one confirms it; another id replaces it with `source: owner`; `""` clears it. `confirm_apps` marks a found application as the owner's, `hide_apps` is "Not mine" (it also clears a main application or templates list that was that application's), `show_apps` brings a hidden one back as a hint. `defaults` replaces the whole set: a part left out is no longer set, and `{}` clears them. `409 home_profile_changed` on a stale `if_revision`; `400` for an application that was not detected, an id named twice, a tempo outside 40 to 240, a time signature that is not one of the choices, or a sample rate or bit depth outside the fixed lists.

**Endpoint:** `POST /api/workspaces/{homeID}/assistant-program/profile/templates/review`

`{ "request_id": "…" }` — reads nothing and stores nothing. Answers `{ review_id, app_id, app_name, folders, sentence }` for the consent dialog. `409 plugin_operation_unavailable` when no installed project plugin offers a facts operation; `400` when templates cannot be read for this Home's applications (nothing detected yet, or the application is not found, hidden or not the main one).

**Endpoint:** `POST /api/workspaces/{homeID}/assistant-program/profile/templates/commit`

`{ "request_id": "…", "review_id": "…" }` — records the consent (`source: home_review`; an active consent is kept) and calls the facts operation once with `include_templates: true`. Answers with the card. `409 home_profile_changed` when the review no longer describes the Home (for example after Forget). That is checked before the read and again on the record being written, so a Forget, another consent or a main-application change that lands while the plugin is answering wins and nothing from that read is stored. `409 plugin_operation_unavailable` when there is no operation, and nothing is recorded. A read that fails after the owner agreed keeps the consent and answers `200` with `templates.state: "problem"`.

**Endpoint:** `POST /api/workspaces/{homeID}/assistant-program/profile/templates/forget`

`{ "request_id": "…" }` — clears the list and sets `consent.revoked_at` in one write. A later read needs a new review.

**Related.** `POST /api/workspaces/template-agent-plan` adds `group_requirement.home.input_defaults: { values: { tempo, time_signature }, note }` when the destination Home has saved defaults the selected blueprint's own inputs accept; the Create dialog shows them in fields the person has not changed. The Home's agents receive the profile in their context block, and its primary Manager has the read-only tool `home_profile_read`.

## Home Resource Workspaces API

A Home may allow one resource workspace (REAPER Studio; contract `docs/architecture/reaper-studio.md`). It is created through the ordinary Create Workspace flow with the Home locked as its required parent; a second one is refused with `409` and code `resource_workspace_exists`, carrying `existing_workspace_id`. The same state (`resource_workspace_exists`, action `open_existing_workspace`) is returned by the creation review.

### Get Resource Workspaces

**Endpoint:** `GET /api/workspaces/{workspaceID}/assistant-program/resource-workspaces`

Owner of that exact Home only (anything else is `404`). Reads installed plugins and the Home's own children; it creates, inspects and calls nothing.

```json
{
  "resource_workspaces": [
    {
      "attachment": { "provider_plugin_id": "reaper-plugin", "blueprint_id": "reaper-studio", "label": "REAPER Studio", "description": "…" },
      "state": "not_created",
      "template_id": "plugin:reaper-plugin:reaper-studio"
    }
  ]
}
```

`state` is `available` (it exists; `workspace` is `{id, name, url}`), `not_created` (`template_id` opens Create Workspace), `provider_missing`, `provider_disabled`, `provider_incompatible` (the project plugin lacks a matching resource blueprint), or `home_unavailable` (the Home's pinned package is unavailable; existing resource workspaces are still listed with their names). An existing workspace is returned with every state so it can be opened.

### Resource Catalog (the Studio's own page)

Owner of that exact resource workspace only; anything else is `404`. GETs read Ori's own files and call no plugin operation. POSTs take strict JSON (unknown fields, duplicate keys and trailing data are `400`). The page is `/workspaces/<slug>/catalog`, and `?entry=<entry_id>` opens one entry. Contract: `docs/architecture/reaper-studio.md` §6–§8.

| Method and path | Purpose |
| --- | --- |
| `GET /api/workspaces/{workspaceID}/resource-catalog` | Words, category states and counts, this computer's approved sources with their last read, provider availability, the running or last inspection |
| `GET …/resource-catalog/entries?q=&category=&kind=&source=&favorites=1&state=&cursor=&limit=` | Rows (default 25, at most 100); `cursor` is bound to both revisions, and a stale one is `409 page_stale`. A row whose name repeats within its source and kind carries `identity_hint` (the plugin's native identity) |
| `GET …/resource-catalog/entries/{entryID}` | One entry with its attributed description, owner-only source location and note |
| `POST …/resource-catalog/sources/review` `{}` | Calls the plugin's sources operation only; returns `review_token` (10 minutes), the installation and every source with its location |
| `POST …/resource-catalog/sources/commit` `{review_token, idempotency_key, source_ids}` | Approves those sources on this computer and starts reading them |
| `POST …/resource-catalog/inspections` `{idempotency_key, mode: "refresh"\|"continue", source_ids?}` | Reads approved sources again, or continues ones a bound stopped |
| `GET …/resource-catalog/inspections/{operationID}` · `POST …/{operationID}/cancel` `{}` | Progress; cancel keeps finished sources and reports the inspection cancelled |
| `POST …/resource-catalog/sources/{sourceID}/withdraw/review` `{}` · `…/withdraw/commit` `{review_token}` | Withdraw access on this computer: no further reads or publication of that source, and its entries leave counts and lookups |
| `POST …/resource-catalog/folders` `{category, path}` | Adds a folder of the owner's own to a category the plugin opens to folders (the overview's `folder_categories`). The path, typed or picked, passes the shared typed-path rules; the answer is `{folder: {id, category, path}, warning_note}`. Nothing is read until a review approves it. At most 8 per Studio on this computer |
| `DELETE …/resource-catalog/folders/{folderID}` | Forgets the folder on this computer and withdraws it if approved; its entries stay readable as Access withdrawn. Returns the overview |

Refusals are `409` with `code`: `not_attached`, `provider_unavailable`, `scope_review_required`, `review_stale`, `inspection_active` (carries `operation`), `page_stale`, `folder_limit`; `400 folder_refused` with the typed-path rule's own sentence; and `500 catalog_unreadable` for a saved file Ori cannot read (it is left as it is). The overview also carries `folder_categories`, `can_add_folder`, and `folder: true` on each owner folder's source.

## Home Package Upgrade API

Moves every Home pinned to an installed Home provider package, and the projects linked to those Homes, onto one exact newer release of that package (contract: `docs/architecture/independent-program-homes.md` §6.1). Accepted changes include guidance (Home role prompts and packaged skill text), a release that adds a `home_profile` card to a Home that has none, a release that appends a resource attachment (such as REAPER Studio, `docs/architecture/reaper-studio.md` §11) after the existing ones, and a release that adds a `project_card` section (and starts requiring `project_card_words_v1`) to a Home that has none. The review lists each addition under `additions` (for the last: "Adds the package's words for the <plural> card and roster. Nothing else changes."); none creates, staffs or reads anything. Commit writes the Home's `project_card_words` snapshot with the new pin. The target is the release the Plugins page's Update would install — the newest reviewed release for a reviewed install, otherwise the plugin's recorded source.

When the release requires `home_display_words_v1`, a wording review also returns `display_words`, a list of `{label, old, new}` for the type and staffing text that changed. `homes[].name` and `homes[].projects` identify existing workspaces, **not** proposed names. Role prompt changes remain under `roles`. Omit `display_words` when no wording changed.

The same service has two addresses, and both review and commit the plan for **every** Home the package backs:

- From a Home: `/api/workspaces/{workspaceID}/assistant-program/provider-upgrade…`, for the authenticated owner of that exact Home, which must record a package pin.
- By plugin (the Plugins page's in-place Update): `/api/plugins/{name}/home-upgrade…`. `{name}` is only a lookup key: it must name an installed plugin that backs at least one of the current owner's live Homes. The owner always comes from the request; no body, query or path field names an owner, a source or a Home.

Anything else is `404`, and a plugin that is not installed, one no Home uses, and one only other owners' Homes use answer the same. All routes are ordinary admitted work under a reset fence. Reading status, reviewing, or asking an outcome may settle an operation a crash interrupted; none of them installs or commits. Refusals are `409` with a stable `code`:

| Code | Meaning |
| --- | --- |
| `home_upgrade_current` | Nothing newer to install (moving back to an older release is not offered). |
| `home_upgrade_no_homes` | No live Home uses the package; update it from the Plugins page. |
| `home_upgrade_not_guidance_only` | The release includes changes the reviewed upgrade does not permit. |
| `home_upgrade_other_owner` | A Home using the package belongs to another owner. |
| `home_upgrade_pin_mismatch` | A Home or linked project is not pinned to exactly the installed release. |
| `home_upgrade_mirrors_disagree` | A Home's or linked project's saved copies disagree. |
| `home_upgrade_repair_active` | A project role repair under one of the Homes is claimed or unreconciled. |
| `home_upgrade_active` | Another upgrade of the package is in progress or needs reconciliation. |
| `home_upgrade_review_stale` | The review expired (10 minutes), was used, or the plan changed since. |
| `home_upgrade_cancelled` | The new release could not be installed; nothing changed. |
| `home_upgrade_reconcile_required` | The upgrade stopped with records it cannot account for; `details` is the operation. |
| `home_upgrade_unavailable` | The upgrade could not be completed; nothing was changed (`503` when there is no operation). |

### Get Upgrade Status

**Endpoints:** `GET /api/workspaces/{workspaceID}/assistant-program/provider-upgrade`, `GET /api/plugins/{name}/home-upgrade`

```json
{
  "plugin_id": "music-project-management",
  "installed_version": "0.1.0",
  "available_version": "0.1.1",
  "available": true,
  "operation": { "id": "…", "status": "reconcile_required", "from_version": "0.1.0", "to_version": "0.1.1", "reason": "…", "updated_at": "…" },
  "homes": [ { "name": "Music Production Home", "link": "/workspaces/{slug}/assistant" } ]
}
```

`installed_version` is the Home's pin (from a Home) or the installed record's version (by plugin). `available` comes from the Plugins page's cached update check and never reads a source. `operation` appears only while an operation holds the package (`claimed`, `replaced`, `reconcile_required`); `last_operation` (same shape) is the newest operation once it has finished, as history only — it says nothing about any particular review's commit (see Outcome below). `status_unavailable: true` says the operation could not be read, so its absence means nothing. `homes` (plugin route only) names the owner's live Homes the package backs, each with its page when it has a folder slug; it never carries a workspace ID. The Home's `GET …/assistant-program` summary carries the same object (without `homes`) as `provider_upgrade`.

### Review an Upgrade

**Endpoints:** `POST /api/workspaces/{workspaceID}/assistant-program/provider-upgrade/review`, `POST /api/plugins/{name}/home-upgrade/review`

Body `{}` (strict JSON). Inspects the target without installing it and records a ten-minute review bound to a digest of the whole plan. Each listed Home carries `link` (its page, `/workspaces/{slug}/assistant`) when it is the owner's live Home with a folder slug; the review never carries workspace IDs.

```json
{
  "token": "…", "expires_at": "…",
  "plugin_id": "music-project-management", "from_version": "0.1.0", "to_version": "0.1.1",
  "roles": [ { "role_id": "portfolio_manager", "label": "Music Portfolio Manager", "old": "…", "new": "…" } ],
  "homes": [ {
    "name": "Music Production Home", "link": "/workspaces/{slug}/assistant", "projects": ["Album 1"],
    "agents": [ { "role_id": "portfolio_manager", "role_label": "Music Portfolio Manager", "agent_name": "Portfolio Manager", "profile": "replace", "home_copy": "replace" } ]
  } ],
  "trashed_homes": 0,
  "skills": ["music-project-management"]
}
```

`profile` and `home_copy` are `replace` (the agent's prompt still equals the old role prompt), `keep` (the owner edited it) or `missing`. Homes in the Trash keep the old release. Approved library folders stay approved; pending library reviews and scans are cancelled.

### Commit an Upgrade

**Endpoints:** `POST /api/workspaces/{workspaceID}/assistant-program/provider-upgrade/commit`, `POST /api/plugins/{name}/home-upgrade/commit`

```json
{ "token": "…" }
```

Re-derives the plan and requires the reviewed digest, then installs exactly the reviewed release (the replacement guard allows only this claimed replacement), moves each Home and linked project, and replaces unedited agent prompts. Returns the finished operation:

```json
{ "id": "…", "status": "succeeded", "from_version": "0.1.0", "to_version": "0.1.1",
  "agents": [ { "home_id": "…", "role_id": "portfolio_manager", "agent_name": "Portfolio Manager", "profile": "replace", "home_copy": "replace" } ],
  "updated_at": "…" }
```

A review commits at most once: its token is consumed in the same transaction that creates the operation, so a replayed, expired or changed review is `409 home_upgrade_review_stale` (or `home_upgrade_current` once nothing newer remains) and starts nothing.

### Outcome of a Commit

**Endpoints:** `POST /api/workspaces/{workspaceID}/assistant-program/provider-upgrade/outcome`, `POST /api/plugins/{name}/home-upgrade/outcome`

```json
{ "token": "…" }
```

For a client that lost a commit's answer. The token travels only in the body. The answer is the operation that consumed exactly this review — `{"operation": { …operation… }}` — or, when it started none, `{"review": "pending" | "expired" | "unknown"}`: `pending` is not committed yet (the commit may not have arrived, may still be checking the release, or was refused before claiming anything); `expired` was never committed and now never can be; `unknown` is no such review for this owner and package. Another review's operation, such as an older success, is never the answer. It never commits; `503 home_upgrade_unavailable` when the outcome cannot be read.

### Plugins Page Refusal

`POST /api/plugins/{name}/update` (preview and confirm) and a same-name install refuse to replace a package a live Home is pinned to with `409 {"code":"home_upgrade_required","details":{"home_name":"…","home_path":"/workspaces/{slug}/assistant?upgrade=review"}}` before any trust dialog. The Plugins page answers that refusal by opening the review above in place, by plugin; it does not use `home_path`, which names only the first pinned Home found and remains for other callers and older links (the Home page opened there starts the same review, and commits nothing). A `from_list` switch to the Workspace Directory list's version of a pinned package stays refused: the upgrade reviews the plugin's own target, never the list's source. The folder digest's `POST …/offers/{offerID}/home-provider` answers the same way when an older reviewed release it would update is still pinned by a Home; with no such Home, its preview reports `"update": true` and `installed_version`, and confirming updates to the newest reviewed release.

### Plugin Dashboard Keys

Keys a user gives Ori for a plugin dashboard's outside requests (see [Plugin dashboards](../plugin-dashboards.md#keys)). No answer ever carries a key.

**Endpoints:**

- `GET /api/plugins/{name}/keys` — each declared key with `id`, `label`, `host`, `header`, `state` (`set`, `missing` or `locked`), and `vault_id`/`vault_name`/`updated_at` when stored; and `vaults` (`id`, `name`, `locked`) a new key may go in.
- `PUT /api/plugins/{name}/keys/{key}` with `{"value": "…", "vault_id": "…"}` (`vault_id` optional) — stores or replaces the key; answers `{"key": {…state…}}`. Refusals: `400 key_invalid` (empty, over 4096 characters, a line break, a control character or non-ASCII text), `404 key_not_declared`, `409 vault_required` with `details.action` `create` (no vault yet) or `choose` (several vaults; `details.vaults`), `409 vault_locked` with `details.vault_id`/`vault_name`, `409 vault_unavailable`.
- `DELETE /api/plugins/{name}/keys/{key}` — removes the key from every vault, locked or not; answers `{"removed": n, "unreachable_vaults": n}`.
- `DELETE /api/plugins/{name}` (uninstall) also answers `keys_deleted`, `keys_unreachable_vaults`, `keys_cleanup_failed` and `requests_deleted`.

### Plugin Dashboard Request Record

`GET /api/plugins/{name}/requests` — the plugin page's newest 200 outside requests, newest first: `{"requests": [{"at", "plugin_id", "workspace_id", "host", "path", "status" | "code", "size", "key_attached"}], "limit": 200}`. `path` never includes the query string; no entry holds a key, a body or headers. Reused answers are not listed.

## Workspace Memory API

Each workspace keeps a curated `MEMORY.md` of durable operational knowledge (facts, decisions, dead ends, watch-state) at the root of its folder. The file on disk is canonical — there is no database copy. Memory is injected into every mission run and workspace chat (capped at ~2,000 tokens) and can be written by agents via the `memory_write` / `memory_forget` tools under every autonomy policy, including Watch. A fact about the user rather than the workspace belongs in global memory instead; see the [Global Memory API](#global-memory-api).

Each entry is one line: `- [<type>, <YYYY-MM-DD>, <provenance>] <text>`, where `<type>` is one of `fact`, `feedback`, `decision`, `dead-end`, `watch`, `thread`, or `rule` (below). Entries are capped at 500 characters and obvious secrets are refused (store credentials in the Vault).

**Rules.** A `rule` entry is a line the workspace's owner approved for how agents must work there: `- [rule, <date>, owner:<id>] <text>`, one line of at most 300 characters (the same empty, control-character and secret checks as memory text), at most 20 per workspace. A rule counts only when it is **approved**: Ori keeps, per installation in `<data dir>/workspace_rules.json`, the id of each rule the owner approved with a hash of its exact text (never the text). Any other `rule` line is **waiting**: typed into the file by hand, written by an agent, changed outside Ori after approval, or brought by a folder copied from another computer (approval does not travel). Approved rules are sent in full to every workspace chat turn, ticket run, goal run and native CLI run under `## Workspace Rules`, outside the memory budget and regardless of an agent's prompt variables, and a Home's own rules to every model call of its Manager's turns after a scan (with an instruction for a turn nobody answers during, and outside the turn's token budget; see `proposal_run.rules`); rule lines are never part of the `## Workspace Memory` section, the raw `workspace.memory` variable, or the personal assistant's view of a workspace. A waiting rule is sent nowhere and never exported. Agents cannot touch rules at any autonomy level: `memory_write` refuses the type `rule` and `memory_forget` never matches a rule, each saying rules belong to the owner. Older Ori builds read a rule line as a fact. Rules cannot be promoted to global memory (`409 memory_entry_not_promotable`).

### Get Workspace Memory

**Endpoint:** `GET /api/workspaces/{workspaceID}/memory`

```json
{
  "entries": [
    { "index": 0, "type": "watch", "date": "2026-06-13", "provenance": "run:abc (Scout)", "text": "build baseline ~7 min; flag if >10", "in_prompt": true }
  ],
  "unstructured": ["# Workspace Memory"],
  "raw_size": 149,
  "char_budget": 8000,
  "token_budget": 2000,
  "over_budget": false,
  "global_memory": { "available": true, "review_href": "/profile#personalHQKnowledge" }
}
```

`entries` are the structured lines (with their file-order `index`); `unstructured` holds non-entry lines (the header, hand-written prose) for display. An entry with `"managed": true` is a reviewed global-memory line (`ori-hq:` provenance, only in the Personal HQ); it changes only through review on the Profile page. An entry with `global:<item-id>` provenance was copied from global memory and is ordinary memory. `global_memory` says whether global memory exists (`available`), whether this workspace is the Personal HQ (`is_personal_hq`), and otherwise carries the shared `message` and a `setup_href`. `404` if the workspace doesn't exist; `503` if folder storage is unavailable.

`in_prompt` (boolean, on every entry) says whether the entry is in the `## Workspace Memory` prompt section agents receive. It is computed with the same selection the prompt builder uses (watch and thread entries first, then newest first, within `char_budget`), so `false` marks exactly the entries the prompt drops when memory is over budget. A `"managed": true` line is always `false`: reviewed global-memory lines are never part of that section, and they do not count against its budget. A rule line is always `false` too and does not count against the budget (`raw_size` leaves rule lines out); the Memory station shows an approved rule as "Always sent".

The response also carries:

- `revision`: the hash of `MEMORY.md` as read. Every rule action sends it back and is refused with `409 memory_changed` ("Memory changed since this page loaded. Reload it, then try again.") when the file changed since, and nothing is written.
- `rules`: `{ "count": <approved>, "max": 20, "max_chars": 300, "waiting": <n> }`.
- On a rule entry, `rule`: `"approved"` or `"waiting"`; on a waiting one, `rule_reason` (`added_outside`, `not_approved_here`, `changed_outside`, `duplicate`, `invalid`, `over_limit`) and `rule_note` (the sentence the Memory station shows).
- On an ordinary entry, `can_make_rule: true` when **Make it a rule** is offered: never for a rule, a reviewed (`ori-hq:`) line or the Documents organizing preference.

### Rules

Each rule action is the owner's press and answers with the full memory response. Refusals: `409 memory_changed` (above); `409 rules_full` "This workspace has 20 rules, the most it can hold. Remove one first."; `400 rule_too_long`; `400 rule_text_invalid` (empty, control characters, secret-like text); `409 rule_duplicate`; `404` for an index out of range. The generic entry endpoints refuse rules: `POST`/`PUT .../memory/entries` with `type: "rule"` is `400 rule_type_refused`, and `PUT`/`DELETE .../memory/entries/{index}` on a rule line is `409 memory_entry_rule`.

- **Add a rule:** `POST /api/workspaces/{workspaceID}/memory/rules` with `{ "text": "Never rename a project file.", "revision": "<revision>" }`. Appends an approved rule with a new id.
- **Edit a rule:** `PUT /api/workspaces/{workspaceID}/memory/rules/{index}` with `{ "text", "revision" }`. Changes an approved rule's text and keeps its id; a waiting rule is `409 rule_waiting`.
- **Remove a rule:** `DELETE /api/workspaces/{workspaceID}/memory/rules/{index}?revision=<revision>`. Removes an approved or waiting rule line and its approval.
- **Approve a waiting rule:** `POST /api/workspaces/{workspaceID}/memory/rules/{index}/approve` with `{ "revision" }`. Approves the text as it reads now and rewrites the line as `- [rule, <today>, owner:<id>] <text>`. Over 300 characters is `400 rule_too_long` asking to shorten it in `MEMORY.md` or remove it; an approved rule is `409 rule_approved`.
- **Make it a rule:** `POST /api/workspaces/{workspaceID}/memory/entries/{index}/make-rule` with `{ "revision" }`. Turns an ordinary entry into an approved rule in place (it is not copied). An entry over 300 characters is `400 rule_too_long` asking the owner to shorten it first; an entry Ori manages is `409 rule_not_eligible`.

### Suggested rules

`GET .../memory` includes waiting proposals in `rules.suggested` when present. Each has an opaque `id`, `kind` (`add`, `change`, `drop`, or `tidy`), `text`, `reason`, `source`, and, for software assessments, the inspected `file`. Unlike a waiting **rule line**, a proposal lives outside `MEMORY.md`. It is not prompt context and is not exported. A workspace can hold ten pending suggestions; identical or previously dismissed suggestions are dropped.

- **Accept:** `POST .../memory/suggestions/{proposalID}/accept` with `{ "revision": "<memory revision>" }`. For an `add` only, include `text` to approve an edited version. Change, drop and tidy operate on the proposal's exact `targets`; if any changed, nothing is applied (`409 proposal_gone`). A `stale` proposal can only be dismissed. Returns updated memory; the rule validation, capacity and stale-file checks above apply.
- **Dismiss:** `DELETE .../memory/suggestions/{proposalID}`. Removes the proposal without writing a rule. An action on a missing proposal is `409 proposal_gone`.
- **Review now:** `POST .../memory/rules/review` with `{}` requests one isolated turn from the configured system model, even when no review is due. It returns updated memory with at most three new proposals. `rules.review` reports `running`, the last successful `reviewed_at`, and its new suggestion `count`. Concurrent presses return `409 review_running`; an unavailable model returns `503 review_unavailable` without changing memory or the review date.
- **Propose (agent tool):** `memory_propose_rule` takes `text` and `reason`, not a workspace or an approval flag. It can only queue for its workspace. A full list is reported to the agent.
- **Goal offer:** `GET .../mission` can include `rule_offer` and `memory_revision`. To use the latest offer, `PUT .../mission` with `{ "use_offer": { "run_id": "<run>", "selected": ["<proposal id>"], "revision": "<memory revision>" } }`. A changed goal or stale selection is refused; unchecked rules are not saved.

### Add Memory Entry

**Endpoint:** `POST /api/workspaces/{workspaceID}/memory/entries`

```json
{ "text": "releases are human-triggered from main", "type": "fact" }
```

`type` defaults to `fact`. The server fills in today's date and provenance `user`. Returns the full updated memory document (same shape as GET). `400` on empty/over-length/secret-looking text.

### Update Memory Entry

**Endpoint:** `PUT /api/workspaces/{workspaceID}/memory/entries/{index}`

Body identical to add. `index` is the structured-entry index from GET. Returns the updated document. `400` for a non-numeric index or invalid text; `404` when the index is out of range; `409` with code `memory_entry_managed` for a reviewed global-memory line.

### Delete Memory Entry

**Endpoint:** `DELETE /api/workspaces/{workspaceID}/memory/entries/{index}`

Removes one entry by index and returns the updated document. `404` when the index is out of range; `409` with code `memory_entry_managed` for a reviewed global-memory line.

### Promote an Entry to Global Memory

**Endpoint:** `POST /api/workspaces/{workspaceID}/memory/entries/{index}/promote`

```json
{ "text": "I reference my mixes at -14 LUFS.", "category": "how_you_work" }
```

Copies one ordinary entry into global memory as an approved fact, because the user performed the action. Both fields are optional: `text` defaults to the entry's text, and `category` (`how_you_work`, `people`, `projects`, `routines`) defaults to `how_you_work` for a `feedback` entry and `projects` otherwise. The workspace entry stays where it is. The approved fact records the source workspace and the original entry as evidence and never consumes proposal quota.

```json
{ "status": "promoted", "created": true, "item_id": "…", "href": "/profile#personalHQKnowledge", "message": "Promoted to global memory. Your assistant now knows it everywhere." }
```

`status` is `already_known` when global memory already holds the text (repeating a promote changes nothing; an entry in the Personal HQ itself is already global), or `already_pending` when the same fact is waiting for review. `409 memory_entry_not_promotable` for a reviewed (`ori-hq:`) or copied (`global:`) entry, `409 global_memory_unavailable` with the shared message when there is no Personal HQ, `400` for invalid text or category, `404` for an index out of range.

### Context files for your own CLI sessions

Ori renders each workspace's approved rules, then its in-prompt memory (the same selection its agents see; global memory is never included), into identical `AGENTS.md`, `CLAUDE.md` and `GEMINI.md` under `<workspace folder>/.ori/context/`, so `codex`, `claude` or `gemini` run by hand can read it. A waiting rule is never written. The files are rewritten after every memory or rule change (once the server is serving) and after each external-memory sync, written when a workspace has rules and no other memory, removed when there is nothing to render, and skipped with a log line when the folder is missing or not allowed. `GET /api/workspaces/{workspaceID}/memory` reports them:

```json
"context_files": {
  "root_files": false,
  "context_dir": "/Users/me/Ori Workspaces/chart-lab/.ori/context",
  "root_dir": "/Users/me/Projects/chart-lab",
  "file_names": ["AGENTS.md", "CLAUDE.md", "GEMINI.md"]
}
```

`root_dir` is the folder you code in: a bound software project's checkout, else the workspace's resolved project path, else the workspace's own folder.

**Endpoint:** `PATCH /api/workspaces/{workspaceID}/memory/settings`

```json
{ "root_files": true }
```

"Also write to the folder root" (default off; kept per installation in `<data dir>/workspace_memory_context.json`, so it does not travel with a copied workspace). On, Ori keeps a managed block between `<!-- ori:workspace-memory:start -->` and `<!-- ori:workspace-memory:end -->` in `<root_dir>/AGENTS.md`, `CLAUDE.md` and `GEMINI.md`: appended after your text when a file has no markers, replaced between the markers otherwise, a missing file created with only the block; text outside the markers is never changed, and a file with malformed markers is left alone. Off, the block (and the blank line Ori added before it) is removed and a file left empty is deleted. These files are visible to git; Ori does not edit `.gitignore`. Answers with the memory response; `400` without `root_files`, `503` when context files are unavailable.

## Workspace Outputs API

Task runs save their results under the workspace's own `outputs/` folder. These two endpoints read that folder; neither writes anything, and neither creates the folder. Both accept a group's id as they accept a workspace's. Home's file tree uses them for its **Outputs** section. To open the folder in the file manager, use the existing `POST /api/workspaces/{workspaceID}/output-dir/open`.

### List Outputs

**Endpoint:** `GET /api/workspaces/{workspaceID}/outputs/tree`

```json
{
  "files": [
    { "id": "folder:reports", "source": "workspace_output", "name": "reports", "relative_path": "reports", "size": 96, "is_dir": true, "mod_time": "2026-10-05T08:00:00+09:00" },
    { "id": "file:reports/weekly.md", "source": "workspace_output", "name": "weekly.md", "relative_path": "reports/weekly.md", "url": "/api/workspaces/{workspaceID}/outputs/reports/weekly.md", "size": 1280, "is_dir": false, "mod_time": "2026-10-05T08:00:00+09:00" }
  ],
  "workspace": "{workspaceID}"
}
```

`files` is one flat list of every folder and file, sorted by `relative_path`, in the shape `GET /api/workspaces/{workspaceID}/files/tree` answers with. Symbolic links are left out, and so is anything whose path has a part starting with `.`. A workspace with no `outputs/` folder, or an empty one, answers `200` with `"files": []`. `404` if the workspace doesn't exist.

### Read One Output

**Endpoint:** `GET /api/workspaces/{workspaceID}/outputs/{relativePath...}`

Answers with the file's bytes. `relativePath` is the listing's `relative_path` with each part URL-encoded (the listing's `url` is already built that way).

| Status | When |
|---|---|
| `400` | The path is empty, absolute, or has a `..` part anywhere (encoded or not), or a symbolic link carries it outside `outputs/`. |
| `404` | The workspace, the `outputs/` folder or the file doesn't exist; the path is a folder; or a part of it starts with `.` (a hidden file answers exactly as a missing one). |

Every answer carries `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`. The `Content-Type` comes from the file's extension, except that nothing a browser would run keeps its type: HTML, XML, JavaScript and every other `text/*` type are sent as `text/plain; charset=utf-8`. An SVG keeps `image/svg+xml` so an `<img>` can draw it; the policy stops its scripts if it is opened directly. An unknown extension is `application/octet-stream`.

A file named `tree` at the top of `outputs/` is listed but cannot be read: that address is the listing.

## Scheduled Task Schedules and Events

A scheduled task runs a task at scheduled times. The schedule types are `once`, `interval`, `daily`, `weekly`, `monthly`, `cron` and `relative_delay`. This section covers the cron format scheduled tasks accept and the events they emit. The workspace canvas's scheduler nodes, and the `scheduler-nodes` endpoints that created them, are retired; scheduled tasks themselves are unchanged.

### Cron Expression Format

Scheduled tasks support standard 5-field cron expressions:

```
* * * * *
│ │ │ │ │
│ │ │ │ └─ Day of week (0-6, 0=Sunday)
│ │ │ └─── Month (1-12)
│ │ └───── Day of month (1-31)
│ └─────── Hour (0-23)
└───────── Minute (0-59)
```

**Examples:**
- `0 9 * * *` - Daily at 9:00 AM
- `*/15 * * * *` - Every 15 minutes
- `0 0 * * 0` - Every Sunday at midnight
- `0 14 * * 1-5` - Weekdays at 2:00 PM
- `30 6 1 * *` - First day of month at 6:30 AM

**Special Characters:**
- `*` - Any value
- `*/n` - Every n units (e.g., `*/5` = every 5 minutes)
- `n-m` - Range (e.g., `1-5` = Monday through Friday)
- `n,m` - List (e.g., `1,3,5` = Monday, Wednesday, Friday)

### Real-Time Events

Scheduled tasks emit Server-Sent Events (SSE) for real-time updates:

**Event Types:**
- `scheduled_task.triggered` - The schedule fired and created a task
- `scheduled_task.failed` - A scheduled run failed

**Event Data:**
```json
{
  "type": "scheduled_task.triggered",
  "data": {
    "scheduled_task_id": "sched-abc123",
    "scheduled_task": {
      "id": "sched-abc123",
      "name": "Daily Data Sync",
      "execution_count": 6,
      "next_run": "2025-12-05T09:00:00Z",
      "last_execution": "2025-12-04T09:00:00Z"
    },
    "task_id": "task-xyz789",
    "timestamp": "2025-12-04T09:00:00Z"
  }
}
```

## Workspace Map Activity API

The maps show work while it happens and deliver each finished result as a
**parcel** that waits until it is opened. Work is a task run or Daily Brief generation.

The feed carries names, ids, phases, outcomes and counts only. It never carries
tool arguments, tool results, task descriptions, brief content, file names or
error text.

**Feature flags**

| Variable | Default | Effect |
|---|---|---|
| `ORI_MAP_SHOW_ENABLED` | on | `0`, `false`, `no`, `off` or `disabled` turns the feature off: every endpoint below answers 404, no parcels are made, and the maps look as they did before. |
| `ORI_DEV_SCRIPTED_TASK_RUNS` | off | **Development only.** `1` makes every task run play a fixed script of real events (thinking, two tool calls, thinking, done) instead of calling a model. `[fail]` in a task's description makes it fail after its first tool call. Never set it outside a demo. |

### Get Activity Snapshot

**Endpoint:** `GET /api/workspace-map/activity`

What is running now, and every unopened parcel.

**Response:**
```json
{
  "running": [
    {
      "kind": "task",
      "activity_id": "task:ws-1:t-1",
      "workspace_id": "ws-1",
      "agent_name": "Theo",
      "task_id": "t-1",
      "started_at": "2026-09-17T10:00:00Z",
      "blocked": false,
      "step": { "type": "tool_call", "tool_name": "web_search" },
      "at": "2026-09-17T10:00:04Z"
    }
  ],
  "parcels": [
    {
      "id": "p-1",
      "workspace_id": "ws-1",
      "kind": "task",
      "title": "Compare the launch notes",
      "agent_name": "Theo",
      "outcome": "succeeded",
      "produced_at": "2026-09-17T09:58:00Z"
    }
  ]
}
```

### Activity Stream

**Endpoint:** `GET /api/workspace-map/activity/stream` (Server-Sent Events)

The first event is always a `snapshot` with the same body as the snapshot
endpoint. After that the stream sends `activity` and `parcel` events, and a
comment line every 15 seconds to keep the connection open. A client that falls
behind may miss events; reconnecting sends a fresh snapshot.

**`activity` event**
```json
{
  "kind": "task",
  "phase": "finished",
  "activity_id": "task:ws-1:t-1",
  "workspace_id": "ws-1",
  "agent_name": "Theo",
  "task_id": "t-1",
  "outcome": "succeeded",
  "parcel_id": "p-1",
  "at": "2026-09-17T10:00:12Z"
}
```

| Field | Values |
|---|---|
| `kind` | `task`, `daily_brief` |
| `phase` | `started`, `step`, `blocked`, `resumed`, `finished` |
| `step.type` | `thinking`, `tool_call`, `tool_result` (with `ok`), `delegation` — task steps only |
| `outcome` | `succeeded`, `partial`, `failed`, `timeout`; empty when a run stopped without finishing (cancelled, deleted, or silent for 10 minutes) |
| `parcel_id` | Set when the finish produced a parcel |

Daily Brief activities send only `started` and `finished`.

**`parcel` event** — a parcel row (as in the snapshot). With `"opened": true` the
parcel is no longer waiting: it was opened, swept after 14 days, or deleted with
its task or workspace.

**Which finishes produce a parcel**

- A task run that completed, failed or timed out — except a Farm run while the
  City Economy is on (that is its Harvest) and a ticket accepted by hand.
- A Daily Brief generated **by the schedule**. A brief the user opened or
  refreshed gets none.

### Open a Parcel

**Endpoint:** `POST /api/workspace-map/parcels/{id}/open`

Marks the parcel opened (the first call only) and returns the result card. Safe
to call more than once. 404 when the parcel does not exist.

**Response:**
```json
{
  "parcel": {
    "id": "p-1",
    "workspace_id": "ws-1",
    "kind": "task",
    "ref_id": "t-1",
    "title": "Compare the launch notes",
    "agent_name": "Theo",
    "outcome": "succeeded",
    "started_at": "2026-09-17T09:56:18Z",
    "produced_at": "2026-09-17T09:58:00Z",
    "opened_at": "2026-09-17T10:02:00Z"
  },
  "duration_seconds": 102,
  "summary": "Two dates disagree.",
  "rewards": {
    "xp": {
      "awarded": 50,
      "level_before": 1,
      "level_after": 2,
      "progress_before": 0.8,
      "progress_after": 0.3,
      "stage_before": "spark",
      "stage_after": "infant"
    },
    "craft": 5
  }
}
```

`summary` is present for a successful run and `failure_reason` for a failed one.
Brief parcels carry a fixed sentence as their summary ("Your brief for Tuesday
is ready."). `rewards` and each of
its fields are left out when nothing was awarded.

### Open Parcels by Reference

**Endpoint:** `POST /api/workspace-map/parcels/open-by-ref`

Called by any other place a result is seen, so its parcel stops waiting.

**Request Body:**
```json
{ "kind": "task", "workspace_id": "ws-1", "ref_id": "t-1" }
```

`kind` is `task` or `daily_brief`. `ref_id` is required for a task. The Daily
Brief leaves `ref_id` out to open all brief parcels in the workspace.

**Response:**
```json
{ "opened": 1 }
```

## Custom Workflows API

Custom workflows are reusable templates of canvas nodes. The workspace canvas where they were saved and applied is retired, so no screen creates, lists, applies, edits or deletes them any more; the endpoints below are unchanged, and workflows already saved remain in `workflow_templates/custom/`. They are a separate store from the Orchestration Skills at `/workflows` (`/api/orchestration/templates*`), which are unaffected.

### List Workflows

Get all custom workflows.

**Endpoint:** `GET /api/workflows`

**Response:**
```json
{
  "workflows": [
    {
      "id": "wf-abc123",
      "name": "My Data Pipeline",
      "description": "A workflow for processing data",
      "category": "Data Processing",
      "source": "custom",
      "node_count": 5,
      "agent_names": ["data-agent", "processor-agent"],
      "created_at": "2025-12-04T22:00:00Z",
      "updated_at": "2025-12-04T22:00:00Z"
    }
  ],
  "count": 1
}
```

### Create Workflow

Create a new custom workflow from selected nodes.

**Endpoint:** `POST /api/workflows`

**Request Body:**
```json
{
  "name": "My Data Pipeline",
  "description": "A workflow for processing data",
  "category": "Data Processing",
  "nodes": [
    {
      "id": "node-1",
      "type": "task",
      "config": {
        "description": "Process incoming data",
        "to": "data-agent",
        "from": "user"
      },
      "relative_x": -100,
      "relative_y": 0
    },
    {
      "id": "node-2",
      "type": "agent",
      "config": {
        "name": "data-agent"
      },
      "relative_x": 100,
      "relative_y": 0
    }
  ],
  "internal_connections": [
    {
      "id": "conn-1",
      "from_node": "node-1",
      "from_port": "out",
      "to_node": "node-2",
      "to_port": "in"
    }
  ],
  "layout": {
    "width": 400,
    "height": 300,
    "node_positions": {
      "node-1": {"x": -100, "y": 0},
      "node-2": {"x": 100, "y": 0}
    }
  }
}
```

**Parameters:**
- `name` (required): Display name for the workflow
- `description` (optional): Description of the workflow
- `category` (optional): Category for organization
- `nodes` (required): Array of workflow nodes (max 20)
  - `id`: Unique node identifier
  - `type`: Node type - `"task"`, `"agent"`, `"scheduler"`, `"store"`, `"attachment"`
  - `config`: Type-specific configuration object
  - `relative_x`, `relative_y`: Position relative to workflow center
- `internal_connections` (optional): Array of connections between nodes
- `input_ports`, `output_ports` (optional): External connection points
- `layout` (optional): Layout dimensions and positions

**Response:**
```json
{
  "id": "wf-abc123",
  "name": "My Data Pipeline",
  "message": "Workflow created successfully"
}
```

### Get Workflow

Get a specific workflow by ID.

**Endpoint:** `GET /api/workflows/:id`

**Response:**
```json
{
  "id": "wf-abc123",
  "name": "My Data Pipeline",
  "description": "A workflow for processing data",
  "category": "Data Processing",
  "source": "custom",
  "nodes": [...],
  "internal_connections": [...],
  "layout": {...},
  "created_at": "2025-12-04T22:00:00Z",
  "updated_at": "2025-12-04T22:00:00Z"
}
```

### Delete Workflow

Delete a custom workflow. Only custom workflows can be deleted.

**Endpoint:** `DELETE /api/workflows/:id`

**Response:** `204 No Content`

**Error Responses:**
- `403 Forbidden` - Cannot delete built-in workflows
- `404 Not Found` - Workflow not found

### Check Agent Availability

Check if all agents required by a workflow are available in a specific studio.

**Endpoint:** `POST /api/workflows/:id/check-agents`

**Request Body:**
```json
{
  "studio_id": "studio-xyz789"
}
```

**Response:**
```json
{
  "available": false,
  "missing_agents": ["processor-agent"],
  "required_agents": ["data-agent", "processor-agent"]
}
```

### Node Types and Configuration

These are the node shapes stored in a workflow saved from the retired canvas. Scheduler and store nodes no longer exist as workspace objects (scheduled tasks are unchanged, and a ticket's save target is now plain file or folder settings on the ticket), so applying one of these nodes creates nothing.

#### Task Node
```json
{
  "type": "task",
  "config": {
    "description": "Task description",
    "to": "agent-name",
    "from": "user",
    "priority": 0,
    "status": "pending"
  }
}
```

#### Agent Node
```json
{
  "type": "agent",
  "config": {
    "name": "agent-name",
    "model": "gpt-4o"
  }
}
```

#### Scheduler Node
```json
{
  "type": "scheduler",
  "config": {
    "name": "Daily Sync",
    "schedule_type": "cron",
    "cron_expression": "0 9 * * *",
    "enabled": true
  }
}
```

#### Store Node
```json
{
  "type": "store",
  "config": {
    "name": "Data Store",
    "store_type": "file",
    "file_path": "/path/to/data"
  }
}
```

#### Attachment Node
```json
{
  "type": "attachment",
  "config": {
    "title": "Reference Doc",
    "type": "note",
    "body": "Content here",
    "link_url": ""
  }
}
```

## Event Triggers API

Event triggers start a run when something happens externally — an incoming webhook or a local file change — instead of only on the mission cadence. A trigger's **action** either runs the workspace mission (`mission_run`, same path and autonomy gate as cadence) or creates a workspace task from a stored prompt (`task_prompt`). Trigger definitions persist in each workspace's folder (`triggers.json`); disk is the source of truth.

### Webhook Ingestion (public)

```
POST /api/hooks/{token}
```

The `{token}` is the per-trigger, unguessable identifier returned when a webhook trigger is created (or regenerated). This is the only authentication: keep the URL secret. If the trigger defines a shared secret, callers must also send it.

**Headers:**
- `Content-Type`: one of `application/json`, `text/plain`, `application/x-www-form-urlencoded`, `multipart/form-data` (others → `415`).
- `X-Ori-Webhook-Secret`: required only when the trigger has a shared secret.

**Responses:**
- `202 Accepted` — `{ "accepted": true, "fire_id": "fire-…" }`. The event is processed asynchronously; correlate the eventual run/task via the `fires` endpoint using `fire_id`.
- `401 Unauthorized` — missing or wrong shared secret.
- `404 Not Found` — unknown **or** disabled token (deliberately indistinguishable).
- `413 Payload Too Large` — body over 64 KB.
- `415 Unsupported Media Type` — unsupported content type.
- `429 Too Many Requests` — over the per-trigger rate limit (default 60/min).

```bash
curl -X POST http://localhost:8765/api/hooks/zn5_abitiyNmgT9vEdqbAZPKJtk_6SlP3sScpElkLho \
  -H 'Content-Type: application/json' \
  -d '{"action":"opened","number":42}'
```

Bursts of events within a trigger's debounce window (default 2 s) coalesce into a single run. While a run is in flight, further events merge into one pending follow-up run (persisted, so it survives a restart).

> **Security note — untrusted payloads reach the agent prompt.** A webhook body (and file event detail) is injected into the triggered run's prompt, capped at 64 KB, so a caller can attempt prompt injection (e.g. a body full of "ignore previous instructions…"). There is no content sanitization layer; the mitigations are the unguessable token, the optional shared secret, the per-trigger rate limit, and — critically — the workspace autonomy policy, which gates what the run is actually allowed to do. Only point triggers you control (or trust) at a workspace, and keep the autonomy policy no higher than the workspace needs.

### List Triggers

```
GET /api/workspaces/{workspaceID}/triggers
```

Returns `{ "triggers": [ … ] }`. Each trigger includes a computed `webhook_url` and `has_secret`; the shared secret itself is never returned.

### Create Trigger

```
POST /api/workspaces/{workspaceID}/triggers
```

Webhook example (token is generated server-side):
```json
{
  "name": "pr-opened",
  "type": "webhook",
  "enabled": true,
  "action": { "kind": "mission_run" },
  "webhook": { "secret": "optional-shared-secret" }
}
```

File-watch example:
```json
{
  "name": "invoice-drop",
  "type": "file_watch",
  "enabled": true,
  "action": { "kind": "task_prompt", "agent": "bookkeeper", "prompt": "File the dropped invoice." },
  "file_watch": { "path": "/Users/you/Downloads/invoices", "glob": "*.pdf", "events": ["create"] },
  "debounce_seconds": 2
}
```

`201 Created` returns the trigger view; for webhooks the full `webhook_url` is included so it can be copied once.

### Get / Update / Delete Trigger

```
GET    /api/workspaces/{workspaceID}/triggers/{triggerID}
PUT    /api/workspaces/{workspaceID}/triggers/{triggerID}
DELETE /api/workspaces/{workspaceID}/triggers/{triggerID}
```

`PUT` accepts any subset of `name`, `enabled`, `action`, `file_watch`, `webhook` (secret only — omit to keep the existing token), and `debounce_seconds`.

### Enable / Disable / Regenerate / Test / History

```
POST /api/workspaces/{workspaceID}/triggers/{triggerID}/enable
POST /api/workspaces/{workspaceID}/triggers/{triggerID}/disable
POST /api/workspaces/{workspaceID}/triggers/{triggerID}/regenerate-token   # new URL; old stops working immediately
POST /api/workspaces/{workspaceID}/triggers/{triggerID}/test-fire          # dispatch a synthetic event now
GET  /api/workspaces/{workspaceID}/triggers/{triggerID}/fires              # recent fire history (run/task IDs, errors)
```

Trigger failures (mission disabled, watched folder removed, run-creation error) are recorded on the trigger and surfaced as Action Center findings for the workspace.

---

## Workspace Plans

> **Retired creation UI, supported API.** Ori's own screens no longer start new
> Plans: there is no "Start a plan" form, chat does not open one, and the
> orchestrator does not draft one. Work is given as a **ticket** (Give work).
> This section is unchanged for everything else: the endpoints below keep their
> contract, every stored Plan, version, approval, artifact and Task/Run link is
> kept, and `POST …/plans` still creates a draft for any client, whatever the
> workspace's planning setting says (the setting never gated the route). Plans a
> workspace already has stay reachable at `/workspaces/{slug}/plans` and
> `/workspaces/{slug}/plans/{planID}` and are reviewed, approved, started,
> paused and cancelled under the same gates as before; the workspace links to
> them from Tickets ("Existing plans") only when it has at least one.

A **Plan** is the durable, versioned record of work Ori intends to do: it moves
from clarification through drafting, review, explicit approval, materialization
into Tasks, execution, and completion. Compiled Ori code owns every lifecycle
transition — a model may propose content and nothing else.

The one rule worth learning first: **an approval is the only thing that creates
work.** No preset, confirmation mode, chat message, skill, or agent output
substitutes for it.

### Lifecycle statuses

```
draft → needs_input → draft → in_review → approved → executing → completed
                                       ↘ (rejected / changes requested) → draft
                                         executing → paused → executing
                                         any → cancelled / failed
```

- `draft` — being written. Nothing exists yet.
- `needs_input` — waiting on the user's answers to clarifying questions.
- `in_review` — an immutable version is snapshotted and awaiting a decision.
- `approved` — an approval was consumed; Tasks exist.
- `executing` / `paused` — work is running, or stopped at a safe point.
- `completed` / `failed` / `cancelled` — terminal.

Cancelled Plans move to History immediately. Inactive `draft` and `needs_input`
Plans move to History after 30 days. **Archiving is a placement, never a
deletion** — versions, approvals, Task links, and history all survive it.

### Plans

```
GET    /api/workspaces/{workspaceID}/plans?scope=active|history|all
POST   /api/workspaces/{workspaceID}/plans
GET    /api/workspaces/{workspaceID}/plans/{planID}
DELETE /api/workspaces/{workspaceID}/plans/{planID}
POST   /api/workspaces/{workspaceID}/plans/{planID}/archive
POST   /api/workspaces/{workspaceID}/plans/{planID}/reopen
```

`DELETE` hard-deletes **only** a Plan that was never approved and has no linked
Tasks, Runs, or artifacts. Anything else returns `plan_not_deletable`; archive
it instead. Materialized work is never silently removed.

```
GET    /api/workspaces/{workspaceID}/plan-presence
```

Whether the workspace has any Plan, for chrome that only needs to know:
`{ "studio_id", "has_plans", "active", "history" }`. A Plan counts once, by its
stored archived state, so a History-only workspace has plans. Unlike
`GET …/plans` it loads no draft, link or progress and applies no retention (the
list moves an idle draft to History as it reads; this never does). A failure is
an error status, never zero counts.

### Drafting and clarification

```
PATCH  /api/workspaces/{workspaceID}/plans/{planID}/draft
GET    /api/workspaces/{workspaceID}/plans/{planID}/revision?section=<id>
POST   /api/workspaces/{workspaceID}/plans/{planID}/clarifications/{questionID}
GET    /api/workspaces/{workspaceID}/plans/{planID}/snapshots
POST   /api/workspaces/{workspaceID}/plans/{planID}/snapshots/{snapshotID}/recover
```

`PATCH .../draft` takes a `revision` for optimistic concurrency. A stale write
returns `stale_draft` **with the winning revision**, so the client can offer
recovery rather than silently losing an edit. Editing needs no model.

Autosave snapshots are pruned to the latest 10 and 30 days. They are recovery
points, never review versions.

### Review, approval, and materialization

```
GET    /api/workspaces/{workspaceID}/plans/{planID}/versions
POST   /api/workspaces/{workspaceID}/plans/{planID}/versions      # snapshot for review
GET    /api/workspaces/{workspaceID}/plans/{planID}/versions/{n}
GET    /api/workspaces/{workspaceID}/plans/{planID}/compare?from=1&to=2
POST   /api/workspaces/{workspaceID}/plans/{planID}/decision      # request_changes | reject
GET    /api/workspaces/{workspaceID}/plans/{planID}/approvals
POST   /api/workspaces/{workspaceID}/plans/{planID}/approvals
POST   /api/workspaces/{workspaceID}/plans/{planID}/materialize
```

An approval binds to one exact `version` **and** its `content_hash`. If the
version, hash, workspace, or declared effect no longer matches, it is refused.

**Approval effects** — the label the user sees is the behavior they get:

| Effect | Button | What it does |
|---|---|---|
| `create_tasks` | Approve and Create Tasks | Creates the Tasks. Starts nothing. |
| `create_tasks_and_start` | Approve and Start | Creates the Tasks and begins automatic execution. |

Approval and materialization are separate calls on purpose: a retried
materialization **replays** the original result rather than doing the work
twice. Task IDs are deterministic, so a crash mid-materialization is safe to
retry.

For software-project workspaces, compiled artifact policy replaces model-chosen
PRD/task-list paths with stable repository paths derived from the Plan's
immutable request and ID: `<tasks_dir>/prd-<feature>.md` and
`<tasks_dir>/tasks-<feature>.md`. When that project is Ori's `dev` worktree, the
materialization response also includes a `handoff` (`kind`, `feature`,
`command`). The command enters `wt start` directly; the approved task list is
already complete, so callers must not run `wt plan` again.

Maximum 50 review versions per Plan. The 51st is refused with split/supersede
guidance — history is never evicted.

### Revision and reconciliation

```
POST   /api/workspaces/{workspaceID}/plans/{planID}/revise-approved   # intent: additive|corrective|superseding
GET    /api/workspaces/{workspaceID}/plans/{planID}/reconcile         # preview
POST   /api/workspaces/{workspaceID}/plans/{planID}/reconcile         # confirm one exact preview
```

The preview reports what approving a revision would do to work the earlier
approval created: `retained`, `created`, `cancel`, `replace`, `immutable`,
`follow_up`. It carries a `token` hashing both versions **and every linked
Task's status**; a confirmation whose token no longer matches is refused with
`stale_preview`, because a Task may have started since.

An additive revision cancels nothing and needs no separate confirmation.
Corrective and superseding revisions do. Work that already ran is never
cancelled — it gets follow-up work beside it.

### Execution

```
POST   /api/workspaces/{workspaceID}/plans/{planID}/execution
GET    /api/workspaces/{workspaceID}/plans/{planID}/cancel-preview
GET    /api/workspaces/{workspaceID}/plan-execution-slot
```

`execution` takes an `action`: `start`, `retry`, `pause`, `resume`, `skip`,
`cancel`, `complete`, `fail`.

**One Plan executes per workspace.** A competing Plan queues visibly and is told
what it waits behind and its position. Pausing stops future dispatch
immediately but releases the slot only once in-flight work reaches a safe stop;
resuming rejoins the queue rather than displacing the current holder.

Standalone Tasks — the ones no Plan materialized — keep their own scheduler,
global maximum, and provider limits. The slot sits above the Task executor and
does not touch them.

### Reverse lookups

```
GET    /api/workspaces/{workspaceID}/plan-for-task/{taskID}
GET    /api/workspaces/{workspaceID}/plan-for-run/{runID}
```

Returns a compact summary plus a canonical `url`. Build links from that field
rather than composing the route, so every entry point lands on the same
surface.

### Policy and diagnostics

```
GET    /api/workspaces/{workspaceID}/planning-policy[?preset=<name>]
GET    /api/workspaces/{workspaceID}/plan-diagnostics
```

`planning-policy` separates advisory guidance, compiled artifact outputs, and
enforced controls; those boundaries are truth claims:

- **`guidance`** — style, clarification depth, preferred artifacts, tone. These
  are *asked* of the planner. Nothing verifies them, and the UI must not
  describe them with "required", "guaranteed", or "will".
- **`artifacts`** — compiled output directory and PRD/task-list write choices.
  These values are applied to Plan content before review; they are not merely
  requested from the model.
- **`enforced`** — each control names a compiled adapter that actually runs.
  Every one reports `enabled` (the user's setting) and `available` (whether
  this workspace can honor it) as **separate facts**, plus a machine-readable
  `reason` when unavailable.

Enforced control keys: `plan_approval`, `task_materialization`,
`execution_mode`, `repo_scan`, `safe_branch`, `handoff_confirmation`,
`artifact_write`, `note_creation`, `destructive_confirmation`.

Unavailable reasons: `not_a_repository`, `no_workspace_folder`,
`not_applicable_to_profile`.

The `preset` query previews a preset **without saving it**, running the same
computation against the same workspace capabilities.

`plan-diagnostics` reports which components are wired and whether generation is
available. Reading, editing, reviewing, approving, materializing, and executing
all work **offline**; only drafting needs a model.

#### Profile defaults

| Profile | Default preset | Planning | Notes |
|---|---|---|---|
| General | Guided | disabled | Enabling assumes no repository, PRD, task list, or branch |
| Research | Guided | disabled | Enabling selects investigation style, deep clarification, no branch |
| Software Project | Planner | enabled | Repo inspection, PRD + task list, `step_through` |

A branch precondition is enforced **only** in a recognized version-controlled
repository. Autonomous may select automatic execution but retains approval and
every invariant safety gate.

### Error codes

Every failure carries a stable `code` alongside its message:

| Code | HTTP | Meaning |
|---|---|---|
| `plan_not_found` | 404 | Unknown Plan, or one owned by another workspace |
| `plan_version_not_found` | 404 | Unknown version |
| `plan_approval_not_found` | 404 | Unknown approval |
| `reconciliation_not_found` | 404 | A revision needs a confirmed reconciliation first |
| `stale_draft` | 409 | Draft revision moved; carries the winning revision |
| `stale_version` | 409 | Decision targeted a superseded version |
| `stale_preview` | 409 | Work changed since the reconciliation preview |
| `approval_mismatch` | 409 | Version, hash, workspace, or effect no longer matches |
| `approval_consumed` | 409 | Already spent; retry replays its result |
| `reconciliation_consumed` | 409 | Confirmation already applied |
| `invalid_transition` | 409 | Not a legal status edge |
| `materialization_conflict` | 409 | Another caller is materializing |
| `execution_conflict` | 409 | Another Plan holds the workspace slot |
| `plan_not_deletable` | 409 | Has approvals, Tasks, Runs, or artifacts |
| `approval_authority_required` | 403 | Only an explicit user action may approve |
| `validation_failed` | 422 | Typed content validation |
| `credential_in_content` | 422 | Content carries something shaped like a credential |
| `limit_exceeded` | 422 | Over a hard bound; content is never truncated |
| `unavailable_capability` | 422 | A required agent or capability is missing |
| `unsafe_path` | 422 | Artifact path escapes the workspace |
| `model_unavailable` | 503 | Generation only; everything else still works |

### Action Preview (not a Plan)

Chat may preview **one immediate action** the user already named — a `/tool`
command or a single routed utility tool — and approve it inline. Its ID is
prefixed `preview_`, never `plan_`.

Anything that creates tickets, carries dependencies, spans agents, or hands off
to a specialist is several steps, and chat does not start it or preview it: it
answers with advice that says nothing was started and names Give work as the
manual next step. The reply carries `manual_next_step: "give_work"` and
`requires_approval: false`, and none of `plan_id`, `plan_url`, an action
preview, `dynamic_agent_requests` or an action receipt. The same reply answers
planned work that needs an agent which does not exist yet; no workspace, queued
agent request or run is created for it. Read-only requests and flows with their
own confirmation (mail send, destructive-action confirmation) stay as they are.

`POST /api/orchestration/dynamic-agents/approve` is unchanged for requests that
already exist; approving an agent never resumes or starts work.

### Legacy planning skill

The repository-local `workspace-planning` skill and its `planning_profile`
contract are **removed**. A workspace upgraded from that design may still carry
the binding; its values have **zero effect** and are not migrated. The settings
endpoint reports a one-time `legacy_planning_notice`, and the next settings save
discards that binding only — unrelated skill bindings are untouched.

---

This API reference provides complete documentation for integrating with Ori Agent programmatically. For additional help or examples, refer to the main [README](README.md) or check the web interface implementation in the `internal/web/` directory.
