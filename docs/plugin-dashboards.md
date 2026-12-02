# Plugin dashboards

A plugin can ship its own page — HTML, JavaScript and CSS — that appears as an
extra tab on a workspace, reads the workspace data it declared, and can ask Ori
to fetch from the outside services it declared. The plugin author decides what
the page looks like and shows; the user approves once what it reads and where
it may fetch from; Ori enforces those lists whatever the page's code does.

This guide is for plugin authors. The wire contract is in
[Workspace Surface Protocol v1](architecture/plugin-workspace-surfaces-v1.md#dashboard-plugin_dashboard_v1);
the user's own dashboards, which share the same frame, are described in
[Custom Workspace Dashboard](features/custom-workspace-dashboard.md).

A copyable example lives in
[`examples/plugins/dashboard-demo`](../examples/plugins/dashboard-demo/README.md).

## What you get

- **One tab per plugin.** Labelled from your manifest, placed after Ori's own
  views (Overview or Details, Map, Files, Tickets) and after the user's own
  Dashboard. It never becomes the view a workspace opens on. When a workspace
  has more tabs than fit, plugin tabs move into a **More** menu; Ori's views
  never do.
- **No background program needed.** A content-only plugin can have a page.
- **The user dashboard's frame, unchanged.** `sandbox="allow-scripts"`, an
  opaque origin, and a policy with `connect-src 'none'`: your page cannot
  reach the network, Ori's own page, cookies or storage. All its files come
  from your plugin folder. Outside data reaches it only through Ori (see
  [Outside services](#outside-services)).

### Where the tab appears

Ori works out where a dashboard belongs on every request; nothing is stored.
The tab appears on a workspace while your plugin is installed and enabled, and
the workspace is either:

- a **Home whose provider is your plugin** (created from your plugin's
  `assistant_program_homes` declaration), or
- a workspace carrying **one of your plugin's capabilities**.

A project inside a Home is not the Home and does not get the tab. Disabling
the plugin removes the tab everywhere; removing your capability from one
workspace removes it there. An open page is closed at once in both cases.

## Declaring it

In `.ori-plugin/plugin.json`:

```json
{
  "requires_host_features": ["plugin_dashboard_v1"],
  "dashboard": {
    "label": "Releases",
    "entry_asset": "dashboard/index.html",
    "reads": ["home.projects", "workspace.tickets"]
  }
}
```

| Field | Rules |
| --- | --- |
| `label` | 1–40 characters of plain text. The tab's name. |
| `entry_asset` | Safe relative path ending in `.html`, inside your plugin. |
| `reads` | Data groups from the table below. Optional; a page may read nothing. |
| `service_id`, `operations` | Optional, together: your page may call these operations of this service (see [Calling your own operations](#calling-your-own-operations)). |
| `hosts` | Optional: up to 8 outside services your page may ask Ori to fetch from, each `{ "host": …, "reason": … }`. Requires `plugin_dashboard_hosts_v1` as well (see [Outside services](#outside-services)). |

The manifest must require `plugin_dashboard_v1`. An Ori without it refuses the
whole manifest, the same way it refuses any host feature it does not have. A
plugin declares at most one dashboard, and may not also declare a capability
with the id `dashboard`.

## Writing the page

The frame forbids inline code: no `<script>…</script>`, no `<style>`, no
`style="…"`. Put scripts and styles in files beside your HTML and link them.
Allowed file types are `.html`, `.js`, `.mjs`, `.css`, `.json`, `.png`, `.jpg`,
`.jpeg`, `.gif`, `.webp`, `.svg`, `.woff`, `.woff2`; each file at most 8 MiB,
and all of your UI files together at most 32 MiB and 1,024 files.

Render data with `textContent`, never `innerHTML`: ticket titles and project
names are whatever someone typed.

### Talking to Ori

Copy [`dashboard/ori-bridge.js`](../examples/plugins/dashboard-demo/dashboard/ori-bridge.js)
from the example into your page's folder unchanged and load it before your own
script. It gives you a global `Ori`:

```js
await Ori.whenReady();
const projects = await Ori.invoke('home.projects.list', { limit: 50 });
const tickets = await Ori.invoke('workspace.tasks.list', { status: 'open' });

Ori.onVisibility(visible => {
  /* pause your own timers while hidden */
});
Ori.onEnded(() => {
  /* the plugin was disabled or updated: stop */
});
```

`Ori.invoke` rejects with an `Error` whose `code` is one of the
[error codes](#error-codes). Branch on the code, never on the message.

The workspace is always the one the tab is open on. No operation accepts a
workspace id; an input with an extra field is refused as `input_invalid`.

## Data groups

Each group grants a fixed set of read-only operations. The install prompt shows
the group's plain words; a page receives only the groups its manifest declares.

| Group | Operation | Returns | The user sees |
| --- | --- | --- | --- |
| `workspace.summary` | `workspace.summary` | id, name, kind, description, tags, counts | Workspace summary — name, description, tags and counts |
| `workspace.tickets` | `workspace.tasks.list` | tickets: id, title, status, priority, assignee | Tickets — titles, status, priority and who they are assigned to |
| `workspace.notes` | `workspace.notes.list` | notes: id, name (never the body) | Notes — note names, not what they say |
| `workspace.agents` | `workspace.agents.list` | agents: id, name, role, instance, entry point | Agents — names and roles, not their instructions |
| `workspace.sessions` | `workspace.sessions.list` | conversations: title, agent name, updated time | Conversations — titles, agent names and times, not what was said |
| `workspace.files` | `workspace.files.list` | files folder: name, size, is_dir, modified time | Files — names, sizes and dates, not their contents |
| `home.projects` | `home.projects.list` | projects: id, name, stage, status, next action, priority, connection, last saved | Projects — on a Home |
| `home.sheet` | `home.sheet.rows` | sheet columns and per-project number/flag cells | Sheet rows — on a Home |

The six `workspace.*` operations are exactly the ones a user dashboard has;
their shapes are documented in
[Custom Workspace Dashboard](features/custom-workspace-dashboard.md#the-v1-operation-vocabulary).

### The Home groups

`home.projects.list` and `home.sheet.rows` answer only on a Home; anywhere else
they are refused with `not_a_home`. Both take `{ "limit": 1-50, "cursor": "…" }`
and return `initialized` and, when there is more, `next_cursor`.

- **Projects** are the Home's project library — the rows its shelf lists.
  Until the owner sets up a library, they are the project workspaces linked
  into the Home (`initialized: false`, `connection: "connected"`).
- **Sheet rows** carry only the stored numbers and flags of the Home sheet's
  details columns (tempo, length, track count, tempo varies), and only while
  the Home's details switch is on. Track names, markers, folders and paths are
  never sent.

```json
{
  "columns": [{ "id": "tempo_bpm", "type": "number" }],
  "rows": [{ "id": "…", "name": "First Song", "cells": [{ "column": "tempo_bpm", "number": 120 }] }],
  "initialized": true
}
```

### Limits

- A workspace list returns at most 100 entries a call (default 25,
  `limit`/`offset`); a Home list at most 50 (default 25, `cursor`).
- Any text field is cut to 500 bytes. A response stays under 48 KiB: a page
  that would be larger comes back smaller with `has_more` set.
- Each read has a 3-second timeout.

## Calling your own operations

A plugin that ships a background program may let its page call some of its own
operations:

```json
"dashboard": {
  "label": "Releases",
  "entry_asset": "dashboard/index.html",
  "service_id": "release-service",
  "operations": ["release.status", "release.publish"]
}
```

They run under exactly the rules of your pop-up screens: the operation's own
policy, timeout and output schema, and Ori's confirmation step for a
`confirmation_required` operation (Ori asks the user; your page cannot confirm
for them). An operation id may not reuse a data group's operation id. The page
needs that service's artifact for this computer, as a pop-up screen does.

## Outside services

Your page cannot reach the network itself. It asks Ori to fetch a URL, and Ori
makes the request only to a host your manifest declares:

```json
{
  "requires_host_features": ["plugin_dashboard_v1", "plugin_dashboard_hosts_v1"],
  "dashboard": {
    "label": "Releases",
    "entry_asset": "dashboard/index.html",
    "reads": ["home.projects"],
    "hosts": [{ "host": "date.nager.at", "reason": "upcoming public holidays, to plan release dates around" }]
  }
}
```

```js
const response = await Ori.invoke('outside.fetch', {
  url: 'https://date.nager.at/api/v3/NextPublicHolidays/US',
  reuse_seconds: 3600 // optional: 0 (the default) to 3600
});
// { status: 200, content_type: "application/json", body: "[…]", reused: false }
const holidays = JSON.parse(response.body);
```

| Field | Rules |
| --- | --- |
| `host` | An exact, lowercase public host name: no scheme, port, path or wildcard, no IP address, no local-only name (`localhost`, `.local`, `.internal`, `.lan`, `.home`, `.test`, …). A subdomain is a different host: declare each one you use. At most 8. |
| `reason` | 1–80 characters of plain text, shown to the user next to the host. |

What Ori does with a request:

- **Only HTTPS, standard port, exact host.** The URL must be `https://` on
  port 443, and its host must be one you declared. A plain `GET` with no body.
- **Nothing that identifies the user.** No cookies, no `Referer`, no
  workspace or plugin name; the only headers are a fixed `User-Agent: Ori` and
  an `Accept` for JSON and text.
- **No private addresses.** A host that resolves to a private, loopback or
  link-local address is refused, even though you declared it. Ori connects to
  exactly the address it checked.
- **Redirects.** At most 3, each to one of your declared hosts over HTTPS.
- **Limits.** 10 seconds per request, 1 MB per response, 60 requests a minute
  for your plugin on one workspace, 2,000 characters per URL. Text (`text/*`)
  and JSON (`application/json`, `application/*+json`) only, as UTF-8.
- **Reuse.** With `reuse_seconds`, Ori answers from a successful (2xx)
  response it fetched for the same URL, on the same workspace, within that
  many seconds, and sets `reused: true`. A reused answer does not count
  against the rate limit. The default is no reuse.
- **Only while the tab is open.** Ori fetches only while your tab is on
  screen. A page whose tab is hidden, or whose browser tab is in the
  background, gets `tab_not_open`; ask again from `Ori.onVisibility` when it
  is shown. Ori never fetches on a timer or retries on its own.
- **A failed status is still an answer.** A `404` or `503` with a text or JSON
  body comes back as `status` and `body`; only the cases in the table below
  are refused.

`outside.fetch` takes only `url` and `reuse_seconds`. It sends no API keys:
keys are not in this version, so use services that need none.

A page that reads workspace data and contacts outside hosts can put what it
read into a URL. The install prompt says so plainly, next to your hosts.

## Install, update and approval

- **Install.** The install prompt shows that the plugin adds a full-page tab,
  its label, each data group in plain words, and, under "Contacts these
  outside services", each host with your reason. When the page also reads
  workspace data, it adds "This plugin can send what it reads to these
  services." The plugin's row on the Plugins page keeps showing the same list
  afterwards. Both are built from your `dashboard` declaration, the same one
  Ori enforces.
- **Exactly what was reviewed.** The prompt identifies the candidate it
  describes; confirming installs that candidate or nothing. A source that
  changed between the preview and the confirm is refused with
  `plugin_changed_since_review`, and the user reviews it again.
- **Updates.** Your manifest and your page's files are part of the plugin's
  trusted fingerprint. A version that changes them — for example by adding a
  data group or a host — shows the whole list again before it installs, and until the
  user accepts it the installed version, with its old list, is what runs. Any
  change asks again, including one that only removes access. A plugin that
  provides a Home updates through the Home upgrade review, which lists the tab
  and every group the same way.
- **Disable and uninstall** remove the tab and close any open page at once,
  including in other browser tabs.

## When the page cannot open

If Ori cannot open your page — the session is refused, the plugin's
registration is unavailable, or your entry file is missing or unreadable — the
tab shows Ori's own message naming your plugin, with **Retry**. It never shows
a blank panel. A page that opens but fails in its own script shows whatever its
HTML shows, so render a useful state before your script runs.

## Error codes

| Code | Meaning |
| --- | --- |
| `data_group_not_declared` | The page asked for a data group its manifest did not declare. Nothing was read. |
| `not_a_home` | A Home group on a workspace that is not a Home. |
| `operation_unknown` | No such operation for this page. |
| `input_invalid` | The input did not match the operation's schema (including any extra field). |
| `session_invalidated`, `session_unknown` | The page was closed by Ori (plugin disabled, updated, detached). Stop. |
| `confirmation_required`, `confirmation_cancelled`, `confirmation_invalid` | Ori's confirmation step for one of your own operations. |
| `service_timeout`, `service_unavailable`, `output_invalid` | One of your own operations failed, or a read did not complete. |

`outside.fetch` answers with these, and never with the outside service's own
error text:

| Code | Meaning |
| --- | --- |
| `host_not_declared` | The URL is not `https://` on port 443 at one of your declared hosts, or your page declared no hosts. Nothing was contacted. |
| `blocked_address` | The host resolves to a private, loopback or link-local address. |
| `redirect_not_allowed` | The host redirected to an undeclared host, to plain HTTP, or more than 3 times. |
| `too_large` | The response is over 1 MB. |
| `timed_out` | No complete answer within 10 seconds. |
| `rate_limited` | More than 60 outside requests a minute for your plugin on this workspace. |
| `unsupported_content` | The response is not UTF-8 text or JSON (or has no content type). |
| `network_error` | The host could not be reached (name lookup, connection or TLS failed). |
| `tab_not_open` | Your tab, or the browser tab, is hidden. Ask again when it is shown. |

`key_missing`, `vault_locked` and `approval_required` are reserved for API
keys, which are not in this version.

Install-time refusals: `host_feature_unsupported` (the Ori is too old),
`contribution_invalid`, `asset_path_invalid`, `component_reference_unknown`,
`component_id_duplicate`, and `plugin_changed_since_review` on confirm.

## Trying the example

The example is two plugins, like the Music Project Management and REAPER
pair: `examples/plugins/dashboard-demo` holds the Home and its dashboard, and
`examples/plugins/dashboard-demo-projects` holds the project blueprint. A
package that provides a Home updates through the reviewed Home upgrade, which
accepts a content-only package — Homes and a dashboard, no blueprints,
services or MCP servers — so put your blueprints in a separate plugin.

1. Plugins page → Install a plugin → the path to
   `examples/plugins/dashboard-demo` → Preview → Confirm install → Enable.
   Do the same for `examples/plugins/dashboard-demo-projects`.
2. Create Workspace → **Demo Project** (twice). The first one offers to create
   the **Demo Home**; both projects are placed in it.
3. Open the Demo Home → **Releases**: the Home's projects and open tickets,
   the next public holidays from `date.nager.at`, **Ask for notes** shows
   `Refused: data_group_not_declared`, and **Ask an undeclared host** shows
   `Refused: host_not_declared`.

`scripts/plugin-dashboard-demo-seed.sh PORT SANDBOX` does all of this against
an isolated demo server through the same APIs.

Validate a copy of the example the way install does:

```bash
go test ./internal/plugin -run TestDashboardExamplePluginValidatesAndRegisters
```

## Not in this version

API keys and a record of outside requests are not available yet, so a
dashboard can use only outside services that need no key. Images from outside
services (responses are text or JSON only) and opening links are not
available either.
