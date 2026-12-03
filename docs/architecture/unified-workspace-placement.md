# Unified workspace review and placement

Status: Implemented (merged in #734); acceptance evidence lives in the feature
findings, not in this document. This extends the interaction described in
[assisted workspace placement](assisted-workspace-placement.md), not its filesystem
or scan authority. Existing specialized protocols remain authoritative.

## Interaction and ownership

**Review/edit setup → Place & create on map → click/Enter creates.**
Automatic placement is a complete alternative: selecting it clears the manual
candidate but does not create; the full review retains an explicit final action.
There is no editor/backdrop or second confirmation panel while positioning.
Hover, pan, nudge, Back and Escape are inert. Selection-only map mode (`draft`)
is not final consent and must remain distinct from reviewed creation.

Home’s **New Workspace** (Map, Files, and the plain `?create=1` link) requires only a name. Its optional **Add files or a folder** holds browser files for copying after creation, or one read-only folder token bound to the new operation UUID. The folder token is part of the reviewed material and only the winning confirmation can link it. No directory access is granted by selection, and an older receipt cannot dispatch uploads or replay a link. This path selects Blank with an empty team, uses automatic layout, and opens the verified workspace. It uses the same ordinary creation journal described below; Create is its only confirmation. There is no adjacent menu. Blueprint-specific links, contextual group actions and assistant-guided setup keep their own reviews. Folder guides reveal **Add folder** only during the handoff. A retained request can open its original status panel from the name dialog.

`sessions.js` remains the shared setup controller. Existing form setters,
CreateWorkspaceTeamDraft, role rosters and destination policy own material
choices; WorkspaceBuildSession remains the durable owner when applicable. A
renderer projects these owners and emits intentions. It never retains another
material draft, calls a model, constructs a request, grants permissions, creates
profiles, executes a plan or treats display text as authority.

### Source-owned REAPER dialog

Recognized REAPER song/collection offers use **Review setup** to open the shared
`#addFolderModal`; attachment alone never opens it. `source-setup-dialog.js` only
acquires the shell and moves the original source card into
`#sourceSetupDialogHost`. It clones no form, creates no build session, retains no
material draft, and makes no request. The host-derived `capability.domain`
classifies eligible music offers; plugin identities stay in the host table,
not another browser registry. No filename or model prose is authority. Chat keeps a
compact review/status entry; there is only one active confirmation surface.

`personal-assistant-folder.js` still owns `startOneCardSetup`, the source setters,
`actOnSourceCreationReview`, plan/currentness fences and the original
`/folder-digest/offers/:id/setup` operation. The File Janitor-only `/from-inbox`
transfer is never used. Home identity/team remain fixed, while supported brief
and project-file choices stay with their existing owners. Home/catalog setup
creates no song workspace; later Open remains a separate Home/library action.

The adapter refuses a shell already in use, fences ordinary creator lifecycle
listeners, and restores the creator's unchanged presentation after release.
Close hides the source review without declining it; suspension releases the
shell before map input or a sibling prerequisite/quest. Return checks the exact
source/generation and current terms. A retired callback cannot reopen the shell
or initialize an ordinary build. Already-approved prerequisite effects remain;
accepted or unknown delivery can only observe or explicitly continue the
original operation. Reload restores canonical state, never browser-held access.

### Bounded review projection

A projection identifies the editor generation, current material revision and
adapter kind, and contains display-only fields:

- Name, purpose/goal and blueprint identity (including unavailable/unknown states).
- Ordered role rows: effective name/settings, saved assignment versus staged
  creation, required/optional/host-filled status, vacancy and shared-Home scope.
  Zero roles is valid where the owner permits it. Never edit saved global profiles.
- Typed resource rows only when relevant: held folder/project/link, account
  prerequisite, new scaffold versus existing selected project. Paths are display
  data; opaque handles go only to their existing trusted setters.
- Complete blueprint-defined input values and labelled advanced-edit return
  actions. Description, tags, color and exact bounded brief remain available.
- Destination: standalone, exact existing group/Home, or separately reviewed new
  Home. State already-completed prerequisites explicitly; Cancel is not rollback.
- Separate immediate effects, later steps, permission/readiness facts and actual
  next action. Ordinary creation never claims to scan, connect accounts, execute
  starter tasks or verify a live application. File Janitor retains its full
  access/Filed/first metadata-review/monitoring disclosure.
- Owner-supplied final labels, including the effect of a map click, automatic
  confirmation, progress, partial result and recovery. No inferred executable
  plan, serialized authority or generic fallback when an adapter is unavailable.

Intent callbacks include edit-name/goal, edit-team/role, edit-input/advanced,
replace-resource, change-destination, place, automatic, confirm, back/cancel,
read-status, explicit owner continuation, open-result and retry-position-only.
Unavailable intentions are omitted or honestly disabled, not simulated controls.

## Freshness and lifecycle

Each async callback must retain its owner reference and editor generation.
Flush and validate material edits before obtaining review and again before
entering placement. At dispatch recheck owner/version, blueprint/team/readiness,
source/selection lifetime, destination and action consent. Dirty, stale, in-flight
or conflicting state cannot confirm. Late inference must respect user-edited
fields and cannot redirect a replacement editor. A changed-plan refusal returns
to full review; no silent refreshed-plan confirmation or slug-change retry.

States: editing → reviewed → positioning → dispatching → accepted → complete,
partial or uncertain. Before acceptance, Back resumes the exact draft and candidate;
Cancel abandons only that draft. After acceptance, closing is not undo and edits
cannot replace the accepted request. Read status never continues execution.
Explicit continuation, if supported, belongs solely to the original owner.

Map availability means a visible mounted current map, not merely a global API.
On Tree, narrow screens, actual 200% zoom or no-map routes the review remains
usable with automatic placement. Explicit view switching is safe only within the
same retained editor lifetime. Never navigate to another page while claiming an
in-memory draft survived. Reopen/refresh restores only canonical owner data;
selection snapshots and displayed paths cannot revive filesystem access.

Return focus to the review heading/status or exact labelled edit invoker. Native
controls, visible focus, keyboard/tap alternatives, restrained live announcements,
long/hostile text escaping, both themes and reduced motion are required. Inputs
own their key events; map Enter/Escape must not intercept focused controls.

## Ordinary creation operation boundary

The existing `POST /api/workspaces` pipeline remains the creation implementation.
Its group-policy operation and File Janitor preparation claims are not general
ordinary-create replay protection. Legacy callers keep their API; reviewed UI
ordinary creation uses a bounded durable wrapper around that same pipeline:

1. `POST /api/workspaces/create-operations` stores one immutable bounded material
   request with a caller UUID and a server digest binding the material JSON and
   resolved blueprint definition; this is inert review storage.
   Exact replay returns that record; changed payload or another owner is refused.
2. `POST /api/workspaces/create-operations/{id}/confirm` takes only that digest.
   It runs the normal create validations using the stored request. Immediately
   before the first domain effect, atomically claim reviewed → accepted and freeze
   a server-generated resource ID. No provider, assistant or HQ is required.
3. Concurrent/repeated confirms join the original record rather than rerun it.
   Definite pre-acceptance refusal ends that review; new terms require another
   explicit review and confirmation. Accepted failure remains reconciliation
   required. A reserved ID or existing same-name workspace proves nothing.
4. Completion records the exact successful response only after verifying its
   returned ID against the accepted ID and the canonical owned workspace. A
   malformed success is uncertainty, not completion. Warnings/partial readiness
   remain visible in the original response, not rewritten as operational success.
5. `GET /api/workspaces/create-operations/{id}` is owner-scoped, read-only
   observation. A durable complete receipt plus the canonical resource proves
   completion; a missing/deleted/foreign result is reconciliation required. An
   accepted operation interrupted before a complete receipt is never resubmitted
   automatically, including after a process restart. No status read seeds tasks,
   staffs agents, repairs setup or adopts by name. A provenance-verified existing
   workspace may be shown separately as partial evidence without upgrading an
   interrupted operation to complete. `POST .../{id}/abandon` can retire only an
   unaccepted review; acceptance racing abandonment is not undone.

Storage: SQLite migration **85 → 86** adds ordinary-create operation records
(identity, owner, material/source digest/request, frozen workspace ID, state and
outcome). Canonical workspace SharedData carries the operation ID/digest; a
reserved UUID, name or copied response without that provenance is not proof.
Existing workspaces/builds receive no inferred claims or consent. The ordinary
journal does not change build or folder digest schemas, companion protocols, or
blueprint versions.
Legacy create calls do not gain replay identity merely by supplying a group key.
Policy-aware group/Home and reviewed setup requests stay on their own protocols;
the wrapper refuses them rather than double-claim their effects.

The operation is a delivery/uncertainty journal, not a new general workflow engine.
An incomplete accepted operation exposes reconciliation rather than promising to
finish arbitrary partly executed effects. Browser recovery retains the operation
reference and reads it; it never retries ordinary creation on a lost reply.

### Ordinary assisted drafts and attached sources

The ordinary assisted draft carries `build_session_id` and exact
`build_review_version`, even when no folder or link was attached. The ordinary
journal binds that open version, and the material request remains immutable. A
generic held folder or observed link keeps its existing completion owner; the
journal additionally binds the canonical path-free source witness. Review and final validation require
an open current build with no setup/preparation claim, pending observer/inference
or recognized-plan authority; a missing/expired hold never becomes Blank.

Confirmation serializes that build's mutation/acceptance and rechecks under its
existing store lock before the first effect. SQL accepts at most one operation
for the same owner/build, even if another controller read an older sidecar or
another operation UUID was reviewed. Accepted journal records fence later edits
and plain-create bypass, independently of whether the build's invalidation or
completion write succeeded. A failed write after acceptance is uncertainty,
not permission to recreate. Build schema and folder hold lifetime are unchanged.

A rejected replacement may still advance an observer reservation version. The
client may read that same build and adopt only unchanged material choices and
both source identities, while its local editor/revision remains current. It
cannot re-pick, extend a hold, overwrite late edits or silently save over another
tab. Returning from source editing refreshes the same shared review, including
when a redundant draft sync clears without another write.

Recognized Code builds request bounded software evidence only through explicit
`POST /api/workspaces/build-sessions/{id}/software-review` (`mode: review`). The
existing software owner inspects the selected source and retains its evidence,
plan and final setup authority. Names-only `mode: adjust` uses that owner's
adjustment operation, without rereading project contents. Both are current-build
version fenced; neither accepts setup. The live pick moves to the existing
build-review target, without renewing its lifetime or deriving authority from a
path. Pending software review cancellation is not a saved decline. The read-only
`software_review` capability distinguishes this owner from other deferred-task
plans; an optional summary alone cannot select its names-only adjustment API.

For settled software builds, `setup_result` reads the existing source journal's
exact decided, resolved build/resource outcome. It is not a new persisted build
receipt or execution endpoint. New-resource positioning additionally verifies
the actual workspace's source marker; reused outcomes never authorize moving
that resource. The existing map controller dispatches the exact source owner's
setup action, then saves geometry once after canonical completion. Reading a
result cannot repeat that position attempt; repair is explicitly layout-only.

Recognized software/project plans, source offer/run commits and File Janitor
preparation do not acquire ordinary creation authority through this adapter.
Their separate confirmation and observation protocols still apply. In particular,
`from-inbox` admission has not been generalized. The same inert review can be
mounted inside a current Home/conversation source card. Its offer/thread/digest,
name, brief and monitoring choices remain bound to that card's existing setup
owner; it does not manufacture a build or source-transfer request. Returning from
map restores that exact conversation rather than hydrating a replacement entry
conversation. Its result verifies the canonical outcome and resource before
saving geometry. Source receipt, attachment consumption, task controls and
continuation remain with the existing controller.

File Janitor's shared result and accepted/uncertain review retain the original
explicit defer operation. A lost response is observed, not resubmitted; an actual
accepted preparation failure can continue only the same saved preparation after
explicit repair. Neither reading its status nor closing its presentation starts
another scan or changes monitoring. Unstarted software assessment/summary work
remains in the workspace and requires its separate Start action.

## Destination and layout policy

Coordinates are geometry, never membership, access or staffing. Parent/group/Home
comes only from the reviewed canonical owner. A locked group-page parent wins
over map origin; cancelling district Build clears its legacy origin. Do not infer
membership from a rectangle or move a workspace into a nearby group.

Layout subjects must match the actual newly created resources:

| Outcome | Preview / permitted position writes |
| --- | --- |
| Standalone workspace | One workspace footprint / exact returned workspace ID |
| Child of existing group/Home | Child footprint / new child only; parent unchanged |
| Ordinary new Group | Group frame / returned group ID; explicit member approval separate |
| New Music Home, before any project Open | Empty group frame / exact provenance-verified Home ID at the Home-ready phase |
| New Home plus project in one action | Reviewed composite footprint, with named new IDs and relative geometry; reject unsupported composition rather than preview one building |
| Reused Home plus new child | New child only; never move/rename/restaff reused Home |
| Catalog/library-only records | No invented workspace or placement; show actual catalog outcome |
| Import or reuse only | Real Import / Use existing verb; no mandatory placement or “created” result |

If an owner creates several resources in separate prerequisite confirmations,
review states what already exists. Position only the newly created subject of the
current action unless a specific composite layout was explicitly reviewed. A
composite cannot be supported by moving unrelated existing members. Invalid or
unsupported geometry returns to review/automatic placement, not a silent nearby
point. Keep existing server-owned required-Home/group policy intact.

Only canonical proof of creation enables exact `commitPlacement` against the
current collision rules. Domain creation and positioning are separate results.
A failed save leaves resources intact and discloses automatic-layout fallback.
Explicit repair targets only the proven ID(s) and requested geometry, rechecks
collisions and never repeats create, reparent, staffing, grants, first tasks,
scans or application opening. Late layout callbacks cannot reset a newer map
session or its Move mode. Read/history navigation never saves geometry.

## Music source Home-first boundary

A single-song or collection source keeps its existing folder setup owner. The
shared review offers **Place & set up on map** or **Use automatic placement**;
choosing either mode is not consent. A valid map click/Enter (**Set up Home
here**), or the automatic review's final setup action, accepts the exact source
plan once. Preview is an empty group frame, not a song/album building. All
plugin, staffing, profile, folder and library effects disclosed by that plan
remain intact, including its scan. No new inference or permissions come from
placement. Unsupported Home name/team editing is not offered.

For a single song, stopped `handoff_ready` is successful **Home-phase** completion:
the library lists the song, but its later Open has not happened. A collection can
finish with a populated library and zero project workspaces. Do not wait for a
resolved song outcome or position the later song ID as the Home. Earlier stops
remain partial and expose only their original owner's explicit continuation.

The existing setup stores a bounded, versioned, server-only lookup witness for
the managed-Home operation **before** its commit: exact review envelope and
idempotency key, bound to the enclosing owner/offer, accepted request and plan
digest. It is not another execution journal. Read-only Home-phase observation
uses the managed-Home operation receipt plus the canonical live owned Home and
its group-template provenance. A bare ID, name, timestamp, planned `CreatesHome`,
or HTTP success is insufficient. Reused Homes are verified against the accepted
canonical destination and never acquire new-subject authority. Old records
without a witness remain unproven; malformed/unknown witness versions fail
closed. Missing, foreign, trashed or ambiguous Homes are unavailable, not an
invitation to recreate or adopt a namesake.

Creation followed by failed progress persistence remains observable through the
pre-commit witness, but no persisted ready phase means no normal final position
write. Reading status never repairs progress or resumes create/staff/connect/
scan/Open. Only the current live confirmed editor can save its retained exact
candidate once after ready proof and a real map refresh. Reload/history restores
canonical status only; a lost candidate is not replayed. Existing Homes offer
**Show on map** and explicit **Move group** instead of another create/place flow.
Show reveals/selects the district; Move enters its existing gesture, including
empty/collapsed districts, with no geometry write until explicitly committed.
Navigation closes the assistant drawer rather than restoring it over the target.
A compact Home is framed with its identity, controls and asynchronously loaded
library badge, rather than retaining an unreadable overview zoom; that camera
change is not saved. The reviewed Group name is the Home's canonical destination,
not the source song's name. A source-song brief is labeled **Later project goal**;
its REAPER Assistant row is explicitly a later-project assignment, not the Home's
Portfolio Manager or a hire performed by this press.

A single song's later Open, offered by the Home's manager in the drawer on the
Home's page, is a **child inside an existing Home** reviewed on that Home's own
scoped map (`beginPlacement` with `preview.parentID` and `withinParent`): a
point whose anchor is outside the Home's drawn frame is refused, nothing runs
before the click or Enter, and the press is the same setup Open the Home page's
card makes. The point is saved once, through the layout API, only after the
browser has verified the outcome workspace is not `existing` and its own record
names this Home as parent (the song open records its offer on the Home, not as
a workspace `folder_digest_offer_id` marker); otherwise automatic placement
stands and the receipt says to use Move. It never changes membership.

Manual source placement requires a visible, writable mounted Map at desktop
width. Tree, narrow/touch layouts and 200% browser zoom retain the explicit
automatic alternative; a hidden map cannot capture confirmation. Escape before
acceptance returns the same review/candidate without domain effects.

Setup success and position success are separate. A rejected or uncertain layout
save preserves the Home and discloses automatic layout. **Retry position only**
revalidates identity and current occupancy, writes only the retained point, and
never repeats domain setup. A now-occupied point requires explicit movement or
keeping automatic layout, not a silently substituted manual coordinate. Editor
generation and map tokens fence late callbacks, focus and selection. A saved
matching point acknowledges a lost reply without another PATCH; a different saved
point requires explicit Move, never overwrite by a stale repair. A duplicate
single-song setup at `handoff_ready` observes the original operation, even when
another tab finishes during plan checking. It does not restart Home setup or
transfer creation authority to that tab. Explicit later Open stays separate.
Later
project Open keeps its existing automatic child placement, membership and task
semantics without moving saved Home/prior-child anchors. Catalog entries are not
buildings; geometry conveys no access, staffing or membership.

## Adapter and recovery matrix

| Adapter / entries | Sole final owner / proof | Return/recovery boundary |
| --- | --- | --- |
| Blank, built-in/user/plugin ordinary declarations; Home/hub/map/deep link | existing ordinary create via immutable operation / canonical receipt | same draft before accept; operation observation afterward |
| Assistant ordinary build | build setters + ordinary operation / actual created build/resource | exact build version; no create_now bypass or render-time inference |
| Inbox File Janitor | janitor-review / janitor-prepare claim and linked scan receipt | retain exact source transfer, hold TTL, consumed attachment and empty-scan receipt |
| Generic folder/link / software / recognized setup | source run or build plan owner, selected by actual proposal | retain source owner unless exact durable transfer is specifically implemented; no relaxation of from-inbox restrictions |
| Ordinary Group | reviewed Group Manager or setup-journey group commit / returned group ID | member approval is separate, not geometry |
| Group selected | named unstaffed group POST / returned group ID; PATCH only top-level selected members | stay in the source view, report confirmed/failed/unverified moves; opening the group requires hiring its manager |
| Grouped project (required/recommended/optional Home policy) | `createFolder` → requirement-owned POST with the review token/key for the current request; proof via `POST /api/workspaces/group-requirements/observe` | lookup reference retained before dispatch; only `not_accepted`, or a final Claim-phase refusal whose operation was never recorded, is a refusal; anything else is read, never replayed |
| Managed Home / required Home | group-template or requirement review/commit / created versus reused identity; managed shared review proves via `POST /api/workspaces/group-templates/observe` | prerequisite survives cancellation of later child; reused Home is automatic-only and never positioned; a launcher's own landing is followed only on a success notice |
| Music/REAPER / connection-only quests | existing Home, project connection and journey owners / canonical resources | no ordinary fallback, no implicit launch/live control; paired candidate acceptance required |
| Import/continuity/HQ | existing import/adoption/designation owners / their receipts | truthful reuse/import, no forced placement, no bootstrap redesign |

Each owner retains its lookup reference before dispatch. If another confirmed
operation is still retained (for example by another tab), nothing is sent: the
unsent review is released and the retained original is shown read-only until
its result is closed. A Place pressed while the editor is still returning from
the Map is honoured once that return completes, never silently dropped. A
re-check of the same blueprint keeps the person's explicit open-project choice;
a refused destination review is stated, never left as an endless "reviewing".

Occupancy for a new subject's preview, suggestion and repair includes the
visible unbuilt HQ site. Moving an existing building ignores it, because that
unsaved site simply re-flows to the next free slot.

A replaced/expired selection retains material edits and requires a trusted re-pick;
failed/cancelled replacement retains the prior valid selection. Repaint never
rescans or extends a hold. Partial setup exposes its real owner and next action.
Opening old receipts consumes no newer attachment and starts no work. Concurrent
builds and foreign/stale sources fail closed with explicit conflict recovery.

## Ordinary declaration and entry coverage

The declaration catalog is not a list of interchangeable creation authorities.
`workspace_creation_review_catalog_test.go` reads every shipped starter's actual
role declarations and verifies inert plan/review behavior; the JS review/team
contracts cover required, optional, automatic, saved, shared and read-only rows.
The domain-neutral trusted plugin fixture additionally proves an exact source
change refusal before resources exist. These contracts do not claim live plugin
compatibility.

| Declaration family | Ordinary coverage / real acceptance boundary |
| --- | --- |
| Blank | Name-only Create requests the agentless team explicitly; in a blueprint review the user chooses the team |
| `research-project` | Real saved/new multi-role mix, unchanged saved definition, two new profiles, no first-work execution |
| `content-production` | Real final creation after scripted build turns; the scripted build service itself is UI-route coverage, not build-store acceptance |
| `code-project`, `writing-project` | Real edited-goal creation without running first work; server goal contracts retain pending/read-consent semantics |
| `calendar-ops` | Real Tree automatic creation; optional vacancy, pending tasks, scoped workspace-files binding and not-started setup |
| `email-ops`, `github-ops`, `backup-and-recovery` | Catalog/preview contracts project their own setup steps; Calendar exercises the shared real setup-result observation adapter, not those external connections |
| `personal-ops`, `daily-briefings`, `travels` | Shipped declaration/role and goal-inheritance contracts; ordinary task/goal effect families exercised above |
| `file-janitor`, retired `downloads-janitor` | Declarations covered; source-backed filing retains the separate preparation owner and group-1 real acceptance; the retired alias is not reintroduced into listings |
| User catalog, advanced folder, direct user-blueprint link | Real typed values and invalid-range refusal, return from advanced editing, exact scaffold bytes and unchanged source bytes |
| Neutral plugin declaration | Real server contract tests, including exact changed-source refusal; no installation/live application claim |

| Ordinary entry | Reachability / final action coverage |
| --- | --- |
| Home New Workspace | Name-only, no-HQ/no-model creation and verified navigation; recovery observes the original operation |
| Home blueprint or assisted build action | Manual multi-role and source-free assistant success/failure-to-manual completion |
| Workspaces hub URL | `/workspaces` currently redirects to Home; no claim that its dormant page is reachable |
| Home Tree / non-map surface | Real Calendar automatic completion; hidden map cannot capture the draft |
| Canvas Build | Real exact-coordinate final Enter with pre-consent resource/layout invariance and reload assertions |
| Direct blueprint URL | Exact generation-fenced selection; real custom declaration and unavailable-link explicit replacement, never silent Blank |
| Source-free assistant finish | Real host/build-store cases with a loopback scripted model; proposals never supply final consent and observation does not infer |
| Folder/link/setup, Group, district, managed Home | Not ordinary adapters; remain separate integration/acceptance milestones |

Result setup hints first prove operation/resource identity and then read the
existing setup-wizard status. They do not mark setup ready. A busy accepted
result disables navigation until its current owner finishes; an explicit native
open preference runs only after direct confirmed creation, never status/reload
or layout repair. Desktop launch and native picker acceptance are separate from
the sandboxed host-request assertions.

## Verification boundary

Inventory every declaration and entry; test projections declaration-first and
exercise every distinct owner through a real server. Fixtures prove rendering
and routing, not domain effects, native dialogs or live applications. Required
NOT RUN acceptance blocks PR readiness. Count resources before review/placement,
after one final gesture, after duplicate/lost-reply/reload recovery and after
layout-only repair. Check exact receipts, unchanged global profiles/source bytes,
no render/place model calls, actual membership and actual immediate/later work.

## Map-first handoff

`workspace-creation-transition.js` holds one transient presentation lifetime per
owner + generation + token. It decides what is on screen and nothing else: it has
no draft, permission, request id or result, and nothing in it survives a reload.
`personal-assistant-panel.js` creates it and publishes `window.OriCreationTransition`
(the drawer and the coordinator are always present together). Each owner keeps its
own canonical confirm, status and retry callbacks.

| Moment | What the user sees | What cannot happen |
| --- | --- | --- |
| Attach and review | Conversation stays; REAPER's explicit Review setup opens the source-owned modal, like the ordinary creator's shared shell | Attachment does not open a dialog; no collapse before the user chooses the Map |
| Enter placement | The drawer is suspended (`suspend`, not `close`), the modal closes, then Map input starts | The initiating click cannot confirm; a held Enter (`event.repeat`) is ignored |
| Back, Escape, view change | The same review returns with unsent text, width and scroll | No resource, grant, scan or position write; the open preference is untouched |
| Final gesture | Map stays clear and locked with owner pending copy | Escape and Back are inert after the gesture; no second dispatch |
| Verified, partial or uncertain | One compact status on the Map (`[data-creation-map-status]`) with the owner's Open, Retry position, Read saved status, Details/Continue and Dismiss | Status never moves focus, never reopens a surface, and is not timed away |
| User asks for chat | Before acceptance: the owner's own Back, then chat. After: chat beside the running work | Accepted work never returns as an editable review |
| Unsolicited reveal | Lead welcome and activity wait until the lifetime ends (`blocksReveal`, `open({ unsolicited })`) | Nothing opens over a placement or its receipt |

Details is the existing full receipt: the creator modal for ordinary, Group,
managed Home and build-setup owners; the source-owned shared dialog for eligible
REAPER folder reviews; and the drawer for other source reviews and Home projects. File Janitor keeps its own map-hosted accepted panel
(`assisted-placement-host--map`), which already satisfies this contract, and uses
the coordinator only for the drawer and lifetime. Automatic placement, Tree, narrow
widths and unavailable maps never enter a lifetime and behave as before. Without a
coordinator every owner falls back to its earlier modal or drawer reopen.

Music/REAPER source compatibility, sandbox staging and published rollout are
separate evidence. No version/floor bump, installation or companion write is
implied by this host presentation contract.
