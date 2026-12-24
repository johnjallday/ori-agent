# Workspace Surface Protocol v1 Contract

**Status:** Frozen Workspace Surface protocol v1 contract

**Protocol version:** `1`

**Architecture:** `docs/architecture/plugin-workspace-surfaces.md`

**Canonical vectors:** `internal/plugin/testdata/workspace-surface-v1/`

This document is normative for Workspace Surface protocol v1. Task 1.4 selected
`mcp_stdio` from measured process behavior and fixed the timeout classes below;
Task 1.9 re-read the observed prototype and froze the contract. Semantic changes
require a new coordinated protocol revision across this document, vectors, host,
SDK, and plugin.

> In Ori's interface this kind of workspace is called a **Base** ("Music Production Base"). Keys, routes, code and stored data still call it `home` (`assistant_program_homes`, `home_sheet_v1`), and so does this document where it names them.

## Conformance vocabulary

- **MUST/MUST NOT** are security or compatibility requirements.
- **Host-only** fields may exist in the trusted installed-plugin registry or a
  host-to-service request but MUST NOT appear in a workspace, surface catalog,
  frame message, or browser/agent result.
- JSON objects are closed unless a schema explicitly sets
  `additionalProperties: true`. Contract objects never do.
- IDs are ASCII, lower case, 1–64 bytes, and match:
  `^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$`.
- Request IDs are 1–64 printable ASCII bytes and carry correlation only, never
  authority.
- All text MUST be valid UTF-8 and contain no C0/C1 control characters other
  than ordinary JSON whitespace before normalization.

## Global limits

| Value | Limit |
| --- | ---: |
| Manifest bytes | 1 MiB |
| Capabilities per plugin | 16 |
| Surfaces per capability | 8 |
| Services per plugin | 8 |
| Operations per service | 128 |
| Artifacts per service | 16 |
| Blueprints per plugin | 16 |
| Label | 120 UTF-8 bytes |
| Description/summary/status detail | 500 UTF-8 bytes |
| Station value | 160 UTF-8 bytes |
| Frame/bridge encoded message | 64 KiB |
| Operation input | 64 KiB unless lower schema/operation limit |
| Operation output | 256 KiB maximum; declaration may only lower it |
| JSON nesting | 16 |
| Object members | 256 |
| Array elements | 256 |
| Asset file | 8 MiB |
| Total UI assets per plugin | 32 MiB |
| Blueprint files | 512 |
| Blueprint total bytes | 64 MiB |
| State keys per plugin/workspace | 64 |
| State value | 64 KiB |
| State namespace | 256 KiB |

The host rejects over-limit input before service dispatch. It never truncates a
schema-bearing value into a different valid value.

## Contribution manifest

The optional contribution is `<plugin-root>/.ori-plugin/plugin.json`.

### Top-level shape

```json
{
  "schema_version": 1,
  "name": "workspace-surface-demo",
  "version": "0.1.0",
  "protocol": { "min": 1, "max": 1 },
  "capabilities": [],
  "services": [],
  "blueprints": []
}
```

Fields:

- `schema_version` MUST equal `1`.
- `name` and `version` MUST be non-empty and match every present Claude/Codex
  base manifest according to the architecture merge rule.
- `protocol.min` and `protocol.max` are inclusive positive integers; `max`
  defaults to `min` and MUST NOT be less than `min`.
- component arrays default to empty but at least one Ori component MUST be
  present when the file exists.
- component IDs MUST be unique within their owner scope. References MUST resolve
  within the same contribution.
- unknown top-level or nested fields are errors.

### Capability

```json
{
  "id": "demo-tools",
  "version": 1,
  "display": {
    "name": "Surface Demo",
    "description": "A harmless Workspace Surface example."
  },
  "service_id": "demo-service",
  "surfaces": [],
  "runtime_provider": null,
  "agent_operations": []
}
```

- `version` is a positive plugin-owned definition version.
- `display` is bounded untrusted text.
- `service_id` is optional only when every surface is asset/state/host-intent
  only. If present it MUST resolve to a service in this contribution.
- `surfaces` contains zero or more surface descriptors.
- `runtime_provider` is optional and binds host roles to declared operations.
- `agent_operations` is an allowlist of operation IDs that the generic agent
  adapter may expose. It does not expose the whole service.

### Surface

```json
{
  "id": "main",
  "label": "Surface Demo",
  "description": "Open the harmless demo surface.",
  "icon": { "kind": "host", "value": "puzzle" },
  "placement": "map_modal",
  "entry_asset": "ui/index.html",
  "modal": { "width": 720, "height": 560 },
  "status_operation": "status.read",
  "operations": ["status.read", "greeting.create"],
  "polling": { "map_seconds": 5, "open_seconds": 1 },
  "host_intents": {
    "open_setup": { "provider_id": "" },
    "confirmation": true,
    "state": true,
    "close": true
  }
}
```

- `placement` MUST be `map_modal` (a pop-up opened from the workspace Map) or
  `project_entry` (opened from a project entry point; it requires a default
  task template). A capability's surface MUST NOT use `workspace_view`: a
  plugin's full-page workspace tab is declared once, at the top level, as a
  [`dashboard`](#dashboard-plugin_dashboard_v1). It MUST NOT use
  `resource_catalog` either: a catalog page's pop-up is declared once, at the
  top level, as a
  [`resource_catalog_surface`](#catalog-pop-up-resource_catalog_surface_v1).
- `entry_asset` is a slash-separated relative path beneath the trusted asset
  root. It MUST NOT be absolute, empty, contain `.`/`..`, backslashes, percent-
  encoded separators, NUL, or resolve through a symlink.
- `icon.kind` is `host` with an allowlisted token or `asset` with a safe SVG/PNG
  relative path. SVG is served as an image, never injected as markup.
- requested modal width is 320–1600 and height is 240–1200; the host applies
  stricter responsive clamps.
- each operation and the status operation MUST resolve on the capability's
  service and appear in `operations`.
- map polling requests are 5–60 seconds; open polling requests are 1–60 seconds.
- The Setup provider is a trusted fixed reference. A frame request cannot
  modify it.
- `host_intents.ask_ori` is retired. An older manifest that still declares it
  is accepted (the key is decoded and ignored, so the release still mounts),
  but the host never advertises it (`features.ask_ori` is always false) and
  refuses the request. Workspace work goes to the workspace's own chat,
  outside the surface.

### Dashboard (`plugin_dashboard_v1`)

A contribution MAY declare one top-level `dashboard`: the plugin's own page,
shown as an extra workspace tab, a declared file tree (below), or both. It
needs no service. The rest of this section is the page.

```json
{
  "label": "Releases",
  "entry_asset": "dashboard/index.html",
  "reads": ["home.projects", "workspace.tickets"],
  "service_id": "",
  "operations": []
}
```

- The manifest MUST require `plugin_dashboard_v1`; a host without it refuses
  the manifest like any unsupported feature.
- `label` is 1–40 characters of plain text; `entry_asset` follows the surface
  rules above and MUST end in `.html`. The entry's top-level folder is part of
  the trusted asset digest.
- `reads` lists data groups from the closed vocabulary in
  `internal/workspacedashboard/groups.go` (`workspace.summary`,
  `workspace.tickets`, `workspace.notes`, `workspace.agents`,
  `workspace.sessions`, `workspace.files`, `home.projects`, `home.sheet`,
  `home.labels`, `home.fill`). Each grants a fixed set of read-only operations.
  Unknown or repeated groups are refused.
- `home.fill` (`home.fill.status`, input `{}`) answers how the filling in of a
  Base's projects stands: `state` (`none`, `offer`, `waiting`, `running`,
  `needs_owner`), `rows`, a needs-owner `reason` code and `last`
  (`{rows, filled, empty, unread}`), and nothing else: no name, path, value,
  time or id. The host answers it from the standing its own Team and settings
  line is drawn from; a quiet Base (no list, details off, read-only, nothing
  fills it) is `none`. A manifest that reads it, or declares the `home.fill`
  screen, MUST require `plugin_dashboard_home_fill_v1`; one that does not is
  refused with `host_feature_unsupported`. A Home package upgrade MAY start
  requiring the feature only in a release whose page uses one of them.
- `home.labels` carries the owner's own words (each project's tags and the name
  of the one folder it is grouped under), so it has a host feature of its own:
  a manifest that reads it MUST require `plugin_dashboard_home_labels_v1`, and
  one that does not is refused with `host_feature_unsupported`. The host reads
  the tags with the tags field of the Home's own enabled package; a row
  carries no path, no other folder name and no workspace id. A Home package
  upgrade MAY start requiring the feature only in a release whose page reads
  `home.labels`; the feature without the read is a change beyond guidance and
  is refused.
- `screens` lists screens of the host's own from the closed vocabulary in
  `internal/workspacedashboard/screens.go` (`home.project`,
  `home.project_list`, `home.fill`). Each grants one read-only operation
  (`home.project.show`, input `{ "id" }`, output `{ "id" }`;
  `home.project_list.show` and `home.fill.show`, input `{}`, output `{}`)
  through which the page asks the host to show that screen. `home.fill` is
  the host's own question about filling in the Base's projects (the switch's
  question with Allow and Not now on a Base never asked, otherwise its own
  line and one action); the broker answers `nothing_to_fill` while the
  `home.fill` read is `none`, the host MUST open it with the focus on its
  words rather than on a button that grants, and MUST NOT tell the page the
  answer. A manifest that declares any MUST require
  `plugin_dashboard_screens_v1`, and one that declares `home.project_list`
  MUST also require `plugin_dashboard_list_screen_v1`; one that does not is
  refused with `host_feature_unsupported`. Unknown or repeated screens are
  refused. The broker only confirms the project is in the Home's own list
  (`project_not_found` otherwise), or that the Home has a list
  (`list_not_started` otherwise); both answer `not_a_home` off a Home. A
  dashboard that declares `home.project_list` and whose plugin is the Home's
  provider stands in for the host's own button for that list; a dashboard of
  any other plugin on the Home does not. The host decides this, never the
  page: it marks the workspace page as it renders it
  (`data-project-list-entry`, without asking any surface for its status) and
  that dashboard's entry in the surface catalog (`project_list_entry`). While
  the marked dashboard is available, the workspace page MUST NOT draw the
  host's own button for the list; it MUST NOT hold the button back on any
  other Home while the catalog loads; it MUST draw it again once the catalog
  no longer lists that dashboard as available; and it MUST keep every other
  way into the list working. Before the list opens for a page's ask the host
  MUST move focus out of the page's frame (to that page's tab), so the browser
  returns it there, not to the frame, when the list closes or steps aside.
  The surface host then opens its own screen, and MUST do so only for the
  dashboard on screen in a visible browser tab; only while the browser's
  focus is in that page's frame and the person has just pressed something in
  it (`press_required` otherwise); and only with no dialog open, the song list
  stepping aside for a review included (`screen_busy`). Focus alone is not a
  press: a frame can take it for itself. Where the browser attaches the
  sender's user activation to a message (`MessageEvent.userActivation`, which
  the page's bridge asks for with `includeUserActivation`), the host MUST
  require it to be active and MUST refuse a message without it: that record is
  the frame's own, which a press on the host's page does not set. Elsewhere
  the window's activation is all there is, and a press anywhere sets it, so
  the host MUST also refuse while a press made in one of its own dialogs is
  still fresh (five seconds): otherwise the press that closes the list would
  let the page reopen it. The browser does not say whether a press has been
  used: for as long as it keeps one (five seconds), a page can be heard more
  than once off the same press, and that is the bound, not one screen per
  press. The press is checked before the dialogs; focus and
  dialogs are checked again when the broker has answered. A plugin operation
  registered under a screen's operation id MUST be dropped. The page
  MUST NOT be told anything but the id it named, and nothing it sends is shown
  on that screen. When the person closes the screen, the surface host sends
  the page that asked `ori.surface.host.visibility` with its current
  visibility, once, as its cue to read again. A Home package upgrade MAY start
  requiring the feature only in a release whose page declares a screen.
- `service_id` and `operations` are optional together: the page MAY call the
  named service's own operations, under the same policy, timeout and
  confirmation rules as a pop-up screen. An operation id MUST NOT equal a data
  group's or a screen's operation id.
- A manifest with a dashboard MUST NOT also declare a capability with id
  `dashboard`. The host registers the dashboard as capability `dashboard`,
  surface `main`, placement `workspace_view`, key
  `plugin:<plugin>:dashboard:main`, in the plugin owner's one registration.
- Attachment is derived on every request, never stored: the tab appears on a
  Home whose provider is the plugin, and on a workspace carrying one of the
  plugin's capabilities, while the plugin is enabled at the registered
  generation.
- The frame, CSP and bridge are the user dashboard's, unchanged
  (`connect-src 'none'`).

#### Outside hosts (`plugin_dashboard_hosts_v1`)

A dashboard MAY declare `hosts`: at most 8 `{ "host", "reason" }` entries. The
manifest MUST then also require `plugin_dashboard_hosts_v1`.

- `host` is an exact lowercase public DNS name (`outsidefetch.ValidHost`): at
  least two labels, no scheme, port, path, wildcard or IP literal, no
  local-only suffix. Hosts are matched exactly, never by subdomain. `reason`
  is 1–80 characters of plain text. Duplicates are refused.
- With hosts declared, the surface gains the host-built operation
  `outside.fetch` (read-only, `normal` timeout, input
  `{ "url": string ≤ 2000, "reuse_seconds": 0–3600, "key": string 1–32 }`,
  closed; output `{ "status", "content_type", "body", "reused" }`). It is the one operation
  whose output limit (4 MiB) exceeds the 256 KiB a manifest may declare. A
  service operation MUST NOT use the id `outside.fetch`.
- The runtime (`internal/outsidefetch`) takes the plugin, release fingerprint
  and hosts from the registration and the workspace from the session; the page
  supplies only the URL and reuse window. It fetches a GET over HTTPS on port
  443 to a declared host through `urlsafety.NewPublicTransport` (refuses
  non-public answers, dials the checked address), with no cookies and only
  `User-Agent: Ori` and `Accept`; follows at most 3 redirects, each to a
  declared host; allows 10 s, 1 MB, UTF-8 text/JSON; admits 60 requests per
  minute per plugin per workspace; and reuses a 2xx response for the same
  plugin, release, workspace and URL for at most `reuse_seconds` (≤ 1 hour).
  It never retries.
- The surface host refuses `outside.fetch` from a frame that is not the inline
  dashboard on screen, or while the document is hidden (`tab_not_open`),
  before any request reaches the broker.
- A dashboard without hosts that calls `outside.fetch` is refused with
  `host_not_declared` (403).
- Every request that reaches the runtime is written to the request record
  (time, plugin, workspace, host, path without query, HTTP status or refusal
  code, size, whether a key was attached) — never a key, query, body or
  header. A reused answer is not recorded; `tab_not_open` never reaches the
  runtime. `GET /api/plugins/{name}/requests` returns the newest 200.

#### Keys (`plugin_dashboard_keys_v1`)

A dashboard MAY declare `keys`: at most 4
`{ "id", "label", "host", "header", "prefix"? }` entries. The manifest MUST
then also require `plugin_dashboard_keys_v1` (on top of the hosts feature).

- `id` matches `^[a-z][a-z0-9_-]{0,31}$` and is unique; `label` is 1–60
  characters of plain text; `host` MUST be one of the dashboard's declared
  hosts; `header` is an HTTP token of at most 64 bytes that is not a header
  changing where or how the request goes (`Host`, `Cookie`, connection and
  `Proxy-*` headers, `Forwarded`, `X-Forwarded-*`, `Via`, `Max-Forwards`,
  `Range`, `If-*`, `Accept-Encoding`, `Origin`, `Referer`, `Sec-*`) or one
  Ori sets (`User-Agent`, `Accept`); `prefix` is at most 32 printable ASCII
  characters. Keys are part of the trusted fingerprint, so adding a key or
  moving one to another host is reviewed again before it runs.
- The user enters the key through Ori's own endpoints
  (`GET/PUT/DELETE /api/plugins/{name}/keys[/{key}]`), never through a frame.
  Ori stores it as an Ori-owned vault record of type `plugin_key` whose
  plaintext `source` is `plugin-key:<plugin>:<key>:<host>`; label and value
  are encrypted. Ori reads it itself, with no grant. No answer, log line,
  frame message or record entry carries the key.
- The page passes only `key` (an id). The runtime resolves it against the
  registration's declared keys (`key_not_declared` otherwise), then the vault
  (`key_missing` when no record has the tag, `vault_locked` when its vault is
  locked), before the reuse cache and before any connection. It sets
  `header: prefix + key` on a hop only when that hop's host is the key's host,
  on the first request and after the per-hop header reset on every redirect.
  Keyed answers are cached under the key id and the record's version, apart
  from unkeyed answers, and dropped when the key is replaced or removed.
- The surface host answers `key_missing` and `vault_locked` with its own
  banner above the frame and reloads only the frame once resolved.
- Uninstall deletes every `plugin_key` record with the plugin's tag prefix
  in every vault, locked or not (deleting needs no password), and reports the
  count; an accepted update deletes the records the new release no longer
  declares for the same host. `approval_required` is not returned: the
  registration that serves a page is always the approved release.

#### Declared file tree (`plugin_dashboard_tree_v1`)

Instead of a page, `dashboard` MAY hold only `file_tree`: columns the host adds
to the Files tab on the plugin's own Home.

```json
{
  "file_tree": {
    "columns": [
      { "id": "last_saved", "label": "Last saved" },
      { "id": "tempo_bpm", "label": "Tempo" }
    ],
    "sort": { "column": "last_saved", "direction": "desc" }
  }
}
```

- The manifest MUST require `plugin_dashboard_tree_v1`. It need not require
  `plugin_dashboard_v1`, which gates the page; requiring both is allowed. A
  host without the tree feature refuses the manifest before decoding it.
- A tree alone has every page field (`label`, `entry_asset`, `reads`,
  `service_id`, `operations`, `hosts`, `keys`) absent. With any of them set
  the dashboard is a page beside a tree (below). The manifest MUST declare at
  least one Home.
- `columns` has 1–8 entries with unique ids and a `label` of 1–32 characters of
  plain text. An id is `last_saved` (the host's own) or a column that every
  Home of the manifest declares in its `project_sheet`, in the `details` group,
  that the host shows as a number: today `tempo_bpm`, `length_seconds` and
  `track_count` (package `internal/homesheet/kept`). A flag, a names-group
  list, or a column the host keeps no value for is `component_reference_unknown`.
- `sort` is optional: `column` MUST be one of the tree's columns and
  `direction` `asc` or `desc`. Without it the tree opens in name order.
- A tree registers no surface: there is no capability, frame, session,
  operation or asset. Nothing about the Home's folders reaches the plugin.
- It applies to a Home whose pinned provider release (exact version and
  declaration digest) declares it and is enabled, never to another workspace
  and never by plugin name. On that Home the host's Files tab shows the
  columns on rows it already marks as songs, and the Home opens on that tab;
  a page dashboard still never becomes the opening view. Sheet columns show
  only while the Home's song-details switch is on, and the host sends their
  values only then.
- The reviewed Home upgrade accepts a release that adds, changes or removes a
  tree, setting `plugin_dashboard_tree_v1` aside like the page features.

#### A page beside a file tree (`plugin_dashboard_page_and_tree_v1`)

One `dashboard` MAY hold both a page and `file_tree`.

- The manifest MUST require `plugin_dashboard_tree_v1`, `plugin_dashboard_v1`
  and `plugin_dashboard_page_and_tree_v1`. A dashboard with `file_tree`, a
  `label` and an `entry_asset`, in a manifest that does not require the third,
  is refused with `host_feature_unsupported`. With `file_tree` and page fields
  that lack either of those two it is `contribution_invalid`, as it was before
  this feature. The third feature exists for hosts
  released before it: they advertise the first two and refuse the pair as
  `contribution_invalid`, which a release resolver does not step down from,
  whereas an unknown feature name is refused before decoding and is.
- A manifest MAY require at most 16 host features. The bound was 8 on hosts
  released before this feature; more than the bound is
  `host_feature_unsupported`, like a feature the host lacks.
- The page MUST be a whole page: every rule of the page section applies, and
  `hosts` and `keys` still need their own features. The tree MUST be a whole
  tree: every rule of the tree section applies.
- The two are independent at run time. The page registers the one
  `plugin:<plugin>:dashboard:main` surface with the operations of its declared
  groups, and its files are in the asset digest, exactly as alone. The tree
  registers nothing, and the host's Files tab draws it on the plugin's own
  Home, which still opens on that tab. The page still never becomes the
  opening view.
- The install disclosure carries both: the tree's column headings and the
  page's label, groups, hosts, keys and operations.
- The reviewed Home upgrade sets the pair's feature aside only for a release
  whose dashboard declares both, and records the change to each part on its
  own (`dashboard_page_change`, `dashboard_tree_change`), so its review words
  only the part a release adds, changes or removes.

See [Plugin dashboards](../plugin-dashboards.md) for the author guide.

### Catalog pop-up (`resource_catalog_surface_v1`)

A plugin with a `resource_catalog` MAY declare one top-level
`resource_catalog_surface`: a pop-up that Ori offers on the catalog page of
every workspace bound to that catalog, and nowhere else. The manifest MUST then
also require `resource_catalog_surface_v1`.

```json
"resource_catalog_surface": {
  "label": "Session rules",
  "description": "Names, colors and order for every session.",
  "icon": { "kind": "host", "value": "sliders" },
  "entry_asset": "ui/rules/index.html",
  "modal": { "width": 1100, "height": 760 },
  "service_id": "demo-service",
  "operations": ["rules.read", "rules.save"]
}
```

- `label` is the button's text and the pop-up's title: 1–40 characters.
  `entry_asset`, `icon` and `modal` follow the rules of a capability's surface.
- `service_id` MUST resolve in this contribution, and each of the 1–32
  `operations` MUST be one of that service's. None MAY have the policy
  `confirmation_required`.
- The declaration MUST NOT be a field of `resource_catalog`: Ori stores that
  declaration in the workspace with each inspection. Ori stores nothing about
  the pop-up in the workspace.
- A manifest with a catalog pop-up MUST NOT also declare a capability with id
  `resource-catalog`. The host registers the pop-up as capability
  `resource-catalog`, surface `main`, placement `resource_catalog`, key
  `plugin:<plugin>:resource-catalog:main`, in the plugin owner's one
  registration. It is not an installable capability, needs no runtime, and is
  never exposed to an agent.
- Attachment is derived on every request, never stored: the workspace is not in
  the Trash, its Base still lists it, this plugin is its exact provider with a
  usable catalog, and the plugin is enabled at the registered generation. A
  workspace made before the plugin had a pop-up is therefore offered it after a
  plugin update alone. When any of these stops holding, the button goes and an
  open pop-up's session is refused.
- Approval of the catalog's sources plays no part: the pop-up reads none of
  them through Ori.
- Operations receive the same host context as a capability's surface, with
  `plugin_data_root`. `project_entry` is empty for a workspace with no project
  file.
- An Ori without the feature refuses the whole release before anything is
  replaced (`host_feature_unsupported`), and keeps the installed one.

### Station status operation

A declared status operation MUST be `read_only`, use an empty closed-object
input schema, and return:

```json
{
  "state": "ready",
  "value": "Available",
  "description": "The demo service is ready.",
  "checked_at": "2026-08-24T12:00:00Z"
}
```

`state` is one of `checking`, `ready`, `attention`, `degraded`, `unavailable`,
or `disabled`. The host bounds and text-renders `value` and `description`.
`checked_at` is RFC 3339; the host may replace invalid or future-skewed values
with its own check time.

### Service

```json
{
  "id": "demo-service",
  "transport": "mcp_stdio",
  "protocol_version": 1,
  "entrypoint": { "artifact_id": "demo-darwin-arm64", "args": ["serve"] },
  "artifacts": [],
  "operations": []
}
```

- `transport` MUST be `mcp_stdio` in v1. It never permits HTTP/browser
  transport. A future transport is a protocol change.
- `protocol_version` MUST equal `1`.
- `entrypoint.artifact_id` MUST resolve to exactly one artifact for each
  supported platform. Arguments are fixed strings, bounded to 32 entries and
  256 bytes each. Shell metacharacters have no special meaning because Ori
  executes an argument vector without a shell.
- entrypoint and artifact fields are host-only after installation.

### Artifact

```json
{
  "id": "demo-darwin-arm64",
  "os": "darwin",
  "arch": "arm64",
  "source": {
    "kind": "bundled",
    "path": "artifacts/demo-service-darwin-arm64"
  },
  "sha256": "<64 lower-case hex characters>",
  "size": 123456
}
```

- `(os, arch)` MUST be unique within a service.
- `source.kind` is `bundled` with a safe relative path or `https` with an HTTPS
  URL. Redirects must remain HTTPS and are bounded. Other schemes are invalid.
- `sha256` is mandatory for every executable artifact.
- `size` is mandatory, positive, and no greater than the installer limit. The
  streamed byte count and digest must exactly match before executable mode.
- No build/install script field exists.

### Operation

```json
{
  "id": "greeting.create",
  "input_schema": {
    "type": "object",
    "properties": {
      "name": { "type": "string", "minLength": 1, "maxLength": 80 }
    },
    "required": ["name"],
    "additionalProperties": false
  },
  "output_schema": {
    "type": "object",
    "properties": {
      "message": { "type": "string", "maxLength": 160 }
    },
    "required": ["message"],
    "additionalProperties": false
  },
  "max_output_bytes": 4096,
  "timeout_class": "fast",
  "policy": "read_only",
  "scopes": []
}
```

- operation IDs are opaque to browser callers. They are not commands, paths,
  MCP tool names, or URLs.
- `timeout_class` is `fast`, `normal`, or `long`, with fixed host maximums of
  3, 15, and 60 seconds respectively.
- `policy` is `read_only`, `reversible`, or `confirmation_required`.
- `scopes` contains only host-known symbolic scope IDs. Raw paths, hostnames,
  ports, URLs, or environment keys are invalid.
- input/output schemas use the closed v1 JSON Schema subset below.
- `max_output_bytes` is 1–262144.
- `host_context` is optional; see the next section.

### The project's stage (`project_stage_v1`)

An operation MAY declare `"host_context": ["project_stage"]`. The host then adds
one name, `project_stage`, to the context of that operation's calls: the stage
the owner gave the workspace's own project in its Base, as one of `idea`,
`writing`, `recording`, `editing`, `mixing` or `mastering`.

- `project_stage` is the only name there is. A manifest that uses the key MUST
  require `project_stage_v1`; without it the manifest is refused with
  `host_feature_unsupported`.
- The operation MUST be named by a surface of a capability of its service, and
  MUST NOT be one of that service's `agent_operations`
  (`operation_policy_invalid`). The host therefore sends the stage with no call
  an assistant makes. A service SHOULD NOT keep it or repeat it in an answer to
  an agent operation.
- The name is absent, never empty, when there is nothing to tell: no stage is
  set, no Base lists the workspace, no record of that Base links to it, it is in
  the Trash, it is a resource workspace, two records of the Base disagree, or
  the library could not be read. None of these fails the operation. The host waits
  at most 750 ms for the stage, out of the operation's own time, and then calls
  without it.
- The Base is the one the workspace's own link names. A record that another Base
  kept from before the project moved is not read.
- The host reads the stage for each call and stores it nowhere, so the next call
  has what the owner set since. Nothing else of the record is sent: not its
  name, purpose, status, priority, next action or dates, and nothing of another
  project.
- Every other operation, and every plugin that does not ask, is sent the context
  it was always sent. Calls the host makes on its own (a runtime provider's, or
  one for no workspace) never carry the name. The browser can neither supply nor
  change it.
- An Ori without the feature refuses the whole release before anything is
  replaced, and keeps the installed one.

### Runtime provider

```json
{
  "id": "demo-runtime",
  "requirement_key": "demo_runtime",
  "operations": {
    "prerequisites": "runtime.prerequisites",
    "readiness": "runtime.readiness",
    "live_status": "runtime.live_status",
    "verify": "runtime.verify",
    "repair": "runtime.repair"
  },
  "scopes": ["plugin_data_write"]
}
```

Provider IDs and requirement keys are inert references in blueprint/workspace
records. Operation bindings and scopes are host-only installed-registry data.
Required roles must be `read_only` except `verify`/`repair`, whose confirmation
and mutation policy is explicitly declared by their operation. A provider
cannot mint grants or return raw scopes.

### Blueprint

```json
{
  "id": "demo-workspace",
  "version": 1,
  "manifest": "blueprints/demo-workspace/template.json",
  "skeleton": "blueprints/demo-workspace/project",
  "capabilities": ["demo-tools"]
}
```

All paths are safe relative plugin paths. At install time the host loads the
strict inert template descriptor, verifies every capability/provider/skill
reference belongs to the contribution or another already trusted generic host
component, inventories regular non-symlink skeleton files, and fingerprints
all bytes. Blueprint data cannot name a service command, artifact, operation
implementation, route, module, or raw scope/path.

### Sheet filler

An app plugin MAY declare `sheet_fill`, which replaced the project facts reader
below and needs the host feature `home_sheet_v1`; a manifest that uses the key
without requiring the feature is refused at install
(`host_feature_unsupported`). The field-level contract, the operation and its
bounds are in [home-sheet.md](home-sheet.md). The declaration check and the call
live in `internal/plugin/sheet_fill.go`; who may ask, which files and what is
kept in `internal/projectlibrary/sheet_*.go`.

### Project facts reader (retired)

`project_facts` named the operation an earlier Ori called to read project files.
A manifest that declares it is still checked as before and still loads (host
feature `project_facts_v1`, one `read_only` operation of a declared service with the
`long` timeout class, no scopes and at least 32768 output bytes, 1 to 8 formats), so
releases from before the sheet stay installed. Nothing calls the operation: such a
plugin counts as one to update. New releases declare `sheet_fill` above.
`ProjectFactsRef` and `validateProjectFacts` are in `internal/plugin/project_facts.go`.

## JSON Schema subset

V1 operation schemas allow only:

- keywords: `$schema`, `type`, `properties`, `required`,
  `additionalProperties`, `items`, `enum`, `const`, `minLength`, `maxLength`,
  `minimum`, `maximum`, `minItems`, `maxItems`, `description`;
- types: `object`, `array`, `string`, `integer`, `number`, `boolean`, `null`;
- a type may be one string or an array containing `null` plus one other type;
- object schemas MUST explicitly set `additionalProperties: false`;
- `required` entries MUST name declared properties and contain no duplicates;
- array schemas MUST declare one `items` schema and a bounded `maxItems`;
- string schemas MUST declare bounded `maxLength` no greater than 32768;
- recursive `$ref`, pattern/format evaluation, conditional schemas, external
  references, content encodings, defaults, and unknown keywords are invalid.

The host validates schema structure at install and values before/after service
calls. Service output is not trusted merely because the service is installed.

## Inert workspace projection

A plugin-backed installed capability may project:

```json
{
  "id": "demo-tools",
  "version": 1,
  "installed_at": "2026-08-24T12:00:00Z",
  "source": "plugin-blueprint",
  "owner": {
    "kind": "plugin",
    "plugin_id": "workspace-surface-demo",
    "plugin_version": "0.1.0"
  }
}
```

Allowed fields are the normalized identity/provenance/version/timestamp and
inert resource IDs already defined by the workspace model. The following names
are forbidden anywhere in the workspace projection, including unknown nested
objects: `command`, `args`, `env`, `path`, `asset`, `entry_asset`, `artifact`,
`sha256`, `route`, `url`, `endpoint`, `port`, `module`, `script`, `operation`,
`method`, `scope`, and `mcp_tool`.

The authoritative service/artifact/operation/asset mapping exists only in the
installed-plugin registry. A workspace projection with an unknown owner or
capability remains visible and unavailable; it never activates code.

## Public surface catalog

One item has this closed shape:

```json
{
  "key": "plugin:workspace-surface-demo:demo-tools:main",
  "plugin": {
    "id": "workspace-surface-demo",
    "version": "0.1.0",
    "generation": "7",
    "kind": "plugin"
  },
  "capability_id": "demo-tools",
  "surface_id": "main",
  "label": "Surface Demo",
  "description": "Open the harmless demo surface.",
  "icon": { "kind": "host", "value": "puzzle" },
  "placement": "map_modal",
  "modal": { "width": 720, "height": 560 },
  "status": {
    "state": "ready",
    "value": "Available",
    "description": "The demo service is ready.",
    "checked_at": "2026-08-24T12:00:00Z"
  },
  "available": true,
  "unavailable_code": "",
  "polling": { "map_seconds": 5, "open_seconds": 1 }
}
```

`plugin.kind` is the owner kind (`plugin`, `builtin` or `user`); `placement`
is `workspace_view` for the user's own dashboard and for plugin dashboards, and
`resource_catalog` for a catalog page's pop-up.

Catalog generation is a stale-session fence, not a command or secret. No asset
path, service identity/command, operation schema, platform artifact, endpoint,
raw scope, or workspace filesystem path is public.

## Browser bridge

### Envelope

Every message is a plain JSON-compatible object:

```json
{
  "protocol_version": 1,
  "bridge_id": "opaque-parent-local-id",
  "type": "ori.surface.operation.invoke",
  "request_id": "req-1",
  "payload": {}
}
```

Unknown fields/types/version, non-object data, transferables, over-limit values,
or wrong source/challenge are ignored or receive a bounded protocol error. The
server session credential is never in this envelope.

### Handshake

1. Parent creates a random bridge ID and 256-bit challenge after recording the
   exact frame `contentWindow`.
2. Parent → frame `ori.surface.challenge` payload:
   `{ "challenge": "<base64url>", "surface": {"plugin_id":"...","capability_id":"...","surface_id":"..."} }`.
3. Frame → parent `ori.surface.ready` echoes `challenge` and supplies
   `{ "sdk_version":"1.x", "supported_protocols":[1] }`.
4. Parent verifies source, bridge ID, exact challenge, and protocol, consumes the
   challenge, then sends `ori.surface.init` with bounded public catalog metadata
   and feature booleans. It does not send auth/session credentials, paths,
   endpoints, grants, or operation implementation metadata.
5. Requests before successful init fail with `bridge_not_ready` and are not
   forwarded.

### Frame request types

- `ori.surface.operation.invoke` — `{operation_id, input}`.
- `ori.surface.state.get` — `{key}`.
- `ori.surface.state.set` — `{key, schema_version, expected_revision, value}`.
- `ori.surface.state.delete` — `{key, expected_revision}`.
- `ori.surface.host.confirm` — `{confirmation_id}` only for a broker-projected
  pending confirmation; arbitrary effect/payload text is not accepted.
- `ori.surface.host.ask_ori` — retired. Refused with `ask_ori_retired` before
  any host request; its context is never read.
- `ori.surface.host.open_setup` — `{}`.
- `ori.surface.host.close` — `{}`.
- `ori.surface.status_changed` — `{}`; it asks the host to refresh the declared
  status operation and carries no claimed status.

### Parent response/event types

- `ori.surface.response` — `{ok:true,result}` or
  `{ok:false,error:{code,message,confirmation_id?}}`, correlated by request ID.
- `ori.surface.host.visibility` — `{visible}`.
- `ori.surface.host.invalidated` — `{code,message}` followed by frame teardown.

The host owns the actual confirmation, Setup, and close flows. The SDK
exposes promises/events but does not reproduce authorization logic.

## Surface session

The authenticated open response contains a cryptographically random server
session credential for parent memory and a generic frame URL. Server records
bind:

- user ID;
- workspace ID;
- plugin ID/version/generation;
- capability and surface IDs;
- created, idle-expiry, and absolute-expiry times;
- invalidation state.

The parent additionally binds the record to the exact frame window and bridge
challenge. Session idle expiry is 15 minutes and absolute expiry is 8 hours for
the prototype; eligible status/operation traffic may refresh idle expiry but
never absolute expiry. Close, detach, generation change, disable, update,
uninstall, and relevant service restart invalidate immediately.

## Broker operation request

The parent sends an authenticated generic request equivalent to:

```json
{
  "session": "<parent-only-random-credential>",
  "operation_id": "greeting.create",
  "input": { "name": "Ori" },
  "confirmation_token": ""
}
```

The route determines user from Ori authentication and workspace/plugin/surface
from the session. No request field can override them. Agent calls use an
internal caller descriptor rather than a frame session but enter the same
operation policy after ownership/capability checks.

## Host-to-service protocol

The logical service protocol is carried over the selected MCP stdio session.
Each declared operation is an internal MCP tool binding; the host validates the
installed descriptor before calling it and does not expose the service as an
unrestricted agent MCP server.

### Initialize

Host request:

```json
{
  "protocol_version": 1,
  "request_id": "init-1",
  "type": "service.initialize",
  "payload": {
    "plugin_id": "workspace-surface-demo",
    "plugin_version": "0.1.0",
    "service_id": "demo-service"
  }
}
```

Service result MUST echo compatible identity/protocol and list no operations
outside the installed descriptor. The host descriptor remains authoritative if
lists disagree; mismatch fails startup.

### Operation call

```json
{
  "protocol_version": 1,
  "request_id": "call-1",
  "type": "service.operation.call",
  "payload": {
    "operation_id": "greeting.create",
    "context": {
      "workspace_id": "canonical-workspace-id",
      "workspace_root": "<host-only canonical path>",
      "project_entry": "<host-only canonical path or empty>",
      "plugin_data_root": "<host-only canonical path>",
      "scopes": [
        { "id": "plugin_data_write", "roots": ["<host-only canonical path>"] }
      ]
    },
    "input": { "name": "Ori" }
  }
}
```

Context is assembled only after ownership/grant/scope checks. An operation that
asked for it also gets [`project_stage`](#the-projects-stage-project_stage_v1)
when there is one. The service MUST not return the context to the browser. Each response is either:

```json
{
  "protocol_version": 1,
  "request_id": "call-1",
  "type": "service.operation.result",
  "payload": { "output": { "message": "Hello, Ori." } }
}
```

or a bounded typed failure:

```json
{
  "protocol_version": 1,
  "request_id": "call-1",
  "type": "service.operation.error",
  "payload": { "code": "domain_unavailable", "user_message": "The demo is unavailable." }
}
```

The host allowlists/maps error codes and re-sanitizes `user_message`. Unknown
fields/results, wrong IDs, over-limit output, raw stderr, and malformed frames
become generic `service_unavailable`/`output_invalid` responses.

## Confirmation token

A pending confirmation record binds:

```text
random token hash
user ID
workspace ID
plugin ID + generation
capability ID
surface ID or agent caller ID
operation ID
SHA-256(canonical JSON input)
created/expiry (maximum 2 minutes)
unused flag
```

The raw token is shown only to the authenticated parent/host flow, never to
plugin frame JavaScript or a model. Consumption occurs before service dispatch.
Retry, changed payload, cross-workspace/surface/user/operation, generation
change, cancellation, expiry, and client `confirmed` fields all fail before a
service call.

## Namespaced state wire result

Get returns:

```json
{
  "found": true,
  "schema_version": 1,
  "revision": "4",
  "value": null
}
```

Missing returns `{ "found": false, "revision": "0" }` with no `value` field.
Set/delete require the exact current revision (`"0"` for create). Conflicts
return `state_conflict`; quota failures return `state_quota_exceeded`. The frame
never provides plugin/workspace namespace IDs.

## Sanitized errors

All public errors have `{code,message}` plus an optional opaque confirmation ID.
Messages are host-owned except allowlisted, sanitized plugin status/help text.
Public errors MUST NOT include command, args, environment, artifact/asset/project
or state paths, endpoints/ports, local usernames, stack traces, stderr, panic
text, credentials, service request context, or raw schema diagnostics.

A plugin dashboard adds two fixed operation refusals: `data_group_not_declared`
(403, the page asked for a data group its manifest did not declare; nothing
is read) and `not_a_home` (409, a Home-only group on a workspace that is not a
Home). Only host runtimes produce a coded refusal; a plugin service cannot.

A dashboard's screen ask adds `screen_not_declared` (403, the page asked for a
screen its manifest did not declare; nothing is looked up),
`project_not_found` (409) and `list_not_started` (409). The surface host
answers `tab_not_open`,
`screen_busy` and `press_required` itself, without a broker request.

A dashboard's `outside.fetch` adds `host_not_declared` (403 when the page
declared no hosts, 409 otherwise), and 409 `blocked_address`,
`redirect_not_allowed`, `too_large`, `timed_out`, `rate_limited`,
`unsupported_content` and `network_error`. The surface host answers
`tab_not_open` itself, without a broker request.

The canonical generic provider absence is:

```json
{
  "code": "provider_unavailable",
  "title": "Capability provider unavailable",
  "message": "This workspace's capability provider is not available. Install or enable a compatible plugin, then check setup again.",
  "action": { "code": "review_plugins", "label": "Review plugins" }
}
```

## Compatibility failures

- Manifest protocol range excludes v1 → inspectable `protocol_incompatible`; no
  registration or service start.
- No exact OS/architecture artifact → inspectable `platform_unsupported`; no
  download/launch.
- Base/Ori name or version mismatch → install validation failure; no partial Ori
  contribution.
- Service handshake identity/protocol mismatch → `service_start_failed`; no
  operation.
- Unknown bridge/service message or field → `protocol_message_invalid`; no
  dispatch.
- Workspace owner/capability record cannot resolve current installed owner →
  inert `provider_unavailable`; no fallback to a similarly named plugin.
- New plugin generation invalidates old frame sessions and confirmations rather
  than negotiating in place.

## Canonical vectors

`internal/plugin/testdata/workspace-surface-v1/` contains:

- `valid-identities.json` — matching Claude, Codex, and Ori identity;
- `valid-contribution.json` — complete non-REAPER contribution;
- `valid-workspace-projection.json` — executable-free persisted projection;
- `valid-catalog.json` — sanitized public station descriptor;
- `valid-bridge-transcript.json` — challenge, init, operation, state,
  Setup, status-changed, and close envelopes;
- `valid-service-transcript.json` — initialize/call/result/error shapes;
- `invalid-vectors.json` — identity, protocol, platform, collision, unsafe path,
  schema, message, operation, payload, projection, and redaction failures.

Tests MUST consume these canonical bytes rather than independently rewriting
lookalike fixtures in Ori and `reaper-plugin`.
