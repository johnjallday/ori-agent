# Template Group Requirements v1

Status: accepted contract; generic host creator implemented; coordinated REAPER 0.5.2 candidate acceptance pending

## Purpose

A project template may state whether a newly created project is standalone or
belongs in the exact Assistant Program Home derived from its trusted source.
Users may create source-linked template variants that change that placement
policy without editing installed plugin files.

This contract is domain-neutral. Ori does not special-case REAPER, `.rpp`
files, Music Production, or any concrete Assistant Program, role, capability,
or group name.

An ordinary workspace group and an Assistant Program Home are different:

- `ParentID` and the physical `sub-workspaces/` layout provide organization.
- Assistant Program membership requires the exact owner/program key, a stable
  project link, reciprocal Home membership, and (for policy-aware projects) a
  matching immutable template snapshot.
- Parentage grants no filesystem, runtime, agent, capability, portfolio, or
  sibling authority.

## Manifest declarations

### Group requirement

`template.json` may contain one optional, isolated `group_requirement` object.
Its maximum encoded size is 4 KiB. It is decoded with unknown-field and
trailing-data rejection and normalized all-or-nothing.

```json
{
  "group_requirement": {
    "schema_version": 1,
    "policy": "required",
    "assistant_program_id": "music-producer-assistant",
    "missing_home": "offer_create",
    "default_home_name": "Music Production Home"
  }
}
```

The v1 fields are:

| Field | Rule |
| --- | --- |
| `schema_version` | Required integer, exactly `1`. |
| `policy` | Required: `none`, `recommended`, or `required`. |
| `assistant_program_id` | Required for grouped policies; lower-case stable ID matching the effective Assistant Program. |
| `missing_home` | Required for grouped policies: `offer_create` or `existing_only`. |
| `default_home_name` | Required only for `offer_create`; display text, never identity. |

Omitted or JSON `null` means **legacy absence**, not None. Explicit None is a
durable reviewed declaration:

```json
{
  "group_requirement": {
    "schema_version": 1,
    "policy": "none"
  }
}
```

None forbids all target fields. Recommended and Required require a matching
Assistant Program and missing-Home policy. `offer_create` requires a name;
`existing_only` forbids one. IDs use the existing 64-byte lower-case stable-ID
grammar. Home display names are trimmed, valid UTF-8, 1–120 bytes, and reject
control characters, path separators, and protocol-like text.

V1 cannot declare an owner, plugin, workspace/Home ID, arbitrary target type,
path, route, URL, command, action, role, grant, permission, or executable hook.
The server derives all identity from authenticated and trusted state.

### Standalone composition

A program-bearing source that permits a Home-free variant declares the separate
`standalone_composition` schema. It does not reinterpret Assistant Program v2.

```json
{
  "standalone_composition": {
    "schema_version": 1,
    "project_roles": [
      {
        "role_id": "producer",
        "system_prompt": "You are the Producer for only this workspace and project."
      }
    ]
  }
}
```

The block is at most 64 KiB and strict at every level. It requires:

- a valid Assistant Program v2 and project connection;
- exactly one adaptation for every project-scoped role, with no Home/foreign or
  duplicate role IDs;
- a complete, plain-text prompt of at most 8 KiB for each project role;
- no ordinary source `agents` competing with transformed program roles;
- at least one constructible new/existing project connection mode; and
- when runtime requirements exist, at least one mode without live requirements.

An `assistant_program.roles[]` entry or `agents[]` roster entry may declare a
`type` key; it is accepted and ignored, because the agent type has been retired.

For standalone creation, the host removes the Assistant Program, Home roles,
stages, reflection/portfolio/learning behavior, project link, and pre-workspace
plugin/user quest. It converts project-scoped roles into ordinary workspace
agents using the standalone prompts. It retains project files/entry,
connection-mode tasks, project tools/skills, capability declarations, runtime
requirements, post-workspace setup, dashboard, and existing child-scoped
consent boundaries.

No empty or hidden Home, station state, roster, reflection schedule, portfolio,
or Assistant Project link is created and concealed.

### Composition matrix

| Declaration | Creator consequence |
| --- | --- |
| Legacy absence | Existing behavior; no v1 policy is inferred or snapshotted. |
| None | Fixed standalone composition; optional ordinary parent remains organizational only. |
| Recommended, no choice | `choice_required`; both consequences are disclosed and no mutation occurs. |
| Recommended, grouped | Exact source Home create/reuse and reciprocal link. |
| Recommended, standalone | Fixed standalone transformation; zero Home/program consequences. |
| Required | Fixed grouped consequence; there is no per-creation opt-out. A separate variant may select another policy. |

A valid standalone composition is required for explicit None or Recommended on
a program-bearing source. An ordinary template with no program or
pre-workspace quest is already standalone.

## Source-linked variants

Installed plugin blueprints remain read-only. Customize creates a user-owned,
manifest-only overlay in the ordinary template library; it never copies plugin
files, plugin ownership, a setup quest, or executable declarations.

```json
{
  "template_variant": {
    "schema_version": 1,
    "variant_id": "tv_0123456789abcdef01234567",
    "owner_user_id": "local",
    "source": {
      "plugin_id": "reaper-plugin",
      "plugin_version": "0.6.0",
      "blueprint_id": "reaper-song",
      "blueprint_version": 6,
      "definition_digest": "<64 lower-case hex characters>"
    },
    "overrides": {
      "name": "My Reaper Song",
      "description": "My preferred placement.",
      "icon": "🎚️",
      "group_requirement": {
        "schema_version": 1,
        "policy": "recommended",
        "assistant_program_id": "music-producer-assistant",
        "missing_home": "offer_create",
        "default_home_name": "Music Production Home"
      }
    }
  }
}
```

The serialized block is at most 16 KiB. The server creates immutable IDs
matching `tv_[a-f0-9]{24}`, resolves/writes the current owner, and copies source
identity only from one active trusted `ResolvedBlueprint`. Create/update
requests submit a catalog source and allowlisted overrides, never owner/source
objects.

The source definition digest is SHA-256 over a canonical normalized envelope:
exact plugin/blueprint identity, skeleton digest, and every behavior-bearing
source declaration used for creation. It excludes paths, diagnostics,
readiness, timestamps, and presentation-only server state.

Effective resolution must match plugin version, blueprint version, definition
digest, enablement, protocol, host features, platform, and trust. The host then
copies the in-memory source, removes plugin authoring/quest ownership, applies
only name/description/icon/group-policy overrides, and revalidates the whole
effective template. Source files remain the creation skeleton, but the variant
remains user-owned.

`variant_revision` is SHA-256 over the normalized persisted variant block.
Preview/save require immutable variant ID plus the current revision and run
inside the library mutation lock. Source or revision changes fail before an
atomic manifest rename and leave prior bytes untouched.

A source update never silently rebases v1. Missing/disabled/changed sources keep
the variant readable and deletable but unavailable for creation. Customize the
current source to make a new variant. Duplicating a ready variant issues new
folder and variant IDs while retaining its exact source pin. Import requires
explicit local rehosting and writes new server-owned identity; copied owner
claims are never trusted.

### Source and Home identity matrix

| Effective template | Authoring owner | Home-key source | Plugin authority on variant |
| --- | --- | --- | --- |
| Trusted plugin blueprint | Plugin contribution | `(current user, plugin_id, program_id)` | Existing plugin authority only. |
| Source-linked variant | Current user | Nested validated source plugin plus program ID | None; `PluginOwner` stays nil. |
| Ordinary user template + user quest/program | Current user | Existing host-generated template/attachment key | None. |
| Copied plugin folder without variant envelope | Current user | No trusted plugin source identity | None; cannot reuse plugin Home by claim/name. |

A variant's nested source is inert provenance. It cannot register routes,
quests, services, tools, grants, or permissions. Compatible variants and their
source blueprint reuse one Home because they resolve the same stable source
program key—not because their names match.

## Evaluation and reviewed consequences

One server-owned evaluator sits between effective-template resolution and every
policy-bearing mutation path. Browser and agent requests cannot submit trusted
owner, plugin, program, source, or Home objects.

The evaluator derives current user, exact template/revision/source, available
compositions, stable Assistant Program key, and zero or one exact Home. A client
`parent_id` and a same-name group are not target-resolution inputs.

| State | Meaning |
| --- | --- |
| `ready_grouped` | Exact compatible Home exists. |
| `ready_standalone` | Effective standalone composition is valid. |
| `choice_required` | Recommended needs an explicit grouped/standalone choice. |
| `home_creation_review_required` | Grouped + `offer_create` has no exact Home. Project creation stays blocked while a separate inert Home-only review is offered. |
| `home_required` | Grouped + `existing_only` has no exact Home. |
| `source_unavailable` | Exact source/owner state cannot be proven. |
| `target_ambiguous` | Multiple Homes carry one stable key or canonical state conflicts. |
| `contract_invalid` | Declaration/composition/owner validation failed. |

### Create Workspace read model and sequence

`POST /api/workspaces/template-agent-plan` includes an additive, versioned
`group_requirement` projection when the selected effective template declares
this contract. Legacy templates omit it. The projection contains only
server-derived source revision, policy/composition, state and summary, the exact
existing Home identity or a clearly labelled proposed name, verified required
Home-role progress, and closed recovery actions. `group_absent`, `verified`,
`unavailable`, and `not_applicable` distinguish role evidence; unavailable
storage or identity never becomes a fabricated zero count.

The projection is passive. Reading it cannot create a Home, role, agent, child,
link, task, grant, watcher, runtime setup, or consent receipt. The browser owns
each request generation, ignores late source/composition responses, and
invalidates a final project receipt when the trusted source, destination, or
verified holder fingerprint changes.

The four-step creator remains **Blueprint → Details → Team → Review**:

1. Blueprint discloses grouped placement and separates group-owned from
   project-owned roles.
2. Details shows the exact `Home → new project` route. Required placement hides
   the unrelated organizational parent selector. Recommended chooses grouped or
   standalone here, before team derivation.
3. Missing `offer_create` Home preparation has its own inert review and explicit
   Home-only commit. Details owns the receipt, while Team's missing-role blocker
   also exposes **Build <Home>…** and returns to that same review instead of
   leaving a dead-end warning. The UI keeps one stable operation key for
   confirmed retries, reconciles uncertain responses from canonical state, and
   never creates the project from this action.
4. A prepared Home's required role is filled through the exact station route:
   `GET /api/workspaces/{homeID}/roles` followed by one reviewed adapter-backed
   `PUT /api/workspaces/{homeID}/roles/{roleID}`. The shared agent form may
   Create a definition or explicitly Assign a saved definition. This exact-route
   single-role callback is distinct from the reviewed final project batch. The
   station can mutate only Home roles; a linked child can mutate only its own
   project roles.
5. Team presents separate group/project sections. Group holders remain read-only
   project prerequisites and never enter the child's `role_staffing` payload.
   A missing required Home role has an explicit **Set up <role>** action both in
   the blocker and on its row; that action suspends the creator and changes to
   the separately confirmed Home-owned route before mutation.
6. Review is a hierarchy receipt: it names the already-existing/prepared Home
   and coordinator separately from the not-yet-created child and project team.
   Final placement obtains a new project receipt and requires another explicit
   confirmation.

Closing after Home preparation leaves that durable, reusable group visible.
Suspending the creator for Home-role setup preserves workspace details, project
role fills, composition, and Map intent; it does not make the agent modal a
second project-creation owner.

Review is side-effect free. Its 15-minute durable receipt binds owner,
operation kind, template/variant/source revisions and digests, selected
composition, program declaration/key, existing Home or reviewed create intent,
and connection/folder/entry fingerprints. It stores no credential, prompt,
absolute path, command, route, or plugin action.

Missing `offer_create` placement uses two independent consequence boundaries.
`prepare_home` review/commit can create or reuse only the canonical empty Home;
it has no child workspace ID, project-link ID, project files, roster, tasks, or
grants. The response explicitly reports that no project workspace was created.
The client then obtains a fresh project receipt bound to that exact existing
Home, and only a later explicit action may create/connect the project.
`create_required_home` on a workspace/project request cannot collapse these
steps and never receives a commit receipt.

A project commit consumes its own receipt with a caller idempotency key,
revalidates every bound fact, and journals `claimed`, `home_ready`,
`child_ready`, `link_ready`, `succeeded`, or `reconcile_required`. It
creates/resumes a deterministic child at its final parent, persists
files/tasks/effective provenance, and for grouped creation establishes and
observes the reciprocal link before reporting success or starting
Home-dependent work.

Concurrent reviewed first-Home preparations converge on the same stable key. A
matching concurrently created Home may satisfy create intent; a replaced Home
cannot satisfy a receipt that bound an existing ID. Rename is harmless. If the
user stops after Home preparation, the empty canonical Home remains visible and
reusable; cancellation never implies permission to delete it.

### Map placement after grouped creation

The Home-only commit refreshes mounted workspace projections while the creator
stays open, so the empty canonical group is visible before the project action.
That refresh is best effort: a display failure cannot roll back the durable Home
or authorize a project.

After a normal grouped create with no user-selected Map coordinate, the Map
persists one presentation-only anchor for the new child. The first child inherits
the empty group's interior cell. Later children use an unoccupied cell inside a
custom/reserved frame when possible, then a safe adjacent cell. A candidate is
refused if the resulting frame would claim an unrelated workspace or district.
No existing building moves to make room. After persistence, the exact group
boundary receives a brief reduced-motion-aware emphasis and the Map announces
the placement through its live status region.

The effective group boundary remains the visual invariant: automatic districts
are the padded bounds of their members, while custom districts are the union of
the saved minimum and required member bounds. An explicit Map Build coordinate
always wins and may expand that boundary; it is never replaced by the automatic
suggestion. Layout persistence is non-authoritative and non-fatal—`ParentID`,
typed project link, reciprocal membership, and the workspace remain committed
if the Map write is unavailable.

Rollback may remove only a provably operation-owned incomplete project child.
It never deletes a separately prepared or reused Home, external project/folder,
user file, agent, or grant. Uncertain cleanup records `reconcile_required`;
retry observes and resumes the same IDs rather than creating duplicates.

## Durable workspace snapshot

`TemplateProvenance` stores a deep-copied `GroupRequirementSnapshot` schema v1:

- declared policy and selected composition;
- effective template, variant, source, and definition revisions/digests;
- standalone role-source mapping when selected;
- derived Assistant Program key plus Home/link IDs when grouped; and
- review/operation digest evidence and applied time.

It contains no path, source URL, executable behavior, or permission. Folder
`workspace.json` is canonical; SQLite mirrors preserve the envelope where
needed. Later template/plugin/variant edits do not rewrite existing snapshots.
Required stays Required after disconnect.

Grouped success and healthy status require all three matching facts:

1. snapshot target;
2. physical/logical `ParentID`; and
3. reciprocal Assistant Program link/Home membership.

No one fact substitutes for another.

## Lifecycle and clean-start boundary

A structurally valid v1 snapshot is the only new-contract marker. Old template
IDs, file extensions, names, tags, parentage, or Assistant Program links are not
inferred into it. Reads, startup, cataloging, rescans, plugin lifecycle, and
ordinary saves never backfill, move, link, or create a Home.

A policy-aware operation on an old workspace returns recreate/reconnect
guidance. Reconnecting may create a fresh Ori workspace that references the
same exact external project; it does not alter that folder or adopt old agents,
tasks, grants, setup progress, or receipts. Existing managed projects are not
deleted to manufacture a clean start.

A live-linked grouped project uses reviewed disconnect/removal flows. A
Required disconnect preserves the snapshot and reports the requirement
unfulfilled until reviewed reconnect, reviewed workspace deletion, or separately
reviewed standalone/recreation. Deletion review is bound to the exact workspace,
contract operation digest, session-deletion choice, and Trash/permanent mode; it
never recreates a Home or erases the snapshot before deletion. None and
standalone Recommended projects follow ordinary organization rules and never
gain membership merely by moving under a Home. Home removal retains existing
impact review and never recursively grants or deletes child data.

Source disable/remove pauses only source-dependent execution. It does not
remove or relocate snapshots, links, workspaces, tasks, project files, Homes,
or roles.

## Error and recovery vocabulary

Group-policy responses use closed, domain-neutral reasons:

```text
choice_required
home_creation_review_required
home_required
source_missing
source_disabled
source_changed
source_incompatible
target_owner_unavailable
target_ambiguous
contract_invalid
review_stale
operation_incomplete
group_requirement_unfulfilled
legacy_contract_absent
```

Allowed server-generated recovery actions are:

```text
choose_grouped
choose_standalone
review_create_home
open_guided_setup
customize_template
recreate_workspace
reconnect_project
change_template
manage_plugins
retry
```

Responses return sanitized summary/detail and at most four actions. No reason
or action carries a domain name, path, URL, command, permission, or untrusted
plugin recovery text. Malformed input is `400`; hidden/unrelated ownership is
`404`; stale/dynamic conflict is `409`; unavailable canonical storage is `503`.
No policy-bearing route returns success until canonical consequences are
observed.

## Entry-point and failure ownership

| Entry point | Policy behavior / owner |
| --- | --- |
| Template library list/find, unified catalog, readiness | Resolve effective declaration/source; read-only, no Home or setup mutation. |
| Template create/update/import/duplicate/delete/files | Existing library lock plus variant owner; variant surface is manifest-only and revision checked. |
| Plugin blueprint resolver | Strict declaration and required-host-feature validation; no fallback to same-named library data. |
| Templates editor | Preview/save/cancel against owner endpoints; installed source is read-only and offers Customize. |
| `POST /api/workspaces/group-requirement/home/{review,commit}` | Inert review plus idempotent Home-only preparation; no project identity or project consequence. |
| `GET/POST /api/workspaces/group-templates[/{review,commit}]` | Create Group's owner-free projection of eligible declarations; separately consented, named Home-only create/reuse ([Group Templates](group-templates.md)). |
| `POST /api/workspaces` and legacy `/api/folders` | Shared evaluator/review-commit owner for policy-bearing templates; missing grouped Home blocks rather than being created in the project commit. |
| `/api/workspaces/{id}/project`, map/group creator | Same effective resolver and evaluator; no arbitrary-parent or combined Home/project bypass. |
| Create Workspace build ("Build with your assistant") | Each build response carries `group_prerequisite`, the form's own projection of this evaluator for the drafted blueprint; the pane's Prepare the group first runs the Home-only review/commit above, and Create stays the project's own confirmation. A recognized folder's Set it up instead runs the setup journey below, whose plan sets the Home up. ([Workspace build sessions](workspace-build-sessions.md)) |
| Setup quest/journey new/existing project | Existing project-connection owner plus the same group review; exact external file remains unchanged. |
| Chat list/create project tools | Unified catalog/resolver; use supported owner or return bounded guided-create action. |
| Capability/runtime/surface/plugin routes | Unrelated unless the concrete feature genuinely depends on live reciprocal membership; grouping grants nothing. |
| Direct move/trash/delete and Home removal | Snapshot/link-driven protected lifecycle; detached Required deletion uses `POST /api/workspaces/{id}/group-requirement/delete/review` and an exact consumed review header on the ordinary `DELETE`; existing depth/cycle/slug/path guards remain. |
| Personal Assistant hire / Personal HQ | Unrelated; profile hire never creates HQ. |

Structural manifest/source failures belong to template/plugin readiness.
Composition choice and missing Home belong to the grouping evaluator. Folder,
entry, scaffold, and topology failures belong to the reviewed operation and
remain resumable—not warnings. Agent/capability/runtime grants stay with their
existing explicit owners after successful topology.

## Implemented host behavior and local evidence

The host implementation is split into independently reviewable commits:

- `690ac620` defines this contract and its rollout boundary.
- `175bfa59` adds strict authoring, preview, and source-linked variants.
- `856bf2f6` adds the canonical evaluator, durable review/operation receipts,
  creation-path enforcement, clean-start snapshots, and grouped/standalone
  composition.
- `d5e6413e` adds snapshot-driven lifecycle projection, move/delete protection,
  reviewed disconnect/reconnect and Home removal, and workspace recovery UI.
- `335035c8` makes the disposable REAPER demo accept an explicit candidate
  source without changing reviewed or user-installed plugin state.

Production receipts use SQLite tables `group_requirement_reviews` and
`group_requirement_operations`. Clean-start placement provenance remains in the
canonical folder `workspace.json`. Required success observes exact parent,
typed child link, reciprocal Home membership, stable owner/program identity,
and matching operation digest. Browser review data never supplies owner,
source, Home, or permission authority.

The canonical workspace, existing-workspace project, setup journey, Map/shared
creator, and applicable chat-tool paths use the same evaluator or return a
bounded guided-create refusal. The legacy Assistant Program Activate route
cannot repair an unfulfilled Required snapshot; only reviewed reconnect may do
so. Ordinary parent moves remain organizational and cannot mint program
membership or authority.

The separately owned REAPER implementation is commit `c3487d7` in
`/Users/jjdev/Projects/ori/worktrees/reaper-plugin-template-groups`. Two clean
local builds produced identical candidate bytes:

```text
plugin version: 0.6.0
Reaper Song blueprint: 6
artifact size: 8780098 bytes
sha256: 4def4fec14ecf083b0358c686c608514d4b9afff99dd810f1184213312770119
```

A disposable host run demonstrated a separate Home-only consequence before any
project existed, cancellation leaving only that inert empty Home, then one
renamed Home with two exact Required children, one standalone variant project,
idempotent Home/create/reconnect replay, stale-review and arbitrary-move refusal,
Required activation-bypass refusal, Home removal preserving project
paths/tasks/snapshots, and one canonical `workspace.json` per workspace ID.
Editing the variant from None to Recommended after creation left the existing
project's recorded None/standalone snapshot unchanged. Screenshots and endpoint
evidence are under the gitignored `tasks/screenshots/` and
`tasks/*evidence.json`; the group-aware Map capture shows the first project
inside the Home's circumscribing boundary. These are local development evidence
only.

Validation completed with the main Go suite, 2,668 JS module tests, affected Go
package and race suites, ESLint, Prettier, vet, ratcheted golangci-lint, two
Playwright group-requirement acceptance cases, four coordinated REAPER browser
cases, and `git diff --check`. The original scoped `gosec` comparison produced
99 findings both at the branch merge base and current tree, with zero normalized
new findings; a final scan of the three correction packages reported seven
legacy package findings and none in the corrected Go files. The package-wide
baseline was not misreported as a feature regression. The final smoke run passed
50 of 51 tests; its one failure was the unrelated CSV-storage task setup
receiving `409 insufficient_resources` for `craft`. The same focused failure
previously reproduced on a clean server built from `origin/dev` commit
`ce18a03c`, so it is recorded as target-branch baseline rather than hidden or
attributed to this feature. The plugin separately passed all Go tests, vet, 16
UI tests, deterministic artifact verification, and release packaging.

## Host/plugin compatibility and delivery

The exact required host feature is `template_group_requirements_v1`. A trusted
plugin declaring either new block must require it. Older hosts reject such a
plugin through existing feature negotiation; new hosts preserve legacy absence
for old plugins.

The earlier coordinated evidence used an unpublished REAPER `0.6.0` candidate,
Reaper Song blueprint v6, and setup quest v1. Those source bytes and artifact
digest remain historical evidence; they are not relabelled as the requested
release.

The current coordinated target is a new plugin `0.5.2` candidate based on
canonical `v0.5.1` commit
`972c33fb50b813c73beaafd779c71ced266477fa`, retaining blueprint v6,
Required/`offer_create`, standalone-composition support, Assistant Program
schema 2, and setup quest v1. Generic host behavior is covered by a
non-executable domain-neutral plugin fixture. Exact REAPER 0.5.2 staging,
artifact identity, and release acceptance remain blocked until a separately
authorized companion worktree/owner supplies that candidate.

At the time of this work Ori's reviewed entry still expected plugin `0.5.0`
and blueprint v4; it was not changed from local evidence. The pin has since
moved to the published `0.6.0` release, commit
`03af9fda3e6b9d8cc3c0496c5e9ef6df99e870b9`, blueprint v7, after the release
artifact's URL, digest, size, mode and binary version were verified against
that exact commit. It then moved to `0.6.1`, which kept blueprint v7, and the entry became a
reviewed floor. The floor moved to `0.8.0` (blueprint v9, independent
Home/project declarations), then to `0.9.0` (blueprint v10, one REAPER
Assistant project role), then to `0.12.0` (the first with the project reader),
then to `0.12.1` (Ask Ori entry removed), then to `0.13.0` (private Recent Projects
reader; Song blueprint v11 proposes **Music Production** for new Homes, same role).
It is now `0.14.0` at `827c472ffa1c12df9c6389247cd39dab888350f7` (fills a
Home's sheet; Song blueprint v12, same role with one more skill). Ori installs the latest compatible stable release at
or above that floor, recorded against its exact commit. See
[REAPER integration](../reaper-integration.md) for the floor.

A local build/staged demo is development evidence only. Publishing, tagging,
pushing, installing into a user's current store, resetting user data, and
claiming release readiness remain separate consequence boundaries.
