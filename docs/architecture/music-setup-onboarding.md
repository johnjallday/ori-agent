# Music setup onboarding: state and consent contract

Status: Implemented (merged in #580); the contract for the
`music-setup-onboarding` feature. It
freezes what each onboarding state means, who owns its truth, what the user may
do next, and what cancelling or losing it costs. It adds **no new authority**:
every consequence stays behind the existing, separately reviewed service
operation. Read alongside `project-library.md`, `independent-program-homes.md`
and `host-setup-quests.md`.

The journey this makes continuous:

> Choose Albums → review Home/library discovery → see discovered projects →
> select a song → review its exact file and connection → separately approve any
> project staffing → open the child or return to the same Home.

## Manager-guided Base setup

**Add Base → Music Production** and **First steps → Making music** use
the same owner-scoped destination check, plugin review and creation receipt.
A typed Base name has no effect on plugin choice. An interrupted hire resumes
against the existing Base and its verified primary vacancy. Hiring is optional.
A solo owner can still use the compact setup form.

With the Music Portfolio Manager hired, Overview guides the owner through
optional folders, DAWs, templates, resources, workflow, a goal and review.
The pinned Music Project Management package supplies the questions. Ori owns
their order, controls, revision checks and the separate approval screens. Only
a navigation hint is kept in local storage. The private studio draft records
the next unanswered question, including a pending choice of other DAWs.

The manager's read-only `home_profile_read` tool can report start, resume or
edit and explain supported choices. It never receives draft answers. **Ask**
pauses the form and opens that manager's chat without sending a message.
Guided confirmation checks the current enabled primary manager and binding.
The owner can edit confirmed answers on return. Overview offers an idea,
folder listing, active-song choice or session plan according to the library.
Starting a project remains a separate owner decision.

## Source setup review presentation

Recognized REAPER songs/collections enter through **Review setup → Review music
folder setup → explicit confirmation** in the shared Create Workspace shell.
Attachment is inert; chat retains a compact review/status entry. The original
source card is moved, not cloned into another draft. `FolderDigestService`,
source review generations/plan digests and accepted operation records remain
authoritative; no plugin contract or reviewed floor changes.

Home name/team are fixed. Supported later-project brief and file choices remain
source-owned. Prerequisite and Guided Setup owners use one foreground dialog at
a time, returning only to a current source after refreshing readiness. Close is
not decline or rollback. Map placement suspends the dialog until Back/Escape;
its valid final gesture confirms the same reviewed operation. Accepted/uncertain
runs reopen as status, never a fresh setup. Reload preserves only canonical data,
not an unsaved brief or expired folder selection. See
[unified workspace placement](unified-workspace-placement.md) for shell ownership.

Home/catalog setup still creates no song workspaces. A ready-Home song suggestion
remains **Go to Music Production Home**, not a new setup confirmation. The
Portfolio Manager/library owns the later separate Open, with the original
reviewed project file, shared-assistant consent and staffing boundaries intact.

## Rules that hold in every state

1. **Navigation is not authority.** A query parameter, `sessionStorage` value,
   route, or opaque offer/entry ID only says *where to look*. It never carries a
   path, a root grant, a review token that authorizes a new action, or consent.
   The server re-derives owner, Home, provider, source identity, and committed
   outcome from canonical records on every read.
2. **No path crosses the browser.** Native-picked paths live in server process
   memory (`FolderDigestService.paths`, `pathselection.Store`, `Roots.pending`)
   until the existing explicit root/project approval. This feature does not
   lengthen the 30-minute windows or persist an unapproved path to avoid a
   legitimate re-pick after a restart.
3. **GET creates nothing.** Opening a page, reading a continuation projection, or
   restoring a tab never initializes a library, grants a root, scans, creates a
   child, staffs, changes mode, or changes Home membership.
4. **One review, one consequence, one cancel point.** Each existing operation
   keeps its own review and confirmation: initialize, root grant, scan, project
   connection, staffing, mode, association, integration install. A guided surface
   may *sequence* them but never merge them into one confirmation or prebuild a
   later review.
5. **Per-action revision rule.** `projectlibrary.Document.Revision` is a single
   counter incremented by every mutation, including inert reviews and scan
   start/finish. A commit requires `review.Revision == doc.Revision` and an
   unchanged provider revision. Therefore: obtain the *next* review only after
   `refresh()` has read the committed (or cancelled) revision of the previous
   step, and always refresh after a cancelled review because the review itself
   advanced the counter. A stale-revision `ErrConflict` is recovered by refreshing
   and re-reviewing, never by replaying the old token.
6. **Completed consequences are kept.** Cancellation, reload, restart, or a
   provider loss never rolls back, repeats, or duplicates a committed root,
   scan, child, link, profile, or association. Recovery reads the existing
   receipt (idempotency key, scan receipt, pending link) before proposing
   anything new.
7. **Truthful, independent outcomes.** "Discovered", "connected", "staffed",
   "in File-only mode", "model ready", and "live access ready" are separate facts
   with separate owners. A catalog-only record is never reported as linked or
   staffed; connecting a project never staffs a role.
8. **Source files are read-only.** No move, copy, rename, edit, or deletion of a
   user's project files at any step.

## State table

`Owner` is the canonical source of truth and receipt. `Target` is the exact
object the action affects. `Cancel` is what declining costs. `Recovery` is how
the journey resumes.

### S1. Selection still valid (collection chosen, nothing committed)

- **Owner:** `FolderDigestService.paths[offerID]` + offer sidecar (`FolderKey`,
  `RootIdentity`, never the path). Portfolio hand-off adds a 30-minute window from
  `ResolvedAt`; a scoped `pathselection` token adds its own 30 minutes.
- **Target:** the one selected collection directory, verified by directory
  identity before and after the scan.
- **Next explicit action:** "Create Music Home" (no Home) or "Add collection" to
  an existing Home (S2b). The already-valid selection is reused; no second native
  chooser opens.
- **Cancel:** nothing is granted; the offer stays decidable (Later/No).
- **Recovery:** see S0 for expiry/loss.

### S0. Selection lost, expired, replaced, canceled, or picker unavailable

Distinct outcomes, each with its own copy and the same safe next step (choose the
folder again). None implies a committed grant needs re-picking. Today every one of
these collapses into the single "The original selection expired or changed"
prompt; task 1.7 separates them. The "Detectable how" column names the evidence
that exists in code today; where a cause cannot be told apart from another with
current server errors (e.g. expiry versus restart both surface as
`ErrFolderPathLost`), 1.4/1.7 must add a distinguishing server signal rather than
guess in the browser.

| Cause | Detectable how | Message says |
|---|---|---|
| Chooser canceled | picker returns cancel | nothing changed; choose again when ready |
| Picker unavailable | `ErrUnavailable` from picker | this environment cannot open a native chooser |
| Expired | `PortfolioRoot` window from `ResolvedAt`, or the scoped token TTL, elapsed | the selection expired after 30 minutes |
| Lost to restart | offer sidecar persists but `paths[offerID]` is absent | Ori restarted, which clears unapproved selections |
| Replaced directory | directory identity mismatch | the folder at that path changed |
| Provider lost | provider revision/state changed | the Music package changed; review it again |
| Stale review | `ErrConflict` | Home changed while you were reviewing; refresh |
| Home unavailable | verified Home lookup fails | the Home could not be read |

- **Cancel/Recovery:** re-picking preserves the existing Home and every committed
  library result. A tab reload alone is **not** a lost selection: while
  `paths[offerID]` and the offer are valid, the continuation is offered again.

### S2a. Home created, library not initialized

- **Owner:** the Home workspace + reviewed Home provider; library document absent.
- **Target:** the exact owner-scoped Home key/provider.
- **Next action:** "Review library setup" → initialize review (`ReviewInitialize`).
  Existing-Home initialization discloses saved-note / exact-link migration effects.
- **Cancel:** library stays absent; Home unchanged; offer still resumable.
- **Recovery:** continuation projection (below) points back to this step; the
  guided surface does not auto-initialize on load.

### S2b. Existing Music Home, another collection

- **Owner:** `reviewedHomeExists` (owner + plugin + program) and the Home library.
- **Decision:** the suppression that hides the portfolio card for an existing Home
  stays (no duplicate Home). Instead the folder offer gains a separate reviewed
  **"Add this collection to <Home>"** continuation bound to the *exact* existing
  Home, using the same server-held selection. It does not create a Home, root, or
  scan by being offered.
- **Implemented as:** the scan keeps the collection evidence and sets
  `portfolio.existing_home` when the Home can be re-read canonically
  (`reviewedExistingHome`: owner-scoped station + provider identity + group row;
  no creation-time proof, no release resolution). If it cannot be read the offer
  falls back to the plain suggestion. The card asks "Add this collection to your
  Music Production Home?" and says nothing is installed or created. Confirming
  calls `POST …/offers/{id}/existing-home` with only a `request_id`;
  `ResolveExistingHome` re-reads the Home itself (the browser names none) and
  records it as the outcome (`existing: true`). The just-created-Home route
  `ResolvePortfolio` refuses such an offer outright, so the two never cross. From
  there `PortfolioRoot`, `pick-offer` and the continuation projection work
  unchanged.
- **Next action:** if the same root is already approved → offer that root's scan
  review; else → root review for the new collection. `pick-offer` reports
  `existing_root_id` (via `Roots.ApprovedRootFor`, the same active-root rule
  `Commit` refuses a duplicate by) so the guided flow goes straight to that root's
  scan review instead of a root review whose commit would be refused.
- **Cancel:** no root, no scan; the generic "set up a workspace" option remains
  available and unchanged.
- **Recovery:** a lost selection follows S0; an unreadable Home falls back to the
  existing plain offer (fail closed).

### S3. Root approved, not scanned

- **Owner:** library document root + its commit receipt.
- **Target:** the exact committed root ID and its identity.
- **Next action:** scan review (`scans/review`) obtained *after* refreshing the
  post-commit revision.
- **Cancel:** the committed root is kept; the user resumes at the scan review
  without another folder pick.
- **Recovery:** on reload, read the root and any existing scan receipt; an
  uncertain scan reply is reconciled from the exact scan receipt before offering a
  fresh scan.

**Guided presentation (implemented).** The Home page carries one *setup card*
directly under the hero, computed by `setupNextStep` from the library's own
state: not initialized → "Review library setup"; initialized with no usable root
→ "Review folder connection" (names the carried collection when known); a
connected root with no scan → "Scan <folder> once"; only unfinished scans →
"Review scan again"; provider read-only → an explanation with no action. A root
with a finished (complete or partial) scan is an established Home and shows no
card. The card only names the next step; its button opens that step's own review,
so no consequence is merged or pre-confirmed. While it shows, the hero compacts
(name, stage and level remain). A `#projectLibraryPanel` arrival focuses the card
(else the shelf heading) once, including on an uninitialized Home, and never again
on later refreshes. The sequence after a root grant goes straight to the scan
review of that root — the separate "Scan the folder now?" question is removed
because the scan review is itself the disclosure and cancel point; cancelling it
keeps the root and the card offers the scan again with no new folder pick. Each
next review is requested only after `refresh()` has read the previous step's
committed revision.

**Resilience (implemented).** A failed re-read keeps a previously loaded library on
screen and says the current check is unavailable; a first-load failure still hides
it. An uncertain scan commit (no answer, or a 5xx) is replayed once with the same
review token and idempotency key, which the server treats as a replay and never as
a second scan; if that also fails the browser re-reads the Home and reports a scan
only when the root's recorded last scan differs from the one before the review.

### S4. Scan complete or partial

- **Owner:** saved scan session + digest counts (`digest.go`, `query.go`).
- **Target:** the scan's own coverage record.
- **Implemented counts:** the persisted scan digest carries `projects`, `new`,
  `connected` (songs already holding an exact project link), `activatable` (can be
  set up), `needs_file_choice` (the part of `activatable` whose folder holds
  project files of more than one app; several files of one app are one song and
  are not counted here), `unsupported_format`, `unavailable`, and `coverage`. Each song
  is in exactly one of connected / can be set up / unsupported, and a file choice
  is a subset of "can be set up", so the parts never exceed the projects found;
  digests stored before these fields read them as zero and stay valid.
- **Next action:** browse/search rows, select a song. Counts distinguish *found
  catalog records*, *verified connected workspaces*, *needs file choice / other
  blockers*, *unsupported formats*, and *coverage* (complete vs partial). A pending
  association is not double-counted; an installed integration does not imply every
  row is ready.
- **Cancel:** n/a (read state). A failed refresh keeps the last populated catalog
  and labels the current check unavailable; it never claims saved data vanished.
- **Recovery:** saved sessions, paging, filters, and last-observed labels persist.

### S4a. End of source-owned Home/catalog setup

- **Owner:** the resolved folder offer (`outcome.kind = home`,
  `outcome.workspace_id` names the Home), its accepted operation and verified
  resource proof. Displaying the result never grants new placement authority to
  a reused Home.
- **Target:** the original source review in the shared dialog, or the compact
  map status after manual placement. **View setup status** / **Details** returns
  to that same owner. Closing does not cancel or repeat the accepted operation.
- **What it shows:** **Home ready**, truthful catalog effects and **Go to Music
  Production Home**. Catalog records are not project buildings. Position-only
  repair stays separate from setup completion; a partial or unknown operation
  is not reported ready.
- **Later Open:** the Home's Portfolio Manager/library offers songs and owns
  their separate Open/file-choice/staffing boundary. The dialog neither opens
  songs automatically nor grants a new child operation from a Home receipt.
  The library's **Recently saved** list and song facts (S4b) remain on the Home.

### S4b. Song details: the card's line and the switch

- **Owner:** `AssistantProgramState.song_details_consent` and the library's fact
  pass (`project-library.md`, "Song facts and the collection brief").
- **The card:** the one-card collection plan's library line reads "Reads each
  REAPER project's tempo, length and track count. Nothing is moved, copied or
  changed." when Set up creates the Home, or when the existing Home's switch is
  on; otherwise (an existing Home without the consent, or switched off) it keeps
  "Names and project files only. Nothing is opened, moved or copied." Set up on a
  card that creates the Home records the consent before listing, so the setup's
  own scan reads the facts; it never adds the consent to an existing Home, and
  **Adjust…** (step by step) never grants it. No new step or checkbox. The setup
  receipt's library row says what was read.
- **The switch:** the library panel's song-details switch (only on a Home that
  consented; disabled on a read-only Home). The card's consent covers the numbers
  only, so on such a Home the label reads "Read song details when scanning" with
  the note "REAPER reads each REAPER project's tempo, length and track count.
  Ori keeps only those facts. Nothing is changed." and an "Also read track
  names, markers and regions" button. With no installed plugin that reads, the
  note says "Update REAPER to read songs." (or that no installed plugin reads
  them yet), never a blank and never a claim that Ori reads. A consent that covers names (the owner's yes to the folder agent's
  offer to learn the songs, or to the switch's own question) reads "Read song
  details, track names and markers when scanning" and says so in its note. Off
  clears every stored fact (numbers, track names, markers and regions) and the
  collection brief at once ("Song details cleared: tempo, length, track count,
  track names, markers and regions. Scans no longer read project files."), and
  the folder agent drops the summary and goal it wrote from them; on starts no
  scan, and facts return with the next one. Turning it on, and widening a
  numbers-only Home, first asks in the offer's own words ("Ori will read tempo,
  length, track count, track names, markers and regions from each project file.
  Nothing is changed, and audio is not opened. Turning this off clears
  everything it read.") with Allow and Not now; nothing is read until Allow. Off,
  the Home behaves like a Home without the consent, including the Manager's
  post-scan turn.
- **Who reads (assistant-reads-projects):** when an installed app plugin reads
  the project files, the Learn offer, the switch's question and the note under
  the switch name it: "<plugin> reads tempo, length, track count, track names,
  markers and regions from each project file, and Ori keeps only those. Nothing
  is changed, and audio is not opened." The name is the reviewed list's, never
  typed in host code; with no reader installed the "Ori will read" wording
  above stands. A Home that approved before the plugin read the files sees one
  notice above the switch, "Song details are now read by <plugin>, not by Ori
  itself. It reads the same facts, and Ori keeps only those." with a **Got it**
  button; it is recorded on the consent and never shown again, and the switch
  and what is read stay as they were. A Home that approves now, or turns the
  switch on through the question, is told in the question itself and sees no
  notice. The card's line (Nothing is moved, copied or read) is unchanged.
- **The brief:** after each completed scan of a Home whose switch is on, the
  Manager's turn writes one short description of the whole collection, shown at
  the top of "From your {Manager}" with where it came from, or one line on why
  there is none (for example no model).

### S4c. Home profile: the card's line, the run step and the last screen

- **Owner:** `AssistantProgramState.home_profile` (`internal/homeprofile`), under
  the `home_profile` section the Home's installed package declares
  (`independent-program-homes.md` §3.2). Host code names applications only
  through the tool table and words rows only with the package's labels.
- **The card's line:** when the Home provider's *installed* package declares a
  profile, the one-card plan gains one line named by the declared title ("Your
  studio"): after the library line on a collection's plan, with the Home's lines
  on a single song's plan. Building a plan looks for installed applications
  (`Lstat` of the tool table's bundle names in `/Applications` and
  `~/Applications`; nothing inside a bundle is read). A card on screen is
  planned again on every poll, so one look serves the plans of the next 15
  seconds, like the rest of a plan's facts. The detail is one of:
  - one found, and its templates can be listed: "REAPER is your main DAW. Reads
    your REAPER templates folder so new projects can start from them. Nothing is
    changed."
  - one found, nothing to list: "Logic Pro is your main DAW. Nothing is read."
  - several found: "Found REAPER and Logic Pro. Pick your main DAW on the Home
    after setup. Reads your REAPER templates folder; nothing is changed."
  - none found: "No main DAW was found on this Mac. You can tell the Home
    later."

  "main DAW" is the declared label of the main row, lower-cased. The templates
  sentence appears only when the plan creates the Home: pressing **Set up** is
  then the consent, as it is for song details. A plan for an existing Home ends
  "Nothing is read." and is worded from what that Home already knows, with the
  very rules the run applies (`homeprofile.SetupPreview`): an application its
  owner said is not theirs is not named, a main application its owner chose
  "stays your main DAW", and one the Home's library decides is named instead of
  asking for a pick. The line's text is part of the plan digest, so a card
  showing older text is refused as `plan_changed`. No new control.
- **First-ever setup:** when the same card installs the Home provider, nothing
  is installed at plan time, so the plan has no profile line and the run does no
  profile step. The new Home's card then shows **Detect** and "Not read".
- **The run step:** after the Home exists and before the listing
  (`foldersetup.Profile`): look for applications, propose the main one (the only
  one found; with several, the one whose project format has strictly the most
  library entries; otherwise none), and, only for a Home this run created,
  record `templates.consent {source: folder_offer}` and call the project
  plugin's facts operation once. "Created" is what the run itself did, not what
  the plan said: a single song's run carries the consent only in the pass that
  created the Home, and a collection's run only for the Home it made after Set
  up was pressed. A Home that was already there never gains a consent from a
  card, even from a plan that promised a read. A plugin without the operation,
  or a read that fails, never stops the run: the profile keeps the applications
  and the templates row says what happened (and offers Read again once the
  plugin can list templates). A card never turns a consent back on, and a
  resumed run replays the step instead of looking and reading again. A profile
  that could not be saved leaves its line failed and the run continues; the
  last screen keeps that line as "Did not finish" and does not count it.
- **The last screen:** the receipt gains a `profile` row, and "Pick a song to
  start with" (S4a) or the plain receipt screen shows one quiet line under the
  status, "Your studio: REAPER · 4 templates" or "Your studio: REAPER and Logic
  Pro · pick your main DAW", with a **Review** link to the Home's profile card
  (`#homeProfilePanel`). It blocks nothing.
- **Finding the card:** it is panel 05 on the Home's own page
  (`/workspaces/<home>/assistant`), below four other panels. The Home's
  workspace page therefore shows a second link beside the Home's, named by the
  declared title ("Your studio"), that opens that page at the card
  (`#homeProfilePanel`); the card scrolls into view and its heading takes focus
  once it has drawn. The finished setup's **Review** link lands the same way. A
  linked song's page has no such link: the card belongs to the Home.
- **The Home card ("05 / PROFILE"):** rows in declared order. Applications show
  **Detected** (dashed) or **Confirmed** (filled) with **Confirm** and **Not
  mine**; a hidden application is listed apart with **Show again** and never
  reaches an agent. The main row is a pick among found applications and says
  where its value came from. Templates are "Not read" until the owner presses
  **Review**, sees the application and its two folder names, and presses **Read
  templates**; then the names by kind with **Read again** and **Forget** (which
  clears the list and withdraws the consent in one write). A project plugin
  without the operation shows "Update the REAPER plugin to read templates."; an
  application other than the one whose templates can be listed shows "Templates
  are read for REAPER only for now." Defaults are four optional parts, each "Not
  set" until saved. A read-only Home shows every value and disables every
  control. **Detect again** reruns the look and asks the plugin for the
  application's version only.
- **New song:** a blueprint's Session settings show the Home's saved tempo and
  time signature instead of the blueprint's own defaults, with "From your
  studio defaults" under each field the person has not changed. The values
  arrive on the placement plan's Home (`input_defaults`) after the server
  checked each one against the blueprint's own input declaration.

### S4d. The app assistant: named on the plan, hired by Set up (assistant-reads-projects)

**Status: built on `feature/assistant-reads-projects`.** It applies to the
folder agent's plan card and its Home step. The reading itself is in
`project-library.md`, "App-plugin readers and the app assistant's read".

- **Owner:** `AssistantProgramState.project_staffing_consent` on the Home (the
  standing approval and the recorded assistant) and the folder agent's Home
  step (`runFolderAgentHome`).
- **Before, as observed on 2026-11-12:** the Home step installed only the
  Home's provider, hired the Home's own roles and recorded no assistant
  approval. With only the Home step ticked, the app plugin was not installed
  and the library reported `project_provider_unavailable`; opening a song
  afterwards added nobody.
- **The plan card:** when the plan creates or joins a Home whose song team
  requires a shared assistant the Home does not have, the hires list gains one
  row: a suggested, changeable character, the role's label and wrapping job,
  and the note "Joins each song you open." A common model appears once in
  the team's heading line; different per-agent models appear on their rows.
  The "Hires N agents" count includes it.
  It is one more row in the existing list, never a new block. A Home that
  already has its assistant gets no row. A Home whose "Add my … to songs I
  open" switch is off is not switched on: the card says so in one line and
  names the switch.
- **Edit agent:** the shared create form stages name/model/face changes only,
  with no role, instructions, skills or access controls. The host's immutable
  step/role key survives renaming. A read-only plan preview validates names and
  models and issues the material digest; Set up persists the confirmed settings
  and creates profiles through the existing staffing adapters. Face choices stay
  presentation-only. Stopped-run retries retain their confirmed material draft;
  they cannot silently reconfigure a partially created team. Existing/hired
  profiles open the normal guarded agent editor, with shared-edit/version checks.
- **What the Home step installs:** the Home's provider, and now also the app
  plugin that provides the song team when it is not installed and the plan's
  tools step is not ticked. The card's install list counts it, so the press
  approves it. The team leads that list; the card's closing assurance does
  not recount the visible blocks. Historical report/run lines retain their
  "Ori adds …" wording. Which plugin comes from the
  folder's own recognised format through the reviewed list; host code names no
  product.
- **Set up:** pressing it is the approval for every hire the card lists. After
  the Home's own roles are hired, the run records the Home's assistant
  approval (source `folder_offer`, citing this run) and creates the assistant,
  on its own plan line. With no model ready the run stops with the existing
  "needs a model" stop before any hire. If the song team still cannot be found
  the assistant's line fails with that reason, the Home and the agents already
  hired stay, the folder is still added and listed, and the run ends stopped;
  Set up again retries. Running Set up again, or setting up a second folder
  into the same Home, never makes a second assistant.
- **On the Home:** the library panel lists the assistant as hired, beside the
  existing switch, with "Joins each song you open" and "Reads your songs". It
  has no chat entry point on the Home; the person talks to it inside a song.
- **Homes set up before this:** they have no assistant approval. The Home
  shows one offer, "Add your <assistant>". Accepting records the approval and
  hires it; dismissing is remembered. Nothing is granted silently.
- **Opening a song:** binds that same agent. The message after opening covers
  every outcome in plain words (added, already there, switched off, approved
  for an older team, assistant missing, needs a model, never approved) and
  says where to fix it.

### S5. Catalog-only (unsupported format, or no compatible provider)

- **Owner:** the catalog entry (`projectlibrary` query) and the provider-eligibility
  read (`ActivationInspector.Eligibility`).
- **Target:** one entry; no child exists.
- **Next action:** planning/notes actions for unsupported formats. For a supported
  format with no installed provider: the integration install continuation (S8).
- **Cancel:** entry stays catalog-only. It is never described as linked or staffed.
- **Recovery:** eligibility is recomputed live on every open; revoked/unavailable
  sources, unsupported formats, ambiguous providers, unsupported platforms, and
  stale Home providers stay distinct blockers.

### S6. Song selected → exact file and connection review

- **Owner:** `ActivationService` (review `Review`/`Commit`) over the canonical
  `projectconnection.Service`. Review receipt lives 10 minutes.
- **Target:** one entry → one folder → one authoritative `.rpp` file → one child
  workspace/link. A folder with `Song.rpp` and `Alternate.rpp` is one song with
  two files and no duplicate workspace: set-up asks nothing and attaches the
  newest saved (the first by name when two were saved at one moment), which
  eligibility names as `project_file` and the review discloses. The person may
  still name another of the listed files. Only a folder with project files of
  more than one app (`Song.rpp` beside `Song.als`) is a question:
  `file_choice_required`, no `project_file`, and set-up waits for the choice.
  The scan stores that case as availability `ambiguous` with `mixed_formats`;
  an `ambiguous` row stored before this rule is read as `available` when it
  lists several files, with no rescan. Eligibility also looks at the folder as
  it is now, so a second app's file added since the scan is still asked about.
- **Next action:** "Review project setup" → confirm connect. The file set-up
  takes is pre-filled but still disclosed.
- **Opening afterwards:** **Open in REAPER** on a song whose folder holds
  several `.rpp` files shows them, newest saved first, on every press, and
  opens the one picked; a song with one file opens straight away. See
  `docs/reaper-integration.md`.
- **Cancel:** no child, link, or mode change.
- **Recovery:** the deterministic child ID makes a repeated commit idempotent; an
  uncertain reply resumes from the exact receipt.

### S7. Child connected, not staffed

- **Owner:** the child workspace + reciprocal Home link (`projectconnection`) and,
  for the normal-intake path, the quest run (`project_connect` committed).
- **Target:** the exact child only. Home roster, siblings, saved root profiles are
  untouched.
- **Decision (creator bridge, feeds 4.1):** a connection-only commit must not
  require an agent choice it cannot canonically staff. The bridge (which today
  posts only `{if_revision, idempotency_key, review_token, input}` and drops any
  team fills) defers staffing to the single later staffing form and states exactly
  what is and is not committed. Ordinary blueprint creation, strict reviewed team
  seeding, saved-agent binding, and standalone/non-music creators keep their
  current contracts.
- **Decision (continuation binding, feeds 4.2):** the library activation `runID`
  is a random ID used for the deterministic child scope; it is **not** a
  setup-quest binding. Continuing from a library-created child to staffing requires
  a host-verified binding: owner, installed declaration/provider, child/mirror
  identity, selected file/mode, and the observed creation receipt are re-read and
  checked before any quest/staffing scope opens. A browser-supplied child or run ID
  never marks a quest step complete, replays a creator, widens a resolver, or
  rebinds old role snapshots. Only the minimal recoverable host binding/receipt is
  persisted.
- **Next action:** staffing review for the installed blueprint's required
  project-local roles (canonical create/bind profile choices), then separate
  confirmation.
- **Cancel:** creates no profile, binding, or grant; the child stays connected and
  unstaffed and is honestly labelled so.
- **Recovery:** resumed from receipts after reload/restart. Storage loss cannot
  recover unconfirmed permission, recreate a child, or duplicate a profile.

**Implemented (S6/S7).** *Connection-only creator.* The setup quest's workspace
creator opens with `connectionOnly` and `stayAfterCreate`. `connectionOnly` makes
`usesTeamRosterCreator()` false, which is the one switch every Team gate reads, so
the wizard has no Team step, collects no agent choice, and sends none (the journey
commit never staffed a role anyway: the Team choice was a pure gate whose result
`SetupWorkspaceCreator.submit` dropped). Its steps are `[2, 4]` (Details, Review;
the quest preselects the blueprint), numbered by the wizard's own chrome, and the
Review step states that nothing is created for the team now. Ordinary blueprint
creation, reviewed team seeding and standalone flows read the same switch as
false and are unchanged (the paired suite's ordinary-creator test is the guard).
`stayAfterCreate` keeps the person on the page: the journey reopens once the
creator has closed, on the project's **team step** (the view "Manage Team and
Extras" opens), so a connection is followed directly by the staffing review, never
by a detour through the child and Today. Staffing remains its own review and
confirmation; nothing about the connection stages it.

**Revised (reaper-setup-path, 2026-10).** The S7 decision stands for what the
browser may ask: the creator still has no Team step, collects no agent choice and
sends none. What changed is what the commit does. Once the project exists, the
host fills its required roles itself (the Home's missing roles with new agents,
the project's role with the Home's shared agent: created on the first project,
bound on every later one) through the same staffing adapter the team step uses,
and the creator's Review lists them under "Team" first ("created for you" /
"already on this Home"), so the reviewed create is the consent. It is best-effort:
with no model for a new agent, or when a fill is refused, the child is created
unstaffed exactly as before and the team step that follows still offers each
role. See "Roles the create fills" in `docs/workspace-team-readiness.md`.

**Bulk setup and repair add the shared assistant only when confirmed
(library-setup-staffing, 2026-11).** Library *activation* is unchanged and
connection-only: it never adds an agent, and its review token is never staffing
approval. The map's setup sheet and the dashboard's **Connect selected** now read
the Home's inert assistant plan before asking, say what confirming does ("creates
your Home's shared REAPER Assistant once and adds that same assistant to each",
or "adds the existing one"), and offer a plain **only put on the map** choice;
when no assistant can be added (no or switched-off sharing, an older team, a
missing model, a deleted shared assistant) they say why and offer only the
placement. Confirming runs the staffing-only finish after each project's own
connection, under the consent the owner already gave on the Home: it never
grants, renews or replaces anything, and it writes no ticket, selects no mode,
seeds no work, reads no project file and calls no model. A project already on the
map without its assistant gets it only when the person ticks it (Home Details →
**Set up projects…**, or **Add the shared REAPER Assistant** on the project's own
empty roster, beside the ordinary Hire). A run ends in a results view that keeps
the connection and the assistant as separate facts per project: a project
connected before its assistant stopped is reported connected, never fully set
up, with the place that settles it and an explicit **Try again**. Contract, states
and API: `docs/architecture/project-library.md` ("Shared assistant on confirmed
setup and repair") and `docs/api/API_REFERENCE.md`. The later song-assistant
handoff builds its continuation and review on these outcomes.

*The child's roster.* `GET /api/workspaces/{child}/roles` used to list the
**Home's** roles for a linked child (the station declaration) and none of its own.
It now lists the child's snapshotted project roles (project scope only) and only
its own bindings, matching the assistant summary; the Home page, a joint station
and a link with no snapshot are unchanged. This is the canonical roster the child
page's team form (`PUT /api/workspaces/{child}/roles/{role}`, no quest run needed)
reads.

*Library-created children (no persistence, no migration).* The library's
activation `runID` is a random id used only for the deterministic child scope, so
it is not a setup-quest binding, and this feature adds none: nothing is fabricated
into a run from a browser child id, no creator is replayed, no resolver is widened.
The connected dialog resolves the child's real page and mode from one canonical
workspace read. A child that has chosen a mode gets a "Set up the project team"
link that requests its team form by role (opened once, only for an empty,
writable role); a child that has not (the library does not select a mode) is
linked to its page, which opens its own mode wizard first — File-only is the
starting option — and the wizard's end returns to the page, whose "Fill the
primary role" banner opens the role's own form (nothing auto-opens it; the form
names the role and "this workspace only" and creates nothing until submitted).
Workspace pages are routed by folder slug:
`/workspaces/<id>` is a 404, and every library link to a child used the id until
this was fixed, so no link is offered when the slug cannot be resolved.

### S8. Integration missing or disabled for a selected song

- **Owner:** the reviewed integration registry (`reviewedintegration`) and the host
  install quest/adapters.
- **Target:** the exact owner/Home/catalog entry (and queue position when queued),
  carried as a bounded host-projected return binding.
- **Next action:** reviewed install/enable with source, version, artifact/trust,
  and platform disclosure, shown in the current guided context. On the assistant's
  folder setup card that context is the plugin setup wizard, a dialog that chains
  a confirmed install to its enable review and lets the user stop at any step; see
  [assistant chat folder context](assistant-chat-folder-context.md#setup-requirements-and-configuration-return).
  The Plugins → Guided Setup quest is unchanged. The install quest's generic
  follow-on must not connect the song by a second creator.
- **Cancel or failure:** return to the *same* song, re-read provider/root/file/
  ownership/Home state, then offer a fresh project review. Installing creates no
  child, restores no revoked root, and launches neither REAPER nor live control.
- **Recovery:** tampered or foreign return targets fail closed; provider removal
  or replacement mid-review invalidates old reviews; existing Home/package
  replacement guards stay enforced.

**Implemented (S5/S8).** Eligibility can only say `project_provider_unavailable`;
it cannot tell "not installed" from "installed but disabled" and knows nothing of
platform. So the host adds an inert `integration_offer` to the activation read,
computed server-side only when (a) the state is `project_provider_unavailable`
(every earlier blocker — revoked or unavailable source, Home provider, ambiguous
provider, folder owner, existing link — returns first and never gets an offer),
(b) the observed format maps, through the one host-owned discovery table
(`folderdigest.IntegrationKeyForProjectFormat`), to a reviewed integration (a format
no reviewed integration supports maps to nothing), (c) that registry entry is
release-ready, and (d) this platform is in its `SupportedPlatforms`. The offer
carries the registry key, the generated install quest ID and a display name,
never a path.

The Home page has no setup modal, so the song's dialog sends the person to the
existing deep link for the reviewed install quest and records a **navigation
hint** (`library-return.js`, per-tab `sessionStorage`): Home ID, opaque song ID,
quest ID and the Home's own page path, valid for one hour and re-validated on
every read (a query, hash, foreign origin, dot segment or other route is "no
hint"). The hint never installs, connects or grants anything. In the quest, the
summary's follow-on returns to the song **only while the open quest is the one the
hint names**, instead of opening the plugin's own project creator (a second,
unrelated way to create a workspace for that song). On the Home, the panel
consumes the hint once for this exact Home, re-reads the song from the server, and
reopens it with fresh eligibility. No child is created, no revoked root is
restored, and nothing launches a project application or live control. A queued
song that needs the integration pauses the queue in place (same song, no
progress, no held review token) and starts the same review.

### S9. Pending shelf association (normal-intake child linked, not on the Home shelf)

- **Owner:** `link_association` / `portfolio_bridge` exact pending link.
- **Target:** one linked child and one Home shelf entry; link-only, no discovery
  grant, no scan.
- **Next action:** optional guided association review after staffing.
- **Cancel:** adds no entry. Continuing setup never silently associates, grants a
  root, or creates another child.
- **Recovery:** existing exact-link/source matching and pending-link
  reconciliation. A managed scaffold, foreign/broken link, changed selected file,
  or divergent mirror stays refused under existing policy.

### S10. Mode, model, and live readiness

- **Owner:** workspace mode/`workspace_setup` (File-only is the starting mode),
  model availability projection, and the separate optional live-access setup.
- **Next action:** none required for file-only work. Live access remains a
  distinct, later, separately gated setup.
- **Cancel/Recovery:** a previously confirmed mode is preserved on resume, never
  reset. Missing model credentials or a non-running DAW never erase the catalog,
  block manual library use, or force live setup; they are labelled as their own
  states.

### S11. Provider unavailable / read-only Home

- **Owner:** Home provider state + `Document` provider revision.
- **Next action:** the Home stays readable; consequence actions are disabled with
  the specific reason.
- **Cancel/Recovery:** re-read on the next open; no action runs against a stale
  provider revision.

## Owner-scoped continuation projection (feeds 1.4)

A bounded read that answers *"what can this owner continue?"* from canonical
evidence only: the valid offer (or its committed outcome) and committed root
receipts. It returns opaque IDs and states (S0–S3), never a path or the raw library
document, and grants nothing. It rechecks owner, Home key/provider, source
identity/TTL, and committed outcome on every call. A foreign, malformed, or
missing offer ID yields "nothing to continue", not an error that reveals another
owner's data. Ambiguous evidence (more than one possible continuation) is listed,
never guessed.

Implemented as `FolderDigestService.PortfolioContinuations` behind
`GET /api/personal-assistant/folder-digest/continuations?home_id=`. It shares one
classifier (`portfolioSource`) with `PortfolioRoot`, so "ready" can never disagree
with what `pick-offer` will accept, and the S0 reasons are produced server-side:
`expired` (window elapsed, checked first), `lost` (path not held: restart), and
`changed` (directory missing or no longer the same). Decision: it does **not** call
`VerifiedHome`. That check resolves the newest reviewed release, which is both
heavier than a page-load read and wrong for a continuation (a Home pinned to an
older reviewed release would look unavailable). Owner, Home identity and provider
were verified when the offer resolved and are stored in its outcome; the projection
matches that outcome exactly, and the library's `roots/pick-offer` plus root
review/commit re-verify the Home, provider and folder identity before any
consequence. Committed-root awareness ("this root is already approved") belongs to
task 1.6, not this projection.

## Explicitly untouched

No Music/REAPER manifest, blueprint, packaged prompt, schema/version, reviewed
pin, or release change; no live runtime or DAW launch; no real user-state
installation. Old children with missing role provenance keep using the existing
separate reviewed repair path; this feature never silently rebinds or repairs
them.

## Evidence

Findings behind this table are recorded in
`tasks/tasks-music-setup-onboarding.md` under "Spike findings (task 1.2)".
Fake-picker/chip and headless-browser results are labelled as such; the real
native chooser, model, and live-DAW behaviour are recorded separately and remain
NOT RUN until exercised.

### What the journey spec proves (and does not)

`tests/music-setup-onboarding.spec.ts`, run by
`scripts/music-home-demo.sh test --suite onboarding --provider reviewed`, drives
the whole path in a disposable HOME on **published** releases: chip-chosen
collection → setup-first Home → root and scan reviews → per-song blockers (a
format with no reviewed integration is offered none) → leave the reviewed REAPER
install without confirming (nothing installed) → confirm install, then enable (two
separate reviews; installed is not enabled) → "Back to your song" → exact file
choice → one connected child → the child's mode wizard → the role's own form. It
hashes every source project file before and after and counts workspaces.

Not proven by it: the native macOS folder dialog (chip only), a REAPER launch or
live control, any model call (no credentials are part of the fixture), the
paired local-candidate install (the guidance suite in both install orders covers
that, separately), and screen-reader behaviour. The `portfolio` (local
candidate) suite's refusal assertion for a same-name local provider expects the
text "Home provider is unavailable" but the server answers "The workspace could
not be linked to the folder right now" on that path; the handler and provider
preview code are untouched by this branch, so treat it as pre-existing until
shown otherwise.
