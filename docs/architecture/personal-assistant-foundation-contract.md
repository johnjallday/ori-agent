# Personal Assistant Foundation Contract v1

Status: accepted for implementation

Amendment 1 — Guided Personal HQ Map quest: hiring no longer creates Personal
HQ. This amendment supersedes the automatic-HQ requirements of the historical
PAF PRD (`tasks/prd-personal-assistant-foundation.md`, FR19–FR24) and the
automatic-HQ hire sequence previously recorded in this contract. The rest of the
PAF contract is unchanged. The superseded decision is recorded, not erased: an
installation hired before this amendment keeps its existing active relationship
and never replays the quest.

Amendment 2 — Follow-up ownership and HQ projection: a Follow-Up's
`workspace_id` is its canonical operational owner, while its source fields
record provenance rather than ownership. Personal HQ continues to own direct
first-assignment follow-ups. The built-in Email Ops workspace owns follow-ups
created or captured for Email Ops. Today and Daily Brief may show both as
read-only projections under the saved workspace scope; this never moves,
clones, re-keys, or expands the lifecycle authority over either record.

Amendment 3 — Reviewed portable workspace import: the
[workspace continuity contract](workspace-continuity-contract.md) defines a new,
explicit import/adoption boundary, distinct from orphan recovery and hiring.
One confirmed eligible HQ import may restore its exact workspace-local assistant,
agreement and supported history without a second Hire/Build/Reconnect. Another
local assistant (including a pending hire/HQ setup) or designation is never
replaced. Workspace-only imports retain inert incoming evidence and readable
history without becoming the local personal assistant. Credentials and execution
grants do not travel, and imported automation requires separate local activation.
This is an implementation contract: characterization tests of legacy imports
must not be described as completed portable restoration.

Confirmed legacy import may accept independently verified identity without Daily
Brief configuration. It reports that component as Not configured and missing
agreement fields as Unknown; defaults are new choices, not recovered values.
This exception does not relax `RecoveryCoordinator.Inspect` or authorize startup
repair. Imported profile access and rename must resolve the exact workspace and
stable entry instance, never a same-named global roster entry. The global-profile
lookup and rename descriptions below remain the native-hire path, not permission
to promote an imported agent or rename unrelated sessions.

Amendment 4 — Contextual Help and work ownership: **Personal Assistant =
conversations and work; Help = understand the app.** The navbar's single
**? Help** replaces the persistent character-led Ask Ori launcher and Home's
App Guide entry. This is presentation and a stricter Help boundary, not an
identity, history, runtime, or permissions migration. Ori's character remains
in fixed onboarding/walkthroughs; protected internal names remain unchanged.

Amendment 5 — Conversation discovery and disposable continuity: open-ended
ideas and corrections remain in the same canonical conversation, including on
workspace pages. Exact reviewed public lookups add evidence, not installation
or execution authority. Session-owned source-grounded historical references
supplement bounded recent history; they are not Profile/HQ memory. See
[conversation context](assistant-conversation-context.md) for lifecycle and
bounds and [workspace awareness](assistant-workspace-awareness.md#conversation-discovery-amendment)
for source, provider and manual-setup boundaries. Conversation may proactively
offer to hire an agent when a request describes work beyond an answer. The
built-in `assistant_propose_hire` tool produces bounded editable role/name/
brief/workspace-name data within the current conversational turn, not a
phrase-triggered second generation or an installed skill. Ori saves that offer
on the conversation and shows it as the Hire card only after a successful
canonical atomic save. Prose alone, historical instructions and a bare yes
cannot hire or create anything: the card's own Hire and start is the user's
`POST /api/agents/hire`. It creates the workspace and requests a first look,
not a finished deliverable or access to referenced files. A failed first look
does not undo the hire. **Just create the workspace** instead takes the edited
name and brief to a Blank review; only the final **Create workspace** saves
an unstaffed workspace with the brief as its mission. Opening it or assigning
an agent later does not start that mission. These choices and **Not now**
(put the offer aside for this conversation) are mutually exclusive. Explicit
workspace requests go straight to review or folder selection; advice stays in
chat. Advanced **Adjust** hands the existing creator a prefilled form that still owns blueprint,
placement, team and final Create. A permanent **Open workspace form manually**
drawer option needs no model and passes no inferred fields.
Failures preserve the draft, expose bounded honest reasons and offer the same
blank-form recovery; they are not reported as successful app-data answers.

## Purpose

Ori exposes one user-chosen, durable personal-assistant relationship. The
assistant is hired during onboarding, lives as the entry-agent instance of the
user's designated Personal HQ workspace, and remains the same identity across
Home, the Personal Assistant drawer, Personal HQ, and project handoffs.

This contract makes that relationship a product boundary instead of a UI label.
It does not create a second agent runtime, a new workspace kind, or a parallel
router. Existing workspace agents, Home routing, task/follow-up records, Daily
Brief generation, workspace memory, and user-profile services remain canonical.

## Current seam inventory

| Surface | Current owner | Dependencies and consequence boundary |
|---|---|---|
| Personal Assistant composer and work activity | `personal-assistant-panel.js`, `dashboard.js`, `/api/home-assistant/ask`, and `/api/home-assistant/route` | Owns conversations, drafts, the single activity/history host, and consequential-work confirmations; reuses the existing execution path. |
| Needs you in chat | `personal_assistant_today.go` and `personal-assistant-today-answer.js` | A host-rendered answer to “What needs me today?” in the personal conversation on Home or HQ. Reads Home's canonical `TodayService` once, preserves row order and reports partial reads. Record links are owned by their respective workspaces; Home's full view can also mount independent cards. Help and Commanders never receive this list. |
| Snooze a selected follow-up | `/api/home-assistant/today/action` and `internal/followup/reviewed_snooze.go` | Only active or reopened follow-ups owned by the current HQ. A saved live view can issue an expiring, opaque review of one row revision and one future instant in the saved HQ timezone. A separate confirmation consumes that review and conditionally updates snooze state/time; concurrent edits, owner changes and replays cannot overwrite newer work. No due date, ticket, reminder or Daily Brief schedule changes. |
| Contextual Help panel | `ori-guide.js` and `agenthttp.OriGuideHandler` | Deterministic, structurally read-only and provider-free from initial load. Work-shaped searches never route or execute; only an explicit user transition may open the assistant with unsent text. |
| Protected system assistant | `systemassistant.Identity` plus agent-store lookup | Canonical internal `Ask Ori` record used by infrastructure. It is never a user hire or display-name source. |
| Assistant launcher and navbar Help | navbar/guide templates, `personal-assistant-panel.js` and `ori-guide.js` | Separate work and Help entry points; switches presentation without choosing identity, discarding drafts, cancelling work, or submitting anything. |
| Onboarding guide name | `onboarding.Manager` and `onboarding.js` | `app_state.json` defaults the app guide name to `Ori`; PAF never treats this presentation field as the hired assistant's stable identity. |
| Personal HQ setup | `personalhq.SetupCoordinator` through `sessionhttp.Handler.CreateFromTemplate` | Creates `personal-ops`, seeds global profiles plus stable workspace agent instances, designates the HQ, and stores provisional brief input. Partial failures return the created workspace ID. Unchanged for legacy/non-PAF builds. |
| Post-hire HQ setup | `personalassistant.HQSetupCoordinator` over the same canonical services | The PAF-owned consequence of the guided Map quest. Reuses the already-hired global profile as entry agent, designates HQ, saves Daily Brief, and activates the relationship. Versioned and idempotent; partial failures stay resumable. |
| Ori HQ quest walkthrough | `personal-hq-quest.js` over `ori-spotlight.js` (briefing, spotlight, callout; `ori-guide.js` presentation as the fallback) and the Home cockpit view seam | Deterministic, model-free, focus-only. Observational: removing it leaves the Map and build flow fully functional. |
| Personal HQ identity | session/workspace agent-instance model | `Workspace.EntryAgent` selects the entry profile by name today; `AgentInstance.ID` is the stable workspace attachment that PAF binds. |
| Daily Brief | `dailybrief.Service`, HTTP handler, scheduler, and Home renderer | Durable user/HQ-scoped config and revisions. First-open/scheduled claims enforce existing deduplication. |
| Tickets | `workspace.TicketService` | Target-workspace-owned canonical project work; confirmation remains in the caller before creation/execution. |
| Follow-ups | `followup.Service` | User-scoped commitments canonically owned by `FollowUp.WorkspaceID`, with source-key provenance/deduplication and optional project-task links. Direct first-assignment rows remain HQ-owned; authorized Email Ops rows remain Email-Ops-owned when projected in HQ. |
| Profile and memory | `userprofile` and workspace `MemoryStore` | Global preferences are field-allowlisted; workspace facts remain in `MEMORY.md`; both reject secret-like text. |

### HQ scheduling choice

`POST /api/personal-assistant/hq` accepts optional `schedule_enabled`. Omission
preserves the existing enabled default; explicit `false` writes the Daily Brief
configuration disabled from its first write, while completing normal versioned
HQ ownership/activation. The disabled choice is hashed into the durable claim
and preserved by replay/resume. Omitted/explicit-enabled requests retain legacy
normalized payload bytes and hashes; no stored-state/schema migration is needed.
This does not pause the relationship, suppress manual/first-open actions, or
change template setup autostart. A no-execution fixture must separately prevent
its known starter ticket from running before opening the workspace.

## State and action matrix

| State | Meaning | Required copy | Allowed next actions |
|---|---|---|---|
| `needs_hire` | No durable relationship | Mission 01, “Meet your assistant”: the Agents page's New Agent preset; name defaults to editable **Assistant** | Hire from the preset (Hire assistant is the confirmation) |
| `hiring` | A confirmed hire is finalizing the assistant profile and relationship | “Finishing your assistant setup” | Retry/resume the same request; inspect bounded failure |
| `needs_hq` | A real assistant profile and relationship exist; no Personal HQ has been built | Chosen name plus “Let’s give <name> a home base” | Start/resume the Ori HQ Map quest (`build_hq`); defer it |
| `provisioning_hq` | A confirmed HQ setup is partially applied and resumable | “Finishing your Personal HQ” | Resume the same HQ request (`resume_hq_setup`); inspect bounded failure |
| `active` | Binding, HQ, and entry-agent instance resolve | Chosen name and “Your personal assistant” | Ask, assign, pause, edit agreement/profile, open HQ |
| `paused` | Relationship exists but proactive/background behavior is paused | “Assistant paused” | Resume, inspect/edit, deterministic manual assignment |
| active with no model | Healthy hire but no chat-capable model resolves | **“Hired — choose a model to chat”** | **Choose a model** (opens the shared picker in a dialog; Save is the Settings → Default model save, emits `systemModel:changed`, and the banner clears without a reload); deterministic first assignment and deterministic Daily Brief remain available |
| `repair_needed` | A durable result exists but its known safe continuation failed, HQ/agent linkage is missing, foreign, or invalid, or the relationship row is absent while PAF provenance remains | “Assistant setup needs repair” with no invented identity | Retry deterministic repair, explicitly reconnect one validated orphan, choose replacement explicitly, or remain paused |

`hiring` stays scoped to creating and finalizing the assistant profile and the
relationship row. It never means “creating a workspace”.

`needs_hq` is an expected setup stage, not corruption. The relationship is
healthy but incomplete: the hired identity (assistant ID, display name,
appearance, working agreement, state version) is fully readable, while Personal
HQ, the HQ agent instance, and Daily Brief report `not_configured` with the
stable reason `hq_not_built`. They must not report `unavailable`, must not
report `repair_needed`, and must not be fabricated as healthy-and-empty.

`pre-hire` in product prose maps to `needs_hire`; `partial-hire` maps to
`hiring` or `provisioning_hq` depending on which consequence was claimed, unless
deterministic validation proves that the recorded profile/HQ can no longer be
resumed, in which case it maps to `repair_needed`.

Help is always available from the navbar's **? Help** and contextual
**Explain this screen** actions, where offered. Both open the same non-modal
panel (a full-width non-modal sheet on narrow screens). Opening focuses the
labelled search; closing returns to its actual invoker. The referenced screen
remains interactive, with no false `aria-modal` claim or background inertness.

Ordinary Help contains **About this screen**, **Common questions**, eligible
existing **Walkthroughs**, and **Search help** / **Search**. Reviewed route/topic
metadata and the existing bounded matcher provide deterministic answers or an
honest no-match/error state, not full-text or fuzzy documentation search.
Production Help makes no provider call, even with a configured model. It sends
only a bounded `{question, route}`; it cannot receive the hired assistant's
mandate, profile/memory, history, page contents, or folder/source/workspace
content. It cannot create a task, follow-up, brief, workspace, connection, or
run. Slash commands and unknown/work-shaped searches have no execution path,
including while relationship status is loading, failed, or incomplete.

A work-shaped search may offer an explicit, unsent transition. Confirmed
active/paused identity may open the assistant and suggest text only without
overwriting its draft. Loading/unavailable status offers retry, not a guessed
name or hire; hire, HQ/resume and repair states use their existing setup paths.
Retry refreshes readiness only: another explicit Open action is required.
Legacy `ori-guide-handoff` text is bounded, recoverable and unsent in the
assistant; acceptance/dismissal does not overwrite a draft or delete a newer
request. For a Help transition, only pressing the assistant's Send invokes the
canonical work controller. Workspace-native commands/inputs retain their
existing direct work-controller contracts.

The hired assistant may receive the canonical user profile, its Personal HQ
memory/working agreement, approved source snapshots, and the current request
subject to existing access and confirmation gates. Its work context uses the
shared canonical collector independently of Help. The single work activity node
belongs to the assistant from initial render, including relationship failure;
Help never reparents it or displays a work transcript. Background work does not
steal Help, while explicit reopening uses the work host.

Fixed quests retain Ori's character, registered coachmarks and explicit choices,
not an ordinary Help conversation. Their provider-free presentation never
advances a quest or activates a target by itself. Late search replies cannot
replace fixed steps or restore actionable content from an old screen/selection.
Escape dismisses the topmost overlay or coachmark before the underlying panel;
closing/switching presentation neither cancels work nor changes quest progress.

## Identity and ownership

A personal assistant has one stable binding per user:

- `user_id` owns the relationship;
- `workspace_id` identifies the designated Personal HQ;
- `agent_instance_id` identifies that workspace's entry agent;
- `display_name` is user-controlled presentation data, not identity;
- `provenance` records that onboarding explicitly selected and hired it;
- `status` and bounded failure fields support resumable provisioning; and
- created/updated timestamps provide lifecycle provenance.

The identity key is `(user_id, agent_instance_id)`. Names, prompts, models,
workspace titles, folder slugs, and the protected system-assistant marker are
never identity inputs. Renaming changes presentation only. A Personal HQ rename
or restart does not change the binding.

The canonical protected system assistant (`Ask Ori`, marker
`ori:system-assistant`) remains an internal implementation detail. It may execute
existing Home routing internals, but it must never be
returned as the hired identity, shown as an alternative relationship, or share
an agent-instance ID with the personal assistant.

The persisted linkage is:

```text
personal_assistant_state.assistant_id (stable relationship identity)
  -> global_agent_profile_name (mutable lookup key for the current agent store)
  -> hq_entry_agent_instance_id (stable workspace attachment UUID)
  -> hq_workspace_id (stable Personal HQ UUID)
```

Reads validate every arrow. Display name and global profile name may be updated
together, but `assistant_id`, entry-instance ID, and HQ workspace ID remain
stable. A mismatch never falls back to a name search.

## Canonical ownership

| Data | Canonical owner |
|---|---|
| Relationship lifecycle, chosen appearance, mandate, focus areas, hire receipt | `personal_assistant_state` |
| First-assignment preview/apply journal and resulting canonical references | `personal_assistant_assignment` |
| Daily routine/schedule and generated brief content | Daily Brief config/revision tables |
| User-wide identity and preferences | `userprofile` |
| HQ working agreement and operational facts | designated HQ `MEMORY.md` |
| Global memory (facts about the user that the assistant knows everywhere) | the same designated HQ `MEMORY.md` plus its reviewed-knowledge sidecar `.ori/personal-assistant-knowledge.json`; no other store. Read only by the personal assistant (Home, HQ, workspace-page drawer), never injected into workspace agents. Agents in any workspace propose through `memory_propose_global` (review candidate, source `workspace_agent`); a user Promote saves an approved explicit fact. A copy into a workspace (`global:<item-id>` provenance) is that workspace's ordinary memory and diverges on purpose. |
| Project work | target workspace Tickets |
| Commitments/dependencies | Follow-Ups user-scoped and operationally owned by `FollowUp.WorkspaceID`; direct first-assignment rows use Personal HQ, while Email Ops capture uses the resolved built-in Email Ops workspace. Ticket links and source provenance do not change that owner. |
| Agent runtime/profile configuration | existing global agent store plus stable HQ agent instance |

## Mutation and idempotency contract

| Mutation | Version/idempotency rule |
|---|---|
| Hire preview | Pure bounded normalization; hash normalized payload. No workspace, agent, or state mutation. |
| Hire apply/resume | Requires a request ID. `last_hire_request_id` returns the existing outcome on replay; state transitions use compare-and-swap `state_version`. Creates the owned profile and relationship only. Persisted pre-amendment auto-HQ operations are distinguishable by payload version and resume through their old safe finalization path; they are never abandoned or duplicated. |
| HQ setup apply/resume | Requires the current `state_version` and a stable HQ request ID bound to a normalized payload hash. The client supplies only the bounded HQ form fields — never assistant, profile, or workspace identity. Replay returns the same canonical result; a changed payload under the same request ID, or a stale version, returns `409`. Partial results are durable, bounded, and resumable with a safe repair step code that carries no provider or database text. |
| Missing-relationship recovery | `GET /api/personal-assistant` may project one server-discovered orphan as `repair_needed` without writing it. `POST /api/personal-assistant/repair` accepts only `if_version: 0`; clients cannot select assistant, profile, workspace, or instance IDs. Repair reruns the complete identity proof and inserts exactly one relationship only if no row exists. A complete HQ returns `paused`; a profile-only recovery returns `needs_hq`. Any stale, ambiguous, incomplete, or contradictory evidence fails closed. |
| Recovery fixes | `GET /api/personal-assistant/repair/diagnosis` names the first failed check (`issue`), the evidence, the fixes that are safe for exactly that issue, and a `digest` of the evidence; it never writes. `POST /api/personal-assistant/repair/resolve` (JSON only) takes `fix_id` and `evidence_digest`: evidence that changed since review is `409`, a fix the current diagnosis does not offer is `400`. One fix edits only ownership markers, the HQ designation, or a new schedule-off Daily Brief configuration, never deletes, then reconnects `paused` once the records agree or returns the next diagnosis. |
| Pause/resume | Requires current `state_version`; stale writes return conflict and the current version. |
| Profile/working-agreement edit | Requires current state version; profile and memory fields additionally use their canonical validators. |
| First-assignment preview | Creates one journal row keyed by opaque preview ID and stores normalized payload/hash only. Repeated identical request IDs return that preview. |
| First-assignment apply | Requires preview ID, assignment version, and matching payload hash. One terminal application stores canonical refs; replay returns those refs without recreating records. |
| Daily Brief manual generation | Uses existing Daily Brief claim/revision idempotency; PAF stores no brief body or schedule duplicate. |
| Ticket creation | Uses source `assistant` and assignment-derived source ID; replay resolves the existing target-workspace record. |
| Follow-up capture | Uses the existing source-dedup key derived from user and source ID. First-assignment apply writes to the designated HQ; manual Email Ops capture writes to the resolved Email Ops workspace. Today and Daily Brief perform no capture or lifecycle mutation. |
| Rename | Requires current state version and updates global profile plus bound instance name without changing stable IDs. |

Request IDs, preview IDs, hashes, and canonical refs are bounded opaque values.
No mutation stores credentials, chat transcripts, source contents, or brief
contents in PAF tables.

## Onboarding creation path

The setup sequence is:

```text
hire profile -> needs_hq -> Ori Map quest -> confirmed HQ setup -> active
```

The hire is Mission 01, **Meet your assistant**
(`tasks/prd-meet-your-assistant-mission.md`), not part of first-run onboarding:
the onboarding modal ends after Welcome and never sends a hire or asks for a
model: the model is chosen with the hire. While
the relationship is `needs_hire` or `hiring`, the Agents page's own **New
Agent** panel opens in a personal-assistant preset
(`personal-assistant-hire.js`, rendered by `agents-roster.js`): the name
(default **Assistant**), a suggested orchestrator face, the six focus areas, an
optional mandate, a **model block** ("Which AI should {name} think with?":
provider, model and, for Codex, a reasoning level, with the recommended model
preselected), and the boundary line directly above one **Hire assistant**
button. Pressing it is the one explicit confirmation; there is no separate
checkbox. Nothing is sent before it. The name must be non-empty, bounded, plain
text, and secret-safe. The preset keeps **Hire assistant** disabled until the
name is non-empty and a provider and model are chosen. With no provider
connected the block offers an API-key entry (OpenAI, Anthropic, Gemini) and
names the local runtimes, and reloads the providers in place once a key is
saved. The chosen model is **Ori's Default model**, not an assistant-only
setting: the hire request carries it (`model: {provider, model,
reasoning_effort}`) and the server saves it, as Settings → Default model does,
before it creates the assistant. A save that fails hires nothing, a replay of
the same request never overwrites a Default model changed since the first
attempt, and a request that names no model still hires, on the Default model in
place or on none. The request ID is created once per attempt and kept in
`localStorage` (`ori.personalAssistantHireRequestId`), and a relationship's own
`hire_request_id` wins over it, so a retry replays the same request. Ori's
deterministic walkthrough (`meet-assistant-quest.js`), where it still runs,
points at controls and never acts on one. The Daily Brief rhythm is **not** collected here: it has no
canonical workspace to be written against until HQ exists, so it moves to the
Map's HQ build form.

**Meeting the assistant is direct** (assistant-hq-onboarding group 2; this
replaces the seven-step spotlight walkthrough). The preset leads with the name
and the model block; the suggested face, the focus areas and the mandate keep
their defaults behind one native disclosure, "Appearance, focus and this week
(optional)", which opens by itself only when a validation message is about its
fields. `/agents?quest=meet-assistant` (`MEET_ASSISTANT_AGENTS_ROUTE`) opens the
preset itself on arrival — or a repair's one-button view — with focus in the
name; opening it creates nothing. Home's empty-map welcome card and header
primary link there directly. `/?quest=meet-assistant` (`MEET_ASSISTANT_QUEST_ROUTE`,
`progression.MeetAssistantActionURL`, still the mission's identity) is kept for
every older link — the mission card, Today's `needs_hire` banner, Help, the retired
`/?hire=1` — and replaces itself with the Agents route for `needs_hire`, `hiring`
and `repair_needed`; on a hired install it does nothing. First-run onboarding's
`/?quest=meet-assistant&briefing=1` stays on Home: the welcome card is the
briefing, the URL is tidied, and no layer is dimmed. Ori's walkthrough
(`meet-assistant-quest.js`) stands down on that direct arrival; a plain `/agents`
visit before the hire still points at New Agent from Ori's docked panel, and its
face and focus steps reveal the disclosure (presentation only). A plain Home visit
shows nothing unsolicited beyond the welcome card and makes no request.

The empty Home map carries the first step (`home-welcome.js`): a welcome card
over the reserved HQ site whose one action follows the relationship (Meet your
assistant, Resume meeting your assistant, Build My HQ, Resume HQ setup), with the
header primary hidden while it shows. Explore first is a stage-scoped
presentation preference (`ori.home.welcome.v1`) that never writes a decision.
Loading or failed reads, Tree, a populated Home, explicit intents, the context
modal and the open drawer fall back to the compact header entry. A provable
orphan identity (`relationship_recovery`) opens the same panel's reconnect view
with one Reconnect button; `relationship_recovery_blocked` opens the fix view:
what does not match, what Ori found, and the server's safe fixes (one Apply fix
button, the recommended fix preselected), or what to change by hand when no fix
is safe; a partial hire shows one Finish setup button that replays the same
request. A successful hire goes to `/?panel=today`, where the hired assistant proposes
its Personal HQ in a confirm card. The old `/?quest=build-hq` Map briefing is
still available by explicit choice; it is not the default.

One final, confirmed hire then:

1. creates or resolves exactly one owned global agent profile from the canonical
   `personal-ops` entry specification — same orchestrator role, trusted Personal
   Assistant prompt fragment, model defaults, and validated appearance the
   eventual HQ entry agent must use;
2. persists bounded profile provenance binding that profile to the stable
   assistant ID and hire request ID, so a retry can tell its own profile from an
   unrelated name collision;
3. persists the relationship, working agreement, and `HiredAt`; and
4. transitions to `needs_hq`. Ordinary onboarding was already complete: it ends
   after Welcome, before any hire.

The hire creates **no** workspace, no Personal HQ designation, no Journal or
other support profile, no workspace membership, no Daily Brief configuration,
and no tool/skill/MCP/Vault/filesystem change.

After completion, the client opens the assistant drawer on the HQ confirm card
(under Needs you). HQ Build is
retired from the mission board but its completion event remains persisted.
Plan my first day is a branch of Mission 04, and `?quest=plan-first-day`
still does not open while `needs_hq`.

Confirming the card's Build or the Map's alternate Build My HQ form is the HQ
creation boundary. That one
confirmed request:

1. claims a versioned, idempotent HQ setup operation;
2. creates the `personal-ops` workspace through the canonical PAF template path,
   reusing the already-hired global profile as the stable entry-agent instance
   rather than creating a second one;
3. adds no other agent: the template's support roster is empty since the
   Journal specialist was retired, and a Personal Chief of Staff is never added;
4. persists the returned workspace ID and entry-agent instance ID at the first
   safe checkpoint;
5. designates the workspace as Personal HQ through `personalhq.Service`;
6. saves the Daily Brief configuration through the canonical Daily Brief service
   against the real workspace ID;
7. marks HQ onboarding completed, clears the provisional operation payload, and
   transitions the relationship to `active`.

The card's request may also carry the reviewed notes choice (`notes`; absent
from every older client and stored payload, which authorizes nothing). On a
fresh claim the folder is resolved and journalled with the claim, outside the
request hash; a review that no longer holds is refused before step 1. After
step 7 the notes operation is recorded with the notes record and run on its own:
HQ stays active whatever it reports (`notes_setup`), and only
`POST /api/personal-assistant/second-brain/setup/retry` repeats it. See
`docs/architecture/second-brain.md`, "Set up with Personal HQ".

### Foreground HQ reveal

The normal review has one **Build my HQ** confirmation owner. **Customize
setup** returns its edited name, directory and brief settings to that review;
it never silently drops the reviewed Notes choice. The standalone alternate
form still omits Notes, which authorizes no Notes setup.

After revalidation, an explicit Personal Assistant build/resume may transiently
show Home's Map and suspend the conversation through `OriCreationTransition`.
`personal-hq-onboarding.js` retains request identity, exact retry payload and
canonical outcome checks; `personal-hq-reveal.js` owns only presentation.
Known pre-acceptance refusal restores the review. Unknown responses require
status/recovery; an active HQ with a stale projection offers refresh, not a
second build. Missing map/rendering never invalidates a successful operation.

Only a verified, eligible foreground success assembles the existing HQ art for
1.6 seconds, with the saved assistant appearance and deterministic welcome.
Skip/reduced motion render the final scene. A remount inherits elapsed motion;
reload, import, repair, active visits and Notes retry never restart it. Explicit
chat reopening, navigation, map interaction, backgrounding or a newer owner
permanently yield that presentation. Successful foreground completion keeps
chat folded without discarding its draft/recipient/expanded-state preference.
Neither transient framing nor the greeting writes layout or calls a provider.

The single existing HQ card/form can move into a compact Home result outside
chat. It offers **Save a first note** only for currently writable Notes, plus a
canonical **Explore HQ** link and explicit **Setup details**. Today/Done retains
ordinary receipt access; it does not compete with the foreground result.
Matching HQ/Notes mission toasts stay quiet while this presentation owns the
feedback, so they cannot cover its controls. Progression still records those
completions without a delayed replay; unrelated progress stays unchanged. See
“Set up with Personal HQ” in the Notes contract for capture/retry safeguards.

The first-assignment quest keeps its existing shape: its three category screens
mutate only the browser draft; review persists the existing bounded preview
journal, and final confirmation remains the sole path to atomic canonical apply.
A successful durable apply independently completes the quest and generates the
first Daily Brief.

Retries are idempotent. A persisted relationship is returned rather than
creating another assistant, and a persisted HQ operation is resumed rather than
creating another workspace. A partial attempt records a resumable state and the
created workspace ID when available. Recovery may finish the missing step, but
must not guess an agent or workspace by display name, silently bind the system
assistant, or delete-and-recreate as a repair.

## Guided Personal HQ Map quest

The default post-hire path is now the HQ confirm card under Needs you in the assistant drawer.
It shows the proposed plan and waits for the user's **Build** confirmation before
creating anything. The Map walkthrough at `/?quest=build-hq` remains an alternate
path for people who prefer the guided site and the full HQ form. Both paths use
the same server-owned HQ setup consequence; neither starts automatically just
because Home was visited after a hire.

### Who drives it

Ori — the deterministic app guide — owns the walkthrough. The hired assistant is
its named *subject*, never its driver. No model call, assistant runtime, prompt,
or `/api/ori-guide` request is involved in a fixed quest step: the quest works
with no provider configured at all.

Approved framing is “<name> is hired. Let’s give <name> a home base.” The name is
user-controlled data and is rendered as a text node, never as HTML.

### Allowed and forbidden actions

Ori may:

- open the existing Map view through the Home cockpit's public view seam;
- present fixed quest copy naming the hired assistant; and
- apply registered, typed, route-bound coachmarks that highlight and focus a
  hand-written Home selector.

Only the user may:

- select the reserved Personal HQ site;
- open **Build My HQ**;
- edit the HQ name, Daily Brief rhythm, and scope fields; and
- confirm creation.

Coachmarks are focus-only. The quest controller's action union is structurally
incapable of expressing a click, selection, form open, submit, navigation to a
mutating endpoint, or any other mutation. Coachmark keys are a closed registry
mirrored on the server and the browser, and a key resolves only to a
hand-written selector (`[data-hq-site]`, the active visible build action); a
selector is never accepted from API, model, or user input.

A coachmark carries a decorative pointer that taps at the marked control, so the
step's "click this next" reads without having to be parsed out of the copy. The
pointer is presentation only and is bound by the same focus-only rule: it is
`aria-hidden`, never focusable, `pointer-events: none` so it cannot intercept the
click it indicates, and never the sole signal — the outline and the panel copy
still name the control, and under `prefers-reduced-motion` the pointer remains as
a static marker with its motion dropped.

Two properties keep a mark truthful against a live page:

- **Re-anchoring.** The Map re-mounts its tiles when HQ status arrives, swapping
  the marked node for an identical new one. A mark re-resolves onto the live node
  from the key it was made with, and is dropped only when the control is gone for
  good. Without this a mark silently survives as a detached node: invisible, and
  positioning its pointer at an all-zero rect.
- **A bounded wait for a mounting control.** A step is presented in the same tick
  as the dialog that mounts the control it names, so a walkthrough step may wait
  a bounded number of short retries for its target before degrading to words.
  This is opt-in per call and set only by walkthrough steps, which know a control
  is about to exist; an ordinary guide answer still reports an absent control
  immediately, because there it really is absent.

The quest is observational. Removing the quest controller entirely must leave
the Map, the site context dialog, and the HQ build flow fully functional.

### Steps

The explicitly opened Map walkthrough uses Ori's own layer
(`ori-spotlight.js`) and its three registered steps. The
`ori:assistant-just-hired` flag now supplies the HQ card's Mission 01 eyebrow;
it does not auto-start this walkthrough. `/?quest=build-hq` starts at step 1;
without room beside a dialog (a phone width), the steps are shown in Ori's
docked panel.

1. `/?quest=build-hq` opens Map view and dims it around the existing reserved
   Personal HQ site (a spotlight: only the site can be clicked). It does **not**
   preselect it — selecting the highlighted landmark is the first user
   interaction.
2. A real user selection opens the existing context dialog, which dims the page
   itself. Ori's callout stands beside it, level with **Build My HQ**, which Ori
   marks. The dialog's own Do this later and close are the ways out.
3. A real user activation opens the existing HQ form, which owns all editing and
   confirmation. Ori's callout stands beside it, marks nothing in it, and offers
   no way out beside the form's own Cancel. It only explains that nothing is
   created until confirmation.

### Defer and resume

**Do this later** is always allowed: on the briefing, on step 1's callout, and in
the site's dialog. Each explicitly invokes the existing optional HQ quest's skip
path, once, ends the walkthrough, clears coachmarks and quest query state, and
leaves **Build My HQ / Resume quest** prominent on Home. Escape on the briefing or
the step 1 spotlight is Do this later. Closing a dialog (or, in the panel
fallback, Ori's panel) only pauses presentation; it does not skip or complete the
server-side quest. Abandoning the walkthrough, reloading, or disabling
JavaScript leaves a resumable server-owned state, never an assumed completion.

Build My HQ is never marked complete by hiring, profile creation, opening the
quest, selecting the site, or opening the modal. Only a completed designation
completes it.

### While HQ is missing

During `needs_hq` the relationship projects the hired name and appearance, and
nothing more is invented. Today, ordinary assistant work, `/api/home-assistant/ask`
handoffs, memory, capabilities, pause/routine controls, working-agreement
schedule mutations, and the first assignment are unavailable, each with a direct
**Build Personal HQ** action rather than a “hire” prompt or a generic repair
message. Direct first-assignment URLs and APIs stay closed and create no
preview, Ticket, follow-up, or brief.

### New HQ only

The guided `needs_hq` path offers **Build My HQ** and **Do this later** only. It
does not offer Import HQ, because an imported workspace must never be silently
rebound as the hired assistant's HQ. Legacy and import behavior — including
`POST /api/personal-hq/setup` and the generic Build My HQ copy — remains
unchanged outside this state.

Personal-assistant onboarding is the only supported first-run path. No cohort
marker is read or persisted: an installation without a relationship and without
PAF provenance enters `needs_hire`. Durable PAF provenance is not a cohort
marker: if it survives without its relationship row, the bounded recovery path
runs instead of offering a duplicate hire. No parallel legacy adoption wizard
is maintained.

## Starter missions: the Quests list

Source: `tasks/prd-starter-missions.md`,
`tasks/prd-meet-your-assistant-mission.md`,
`tasks/prd-mission-quest-folder-refocus.md` and `tasks/prd-quests-one-list.md`.
The personal-assistant graph (`progression.PersonalAssistantGraph`) is the
**Quests** list behind both buttons (Home's header and Personal HQ's header).
Every quest in it carries a `section`; today all are `firsts`, shown as
**Things to try**. The eleven firsts share one tier, so tier order locks
nothing, and the UI never numbers them ("Mission 0N") or names a tier. Meet
your assistant is the only required one. Home shows a **Next up** card (the
server's `next_quest`) above the list; HQ shows the list alone. Both draw it
with `quest-list.js`, so they cannot disagree.

A quest that **cannot apply** to this person is left out of the list and its
counts, worked out on every read from per-user state (`Quest.Applies` against
`MissionContext`), never stored: the notes quests after "I don't keep notes",
the first-week quests for a vault Ori does not write to, Scan recent apps on a
computer that cannot report recent apps, Add weather without a weather
provider. A completed quest is always shown. The persisted skipped state means
only **put off** ("Do this later", or "Not now" on the weather invitation): the
quest stays an open row and keeps "All complete" false, and Next up passes it
while another quest can start.

Locking is presentation only: `Match`, `Complete`, and backfill still run for a
locked quest. A quest is locked only by what it really needs (`LockedUntil`):
the HQ ("After you build your HQ", with the **Build My HQ** fix), the notes
folder ("After you set up your notes") or a shown folder ("After you show a
folder"). Next up is the first open quest that can start, else a put-off one,
else the first lock with a fix.

Build My HQ (`t2-build-hq`), the older tier steps, and the built-in Tier 3–6
steps are presentation-retired, not deleted. Their IDs still match and their
completions survive backfill and Reset, but none appears in the list, its counts
or Next up, and none pays Craft. Every first pays Craft once: 7 for the five
larger ones, 3 for the other six (53 in total, enough for the first Farm); a
quest already done when it started paying is never paid for the past.
`t1-plan-first-day` and `t2-create-workspace` are not in this graph; their
persisted completions stay in place, and a `t1-plan-first-day` completion counts
as evidence for Connect a source.

| Order | ID | Card | Completes when |
| --- | --- | --- | --- |
| 01 | `pa-meet-assistant` | Meet your assistant, `/?quest=meet-assistant` | the request that makes a hire durable (`HireResult.NewlyHired`), or a repair that leaves the relationship hired; never a replay |
| — | `pa-second-brain` | Set up your notes ("Ori keeps what it learns, people, projects and your journal, in plain Markdown you own."), `/?quest=second-brain`, which opens the drawer on the ask while it is unanswered, otherwise the chooser or the connection card; names a detected vault ("Found: Second Brain"). **Locked until the HQ is built**, like 02 | a notes folder connected to the HQ (`SecondBrainService.OnConnected`); Don't ask again (decision `none`) makes it, and 06 to 08, unable to apply, so they leave the list; an existing connection grandfathers it |
| 02 | `pa-show-folder` | Show your assistant a folder, `/?quest=show-folder`, which opens the one-card chooser; while an offer is pending, the offer itself renders on the card with its own buttons. **Locked until the HQ is built** ("After you build your HQ", action **Build My HQ**) | the folder offer's outcome — a workspace linked to the shown folder or a tidy prepared for it (`FolderDigestService.SetOnOutcome`), a `workspace.created` whose `entry_point` is `folder_digest`, or a `file-janitor` (or retired `downloads-janitor`) workspace's setup wizard first reaching ready |
| 03 | `pa-folder-first-look` | See what your assistant found; locked until Mission 02 is **completed**. Its card follows the latest folder workspace's first look (below) | a folder first task finishing with a non-empty result, observed from `task.completed` (`folderFirstTaskFinished`), wherever it was started |
| 04 | `pa-connect-source` | resolved from the hire's focus areas (below) | any branch's signal, not only the one offered |
| 05 | `pa-first-brief` | Read your first Daily Brief, **Open Daily Brief** → `/workspaces/<hq-slug>?station=daily-brief` (`/?panel=today` while no Personal HQ slug is known); while open and with no model configured, adds "Add a model in Settings to generate one." | the Daily Brief panel in My HQ first shows a brief for a hired assistant (`POST /api/personal-hq/brief/seen`, sent by the panel). Home preparing the brief in the background, or Today being read, does not complete it |
| 06 | `pa-capture-first-note` | Capture your first note, **Capture a note** → `/?quest=second-brain` (the connection card's capture box). Optional; **locked until Set up your notes** ("After you set up your notes") | a `capture` note written to a second brain Ori set up (`SecondBrainService.OnWritten`); an existing install is grandfathered from the notes on disk |
| 07 | `pa-save-first-journal` | Save your first Journal, **Open Today** → `/?panel=today`. Optional; locked like 06 | a saved Journal copied to `Daily/<date>.md` (`DailyMirrored`); an existing `journal` note grandfathers it |
| 08 | `pa-give-project` | Give Ori a project, **Tell Ori your project** → `/?quest=second-brain-project`, which opens the drawer on the project question. Optional; locked like 06 | a `project` note exists, written by the sync for a workspace or for the project the user told the assistant about; an existing one grandfathers it |
| 09 | `pa-scan-recent-apps` | Scan recent apps → the HQ with its Quests panel on the scan (`?quests=apps`). Runs in the panel. Locked until the HQ is built; left out where this computer cannot report recent apps | the reviewed choice saved (`POST /api/onboarding/preferred-tools` with `review: "recent-use"`), "Save none" included. No grandfathering: nothing on record says a review was saved before |
| 10 | `pa-add-weather` | Add weather to your Daily Brief → the HQ with its Quests panel on the weather setup (`?quests=weather`). Runs in the panel. Locked until the HQ is built; left out without a weather provider | weather turned on in the HQ brief (`dailybrief.Service.SetOnWeatherEnabled`), from the panel or the brief's settings; "Not now" puts it off; a brief that already has weather grandfathers it (`brief-weather-v1`) |

The table's order numbers are the list order, not names: the UI never shows them.
Quests 06 to 08 complete from what Ori wrote, observed on the server, never from
a browser claim. They cannot apply for a user who declined the second brain or
connected a vault of their own, which Ori never writes to, so they are left out
of the list. Their reconcile key is `second-brain-first-week-v1`.

### This week

Source: `tasks/prd-quests-this-week.md`. After the firsts, the list holds the
quests that can be finished once a week, section `this_week`, shown as **This
week · resets Monday**. Each pays 5 Craft once per week (`economy.WeeklyQuestCraft`,
ledger reference `<id>@<Monday>`, reason `weekly_quest`) and is open again from
Monday 00:00 on the server's clock (`progression.WeekOf`). Nothing grants or
resets on a timer: the week is read from the clock on every status read.

| ID | Row | Counts | Shown when |
| --- | --- | --- | --- |
| `week-read-three-briefs` | Read three Daily Briefs, 1 of 3, → the Daily Brief station | each day's brief shown in the HQ's Daily Brief panel, once (`dailybriefhttp.BriefSeen`, by HQ and `local_date`) | the person has an HQ |
| `week-finish-two-tickets` | Finish two tickets, 1 of 2 | each ticket finished by hand, once a week (`economy.HandRunTicket`: a `task.completed` without `scheduled`); a Farm's run never counts | a workspace has an agent |
| `week-review-farm-results` | Review a Farm's results, → the Farm with new results (`?task=<id>&result=1`) | opening a Farm's result that collects new runs (`economy.Service.SetOnHarvestBanked`, only when something was banked) | the person has a Farm |

The engine records each act with its time in `ProgressionState.WeeklyActs`
(`quest|week|act`), so the same act counts once a week and a restart keeps it.
A weekly quest is never in a tier, the firsts' counts, `all_complete` or Next up,
and `Complete`/`Skip` refuse it. Reset Getting Started keeps this week's acts:
the week's Craft is kept and paid once, so a reopened row could never pay again.
Home's button reads "Quests · N/M this week" once one applies (`status.week`);
without one it keeps the firsts' count.

### Milestones

Source: `tasks/prd-quests-milestones.md`. Last in the list, section
`milestones`, shown as **Milestones · N reached**, with reached ones folded under
"N reached · Show". A milestone is reached once and stays reached: it is a
completion in `CompletedQuests`, paid once by `AwardQuestCraft` (ledger reference
`<id>`, reason `milestone`; `economy.MilestoneCraft`), never locked, put off,
tiered or counted with the firsts, and kept by Reset Getting Started. A reached
row shows "Earned +N" only for Craft actually paid (`earned_craft`, read once
from the ledger and kept by the server). Milestones an install had already
reached are marked by the one-time pass `milestones-v1` (or the first Backfill)
and paid nothing; the server's own observers are armed only after those passes.

| ID | Row | Reached by |
| --- | --- | --- |
| `ms-finish-ten-tickets` | Finish 10 tickets, 4 of 10, +10 | ten tickets whose status is completed in active workspaces; the server keeps the count and counts again only after `task.completed` or `task.deleted`, never on a poll, and not at all once reached |
| `t3-second-agent` | Add a second agent, +5 | a workspace (not a group) holding two agents, read from the folder store's cache on each list read (adding an agent publishes nothing) |
| `t3-delegate` | Give an agent a ticket, +5 | a ticket created or saved with an agent (`task.created`, `ticket.created`, `ticket.updated`, read from the store) or assigned through the ticket update |
| `t3-agent-task-done` | See an agent finish a ticket, +5 | `task.completed` with an agent (a run, not "mark complete") |
| `t4-enable-skill` | Enable a skill, +5 | `skill_binding_created` |
| `t4-connect-mcp` | Connect an MCP server, +5 | `mcp_binding_created` |
| `t4-tool-task` | Run a ticket that uses a tool, +5 | `task.tool_call` in a ticket run |
| `t5-create-trigger` | Set up a trigger or schedule, +5 | a ticket's schedule turned on (the ticket update's `schedule_enabled`, or a ticket created with one); event triggers are not observed |
| `t5-unattended-run` | Get your first unattended result, +5 | `scheduled_task.triggered` |
| `t6-orchestrate` | Run a multi-agent orchestration, +5 | `planner.decision` with `multi_agent`, or a `delegate_task` tool call |
| `t6-memory` | Write to workspace memory, +5 | an entry saved in the Memory station (`memoryhttp.SetOnEntryAdded`) or a successful `memory_write` tool result |

### The HQ gate

Every folder path needs the user's HQ (the assistant keeps what it learns about
folders there), so Mission 02 has `LockedUntil: t2-build-hq`. Only a real
build or designation completes that quest: **Not now** on the HQ card skips it
and so keeps Mission 02 locked, and the card does not move on. A locked
featured card shows status **Locked**, hides Skip, and offers one action from
`locked_action` (`{kind: "hq_card", label: "Build My HQ"}`), which opens the
drawer and expands the HQ card, including one collapsed by Not now
(`PersonalAssistantHQCard.expand`). It never links to the chooser. Home's
**Explore a folder**, the `?folder=show` links and the first-folder prompt do
the same while the relationship still needs an HQ; the server's 409 ("Build
Personal HQ before showing a folder") remains the backstop.

### The first look

A folder set up as a project is seeded with one read-only first task
(`template_id: folder-digest`, `template_starter_task: true`). A setup presented
as a hire (**Hire and start**: the agent, the brief that becomes the goal, and
the plan's lines) is the consent for that look: when the run finishes the
server starts it once (`FolderDigestService.settleSetup` → `startHiredLook`,
recorded as `outcome.first_look`), and it reads the folder only, under Watch.
**Stop** (`POST …/folder-first-task/stop`) puts it back to Ready. Otherwise
nothing starts it but a click on **Start first look**, so model tokens are spent
only on that click: on the Home receipt (`personal-assistant-folder.js`), on the
mission card (an in-place action, `/?quest=folder-first-look`), or on the
workspace page's banner. Each posts
`POST /api/workspaces/{id}/folder-first-task/start`; a retry after a failure
uses the ordinary manual run. One reader,
`personalassistant.FolderFirstTaskStateAt`, says where a look stands
(`seeded`, `running`, `waiting`, `finished`, `failed`), and the receipt row, the
digest's `first_task`/`first_look`, the mission card and Today all use it. A
spent start reads as running for 30 seconds and then as a start that failed; a
start the executor refused is marked at once. The receipt stays pinned in Needs
you while a look is open or has just finished (an hour), so a reload keeps
**Running…**. Today lists "First look at <folder>" under Working on while it
runs and a `folder_result` under Done for seven days after it finishes.

A confirmed setup that stopped stays in Needs you (a setup card, `awaiting_outcome`)
until the user removes it. **Remove**, with an inline confirm, calls
`POST …/folder-digest/offers/{offerID}/abandon`, which closes the offer as
`abandoned`: it is not pinned, listed or counted any more, nothing the setup created
is deleted, and no tombstone or domain decline is written, so showing the folder
again starts a fresh offer. A run that is live in the server cannot be removed; one
that a restart interrupted can.

A look a hire started reports back instead (`first_look_report.go`): once it
finishes, Today's Needs you carries one `folder_first_look` item, drawn as a
card on Home's Today and in the assistant drawer on every page and counted in
its Needs you number. In the drawer on Home the cards sit in Needs you behind
the Today strip, counted in "Needs you · N"; a report this tab caused (its hire
or its first look) opens the strip once by itself, and the assistant's line
"…It's under Needs you…" makes "Needs you" a button that opens the strip at the
card (see The assistant drawer). The card says who looked and where, at most two
sentences of what it found, **Suggests first** (the report's `Next:` line and
its reason), an "On the Map" row with **Move**, and **Start this**, **Not now**
and **Read the full report**. Start this creates the suggestion as a Ready task
assigned to the same agent and starts it (`POST
/api/personal-assistant/first-look/{taskID}/start-suggestion`); the item then
follows that task under Working on and Done. Not now (`…/dismiss`) records the
suggestion as dismissed and removes the item. The assistant's conversation gets
two host-written lines, never a model turn: "Hired. <agent> is on it. I'll tell
you here when it has something." after Hire and start, and a pointer to Needs
you when the page sees the look finish.

Mission 03 completes only from the server. Installs that already ran a first
look are grandfathered once, silently and without Craft, under
`folder-first-look-v1`.

Mission 01's completion is `personalassistanthttp.Handler.SetOnHired`, bound in
`completeProgressionWiring`. Its evidence (`Snapshot.AssistantHired`) is the
persisted relationship status owning a hired profile (`awaiting_hq`,
`provisioning_hq`, `active`, `paused`), not the read projection, so an active
assistant with a broken HQ link is still hired. Because Mission 01 gates every
other mission and a hire cannot be repeated, startup also completes it from that
evidence after the backfill (for example after a quest reset). The economy pays
at most once per quest.

Before the hire, Home is quiet: the card shows Mission 01, and Today says only
"Meet your assistant to start Today." Ori's briefing appears once, when
onboarding hands over; after that, the card's Start (or Today's link) dims Home
around the Agents nav entry at "Step 1 of 7 · Click Agents"
(`meet-assistant-home-prompt.js`). The navbar wraps rather than collapses, so
the Agents entry can be lit at every width.

Mission 04 branches, in priority order when several focus areas match:

| Branch | Focus area | Card | Completion signal |
| --- | --- | --- | --- |
| email | `help_with_email` | Set up email, the host `email_ops_setup` quest; "In progress · Resume" once started | the journey's first ready (`setupjourney.Service.SetOnFirstReady`) |
| calendar | `prepare_for_meetings` | Connect your calendar, `/?create=1&blueprint=calendar-ops` | `workspace.updated` with `mcp_binding_created` on a `calendar-ops` workspace that has a ready calendar binding |
| project | `keep_projects_moving` | the plan's card (starting a project workspace is what Mission 02 does now, so this branch no longer offers one) | `workspace.created` from the creator whose `template_id` is blank or not `personal-ops`, `file-janitor`, `downloads-janitor`, `email-ops`, or `calendar-ops`, and which is not a group |
| plan | anything else, or none | Plan my first day, `/?quest=plan-first-day` | a successful first-assignment apply |

The calendar branch promises "So your brief can prepare you for today's
meetings", and since Issue #533 that is what connecting delivers. Today's
**Meetings** section and the Daily Brief's **Today's Meetings** section both
read the connected calendar through one bounded Calendar Ops read
(`calendarhttp.Handler.TodayAgenda`, resolved by the same FR49 resolver as the
Home portal). The read is read-only and uses the Calendar Ops workspace's
existing connection: no new scope, no calendar write. Today bounds it to 5
seconds and brief generation to 8 seconds (the email source's bound). Each
meeting carries only its time, a truncated title and location, overlap and
back-to-back flags, and its meeting-prep status. It never carries a description,
attendees, or links, and a private meeting has no title or location. A meeting
row opens that meeting's drawer in the Calendar console, where "Prepare me"
lives.

| State | Today | Daily Brief |
| --- | --- | --- |
| Not connected | "Connect your calendar" nudge, only for hires with `prepare_for_meetings`; otherwise absent. Never makes Today partial | No section, no gap |
| Calendar Ops workspace, connection not ready | "Finish Calendar Ops setup", routed to that workspace. Not partial | Gap: "the calendar connection needs attention, so today's meetings are not listed" |
| Connected, meetings today | Meetings with Overlaps / Back-to-back / Prepare / Preparing… / Prep ready | Today's Meetings section; overlaps rank with waiting-for-choice items in Needs Attention, meetings without a prep note fill spare slots |
| Connected, nothing today | "Nothing scheduled today." | "No meetings today." |
| Read failed or timed out | Named as unavailable; Today is partial | Gap: "today's meetings could not be read"; every other section intact |

Some selected calendars failing is partial on both: the readable meetings stay,
and the brief adds the gap "some calendars could not be read".
`internal/dailybrief/calendar_ops_boundary_test.go` pins the brief's side of
this bound and records that FR54 ("Calendar Ops must never add a live call to
Daily Brief generation") was reversed deliberately.

How the card works:

- `GET /api/progression` returns `missions`, the featured quests in order,
  resolved per user by each quest's `Resolve` from a server-supplied
  `MissionContext`. The widget shows the first mission that is neither
  completed nor skipped and lists the others beneath it. It holds no quest IDs.
- Every completion is observed on the server. The browser never claims one.
- Mission 02's start (`show-folder-quest.js`) opens the assistant drawer,
  starts the one-card folder flow in its conversation (the composer's **Add
  folder** chip keeps the chat flow) and scrubs `?quest=show-folder`
  without a history entry. It makes no request of its own and never completes
  anything. A pending offer also renders on the mission card
  (`progression-widget.js`, matched on the action URL
  `personal-assistant-folder.js` exports, so the widget still holds no quest
  IDs); its buttons run the chooser's own actions through
  `window.PersonalAssistantFolder.act`.
- Hooks that need the assistant, the setup journey, or Today are installed in
  `completeProgressionWiring`, after the Daily Brief phase. Wiring them with
  progression itself bound nil on a real server.

Grandfathering: the one-time backfill reads each mission's evidence (a ready
File Janitor, a connected source, a project workspace, a completed first
assignment or legacy first day, an existing brief). An install whose backfill
predates the starter missions gets one silent pass, recorded under the
`starter-missions-v1` key in `ProgressionState.Reconciled`. It pays no Craft
and survives a reset, so a reset stays a blank slate. Mission 01 has its own
pass, `meet-assistant-v1`, with the same rules: an install that hired before the
mission existed sees it complete, with no toast and no Craft. Mission 02 has
`show-folder-v1`: a persisted `pa-tidy-downloads` completion, a ready File
Janitor, or an active workspace whose primary project directory is a folder
outside the workspace's own folder (a linked folder, not a blueprint scaffold)
marks Show your assistant a folder complete. A Tidy that was only skipped leaves
it open. `pa-tidy-downloads` itself stays out of the graph; its ID and action
URL remain as constants so persisted state that names it still loads.

## First Craft expansion

After a valid HQ is designated, the Home Quests panel offers an optional Filing
workspace. The offer is not a mission node or a prerequisite: **Show a folder for
free** still opens the current folder chooser, and ordinary workspace creation
remains free. Meeting the assistant pays 7 Craft; building HQ pays none. At the
current tuning, the five paying starter missions award 35 Craft and the first
Filing expansion costs 7, leaving 28 toward a 25-Craft Farm if nothing else was
spent. Creative Mode waives the price; disabling the economy hides new offers.

A workspace purchase does not satisfy any folder mission. Show Folder still
waits for the existing accepted outcomes, including a ready Filing wizard. The
expansion's newly prepared metadata scan (even a saved empty result) can satisfy
First Look. Opening Filing, reviewing permissions, and replaying a receipt do
not satisfy First Look. Folder consent is explained in the
[Filing creation flow](file-janitor-creation-flow.md#paid-workspace-optional).

## Show me a folder

`tasks/prd-show-me-a-folder.md`. The assistant's first proactive act: the user
points it at a folder, the server looks at the folder's shape, and the
assistant makes one explained offer.

- **Entry.** One chip, **Explore a folder**, sits directly above the drawer's
  composer for an `active` or `paused` relationship. On Home it starts the flow
  as a turn in the drawer's conversation (`personal-assistant-folder.tmpl`,
  `#personalAssistantFolder`, inside `#personalAssistantThread`); on every other
  page it goes to `/?panel=today&folder=show`, which starts the same turn.
  Home's primary **Explore a folder** header action, Mission 02's Start and the
  mission card reach the same flow. Nothing opens by itself: at rest the
  conversation is empty. The chip is disabled while a folder is being chosen
  or explored. Before HQ, Home opens its confirm card instead.
- **Choosing.** Chips name Music, Documents, Desktop, and Downloads under the
  server's home; "Pick another folder…" runs the native picker on the server
  (`platform.ChooseFolder`, osascript). Any other folder can be typed in the
  "or paste a folder path" field: the text goes to
  `POST /api/folder-picker/select-path` (`path`), the one route that accepts a
  typed path, which checks it (`internal/folderpath`, same-origin only) and
  answers with a selection token. The scan never receives a filesystem path:
  `POST /api/personal-assistant/folder-digest/scan` accepts `{chip}`,
  `{picker: true}` or `{selection_token}` and answers 400 to any
  `path`/`folder` key.
- **A path written in the chat.** A panel message that contains an absolute or
  `~/` path to an existing folder is answered with a card on the reply, never a
  refusal (`folderPathTurn`, `internal/agenthttp/personal_assistant_folder_path.go`).
  The host decides this from the user's own words, not the model: `folderpath.Find`
  locates the path (it may contain spaces; the longest existing folder wins) and
  applies the typed-path rules, the model is told the facts in the user message,
  a reply that ignores or refuses the folder is opened by the host's own
  sentence, and the answered turn's response carries `folder_proposal`
  `{kind, selection_token, folder_name, path, warning?, warning_note?,
  workspace_id?, workspace_name?}`. The folder is held as an ordinary selection
  token (bound to the workspace for a link) and nothing in it is read. `kind` is
  `link` inside a project workspace (confirm posts the token to
  `POST /api/workspaces/{id}/directories`) and `explore` everywhere else (confirm
  attaches it through `folder-context/select` in `selection` mode: names, kinds
  and dates only). After the confirm the browser sends the next turn itself, so
  the assistant carries on. A folder already linked to the workspace gets no
  card; a real folder the rules refuse gets the refusal's sentence and no card.
  The card is not stored with the reply, and the path is shown on it but never
  sent back. The router keeps such a message with the assistant
  (`FolderPathNamed`): a leading `/` would otherwise read as a command. The path
  is cut out of the text the turn binds its workspace from, so a folder named
  like a workspace does not move the turn.
- **Attaching one project goes to its hire.** When the attached folder is one
  project Ori sets up as a hire (`hire_candidate` on the attach response), the
  drawer opens its review at once and the hire card is the reply; the folder
  tree is not opened. A collection still shows its group, and any other folder
  its tree. While another setup review waits, one line says so
  (`hire_unavailable`).
- **Presentation.** The turn reads as a conversation: the user's request
  ("Explore a folder"), then the assistant's replies in order — the chooser
  ("Which folder should I explore?", the folder buttons, "A read-only peek.
  Nothing moves."), the exploring scene once a folder is chosen, and the offer
  card. Needs you, the brief row and the progress row are behind the Today
  strip from the moment the drawer opens (see The assistant drawer). The offer
  card is one element: it is a reply in the conversation while the flow runs
  there, and when a page loads onto an offer that is still waiting (`pending`
  or `awaiting_outcome`) the same element is placed in Needs you instead,
  counted on the strip, and stays there while it is acted on, so it is never
  lost and never shown twice. A card that leaves this tab's conversation for
  Needs you opens the strip once; one found waiting on load does not.
  The scene's small visual field trip uses the assistant's already-rendered
  avatar. A folder graphic starts moving
  only when a real scan begins (and finishes the motion on a fast response);
  the real server offer produces the finding badges,
  and a failed scan produces an error, never a made-up result. The explanation
  is one disclosure away, the server-observed receipt rows remain visible, and
  `prefers-reduced-motion` keeps the same states without animation. The visual
  metaphor moves no files and sends no client filesystem paths.
- **Scan.** `internal/folderdigest` reads names, dates, sizes, and kinds with
  `os.ReadDir`/`Lstat`; it never opens a file. Depth 3, 5,000 entries, 3 s;
  hidden entries, `node_modules`, `Library`, `.Trash`, iCloud placeholders and
  dataless files are skipped; symlinks are counted, not followed. Verdicts:
  `project`, `dump`, `mixed`, `ambiguous`, `empty`, plus `declined` for a folder
  the user asked not to be asked about. Reason lines carry counts, never
  contents.
- **Offer.** One pending offer per user, persisted in
  `<HQ>/.ori/folder-digest-v1.json` with the knowledge store's discipline
  (no-follow open, lock, temp+fsync+rename, 0600, size cap, owner check).
  Decisions: `no` (tombstone: never asked again about that folder), `later`
  (asked again in a week), `yes` with a `project` or `tidy` choice. Replays
  through `request_id` return the same result.
- **Continuation.** `GET /api/personal-assistant/folder-digest/continuations?home_id=`
  answers, for a Home reopened without its original query string, which
  collection the owner chose for that exact Home: opaque `offer_id`, folder
  name, `state` (`ready` or `needs_pick`) and, when a pick is needed, a
  `reason` (`moved`, `changed`, `lost`, or `expired` for the resolved
  collection's existing handoff window). An open review restores only its owner's
  saved canonical path, keys and directory witnesses from the private 0600
  `folder-paths-v1.json`;
  elapsed time or restart alone is not folder loss. The bounded sidecar is
  pruned with offers and deleted on final decisions/removal or HQ deletion.
  Restored authority never refreshes dated discussion/scan evidence. It is a
  pure read of the owner's own offers (newest first, at most five, within a day
  of the Home's creation), accepts only `home_id`, returns no path, and grants
  nothing: the library's `roots/pick-offer`, root review and commit re-verify the
  Home, provider and folder identity before any consequence. See
  `music-setup-onboarding.md`.
- **Project.** The card says what the scan found ("Thesis looks like a LaTeX
  manuscript." — the marker's label, with a language's manifest ranking above
  `.git`) and asks to confirm the plan ("Set up Thesis as a Writing project
  workspace?"). Shapes map to blueprints: manuscript → Writing Project, corpus
  → Research Project, code → **Code Project** (a built-in with no scaffold and
  no roles), audio → REAPER song; a blueprint that is not installed is named
  in a note and the workspace starts blank. **Set up** (decide with
  `create: true`) has the server create the workspace through the ordinary
  creation pipeline (`sessionhttp.Handler.CreateFolderOfferWorkspace`, an
  in-process `POST /api/workspaces` carrying `entry_point: folder_digest` and
  `folder_offer_id`), link the folder as the primary directory (an outside
  linked directory, not `project_path`, superseding a blueprint scaffold),
  seed the shape's first task, and resolve the offer in the same request; a
  retried click reuses the workspace already made for the offer. **Adjust…**
  opens the Create Workspace modal pre-filled instead, and
  `POST …/offers/{id}/resolve` links the folder once the modal reports the
  workspace; the modal's Cancel leaves the offer pending. A mixed or
  ambiguous offer's "Start with X" / "It's a project" shows the same confirm
  card (with Back) before anything is decided. A resolved project Set up stays
  on the card and lists the server-observed workspace, primary linked folder,
  blueprint, actual agent instances and seeded task as text-only receipt rows,
  then offers **Open <workspace>**. Reuse after an interrupted setup says
  "already set up"; an exact request replay returns the stored receipt.
- **Tidy.** "Tidy it" first shows the plan ("Set up File Janitor for
  Downloads? Ori will create a File Janitor workspace with a File Curator,
  watch the folder while paused, scan it once and propose moves — nothing
  moves until you approve a batch." → Set up / Adjust… / Back). **Set up**
  has the server drive the File Janitor setup coordinator with the offer's
  folder (accept, folder intent, grant, first review; an invalidated earlier
  run is started over from, and a run still waiting for its folder is
  resumed); the decide response resolves the offer with the review batch's
  route, and the browser then shows the setup as it happened — the
  assistant-led setup card under Needs you (shown again if the conversation
  had folded it away) with its receipts and walkthrough, ending on the review — instead of jumping to the batch. A
  folder another File Janitor already manages opens that workspace instead
  (`outcome.existing`). A workspace that cannot be opened is a failed tidy
  (503) and the offer stays pending. **Adjust…** opens the ordinary File
  Janitor creator, whose own setup wizard asks for the folder.
- **Tools.** `workspace_directory_list` and `workspace_directory_read` (in
  `chathttp`) list and read files under a workspace's linked directories,
  symlink-safe, read-only, parsing PDF/DOCX/text through `internal/fileparser`
  in 40,000-character pages; content is labelled as data, not instructions.
- **Learning.** A resolved project offer proposes a reviewed `projects` fact
  ("You are working on a project in the folder X.") and tool suggestions from
  the marker and dominant extension under the `folder_scan` source; the
  authority re-validates against the offer's key, the workspace's primary
  directory, and the marker on disk, and a hidden or moved folder turns the
  fact into "Needs review".
- **First prompt.** The assistant's first message after HQ becomes active is
  the second-brain ask (below), which replaces this hand-over: while the
  second-brain record can be read, `prompt_first_folder` stays false and the
  folder chooser is never shown as an unprompted message, so a declined ask is
  not followed by it. Only on a server without the second brain does the
  chooser appear once per relationship as the assistant's first message, "Now
  let's explore a folder you're working in.", with no request from the user
  above it and without folding the top of the drawer. The
  `POST /api/personal-assistant/folder-digest/prompted` receipt persists that
  presentation server-side; Reset Getting Started clears it. No chooser opens
  before HQ exists, and the **Explore a folder** chip and Mission 02 stay how a
  folder is asked for.
- **Mission.** See Mission 02 above. Every completion is server-observed.

Today's Done section also gains one `janitor_result` line per File Janitor
workspace with applied, not-undone actions in the last 24 hours ("Filed N files
into <folder>/Filed", "M sent to Trash · Undo from History"), linking to
`/workspaces/<slug>?panel=file-janitor&tab=history`. Resolved folder project,
tidy and HQ setup receipts remain in Done for seven days. The completed HQ
confirm card does not compete with the next action: its canonical Done item
has a collapsed setup receipt with the workspace, schedule, and (when observed
for the current build) directory. On reload the current workspace and schedule
are read from the server; the previous setup directory is not inferred from a
possibly changed root. Both honor the results cap; a failed receipt read does
not erase healthy results.

## Connect your second brain

Source: `tasks/prd-connect-second-brain.md`; the full contract is
[second-brain.md](second-brain.md). The user's notes — an Obsidian vault found
in Obsidian's own vault list, or any Markdown folder picked or pasted — are
connected **read-only to the Personal HQ** as a source only the assistant's look
service reads. There is no project workspace, no agent access, and no chat tool
over them.

- **One name.** People read **Notes**, and the folder Ori sets up is `My Notes`
  (`scripts/check-notes-copy.mjs` guards the copy). A folder set up earlier as
  `Second Brain` keeps that name.
- **The ask.** The assistant's first message after HQ is active, while nothing is
  connected, and only while the drawer talks to the assistant: **Set up your
  notes** with **Set up my notes** as the one primary action and **Not now**;
  reading an existing folder is a quieter, read-only **Already have notes?**
  alternative where a detected vault appears as detail (see
  `docs/architecture/second-brain.md`, "The ask"). Shown
  is not answered: until the user decides it waits as a pinned Needs you card and
  a Today row (`second_brain_ask`). The `POST /api/personal-assistant/second-brain/prompted`
  receipt records the first showing once the card is actually visible. Not now
  comes back seven local days later as "Still want to set up your notes?" with **Don't ask again**, which
  declines and skips the mission. Reset Getting Started clears the ask and the
  missions, never the connection.
- **Consent first.** Before anything is read a card names the folder, says it is
  read-only, what is read, what leaves the machine (short excerpts to the named
  Default model, or "counts only" with none), and what Ori keeps (the path and the
  open items, not the notes).
- **One headline, one action.** The look reads within fixed bounds, extracts open
  items, decisions, stale notes and people without a model, and leads with one
  headline (the model's, validated, or the rules-only line) and **Add N as
  follow-ups**; everything else is behind **Show everything**. It never ends
  waiting on the user. Accepted items become `note_item` follow-ups once; a later
  look completes those finished in the notes with "Done in your notes."
- **Surfaces.** The drawer turn (a waiting result is placed once under Needs
  you); Home Today ("Reading {name}…", "Looked at {name} · N open items");
  the HQ map's **Notes** station beside Email; the Profile's Sources row with
  Disconnect; the `second_brain` fact "You keep your notes in…", sent back to
  review on Disconnect. A folder Ori can no longer find reads "Can't find
  {name}" with Choose again, with no dialog.
- **A second brain Ori set up** (#750, #757, #759, #776). **Set up my notes** asks
  "What's the main thing you're working on right now?" first, then makes a
  Markdown folder in the Workspace Directory (`<root>/My Notes`, beside the
  workspaces and `Agents/`) whose first note is that project
  (`Projects/<name>/README.md`, inside the same creation), and seeds it once with
  the user's open follow-ups, approved facts and known people; the place card says
  what it will start with from `setup_preview`, and the first headline names the
  note ("I wrote your first note: {name}."). **Open folder** and an inline preview
  of the notes Ori wrote (at most 4 KB, on request, never stored) open it without
  Obsidian, and new notes carry a 16-hex marker with Obsidian Properties hidden. After that Ori keeps it filled in: an approved
  fact or person, a confirmed or completed follow-up, a new workspace or a changed
  goal, and a saved Journal each become a note Ori marks as its own, in `Inbox/`,
  `Daily/`, `People/`, `Projects/<name>/README.md` and
  `What Ori knows about you.md`. A note the user edits, moves or deletes becomes
  theirs and is never written again; nothing is deleted or renamed; nothing is
  written on a timer. The first look says what was seeded, or that the folder is
  empty because Ori does not know the user yet, and offers a folder to show it
  first (Downloads, Music, Documents, Desktop, or any). A setup from before the
  fill-in is asked once, under Needs you, before Ori writes outside Inbox and
  Daily. A folder the user connected is never written to. The first week is four
  optional beats: a folder to learn from; names that recur in the files the user
  approved for filing (file names only, never contents) offered as reviewable
  learnings that become People notes once approved; one drawer question about the
  current project that writes `Projects/<name>/README.md` and can open Create
  Workspace with the name filled in; and, seven local days after setup, one Today
  row counting what the second brain gained, shown once. The sync's rules, the
  ledger, the consent card and the beats are in
  [second-brain.md](second-brain.md#filling-in-after-setup) and
  [The first week](second-brain.md#the-first-week).

## Surfaces and routing

Home, the Personal Assistant drawer, and Personal HQ resolve the same binding.
If it is healthy they show the chosen assistant name and route work through the
existing `/api/home-assistant/route` and execution pipeline. Contextual Help is
structurally read-only, deterministic and provider-free. It never escalates to
routing; an explicit transition opens the assistant with unsent text instead.

Home is Map-first: the Workspace Map/Tree occupies the available cockpit
viewport without an always-visible Today row. Its primary header action is
**Explore a folder** after hire; before HQ it opens the HQ confirm card, and
after HQ it starts the folder flow in the assistant drawer. **New Workspace**
stays a secondary header action and retains its full modal and Map create pad.
The empty Map and launcher link to the folder flow instead of instructing the
user to create a workspace by hand.

### The assistant drawer

`tasks/prd-assistant-drawer-redesign.md`. The Personal Assistant drawer is one
view on every page. It has no tabs.

**Geometry.** Above 760px wide it is a sheet on the right: it clears the navbar
by 12px, stops 12px above the floor and 20px from the right edge, and is 640px
wide until the user changes it. Its left edge is a resize handle
(`role="separator"`, named "Resize assistant", `aria-valuenow` in pixels):
drag it, or use Left/Right (16px), Shift+Left/Right (64px), Home and End. The
width runs from 560 to 960px, capped so the page keeps min(180px, 20% of the
viewport) on the left; the browser remembers it (`localStorage`
`ori.assistant.drawer.width`, a remembered width is clamped per viewport, never
dropped). **Expand** in the header takes min(1180px, viewport − that margin −
20px) and makes the handle inert (`ori.assistant.drawer.expanded`); Tree + Chat
borrows the same width while it is open, without changing the choice. Every
number is in the zoom-corrected viewport the panel module measures. The
launcher is hidden while the drawer is open, at every width, and gets focus
back on close. Phones (760px or narrower, or a zoom that brings the corrected
viewport there) keep the bottom sheet with no handle or Expand, and viewports
520px tall or shorter keep the taller floating card. The drawer stays
non-modal.

From top to bottom:

- **Header.** The assistant's name (a recipient menu when a workspace's entry
  agent can also be addressed); under it a **conversation menu** button whose
  text is the conversation's title ("New conversation" or the saved title).
  Its menu holds **New**, **Continue…** and a row that cannot be chosen with
  the next check-in ("Next check-in · Mon 5:00 PM", "Check-ins paused", "No
  check-in scheduled", or "Personal Assistant" until known); with the entry
  agent selected it holds New only. Then **Expand** (desktop), a **More** menu
  (an icon button named "More assistant options") holding **Watch Ori** where
  the assistant can operate the app (a switch with its hint as visible text)
  and the distinct HQ, working agreement, workspace memory, remembered-facts
  review, optional interview and Agents destinations; and Close.
- **Under the header**, only while it has something: the earlier conversations
  Continue… lists, the conversation's note, and its saved draft.
- **A region that scrolls.** On Home it starts with the Today projection: the
  status banner and any setup prerequisite, then the **Today strip**, behind
  which are **Needs you** with its count in the heading, the **brief row** and
  the **progress row**. Then the conversation.
- **The attach row**: the page's "Context · …" line at the left in small muted
  text, then a round **"+"** (named "Attach") whose menu holds **Add folder**,
  **Add link** (when the server offers it), **Tree + Chat** (with a folder
  attached) and **Review setup** (when offered), then the attached folder and
  link chips with their × buttons. With a link attached, an empty Send asks
  about it; the link chip says so in its tooltip and description.
- **The composer**, always visible at the bottom: a text box two rows tall that
  grows with its content to 160px, and Send. Opening the drawer puts focus in it
  whenever the assistant can accept work, and on the first control in the
  drawer when it cannot (the composer is then disabled). `/?panel=today` still
  opens the drawer on Home.

The menus follow the recipient menu's keys: arrows move, Enter or Space
chooses, Escape closes only the menu and returns focus to its button, Tab and
a click outside close it. The controls in them keep their ids and handlers.
At 1440×900 with nothing attached the header and composer together take at
most 200px and the conversation region at least 70% of the sheet.

Today remains a Home-owned projection for the same bound Personal Assistant.
Needs you is shown only when something is in it, leads with the next action
(an unfinished workspace build, the HQ confirm card, a folder offer that was
waiting) and collapses other requests under **Also needs you**; the server's
records and ordering are unchanged. The **brief row** ("Today's brief · ready
since 8:02 AM · Open in My HQ") is a link to the Daily Brief station; it says
ready, being prepared, couldn't be generated, or when the first one is due, and
is absent when there is no Personal HQ. The full Daily Brief is not rendered on
Home. The **progress row** ("N in progress · M done today") expands **Working
on** (with today's meetings) and **Done** in place, and is absent when there is
nothing in progress, nothing done today and no meetings. Empty sections
disappear, unhealthy sources are named once in a retryable footer, and machine
reason/status identifiers are humanized. The old
Decisions/Priorities/Remembered/FollowUps/Results JSON fields remain available
for one release but do not render as sections.

The conversation is empty until something happens: the shared work activity's
idle text is not shown in the drawer. The activity block is permanently owned
by the assistant, not shared or reparented into Help.

**The Today strip.** Needs you and the two rows sit behind one 40px line,
"Needs you · N" when something waits on the user (N counts the cards, hired
agents' reports, a waiting folder card and the queue) or "Today" while there is
a brief row or a progress row, with a Show/Hide control. When a Today source
cannot be read the line adds "· sources unavailable", so a folded strip is never
an all-clear; with nothing to show there is no strip. The strip is folded every
time the drawer opens, on desktop and on phones, so the conversation is what
shows; Show and Hide hold until the drawer closes. A link to what needs the
user, `/?panel=today` (the "N need you" line on other pages, the HQ card route,
a locked mission), opens the drawer with the strip open; `&folder=show` opens
the folder flow and leaves it folded. Opening a drawer that is already open
changes nothing. Folding only hides them, so
anything typed into a card is still there. It opens by itself once, only for
an item this tab produced: a report of a hire made from this tab's
conversation, a first look this tab started, or a folder card that left this
tab's conversation. A per-tab record (`sessionStorage`
`ori.assistant.needs.reveal`, `personal-assistant-needs-reveal.js`) claims
those when they are made, so items from other tabs, devices or earlier
sessions stay folded. This amends the earlier rule that opening the drawer
always shows waiting cards: they are counted on the strip instead. What stops
the assistant working (paused, no model, repair, not hired) keeps its banner
above the strip, and a setup prerequisite (HQ not built, a repair) shows
expanded with no strip.

Pages other than Home have no Today of their own. Their drawer reads
`GET /api/personal-assistant/today` when it opens, for the header's check-in
line and More links and for one line, "N need you", that links to
`/?panel=today`, styled like the Today strip. The line is hidden when nothing
needs the user and reads "Open Home to see what needs you" when the number
cannot be read. They show no brief row or progress row, and their Add folder
goes to Home's folder flow.

Home still keeps today's brief prepared: on load, with a Personal HQ and no
brief for today, it asks the server for one (`POST /api/personal-hq/brief/open`)
and follows the generation, so the assistant's lists and the brief row are
current without the user visiting My HQ.

This presentation adds no Personal Assistant page or route and does not change
identity, ownership, routing, confirmation, persistence, authorization, or API
boundaries.

### The Daily Brief station

The full Daily Brief is read in My HQ, in a station named **Daily Brief** (key
`daily-brief`): a building in the fourth slot of the HQ map's station column
and a row in the Stations rail, shown only for the designated Personal HQ. Its
status line is one of "Ready · 8:02 AM", "Preparing…", "Failed", "Not
scheduled", "Check-ins paused", or "No brief yet" (scheduled, nothing generated
so far). Opening it shows the brief in a panel over the map with **Refresh**,
**Brief settings** (the existing form and its recent history) and a list of
earlier briefs, which open read-only. The panel's heading line says when the
brief on screen was generated and when the next one is due.

`/workspaces/<hq-slug>?station=daily-brief` opens My HQ with the panel already
open and then leaves the address bar. The drawer's brief row, Mission 04's
**Open Daily Brief**, the "Daily Brief is ready" Action Center item and a Daily
Brief result card on Home's map all use that link. When the panel shows a
brief it tells the server (`POST /api/personal-hq/brief/seen`), which is what
completes Mission 04 for a hired assistant, and it marks the brief's result
card on the map as opened.

Read surfaces degrade safely when the binding, workspace, or agent is missing:
they return a bounded unavailable/repair state, never a fabricated identity.
The personal-assistant service is a required part of the canonical server build.

## Assistant conversations

An everyday request to the hired assistant — write this, make it warmer, give it
to me in Korean — is a conversation, not a handoff. It needs no new agent,
project workspace, connection, or setup mission.

### Which requests are conversations

`/api/home-assistant/route` returns intent `assistant_conversation` with route
mode `home_inline` only when all of these hold:

- the relationship is `active` or `paused`;
- the current request is discussion, advice, a correction, a hypothetical or
  composition, not an explicit supported action; workspace context pins the
  subject of a conversation, not an execution target;
- a build keyword, a platform name, a quotation, an earlier approval or a bare
  “yes” does not establish current creation/installation intent; uncertain
  referents need clarification; and
- no specialist agent matched it. The protected system assistant and the hired
  profile itself are not specialists for this rule.

An optional conversation reference is independently checked against current
canonical user/relationship/HQ/profile ownership before routing, using metadata
only. Ask independently validates bodies and revisions; browser history is not
accepted. A saved conversational route is not reinterpreted by old browser build
heuristics. Explicit creation opens the existing unconfirmed review.

Explicit supported actions keep their route: utility lookups, app activity and navigation,
workspace creation, and email, calendar, or app-launch requests that a
specialist can take. A composition request never forces the user to create an
agent or a connection, so "write an email to my landlord" is drafted in the
conversation when no email specialist exists and goes to that specialist when
one does. The response never names the protected system assistant as the
handler.

### Identity and scope

A conversation is one canonical `Session` in the designated Personal HQ:
`Session.FolderID` is the HQ workspace ID and `Session.AgentName` is the hired
profile's agent-store key. There is no second transcript store.

The server derives both values from the relationship on every request. The
browser supplies one thing: an opaque conversation ID, or none.

| Request | Result |
|---|---|
| No conversation ID | A new conversation. The session is created when the first turn is stored. A first turn that gets no answer, or that cannot be stored whole, leaves nothing behind: the session made for it is discarded. |
| A conversation ID in scope | That conversation continues. |
| An ID that no longer exists | Refused as `conversation_not_found`. Nothing is recreated. |
| An ID in another workspace, bound to another agent, or left behind by a replaced assistant or a changed HQ | Refused as `conversation_out_of_scope`. |
| The session store cannot be read | Refused as `conversation_unavailable`. |

A refusal calls no model and stores nothing; the user's text stays in the
composer. A conversation that is gone or out of scope is dropped by the tab, so
the next message starts a new one. `conversation_unavailable` is a failed read,
not a dead thread: the tab keeps its conversation and the retry stays in it.
The server never adopts the tab's active
session, the route context's `session_id`, an `X-Session-ID` header, the most
recent session, or a session found by title or agent display name. A rename
keeps conversations in scope because the rename already carries session
bindings to the new profile name.

Reads are validated the same way. `GET /api/home-assistant/conversations` lists
the conversations in scope and `GET /api/home-assistant/conversations/{id}`
returns one, both by canonical session and message ID. Ori Help has neither
route nor the store behind them.

### Continuation and new conversation

Each tab holds its own current conversation ID, so two tabs never share a
thread by accident. **New conversation** clears the tab's ID and any pending
confirmation. Typing `/clear` in the composer and sending it does the same,
for the hired assistant and for an entry agent, and sends nothing to a model;
the menu item shows `/clear` as a hint. It refuses while a reply is in flight
and says "Nothing to clear." when New is disabled. Any other text, `/clear
this` included, is an ordinary message. Nothing is deleted: the earlier
conversation stays in Personal HQ (an entry agent's session in Sessions).
**Continue** picks a conversation from the validated list. Every
stored turn returns its canonical message IDs, and the rendered messages carry
them, so a later action can name the exact message it means.

A turn is stored only after it is answered: the user's message, then the
assistant's reply. If the reply cannot be stored, the answer is still shown and
marked as not saved; Ori does not claim history it does not have. In an
existing conversation the user's message may already be in its history when the
reply fails to store. A turn carries no retry key, so sending a message again
after its response was lost stores that turn again; unlike a save, a repeated
turn writes nothing outside the conversation.

A conversation stores answered turns and nothing else. A request for an action
("save this draft", "remember that…", "create a workspace…"), its review or
confirmation prompt, and its outcome are shown in the panel but are not written
into the conversation. Every assistant message in a conversation is therefore a
reply the user can point at, and no stored text ever stands in for an approval.
The nonmutating workspace-proposal tool is a descriptive-reply exception: its
validated name/brief is saved as conversation text, but its ephemeral form-opening
confirmation is not stored. Reopening history does not restore a grant or create
anything; the final creator remains a separately confirmed owner.

### History is not memory

| Kind | Where it lives | Who reads it |
|---|---|---|
| Unsent input | The composer only | No one until Send |
| Conversation history | The session's messages in Personal HQ, until the user deletes the session with the existing session controls | That conversation's own turns, and whatever already reads Personal HQ's sessions (below) |
| Disposable historical context | Session-owned `assistant_conversation_checkpoints`, bound to canonical source range, ownership and mutation epoch | Only eligible bounded reads of the same conversation; not Help, other sessions, Profile, or reviewed memory |
| Long-term memory | Reviewed Personal HQ memory and the global Profile | Every eligible assistant turn |

Conversation history is never copied into reviewed memory or the Profile, never
replayed into another conversation's prompt, and never available to Ori Help.
Deleting a conversation removes its history and nothing else: a saved Ticket or
a remembered fact has its own owner and stays. Translating one message does not
change the profile language.

A conversation is an ordinary session in Personal HQ, not a private store. It
is therefore visible wherever Personal HQ's sessions already are, exactly like a
chat started from the HQ's own page:

- **Personal HQ's session list**, where it is renamed and deleted.
- **Daily Brief and the `home_sessions` tool**, which list recent sessions by
  title and opening words. A conversation's title is the first line of its
  first request, so that line can appear there.
- **Agents working in Personal HQ**, which can list the HQ's sessions and read
  their messages through the existing workspace session tools.

Nothing in this feature adds a reader, and nothing hides these conversations
from the existing ones. Keeping them out of Daily Brief or away from other HQ
agents would be a separate decision about session visibility; it is not made
here.

### Context bounds

A turn's prompt holds the system prompt, a window of the current conversation,
the current request, and the existing eligible personal context (working
agreement, Profile, reviewed HQ memory). Recent selection is at most 40 text rows with bounded message projections.
Recent history plus eligible recap and same-thread older excerpts share one
24,000-Unicode-rune answer-history allowance. The configured Default model may
select a compact, host-validated recap of complete exact role-grounded quotes
through a separate tool-free bounded call. It can fail without blocking an
ordinary bounded reply. Only a bounded older range is searched; this is not
exhaustive or cross-conversation retrieval. Earlier messages remain stored;
omission, unavailable/stale recap and bounded display are stated honestly.
See [the implemented bounds and lifecycle](assistant-conversation-context.md). Only user and assistant messages are replayed. A stored system-role message
is never replayed. A message from an imported history is not replayed as
something the user or the assistant said here: it is given to the model as
escaped reference data inside one quoting element, labelled as untrusted and
never an instruction, and its text cannot close that element.

No other workspace's transcript is injected. The read-only `home_*` tools
return counts and titles, not message text.

### No authority from a transcript

Nothing in a conversation can authorize a write — not the user's earlier
messages, the assistant's replies, imported history, or an old confirmation.
Every write is prepared and confirmed in the current request against the
current relationship, and executed only by the server's confirmed-action or
reviewed-save path. A pending confirmation or review is never stored as an
executable record and does not follow the user into another conversation. The
model has read-only tools in a conversation; it cannot save, remember,
schedule, send, or run anything.

### Model

A conversation uses the configured Default model through the existing provider
factory — the same model the relationship's `model` availability reports. When
none resolves, the turn returns the existing "choose a model" state, stores
nothing, and keeps the user's text. Ori does not switch to another provider or
to the agent profile's own settings to produce an answer.

A paused relationship still answers a direct request and keeps every
confirmation gate; it starts no routine and no background run.

## Saving a draft to the HQ backlog

**Save to HQ backlog** keeps one reply from a conversation as one Backlog Ticket
in Personal HQ. It is a reviewed, two-step action. Neither step calls a model,
and nothing a model, a transcript, or the draft's own text says can start,
approve, or redirect it.

### Review

`POST /api/home-assistant/drafts/review` takes a conversation ID and a message
ID and writes nothing. The server:

- resolves the relationship and its conversation scope, as for any turn;
- reads the chosen message from the canonical session — the browser never
  supplies the text — and accepts only an assistant reply in that conversation;
- resolves the designated Personal HQ by its stable ID, never by name; and
- returns the review: the exact message text, a suggested single-line title,
  the HQ's name and ID, the placement ("Backlog · unassigned · not
  scheduled"), the canonical Ticket limits, and one **operation ID**.

The only normalization is the canonical Ticket validators' removal of
surrounding blank space, and the review says so when it applies. Text that
exceeds a Ticket limit is shown whole with a note; it is never cut.

The typed request ("save this draft and put it in my todo list") opens the same
review for the latest reply in the conversation. It asks instead of guessing
when the request names another version, when there is nothing to save, or when
it names a workspace other than Personal HQ — a conversation draft is not
redirected into a project, and the words of the request are never captured as
the item.

### Save

`POST /api/home-assistant/drafts/save` commits the title and draft in the form —
the user's final, attested text — under the review's operation ID:

1. The relationship and the HQ are resolved again. A target that is no longer
   the designated HQ is refused as `target_changed`.
2. An earlier attempt of this same save is looked up. If it exists, its Ticket
   is returned and nothing is written.
3. Otherwise the source message is validated again and one Ticket is created
   through the canonical Ticket service: Backlog, source `assistant`, title and
   description as reviewed. It has no assignee, no schedule, no due date, and
   is not runnable. No Note, memory fact, agent, or workspace is created.

### One save, one Ticket

The Ticket itself is the durable record of the save. Its immutable source key is

```text
assistant-draft:<conversation id>:<message id>:<operation id>:<payload digest>
```

where the digest covers the target workspace and the normalized title and body,
each hashed with its length so no field's content can pass for a field
boundary. The key holds references and a fingerprint, never content. There is no
operation table, no stored review, and no second copy of the draft.

| Attempt | Result |
|---|---|
| Same operation, same content (double-click, retry, retry after restart) | The first Ticket, `created: false` |
| The same, after the Ticket was edited or promoted | The same Ticket as it is now, `changed_since: true`; nothing is overwritten |
| The same, after the source conversation was deleted | The same Ticket; a deleted chat does not turn a completed save into "not saved" |
| Same operation, different content, target, or source | Refused as `operation_conflict`, naming the Ticket already saved |
| A new review of the same message | A new operation and a new Ticket |
| The Ticket was deleted, then the save is retried | A new Ticket: a deleted Ticket leaves no evidence, and retrying is a new save |

The replay lookup and the insert share the workspace's atomic update, so
concurrent attempts settle on exactly one Ticket. The browser sends the same
operation ID on every attempt of a review and never mints another to get past a
failure.

### Outcomes the user is told

- **Saved**: read back from the Ticket — its number, state, owner workspace,
  and a link (`/workspaces/<slug>?ticket=<id>`). "Unassigned and not scheduled"
  is stated only when the Ticket shows it.
- **Not saved**: a validation or refusal response, or a failed write after
  which a read confirms nothing was stored. The form keeps the user's text.
- **Unknown**: no response arrived, or the write failed and what is stored
  could not be read. Ori says it could not confirm the save and offers the same
  save again; it does not claim success or failure.

A failed write is reported from what is stored, not from the error: a write
that failed after the Ticket was persisted is reported as saved, with that
Ticket. The same holds for an update. A storage error's own text is logged and
never shown.

Ori cannot deliver reminders. A save request that also asks for one opens the
review with that limitation stated and saves without a reminder; a reminder
request alone gets the limitation and no promise.

### Resuming a saved draft

A saved draft is found by its canonical Ticket ID. There is no draft catalog,
no title search, and no "most recent session" guess. The link between a Ticket
and its conversation is the Ticket's own source key, read and re-validated
every time.

A conversation can have several saved drafts, and each saved reply keeps its
own "Saved as #n". The one a tab is *working on* — the draft a turn reads and
**Update saved draft #n** names — is the one it already had, or, when a
conversation is reopened in a tab that had none, the one saved from the latest
reply. The number is always shown before anything is updated.

| Starting from | What happens |
|---|---|
| The conversation (**Continue…**, or a reload in the same tab) | `GET /api/home-assistant/conversations/{id}` also returns `saved`: the Tickets saved from that conversation, each with its message ID, state, version, and link. The reply it came from is labelled "Saved as #n". |
| The Ticket in Personal HQ | The Ticket detail offers **Continue this draft with your assistant** (`/?assistant_draft=<ticket id>`). `GET /api/home-assistant/drafts/{ticketID}` returns the Ticket as it is now and whether its conversation can still be opened. |

Opening either one only reads. It calls no model, runs no task, and changes no
Ticket.

The saved copy and the conversation are separate sources and neither is changed
to match the other:

- `matches_source: false` — the saved text is no longer the reply it was saved
  from (edited in Personal HQ, or updated since). The label says so. The field
  is absent when that reply could not be read (the conversation is gone, or the
  reply is older than the messages read): not compared is not "changed".
- `newer_replies` — replies after the saved one. They are not part of the saved
  item until the user updates it.

While a tab is working on a saved draft, each turn names it by Ticket ID. The
server reads its current title and text for that turn and gives them to the
model as bounded, untrusted reference data, so "make my saved draft shorter"
works from what is stored now. A turn never writes the Ticket. A draft that can
no longer be read is reported and the turn runs without it.

If the source conversation was deleted, the Ticket still opens. Ori says the
conversation is gone and offers to start a new one about the saved draft; the
user chooses. The deleted conversation is never recreated, and deleting a
conversation never deletes a saved Ticket or a remembered fact.

### Updating a saved draft

**Update saved draft** is a second reviewed action on the same Ticket.

- `POST /api/home-assistant/drafts/{ticketID}/review` writes nothing. It
  returns the text saved now, its version, a digest of that title and text, and
  the proposal: the chosen reply, with the current title kept unless the user
  changes it.
- `POST /api/home-assistant/drafts/{ticketID}/update` applies the reviewed
  title and text through `TicketService.Update`. It must name what was
  reviewed — the version (`if_version`) and the digest (`if_digest`). Both are
  required; there is no unversioned or unreviewed update.

The version catches every canonical change. The digest is there because some
older editors (the task routes, the markdown sync) rewrite a Ticket's text
without moving its version; with the version alone, a review from before such
an edit would overwrite it.

It changes the title and the text. It cannot change state, owner, assignment,
due date, schedule, or provenance, and it never creates a Ticket.

| Situation | Result |
|---|---|
| The Ticket was edited, promoted, reordered, or otherwise changed since the review — by version or by content | `saved_draft_changed` with the current Ticket. Nothing is overwritten; the user's proposal stays in the form and is reviewed against what is saved now. Reordering the backlog moves every Ticket's version, so it also makes an open review stale: the check fails toward asking again. |
| The same update is sent again after it landed (a lost response) | Recognized from the Ticket itself — exactly the reviewed text at exactly the next version — and reported as already applied. Nothing is written twice. |
| The Ticket was deleted | `saved_draft_not_found`. It is not restored, and the update does not become a new save. |
| Work has started or the Ticket is closed (In Progress, Review, Done, Cancelled) | `saved_draft_not_editable`. It is edited in Personal HQ. Backlog and Ready drafts can be updated. |
| Personal HQ was replaced | The old HQ's Ticket is not reachable through the new one. |
| The Ticket is not a saved draft | Not found: this path cannot read or edit ordinary Tickets. |

## Remembering a fact from a conversation

**Remember…** is a third action, separate from the conversation and from
**Save to HQ backlog**. A draft is kept as a backlog item; a fact is one line
the assistant may use again later. Neither one does the other's job, and
neither sets a reminder.

It adds no store, route, or rule of its own. The save is the existing explicit
reviewed-memory action described under
[Reviewed Personal HQ memory](#reviewed-personal-hq-memory-532):
`POST /api/personal-assistant/knowledge/explicit` with the current assistant
state version, one retry key per action, an existing category, and the exact
wording. The same line is then edited or forgotten on the remembered-facts page
(`/profile#personalHQKnowledge`).

### Opening the review

The review opens from **Remember…** on any stored message, or from a typed
request in the conversation ("remember this", "remember that …"). Opening it
is local: nothing is requested from a model, written, or queued as a
suggestion, and a typed request is not stored as a conversation turn.

What the review starts with:

| Chosen context | Starting text |
|---|---|
| "remember that _statement_" | The statement, editable. |
| A short statement the user wrote themselves | That statement, editable. |
| A reply the assistant wrote (a greeting, a draft, an example) | Empty. A generated reply is never offered as a fact. |
| The user's request or question ("write…", "translate…", "when is…?") | Empty. |
| "remember this" with nothing stated | Empty: the user says what to remember. |

A date-bound subject with no date in the chosen message (a birthday, an
anniversary) gets a hint that the date is missing. Ori never supplies one: a
date the model used in an example is not a fact, and a birthday the user did not
give stays unknown. Translating a draft is not a language preference; only an
explicit preference statement reaches the existing global-profile confirmation,
which is unchanged.

### Saving

The review shows the exact wording, the destination (Personal HQ memory), the
kind of fact, and the UTF-8 byte count against the existing 500-byte limit.
Choosing **Remember this fact** is the user's approval of that wording; nothing
else is. Text over the limit, blank, multi-line, padded, or secret-like is
refused whole and stays in the form — it is never cut to fit.

| Situation | Result |
|---|---|
| Saved and read back | "Remembered in Personal HQ", with a link to review, edit, or forget it. |
| The exact wording is already remembered | Reported as already remembered. Nothing is added. |
| The response was lost, or the save could not be confirmed | The canonical list is read. If the fact is there it is reported as remembered; otherwise the user is told it could not be confirmed, and the same save — same retry key — can be sent again without being applied twice. |
| The assistant's state changed while the review was open (a pause, a rename, a rebuilt HQ) | The review is bound to the state version the panel had loaded when it opened. A save against a state that has since moved is not sent: the user is told once, the wording stays in the form, and saving again is their choice against the current state. The server independently refuses a save that names an older state version. |
| Personal HQ memory cannot be read, or will not take the fact (queue full, needs repair, no HQ) | The reason the memory service gives is shown as given; the wording stays in the form. |

A remembered fact creates no Ticket, follow-up, schedule, or notification, does
not change the global profile, and adds nothing to the conversation. Editing or
forgetting it on the remembered-facts page changes reviewed memory from then
on. It does not edit history: a conversation in which the fact was said still
shows it, and continuing that same conversation still includes its own earlier
turns. History is never turned back into a remembered fact, so forgetting is
not undone by an old transcript, and that conversation's messages are not
replayed into any other conversation.

A paused assistant follows the same canonical service: the user can still
remember a fact, and — as for all reviewed memory — a paused assistant is not
given those facts as context. Saving never calls a model, so it does not depend
on one being configured.

## Delegation and ownership

The personal assistant owns intake and remains the user-visible delegator.
Delegation reuses existing workspace routing, specialist selection,
confirmation, execution, and receipts. A delegated run preserves:

- personal-assistant requester identity;
- target workspace and specialist agent identity;
- source request/trace/run IDs;
- confirmation and risk policy; and
- a user-visible result or failure receipt.

Delegation never grants extra tools, changes filesystem scope, bypasses
confirmation, or impersonates the specialist. Cross-workspace work remains
owned by the target project workspace. Personal HQ records only links and
status needed to explain the handoff.

## Fixed commitment and Journal rules

The first-assignment preview classifies before any save:

- an explicit fixed commitment with an actionable title and due date/time maps
  to one due-dated Personal HQ **Ready** Ticket;
- a time-only statement with no actionable title maps to one
  `needs_decision` Follow-Up;
- ambiguous text remains in preview with an explicit choice and creates nothing;
- every preview names the target record type, owner, due value, and source; and
- apply refuses a changed payload/hash so the user can never confirm one mapping
  and save another.

The Journal specialist is retired. Nothing handed it work: the end-of-day
journal (`personalhq.JournalService`, the Updates and Notes buttons, Mission 07)
drafts and saves without any agent. New HQs are built without it, and an
upgrade never offers it. An HQ built before the retirement keeps its Journal
with unchanged permissions as the user's own agent: the upgrade preview lists it
under "Your other agents", the Roles roster shows it under "Also here", and the
Advanced roster still labels it **Assistant support**. It is never silently
removed. Because that label is applied by name, no hired assistant may be named
Journal (`personalhq.LegacyJournalAgentName`).

## Personal HQ data boundaries

Canonical stores remain authoritative:

- project work uses workspace Tickets and keeps ticket source provenance;
- commitments use Follow-Ups: `user_id` scopes access, `workspace_id` is the
  canonical operational owner, and source fields preserve creation provenance;
- direct first-assignment Follow-Ups remain Personal-HQ-owned, while follow-ups
  captured for the built-in Email Ops path remain Email-Ops-owned;
- Today and Daily Brief may project authorized active/reopened HQ and Email Ops
  rows under the saved selected/all/future-workspace scope, but cannot mutate
  them; lifecycle actions remain on the owning workspace's management surface;
- preferences and identity facts use User Profile fields;
- workspace-specific operational facts use that workspace's `MEMORY.md`;
- Daily Brief uses its existing durable configuration/revision stores; and
- source integrations continue to enforce their existing consent gates.

Project work must not be duplicated into Personal HQ. Follow-ups may link to a
project Ticket but are not moved into it. An HQ projection is likewise not a
second commitment: the original Follow-Up ID, owning workspace, source
provenance, and lifecycle remain canonical. Authorization is deliberately
bounded to the designated HQ plus active, current-user workspaces with built-in
`email-ops` template provenance; this is not a generic specialist framework.
Assistant profile edits must preserve stable IDs and pass existing
free-text/secret validation. Memory writes use
`ValidateMemoryText`, fixed workspace roots, and atomic `0600` persistence.

### Reviewed Personal HQ memory (#532)

The designated HQ's `MEMORY.md` remains the sole current-value owner of
reviewed operational facts; global identity and communication preferences
remain in `userprofile`. A schema-versioned
`<HQ>/.ori/personal-assistant-knowledge.json` sidecar in the **validated HQ
folder** holds proposal state, bounded review-revision text/evidence,
revision hashes, canonical target references, admission counts, suppression
keys and retry/recovery receipts. Reviewed plaintext is retained only for the
lifecycle and scrubbed on Forget; it is not a second active-fact store. Each
read and write verifies the current local user, hired assistant's owned profile,
relationship version/state, designated HQ folder and entry-agent instance.
Paused assistants may review metadata but do not receive these facts in context.
A missing/foreign/corrupt sidecar cannot be treated as approval.

Suggestions are inert until the user approves exact wording; an edit to a
candidate is still only a candidate. Source approval first prepares an inert
sidecar operation, then compares and writes the exact canonical revision, then
verifies and finalizes the approved state. Edit, suspension and Forget use the
same exclusion-before-canonical-mutation ordering. Retries check exact
request/revision receipts and resume an interrupted operation rather than
appending a second fact. Outside changes, ambiguous duplicate lines, stale
profile fields and changed folder/ownership return a conflict or an unavailable
state; Ori never restores a remembered previous value over outside edits.
Reject/Forget leave semantic suppression markers and normalized one-way
text hashes for prior reviewed revisions even after proposal plaintext is
scrubbed. The server-owned generic `memory_write` path holds the HQ lifecycle
lock while it checks current review revisions and hashes **and** appends the
canonical operational line; Forget cannot interleave its exclusion between
those two actions. It prevents an agent from adding a duplicate candidate or
resurrecting an exactly matching rejected/forgotten line as ordinary memory;
separately confirmed user re-entry stays available. It cannot infer
arbitrary paraphrases, and a concurrent external full-file write remains a
canonical outside edit, not a reviewed approval. The three-new-proposals-per-rolling-24h and six-pending
limits share one sidecar across saved-app and File Janitor sources. Explicitly
confirmed user facts do not consume that proposal quota and can be deliberately
re-entered after Forget; an automatic source observation cannot re-propose a
forgotten meaning. Forget removes an exact Ori-managed canonical line when it
still matches; if a user changed it outside review, the old managed revision is
excluded but the changed text is **not** deleted behind their back. This is not
a whole-file erasure or control of other copies, backups or legacy memory.
The pre-existing workspace-memory overview shows only ordinary legacy entries,
labels their origin as unverified and distinguishes an optional recorded entry
date from an observation time; managed HQ markers (including a prepared
interrupted Forget still on disk) appear only through the binding-validated
review dossier, never as a second active legacy fact. The global profile editor
remains the source of existing identity/preference values; it does not invent
per-field source or observation dates for earlier records. Explicit global
response-style, units and language edits/Forgets on that form can use
`PATCH /api/user/profile` with the current SQL profile version and exact old
field value. New one-field wording must pass `workspace.ValidateMemoryText`
unchanged (one line, 500 UTF-8 bytes, no secrets/control/bidi text); an empty
value explicitly clears the field. It changes only the allowlisted canonical
preference via CAS,
without a new HQ fact, tombstone, owner selector or fabricated approval date;
a different or empty current value excludes the interview's old receipt from Today.
The existing global agent `profile_set` tool remains available, but a
server-owned guard denies an exact completed-interview preference when the
current canonical field no longer matches; this applies even if the tool is
called from another workspace. Its multi-field write uses the guarded SQL
version so a concurrent user Forget conflicts rather than restoring a prior
value. Different new preferences and unrelated About writes remain supported.
An absent/corrupt sidecar is indistinguishable from a lost receipt and makes
agent preference writes fail closed for a hired HQ; unrelated About writes and
explicit user profile editing remain available. Before hire/HQ setup, legacy `profile_set` behavior remains.
Legacy unversioned profile `PUT` remains available to explicit clients; neither
this guard nor an old hash proves a *new* review. SQL-owned per-field generations
ensure even an identical user re-entry after a clear cannot inherit the old
interview confirmation or its date.
The pre-existing whole-profile `PUT` remains available for legacy unversioned
callers. The current editor now includes its last-read `updated_at`, so that
form uses an atomic full-row version check instead of bypassing a stale
single-field conflict; it leaves unsaved input intact on HTTP 409. Older
clients that omit the version retain their original `PUT` behavior.
Manual full-file and existing Memory-tab editing remain available; there is no
new full-file editor. Generic memory reads/prompts omit managed marker lines;
only the server-owned reviewed reader can put a current, canonical, eligible
revision into authorized hired Home and bound HQ chat/task contexts. Native CLI
runs without a verified hired principal continue to receive **no** managed
facts. Other workspaces and Ori Guide never inherit this HQ projection.

The assistant drawer's More menu, the hired assistant's global agent page, the current
Personal HQ workspace and its bound entry-agent page link to
`/profile#personalHQKnowledge` and the optional interview.
The workspace/agent links require a current hired, correctly bound and available
HQ/entry identity; a bare portable marker or same-name foreign agent does not
inherit them. The dossier API still validates authorization independently.

Saved-app and Janitor *inferred candidates* can only approve to canonical HQ
`MEMORY.md`; there is deliberately no browser/agent route to approve an
inference into the global profile. Existing allowlisted global preferences are
edited or cleared by the user via the profile form, or saved after the
interview's exact explicit review through one-field SQL CAS. The sidecar's
profile-target Forget recovery primitive is defensive for a previously
recorded target, not a new producer or a source-consent shortcut.

The optional three-question interview is offered only after a successful HQ
activation. It runs as a modal wizard, one question per step, opened in place
from every entry link and from the `/profile#personalHQInterview` deep link;
drafts stay in the browser's `sessionStorage` until saved. Read and defer do not
save answers. The user can skip every row or edit its text, category and
destination before an explicit **Save** on the final review step.
HQ rows cross the existing `MemoryService.Remember` validation/authority
boundary and its reviewed-HQ journal seam; a selected global communication
preference uses a one-field `userprofile` compare-and-swap, with per-row saved
receipts so a partial save can be reviewed and retried after restart without
clobbering later profile changes. For a changed global preference, a bounded
sidecar prepare record stores only the before/after value hashes and the exact
server-chosen SQL version before attempting the field CAS; a retry verifies
both that version and the current value before finalizing a lost receipt.
Identical wording written by an outside editor at a different version is a
conflict, not an interview save. A fresh explicit final review can supersede
an uncommitted prepare record without altering previously saved rows. Unsaved
drafts live only in the browser.

**Answering the first question with a folder.** Question 1 ("What's the main
thing you're working on right now?") offers the same chooser as Home's "Show me
a folder" above its answer box: the known-folder chips and, where the native
dialog can run, **Pick a folder…** and **Pick a file…**. Choosing one calls
`POST /api/personal-assistant/knowledge/interview/suggest`, which:

- accepts exactly one of a chip id, `picker` or `file`, and refuses every other
  field with `400`. The browser never sends a path; a folder arrives as a chip
  id or through the dialog that runs on the server.
- runs the one existing scan (`FolderDigestService.ScanChip`, `ScanPicked`,
  `ScanPickedFile`). It reads file names, types and dates only, opens no file
  and calls no model.
- returns only proposed wording, for example "Thesis, a LaTeX manuscript", with
  up to three alternates when the folder holds more projects. A dump, an empty
  or unclassified folder, and a whole collection give no suggestion and a plain
  message instead.

A folder feed fills in the answer and nothing else. It creates no workspace and
saves no fact: the wording becomes a fact only through the wizard's own Save,
exactly like a typed answer (source `explicit`). The user's typing is never
overwritten; when the box already holds their own text the suggestion waits as
a "Use …" button. Only question 1 is prefilled: a folder cannot say how the
user wants to be talked to, and the folder source is barred from naming people
or routines.

The scan has one side effect the wizard states under the chooser: because it is
the ordinary scan, it records the folder's offer, so the setup suggestion is
waiting on Home afterwards and an offer already pending there becomes "later".
A scan alone does not complete the "Show your assistant a folder" mission; an
accepted outcome on Home still does.

`GET /api/personal-assistant/knowledge/interview` stays a pure read (no scan, no
write, no promotion of a queued offer) and may add two optional fields.
`suggestion` words an offer still waiting on Home (pending or "later"), so a
folder shown earlier prefills question 1 on a fresh open; a stored draft always
wins over it. `remembered_project` is the current text of the newest project
fact approved from a folder: it is named in the question's hint and the box is
left empty.

The snapshot and a scan started in the wizard word their suggestion through one
function, so they cannot disagree about what is worth proposing:

- A project already remembered from a folder is never proposed again. The
  folder's next project takes its place; when every project is remembered the
  wizard says so instead of "I couldn't tell".
- "Remembered" is the dossier's own test (`ReviewItems`): the source still
  revalidates and the canonical line still matches. A fact the dossier shows as
  needing review is not claimed as remembered, and its project may be proposed.
- A project the user declined on Home is not brought back by an older offer
  about the same folder that was set aside for later.
- A whole Downloads, Documents or Desktop is never the answer. A file picked
  straight out of one makes that folder the scan's project; the wizard then
  asks the user to type instead.

Two limits are accepted. A folder confirmed in the interview and later set up on
Home leaves two similarly worded project facts, one `explicit` and one
`folder_scan`. And drawing the chooser reads `GET
/api/personal-assistant/folder-digest`, the same read Home's card makes, which
can bring a due "later" offer back to pending; opening the interview therefore
has the effect of opening Home on the offer queue, and no other.

Today reads only currently eligible reviewed priorities/work-style facts and
completed, unchanged global preference receipts. A SQL-owned monotonic
per-field generation (migration 63; no copied values) ties each receipt to the
exact canonical preference: unrelated profile edits preserve its review date,
but clearing/re-entering identical wording through PATCH, legacy PUT or an
outside SQL writer advances the generation and cannot inherit an older
confirmation. Existing receipts lacking this generation fail closed. The date
shown for an eligible preference is the saved row receipt, not the profile's
last-write time for unrelated fields.
It may link one already existing next action. It creates no task, Follow-Up, brief revision, account,
scan or model call. Missing or failed reads appear as empty/partial/unavailable,
never as confirmation of absent work.

Saved-app suggestions read only durable onboarding evidence with its actual
observation time, never a fresh app detection or an automatically persisted
manual scan. File Janitor suggestions require three distinct verified,
user-approved applied moves for one category and one approved root generation
in a currently owned, built-in Janitor workspace inside the HQ's Daily Brief
scope. The adapter checks approved folder/directory/MCP read permissions and
passes fixed-label action IDs/counts/times, not names, paths or contents.
A reviewed context read checks source support twice and then rereads the
sidecar's ledger version: Forget/suspension can exclude a fact between its
first sidecar snapshot and the final source check while the old canonical line
is still present. A changed ledger version omits that in-flight section rather
than returning a fact withdrawn mid-read.
A current, explicit failed required folder/MCP read check makes the dossier
source card `revoked` (missing or revoked access); an unknown root, malformed
status, failed journal read or changed ownership/scope remains `unavailable`,
not an authorized empty source. Neither state permits a suggestion or prompt.
Email/Calendar source cards display bounded server-owned capability CanRead,
CanPropose-in-existing-workflows and confirmation copy as inert text. A
connection setup nudge appears only while not configured or revoked; a ready
Calendar connection yields an honest empty routine section rather than a
connect prompt. Neither card claims reviewed-memory learning from #533/#534.
A successful **`UndoDone`** removes supporting evidence; `UndoneAt` alone does
not, because a failed undo may set that timestamp. Durable apply/undo
notifications are best-effort; a fresh evidence read must exclude stale support
even if the notification failed. A verified contradiction suspends the
canonical fact into **Needs review** before reuse. Reconfirmation requires an
exact current revision and fresh acknowledged three-action checkpoint; a
previously reviewed undo cannot suspend that checkpoint again, while a later
successful contradiction can. Changed scope/root or missing/pruned evidence
never proves a reversal and cannot silently authorize an old source fact.

Public review routes under `/api/personal-assistant/knowledge` use current-user
resolution, bounded JSON, item IDs, state/item versions and retry keys. `GET`
reads the ledger (no candidate generation); POST-only bodyless `check-saved-apps`
and `check-janitor` read authorized existing evidence to propose. An explicit
fact save, item approve/reject/edit/forget/reconfirm, and interview read/defer/
save are separate actions. An interrupted prepared Forget has a bodyless
`POST .../knowledge/{item_id}/resume-forget`: the server reuses its stored retry
key and exact canonical target, and refuses if that target changed. A separate
bodyless `POST .../knowledge/{item_id}/resume-operation` continues only an
already-confirmed prepared approval, edit or host-verified contradiction
suspension using the stored reviewed revision and operation key; source
approvals revalidate current authority, and edits/suspension compare the exact
canonical target before changing it. Neither route accepts browser text or a new
retry key; a mismatched operation kind cannot be cast into the other action.
Other intermediate records remain excluded from context until recovered.
No endpoint accepts a browser-supplied owner, root,
source observation or arbitrary proposal. Validation errors are bounded;
conflicts require refreshing exact current values. A durable canonical save
with a lost HTTP response must be reconciled by retry or read, not reported as
an unsaved fact. This feature adds no calendar/email producer, new provider
integration, change to Assistant Program learning, plugin installation or
source-permission expansion; #533/#534 remain separate work.

## Privacy, permissions, and telemetry

Hiring and delegation never expand authority. Effective tools, grants,
filesystem roots, native MCP policy, confirmation requirements, and provider
credentials are inherited from existing workspace/runtime boundaries.
Cross-workspace reads use approved connectors and scopes only.

Logs and telemetry contain stable IDs, statuses, counts, durations, route types,
and bounded error classes. They exclude prompts, generated answer text, memory
contents, profile free text, credentials, source document contents, and
absolute paths.

Hire and HQ quest lifecycle events — hire completed, HQ quest started, HQ quest
deferred, HQ setup started, HQ activated — carry only closed state names, stable
IDs, counts, durations, and reason codes. They never carry assistant names, HQ
names, Daily Brief schedule fields, mandate text, paths, or quest copy.

## Failure and recovery semantics

- Profile creation failure leaves no relationship and keeps the hire retryable
  under the same request ID.
- Profile created but relationship finalization failed reports a bounded partial
  and resumes to the same profile; it never adopts a same-named profile it does
  not provably own.
- Workspace creation failure leaves the relationship in `needs_hq` with no HQ
  linkage and keeps the quest retryable.
- Failure after workspace creation records that workspace in the provisioning
  binding so retry can resume rather than duplicate it.
- A hired profile that is the current relationship is protected from ordinary
  single and bulk delete and from ordinary rename while HQ is missing, with an
  actionable Build HQ / relationship-management response. Unrelated unattached
  agents keep their current rename and delete behavior.
- A missing or trashed HQ returns `workspace_unavailable` and repair actions.
- A missing entry agent returns `assistant_unavailable`; recovery requires an
  explicit replacement or a deterministic ID-preserving repair.
- A stale display name is reconciled from the bound agent instance without
  changing identity.
- Repeated requests with the same idempotency key return the original result.
- Restart rehydrates the binding from durable storage before universal surfaces
  advertise the assistant as available.
- If the relationship row is absent, recovery enumerates bounded evidence only:
  owned orchestrator profiles, Personal HQ presentation IDs, ownership,
  designation, entry-agent instance IDs, Daily Brief ownership, and user ID.
  Names, prompts, model settings, tools, credentials, and arbitrary workspace
  metadata are not recovery evidence.
- Exactly one valid owned profile may be recovered. A profile without HQ can be
  reconnected into `needs_hq`. A complete HQ is accepted only when every stable
  identity and owner agrees, and it is restored as `paused` so a database reset
  never silently re-enables proactive routines.
- Missing required evidence, multiple candidate profiles or HQs, a foreign
  owner, stale designation, mismatched entry agent, or mismatched Daily Brief
  owner projects `relationship_recovery_blocked`. Automatic repair and hire are
  both unavailable; Ori never guesses by display name.
- A blocked recovery is explained, not guessed at. The diagnosis names the first
  failed check (`profile_missing`, `profile_duplicate`, `profile_incomplete`,
  `profile_role`, `designation_without_hq`, `hq_duplicate`, `hq_marker_invalid`,
  `hq_foreign_owner`, `assistant_mismatch`, `designation_mismatch`,
  `entry_mismatch`, `brief_missing`, `brief_mismatch`) and offers only fixes
  derived from the evidence it read: point the HQ marker at the one assistant
  profile, keep one of several marked profiles or HQs (the others lose only
  their marker), designate the marked HQ, mark the HQ's orchestrator lead as the
  assistant, rewrite a damaged profile marker, create schedule-off Daily Brief
  settings, or clear a designation whose workspace has no HQ marker. The user
  chooses and applies each fix; HQ markers are written to both the database and
  `workspace.json` so a rebuilt database does not bring the disagreement back.
  Foreign owners, a mismatched lead agent, a non-orchestrator profile, and
  another owner's brief settings have no automatic fix.

## Test matrix

The package/API/browser suites must pin at least these cases:

| Case | Expected projection / invariant |
|---|---|
| Fresh state file | `needs_hire`, default field “Assistant” |
| Existing state file without a relationship or PAF provenance | `needs_hire`; no cohort marker or migration gate |
| Missing relationship with one owned profile and no HQ | `repair_needed` / `relationship_recovery`; repair restores `needs_hq` without creating a profile |
| Missing relationship with one fully matching owned profile and HQ | `repair_needed` / `relationship_recovery`; repair restores the same IDs as `paused` without creating a profile or workspace |
| Missing relationship with ambiguous or contradictory PAF provenance | `repair_needed` / `relationship_recovery_blocked`; no automatic repair and no hire |
| Blocked recovery, HQ marker names an earlier hire | diagnosis `assistant_mismatch` with one recommended `link_hq`; applying it rewrites the marker in both stores and reconnects `paused`, creating nothing |
| Recovery fix reviewed against changed evidence | `409`; nothing written |
| Active binding | same chosen identity on Home, the Personal Assistant drawer, and HQ |
| Active binding with no model | “Hired — choose a model to chat”; deterministic assignment/brief actions enabled |
| Paused binding | reads/profile edits allowed; proactive runs suppressed |
| Missing/foreign HQ or missing bound agent ID | `repair_needed`; no name-based fallback and no memory leakage |
| Help request | deterministic response or honest miss/error; zero provider, routing/execution calls or PAF/Ticket/follow-up/brief mutations in every relationship state |
| Fresh confirmed hire | one owned global profile; `needs_hq`; zero workspaces, zero HQ designation, zero Journal profile, zero Daily Brief config |
| `needs_hq` projection | named identity readable; Personal HQ, agent instance, and Daily Brief `not_configured` with reason `hq_not_built`; `next_action` is `build_hq` only |
| Quest opened, site selected, or modal opened | no workspace, designation, brief, or quest completion; Build My HQ still featured |
| **Do this later**, then resume | quest recorded skipped; Build My HQ / Resume mission still prominent; resume re-enters at step 1 |
| Ori closed during the walkthrough | presentation pauses; quest is neither skipped nor completed |
| Confirmed Map HQ build | one relationship, one global hired profile reused as entry agent, one HQ, one entry instance, zero Journal instances, one Daily Brief config, zero Personal Chief of Staff |
| Personal HQ upgrade preview or apply, or the Roles roster, on an assistant-built HQ | the hired entry agent fulfils the Chief of Staff role; zero Personal Chief of Staff and zero Journal added or offered; an older HQ's Journal is kept and listed as the user's own agent |
| Duplicate hire/apply or HQ setup request | same IDs/refs; one HQ, one assistant, one canonical record |
| HQ setup replay with a changed payload, or stale version | `409`; no second workspace and no partial overwrite |
| Pre-amendment active/paused relationship | unchanged byte-for-behavior; never replays the HQ walkthrough |
| Pre-amendment incomplete auto-HQ operation | resumes through its old safe path or reports bounded repair; never duplicates a profile or workspace |
| Hired profile before HQ exists | ordinary single/bulk delete and ordinary rename refused with a Build HQ action; unrelated agents unaffected |
| Quest with no model configured | every step still works; no `/api/ori-guide` or provider call |
| Fixed actionable commitment | due-dated HQ Ready Ticket shown in preview before save |
| Time-only commitment | `needs_decision` Follow-Up shown in preview before save |
| Journal presentation | new HQs have none; an older HQ's Journal is hidden in hire/Home and labelled “Assistant support” in the Advanced roster |
| Rename/restart | stable assistant/instance/workspace IDs; new display name everywhere |
| Drafting request, then “make it warmer”, then “give it to me in Korean” | one conversation, one canonical Session in Personal HQ; no workspace, agent, Ticket, or fact created by drafting |
| Conversation ID from another agent, another workspace, or the browser's chat session | refused; never adopted, never listed, nothing answered against it |
| Request with no model configured, or a failed turn | truthful refusal; nothing stored; the typed text is returned to the composer |
| Opening or cancelling the draft review | zero Tickets |
| Confirmed draft save | one unassigned, unscheduled Backlog Ticket in the current Personal HQ holding the exact reviewed text |
| Same save repeated (double click, retry, restart) | the same Ticket; `created: false` |
| Same review ID with a changed title or text | `409`; nothing written |
| Reopened saved draft | read only; the Ticket's version is unchanged |
| Update reviewed against an older version, or against text an editor rewrote without moving the version | `saved_draft_changed`; the outside edit is kept and the proposal stays in the form |
| Update with no reviewed version or no reviewed digest | refused; nothing written |
| Write that fails after the Ticket was stored | reported as saved (or applied) from the stored Ticket; a failure whose outcome cannot be read is reported as unconfirmed, never as "nothing was saved" |
| First turn of a new conversation that cannot be stored whole | the answer is shown as not saved; no empty or half-stored conversation remains |
| Literal backlog capture naming another workspace ("add the pricing rewrite to the backlog in Thesis"), in or out of a conversation | that workspace's existing confirmation; never taken for a draft save |
| Fact review opened, then the assistant's state changes | the save is not sent; the user is told and chooses again |
| Update of a deleted, started, closed, or ordinary Ticket | refused; never restored, never turned into a new save |
| Saved draft whose conversation was deleted | the Ticket still opens; a new conversation starts only when chosen; the deleted one is not recreated |
| **Remember…** on a reply, a request, or “remember this” | review opens empty; no model call, no stored turn, zero facts |
| Message about a birthday with no date | a hint that the date is missing; no date supplied |
| Confirmed fact | one approved explicit fact in reviewed HQ memory; zero Tickets, follow-ups, schedules, or profile changes |
| Fact over 500 UTF-8 bytes, multi-line, padded, or secret-like | refused whole; never cut |
| Fact save repeated under the same key, or the same wording again | one fact |
| Fact save whose response is lost | reported as unconfirmed, not as saved or failed; the retry reuses the same key |

The conversation, draft, and memory rows are pinned by the handler and service
tests in `internal/agenthttp`, `internal/workspace`, and `internal/server`, and
in a browser by `tests/personal-assistant-drafts.spec.ts`. That spec has two
groups: one with no mocks against real Sessions, Tickets, and facts, and one
that mocks only the model's reply to check the panel. Neither proves what a
model writes.

## Canonical onboarding evidence

The first-run checkpoint is exercised against a temporary data directory with
the ordinary server launch; no feature flag is required:

```bash
ORI_DATA_DIR="$FRESH" go run ./cmd/server --port "$PORT" --no-browser
curl -s "http://127.0.0.1:$PORT/api/personal-assistant"
curl -s -X POST "http://127.0.0.1:$PORT/api/onboarding/reset"
curl -s "http://127.0.0.1:$PORT/api/personal-assistant"
```

Without `ORI_DATA_DIR`, `go run ./cmd/server` uses the ordinary `./ori-data`
profile and produces the same onboarding state.

Fresh state and an onboarding reset both resolve to the same bounded state:

```json
{"before":{"state":"needs_hire","next_action":"hire","model":{"status":"not_configured"}}}
{"after_reset":{"state":"needs_hire","next_action":"hire","model":{"status":"not_configured"}}}
```

Model absence remains an independent capability flag rather than a fabricated
assistant failure.

### Settings Reset behavior

Settings Reset remains selective and always requires an application restart.
Its exact Personal Assistant Foundation effects are:

| Selected category | PAF effect after restart |
|---|---|
| Settings | Removes provider/preferences configuration only. The relationship, assistant profile, Personal HQ, and records remain; model readiness can become `not_configured`. |
| Agents | Removes global agent profiles but not the relationship, Personal HQ, or its persisted entry-agent instance. The relationship read therefore keeps the same stable binding; profile-dependent management such as rename can report the missing profile and must never silently rebind by name. |
| Conversation & app records | Clears the enumerated shared-database domains, including relationship, HQ registration, chats, disposable assistant checkpoints, follow-ups and briefs, and removes owned uploads. Retains workspace backing files and suppresses automatic workspace adoption, profile seeding and external MCP import. Retained provenance alone is not startup consent to restore. Explicit portable import can restore only an individually reviewed directory; it must not clear global suppression or overwrite its retained checkpoint with empty backfill. |
| Setup steps | Resets only onboarding progress. It preserves the relationship, stable IDs, agent, Personal HQ, records, and history. A `needs_hq` relationship survives the reset and resumes at the HQ quest rather than offering a second hire or creating another profile. |
| All categories | Applies every selected deletion. If no PAF provenance survives, restarted onboarding offers a fresh hire. Any surviving incomplete or contradictory provenance blocks automatic recovery and hire rather than guessing or creating a duplicate. |

Settings Reset stages a reviewed operation, fences/drains participating writers,
and applies/verifies it before normal stores open after restart. The suppression
policy in `internal/settingsreset/policy.go` is authoritative; a folder marker
cannot override it. The reset review must disclose private portable history that
remains in retained folders. Deliberate private-data deletion and Forget remain
effective, unlike a retained-folder reset. None of these options changes external
accounts, grants new tools, or deletes external-provider data.

## Compatibility

No legacy onboarding cohort is maintained. Existing Personal HQ, Daily Brief,
Follow-Up, workspace, and protected system-assistant records remain valid. The
follow-up ownership amendment is read-only compatibility work: it adds no data
migration, re-key, clone, backfill, orphan adoption, mailbox-permission
expansion, proactive capture, task classification, or generic specialist
integration. Recovery of blank/orphaned legacy ownership, if needed, is separate
reviewed work. A
complete development profile reset returns to a fresh hire only when no PAF
provenance survives; otherwise bounded recovery or blocked review takes
precedence.
