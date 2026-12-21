# Home sheet: contract

**Status: contract frozen 2026-11-30 on `feature/home-sheet`.** Each section
says whether it is built. Only the Ori integration owner
changes this file, and a change here is mirrored in each plugin's own checklist.

A Home owns a **sheet**: one row per song, with columns. Ori lists what is on
disk. The Home's manager agent says which listed folders are songs and how they
group, and the owner confirms. The manager asks the app plugin's assistant to
fill in what is inside the files. Ori resolves the files, checks every value
and saves it.

> In Ori's interface this kind of workspace is called a **Base** ("Music Production Base"). Keys, routes, code and stored data still call it `home` (`assistant_program_homes`, `home_sheet_v1`), and so does this document where it names them.

Ori's parts are generic. They name no application, file extension, column or
noun for a project. The sections "The Music package" and "The REAPER plugin"
are the two packages' halves of the contract and the only place their names
appear.

Decisions and the code each rests on are in the feature's findings log (D1 to
D28).

## Host feature

`home_sheet_v1`, declared in `internal/plugin/surface_descriptor.go`. It covers
both declarations below. A manifest that uses `project_sheet` or `sheet_fill`
without requiring it is refused at install. Ori keeps advertising
`project_facts_v1`, so older app plugin releases still install.

## The reading (schema 1)

**Built in group 2** (`internal/projectlibrary/reading*.go`,
`internal/sessionhttp/assistant_library_reading.go`,
`library-reading.js`).

Stored in the Home's library document as `readings`, at most one record per fed
folder, written only by a fenced, operation-keyed write.

```json
{"schema_version": 1, "root_id": "…", "revision": 3,
 "rulings": [
   {"branch": "Albums", "verdict": "kept", "group_level": 1,
    "suggested_by": "…", "confirmed_at": "…"},
   {"branch": "Templates", "verdict": "left_out", "reason": "template",
    "suggested_by": "…", "confirmed_at": "…"}],
 "pins": [{"branch": "Backups", "kind": "kept", "at": "…"}],
 "suggestion": {"id": "…", "agent_instance_id": "…", "agent_name": "…",
   "scan_id": "…", "created_at": "…", "rulings": [{"branch": "…",
   "verdict": "…", "fingerprint": "…"}]},
 "last_confirm": {"key": "…", "suggestion_id": "…", "applied": 2,
   "declined": 1, "out_of_date": 0, "at": "…"}}
```

- `branch` is a folder relative to the fed folder, `""` for the fed folder
  itself. It never leaves the server.
- `verdict` is `kept` or `left_out`. `group_level` (1 to 3, `kept` only) is
  the folder level below the branch whose name is each candidate's group.
  `reason` (`left_out` only) is one of `template`, `backup_or_older_version`,
  `duplicate`, `not_for_this_home`, `other`. `note` is at most 120 characters.
- Limits: 256 rulings, 512 pins, 16 rulings in one suggestion.
- `pins` are the owner's choices. A branch put back, and a branch whose
  suggested `left_out` the owner unticked, are `kept`: their candidates stay
  whatever a ruling above says. A suggested `kept` the owner unticked is
  `declined`. A later suggestion for a pinned branch is dropped. A branch the owner
  ticks in a suggestion that was already waiting loses its pin: the tick is their
  newest word on it.
- A suggested ruling whose branch changed since is neither applied nor taken as
  a choice; a retried confirm returns `last_confirm`.
- Clearing removes the rulings, keeps the pins and sets `cleared_at`. While it
  is set, the count given to the manager's turn after a scan is zero for that
  fed folder; a later confirm that applies a ruling removes it.

How it is applied: an entry's verdict is the deepest ruling or `kept` pin at or
above its folder, worked out each time the document is read (`readingIndex`).
Nothing is written to an entry, so a new candidate under a ruled branch follows
the ruling as soon as it is listed, with no model. An entry with its own
workspace is never left out. An entry seen under two connected fed folders is
kept if either keeps it; a disconnected one counts only when no connected one
lists it. With no ruling, every candidate is kept. Its group is the folder the
nearest `kept` ruling at or above it marks; a candidate at or above that level
has none, and one under a `kept` ruling with no level keeps the folder section
it has today.

`Document.KeptEntries` is what a reader, counter or Manager tool uses;
`TestEveryRawEntryReadIsAccountedFor` fails on a new raw read of the entries.
A disconnected and reconnected folder is a new fed folder, so it starts with no
reading.

A suggested ruling carries a fingerprint: sha256 of the fed folder's ID and
revision, the branch, and the sorted (relative folder, folder identity) of the
usable candidates under it. Confirm recomputes it and refuses only the rulings
that differ. Save times are not part of it.

The owner's routes are under "Readings of the fed folders" in
[the API reference](../api/API_REFERENCE.md). The library summary carries
`reading: {waiting, left_out}` only when there is one, so a Home with none asks
for nothing more.

## The outline (schema 1)

Built from stored observations only. Given to the manager by one read tool,
`home_library_outline`, as data that is never an instruction.

```json
{"schema_version": 1, "truncated": true, "nodes": [
  {"id": "o_9be2…", "parent": "o_1f0c…", "name": "Albums", "candidates": 187,
   "subfolders": 14, "newest_saved": "2026-11-21", "unruled": 187,
   "levels": [{"level": 1, "folders": 14, "candidates": 187}],
   "shown": 12, "sample": ["Live", "Demos"]}]}
```

- `id` is `o_` plus the first 12 hex characters of a sha256 over the fed folder
  ID and the relative folder. It is the same on every scan and valid only when
  it names a folder of the current tree. No path is given or accepted.
- At most 40 nodes and 6 KiB a result: with no ID, the top of every connected
  fed folder, three levels down, 12 children a node. A node with more gives
  `shown` of its `subfolders` and a sample of 5 names. With an ID, that folder
  and 25 of the folders directly inside it, by page. What does not fit says
  `truncated` and can be opened by ID.
- `levels` is what a ruling's `group_level` may choose from: a level counts the
  folders there that have a candidate strictly below them.
- `candidate` says the folder itself is one; `ruling` is its confirmed ruling,
  `owner_decided` the owner's choice, `unruled` the candidates nothing reaches.
- Names are cleaned (`foldercontext.DisplayName`). Project file names are not
  given, and a folder no longer found is not in the outline.

The manager saves a suggestion with one tool, `home_library_suggest_reading`,
taking `{"rulings": [{"id", "verdict", "group_level", "reason", "note"}],
"request_key"}`, all in one fed folder. Both tools are offered only to the
Home's bound manager, in the owner's Home chat and in its turn after a scan,
and authority is checked at every call.

After a scan the reading is the first phase of the manager's turn, in a
conversation of its own with only these two tools, then today's brief or
suggestions follow in a fresh one; both phases share the turn's unchanged caps
(60 s, 6 model calls, 12 tool calls, 20,000 tokens), and the reading may use
half of the calls. A saved reading replaces the suggestions of that turn; a
brief is still written. It is offered only when:

- the scanned fed folder has candidates with no ruling, and no suggestion that
  still matches the listing waits for the owner;
- no other scan of the same batch started or finished in the two seconds after
  it (a listing can be one scan a folder; only the last sees the whole picture);
- the manager holds its declared skill: by the Home's own binding when there is
  one (the arrangement planner's strict rule), otherwise by the explicit choice
  on its own profile, as a manager hired from a fed folder does. The text is the
  pinned package's. The judgement is the package's, so without it there is no
  reading.

## The review: pictures, older versions and the Home's rules

**Built by home-songs-habits** (`internal/projectlibrary/reading_review.go`,
`reading_pairs.go`, `reading_ask.go`, `library-reading-review.js`,
`library-reading-line.js`).

A linked folder's waiting reading is reviewed as pictures on Team and
settings, in place of the ticked list. The readings view carries, per linked
folder, `review: {suggestion_id?, suggested_by?, created_at?, shown, count,
loose_digest?, pictures}` and, for the Home, `asked?` and `rules: {approved,
max, revision}`. Every song of the review sits in exactly one picture, in this
order of precedence: a suggested `left_out` branch, an older version of a
pair, a suggested `kept` branch, the loose songs. So the bar's parts add up to
`count`.

| Picture | `kind` | What it holds | Its tick |
| --- | --- | --- | --- |
| One a suggested kept branch | `groups` | `tiles`: the folders at its `group_level`, each with a count (one tile, the branch, with no level) | confirms the ruling |
| One a reason | `left_out` | `folders`: the suggested branches left out for it, with counts and `stays` | confirms its rulings; unticked, each branch is kept by the owner's choice (today's meaning) |
| Older versions | `pairs` | `pairs`: see below | applies each pair's choice; unticked, every pair is kept whole |
| Loose songs | `loose` | `saved`: each loose song's last save; the page reads the year in the owner's zone | saves its sentence only |

`leaves`, `returns` and `kept_back` on a picture are the entries that would
leave the list, come back, or come back if it stayed unticked, worked out on
the saved listing for that picture alone; `shown` is the summary's `kept`. The
page says "Afterwards the list will show N songs" from them. An entry with its
own workspace never leaves. Nothing a model wrote is drawn but the checked
rulings and their notes; names are folder names from disk, set as text; no
path leaves the server.

**Older versions are Ori's, not a model's.** A pair is two or more candidate
folders in one parent whose names, lowercased, are the same once version marks
are taken off the end: a version word (`v2`, `ver 3`, `version 3`, `rev 2`,
`old`, `older`, `backup`, `bak`, `copy`, `copy 2`, `archive`, `autosave`), a
bracket (`(2)`, `[old]`), a date (`2024-05-01`, `20240501`), or a plain number
beside the same name without one. A number after a sequence word ("Part 2",
"Movement 3", "Vol 2", "Take 2") is part of the name; "Beat 1" and "Beat 2",
or two names that differ only by case, are not a pair. The words are the
host's, the same for every Home, with no music word. The later save stays
(`keep`); within a minute of each other, with no save time, with three or more
folders, or when the older one has its own workspace, every folder stays until
the owner chooses and `why` says which (`same_time`, `several`, `set_up`).
Pairs are worked out from the listing on every read, never stored; a pair's ID
digests its folders, their identities and save times. A pair is shown while a
folder of it that could leave has no exact pin or ruling, and only inside a
review: a folder that looks like an older version after a later scan stays
listed, uncovered, and waits for the next review. A folder a suggested branch
leaves out is that picture's, not a pair's. Measured on the scale fixture,
Ori finds 22 of 22 pairs among 200 songs and 55 of 55 among 500 in under a
millisecond, where the manager could name at most 16 in a suggestion and, at
500, would need more tool calls than its turn has to page the folder.

**Saving** (`POST …/roots/{rootID}/reading/confirm`) is two saves, the
reading first:

1. The reading, in one fenced write (`SaveReview`): the ticked rulings and the
   others' pins as before; each pair's choice, the folder that leaves getting
   a `left_out` ruling (reason `backup_or_older_version`, `suggested_by: Ori`,
   its pin dropped, so Put back and Clear work on it) and the folders that stay
   a `kept` pin, so the pair is not asked again; and every loose song the
   review drew, when `loose_digest` still names the listing, a `kept` pin, so
   it counts as read and no later scan asks about it. A pair or a loose set
   that changed since it was drawn is not touched and is counted. Pins stop at
   512 and the rest stay unread; a save that would hold more than 256 rulings
   is refused whole (`reason: reading_full`). `last_confirm` gains omitempty
   counts (`seen`, `unread`, `loose_out_of_date`, `pairs_left`, `pairs_kept`,
   `pairs_out_of_date`); a review with no suggestion records `suggestion_id:
   "ori"`.
2. The sentences, after it stands (`rules: {revision, sentences}`): each ticked
   picture's sentence as the page showed it in full, and the one typed under
   "Anything it got wrong?". A picture's sentence is the manager's note for
   what it suggested (one plain sentence under 120 characters, asked for in the
   reading prompt), or Ori's for pairs and loose songs; an unticked picture's
   is not sent. They go through the suggested-rules queue and its accept-several
   write (`MemoryStore.AcceptRuleSentences`): suggested under source
   `Folder review` and the save's key, accepted together, never left waiting
   in Memory's suggestions; the owner's press outweighs an earlier dismissal,
   and a waiting suggestion of the same words is the one accepted. Every rule
   check applies (300 characters, secrets, control characters); a refused
   sentence is listed and the rest are saved. One already an approved rule, or
   a rule line waiting for approval on this computer, is not added twice. A
   full Home or a Memory revision the page did not see saves none. Whatever
   happens, the reading stands, and the response's `rules.not_saved` can be
   saved again with `POST …/roots/{rootID}/reading/rules {confirm_key,
   revision, sentences}`, which answers only to that linked folder's last saved
   review: never rules without the reading.

**The reading prompt** asks for a note per ruling as that sentence and says Ori
finds older copies of single folders itself. The package's skill is unchanged.

## A read the owner asks for

`POST …/library/reading/ask {note?}` starts the reading part of the manager's
turn after a scan, now, on the saved listing (no scan, no disk). It answers
`202` once the read has started; it is `409` with `reason` `no_manager`,
`no_model`, `no_guidance`, `busy`, `nothing` or `unavailable` otherwise.

- Same runner, caps and rules: `ManagerRunner.AskReading` runs `turn` with the
  reading's tools, at most 3 model calls within the turn's 12 tool calls,
  20,000 tokens and 60 s, and the Home's approved rules. The prompt differs
  only in its first line and, for Ask again, quotes what the owner typed (at
  most 300 characters) as their own words.
- Same receipt: a `proposal_runs` entry with `mode: "read"` and a scan ID of
  `read-` plus its own ID, which names no scan (the validator accepts exactly
  that pairing), closed by `finishProposalRun` and swept by the startup sweep
  like any other.
- One at a time: a press while any of the Home's manager turns is started
  (an asked read or a scan's own turn) is `busy`, and a scan's turn does not
  start its reading while an asked read runs.
- A Home whose package declares no sheet, with no bound manager, with no
  tool-capable model, or whose manager's skill cannot be read, cannot be asked.
  A cleared reading has nothing to read, as before.

The summary's `reading` gains `uncovered` (listed candidates of connected,
active linked folders no reading or choice reaches; zero while a clear stands)
and `asked` (`{status, reason, agent_name, started_at, finished_at}` of the
newest asked read). A review waits for a linked folder when a suggestion waits,
or when an asked read ended after its last saved review and there is something
to see: the review then shows what Ori found, and says the manager suggested
nothing, or that its read stopped at its limit.

## `project_sheet`: the sheet's columns (schema 1)

**Built in group 3.** A Home whose package declares no sheet gets none of the
manager's sheet tools, in its chat or its turn, and no reading is offered there.
The owner can still see, put back or clear a reading it already has.

An optional section of a Home declaration, beside `project_card`. It is kept
out of the Home's durable declaration and read from the installed package.

```json
"project_sheet": {"schema_version": 1, "columns": [
  {"id": "…", "type": "number", "limits": {"min": 1, "max": 960},
   "consent_group": "details"}]}
```

| Type | Declared limits | The type's own maximum | Cell |
| --- | --- | --- | --- |
| `number` | `min`, `max` | finite, `min` ≤ `max`, within ±1e9 | JSON number |
| `integer` | `min`, `max` | whole numbers, same range | JSON integer |
| `flag` | none; a `limits` key is refused | | JSON boolean |
| `text_list` | `max_items`, `max_chars` | 1 to 128 items, 1 to 80 characters | `{"items": [text], "left_out": n}` |
| `timed_text_list` | `max_items`, `max_chars`, `max_seconds` | as above, `max_seconds` ≤ 1e9 | `{"items": [{"text", "at", "end"?}], "left_out": n}` |

- A sheet has 1 to 16 columns and at most two list columns. A column ID matches
  the plugin ID pattern and is at most 64 characters.
- `consent_group` is `details` or `names`, the two scopes of the Home's
  existing song-details consent.
- Refused at install: an unknown type, a duplicate column ID, limits beyond the
  type's maximum, an unknown consent group, or the section without
  `home_sheet_v1`.

**Upgrade.** Adding the section to a Home declaration that has none is a new
accepted class (`AddsProjectSheet`), alone or with guidance and the other
additive classes. `home_sheet_v1` is set aside only when a Home added the
section. A changed, reduced or removed section is refused. The review says, in
the package's own plural noun, that the release adds the details the Home's
manager can ask an app's plugin to fill in and that the update reads nothing.

## `sheet_fill`: the filler (schema 1)

**Built in group 3** (`internal/plugin/sheet_fill.go`). A top-level manifest key
that replaces `project_facts`.

```json
"sheet_fill": {"schema_version": 1, "service_id": "…", "operation": "…",
  "formats": ["…"], "skill": "…",
  "home": {"provider_plugin_id": "…", "program_id": "…", "sheet_schema_version": 1},
  "columns": ["…"]}
```

- The operation is on a declared service, `read_only`, timeout class `long`,
  at least 32,768 output bytes, no scopes. 1 to 8 formats; 1 to 16 unique
  column IDs. Types and limits come from the Home, not from here.
- `skill` is the skill the fill run is given. Ori loads it from the installed
  plugin and requires it to be listed on the role of the Home's recorded
  assistant; otherwise the request is `needs_owner` with the plugin update.
- A column is **fillable** for a row when the Home's installed package declares
  it and an installed, enabled plugin on Ori's reviewed list declares
  `sheet_fill` for that Home, format and column. The first plugin by name wins
  for a format. No other filler is called.
- A plugin that declares `sheet_fill` is never used as a `project_facts`
  reader.

## The fill operation (schema 1)

```json
in:  {"schema_version": 1, "columns": ["…"], "max_file_bytes": 33554432,
      "files": [{"id": 0, "format": "…", "path": "/abs/…", "size": 123456}]}
out: {"schema_version": 1, "files": [
      {"id": 0, "result": "read", "cells": {"<column>": …}},
      {"id": 1, "result": "unreadable"}]}
```

- `result` is `read`, `too_large`, `unreadable` or `failed`. `cells` is a
  closed object keyed by column ID, present with `read`. An absent cell means
  no value. A `read` result includes every requested list column, even empty;
  one that does not is a failed row.
- A file is named by its absolute path, built only from the fed folder, the
  row's folder and one of its project files (its dated file, or, in the fill's
  second pass, another of them), with its listed size and format. Ori holds
  the file open through the call and afterwards checks the held file and a
  fresh open. The plugin opens it without following links, read-only, and
  requires the listed size.
- Bounds a call: at most 8 files, 64 MiB of listed size, 32 MiB a file, 60
  seconds, 262,144 output bytes, and no more files than the output limit
  divided by 32,768. Bounds a fill: 10 minutes and 4 GiB.

## The fill request and its receipt (schema 1)

**Built in group 3**, with the owner's two controls. Stored in the library
document as `fill_requests`, at most 8, never pruning one that is working.

```json
{"schema_version": 1, "id": "…", "request_key": "…", "boot_id": "…",
 "started_by": "manager", "starter_name": "…", "filler_name": "…",
 "columns": ["…"], "rows": 200, "state": "completed", "reason": "",
 "counts": {"filled": 198, "too_large": 0, "unreadable": 1, "changed": 0,
            "failed": 1, "left": 0},
 "failed_rows": [{"row": "…", "reason": "unreadable"}],
 "created_at": "…", "started_at": "…", "ended_at": "…"}
```

- `state` is `submitted`, `working`, `needs_owner`, `completed`, `stopped` or
  `canceled`, named so that an A2A adapter can map them one to one. There is no
  A2A code.
- `needs_owner` reasons: `no_model`, `no_assistant`, `assistant_missing`,
  `plugin_update`, `package_update`. `stopped` reasons: `plugin_failed` (no
  call succeeded, or the plugin was turned off, updated or removed during the
  fill: nothing more is asked of it, what was read stays and the rest is left),
  `time_limit` (a fill limit was reached), `restarted`, `no_call`, `model_error`. `canceled` carries `details_off`, for a consent
  switched off during the fill. A request made without the consent is refused
  and leaves no receipt.
- `completed` includes a fill where some rows failed. `failed_rows` is at most
  20, each a row ID and a reason: those a retry may help (`failed`) first, then
  `too_large`, `unreadable` and `changed`. A row is `changed` when its file is not
  the one the listing saw before the call, after it, or when its result is saved.
- `filled` is every row whose file was read. `empty` (left out when 0) is how many of
  those held nothing for any requested column. A surface never calls an empty row
  filled in, or learned: "4 of 7 songs filled in · 3 had nothing to fill in".
- A fill that had nothing to fill is `completed` and leaves no receipt.
- A Home that was never asked (no consent, given or switched off) has no status. Where
  a fill could run, it has a `fill_offer` instead: the number of rows, counted under the
  grant its owner would be giving. The Home's "Learn them" asks in the words of the
  switch; Allow records the consent the folder agent's offer records (names scope,
  source `learn_songs`, offer `home`) and then makes an owner's request. Not now records
  nothing. A Home whose switch is off is never offered it.
- **The lead asks once** (lead-asks-to-learn). While the offer stands, the summary also
  carries `fill_question`: the offer's row count, the reviewed reader's name, the rows of a
  format no installed filler covers (named by the host's tool table), and the Home's lead
  (its entry agent, with its role and appearance; none when it is gone or paused). The
  Map's set-up card asks it at "N songs found" in the switch's words, and the lead's chip
  asks it when that card is closed. Learn them is the offer's own grant and one owner
  request, as above. Not now (`POST …/song-details/offer`) records only
  `song_details_offer_dismissed_at` on the Home, which is not a consent state: the Home
  stays never asked, keeps its `fill_offer`, and Team and settings still offers. A Home
  that a fed folder's own offer reaches, waiting or answered, is not asked again here.
  Once a fill has completed the summary carries `fill_ranges`, the host's line of what was
  read ("6–24 tracks, 84–128 BPM"), and while one needs an assistant added, `fill_role`.
- **A page reads how it stands** (page-asks-to-learn). The Base's own plugin page
  may read the same standing as a state, counts and a fixed code
  (`FillRunner.Glance`, the `home.fill` read in
  [plugin dashboards](../plugin-dashboards.md#filling-in-a-bases-projects)), and
  may ask Ori to show its own question. The page grants, reads and starts nothing.
- The Home shows the newest request under the **current consent**, how many rows
  a request made now would fill, and why it would need the owner first. Switching
  details off clears the values, not the receipts. Switching back on shows what
  is waiting; it starts no fill. Even if an old request is still canceling, it
  cannot supply a current result or save values under the new grant.
- `package_update`: a filler names this Home and its package declares no sheet,
  or an older one. `plugin_update`: the Home has a sheet and no reviewed, enabled
  plugin fills it, or the assistant's role does not list the fill skill. A Home
  neither applies to has no status, control or tool.
- A row needs filling when it is a song, a filler covers its format, and for a
  requested column's consent group nothing is saved for the current dated file
  and that file is not recorded as too large or unreadable. For the details
  group it also needs filling while one of its other project files (the first
  32 by save time) has no record yet.
- Storage records a consent group as read, not a column, so a request for one
  column fills every fillable column of that column's group.
- One fill a Home. A request while one is working returns the working one; a
  repeated key returns the request it first created, and the same key with
  different content is a conflict.

**Built in group 4.** The manager asks with one tool, `home_library_fill_sheet`, which takes column
IDs, row IDs or "all that need it", and a request key, and returns the ID,
state and row count. It returns no row, path or value.

## The fill run

**Built in group 3.** One bounded run of the Home's recorded app assistant, with
one tool, `fill_rows`, built for that run and offered to no other agent or run.

- The prompt holds the skill, the column IDs and types, and the row count. It
  holds no name, path or value.
- `fill_rows` with no argument fills every pending row in batches and returns
  counts and at most 20 failed rows. With one row ID it retries that row alone
  and returns its result and the counts, at most twice a request, and accepts
  only rows the request issued.
- Ceilings: 42 tool calls, 8 model calls, each 60 seconds and 256 output
  tokens. Ori ends the run without another model call when the first result
  lists no failed row, so a clean fill is one model call at any size.
- The assistant cannot write a cell. Consent is checked when the request
  starts, when the tool starts, before and after every call, and at every save.
- A call that fails, or answers outside the contract, fails its rows and keeps
  nothing of them; the other calls go on. A details column a filler does not fill
  keeps what was saved for the same file.
- A row with several project files is read in two passes. The first reads every
  row's dated file, as above. The second reads the rows' other project files,
  newest saved first, in calls of their own that ask for the details columns
  only, and saves each file's values beside the row's own, keyed by the file
  (`other_facts`); a list column is never asked of them. The second pass never
  changes the outcome of a row whose dated file this fill read: another file
  that fails, changed or is too large is left or recorded without touching the
  row's count. A row with only other files left to read is counted by them. The
  fill's size limit reached in the second pass ends the pass; the fill is
  `stopped` (`time_limit`) only when it leaves a row that had only other files
  to read, and `completed` when every row's dated file was read in it.
- The Home's "Learn them" and "Try again" and the folder card's "Learn them" start one
  for every row that needs it, and list nothing.

## After a scan

**Built in group 4** (`internal/projectlibrary/sheet_turn.go`). The manager's turn
after a scan is told two counts: candidates with no ruling, and rows that need
filling. The second is a part of its own, with only `home_library_fill_sheet` and
at most two model calls; an accepted request ends that turn (`reason: "filling"`).
A second bounded turn, today's brief with its own caps, runs when a fill ends,
whoever asked for it, while that scan is still the latest, has no brief and had no
second turn (`after_fill` on the scan's receipt). A scan with nothing to fill, or
nothing that can be filled now, writes its brief in the first turn. A manager that
does not ask leaves no brief (`reason: "not_filled"`) until someone does. Only the
last scan of a batch is told; the others end `superseded`. A scan gets at most one
brief. Ori never starts a fill by itself. A fill that ends while the first turn is
still running is looked for when that turn is over, however it ends; a first turn
that a restart cut off is over.

A scan reads nothing inside a file and is announced at once. A caller that must
finish a reviewed step of its own on the same library revision holds its scans'
announcements until it is done (`HoldScanEvents`).

## Where the code lives

| Part | Place |
| --- | --- |
| Column types, limits, declaration check, cell check, text cleaning | `internal/homesheet` |
| `sheet_fill` declaration and call | `internal/plugin/sheet_fill.go` |
| `project_sheet` declaration | `internal/projecttemplates/assistant_program_home.go` |
| Reading, outline, review pictures, older versions, asked read | `internal/projectlibrary/reading*.go`, `outline.go` |
| Request and receipt, run and tool, call and check, what a Home shows | `internal/projectlibrary/sheet_{request,run,call,status}.go` |
| The one map from a column ID to a saved field | `internal/projectlibrary/sheet_columns.go` |
| Wiring: team, assistant, model, skill, call | `internal/server/sheet_fill_host.go` |
| The review on the page, the Songs list's line | `library-reading.js`, `library-reading-review.js`, `library-reading-line.js` |
| The owner's route and page | `internal/sessionhttp/assistant_library_fill.go`, `library-fill.js` |

An audit test refuses an application name, a file extension, a column name or a
noun for a project in all of them except the last two, which take the Home's own words.

## Retiring the old path

**Done in group 4.** The `project_facts` call path, `read_listed_songs`, the read
turn and the rule that only a scan starts a read are gone. The manifest key
`project_facts` and the document's `facts_reads` stay decode-only, because both
decode strictly and installed releases and saved Homes hold them. An installed
release that declares only `project_facts` loads, is never called, and counts as
one to update. Saved facts stay, and a file that was read and has not changed is
not read again.

## The Music package (`music-project-management`)

- Plugin 0.6.0 → 0.7.0. Home declaration schema 1 and version 1 do not change.
- `requires_host_features` gains `home_sheet_v1` at the end, five entries to
  six.
- The Home declaration gains `project_sheet` with exactly these columns:

  | Column ID | Type | Limits | Consent group |
  | --- | --- | --- | --- |
  | `tempo_bpm` | `number` | 1 to 960 | `details` |
  | `tempo_varies` | `flag` | | `details` |
  | `length_seconds` | `number` | 0 to 360000 | `details` |
  | `track_count` | `integer` | 0 to 10000 | `details` |
  | `track_names` | `text_list` | 128 items, 80 characters | `names` |
  | `markers` | `timed_text_list` | 128 items, 80 characters, 360000 seconds | `names` |

- Every other field of the declaration stays byte-identical.
  `allowed_project_attachments` does not change.
- The reading's judgement goes into the existing skill
  `music-project-management`. A new skill name would stop existing Homes taking
  the update.

## The REAPER plugin (`reaper-plugin`)

- Plugin 0.13.0 → 0.14.0. Blueprint `reaper-song` 11 → 12. Project team
  `reaper-song-team` stays schema 1, **version 1**: the Music package
  allowlists exactly version 1. Workspace Surface protocol stays 1.
- `requires_host_features` stays at eight: `home_sheet_v1` replaces
  `project_facts_v1` as the eighth.
- `project_facts` and the operation `project.facts.read` are replaced by
  `sheet_fill` and the operation `sheet.fill` on `reaper-service`, format
  `reaper`, Home provider `music-project-management`, program
  `music-producer-assistant`, sheet schema 1, all six column IDs, skill
  `reaper-sheet-fill`.
- `reaper-sheet-fill` is a new skill listed on the role `reaper-assistant` in
  `reaper-song`. It changes the team's digest, so each existing Home is asked
  once to review the updated assistant.

## Releases and floors

Both releases were published and verified on 2026-12-01, and Ori's reviewed
floors moved with the owner's approval: REAPER 0.13.0 → 0.14.0
(`827c472ffa1c12df9c6389247cd39dab888350f7`, blueprint minimum 12) and Music
0.6.0 → 0.7.0 (`d1f1fafd090d9e3ae53c5c10fb63a996eb35ca2a`). Both entries
require `home_sheet_v1`, and REAPER's no longer lists `project_facts_v1`.
`validateContribution` and `CheckRelease` require a release to declare every
feature its entry lists, so a release from before the sheet cannot pass as
reviewed. A floor changes nothing that is installed: a Home on the older pair
keeps every saved value, and says which plugin to update.

Music's floor later moved to 0.8.0 (`125e37c1755c923eb95938573ab7d1f682101280`,
2026-12-03), which adds the declared file tree, then to 0.10.0
(`bd3d4362bcf356397c1df6aea601c5366a930863`, 2026-12-08), which adds the
package's Songs page, then to 0.11.0
(`b925062ab9ff82f22abe47298c2e73f8f92d305b`, 2026-12-09), whose page shows the
sheet's empty numbers and asks Ori to fill them in, then to 0.12.0
(`50842eb34da8cd76c329edb2bac84975962d6834`, 2026-12-12), which calls the type
Music Production Base, then to 0.13.0
(`01662b98f1710582f6fff837fdaca71309ba80e9`, 2026-12-12), which gives the Tags
field kinds and keeps Last saved only in the Files tree, then to 0.14.0
(`e7b68c200e04151a833f8cbcac675d1e3fffcbb9`, 2026-12-14), which ships the plain
song team for songs made in other apps. Music 0.15.0
(`7890e9bfbd29c3cf685b1dd5e0dc89684c3f4c9a`, 2026-12-16) adds guided setup,
Overview and manager actions. Music 0.16.0
(`69f5dcf25015a4dd30f57062b5aaba6e89d9ded3`, 2026-12-19) adds studio setup
questions and Portfolio Manager guidance. Music 0.16.1 and REAPER 0.14.2
include package icons. The current reviewed floors are Music 0.17.0, which
matches the Songs page's words to Ori's Overview, and REAPER 0.15.0, whose
studio blueprint 2 changes assistant guidance. Neither changes the sheet.
See [independent-program-homes.md](independent-program-homes.md).

An older Ori that does not know `home_sheet_v1` steps down to the previous
release of each plugin.
