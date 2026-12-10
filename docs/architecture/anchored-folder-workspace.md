# Anchored folder workspaces

Ori distinguishes where work lives from where its own state lives.

| Shape | Work folder | Ori state | Creation |
| --- | --- | --- | --- |
| Managed | Workspace Directory / slug | Same folder | Ordinary New Workspace, templates and groups |
| Anchored | An existing external folder | Workspace Directory / slug (the sidecar) | New Workspace → Use an existing folder; new reviewed File Janitor folder hires |
| Imported | An existing folder | Inside that folder | Advanced Import Folder |

These are derived shapes, not three workspace kinds. Groups remain managed.
Existing Downloads/Janitor workspaces are **not migrated**. Software-project,
song and portfolio setup profiles retain their existing behavior.

## Portable identity and local presentation

The canonical `workspace.json` stores one stable reference ID:

```json
{
  "shared_data": {
    "anchor_directory_reference_id": "folder-id",
    "primary_directory_id": "folder-id"
  },
  "directory_references": [
    { "id": "folder-id", "path": "/Users/example/Documents/Client" }
  ]
}
```

The anchor is also the primary directory. Its path exists only on the reference.
SharedData round-trips through the SQLite cache and disk reload without a schema
column. `shape` is computed as `anchored`, `imported` (the existing folder-import
marker), or `managed`; it is never a second persisted flag. Lightweight SQLite
lists read only the relevant shape markers, not all workspace SharedData.

Detail responses additionally project `anchor`, `sidecar_path`, `home_directory`
and the anchor reference's `missing` status. These describe this machine and are
not saved into portable state. `~` shortening is display-only and applies only
to the current user's exact home prefix. An unconfirmed Workspace Directory may
use staging; the UI reports the real sidecar location rather than inventing a
path under `~/Ori Workspaces`.

## What the sidecar contains

The ordinary slug is unchanged. `workspace.json`, agent state, notes, memory,
backlog and capability state stay in the sidecar. Creation does **not** scaffold
`files/` or `notes/`, link the sidecar as a work folder, or grant filesystem access
to it. Notes and Ori-owned uploads create their directories lazily. A later
`files/` directory is still Ori state, never an automatic agent filesystem root.

Files lists the external **Anchored folder** and any explicitly linked extra
references. The header separately names **Ori's notes and settings**.

## Explicit access, never inferred access

A normal anchored creation writes one enabled `filesystem` binding, alias
`anchor-folder`, over exactly the anchor. Its default side effect is `read` and
its allowlist is explicit:

- `list_directory`, `list_directory_with_sizes`, `directory_tree`
- `search_files`, `get_file_info`, `list_allowed_directories`
- `read_file`, `read_text_file`, `read_media_file`, `read_multiple_files`

No write, edit, create, move, delete or copy tool is included. Users can explicitly
add other bindings through Add Tool. Removing or disabling the default does not
restore access: runtime synthesis, frontend synthesis, Janitor's legacy access
pin and folder-rebase scaffolding all exclude anchored workspaces (a rebase of
an anchored workspace moves only what points inside its moved folder).

An anchored folder is writable to agents in exactly two cases, both given by
the person and never inferred (linked-folder-becomes-place):

- **A workspace that became a linked folder's place** keeps the access its
  link had. The link's directory reference became the anchor with its ID, so
  the grant keyed by that ID under `linked_folders` on the workspace's own
  `workspace-files` connection stays live. A read-only link stays read only.
  Becoming, a look, and the group, Home and tools steps never pin or narrow the
  lead's Toolbox (`keeps_toolbox`), and promotion to a group keeps the grant
  while it scopes the connection's own roots to `files/` and `notes/`.
- **A folder handed off to a workspace of its own** from a link agents could
  change, with **Let its agents change files in <folder>** ticked: the new
  workspace gets the same grant on its anchor's reference
  (`Workspace.GrantAnchorWrite`), on a `workspace-files` connection with no
  roots of its own, beside the creation's `anchor-folder` connection over the
  same folder.

Relinking the anchored folder and setting Filing up on it still end that
access (`NarrowLinkedFolders`), and their confirmations say so. Other links over
the folder, in this workspace or another, stay read only as for every anchored
folder.

For a new File Janitor hire, its metadata-only `downloads_janitor_root` grant
**replaces** the creation default in the same workspace update that records
capability ownership. The stable binding ID survives. The anchor reference is
shared, so uninstall cannot delete it. Janitor's existing four-tool allowlist,
forbidden-content/mutation policy, consent and filing destination are unchanged.
Its recorded reference remains excluded from generic `AdoptedFolders` advice.
An unrelated explicit user grant is not silently deleted or repointed.

A Filing **connection** ("Downloads sends to Documents") is explicit access of
the same kind: only the person turns it on, from the sender's Filing Settings;
grouping workspaces or folders being near each other never creates one. It is one
way, carries only the kinds the person ticked, and either workspace can turn it
off. It grants no MCP binding and no agent tool: each folder keeps only its own
Filing grant, and the Filing agent keeps its four read-only tools on its own
folder. Only the Filing service moves a file across, at the person's press, to
the receiver's top level, through the conditional mover that never replaces a
name. The connection records both folders' identities; pointing either workspace
at another folder, revoking access or removing Filing ends it.

Pinned Toolbox selections are intersected with the binding's current allowlist.
A recipe pinned before Janitor narrowed a grant cannot retain content-reading
operations afterward.

## Creation and ownership

The [API reference](../api/API_REFERENCE.md#anchored-workspaces) documents
`anchor_path` and the read-only chooser check. An anchor must be a real,
non-symlink directory outside the Workspace Directory; the one exception is a
folder inside `<root>/My Notes/Projects/` (or `<root>/Second Brain/Projects/`,
the older name), which holds the user's notes rather than a managed workspace. Existing `workspace.json`
and exact ownership conflicts are refused. The final check and sidecar write use
the project-attachment commit lock; failures roll back newly created resources
without touching the external folder.

Nested anchors are allowed. The chooser names the closest parent anchor's
workspace and offers Open it, without blocking creation or inheriting its access.

Reviewed inbox creation passes the server-held root, not a guessed browser path.
Accepted build drafts reuse that same reference. Existing/adopted workspaces and
assistant setup with no selected folder are not converted. Blueprint agents,
capabilities and tools still install; an explicit anchor skips the blueprint's
second managed project-folder skeleton.

## Created from a feed: Hire an agent for a folder

Home's Explore a folder (and, as the other entries move, every folder entry)
shows one card for every folder: **Hire an agent for <folder>**, one field
**What should it do?**, and **Hire & build** (`internal/folderagent`,
`POST /api/personal-assistant/folder-agent/start`). No request carries a path:
the server chooses the folder (dialog, known folder or a typed path's
selection token) and Start names only the server's short-lived choice token.

- **Creation.** Start creates an anchored workspace on the folder through the
  ordinary pipeline (`sessionhttp.CreateFolderAgentWorkspace`): the anchor is
  validated first, so a refusal (inside the Workspace Directory, a symlink, a
  folder already owned, a folder holding `workspace.json`) leaves no agent or
  workspace behind and is shown in its existing sentence. The workspace gets
  one agent chosen on the hire card: a new `<folder> Manager` (orchestrator,
  the chosen model) or one of the user's existing agents. The brief stays the
  look instruction, not the workspace goal, and a host-owned first ticket is
  opened: `Look around <folder>`.
- **The walk** (`internal/foldermap`) starts immediately in the server, with no
  model: breadth-first, metadata only (names, kinds, sizes, dates), never a
  symbolic link, the digest's skipped folders and hidden/cloud placeholders
  left out. A folder with a project marker directly inside is recorded and
  closed. There is no depth limit: one walk is bounded by 2,000 entries or
  20 seconds, a folder above 5,000 entries is recorded as large and never
  opened by any look, and the folders left unopened are recorded so a later
  look carries on from them. Every walk stamps the map (`foldermap.Map.Updated`);
  that stamp, carried with a report carried over, is the report's "Looked today
  at 14:05" / "Looked on 6 December" line. It is not the record's `updated_at`,
  which Keep, an answer or an edit moves.
- **The look a report offers** (`internal/folderagent/look_offer.go`). A report
  offers another look only where it has a job, under a name that says it; the
  view's `look_offer` (case, label, drawer line) is the one place that names
  it, and `look_further` is among the actions exactly when it is set. First
  match wins: a failed look offers **Try again** (primary); "It's something
  else" and the lead's question draw no button, their reply lines send the
  look; a lead that could not look itself (no model, model unavailable,
  interrupted), a report missing the agent's sentence because its turn ran out
  of time or reached its limit, or a report carried over from another look
  offers **Ask <Lead> to look**; folders left unopened offer **Look in these 3
  folders** (the report names every one) or **Look in 12 more folders**. Any
  other finished report offers no look. A large folder is not counted and is
  named on its own line, never under "Not opened yet". The request
  (`look-further`), the action key and its payload are the same whatever the
  button says. Nothing refreshes a finished report: a look never reads a
  folder it already opened again.
- **The record.** The folder map (relative paths only, at most 20,000 folders),
  the facts and the report live in one file in the workspace's own sidecar,
  `.ori/folder-agent-v1.json`. It never holds the anchor's absolute path;
  that stays in the directory reference. Trashing the workspace takes the
  record with the sidecar. The first ticket's result carries the facts line.
- **The agent's first look.** After the walk the agent may take one bounded
  turn (6 model calls, 12 tool calls, 8 `folder_look` calls, 90 seconds, a
  token budget `first_look_token_budget` can only lower). `folder_look` lists
  one folder the map already records, through this workspace's own anchor,
  at most 500 entries, never a client- or model-supplied path.
- **The pin.** While the first look runs, the agent's own Toolbox is pinned to
  the anchor binding's listing tools (`list_directory`,
  `list_directory_with_sizes`, `directory_tree`, `search_files`,
  `get_file_info`, `list_allowed_directories`). Set it up, or another look
  started from the report (any of its look buttons or replies), adds the
  content tools to the pin; a completed Set it up releases it. A finished
  report with no look to offer therefore has only Set it up for that. The
  binding itself never changes: the pin is what narrows.

### The same look for a linked folder

A folder linked to an ordinary workspace (not a group, Home, project inside a
Home or the Personal HQ) from one of the two doors gets the same walk, turn and
report, by the workspace's lead (`internal/folderagent/linked.go`,
`linked_place.go`). It never becomes the workspace's anchor.

- **What proves it may be looked at.** The door's link request carries
  `look: true`; the workspace handler honours it only for a write link made from
  a folder chosen in Ori (a picker selection token, Ori's own page), including a
  link it made read only, and only after the link is saved. A hook
  (`workspace.LinkedFolderLooks`) then creates the linked record, which holds the
  link id and the folder's physical identity (`directoryid.Witness`, read
  without following a symlink). That record is the proof. A link made with no
  lead (Home's **New workspace** form links its folder this way) gets its look
  when a hire gives the workspace its lead (below). Any other link starts
  nothing on its own; its Files row's **Look around**, its building on the Map
  and the Next action bar offer one press on Ori's own page (origin-guarded
  `POST …/links/{link}/look`).
- **The hire's look (hire-starts-look).** Filling a role from Ori's page
  (`PUT /api/workspaces/{id}/roles/{role}`) may carry `look: true`. It is
  honoured only behind the same origin check as Look around, and only when
  that fill gave the workspace a lead it did not have; the role is filled
  either way. The request names no folder: the folder agent takes the
  workspace's plain links in link order (never the anchor or a second link to
  it, a folder inside the workspace's own folder, or one Filing holds), skips
  any folder not found and any that already has a record of any kind, and
  starts each through `StartLinked`, marking the record `started_by: "hire"`.
  The same list is the workspace payload's `hire_look` (no lead yet: the empty
  state and the hire dialog name it) or `look_around` (a lead: the Map offers
  it). Other ways a lead arrives (a loose Add to Workspace, setup flows,
  blueprints, plugins, a restore from the Trash) start no look. The hire holds
  the lead's welcome only while it saves the role and creates the records, so
  the welcome says it is looking (or looked); a linked look never holds the
  welcome after that.
- **The record.** One file per linked folder beside the workspace's own:
  `.ori/folder-agent-links/<link id>.json`, the same schema with `link` and
  `link_witness`. It is addressed by `(workspace, link)` and served under
  `/api/personal-assistant/folder-agent/{workspaceID}/links/{linkID}` (list,
  report, keep, look-further, plan, set up, project holder, place, look). The
  workspace's own record, its welcome, Today's list and every premise, songs,
  goal, documents and organization path read the workspace's own record only.
- **The recheck.** Before the walk, before the turn, on each `folder_look` call
  and before any setup, the link must still be in the owner's workspace (not its
  anchor, not a second link to the anchored folder), the lead must still be the
  record's agent, and the folder's identity must equal the saved one. Otherwise
  nothing more is walked, and an existing report shows the unresolved policy
  line and offers nothing to set up.
- **Nothing workspace-wide.** The turn offers only `folder_look`, so no pin is
  needed and none is made: the lead's Toolbox is never narrowed or released. A
  linked look itself writes no memory entry, posts nothing to the Commander's
  conversation, completes no quest and adds no first ticket or songs offer.
- **Remembering what the folder is.** The report offers one step, **Remember
  what <folder> is** (`remember-folder`), ticked, when the lead's finished turn
  left a "What it is" sentence that passes the fed note's checks (three
  sentences at most, no path, Memory's line rules). Only **Set it up** with the
  step ticked saves it: one ordinary Memory fact, "What <folder> is: …", with
  provenance `linked_look/<link id>/<model>`. A second set-up of the same link
  replaces that entry and no other; the fed folder's "What this folder is"
  entry and an entry the person edited in the Memory station (provenance
  `user`) are untouched. A Memory write that fails marks that step failed and
  leaves the steps that ran. Unlinking leaves the entry. A place of its own
  excludes the step, as it excludes every step.
- **One at a time.** Linked looks in one workspace queue in the order they
  were started (a hire starts them in link order); the place in line is taken
  before the look's goroutine starts. A waiting one is reported as `waiting`
  (**Waiting to look**). Unlinking cancels
  the look, closes its ticket and deletes the record, so a running look cannot
  write it back. A restart closes an interrupted linked look and its ticket.
- **Steps.** The group and Home steps, and Home providers, are never offered or
  run for a linked folder (the catalog, the candidates, the plan check and the
  setup runner all refuse them). A folder of loose files is offered Filing only,
  whose button opens Filing's own review for that folder; its projects are
  listed with their own hire cards. A folder of many projects is offered a
  place, or its app's tools here, never both, and only while the owner's
  Personal HQ is active:
  - **Becoming** (linked-folder-becomes-place), when the folder is the
    workspace's only plain, non-internal link, the workspace is ordinary and
    unanchored, and the folder passes creation's `validateAnchorPath` where it
    stands: `POST …/links/{link}/become` makes the link's own directory
    reference the anchor (`anchor_directory_reference_id` and
    `primary_directory_id`), under `projectconnection.LockAttachCommit`, after
    rechecking the link's path and physical identity and the lead. This is the
    one way an existing workspace acquires an anchor; relink and every other
    path still refuse to change a workspace's shape. The reference keeps its
    ID, so its write grant (if any) stays live. The linked record becomes the
    workspace's own (`became_from`, `carried_over`, `keeps_toolbox`), with the
    look's map, facts, turn and words and Ori's default plan; no ticket, walk,
    turn or pin follows, and the premise is not asked (the linked report already
    said what the folder holds). No `anchor-folder` connection is added: two
    filesystem connections on one folder shadow each other's tool names. The
    optional rename uses Settings' rename and the agent rename (own
    default-named Manager only), and never undoes the commit.
  - **A place of its own** otherwise (and under Other ways): `POST
    …/links/{link}/place` opens the existing hire card from the host's path;
    only **Hire & build** creates the workspace. When the folder is still the
    one that was looked at, the new workspace's report is seeded from that look
    (`seeded_from`, `carried_over`): no walk, ticket or turn. Then the linking
    workspace's links over the folder are narrowed (`NarrowLinkedFolders`) and
    running file connections refreshed; the linked report becomes a receipt
    (`receipt.place`, `receipt.place_link`: `read_only`, or `writable` when it
    could not be narrowed). An earlier hand-off's receipt has no `place_link`
    and its link is not changed.

A workspace created with **Use an existing folder** starts its anchored first
look as soon as the creation finishes with a lead, with the pin **Look around**
uses. A folder reviewed for filename search keeps that review's saved identity
as its proof (`StartAssigned`). A folder typed or chosen in the create pane has
none, so its proof is made the same way as a linked folder's: the reviewed
create's confirmation on Ori's page, plus the anchor's physical identity
recorded right after creation (`StartCreatedAnchor`, record `assigned_link:
"created-anchor"`) and rechecked, with the lead, before every walk and any
setup. A request cannot name that proof: Look around's endpoint refuses it.

### Known catch-all folders and projects inside

Before the hire, the user's own **Desktop**, **Documents** and **Downloads** get
purpose-specific, editable defaults; the agent name stays `<folder> Manager`.
Recognition compares disk identity, including symlink aliases, never labels or
basenames. The chooser's chips and recognition share one host lookup: English
home names on macOS, Windows known-folder locations (including redirected ones),
and Linux XDG user-folder settings with English home fallback. An absent or
disabled known folder does not block another folder.

These three roots stay folders with their hired agents: the host never offers
or runs whole-root project tools, Home membership or group conversion, including
old pending reports or forged selections. A Filing step on a new hire is a
recommendation: **Set it up** does not install Filing, grant it access, or scan.
A recommendation-only plan neither widens nor releases the first-look toolbox.
An older guided Documents run that already released that exact toolbox may show
its completed recommendation as a read-only receipt; it cannot authorize Build
or a Documents review. Build is a separate offer: the original workspace owner,
manager, reference, access configuration and physical folder must still match.
A complete current look can supply a count and filenames. With no count, the
station can still be built; looking inside subfolders is not a prerequisite. On
**Build the station** the existing manager becomes Curator without another hire;
uninstall leaves that agent attached. The first scan reads metadata and creates
no `Filed/`. The filing method and File press come later. Documents retains its
existing stored backup-protection fact and navigation. An already accepted older
install or preparation receipt keeps its original meaning.

**Projects inside** lists up to three direct child folders, largest first, with
found-project counts and kinds, plus a remainder. **Set up <name>** opens a
separate normal hire card. The request carries only a saved walk index and report
key; stale, foreign, unrecorded, vanished or link-swapped children are refused.
Opening or cancelling creates nothing and never changes the original anchor.
The list is limited to what the bounded walk found; a look in the folders left
unopened stays an explicit press, offered only while some are left. A project
folder gone since the walk is refused ("That project folder is no longer here.
Nothing was created."): a look never lists an opened folder again, so none is
promised.

Saved waiting reports are projected from existing evidence without a scan,
model call or write-on-read; old confirmations must review the current plan.
Completed receipts and existing workspace/agent structures are not migrated.
Ordinary folders, including Music, retain their previous setup behavior. Moving
an ordinary-folder hire to a project holder (**Switch to**) is **not implemented**:
existing profile/sidecar rename primitives cannot guarantee an unchanged original
on every partial failure. No switch prompt or in-place reanchor is offered.

### Returning to HQ from Documents

The tab's guided attempt locates a receipt; it does not authorize a folder or Notes write. On a guided hire, the chooser binds the signed-in owner, active HQ and attempt to the new workspace record. A successful Documents walk records the physical root and marked-member identities with its map. No migration infers this information from a folder name, current anchor, project-holder row or assistant prose. Historical or unverifiable returns keep their ordinary workspace link.

The HQ action looks up that exact report and ranks individual walked projects by vacancy, newest direct-file modification and relative path. It probes metadata for at most 64 candidates and displays at most four, excluding links, unsafe labels, state/notebook trees and vaults. A detected vault has a separate, explicitly confirmed read-only Notes review. No receipt view walks Documents again or opens a source file. See [Notes publication](second-brain.md#documents-project-notes) for what a confirmed draft writes.

## Lifecycle and recovery

- Rename and group nesting move only the sidecar. Anchor IDs, paths and bindings
  do not rebase, and managed grants are never appended.
- A missing anchor shows **Folder not found** in the header and Files. Nothing
  is recreated or removed. Relink uses the existing folder picker/typed-path
  dialog and a validated anchor-specific update with an expected reference/path.
- Relink retains the default binding's ID, allowlist and enabled/removed state.
  Other user-authored grants keep their own roots. Generic directory PUT cannot
  bypass the anchor ownership check.
- A File Janitor-owned anchor relink uses its existing lifecycle: stop watching,
  invalidate pending approvals, retain history, update the same shared reference
  and scoped binding, and require a fresh monitoring decision. Changing only the
  capability's folder remains distinct from moving the workspace anchor.
- Trash, permanent deletion and restoration operate only on the sidecar, even
  when the anchor is unavailable. Confirmation explicitly says the external
  folder is not touched.
- No general workspace-level Reveal action exists. Project-entry Open Project
  actions are unrelated and unchanged. Native folder dialogs continue to honor
  `ORI_NO_DESKTOP_OPEN`; typed selection works without desktop launches.

## Backup boundary

Copying, syncing or backing up the sidecar covers **Ori's state only**. It does
not copy or protect the anchor's files. Back up that folder independently with
your chosen backup application; see [Backup & Recovery](../backup-and-recovery.md).
File Janitor filing is still not a backup.
