# Plugin dashboards

A plugin can ship its own page — HTML, JavaScript and CSS — that appears as an
extra tab on a workspace, reads the workspace data it declared, and can ask Ori
to fetch from the outside services it declared, with an API key the user gave
Ori when a service asks for one. The plugin author decides what the page looks
like and shows; the user approves once what it reads, where it may fetch from
and which keys go where; Ori enforces those lists whatever the page's code
does. The page never sees a key.

> In Ori's interface this kind of workspace is called a **Base** ("Music Production Base"). Keys, routes, code and stored data still call it `home` (`assistant_program_homes`, `home_sheet_v1`), and so does this document where it names them.

A plugin that provides a Home can instead declare a **file tree**: columns
that Ori adds to the Files tab on that Home, drawn by Ori with no page and no
code of the plugin's own. See [A declared file tree](#a-declared-file-tree).
It can also declare both: see
[A page beside a file tree](#a-page-beside-a-file-tree).

This guide is for plugin authors. The wire contract is in
[Workspace Surface Protocol v1](architecture/plugin-workspace-surfaces-v1.md#dashboard-plugin_dashboard_v1);
the user's own dashboards, which share the same frame, are described in
[Custom Workspace Dashboard](features/custom-workspace-dashboard.md).

A copyable example lives in
[`examples/plugins/dashboard-demo`](../examples/plugins/dashboard-demo/README.md).

## What you get

- **One tab per plugin.** Labelled from your manifest, placed after Ori's own
  views (Overview or Details, Map, Files, Tickets) and after the user's own
  Dashboard. It never becomes the view a workspace opens on (only a
  [declared file tree](#a-declared-file-tree), which Ori draws, can be what
  its Home opens on). On a Home it can be the one way into Ori's own project
  list, in place of Ori's button
  (see [One way into the list](#one-way-into-the-list)). When a workspace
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
| `reads` | Data groups from the table below. Optional; a page may read nothing. `home.labels` and `home.fill` each need a host feature of their own. |
| `screens` | Optional: screens of Ori's own your page may ask Ori to show. Requires `plugin_dashboard_screens_v1` as well; `home.project_list` also requires `plugin_dashboard_list_screen_v1` and, on a Home your plugin declared, puts your tab in the place of Ori's own button for that list (see [Asking Ori to show its own screen](#asking-ori-to-show-its-own-screen)); `home.fill` also requires `plugin_dashboard_home_fill_v1` (see [Filling in a Base's projects](#filling-in-a-bases-projects)). |
| `service_id`, `operations` | Optional, together: your page may call these operations of this service (see [Calling your own operations](#calling-your-own-operations)). |
| `hosts` | Optional: up to 8 outside services your page may ask Ori to fetch from, each `{ "host": …, "reason": … }`. Requires `plugin_dashboard_hosts_v1` as well (see [Outside services](#outside-services)). |
| `keys` | Optional: up to 4 keys the user gives Ori for those services, each sent to one of your `hosts` in one header. Requires `plugin_dashboard_keys_v1` as well (see [Keys](#keys)). |

The manifest must require `plugin_dashboard_v1`. An Ori without it refuses the
whole manifest, the same way it refuses any host feature it does not have. A
plugin declares at most one `dashboard`, with at most one page in it, and may
not also declare a capability with the id `dashboard`.

## A declared file tree

A plugin that provides a Home can, instead of a page, declare that its Home's
Files tab shows a few columns of its own. Ori draws it with its own Files view:
the plugin ships no HTML or code for it, there is no frame, and nothing about
the person's folders is sent to the plugin.

```json
{
  "requires_host_features": ["independent_program_homes_v1", "home_sheet_v1", "plugin_dashboard_tree_v1"],
  "dashboard": {
    "file_tree": {
      "columns": [
        { "id": "last_saved", "label": "Last saved" },
        { "id": "tempo_bpm", "label": "Tempo" },
        { "id": "length_seconds", "label": "Length" },
        { "id": "track_count", "label": "Tracks" }
      ],
      "sort": { "column": "last_saved", "direction": "desc" }
    }
  }
}
```

| Field | Rules |
| --- | --- |
| `file_tree.columns` | 1–8 columns, in the order the tree shows them after Name. |
| `columns[].id` | `last_saved` (Ori's own: when the song's project file was last saved), or a column of your Home's `project_sheet` in the `details` group that Ori shows as a number: `tempo_bpm`, `length_seconds` or `track_count`. Every Home your manifest declares must declare it. |
| `columns[].label` | The column's heading: 1–32 characters of plain text. |
| `file_tree.sort` | Optional. `column` is one of your columns, `direction` is `asc` or `desc`. Without it the tree opens in name order. |

- **Require `plugin_dashboard_tree_v1`.** It does not need
  `plugin_dashboard_v1`, which gates a page, though requiring both is allowed.
  An Ori without the tree feature refuses the whole manifest, so its resolver
  steps down to your previous release.
- **A tree alone has nothing of a page.** No `label`, `entry_asset`, `reads`,
  `service_id`, `operations`, `hosts` or `keys`. A `label` and an
  `entry_asset` together make it
  [a page beside a file tree](#a-page-beside-a-file-tree), which has its own
  host feature; without that feature the manifest is refused with
  `host_feature_unsupported`. Page fields that make no page are refused
  (`contribution_invalid`). A manifest with a tree must declare a Home.
- **Refused columns.** A flag such as `tempo_varies` (Ori writes it inside
  Tempo, as "92, varies"), a list such as `track_names` or `markers`, a column
  your sheet does not declare, or one Ori keeps no value for is refused with
  `component_reference_unknown`.
- **Where it shows.** Only on a Home whose provider is your plugin, while your
  plugin is enabled and the Home is on the release that declares the tree.
  A Home still on an earlier release keeps the ordinary Files tab and is
  offered the upgrade. Nothing changes on any other workspace.
- **What it looks like.** The Files tab keeps its name, its place and
  everything it does. It gains a heading row, Name and then your columns, and
  the rows Files already marks as songs show their values, formatted as the
  Project shelf formats them ("92", "92, varies", "3:41", "14"). A value Ori
  does not know is an empty cell. The Home opens on that tab.
- **The song-details switch.** Sheet columns show only while the Home's owner
  has song details switched on. With it off the tree shows Name and Last saved,
  and Ori sends no tempo, length or track count to the page at all.
- **Turning it off.** Disabling or removing your plugin takes the columns off
  at once, in every open browser tab. The Files tab stays.
- **Install and updates.** The install prompt, your plugin's row on the
  Plugins page and the Home upgrade review say that it adds columns to the
  Files tab on its Home, with your headings, that the Home opens on that tab,
  and that Ori draws it, runs no code of yours in it and sends you nothing.
  The Home upgrade accepts a release that adds, changes or removes a tree.

A copyable example lives in
[`examples/plugins/file-tree-demo`](../examples/plugins/file-tree-demo/README.md).
Validate a copy of it the way install does:

```bash
go test ./internal/plugin -run TestFileTreeExamplePluginValidates
```

## A page beside a file tree

A plugin that provides a Home can declare both in its one `dashboard`: the
columns on the Home's Files tab, and a page of its own as one more tab.

```json
{
  "requires_host_features": [
    "independent_program_homes_v1",
    "home_sheet_v1",
    "plugin_dashboard_tree_v1",
    "plugin_dashboard_v1",
    "plugin_dashboard_page_and_tree_v1"
  ],
  "dashboard": {
    "label": "Songs",
    "entry_asset": "dashboard/index.html",
    "reads": ["home.projects", "home.sheet"],
    "file_tree": {
      "columns": [
        { "id": "last_saved", "label": "Last saved" },
        { "id": "tempo_bpm", "label": "Tempo" }
      ],
      "sort": { "column": "last_saved", "direction": "desc" }
    }
  }
}
```

- **Require all three features**: the tree's, the page's, and
  `plugin_dashboard_page_and_tree_v1` for the pair. The third is what lets an
  older Ori step down to your previous release. Such an Ori knows the first two
  and would refuse a page field beside a tree as an invalid manifest, which
  stops its resolver; it refuses a feature name it does not know before it
  reads anything else, and then tries your previous release. A manifest may
  require up to 16 features (8 on an Ori from before this one).
- **Each part follows its own rules, unchanged.** The page is checked as a
  page alone is (a `label` and an `entry_asset` are required as soon as any
  page field is set), and the tree as a tree alone is. `hosts` and `keys`
  still need their own features.
- **The two do not touch.** Ori still draws the tree, runs no code of yours in
  it and sends you nothing through it, and the Home still opens on Files. Your
  page is still one tab in the sandboxed frame, reads only the groups it
  declared, and never becomes the opening view. The page's tab shows where a
  page's tab always shows (see [Where the tab appears](#where-the-tab-appears));
  the tree shows only on your own Home.
- **Install and updates say both.** The install prompt and your plugin's row
  list the columns first and then the tab with everything it reads, each in
  the words it has alone. The Home upgrade review words each part by what the
  release does to it: a release that adds a tab beside columns the Home
  already had says it adds the tab, and says nothing of the columns.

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
script. (A copy from before Ori's screens could be asked for lacks one line
those asks need; see
[What counts as a press](#asking-ori-to-show-its-own-screen).) It gives you a
global `Ori`:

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
| `home.labels` | `home.labels.rows` | per project: id, name, its tags and the name of its group | Tags and groups — on a Home: the tags you gave each project and the name of the folder it is grouped under |
| `home.fill` | `home.fill.status` | how the filling stands: a state, counts and a fixed code (see [Filling in a Base's projects](#filling-in-a-bases-projects)) | Filling in — on a Home: how many projects are not filled in yet, whether they are being filled in now, and whether filling them in needs you first |

The six `workspace.*` operations are exactly the ones a user dashboard has;
their shapes are documented in
[Custom Workspace Dashboard](features/custom-workspace-dashboard.md#the-v1-operation-vocabulary).

### The Home groups

`home.projects.list`, `home.sheet.rows` and `home.labels.rows` answer only on a
Home; anywhere else they are refused with `not_a_home`. Each takes
`{ "limit": 1-50, "cursor": "…" }` and returns `initialized` and, when there is
more, `next_cursor`. The three list the same projects in the same order, so a
page can join them by `id`. Walk each list to its end with its own cursor
first: one call may return fewer rows than another asked for the same `limit`
(see [Limits](#limits)), so the pages do not line up row for row.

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

- **Tags and groups** are the owner's own words: the tags they gave each
  project (at most eight, in the Home's tags field) and the name of the one
  folder a confirmed reading groups it under. A project with neither still has
  a row, with `tags: []` and no `group`; a Home with no library yet has no
  rows (`initialized: false`). Only that one folder name is sent:
  never a path, the folders above or below it, or a workspace id. Tags leave
  the answer while the Home's package is turned off, as they leave Ori's own
  screens.

```json
{
  "rows": [{ "id": "…", "name": "First Song", "tags": ["demo", "live"], "group": "Albums" }],
  "initialized": true
}
```

Treat both as text to show, never as markup. Reading `home.labels` needs its
own host feature, `plugin_dashboard_home_labels_v1`, beside
`plugin_dashboard_v1`. An Ori from before it refuses the feature's name, so its
resolver steps down to your previous release; a manifest that reads the group
without requiring the feature is refused with `host_feature_unsupported`.

### Limits

- A workspace list returns at most 100 entries a call (default 25,
  `limit`/`offset`); a Home list at most 50 (default 25, `cursor`).
- Any text field is cut to 500 bytes. A response stays under 48 KiB: a page
  that would be larger comes back smaller with `has_more` set.
- Each read has a 3-second timeout.

## Asking Ori to show its own screen

A page shows; it does not change anything. When the person picks a project on
your page and wants to work on it (open it, set it up, move it, tag it), your
page asks Ori to show Ori's own screen for that project. Everything that
changes something happens there, with Ori's own buttons and reviews.

```json
{
  "requires_host_features": ["plugin_dashboard_v1", "plugin_dashboard_screens_v1"],
  "dashboard": {
    "label": "Songs",
    "entry_asset": "dashboard/index.html",
    "reads": ["home.projects"],
    "screens": ["home.project"]
  }
}
```

| Screen | Operation | Ori shows | The user sees |
| --- | --- | --- | --- |
| `home.project` | `home.project.show` | the Home's own list, opened at that project | A project — on a Home: Ori's own screen for the project you pick on the page |
| `home.project_list` | `home.project_list.show` | the Home's own list itself, where many projects are tagged, grouped and set up at once | The project list — on a Home: Ori's own list of its projects, when you ask for it on the page. On this plugin's own Home, the page's tab takes the place of Ori's own button for that list |
| `home.fill` | `home.fill.show` | Ori's own question about filling in the Home's projects, or what filling them in needs (see [Filling in a Base's projects](#filling-in-a-bases-projects)) | Filling in — on a Home: Ori's own question about filling in its projects, or what filling them in needs, when you ask for it on the page |

```js
button.addEventListener('click', async () => {
  try {
    await Ori.invoke('home.project.show', { id: project.id });
  } catch (error) {
    /* branch on error.code */
  }
});
manage.addEventListener('click', () => Ori.invoke('home.project_list.show', {}).catch(report));
```

For `home.project.show`, `id` is a project's `id` from `home.projects.list`, of
the Home the tab is open on. It is the only input. The answer is
`{ "id": "…" }`: that the project was found and Ori's screen was asked for.
`home.project_list.show` takes `{}` and answers `{}`: the Home has a list and
Ori's screen was asked for. `home.fill.show` takes `{}` and answers `{}` in the
same way. Either way your page learns nothing of what the
person does there. When they close Ori's screen, Ori tells your page it is in
view again (`Ori.onVisibility` with `true`): read your lists again then, since
they may have changed something.

Ori shows the screen only when all of these hold, and refuses otherwise:

| Refusal | When |
| --- | --- |
| `screen_not_declared` | Your manifest did not list the screen. Nothing is looked up. |
| `not_a_home` | The tab is open on a workspace that is not a Home. |
| `project_not_found` | `home.project.show`: the Home's list does not hold that id: forgotten since you read the list, from another Home, or not an id of Ori's. |
| `list_not_started` | `home.project_list.show`: the Home has no project list yet (`home.projects.list` answers `initialized: false`). |
| `nothing_to_fill` | `home.fill.show`: there is nothing to ask about filling in (`home.fill.status` answers `state: "none"`). |
| `tab_not_open` | Your tab is not the one on screen, or the browser tab is hidden. |
| `press_required` | The person did not just press something on your page: the browser's focus is not in your page, or there is no fresh press on it. Call it from a click or key handler, not on load, on a timer, or when Ori tells you the page is in view. A press somewhere else in Ori does not count. |
| `screen_busy` | The person pressed, but Ori is already showing a dialog. A page cannot move a screen the person is in. |

Ori checks them in that order, so a page that asks without a press is told
`press_required` whatever else Ori is showing.

**What counts as a press on your page.** The browser's focus must be in your
page, and the press must be fresh (browsers count one for about five seconds).
Whose press it was is the browser's word, not your page's:

- A browser that records presses per frame (Chrome, Edge and the other
  Chromium browsers) tells Ori with each message whether the person had just
  pressed something **in your page**. `ori-bridge.js` asks it to
  (`postMessage` with `includeUserActivation: true`). There a press on Ori's
  own page never counts for yours, and a page whose bridge does not send the
  record is refused, so keep the bridge file current.
- Other browsers record a press for the whole window. There Ori cannot tell a
  press in one of its own dialogs (the one that closes it, say) from a press on
  your page, so for about five seconds after such a press your page is told
  `press_required`. A person who closes Ori's screen and at once presses
  another project on your page meets it; the next press works.

Taking the focus for your page from a script does not help: it is the press
that is checked.

Ask once for each press. The browser keeps a press for those five seconds and
does not tell Ori whether it has been used, so Ori cannot refuse a second ask
made off the same press. A page that asks again as soon as Ori's screen closes
would open it again until the press is five seconds old, and no longer. Ori's
own screens show nothing of your page and tell it nothing, so there is nothing
to gain by it.

Declaring a screen needs its own host feature, `plugin_dashboard_screens_v1`,
beside `plugin_dashboard_v1`. An Ori from before it refuses the feature's name,
so its resolver steps down to your previous release; a manifest that declares a
screen without requiring the feature is refused with
`host_feature_unsupported`. An operation of your own may not be named
`home.project.show` or `home.project_list.show`.

### One way into the list

Ori's own list of a Home's projects has a button of Ori's beside "Team and
settings", named with the Home's words ("Songs 42"). A page that declares
`home.project_list` is a list of the same projects with its own way into
Ori's, so on a Home your plugin declared **Ori does not draw its button**: your
tab is the one entry, and the install prompt says so. The rules:

- It needs its own host feature, `plugin_dashboard_list_screen_v1`, beside
  `plugin_dashboard_screens_v1`. An Ori that has screens but not this one
  refuses the feature's name and steps down to your previous release.
- Only the Home's own plugin takes the button's place: the plugin that
  declared the Home. A plugin added to someone else's Home may declare the
  screen and ask for the list, and Ori's button stays.
- Ori's button is left out only while your tab is listed and available. Ori
  decides that as it draws the workspace page, so the button never shows and
  then leaves, and again each time it reads the workspace's tabs. With your
  plugin turned off or removed the button is back as soon as Ori's page hears
  of it (at once on this machine); for a page that became unavailable, at the
  next read of the tabs. "Available" is Ori's listing, not a test that your
  page loads: a page that is listed but fails to load leaves the Home with
  links and the Map's folder card as its ways into the list.
- Nothing else of Ori's changes. The list, its bulk tools and every review are
  Ori's own; links to the list and to one project, and the Map's folder card,
  still open it.
- Give the person a visible control for it. Without one, the only way to tag,
  group or set up many projects is gone from the Home's bar. Declare
  `home.project` as well, so a project on your page leads to its own screen.
- When your page's ask opens the list, the browser's focus leaves your page
  for your tab in Ori's bar (the More menu's button in a narrow window, and
  nowhere when neither is there), and it returns there, not into your page,
  when the list closes. The next ask needs a new press on your page.

## Filling in a Base's projects

**Contract frozen 2026-12-09 (page-asks-to-learn).** Only Ori's integration
owner changes this section, and a change is mirrored in the music package's own
checklist.

A Base fills in its sheet (tempo, length, track count and the like) only once
its owner has said yes, by asking the app plugin's assistant to read the
project files (see [the Home sheet](architecture/home-sheet.md)). A page that
draws the sheet can show what is still missing and lead the person to Ori's
own question. It does that with one read and one screen; it never grants,
reads or starts anything itself, and it never shows Ori's words.

```json
{
  "requires_host_features": [
    "plugin_dashboard_v1",
    "plugin_dashboard_screens_v1",
    "plugin_dashboard_home_fill_v1"
  ],
  "dashboard": {
    "label": "Songs",
    "entry_asset": "dashboard/index.html",
    "reads": ["home.projects", "home.sheet", "home.fill"],
    "screens": ["home.fill"]
  }
}
```

### The read: `home.fill.status`

Takes `{}`. Answers how the filling stands, in counts and fixed codes only:

```json
{ "state": "waiting", "rows": 7, "last": { "rows": 8, "filled": 6, "empty": 1, "unread": 1 } }
```

| Field | Meaning |
| --- | --- |
| `state` | `none`, `offer`, `waiting`, `running` or `needs_owner` (below). |
| `rows` | With `offer`, `waiting` and `needs_owner`: how many projects a fill would fill in now. With `running`: how many the running fill is for. Left out when 0. It is Ori's count, not bounded by how many projects your page lists. |
| `reason` | With `needs_owner` only: `no_model`, `no_assistant`, `assistant_missing`, `plugin_update` or `package_update`. |
| `last` | The newest fill that ran and ended (finished, stopped, or cancelled because the details were switched off), never while one runs: `filled` gave a value, `empty` was read and had nothing to fill in, `unread` was not read (too large, unreadable, failed, changed while read, or left when the fill stopped). `rows` = `filled` + `empty` + `unread`. Left out when there is none, and for a fill that ended before the Base's song details were last switched on (switching them off clears what it read). |

| `state` | When |
| --- | --- |
| `none` | Nothing to say: the Base has no project list yet, its song details are switched off, it is read-only, nothing installed fills it in, or nothing is waiting. These are one state on purpose. |
| `offer` | The owner was never asked, and `rows` projects would be filled in once they say yes. |
| `waiting` | The owner said yes and `rows` projects are not filled in yet. |
| `running` | A fill is running now. |
| `needs_owner` | A fill would need the owner first; `reason` says what kind of thing. |

- **What is not in it.** No project name, path, folder, value, agent or plugin
  name, model, time or request id, and nothing the owner typed. Ori's own
  screens say who fills in and what to do; a page says how many.
- **Where it comes from.** The same standing that Team and settings' line is
  drawn from, read when your page asks. A `needs_owner` reason goes away when
  the owner has acted on it.
- **It grants nothing and starts nothing.** Reading it never asks the owner,
  reads a file or starts a fill.
- **Following a fill.** Ori sends your page nothing while a fill runs. Read
  `home.fill.status` again every few seconds (3 is plenty) while `state` is
  `running` and your tab is in view, and stop while it is hidden. When the
  state leaves `running`, read `home.sheet.rows` again: the new values are
  there, with no reload.
- On a workspace that is not a Home it is refused with `not_a_home`.

### The screen: `home.fill.show`

Takes `{}`. Ori shows its own screen over your page:

- `offer`: Ori's question about reading the project files, in the words of the
  Base's song-details switch, with **Allow** and **Not now**. Allow records the
  owner's yes and starts one fill. Not now records nothing.
- every other state but `none`: Ori's own line about the filling and its one
  action (for example a fill to try again, or the assistant or model to add).
  While a fill runs it shows that and offers no second one.

It answers `{}`: that Ori showed it, never what the person chose. When the
person closes it, Ori tells your page it is in view again
(`Ori.onVisibility` with `true`); read `home.fill.status` then, and follow the
fill from there. The press rules of
[Asking Ori to show its own screen](#asking-ori-to-show-its-own-screen) apply
unchanged, with one more refusal: `nothing_to_fill` while the read answers
`none`. Ori's question opens with the keyboard focus on its words, not on
Allow, so the press that asked for it can never be the answer.

### The host feature

Reading `home.fill` or declaring the `home.fill` screen needs
`plugin_dashboard_home_fill_v1`, beside `plugin_dashboard_v1` (and, for the
screen, `plugin_dashboard_screens_v1`). One feature covers both. An Ori from
before it refuses the feature's name before it reads anything else, so its
resolver steps down to your previous release; a manifest that uses either
without requiring the feature is refused with `host_feature_unsupported`. An
operation of your own may not be named `home.fill.status` or `home.fill.show`.

### The music package (`music-project-management`)

- Plugin 0.10.0 → 0.11.0. `requires_host_features` gains
  `plugin_dashboard_home_fill_v1` at the end, 13 entries to 14.
  `dashboard.reads` gains `home.fill` (3 → 4) and `dashboard.screens` gains
  `home.fill` (2 → 3). The Home declaration, its schema and version (1), the
  file tree's columns and the Workspace Surface protocol (1) do not change.
  `ori-bridge.js` does not change.
- The Songs page draws Tempo, Length and Tracks empty with one line above them
  while the read says projects are waiting, a **Learn them** button that asks
  for the screen, a filling state that follows the read, and the result's
  counts afterwards.
- Releases: music 0.11.0 was tagged by its owner on 2026-12-09 (`v0.11.0` at
  `b925062ab9ff82f22abe47298c2e73f8f92d305b`), ahead of the Ori release that
  advertises the feature. That order is safe: an Ori without the feature,
  v0.0.140 included, refuses the feature's name and its resolver keeps 0.10.0,
  while a build with it already installs 0.11.0 as the newest release it can
  load. Ori's reviewed floor (`internal/reviewedintegration/entries.go`) then
  moved 0.10.0 → 0.11.0 with the published commit and the new feature in its
  list, in a separate Ori PR the owner approved, so a copy below 0.11.0 reads
  as out of date where Ori checks the floor and a first install with the
  release listing unreachable takes the published commit. The first Ori
  release after v0.0.140 is the first with the feature and the floor
  together.
- Candidate path: the package's `page-asks-to-learn` worktree, loaded with
  `scripts/music-home-demo.sh --source …` and
  `scripts/reaper-demo.sh serve --music-source …`.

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

`outside.fetch` takes `url`, `reuse_seconds` and, for a service that asks for
one, the `key` your manifest declared (see [Keys](#keys)). Nothing else.

A page that reads workspace data and contacts outside hosts can put what it
read into a URL. The install prompt says so plainly, next to your hosts.

### Keys

A service that asks for an API key gets it from Ori, never from your page. You
declare the key; the user enters it once, on one of Ori's own screens; Ori
keeps it in the user's vault and adds it to your page's requests for the one
host you named. Your page names the key and never sees it, nor the headers Ori
sent.

```json
{
  "requires_host_features": ["plugin_dashboard_v1", "plugin_dashboard_hosts_v1", "plugin_dashboard_keys_v1"],
  "dashboard": {
    "label": "Releases",
    "entry_asset": "dashboard/index.html",
    "hosts": [{ "host": "api.example.com", "reason": "streaming numbers for each song" }],
    "keys": [
      { "id": "example", "label": "Example API key", "host": "api.example.com", "header": "Authorization", "prefix": "Bearer " }
    ]
  }
}
```

```js
const stats = await Ori.invoke('outside.fetch', {
  url: 'https://api.example.com/v1/tracks?ids=' + ids,
  key: 'example',
  reuse_seconds: 300
});
```

| Field | Rules |
| --- | --- |
| `id` | The name your page passes as `key`: a lowercase letter, then up to 31 lowercase letters, digits, `-` or `_`. Each listed once. At most 4 keys. |
| `label` | 1–60 characters of plain text. The user sees it in the install prompt, on the Plugins page and wherever Ori asks for the key. |
| `host` | One of your declared `hosts`. The key is sent to that host and no other. |
| `header` | The request header the key goes in, such as `Authorization` or `X-Api-Key`. A header that changes where or how the request goes is refused: `Host`, `Cookie`, `Connection` and the other connection headers, `Proxy-*`, `Forwarded`, `X-Forwarded-*`, `Via`, `Range`, `If-*`, `Accept-Encoding`, `Origin`, `Referer`, `Sec-*`, and Ori's own `User-Agent` and `Accept`. |
| `prefix` | Optional fixed text before the key, at most 32 printable ASCII characters, such as `Bearer `. |

What Ori does with a key:

- **One host, every hop.** The key goes only to its own host. On a redirect
  Ori sets the headers again for each hop and adds the key only when that hop
  is the key's host, so a redirect to another of your hosts goes without it.
- **The page chooses nothing but the name.** The host, header and prefix come
  from the installed manifest. A key your manifest did not declare is
  refused with `key_not_declared`.
- **Not set yet: `key_missing`.** Ori answers before contacting anything and
  shows its own **Add key** banner above your page. When the user adds the
  key, Ori reloads your page in its frame so it loads its data; you do not
  need a sign-in screen.
- **Locked vault: `vault_locked`.** The key is kept but its vault is locked;
  Ori shows **Unlock** above your page and reloads it once unlocked.
- **A reused answer never outlives its key.** Ori checks the key before it
  reuses anything, keeps answers fetched with a key apart from answers fetched
  without one, and forgets them when the key is replaced or removed.
- **The user owns it.** The key is replaced or removed on the Plugins page,
  where each key is listed with the host it is sent to, and it is deleted
  when the plugin is uninstalled. A disabled plugin's key is kept but never
  sent. An update that moves a key to another host needs the key again.
- **Pasted text.** Ori trims the spaces and line break around a pasted key;
  a key with a line break or other control character inside is refused.

A host that echoes request headers back in its body would show the key to
your page. Declaring each key for one host is what limits that, and the
prompt says which host receives it; choose hosts that do not echo headers.

## Install, update and approval

- **Install.** The install prompt shows that the plugin adds a full-page tab,
  its label, each data group in plain words, under "Can ask Ori to show" each
  screen of Ori's own with "Ori draws that screen. The page changes nothing
  through it.", and, under "Contacts these
  outside services", each host with your reason. When the page also reads
  workspace data, it adds "This plugin can send what it reads to these
  services." Under "Asks for these keys" it lists each key and the host it is
  sent to. The plugin's row on the Plugins page keeps showing the same list
  afterwards, with whether each key is set. Both are built from your
  `dashboard` declaration, the same one Ori enforces.
- **Exactly what was reviewed.** The prompt identifies the candidate it
  describes; confirming installs that candidate or nothing. A source that
  changed between the preview and the confirm is refused with
  `plugin_changed_since_review`, and the user reviews it again.
- **Updates.** Your manifest and your page's files are part of the plugin's
  trusted fingerprint. A version that changes them — for example by adding a
  data group, a screen, a host or a key, or moving a key to another host — shows the
  whole list again before it installs, and until the user accepts it the
  installed version, with its old list, is what runs. Any change asks again,
  including one that only removes access. A plugin that provides a Home
  updates through the Home upgrade review, which lists the tab, every group,
  screen, host and key the same way. Once an update is accepted, a stored key the new
  version no longer declares for the same host is deleted.
- **Disable and uninstall** remove the tab and close any open page at once,
  including in other browser tabs. Uninstalling also deletes the plugin's keys
  from every vault, locked or not, and its request record, and says how many
  keys it deleted.

Because the page that runs is always the version the user approved, there is
no moment when a request waits for approval: `approval_required` is never
returned.

## What your page fetched

Ori records every outside request your page asks for at its one outbound
point, sent or refused: the time, the workspace, the host, the path without
the query string, the result (the HTTP status, or Ori's refusal code), the
size and whether a key was attached. It never records a key, a query string,
a response body or headers. The plugin's row on the Plugins page shows the
newest 200 under **Outside requests**.

- A **reused** answer is not listed: nothing was asked of the outside service.
- `tab_not_open` is not listed: the browser refuses it before the request
  reaches Ori.
- The record is kept per plugin, at most 400 entries on disk, and is deleted
  when the plugin is uninstalled.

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
| `not_a_home` | A Home group or a Home screen on a workspace that is not a Home. |
| `screen_not_declared`, `project_not_found`, `list_not_started`, `nothing_to_fill`, `screen_busy`, `press_required` | A screen of Ori's own was not shown (see [Asking Ori to show its own screen](#asking-ori-to-show-its-own-screen)). `tab_not_open` applies there too. |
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
| `key_missing` | The request names a key the user has not given Ori yet (or removed). Nothing was contacted; Ori shows **Add key** above your page. |
| `vault_locked` | The vault that keeps the key is locked. Nothing was contacted; Ori shows **Unlock** above your page. |
| `key_not_declared` | The request names a key your manifest did not declare. Nothing was contacted. |

Install-time refusals: `host_feature_unsupported` (the Ori is too old),
`contribution_invalid`, `asset_path_invalid`, `component_reference_unknown`,
`component_id_duplicate`, and `plugin_changed_since_review` on confirm.

## Trying the example

The example is two plugins, like the Music Project Management and REAPER
pair: `examples/plugins/dashboard-demo` holds the Home and its dashboard, and
`examples/plugins/dashboard-demo-projects` holds the project blueprint. A
package that provides a Home updates through the reviewed Home upgrade, which
accepts a content-only package — Homes and a dashboard, no services or MCP
servers, and no blueprint except one team of its own for its Base that runs
nothing (`home_project_teams_v1`, see
[independent-program-homes.md](architecture/independent-program-homes.md)
§3.6) — so put any other blueprint in a separate plugin.

1. Plugins page → Install a plugin → the path to
   `examples/plugins/dashboard-demo` → Preview → Confirm install → Enable.
   Do the same for `examples/plugins/dashboard-demo-projects`.
2. Create Workspace → **Demo Project** (twice). The first one offers to create
   the **Demo Home**; both projects are placed in it.
3. Open the Demo Home → **Releases**: the Home's projects and open tickets,
   the next public holidays from `date.nager.at`, **Ask for notes** shows
   `Refused: data_group_not_declared`, and **Ask an undeclared host** shows
   `Refused: host_not_declared`.
4. The **Sample team** comes from `reqres.in`, which asks for a key, so Ori
   shows **Add key** above the page. reqres.in publishes a free shared key for
   trying it out, `reqres-free-v1`; add it in Ori's dialog (which creates a
   vault if there is none) and the page reloads with the team. The Plugins
   page lists the key with its host, and **Outside requests** lists what the
   page fetched.

`scripts/plugin-dashboard-demo-seed.sh PORT SANDBOX` does steps 1–3 against an
isolated demo server through the same APIs, and
`node scripts/demo-plugin-dashboards-keys.mjs BASE_URL OUT_DIR SANDBOX` drives
the key journey in a browser.

Validate a copy of the example the way install does:

```bash
go test ./internal/plugin -run TestDashboardExamplePluginValidatesAndRegisters
```

## Not in this version

"Sign in with…" (OAuth) flows, a key placed in the URL instead of a header,
and sending data with `POST`, `PUT` or `DELETE` are not available: a key goes
in a header, and requests only read. Images from outside services (responses
are text or JSON only) and opening links are not available either. A page
cannot change a project, open its file or start a set-up itself: it asks Ori to
show Ori's own screen for the project, or Ori's own list for work on many, and
the person does those there. A page cannot replace that list or its reviews; it
can only stand in front of them.
