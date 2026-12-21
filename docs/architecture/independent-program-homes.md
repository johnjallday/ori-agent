# Independent Program Homes v1

Status: implemented; companion releases published; Ori stable promotion pending

This document defines the fresh-setup contract that separates a reusable
Assistant Program Home from the project integration that attaches project-local
teams to it. It is additive. Existing combined Assistant Program schema 1 and 2
declarations and stored records remain readable with their existing meaning.
Nothing in this contract transfers, converts, relinks, resets, or adopts an
existing Home.

> In Ori's interface this kind of workspace is called a **Base** ("Music Production Base"). Keys, routes, code and stored data still call it `home` (`assistant_program_homes`, `home_sheet_v1`), and so does this document where it names them.

## 1. Source evidence and scope

The contract was revalidated on 2026-09-22 against these exact published sources:

| Source | Evidence | Role in this change |
| --- | --- | --- |
| Ori | release branch `release/v0.0.115`, RC1 commit `3f9805ada6ba5dce8886c4a0f215a4e2949e6989` | Trusted declaration decoding, catalog, reviews, persistence, links, lifecycle, and permissions. |
| Music Project Management | release `v0.1.0`, commit `5f748d2de4457ac9dd02ea1ec31e34e1493744cf` | Independently installable Home declaration, Home roles/defaults, and one portable skill source. |
| REAPER Plugin | release `v0.8.0`, commit `3e3234bfae3465f909fe2aa5189f685a41c7a2ed` | Reaper Song project declaration, project roles, project connection, setup quest, capabilities, inputs, skeleton, and verified service artifact. |
| Reviewed REAPER floor | `v0.8.0` at `3e3234bfae3465f909fe2aa5189f685a41c7a2ed` | Published minimum release and immutable fallback source for the split contract. |

From 2026-09-30 the reviewed REAPER floor was `v0.9.0` at
`0a597684f3b181735c961bfb44ed5c2b80994814` (blueprint v10, one REAPER Assistant
project role, same project team schema/version 1); it moved to `v0.12.0`, the
first release with the project reader, then to `v0.12.1` (Ask Ori entry removed).
It moved to `v0.13.0` (private Recent Projects reader, Song blueprint 11),
then `v0.14.2` (waveform icon) and now `v0.15.0` at
`1318eb908e5a5be27ab10356919b79a39db916bd`. Studio blueprint 2 supports a
separately reviewed assignment of the Base's REAPER Assistant. It keeps sheet
fill, Song blueprint 12 and both teams' schema and version.
Music Project Management `v0.1.1` was a guidance-only update that existing
Homes could take through §6.1.

The design baseline, REAPER 0.7.0, used Reaper Song blueprint version 8 and one
combined Assistant Program schema-2 declaration. That block owns both the Music
Production Home and the Producer/Mix Engineer/Songwriter project team. Current
Ori Group Templates are consequently derived from project blueprints, and the
program key derives its plugin owner from the project source. Those assumptions
must change explicitly; moving JSON between files is not enough.

The implementation remains domain-neutral in Ori. Concrete music copy, role
prompts, skill names, attachment allowlists, and project-team declarations come
from the two trusted packages. Ori supplies strict schemas and host-owned
consequence boundaries.

### Non-goals

This contract does not add:

- Home ownership transfer, declaration migration, record copying, legacy
  relinking, prompt replacement, agent conversion, reset behavior, or name-based
  adoption;
- a dummy project, fake project skeleton, generic setup quest for a Home, or an
  executable music-management service;
- transitive dependency downloading, silent package installation, guessed
  source URLs, publication, registry pin changes, or installation into real user
  state;
- recursive discovery, watchers, new DAW adapters, or additional sample-library
  behavior; or
- child filesystem, tool, transcript, memory, runtime, live-control, or direct
  child-agent authority for a Home role.

## 2. Ownership model

The split has three declarations with one owner each:

1. **Program Home contribution** — authored at plugin-contribution level by
   `music-project-management`; it owns the Home identity, Home display copy,
   Home roles, stages, reflection/learning defaults, and the closed list of
   project attachments it accepts.
2. **Project team declaration** — authored inside the REAPER project blueprint;
   it owns project-local roles and an exact reference to the Home provider it
   can join.
3. **Placement declaration** — authored beside that project team in the REAPER
   blueprint; it retains Required/Recommended/None behavior, missing-Home
   behavior, and standalone transformation without redefining the Home.

The trusted Home identity is:

```text
(owner_user_id, home_provider_plugin_id, home_program_id)
```

For this feature it is:

```text
(current owner, music-project-management, music-producer-assistant)
```

Workspace name, folder slug, tags, parentage, installed skill name, project
provider, and the former REAPER-owned key are not identity. A legacy Home named
"Music Production Home" under `(owner, reaper-plugin,
music-producer-assistant)` remains a different Home and is never adopted.

A connected project retains two independent provenances:

- **Home provenance:** the exact enabled Home provider, its installed generation
  and component fingerprint, the normalized Home declaration version/digest,
  and the stable Home program key/workspace ID.
- **Project provenance:** the exact enabled project provider, blueprint and
  project-team versions/digests, immutable creation snapshot, project workspace
  ID, and stable Assistant Project Link ID.

A link is valid only while its persisted evidence remains internally consistent.
Here, installed generation means the content generation: it advances when the
trusted component fingerprint changes, including a packaged skill tree digest,
but remains stable across explicit disable/enable runtime epochs. Runtime epochs still invalidate live surface
sessions independently. Provider availability may later make actions
unavailable, but it does not erase that evidence or stored user data.

## 3. Contribution contract

### 3.1 Host feature gate

The new host feature is:

```text
independent_program_homes_v1
```

A contribution that declares `assistant_program_homes`, and a blueprint that
declares `assistant_project`, must list this feature in
`requires_host_features`. An older Ori build fails the contribution before
registration. Unknown fields still fail strict manifest/template decoding; the
feature flag is not permission to partially accept a declaration.

The feature is additive to Workspace Surface contribution schema 1. It does not
change Workspace Surface protocol 1 or service transport. A content-only Home
package may contain no capability, service, executable artifact, setup quest, or
project blueprint; a validated Home contribution counts as its one Ori
component.

Combined blueprint `assistant_program` schema 1 and 2 remain accepted under the
existing feature and retain their current owner/key semantics. A single
blueprint cannot declare both the combined form and the split
`assistant_project` form. No reader synthesizes one form from the other.

### 3.2 Independently authored Home declaration

`.ori-plugin/plugin.json` gains a bounded `assistant_program_homes` array. One
entry has this closed shape (music copy abbreviated):

```json
{
  "schema_version": 1,
  "version": 1,
  "id": "music-producer-assistant",
  "station_name": "Music Production Home",
  "station_description": "A Home for portfolio coordination and reviewed learning.",
  "default_primary_name": "Portfolio Manager",
  "hire_title": "Staff your music production Home",
  "hire_description": "Add Home roles separately from each project's team.",
  "disabled_message": "Music project management is unavailable; stored coordination data remains readable.",
  "suggestion_required_capabilities": [],
  "roles": [
    {
      "id": "portfolio_manager",
      "label": "Music Portfolio Manager",
      "description": "Coordinates the portfolio without inheriting project access.",
      "required": true,
      "primary": true,
      "role": "orchestrator",
      "system_prompt": "Trusted bounded Home-role instructions.",
      "skills": ["music-project-management"]
    },
    {
      "id": "sample_library_manager",
      "label": "Sample Library Manager",
      "description": "Optional role for the existing reviewed sample-library boundary.",
      "required": false,
      "capability_id": "sample-library",
      "role": "specialist",
      "system_prompt": "Trusted bounded optional-role instructions."
    }
  ],
  "stages": [],
  "reflection": {},
  "allowed_project_attachments": [
    {
      "provider_plugin_id": "reaper-plugin",
      "blueprint_id": "reaper-song",
      "project_team_id": "reaper-song-team",
      "project_team_schema_version": 1,
      "min_project_team_version": 1,
      "max_project_team_version": 1
    }
  ]
}
```

`roles` contains Home roles only; there is no `scope` field because the owning
component fixes the scope. It requires at least one required role and exactly one
required primary. Optional roles remain non-primary Home capability roles. The
Portfolio Manager binds `music-project-management`; Home-only management does
not require `reaper_live_control`. The optional Sample Library Manager preserves
the existing host-reviewed add-on boundary and does not itself install a
capability, connect a root, scan, analyze, or copy.

`stages`, `reflection`, suggestion behavior, portfolio behavior, bounded
learning, and disabled copy remain Home-owned. The declaration is inert data: it
cannot contain a path, URL, source, command, service, operation, route, runtime
adapter, setup action, permission, filesystem root, schedule below existing
bounds, or executable hook.

`allowed_project_attachments` is an authorization allowlist, not an install
request. It identifies the project provider, blueprint, project-team ID, exact
team schema, and an inclusive semantic declaration-version range. It does not
name a Git URL, marketplace source, mutable plugin version, workspace, Home,
folder, command, or grant. The installed project generation and fingerprints are
bound separately by Ori when resolving and snapshotting an attachment.

#### Optional `experience` section (schema 1)

An independent Home can declare a linked-folder invitation, Overview and
manager suggestions together. Require all three host features
`home_setup_intro_v1`, `home_overview_v1` and `home_manager_actions_v1`.
The surface schema, Home version and service protocol stay unchanged.
See [the Writing Base fixture](../../internal/plugin/testdata/writing-base/.ori-plugin/plugin.json)
for a complete example and [the Go contract](../../internal/projecttemplates/home_experience.go)
for limits and allowed identifiers.

- `artwork` supplies a package-relative `artwork/<name>.png`, lowercase
  SHA256 and accessible alternative text. Inspection checks containment,
  regular files, no symlinks, a maximum of 1 MiB, a full PNG decode and
  at most 1600 pixels per side. Only verified image bytes enter the setup
  preview. Neither page can execute provider code.
- `setup_intro` supplies a title, introduction and up to three benefits.
  Ori draws the actual comparison and all disclosures. The final press
  submits the existing plan digest and optional staffing choice. Receipt
  replay uses the same verified destination without repeating setup.
- `overview` orders the projects and team panels and supplies labels for
  existing field values. The owner's `GET /api/workspaces/{workspaceID}/assistant-program/experience`
  checks the Home pin, installation and artwork. A missing or disabled
  contribution leaves the ordinary workspace UI available. No cache,
  dashboard read or bridge message carries this private projection.
- `manager_actions` orders evidence and actions. Accepted open goals allow
  a recap. With no active records the manager can offer active selection.
  A recap, saved priority, saved next action or explicit active status
  can support planning. File dates order recently saved records only.
  Detail review uses the existing offer and dismissal. No grant follows
  from a suggestion. The owner can choose another project or plan manually.
  Only the native library field and session reviews can save changes.
  A timed plan uses the session goal, minutes and desired outcome. A recap
  changes the project's next action only by separate opt-in. A ticket still
  requires the existing reviewed handoff to an eligible linked team.

An existing Base adopts its first experience only through the reviewed
upgrade in §6.1. Replacing or removing an existing experience is outside
that upgrade. Distribution requires a released compatible Ori build.
Local package testing never changes the reviewed minimum.

#### Optional `home_profile` section (host feature `home_profile_v1`)

A Home declaration may add one closed, optional section that gives the Home a
profile card: the small record of where its owner works. The package declares
which rows the card has and what they are called; Ori stores, detects, renders
and injects the values (`internal/homeprofile`).

```json
"home_profile": {
  "schema_version": 1,
  "title": "Your studio",
  "intro": "What Ori knows about where you make music. Detected values are hints until you confirm them.",
  "fields": [
    { "id": "apps",      "kind": "apps",      "label": "DAWs on this Mac" },
    { "id": "main_app",  "kind": "main_app",  "label": "Main DAW" },
    { "id": "templates", "kind": "templates", "label": "Project templates" },
    { "id": "defaults",  "kind": "defaults",  "label": "New-song defaults" }
  ]
}
```

- `kind` is one of exactly four host-known kinds: `apps` (applications found
  on this computer), `main_app` (the one the owner mainly works in),
  `templates` (one application's listed templates) and `defaults` (what a new
  project starts from). Any other kind, a kind declared twice, more than four
  fields, no field, or an unknown key rejects the whole contribution. A package
  may omit a kind; the card then has no such row. Rows render in declared order.
- `title` (1 to 60 characters), `intro` (1 to 240) and each `label` (1 to 40)
  are one line of plain text. Like the rest of the declaration the section is
  inert: no path, URL, operation, route or command.
- A manifest whose Home declares the section must list `home_profile_v1` in
  `requires_host_features`. An Ori build without the feature rejects the
  package instead of registering it without the card.
- The section is part of the Home declaration's digest, so a Home's provider
  pin names one exact card. It is **not** copied into the durable
  `AssistantProgramDeclaration` a Home stores: readers take the card's words
  from the installed package the pin names
  (`plugin.PinnedHomeDeclaration`), the same way `allowed_project_attachments`
  is read. The stored record snapshots the title and row labels it was last
  written under (`declared_by`) so an agent's context block can use the
  package's words from the Home alone.
- The card uses the declared title and labels and the host tool table's
  application names (`internal/folderdigest/tables.go`).

**Music setup interview (`home_studio_questions_v1`).** The Music Project
Management package's `music-producer-assistant` may add `studio_questions`
inside `home_profile` with all four rows and both profile and interview
features required. See the [complete example](../../internal/plugin/testdata/studio-questions.json).
The six possible headings are `main_daw`, `other_daws`, `templates`, `resources`,
`workflow` and `goal`, followed by `review`. `template_picks` asks which
listed project templates the owner uses. These eight distinct lines are at most 120
characters each. `template_answers` labels the fixed `uses_templates`,
`wants_to_try_templates` and `scratch` answers with three distinct lines of up
to 60 characters. All copy is required, plain text and part of the Home pin.
No scripts, actions, permission prompts, default answers or new data access.
Ori still controls the choice IDs, order, detection, read review and saving.
Bases pinned to older compatible packages use built-in questions.

Overview offers setup before team staffing; Files keeps a shortcut until
confirmation. The interview runs without hiring or invoking a model. Only an
active workspace-local primary binding can name a Manager in this UI, not the
package's suggested name. The Manager's Music skill can guide an owner to the
interview and use confirmed preferences. It cannot inspect drafts, answer on
behalf of the owner, or grant access.

Only **Yes** offers a custom template folder. On a writable Base, the host
matches a completed DAW choice to its provider’s allowed resource blueprint
and an `owner_folders` category with `profile_row: templates`. `studio_folder`
in the owner view points to the attached Studio or its reviewed setup, never
to a filesystem path. Choosing a path is local to the picker. **Add and review**
registers it on this computer without reading the contents; canceling review
leaves it registered. **Approve and inspect** approves only that folder’s
reviewed source ID, not the other sources in the disclosure. This is the
Studio catalog’s own grant (including lookups by linked project assistants),
not profile listing consent or song learning. The interview refreshes from
published results and keeps only opaque picks and use notes. Removing the
folder in the catalog invalidates its picks. See [Studio catalog](reaper-studio.md).

A current preferred project template with an explicit use answers how the
owner starts. The host skips `workflow` in both directions and on resume.
Review still offers **Workflow and defaults**. A skipped answer is distinct
from **No preference**: confirmation leaves existing defaults untouched, and
changing to a start without a preferred template makes the question relevant
again. Template names never imply settings. The host rechecks the exact picks
before accepting a goal in place of workflow and again at confirmation.

Both DAW screens write one private `studio_draft.daws` answer. A saved main
DAW with `pending_others: true` resumes on the additional DAWs screen and
cannot be confirmed yet. Older combined answers are complete. Confirming
updates the original `main_app` and `apps`; changing the package never does.

The stored record is `AssistantProgramState.home_profile`
(`workspace.HomeProfile`): `apps`, `main_app`, `templates` (with its consent),
`defaults`, a `revision` that rises on every write, and bounded `request_id`
receipts. Every value says where it came from: `source: "detected"` is a hint
until `confirmed_at` is set; `source: "owner"` is the owner's instruction. The
state decoder is lenient, so an older build loads a Home that has a profile,
but it drops the key the next time it writes that Home. Every write comes from
the owner's card or from a setup card the owner pressed; no agent tool writes a
profile. Routes are in `docs/api/API_REFERENCE.md`, "Home Profile API".

A project plugin can report facts about its own application for that card
through one operation it names at the top level of its manifest, gated by the
same feature:

```json
"home_profile_facts": { "service_id": "reaper-service", "operation": "profile.read" }
```

The reference must name a declared service and one of its `read_only`
operations. Ori calls it through the service runtime as a machine-level call
(no workspace, project, data root or scope), with the operation's declared
timeout class, output byte limit and output schema, and then bounds every value
again. See `docs/reaper-integration.md`, "Templates on the Home profile".

#### Optional `project_card` section (host feature `project_card_words_v1`)

A Home declaration may add a second closed, optional section that gives the
Home's project card, its roster, the map tile facts and the status line their
words: what one project is called, what the roster is called, which stored
facts show with which units, and up to eight extra fields the host stores but
never interprets (`projecttemplates.ProjectCardDeclaration`, PRD #792).

```json
"project_card": {
  "schema_version": 1,
  "noun": "Song",
  "noun_plural": "Songs",
  "roster_title": "Songs and assistants",
  "facts": [
    { "kind": "track_count", "unit": "tracks", "unit_one": "track" },
    { "kind": "tempo", "unit": "BPM" },
    { "kind": "length" }
  ],
  "fields": [
    { "id": "key", "label": "Key", "kind": "text" },
    { "id": "references", "label": "Reference tracks", "kind": "list" }
  ]
}
```

- `schema_version` is exactly 1; `noun`, `noun_plural` and `roster_title` are
  required. Every text value follows the `home_profile` rule: one line of valid
  UTF-8, no `://`, no control character; `noun`, `noun_plural`, `unit`,
  `unit_one` and `label` 1 to 40 characters, `roster_title` 1 to 60.
- `facts` is optional. When present it has 1 to 3 entries, each `kind` one of
  `tempo`, `length` or `track_count` at most once, in card order. `tempo` and
  `track_count` require `unit`; `unit_one` is optional and replaces it for a
  value of exactly 1. `length` takes no unit (it prints as `m:ss` or
  `h:mm:ss`). An explicit empty list is refused: a package that wants the
  neutral facts omits the key. The ", varies" note after a changing tempo is
  host wording.
- `fields` is optional, 0 to 8 entries: `id` (declaration id pattern, unique),
  `label`, and `kind` `text` (one line), `list` (up to 16 lines) or `tags` (up
  to 8 short values that only the owner sets; at most one per card, and the
  manifest must require `project_card_tags_field_v1`; see `project-library.md`,
  "Song tags"). Values live in the library entry's `Fields.extra`
  (`project-library.md`).
- **Tag kinds (`project_card_tag_kinds_v1`, tags-by-kind).** The tags field
  may declare `tag_kinds`, the groups its words are offered in wherever the
  owner picks tags, each with starter words:

  ```json
  { "id": "tags", "label": "Tags", "kind": "tags",
    "tag_kinds": [
      { "id": "genre", "label": "Genre", "words": ["hiphop", "r&b", "pop"] },
      { "id": "type", "label": "Type", "words": ["beat", "song"] }
    ] }
  ```

  1 to 6 kinds in display order (an explicit empty list is refused); `id` the
  declaration id pattern, unique, never `other`; `label` one line of 1 to 24
  characters by the rule above, unique ignoring capitals, never `Other`;
  `words` 1 to 24 a kind, each already a stored tag (no leading `#`, no comma,
  single spaces, at most 32 characters: `projecttemplates.NormalizeTag`, the
  one rule every song write uses) and no word twice anywhere in the field,
  capitals and spaces aside. `tag_kinds` on a field that is not `tags` is
  refused, and so is a manifest that declares kinds without requiring
  `project_card_tag_kinds_v1` beside `project_card_tags_field_v1`. A refusal
  names the kind or word. An Ori without the feature reads the required
  features before the strict decode, so it reports the release as needing a
  newer host, naming the feature, and its resolver keeps the release it has.
  "Other" is Ori's own kind for every word in no declared kind; it is always
  last. Kinds are not part of the words snapshot below, so what agents and the
  lead read about the card does not change. A field without `tag_kinds` encodes
  and behaves exactly as before. Each Base keeps its own list of these words,
  which only the owner changes (`project-library.md`, "Tag kinds"). An upgrade
  may give an existing tags field kinds, or later append starter words to a
  kind or a kind after the others, and nothing else (§6.1, seventh class).
  The music package requires the feature from 0.13.0, as its sixteenth: a
  manifest may require at most 16 (`maxRequiredHostFeatures`), so the next one
  needs that bound raised first.
- An unknown key or any failed rule rejects the whole contribution. A manifest
  whose Home declares the section must list `project_card_words_v1` in
  `requires_host_features` (`internal/plugin/surface_descriptor.go`); an older
  build rejects the package rather than registering it without the words.
- Like `home_profile`, the section is part of the declaration digest and is not
  copied into the durable `AssistantProgramDeclaration`. Readers resolve it
  from the installed release the Home's pin names
  (`plugin.PinnedHomeDeclaration`, through `sessionhttp.projectCardWords`); a
  disabled package still answers. A Home whose pinned release has no section,
  whose package is not installed, or that has no pin gets the neutral words
  (`projectlibrary.NeutralWords`): "Project", "Projects", "Projects and
  assistants", no fields, and neutral facts in the host's fixed order as label
  and value ("Tracks 14 · Tempo 92 · 3:41"). Package facts read "14 tracks · 92
  BPM · 3:41".
- Agents never read the package. The Home stores a bounded snapshot,
  `AssistantProgramState.project_card_words` (`workspace.ProjectCardWords`:
  plugin ID and version, noun, plural, roster title, fact units, field IDs,
  labels and kinds). It is written at two moments only: when a Home is created
  under a declaration with the section (and only when the snapshot names the
  pinned plugin and version), and when a reviewed upgrade that adds the section
  commits (§6.1). It is never written on a read. The decoder is lenient: a
  snapshot that does not decode or fails its own limits reads as absent, and
  prompts, the closing step and the agent tools then use the neutral words
  (`projectlibrary.SnapshotWords`).

### 3.3 Separate project-team declaration

A project blueprint gains one optional closed `assistant_project` block:

```json
{
  "schema_version": 1,
  "version": 1,
  "id": "reaper-song-team",
  "home": {
    "provider_plugin_id": "music-project-management",
    "program_id": "music-producer-assistant",
    "home_schema_version": 1,
    "min_home_version": 1,
    "max_home_version": 1
  },
  "roles": [
    {
      "id": "producer",
      "label": "Producer",
      "description": "Coordinates only this song project.",
      "required": true,
      "primary": true,
      "role": "orchestrator",
      "system_prompt": "Trusted bounded project-role instructions.",
      "skills": ["reaper-session-setup", "reaper-project-tidy"]
    }
  ]
}
```

All roles are project-scoped by ownership of the block. V1 requires at least one
role, every role required, and exactly one primary. It cannot declare Home roles,
Home copy, Home skills, stages, reflection, portfolio defaults, attachment
allowlists, capabilities owned by another provider, or a fallback Home. REAPER
0.8.0 declared Producer, Mix Engineer, and Songwriter here; 0.9.0 declares one
REAPER Assistant, with its project-only prompt and REAPER skills.

The `home` reference is exact trusted intent, not proof that the companion is
installed. Therefore REAPER may be installed first. Plugin install validates the
reference's syntax, schema/version range, and internal consistency without
fetching or creating the Home provider. Grouped creation stays unavailable with
a closed companion-missing/incompatible reason until Ori resolves a matching
installed Home declaration.

### 3.4 Placement and standalone composition

Current `group_requirement` schema 1 continues to mean "the same trusted
blueprint owns the combined Assistant Program." Its interpretation is
unchanged.

Split blueprints use `group_requirement` schema 2. It preserves the existing
`policy`, `missing_home`, and `default_home_name` rules, but references the local
project-team declaration rather than claiming a Home declaration:

```json
{
  "schema_version": 2,
  "policy": "required",
  "assistant_project_id": "reaper-song-team",
  "missing_home": "offer_create",
  "default_home_name": "Music Production Home"
}
```

Ori derives the Home provider/program solely through the normalized
`assistant_project.home` reference. A browser cannot submit or override it.
`offer_create` means "offer reviewed create/reuse after the declared Home
provider is installed, enabled, and compatible." It never authorizes dependency
installation or a fallback declaration. When the provider is missing, the host
shows a reviewed host-owned install destination if one exists, otherwise safe
manual installation guidance with no guessed URL. See §5.1 for the reviewed
destination.

`standalone_composition` schema 1 keeps its current combined-v2 meaning. Split
blueprints use schema 2, whose `project_roles` must exactly cover the local
`assistant_project.roles`. Its transformation removes the project-team/Home
reference, grouped policy, project link, setup-quest ownership that depends on a
Home, and all Home behavior while retaining the REAPER project connection,
inputs, skeleton, runtime modes, capabilities, technical skills, setup, and
project-only ordinary agents. It never resolves or installs the music package
and never creates hidden program state.

### 3.5 Reciprocal authorization

A grouped attachment is accepted only when every condition holds:

1. The project blueprint is trusted, enabled, creation-ready, and carries a
   normalized split project-team declaration.
2. The referenced Home provider is independently installed, enabled, compatible,
   and contains exactly one matching normalized Home declaration.
3. The project reference accepts the Home schema/version.
4. The Home declaration contains an `allowed_project_attachments` entry matching
   the exact project provider, blueprint, project-team ID, schema, and version.
5. Both contributions require `independent_program_homes_v1`; their component
   fingerprints and declaration digests match the facts bound into review.
6. The current owner is authorized for both installed contributions and the
   target Home; the exact stable Home key resolves to zero or one compatible
   active Home.

Neither side's declaration alone grants attachment. A copied blueprint, a
same-named package, a user template claiming plugin IDs, a disabled/incompatible
provider, an unallowlisted project, a legacy Home, and a same-name Home all fail
closed. Project creation review binds both providers and is stale if either
generation, fingerprint, declaration digest/version, target Home, or owner state
changes.

### 3.6 A Base's own song team (`home_project_teams_v1`)

Settled on 2026-12-13, before code, for songs made in apps that have no plugin
of their own (`tasks/prd-plain-song-team.md`, PR 6a).

**The Base's own package may provide a team for that same Base.** The
reciprocal join (§3.5) resolves the project side and the Home side separately,
each against its own pinned evidence, and never asks that the two plugin IDs
differ (`plugin.IndependentProviderEvidenceAvailable`,
`server.resolveIndependentProgramHome`). When one package is both, every
condition of §3.5 still holds: both sides name the same installed package,
generation and fingerprint; role IDs stay unique across the Base and the team;
every role's skills ship in the package (a role with no skills passes). Nothing
is merged: the Base declaration and the team remain two declarations with two
digests, and a linked project still records Home provenance and project
provenance separately, which here name the same package. Two host rules refused
such a package before this change and keep refusing it without the feature: the
reviewed Home provider check (§5.1) and the reviewed Base upgrade (§6.1).

**The feature.** `home_project_teams_v1` means a Base's package may ship one
project team for that Base, and a host that advertises it picks each project's
team by its file type when a Base allows more than one. A package with a
blueprint whose `assistant_project.home` names a Base the same package declares
must require it. An older Ori does not know the name, refuses the release
(`host_feature_unsupported`) and its resolver steps down to the release before.
The same change raises the bound on required host features from 16 to 24
(`maxRequiredHostFeatures`; a reviewed floor's bound is the same number).

**What a song team declares** (any provider; what `compatibleProjectBlueprint`
reads):

1. `assistant_project` schema 1 whose `home` names the Base's provider and
   program and accepts its version, with no `workspace_kind`;
2. `group_requirement` schema 2, policy `required`, `assistant_project_id` set
   to the team's ID, so the manifest requires `template_group_requirements_v1`;
3. `project_connection` schema 1 supporting `existing_project`, whose
   `attach_existing.entry_extensions` (at most 8) are the file types the team
   opens;
4. and, on the Base's side, an `allowed_project_attachments` entry naming its
   provider, blueprint, team, schema and version range, with no
   `workspace_kind`.

**What a Base's own team may not declare.** A Base's package still contributes
nothing a project runs (§5.1), and its own team is held to that: no capability,
runtime requirements, setup wizard, setup quest, intake, inputs or standalone
composition; no `new_project` mode; not a resource; and `missing_home` is
`existing_only`, so the team is reached only from a Base that exists and never
offers to create one. A package declares at most one such team per Base it
declares. These rules are checked when the package is loaded
(`plugin.ResolvePluginBlueprints`), so a release that breaks one is refused
before install on every path.

**One team per song.** When more than one installed and allowed song team fits
a Base, each song gets the team whose entry file types include the project file
type of the format its listing gives (`Candidate.Format`, through the host
table). Two teams that declare that file type leave that one song
`provider_ambiguous`; other songs are not affected. A song no team takes stays
listed with today's words. With one team installed every answer is today's
([project-library.md](project-library.md)).

**Music Project Management 0.14.0** is the first package to use this. Its
`requires_host_features` appends `template_group_requirements_v1` and
`home_project_teams_v1`, in that order (18 in all). Its Base declaration keeps
schema 1 and version 1, and appends a third allowed attachment:
`music-project-management`, blueprint `plain-song`, team `plain-song-team`,
team schema 1, versions 1 to 1. Its one blueprint, `plain-song` version 1,
connects existing projects only (entry file types `.als`, `.flp`, `.logicx`,
`.ptx`), has one required primary role, `song-assistant` ("Song Assistant"),
with no skills, and a placeholder skeleton, which an existing-project connection
never copies. Like every plugin blueprint it is listed in the creation catalog,
where it needs an existing Base.

## 4. Strict validation and limits

V1 uses the existing conservative identifier grammar and text controls. All
objects are closed and all declarations reject unknown fields and trailing JSON.
Normalization is all-or-nothing.

| Item | Limit/rule |
| --- | --- |
| Home contributions per package | 8 |
| Allowed attachments per Home | 8, unique by provider/blueprint/team |
| Home or project roles | 1–8, stable IDs unique within the assembled program |
| Stages, prompts, rubric, reflection bounds | Existing Assistant Program limits |
| Schema versions | Exactly `1` for new Home/project blocks; exactly `2` for split group/standalone blocks |
| Definition versions and ranges | Positive integers; minimum not greater than maximum; current version must be in range |
| IDs | Lower-case stable ASCII, 1–64 bytes |
| Display text | Existing Assistant Program bounds; valid UTF-8; no NUL, control data, or protocol text where currently forbidden |
| Skill names | Canonical registry IDs, unique and bounded; availability checked separately from declaration validity |
| Provider/blueprint references | Canonical IDs only; no source location or mutable display-name lookup |

Across the resolved Home plus one project team, role IDs must also be unique.
Home/project primaries are checked separately. The host does not merge two Home
declarations, union two attachment allowlists, choose among duplicate matching
providers, or accept a partially valid role set.

The trust report and installed component fingerprint include normalized Home
contributions, project-team declarations through blueprint definition digests,
attachment allowlists, referenced provider/program/version ranges, and packaged
skill ownership. A change to any authorization-, prompt-, skill-, role-, or
behavior-bearing field requires a fresh trust/update review.

## 5. Minimal Music Project Management package

The companion package uses this minimal layout:

```text
.claude-plugin/plugin.json
.ori-plugin/plugin.json
README.md
.gitignore
skills/
  music-project-management/
    SKILL.md
scripts/
  validate-package.py
```

The initial root `SKILL.md` content is moved, not copied, to
`skills/music-project-management/SKILL.md`; that file is the single canonical
skill source. `README.md` links to it and explains both portable skill use and
Ori package installation. The package contains the one Home contribution, no
project blueprint or skeleton (from 0.14.0, one: its own plain song team, which
runs nothing, §3.6), no MCP server, no Workspace Surface service, no
binary/artifact, no runtime process, and no setup quest. Its validation script
uses repository-local, non-installing checks for manifest identity, strict
shape/versions, skill frontmatter/name, contained paths, cross-references, and
absence of fake project/runtime components.

Installing the package and creating/staffing its Home remain separate explicit
consequences:

1. plugin trust review and installation;
2. plugin enablement when needed;
3. Create Group → Blueprint → Details → Team → Review for the exact Home;
4. one reviewed role fill per selected Home role; and
5. model-backed execution readiness, reported independently from deterministic
   declaration/Home/binding readiness.

Metadata reads perform none of those consequences.

### 5.1 Reviewed Home providers

`internal/reviewedintegration/entries.go` holds a second, separate allowlist,
`builtInHomeProviders`, next to the project integrations. An entry names a
plugin that contributes exactly one Assistant Program Home and nothing a
project runs. It records the plugin ID, display name, repository, reviewed
floor and fallback commit, the Home program ID and schema, the surface
protocol, and the required host features. It has no blueprint, platform, or
install quest. A plugin can be reviewed as a project integration or as a Home
provider, never both.

When a split project blueprint's Home provider is missing and is on this list,
the blueprint's readiness card names it and offers **Install
&lt;display name&gt;…** as its primary action. That action uses the existing
in-wizard recovery endpoint. The blueprint only names the provider; the source
comes from the allowlist.

1. The preview resolves the provider's stable GitHub releases at or above the
   floor, newest first, using the same resolver as project integrations, with
   the fallback commit used when the lookup fails. It inspects each candidate
   and settles on the newest release this build can load. It discloses that
   release's trust report, exact `#sha=` source, and version.
2. A candidate is loadable only if it is exactly the resolved plugin, version,
   source, and format, and its surface protocol covers this build. It must
   declare every required host feature and contribute exactly one Home with the
   reviewed program ID and schema. It must contribute no service, capability,
   setup quest, MCP server, or unsupported component, and no blueprint except,
   with `home_project_teams_v1`, the Base's own team (§3.6; a resolved
   blueprint that joins this provider's own Base and installs no capability).
   A newer
   protocol or missing host feature steps down to an older release. Anything
   else refuses the install outright.
3. The confirmation must echo the disclosed version. If a newer release has
   become the answer since the preview, the confirmation is refused and nothing
   is installed.
4. Install and enable are then reported as separate steps.

An install recorded against an exact commit, or the official unpinned URL, of a
reviewed Home provider follows its published releases on the Plugins page,
just as a reviewed project integration does. A provider that is not on the list
keeps the manual guidance: install it from the Plugins page, then return.

**Earlier floors (tags-by-kind).** A provider may keep up to four floors it
moved past (`HomeProvider.EarlierFloors`, newest first): each a version below
the floor with its verified commit and the host features that release
requires, contained in the newer floor's. Only the reviewed Base upgrade offers
one, and only to a Base installed below the floor, checked against that floor's
own features (`HomeProvider.AtEarlierFloor`); first installs, the Plugins page's
update and its availability never do. It exists because a Base on an old
release may need the release between to move forward one review at a time
(§6.1, "One release at a time"). Rule for floor PRs: when the floor moves, the
floor it replaces joins `EarlierFloors` (at most four); the owner approved the
rule on 2026-12-12. For Music Project Management, the four
earlier floors are 0.16.1, 0.15.0, 0.12.0 and 0.11.0. These are not simply
the four latest releases. A Base on 0.10.0 needs the 0.11.0 Songs page change
and the 0.12.0 rename in separate reviews. Dropping 0.11.0 would block it.
Bases on 0.12.0 through 0.16.0 can move directly to 0.16.1. Neither 0.13.0
nor 0.14.0 is required as an intermediate target. When the floor moved to
0.17.0, 0.16.1 took 0.16.0's place: it has the same Base declaration and
features and adds only the package icon, so any Base that could step through
0.16.0 steps through 0.16.1.

The reviewed Music Project Management minimum is
[0.17.0](https://github.com/johnjallday/music-project-management/releases/tag/v0.17.0).
Its annotated tag `fc587fb76b9051b35a0bdf9fb70b0b6885ee7d3d` resolves to commit
`a705b198e60a038d356b271f4a9650813152fe58`, the fallback when Ori cannot
resolve the release listing. The [published archive](https://github.com/johnjallday/music-project-management/releases/download/v0.17.0/music-project-management_v0.17.0.tar.gz)
matched its [SHA-256 checksum](https://github.com/johnjallday/music-project-management/releases/download/v0.17.0/music-project-management_v0.17.0.tar.gz.sha256)
`cf515d677e711dc5858cf6a7c0a3d4cf8a2d2978c27442bb53e7784a429b03a2`.
Both manifests declare 0.17.0. The release commit's tree is the tree tested
with Ori's active songs Overview (`cf9e6da…`, all 22 files).

Music 0.17.0 changes only the Songs page: its words follow Ori's Overview
(details are "read", an Active filter, songs "on the Map"). Its Base
declaration, studio questions and 22 required features are 0.16.1's, so an
existing Base takes it as an ordinary package update, with no reviewed Base
update.

[Ori v0.0.145](https://github.com/johnjallday/ori-agent/releases/tag/v0.0.145)
is the first stable host with all 22 required features, unchanged since 0.16.0.
`home_studio_questions_v1` lets Music supply the eight studio setup prompts
and three template choices (§3.2). Its Portfolio Manager skill directs owners
to setup and uses confirmed preferences. Ori controls the interview and
permissions. The Base stays at schema and version 1. No new role, profile
row or permission is added.

Fresh reviewed installs select the newest compatible release at or above
0.17.0. A folder recommendation reports an older installed copy as needing
an update. An existing Base stays on its installed declaration until its
owner approves a reviewed Base update (§6.1). A Base on 0.15.0 can adopt
Music’s questions in one review. Drafts, confirmed answers and grants stay
unchanged. Earlier floors are available only to the reviewed Base upgrade
when a direct jump is incompatible.

Earlier floors:

- `0.16.1` at `0f598a2008c479bfe4b3ff92a51b8212121a8854` ([Music v0.16.1](https://github.com/johnjallday/music-project-management/releases/tag/v0.16.1), 2026-12-20) adds the album-and-note `icon.png`, separate from the studio illustration. Its published archive matched SHA-256 `676bcb2b238b671df56b95aa869ac1a3e07d2195d190bb515feb3c36759bd9b8`. Kept in `EarlierFloors` with 0.16.0's 22 features, in 0.16.0's place.

- `0.16.0` at `69f5dcf25015a4dd30f57062b5aaba6e89d9ded3` ([Music v0.16.0](https://github.com/johnjallday/music-project-management/releases/tag/v0.16.0), 2026-12-19) introduced studio setup questions and Portfolio Manager guidance. It has no plugin icon.

- `0.15.0` at `7890e9bfbd29c3cf685b1dd5e0dc89684c3f4c9a` ([Music v0.15.0](https://github.com/johnjallday/music-project-management/releases/tag/v0.15.0), 2026-12-16) adds guided setup, Overview and manager actions. It requires Ori v0.0.144 and 21 features, including `home_setup_intro_v1`, `home_overview_v1` and `home_manager_actions_v1`.

- `0.14.0` at `e7b68c200e04151a833f8cbcac675d1e3fffcbb9` ([Music v0.14.0](https://github.com/johnjallday/music-project-management/releases/tag/v0.14.0), 2026-12-14) adds the plain song team and a third allowed attachment (§3.6). It needs Ori v0.0.143 and all eighteen features, including `template_group_requirements_v1` and `home_project_teams_v1`. An existing Base takes the team through the reviewed Base upgrade (§6.1). That review places no songs and hires no assistant. A Base on 0.11.0 can first take 0.12.0 to separate the display wording change from the Files tree change.

- `0.13.0` at `01662b98f1710582f6fff837fdaca71309ba80e9` (`v0.13.0`, 2026-12-12): the card's **Tags** field has kinds, Genre, Type and Mood, with 19 starter words (§3.2, "Tag kinds"), which Ori offers by kind wherever the owner picks tags; each Base keeps its own list ([project-library.md](project-library.md), "Tag kinds"). Its file tree keeps Last saved only; Tempo, Length and Tracks stay on the Songs page. An existing Base takes the kinds only through the reviewed Base upgrade, which names them and keeps every song's tags (§6.1, "Seventh accepted class"). It required Ori `v0.0.142` (`project_card_tag_kinds_v1`).

- `0.12.0` at `50842eb34da8cd76c329edb2bac84975962d6834` (`v0.12.0`, 2026-12-12): the type is called **Music Production Base** where it said Music Production Home (its name and description, the hiring words, the unavailable message, the role descriptions and prompts, the skill and the Songs page); an existing Base moves to the words only through the reviewed Base upgrade (§6.1, "Reviewed display wording"). It required Ori `v0.0.142` (`home_display_words_v1`). Kept in `EarlierFloors` with its fifteen features.

- `0.11.0` at `b925062ab9ff82f22abe47298c2e73f8f92d305b` (`v0.11.0`, 2026-12-09): the **Songs** page draws Tempo, Length and Tracks empty while the Base's songs wait to be filled in, and **Learn them** asks Ori to show Ori's own question about reading the project files (see [Filling in a Base's projects](../plugin-dashboards.md#filling-in-a-bases-projects)). It required an Ori release after `v0.0.140` (`plugin_dashboard_home_fill_v1`). Kept in `EarlierFloors` with its fourteen features.
- `0.10.0` at `bd3d4362bcf356397c1df6aea601c5366a930863` (`v0.10.0`, 2026-12-08): the package's own **Songs** page, a tab on the Home beside the file tree (see [A page beside a file tree](../plugin-dashboards.md#a-page-beside-a-file-tree)). The page may ask Ori to show Ori's own song list, so Ori leaves its own Songs button off that Home's bar (see [One way into the list](../plugin-dashboards.md#one-way-into-the-list)). It required the first Ori release with `plugin_dashboard_list_screen_v1` (`v0.0.140`).
- `0.8.0` at `125e37c1755c923eb95938573ab7d1f682101280` (`v0.8.0`, 2026-12-03): the dashboard declared as a file tree on the Home's Files tab (columns Last saved, Tempo, Length and Tracks; see [A declared file tree](../plugin-dashboards.md#a-declared-file-tree)), so the Home opens on Files.
- `0.7.0` at `d1f1fafd090d9e3ae53c5c10fb63a996eb35ca2a` (`v0.7.0`, 2026-12-01): the Home's sheet ([home-sheet.md](home-sheet.md)) and the manager's judgement for a suggested reading.

- `0.6.0` at `2e98d840fe9c13debb55398b52703dcb543872de` (`v0.6.0`, 2026-11-30): Recent Projects guidance; a new Home is proposed as **Music Production**.
- `0.5.0` at `c420507da24c1fc007d794f3e8974231dd2c5d4a` (`v0.5.0`, 2026-11-08): project card words and fields.
- `0.3.0` at `2d5f01e6daa24c77327a84376d8feb75b965d575` (`v0.3.0`, 2026-10-18)
- `0.1.0` at `5f748d2de4457ac9dd02ea1ec31e34e1493744cf` (`v0.1.0`, 2026-09-22)

`0.4.0` and `0.9.0` were never floors. `0.9.0` (`v0.9.0`, 2026-12-04, the
card's Tags field) reached every build that could load it as the newest release
above the `0.8.0` floor; the floor then moved straight to `0.10.0`.

Music 0.17.0 has no platform binary. Its annotated tag
`fc587fb76b9051b35a0bdf9fb70b0b6885ee7d3d` points to the fallback commit
in §5.1. Running `git archive --format=tar.gz` with the prefix
`music-project-management-0.17.0/` at that commit reproduced all 880,924
bytes of the published archive. To load the fallback through Ori’s release check:

```bash
ORI_REVIEWED_HOME_PROVIDER_CANDIDATE=1 go test ./internal/reviewedintegration \
  -run TestReviewedHomeProviderPublishedRelease -count=1 -v
```

## 6. Fresh-setup persistence rule

New Homes snapshot the independent Home provider identity, declaration
schema/version/digest, installed generation/fingerprint, and reviewed Group
Template provenance. New linked projects separately snapshot their project
provider/blueprint/team evidence and exact resolved Home target. Stored data
survives provider disable/removal and remains readable with honest availability.

Old combined declarations and records keep their recorded project-provider key.
A new independent declaration with the same program ID or display name does not
match them. No startup, list, install, enable, catalog refresh, Group Template
read, project review, retry, reinstall, or lifecycle action rewrites that
ownership. The only exception is the owner-reviewed package upgrade in 6.1.

### 6.1 Reviewed Home package upgrade

Implemented in `internal/homeupgrade` (2026-09-30; routes in
`docs/api/API_REFERENCE.md`, "Home Package Upgrade API"). It supersedes the
earlier "invalidate old root grants" rule in `project-library.md` for this case:
the owner decided that approved library folders stay approved.

**Scope.** One owner operation moves every Home pinned to an installed Home
provider package, and every project linked to those Homes, from the installed
release to one exact newer release of the same package. The original
guidance-only path covers Home role `system_prompt` text and packaged
skill text. The explicitly reviewed additions in this document include
first adoption of the optional experience described in §3.2. For a
guidance-only change everything else in the Home declaration (ID, schema and version,
roles and their IDs, labels, scope, required/primary flags, capability, skill
names, stages, reflection, allowed project attachments) must be byte-identical,
and the release must still contribute nothing but that Home. Anything else is a
different Home and is refused.

**Second accepted class: additive Home profile.** The newer release may also add
a `home_profile` section (§3.2) to a Home declaration that has none, alone or
together with guidance changes (`projecttemplates.AcceptedHomeChange`). With the
added section set aside, the declaration must still pass the guidance-only
comparison. Outside the Home declarations the contribution must still be
byte-identical, with one exception that belongs to this class: the release may
start requiring `home_profile_v1`, and only when it actually adds a card.
The first `studio_questions` block may similarly arrive with its own required
feature. The review discloses `adds_studio_questions`; existing card words,
rows and stored profiles (including drafts) are preserved. Changing or
removing an existing block is not an addition. Any other change to an existing
profile section, the feature without a card, a `home_profile_facts` reference,
or any other
difference is still refused (`home_upgrade_not_guidance_only`). The plan records
`adds_home_profile` and the card's title per Home declaration, and the review
says "Adds a <title> card to this Home. Nothing is detected or read until you
open it." Its opening sentence then reads "It adds what is listed below. Nothing
else changes." (with "It changes Home guidance and" in front when a prompt
changes too) instead of "Only Home guidance changes." After the upgrade the Home
has no profile record: its card shows **Detect**, and templates stay "Not read"
until the owner reviews them on the Home. No setup-card consent exists for a
Home that was upgraded. The Home page announces a finished upgrade on the
document (`assistant-program:provider-upgraded`), and the profile card reads
again, so the new card appears without a reload.

A third class, additive resource attachment, is described in
`reaper-studio.md` §11.

**Fourth accepted class: additive project-card words.** The newer release may
add a `project_card` section (§3.2) to a Home declaration that has none, alone
or together with guidance changes, a profile card or an appended resource
attachment (`AcceptedHomeChange` sets the added section aside before the
guidance-only comparison). Outside the Home declarations the release may start
requiring `project_card_words_v1` only when it actually adds the section. A
section that is changed, reduced or removed between two releases is refused
(`home_upgrade_not_guidance_only`). The plan records `adds_project_card`,
`project_card_noun`, `project_card_noun_plural` and the words snapshot per Home
declaration; the review lists "Adds the package's words for the <plural, lower
case> card and roster. Nothing else changes." under `additions`. The rebind
step writes the Home's `project_card_words` snapshot together with the new
`HomeProvider` pin in the same fenced write, so prompts change with the pin.
Cards and the roster read the new words on their next load; the existing
`assistant-program:provider-upgraded` event makes the open Home page read again.

**Fifth accepted class: additive sheet.** The newer release may add a
`project_sheet` section ([home-sheet.md](home-sheet.md)) to a Home declaration
that has none, alone or together with guidance changes and the other additive
classes, and may start requiring `home_sheet_v1` only when it does. A section
that is changed, reduced or removed is refused
(`home_upgrade_not_guidance_only`). The section is not part of the Home's durable
declaration: it is read from the pinned installed package, so the rebind writes
nothing for it and a song saved before keeps every fact. The plan records
`adds_project_sheet` and the package's plural noun; the review says "Adds the
details of your <plural, lower case> that this Home's manager can ask an app's
plugin to fill in. This update reads nothing."

**Sixth accepted class: fields appended to the card (home-songs-style).** When
both releases declare a `project_card` and the newer card's first fields are the
installed card's fields exactly and in order (id, label and kind), the fields
after them are set aside before the comparison, alone or together with the
other classes; the rest of the card (schema, noun, plural, roster title, facts)
must stay byte-identical. A removed, renamed, reordered, inserted or re-kinded
field, or a changed noun or fact, is still refused. Any kind may be appended;
the release may start requiring `project_card_tags_field_v1` only when a tags
field arrives, appended here or inside a card the release adds (fourth class).
The plan records `adds_project_card_fields` (id, label, kind) with the newer
card's noun and its words snapshot, and the rebind writes that snapshot with
the pin, so the Manager's context and each song's agents see the new field.
The review lists, per field, "Adds the field “<label>” to each <noun, lower
case>. Nothing is set until you add some." for tags, or "It stays empty until
you fill it in." for another kind. Saved values are not touched.

**Seventh accepted class: tag kinds (tags-by-kind).** A tags field both
releases declare with the same id, label and kind may gain `tag_kinds` where it
had none; a later release may append starter words to the end of a kind, or
kinds after the others (`projecttemplates.AcceptedHomeChange`, which sets the
old kinds back on a copy so the rest of the card is still compared byte for
byte). Kinds inside an appended tags field or an added card count too. A
removed, renamed, reordered or inserted kind, a removed or inserted word, a word
moved to another kind, or kinds withdrawn are refused
(`home_upgrade_not_guidance_only`). The release may start requiring
`project_card_tag_kinds_v1` only when kinds arrive. The plan records
`tag_kinds` (field label, the card's noun, whether the field had none, the
labels of the kinds that arrive and how many starter words), and the review
says "Tags get kinds: Genre, Type, Mood, with 19 starter words. Every song keeps
its tags." Nothing is written for it: kinds are not in the words snapshot, so
the lead and each song's agents read what they did, every song keeps its tags
in their spelling and order, and each Base draws its list from the installed
release (`project-library.md`, "Tag kinds"). A starter word the owner removed
stays removed across releases.

**Eighth accepted class: the Base's own team (plain-song-team).** The newer
release may add exactly one blueprint, the package's own team for a Base it
declares (§3.6), when the installed release has none, and must then require
`home_project_teams_v1`; that feature and `template_group_requirements_v1` are
set aside only when the team arrives. The same Base declaration must append
exactly one song attachment, last, naming that blueprint and team
(`projecttemplates.AcceptedHomeChange` reports it in `AddedProjectAttachments`
and `homeupgrade` checks it against the added team). With the team and its
attachment set aside, the release must pass every comparison above. A second
blueprint, a blueprint for another Base or with a capability, an attachment
with no team or for another provider or blueprint, one not appended last, or a
wording release that also adds a team is refused
(`home_upgrade_not_guidance_only`). Blueprints the same in both releases are no
change, so a later guidance release keeps the team. The plan records
`adds_project_team` (the blueprint, its role labels and the apps of its file
types by the host table's names; a type the table does not know names no app),
and the review says "Adds a team for songs made in Ableton Live, FL Studio,
Logic Pro and Pro Tools, with a Song Assistant you can add later. Songs keep
the team they have, and nothing is put on the map until you press it." (FL
Studio and Pro Tools are named since the host table lists their songs,
fl-studio-pro-tools-songs; before, the team's `.flp` and `.ptx` named no app.) The rebind writes nothing for
it: songs already on the map keep their pins and teams, no agreement or
assistant is made, and an open put-on-the-map review goes stale as for any
provider change.

**One release at a time (tags-by-kind).** Some changes are refused together
(a wording change with a changed dashboard declaration, below), so a Base
offered two releases at once, such as the rename's 0.12.0 and tags-by-kind's
0.13.0 seen from 0.11.0, would have no single release it could take. The
upgrade therefore takes the **newest release newer than the installed one that
it accepts**: `homeupgrade.Plugins.Target` walks the candidates newest first
(the walk the Plugins page uses: a release this build cannot load is stepped
over, any other failed check stops it, at most `MaxCandidates` releases) and
offers each loadable one to the upgrade's own check. A Base below the floor is
also offered the floors its provider moved past (`EarlierFloors`, §5.1), each
checked against its own features. The Base then takes the newer release in its
own review. The update notice and the Plugins page still name the newest
release; the review names the one it moves to and adds "<newer> comes in its
own review after this one." Commit walks again, and landing on another release
than the review's is `home_upgrade_review_stale`; nothing is installed. A check
that fails while choosing is `home_upgrade_unavailable`, never a slide to an
older release.

**Additive creation default (`home_creation_name_v1`).** An independent Home
may add an optional `default_home_name`, a display name suggested by the reviewed
group creator for a *new* Home. If omitted, the suggestion is `station_name`, as
before. The field participates in the provider digest, not the durable program
declaration or lookup key. An upgrade may add it and its required host feature,
not replace/remove an existing default. The creation feature does not authorize a change to `station_name`. The review
names the suggestion; neither the review nor the rebind renames a workspace or
moves its children. Older hosts reject the new required feature before install;
the reviewed resolver stays on its newest compatible release.

**Reviewed display wording (`home_display_words_v1`).** A release requiring this
feature can change `station_name`, `station_description`, `hire_title`,
`hire_description`, `disabled_message` and the `description` of the same role.
The review shows each old and new value separately from prompt changes. This
changes the workspace **type**, never an existing workspace's name or folder.
Role IDs, labels, skills and permissions are not display-word changes. A
wording release may also update role prompts or dashboard asset text, but must
review a new creation default, resource, profile, sheet or changed dashboard
declaration in a separate release. For a wording change the recorded plan retains the exact old and new durable
declarations. The Base and each linked project must match the reviewed copy
for their pin; recovery does not reconstruct wording from a workspace name,
a newer release on disk, or a partly updated declaration. Older hosts can
continue to use a compatible release without the feature.

A Base's own description is copied from `station_description` when the Base is
created, and from then on it is the owner's. When a wording release changes
`station_description`, the review says for each Base whether its description
still equals the older type description (`PlanHome.Description` `replace`,
ignoring surrounding spaces) or was edited (`keep`). The rebind gives a
`replace` Base the newer description in the same write that moves its pin, and
only while it still equals the older one; an edited description is never
touched. An edit after the review changes the plan, so the commit refuses that
review and asks for a new one. This is the rule agent prompts follow.

**Review** (installs and rebinds nothing; it records the review, and like every
upgrade read it may first settle an operation a crash interrupted). It resolves
the newest release newer than the installed one that the upgrade accepts (see
"One release at a time" above): a reviewed release's pinned source, an earlier
floor's for a Base below the floor, or a local install's recorded source. It
inspects it without installing to learn its
version, trusted component fingerprint and Home declaration. It lists every
affected Home, each Home's linked projects, each Home role whose prompt changes,
and for each bound agent whether its prompt will be replaced (it still equals the
old role prompt exactly) or kept (the owner edited it). It states that approved
library folders stay approved and that pending library reviews and scans are
cancelled. It refuses when any affected Home belongs to another owner, any Home
or linked project is not pinned exactly to the installed evidence, the mirrors
disagree, a project role repair is claimed or needs reconciliation, or another
upgrade is active. The review token lasts ten minutes and binds a digest of the
whole plan.

**Commit** (separate owner confirmation):
1. *Claim.* One SQLite transaction re-derives the plan, requires the same digest,
   consumes the review and records a `claimed` operation (one active operation
   per package).
2. *Replace.* The existing plugin replacement path installs the target. The
   replacement guard allows exactly this replacement — installed evidence equal
   to the operation's "from", next version and fingerprint equal to its target —
   while the operation is `claimed`; every other replacement stays refused. The
   installed record read back afterwards must match the target; its evidence
   (including the new content generation) is recorded and the operation becomes
   `replaced`.
3. *Rebind.* Each Home, then each linked project, gets one fenced write. A record
   pinned to the old evidence is rewritten; one already pinned to the new
   evidence is left as is; anything else makes the operation
   `reconcile_required`. A Home gets the new `HomeProvider` (version,
   generation, fingerprint, declaration digest) and the new declaration, its
   `StateRevision` advances, and it records an upgrade receipt. Its Group
   Template record is creation history and is not rewritten. A linked project
   gets the new `HomeProvider` on its link and on its Group Requirement
   snapshot, and the new declaration copy in its template provenance. The
   snapshot's creation-time digests are left as they were: they record what was
   reviewed at creation, and replaying an old creation receipt after an upgrade
   is refused.
4. *Agents.* For each Home role whose prompt changed, the bound agent's
   workspace snapshot and global profile get the new prompt only while they
   still equal the old prompt; otherwise they are kept and the operation says so.
5. The operation becomes `succeeded`.

**Recovery.** At startup and whenever the upgrade is read, a `claimed`
operation whose installed package still matches "from" becomes `cancelled`
(nothing changed; review again); one whose installed package matches the target
continues from step 3; anything else becomes `reconcile_required`. A `replaced`
operation reruns steps 3–5, which are idempotent; a failed store or agent write
leaves it `replaced` for the next recovery. An operation a Commit in this process
is still driving is never recovered underneath it. `reconcile_required` is shown
to the owner with the operation ID and keeps holding the package's slot, so no
other upgrade or replacement of that package runs; records it did not move stay
read-only because they no longer match the installed release. Nothing chooses a
side automatically. Between steps 2 and 3 the Homes are briefly read-only; a
crash extends that until the next start.

**Revisions.** A moved Home's `StateRevision` advances, which cancels pending
library reviews and running scans bound to it. A linked project's link
`StateRevision` does not: approved library folders bind the exact link revision
and stay approved.

**Lost answers.** A commit runs to its end inside one request. A client that
loses the answer asks the outcome route with its review token (in the body,
never a URL). `Service.Attempt` runs recovery, then answers with the operation
that consumed exactly that review — at most one, since the operation's
`review_token` is unique and set in the claim transaction — or the review's own
state: `pending` (not committed; the commit may not have arrived, may still be
checking the release, or was refused before claiming), `expired` (never
committed, and now never can be) or `unknown`. Another review's operation, such
as an older success or another tab's commit, is never the answer, so a stale
newest operation cannot be mistaken for this request's result. The client never
replays a commit and never reconciles anything.

**Surfaces.** The Home page and the Plugins page open one review dialog
(`internal/web/static/js/modules/home-package-upgrade.js`) over two addresses of
the same service: the Home page through its own Home, the Plugins page by plugin
(`/api/plugins/{name}/home-upgrade…`, accepted only for an installed plugin that
backs one of the current owner's live Homes). Either way the review covers every
Home the package backs, never one chosen by the request.

- The Home page shows an upgrade card when the Plugins page's cached update
  check reports a newer release; `?upgrade=review` opens the review directly
  and commits nothing.
- On the Plugins page, Update's ordinary preview still answers `409
  home_upgrade_required` for a pinned package (as does a same-name install);
  the page opens the shared review in place instead of navigating, and does not
  use the refusal's `home_path`. A switch to the Workspace Directory plugin
  list's version (`from_list`) of a pinned package stays refused in place: the
  upgrade reviews the plugin's own target, never the list's source.
- The dialog reads the package's status first, so an operation that still holds
  the package is shown (in progress with Check again, or needing reconciliation
  with its ID and nothing to retry) instead of a second review. The review shows
  each changed role's current and new prompt, what the release adds, the
  affected Homes and projects, and each staffed agent's profile and Home-copy
  outcome. Confirm update commits only the reviewed token; success is only the
  operation's `succeeded` status; the dialog cannot be closed mid-commit, and
  asks before the page is left. The result names every Home now on the release,
  each linked to its page except the one already open. After a lost answer it
  checks the outcome for about fifteen seconds, then says the outcome is not
  known yet and offers Check again. A stale, cancelled or expired review offers
  Review again, which needs a new confirmation. Closing never cancels server
  work.
- Plugins refreshes the installed version, update badge and notice in place;
  the Home refreshes its card and announces `assistant-program:provider-upgraded`
  so dependent panels read again. A Plugins row for a plugin that backs Homes
  keeps an operation that holds the package visible whatever the update badge
  says, says when the status cannot be read, and otherwise names the Homes an
  Update moves together.

"Show me a folder" offers an older reviewed release it finds installed as an
update to the newest reviewed release when no live Home pins it, and returns the
same refusal when one does.

**Not covered.** A Home or linked project in the Trash keeps its old pin and
stays read-only if restored. Moving back to an older release is not offered. An
install whose Homes belong to more than one owner is refused.

## 7. Cross-provider seam map

The host resolves the split declarations at explicit boundaries rather than
assembling a synthetic combined blueprint:

| Seam | Home provider supplies | Project provider supplies | Host rule |
| --- | --- | --- | --- |
| Plugin catalog and trust | Normalized Home declaration and attachment allowlist | Blueprint with project team/reference and placement | Reads validate and disclose only; no workspace, role, grant, install, or link is created. |
| Group Templates | Home display, Home roles, declaration version/digest, provider generation/fingerprint | Nothing | Managed Home entries are projected directly from enabled Home components. A project blueprint is no longer required to make the Home entry visible. |
| Group requirement | Referenced declaration and exact stable key when available | Schema-2 policy and local project-team ID | Resolution follows `assistant_project.home`; the browser cannot choose another provider or program. |
| Template variants | Nothing mutable; the compatible Home is freshly resolved | Source pins, split declarations, and schema-2 standalone transformation | The definition digest includes `assistant_project`; a variant cannot override either provider identity or authorization evidence. |
| Creation snapshot | Home declaration identity/version/digest and installed provider generation/fingerprint | Existing immutable template snapshot plus project-team version/digest and project provider evidence | Review binds both providers and target Home; commit re-resolves all facts and fails stale before creation. |
| Project connection and link | Existing/new exact Home workspace under the Home key | Project workspace, connection/root/entry, and project-team declaration | Link registration is reciprocal and idempotent; Home and project provenance remain separate. |
| Roster and staffing | Home roles, prompts, skills, role bindings | Project roles, prompts, skills, role bindings | Role IDs are unique across the resolved pair, but state remains scope-owned. Project creation never restaffs the Home or another project. |
| Setup quests | No project quest; Home onboarding uses the Group creator | Existing project setup quest and integration modes | A missing Home companion produces host-owned install/navigation guidance only. Quest execution cannot fetch it or manufacture a fallback. |
| Portfolio and handoff | Portfolio state and reviewed handoff intent | Exact linked child and its local roster | Home reads bounded link/project summaries and may create one confirmed, non-running child-owned Ticket. Same-workspace delegation is unchanged; no child agent, prompt, transcript, memory, tools, runtime, filesystem, or live-control authority crosses the link. The Home Details roster reads only the child's entry-agent name through this same bounded link. |
| Sample library | Optional Home capability role and existing Home-owned roots/catalog state | Nothing | Existing reviewed root/scan/copy boundaries remain; declaring the optional role performs no sample operation. |
| Learning/reflection | Existing bounded receipts, approval policy, schedules and Home-role state | Project result summaries already admitted through exact links | Provider loss disables new execution, not stored evidence. No project-private context is exposed and no schedule is created or resumed by metadata reads. |

Availability is deliberately split. Declaration availability means the exact
installed and enabled provider component still matches its snapshot. Staffing
readiness means required role bindings and their exact declared skills resolve.
Execution readiness additionally requires a usable configured model. Project
integration/live readiness belongs to the project provider and does not gate
Home-only portfolio management. Stored snapshots, role bindings, portfolio
records, learning receipts and links remain readable when either provider is
unavailable.

Home roles may continue to delegate to roles in the same Home workspace through
the existing reviewed role boundary. The project link itself never grants direct
cross-workspace delegation. `Send to project` remains a host-owned Ticket write
with review, revalidation, idempotency and child ownership.

## 8. Skill installation and ownership

Plugin skill installation uses the shared personal skills directory today, while
runtime lookup gives repository and `.agents` sources precedence over that
personal directory. The safe bounded policy for this feature is:

1. Installation refuses if the destination exists without a valid Ori ownership
   receipt for the same plugin and skill. It never overwrites an independently
   installed same-name skill, a directory owned by another plugin, a symlink, or
   an edited former plugin copy.
2. A successful copy is published atomically with a receipt containing canonical
   plugin/skill identities and a digest of the copied tree. The reviewed source
   fingerprint is checked again after registration; a concurrent source change
   rolls the new components back instead of recording mismatched evidence. The
   receipt is data, not a precedence override.
3. Reinstall/update/removal first verifies the receipt and current tree digest.
   An edited copy is left in place and the operation refuses with recovery
   guidance. Update snapshots the exact verified installed bytes before removal;
   rollback restores only components actually removed and never re-reads mutable
   source bytes as the old generation. Removal atomically quarantines and
   re-verifies a destination before deletion. Rollback removes only a
   just-published, still-matching owned copy.
4. Removal deletes no per-agent skill state and never enables or disables a skill
   on an agent. Reinstall therefore cannot silently activate it.
5. The runtime manager must resolve the packaged personal copy for a declared
   role. If a repository or `.agents` source shadows the same canonical name,
   readiness reports a source conflict instead of silently executing that other
   source. General skill resolution precedence remains backward compatible.
6. The installed-plugin registry remains the restart inventory of claimed names;
   the destination receipt proves file ownership. Start Fresh may remove only a
   receipt-verified plugin copy for records written with the receipt schema.
   Schema-zero records retain the older conservative reset path, but ordinary
   update/uninstall never adopts an unreceipted destination. Existing reset
   refusal for duplicate claims and unexpected destinations remains in force and
   is tightened, not broadened, by receipts.

This policy does not introduce a dependency resolver, mutate portable source,
or co-own a directory. A user resolves a collision explicitly by renaming,
removing, or preserving the independent copy outside the reviewed operation.

## 9. Compatibility and installation matrix

| State | Catalog / setup result | Mutation rule |
| --- | --- | --- |
| Music only | Independent Home Group Template is available; Home can be created and staffed; no project or REAPER readiness is claimed. | Install, enable, Home create and each role fill remain separate confirmations. |
| REAPER first | Reaper Song remains installable; grouped creation names the missing Home and its provider. Standalone remains available under its declared path. | Music Project Management is a reviewed Home provider (§5.1), so the card offers a trust-reviewed install of its latest reviewed release. An unreviewed provider gets manual package-name guidance. Ori never guesses a URL or installs on its own. |
| Music first | Home is available before any project integration. Later REAPER setup resolves/reuses it by exact key. | No duplicate Home or manager is created. |
| Companion disabled or removed | Snapshots and data remain readable; actions needing that provider are unavailable with provider-specific status. | Re-enable/reinstall is explicit; no relink, schedule restart, or grant revival occurs from reads. |
| Companion incompatible or ambiguous | Grouped setup fails closed with version/conflict detail safe for display. | No fallback declaration, partial role merge, or arbitrary candidate selection. |
| Older Ori | `independent_program_homes_v1` is unknown, so either new contribution is rejected before registration. | No partial package install. |
| Old combined declaration | Existing schema-1/2 catalog, key, Home and project behavior remain unchanged. | No synthesis into split form and no rewrite. |
| Independent same-name skill | Plugin install/update refuses before overwrite; runtime shadowing is reported as not ready. | Independent files and agent state are untouched. |
| Legacy same-name Home | It remains under the legacy project-provider key and may still be listed by old readers. | New setup creates/reuses only the independent key; names never authorize adoption. |

Cancellation before trust, Home, staffing, project, connection, or handoff commit
has no consequence. Every review token binds normalized input and relevant
provider generations, fingerprints, declaration digests/versions, owner and
workspace revisions. A changed fact expires the review before the first write.
Where an existing multi-step operation cannot be atomic, durable idempotency
receipts distinguish completed consequences; retry performs only a missing step
and never rolls back a pre-existing Home, project, root, link, role or user edit.

Release ordering was host support first (`v0.0.115-rc.1`), then Music Project
Management `v0.1.0`, then REAPER `v0.8.0`, then this reviewed floor update based
on verified publication. Stable Ori promotion remains separately approved after
RC2 validation. Local candidate paths and hashes remain test evidence only and
are never production install guidance.

## 10. Contract review and implementation tests

A bounded identity/ownership review found these principal risks and decisions:

- **Identity confusion:** project-provider IDs, display names and program IDs
  alone could select a legacy/foreign Home. Decision: stable Home key plus exact
  normalized declarations and two-sided attachment authorization.
- **TOCTOU across providers:** either plugin or target Home can change after
  preview. Decision: bind and revalidate both generations, fingerprints,
  declaration digests/versions, owner and target revisions at commit and on
  execution paths.
- **Authority laundering:** a trusted project could claim a Home, or a Home could
  accept every project. Decision: exact reciprocal ranges and installed
  provenance are mandatory; neither declaration grants authority alone.
- **Skill clobber/removal:** the current shared-directory adapter overwrites and
  removes by name. Decision: receipt plus tree digest, atomic publication, and
  fail-closed collision/edit behavior from section 8.
- **Cross-workspace privilege:** joining a portfolio could be mistaken for child
  tools or agent delegation. Decision: retain exact links and bounded reviewed
  Ticket handoff only; no ambient child authority.
- **Read-caused consequences:** catalog refresh could create/adopt a Home or
  install a dependency. Decision: all catalog and availability resolution is
  pure; consequences remain separately reviewed commands.

Required fixture-level host tests are: strict accepted/rejected content-only
Home contributions; host-feature gating; duplicate declarations and attachment
entries; project reference/range validation; reciprocal mismatch and role-ID
collision; Group Template projection without a blueprint; same-name legacy Home;
both install orders; stale two-provider review; split roster ownership; schema-2
standalone transformation; provider disable/removal; portfolio and sample-library
boundaries; and skill collision/edit/update/removal/rollback/restart. Existing
combined schema-1/2, General group, template variant, project connection and reset
suites remain regression gates.

Companion brief for Music Project Management: implement exactly the minimal
layout in section 5, one Home declaration and one canonical packaged skill,
with no blueprint, service, setup quest, capability installation or runtime.
Companion brief for REAPER: replace only the combined declaration with the
project-team/reference and schema-2 placement/standalone blocks while preserving
blueprint inputs, skeleton, connection, modes, capabilities, technical skills and
project quest behavior. Both briefs require the feature gate and strict versions.

## 11. Candidate and published release evidence

The companion worktrees first produced these clean local candidates:

- Music Project Management 0.1.0: commit
  `8f4abd0b283fefe23653a2cf81deb800123c4bde`, tree
  `5745acc5d3f319c20b5055ac1a244c9646ecc93e`.
- REAPER Plugin 0.8.0 / Reaper Song v9: commit
  `68488b4d62978f22bfdff26c3554cebb6b4cf396`, tree
  `f03299c92dbecef5c305efb5af03023a86e766bc`.

Exact committed-tree acceptance passed for Music-only, Music-first, REAPER-first,
and REAPER-only standalone state. Combined runs created two linked projects under
one Music-owned Home/manager, confirmed separate persisted provider evidence, and
created one reviewed non-running child Ticket. Lifecycle runs disabled, removed,
and reinstalled each provider and then restarted Ori against the same sandbox;
identities, links, rosters, Ticket, typed inputs, and `.rpp` bytes remained without
duplication. Standalone retained no Home or Assistant Program link across restart.

Those local commits remain compatibility evidence rather than release identity.
They were squash-merged and published as Music Project Management `v0.1.0` at
`5f748d2de4457ac9dd02ea1ec31e34e1493744cf` and REAPER `v0.8.0` at
`3e3234bfae3465f909fe2aa5189f685a41c7a2ed`. The Music archive and checksum were
verified; the REAPER binary and checksum matched the manifest at 8,780,098 bytes
and SHA-256 `1f5ab0f061bddb739461ececc088900ec8f4cee47154ea631bb05ebfdfdad08e`,
and the executable reported `0.8.0`.

### Source-delivery and production follow-up matrix

| Source | Published identity | Compatibility identity | Remaining gate |
| --- | --- | --- | --- |
| Ori | `v0.0.115-rc.1` at `3f9805ada6ba5dce8886c4a0f215a4e2949e6989` | adds `independent_program_homes_v1`; Home/project contribution schema 1; preserves combined Assistant Program schema 1/2 | RC2 validation and explicit stable promotion |
| Music Project Management | `v0.1.0` at `5f748d2de4457ac9dd02ea1ec31e34e1493744cf` | package 0.1.0; Home schema/version 1; embedded Assistant Program schema 2; one canonical managed skill | reviewed Home provider floor 0.1.0 (§5.1); each install remains user-reviewed |
| REAPER Plugin | `v0.8.0` at `3e3234bfae3465f909fe2aa5189f685a41c7a2ed` | plugin/service 0.8.0; blueprint 9; project team schema/version 1; setup quest 3; `independent_program_homes_v1` | reviewed through the Ori 0.8.0 floor in RC2 |
| Reviewed integration registry/floor | 0.8.0 floor and immutable fallback commit | published REAPER tag/commit and verified release artifact | RC2 validation and stable promotion |

A non-empty model was not configured in local acceptance. Production installation,
model-backed execution, live REAPER, Web Remote, runner, and DAW checks remain
explicitly NOT RUN.
