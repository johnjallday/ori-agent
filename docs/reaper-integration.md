# Ori’s REAPER integration

Ori’s REAPER integration is an optional local contribution for organizing and assisting with REAPER projects. It is not an audio plug-in, VST, effect, or instrument, and it is not installed into REAPER’s FX path.

## Independent Music Production Base

The new source contract separates two optional providers:

- **Music Project Management** owns Music Production Base, its Portfolio Manager and optional Sample Library Manager declarations, Base stages/reflection bounds, and the canonical `music-project-management` skill. It is content-only: no REAPER dependency, project blueprint, Workspace Surface, MCP server, or runtime process.
- **REAPER Plugin** owns the Reaper Song blueprint, its project team (one **REAPER Assistant** since 0.9.0; earlier releases declared a Producer, Mix Engineer and Songwriter), `.rpp` scaffold and typed inputs, project setup, REAPER skills/capabilities, and optional live-control service. It references the Base by exact provider/program identity rather than owning or bundling it.

Both independent contribution forms require `independent_program_homes_v1`. Either package can be installed first. With REAPER installed first, both the Reaper Song card in Create Workspace and the **Set up REAPER** quest's group screen say it needs Music Production Base from the separate Music Project Management plugin, in the same words. Both offer **Install Music Project Management…** as the primary action. That installs the plugin's latest reviewed release after the usual trust review, then enables it. Ori never fetches it on its own and never creates a fallback Base. With Music installed first, the Base can be created and staffed before any REAPER project exists. An explicitly customized standalone Reaper Song remains Base-free and needs only its project role.

The coordinated release used Music Project Management `v0.1.0` at `5f748d2de4457ac9dd02ea1ec31e34e1493744cf` and REAPER `v0.8.0` / blueprint v9 at `3e3234bfae3465f909fe2aa5189f685a41c7a2ed`. Ori `v0.0.115-rc.1` supplied the compatible host before those packages were published. REAPER `v0.9.0` / blueprint v10 at `0a597684f3b181735c961bfb44ed5c2b80994814` replaced the three-role team with one REAPER Assistant. The [current reviewed floor](#reviewed-floor-and-latest-release) also supports a shared Studio assignment. Music Project Management `v0.1.1` is a guidance-only update that existing Bases take through the reviewed Base package upgrade (`architecture/independent-program-homes.md` §6.1).

See [Independent Assistant Program Homes](architecture/independent-program-homes.md) for the exact declaration, reciprocal authorization, provenance, availability, and no-migration contract.

## Start and resume setup

Setup happens in two quests. Opening either one does not install software, connect a folder, create a workspace or agent, open REAPER, or enable live control. See [Plugin-owned setup quests](plugin-setup-quests.md) for the declaration and rollout contract.

**1. Install Ori REAPER Plugin.** Before the plugin is installed, open it from **Plugins → Available integrations → Guided Setup** (Plugins is under the Settings gear → **Tools & integrations**), from the accepted music-production assistant's setup card, or with `/?setup=quest&source=host&quest=install_ori_reaper`. It has two steps:

1. **Install Ori REAPER Plugin** — or continue with a verified installed integration. Choose **Install plugin**, check the review, then choose **Install**: Ori downloads the latest reviewed release, checks its fingerprint, and installs it switched off. The review shows the **Release version** and the **Minimum reviewed version**. Then choose **Enable plugin** and **Enable**. Installed, enabled, and verified are separate states. An existing installation from the official unpinned Git URL, or from an exact commit older than the minimum, offers **Review verified replacement**, including when its version already matches the latest release. Review the disclosure, then choose **Replace with reviewed version**. This installs the latest release’s exact commit, preserves the enabled state, and does not delete workspaces or project files; runtime access may need review again. Cancel changes nothing. **Check Again** refreshes status without installing or replacing anything.
2. **REAPER plugin ready** — shows the installed version, with **Continue: Set up REAPER** as the primary action and **Open Plugins**. Continue opens the plugin's quest in the same window.

**2. Set up REAPER.** The installed plugin's own quest. Open it from Continue, **Plugins → Guided Setup**, the Reaper Song template's **Open Guided Setup** in the workspace picker or on **Templates**, or the assistant's setup card once the plugin is installed. All entries resume the same saved quest without requiring an accepted Personal Assistant offer. It has two screens:

1. **Build Your Music Production Group** — if Music Project Management is not installed yet, the screen says Music Production Base comes from that separate plugin and offers **Install Music Project Management…**, **Open Plugins**, and **Check Again**. The install shows the release, the minimum reviewed version, the source and everything the plugin registers, then installs and enables it only after you choose **Install**; the screen then moves on by itself. If the plugin is installed but switched off, the screen offers **Enable Music Project Management**; if the two plugins need an update to work together, it offers **Review update**. Once the Base provider is ready, choose **Build Group** to open the shared Create Workspace dialog in its fixed guided-Group context, with **Music Production Base** prefilled. Review the name and build the canonical Music Production Base, or reuse the existing Base unchanged. This creates no agents, projects, schedules, or access grants. The ordinary Group creator instead presents a Group Roster before final creation; its reviewed Manager is scoped to that group's files and notes rather than member project access. Use this screen for the setup-specific Base.
2. **Create New Workspace** — the shared creator opens at **Details → Team → Review**, with the group and Reaper Song blueprint selected. Choose **Create New Project** or **Import Existing Project**. Its review covers the exact project files, File-only starting mode, and separately scoped group/project roles. Opening the project application is off by default in this flow.

There is no separate REAPER preparation screen. Web Remote, runner and exact-project checks belong to the new workspace's own Setup Wizard in workspace Settings.

If the plugin is later disabled, removed or unverified, the quest shows one **The integration needs attention** panel with **Open install quest**. If saved progress came from an older quest layout, the quest offers **Start over**, which resets only setup progress and keeps the group, project and team.

Group creation and workspace creation are separately confirmed. Choose **Do this later** at any point. Home’s Today view reports the server-derived setup state and provides **Review setup** or **Continue setup** without repeating completed consequences.

The journey can either:

- connect an existing folder after you choose the exact folder and, when needed, its authoritative `.rpp` file; or
- create a new managed project from the reviewed Reaper Song blueprint.

An existing external project stays where it is. Ori does not move it or write Ori metadata into that external folder.

### Review a song or collection

Choose **Show me a folder**, select the folder, then **Review setup**. Recognized
REAPER songs and collections open **Review music folder setup** in the shared
Create Workspace dialog. Attaching the folder does not open the dialog or run
setup. Chat keeps a short suggestion and **Review setup** / **View setup status**
link, not a second active confirmation form.

The dialog identifies the selected folder, Music Production Base, its current
team and later project assistant, and the consequences of the final action.
**Review choices & requirements** exposes supported project-file choices and
existing prerequisite reviews; **Adjust…** opens Guided Setup and hands off to
the quests above.
Install, replacement and enable actions retain their existing disclosures and
explicit approval. Returning reads current readiness; it never confirms setup.
Only one dialog is active, including during prerequisite review.

Closing or Escape before confirmation hides the review without accepting or
declining it. Reopening preserves supported same-page edits while the source is
valid. Separately approved prerequisite changes are not undone by closing.
After confirmation, closing does not cancel the accepted operation: **View setup
status** observes that same run. Reload restores canonical saved state, not an
unsaved draft or expired folder access.

This is a shared presentation shell, not a new setup engine. The folder offer
and its reviewed plan still own setup. No plugin protocol, release or reviewed floor is
changed by this dialog.

- **A REAPER song** (a folder with one `.rpp`) is a portfolio of one, and the Base comes first. Your assistant's card sets up (or joins) Music Production Base: it installs what is missing, builds the Base and its Portfolio Manager if there is none, connects the song's own folder to the Base's library and lists the song. The folder around it is never connected, listed or read. **Set up Music Production Base** stops there, and the card says **Go to Music Production Base**. That link opens the Base in Map mode with the assistant drawer open on the Portfolio Manager (`/workspaces/<home>?mode=map&panel=assistant`). The manager's first message offers the song ("I listed <song> in Music Production Base. Want me to open it and hire the REAPER Assistant?"), with a card under it that shows who it hires, asks what the assistant should do, and lists what opening does. The message is written by Ori from the Base's suggestions, not by a model, and is not saved to the manager's chat. While exactly one song is offered, a plain reply to the manager becomes that song's brief (Send reads **Use as brief**; no turn runs), and the card's field stays editable. **Not now** folds the card for this tab and gives the ordinary manager chat back. The card's one press, **Open <song> & hire**, has the Portfolio Manager open the song through the library's own reviewed open (the one behind the library row's **Open**): the song's workspace in File-only mode with your brief as its goal, the shared REAPER Assistant, and a first read-only ticket for you to start. Placement adds no model call; optional library briefing can still attempt a configured model call independently. In Map mode on a wide enough window the press first asks where the song's building goes: the drawer closes, a preview follows the pointer, and a click on open ground inside the Base (or Enter) runs the open; a point outside the Base is refused, Escape returns to the conversation with nothing run, and **Use automatic placement** runs it at once. The chosen point is saved once, after Ori has checked the opened workspace is new and inside this Base; a failed save keeps the open and says to use Move. Details mode, a narrow window or a map still loading take automatic placement. Either way the card becomes the manager's receipt and the building is selected on the Base's map. The Base's own page (`/workspaces/<home>/assistant`) keeps the same suggestion card as a fallback. A later song, once the Base is ready and staffed, sets nothing up on the assistant's card: it only says **Go to** the Base, where the manager offers it the same way; the Needs-you row links there too. The Base keeps a record of the songs a setup opened, and the receipt and the Needs-you report name the Portfolio Manager. A song folder with several `.rpp` files offers the choice in **Review choices & requirements**, and the manager's later Open retains that reviewed file; a missing Default model stops before any workspace is made, and **Try again** finishes the same run.
- **A portfolio** (a folder of song folders, for example 200 of them): installs both plugins, builds the Base and its Portfolio Manager, starts the Base's library, connects the folder and lists every song — names and project files only. Listing makes **no** song workspace.
- **Setup advice before the first song.** Review the REAPER Assistant on the Base's Assistant page. You can ask about buffers, audio devices and defaults without a Portfolio Manager, Studio or an open song. Advice does not read settings or use a song's files, tools or conversation. Hiring for advice alone leaves song sharing off.
- **Optional Studio.** Create the catalog without hiring anyone. On its Catalog page, review who will answer: the Base's verified REAPER Assistant, or a new hire if there isn't one. This does not approve inspection or turn on song sharing. Answers cite current authorized entries and show coverage. Withdrawing a source removes its entries from new answers. If an older Studio has its own assistant, **Not now** keeps that assignment. A confirmed switch changes only the reviewed seat; the former assistant's definition and conversations stay separate. Customized seats are not automatically replaced.
- **Opening a song** from the Base library creates its workspace in File-only mode. With **Add my REAPER Assistant to songs I open** on, the first song reuses the verified hire or creates one under a free name. With it off, a new song opens without an assistant. A folder with two `.rpp` files asks which one first.
- **One REAPER Assistant per Base.** The Base shows one identity with separate destinations for Studio and staffed songs. Each song keeps its own conversation, tools and local overrides. A change to the shared model or prompt reaches songs except where you edited the song's copy. After a plugin update changes the project team, the Base asks once — **Review the updated assistant** — before more songs get it. A song that already has its own agent keeps it.
- None of this opens REAPER or turns on live control: Ori-assisted mode stays its own review inside each song.

### Place the Base before opening projects

For a new Base, **Review setup** opens the reviewed Base setup dialog. **Group
name** is the Base's read-only name, not the song's name; the editable **Later
project goal** belongs to the song that can be opened afterwards. Its **Later project · REAPER Assistant** row
is assigned only on that explicit Open, not by Base setup. Choose **Place & set up on map** to preview
an empty group frame. Enter, a valid map click, or **Set up Base here** confirms
that same reviewed setup once. Hovering, panning and Back/Escape do not set
anything up. **Use automatic placement** clears the manual point and still
requires **Set up Base**; it also works in Tree or narrow/zoomed layouts where
manual placement is unavailable.

**Base ready** means the Base/library phase succeeded, not that a song workspace
was opened. A library can list many songs while the map has no project buildings.
Use **Go to Music Production Base** for the Portfolio Manager's offer in the
drawer, on the Base's map. A single song's building can be placed inside the
Base with a click there (see above), or at automatic placement; the library's
own **Open** uses automatic placement. The saved Base anchor and previously
placed projects stay where they were.

An existing Base offers **Show on map** and **Move group**, never automatic
repositioning. Show reveals the actual district; Move starts the normal group
movement gesture, with Escape to cancel. Neither alone saves geometry.

If setup succeeds but saving the position fails, the Base remains real and uses
its automatic layout. **Retry position only** checks the original Base and point
again without reinstalling, hiring, scanning or opening a song. An occupied or
independently changed position requires explicit Move, not a substituted point.
A lost setup reply is observed, not resent. Reload/history never replays a manual
point; use Show/Move if that in-memory choice is gone. An incomplete setup keeps
its actual resources and source-owned recovery, rather than claiming Base ready.

## File-only and Ori-assisted modes

**File-only** is a complete supported mode. It uses the exact project files you approved and ordinary task confirmations. It does not configure or test Web Remote, stage a runner, grant live-control scopes, or require REAPER to be open.

**Ori-assisted** is optional. Its setup page shows each permission-bearing action immediately before confirmation. REAPER application detection, Web Remote checks, runner registration checks, exchange-root checks, and open-project verification are read-only. Ori does not automate REAPER Preferences, the Action List, macOS privacy prompts, or REAPER configuration files.

A blocked or later-regressed live check affects only live operation. Existing projects, file-only work, staffing, tasks, portfolio records, and sample records remain readable. Return to the project’s setup panel to repair live control or continue in File-only mode.

## Base and project roles

The music group is the canonical **Music Production Base**, not an extra wrapper. Its chosen display name does not change ownership. New independent Bases are identified by owner, Music provider, and program ID—not by the REAPER provider, parentage, or display name. They group exact linked projects without inheriting their folders or runtime grants.

- Music Project Management owns the Base-scoped **Music Portfolio Manager**, which can report reviewed project status, maintain Base-owned portfolio fields, and prepare a confirmed handoff to one exact linked project.
- REAPER owns each project's role bindings (one REAPER Assistant since 0.9.0; a project created from an earlier release keeps its Producer, Mix Engineer and Songwriter). Their prompts, model choices, memory, task history, grants, and live state are not shared with the Base or sibling projects.
- The Base and project declarations carry separate immutable provider versions, generations, fingerprints, and digests on each exact link. Both providers must be available for a handoff; Base-only edits and project-only staffing retain their narrower provider gates.
- No configured model is required for deterministic setup and catalog operations. Chat or execution is labelled unavailable until a compatible model resolves.

Connecting another project creates an independent resumable child setup. It reuses the same compatible integration and Base, while requiring explicit project connection, mode, and project-team review for the new child.

## Authorized folders and Sample Library

A project receives access only to its exact reviewed project folder. Parentage under Music Production Base is organization, not permission inheritance.

The optional **Sample Library** add-on is separate from the optional Sample Library Manager role. Connecting an exact sample folder does not scan it. **Index metadata** performs one bounded scan when requested. Content analysis is a separate per-folder choice limited to reviewed hashing and embedded-tag readers; Ori does not decode audio, infer BPM/key, render waveforms, transcribe, audition, upload, or execute samples.

Projects can search the active Base catalog without receiving the source-folder grant. A sample handoff previews and copies only the selected files to one exact linked project destination. Source files remain unchanged.

Revoking a sample folder stops future catalog use and removes its active entries without deleting source files or confirmed project copies. Removing the add-on follows the same preservation rule.

## Resume from REAPER Recent Projects

On the Music Base’s page with its Project shelf (**Team and settings**), the **REAPER Recent Projects** panel’s **Allow for this Base** lets Ori compare exact library file locations with REAPER’s last-written Recent Projects on this computer. The panel checks on return; **Refresh from REAPER** checks on demand. A grouped Song assistant can point to this control (`/workspaces/<home>/assistant#reaper-recent-projects`; an older link to the workspace page is forwarded there), not run it. Neither action starts REAPER, scans a folder, creates workspaces, or needs a staffed Base. The profile’s template detection grants none of this access.

A match is a position in that list, not proof a song was opened, saved, edited, or worked on. **Last checked** dates Ori’s successful comparison. A complete comparison with no matches replaces the old list; an incomplete check retains the dated result and filters out projects no longer available. Ori’s own session notes remain separate. **Open workspace** stays in Ori; **Open in REAPER** is a separate local action for a verified attached file.

Sharing is optional and separate. Only the bound Portfolio Manager in the owner’s foreground Base chat can request up to five ordered catalog titles and IDs with their check time, then look up the song’s saved next step. This sends them to that chat’s model provider; the raw tool result isn’t saved as a review trace or memory. **Forget** removes the local snapshot and withdraws both grants, even with REAPER disabled. It doesn’t clear REAPER or erase previous chat replies.

Ori’s reviewed project-tool row binds the Base and reader identities, eligible file format, assistant role and signed application. Only the app name, format and panel anchor go to the owner UI. The **Open in REAPER** button, here and on a song’s row in the Base’s Files tree, uses the same `open-in-app` owner route as any reviewed project application: the request names the expected linked workspace, never a path, bundle or signing requirement. A reader match is not permission to open a file.

A song whose folder holds several `.rpp` files is asked about on every open. The first request names no file and is answered `409` with `reason: "needs_choice"` and the files (`files`: `name` and `saved_at`, newest saved first; `project_files`: the names); nothing opens. While the Base's song details are on, a file the Base holds numbers for also carries `facts` (`tempo_bpm`, `tempo_varies`, `length_seconds`, `track_count`), and the list shows them under its name ("96 BPM, varies · 1:15 · 3 tracks"): a fill reads every `.rpp` of a song, not only the newest, so two takes can be told apart before one is opened. The numbers are shown only for the very file they were read from (same name, size and save time); a file saved since shows none until the next fill. The browser shows them and the second request adds `selected_file`, the name that was picked. Ori opens it only when it is in the list Ori itself reads at that moment: a regular file with the app's extension directly inside the folder the song was set up with. A link, a folder, a name that starts with a dot, another app's file and anything in a subfolder are never listed, a name with a path in it is refused before anything is read, and the song's own attached file must still be the one that was set up, or nothing in the folder opens. No choice is remembered. A song with one such file opens on the first request, as before.

The reviewed floors now supply Music 0.16.1 and REAPER 0.15.0. At runtime Ori still checks the installed packages and REAPER’s private `project.recents.read` declaration. Installing the pair does not grant access to Recent Projects. To check local candidates without reading a real profile, use `scripts/reaper-demo.sh test --suite resume --music-source <music-worktree> --reaper-source <reaper-worktree> --install-order music-first` (repeat with `reaper-first`). The suite uses synthetic songs, a disposable Base, no desktop launches, and only a scripted loopback model for its chat case. It refuses a system-wide portable `reaper.ini`, including a dangling link.

## Templates on the Base profile

Music Production Base can remember which REAPER project and track templates
exist, so its agents know them and a later release can start a song from one.
Ori never opens those folders itself: the REAPER plugin lists them, through one
read-only operation, only after the owner agreed.

- **The operation (REAPER plugin 0.10.0).** `profile.read`, policy `read_only`,
  timeout class `fast`, input `{ "include_templates": bool }`. Output:
  `{ app, installed, version?, templates_available, templates?, truncated }`,
  where each template is `{ name, kind: "project" | "track", file, modified_at? }`.
  With `include_templates: false` it reports installation and version only.
  With `true` it lists `ProjectTemplates/*.RPP` and
  `TrackTemplates/*.RTrackTemplate` under the same REAPER resource folder the
  plugin already resolves for `reaper.ini`: names and bare file names only, at
  most 64, then `truncated: true`. It opens no template and changes nothing.
  The version is the release number from the application bundle's own metadata
  (`7.28`). The resource folder is the per-user one, or the folder beside the
  bundle when a `reaper.ini` there makes the installation portable. No symbolic
  link is followed. `truncated` also covers what the read does not name: a
  templates folder's subfolders (their contents are not listed), a template
  that is a link, a name that is not one plain visible line, and a folder that
  could not be read. The plugin cuts the list to its declared 32 KiB answer
  itself, so Ori never has to refuse an answer whole for its size.
- **How Ori finds it.** The plugin names the operation at the top level of its
  manifest, `"home_profile_facts": { "service_id": "reaper-service",
  "operation": "profile.read" }`, and requires host feature `home_profile_v1`.
  Ori accepts the key only when it names a declared `read_only` operation of a
  declared service. Which application a plugin answers for comes from host
  tables (the Base's allowed project plugins, the reviewed registry and the tool
  table's template folder names), not from the plugin's word.
- **What Ori checks.** The call is machine-level (no workspace, project, data
  root or scope). Ori applies the operation's declared timeout, output byte
  limit and output schema, then bounds every value again: an answer for another
  application, more than 64 templates or an unknown key is refused; an item with
  a path-like file name, an unknown kind, a multi-line name or a name that would
  not read as what it is (text-reordering marks, nothing visible) is dropped and
  the list marked incomplete. Only names, kinds, bare file names and modified times
  are stored. Never an absolute path.
- **Consent.** Templates are listed only after the owner agreed: by pressing
  **Set up** on a card whose profile line said so and that created the Base, or
  by **Review** then **Read templates** on the Base's profile card. **Forget**
  clears the list and withdraws the consent in one write. **Detect again** asks
  the operation for the version only.
- **Reviewed floor.** The floor stayed at 0.9.0 while this read was added,
  moved to 0.12.0 with the project reader, and is now 0.15.0 (see "Reviewed
  floor and latest release"). A Base whose installed REAPER plugin has no such operation works
  otherwise unchanged and shows "Update the REAPER plugin to read templates." in
  the templates row.
- **Checking a candidate.** `ORI_REAPER_PLUGIN_PATH=<plugin checkout> go test
  ./internal/plugin/ -run TestLocalProjectPluginFactsOperationFitsTheHostContract`
  checks the candidate's declared operation against what Ori sends and accepts.
  `ORI_MUSIC_PLUGIN_SOURCE=<music checkout> ORI_REAPER_PLUGIN_SOURCE=<plugin
  checkout> ./scripts/smoke.sh home-profile` installs both in a disposable
  sandbox with fixture template folders and drives Review, Read templates, Read
  again and Forget in a browser through the real service.
- **Not in this release.** Starting a song from a chosen template, reading
  inside a template, and Logic or Ableton templates.

The Base also detects which of REAPER, Logic Pro and Ableton Live are installed
(an `Lstat` of their bundle names in `/Applications` and `~/Applications`;
nothing inside a bundle is read). Logic and Ableton are detected only: there is
no integration for them. In a sandbox, `ORI_APPLICATIONS_DIR` replaces
`/Applications` so a fixture decides what is "installed".

## Independent lifecycle and no migration

Disabling or removing REAPER pauses REAPER-owned operations and project-provider actions while preserving the independent Base, manager, linked project records, project teams, tasks, and files. Disabling or removing Music Project Management makes Base coordination and its managed skill unavailable while preserving REAPER project-local and file-only state. Reads do not reinstall either provider or rewrite persisted availability. Reinstalling the same exact providers restores availability without creating another Base, manager, project, link, handoff, grant, or schedule.

The independent contract is fresh-setup only. Existing combined schema-1/2 Bases and links remain readable under their recorded REAPER-owned identity. A same-name legacy Base is not adopted, transferred, copied, relinked, rewritten, or deleted. The older explicit migration path for compatible combined workspaces remains separate and does not convert ownership to Music Project Management.

Linked projects must be explicitly disconnected before organizational reparenting. Removing Music Production Base uses a dedicated impact review and preserves child projects and external files by default.

## Reviewed floor and latest release

Ori’s reviewed registry entry for this integration is a **floor**, not a pin. A person reviewed the `johnjallday/reaper-plugin` repository and its minimum release; every later stable release from that repository is accepted once Ori’s automatic identity, host-feature, blueprint, program, platform and artifact checks pass. The entry in `internal/reviewedintegration/entries.go` holds:

- Minimum reviewed version `0.15.0`, the first with Studio blueprint 2. It retains the waveform icon and `sheet_fill`.
- Fallback commit `1318eb908e5a5be27ab10356919b79a39db916bd` (the `v0.15.0` tag’s commit), installed when the latest release cannot be checked.
- Blueprint `reaper-song` at version 12 **or later**.
- Referenced Base program `music-producer-assistant` schema 1 and surface protocol 1, both **exact**.
- Required host features `blueprint_inputs_v1`, `home_profile_v1`, `home_sheet_v1`, `independent_program_homes_v1`, `resource_workspaces_v1`, `setup_quests_v2`, `specialist_setup_journey_v1` and `template_group_requirements_v1`: all eight the 0.15.0 manifest requires. `home_sheet_v1` replaced `project_facts_v1` in 0.14.0. The private reader adds no host feature. A release may require more, as long as this Ori build has them.
- Platform `darwin/arm64`.

### How the latest release is chosen

When the install step is read, Ori resolves the latest stable release at or above the floor:

1. It lists the repository’s GitHub releases (`GET https://api.github.com/repos/johnjallday/reaper-plugin/releases?per_page=30`), sending `GITHUB_TOKEN` or `GH_TOKEN` as a bearer token when one is set. Drafts, prereleases, tags that are not versions after removing a leading `v`, versions with a prerelease suffix such as `-rc.1`, and versions below the floor are skipped. The highest remaining version wins.
2. It resolves that tag to a commit with `git ls-remote --tags` against the reviewed repository, using the peeled commit of an annotated tag.
3. The install step installs `https://github.com/johnjallday/reaper-plugin#sha=<commit>`. The downloaded artifact’s size and SHA-256 are still verified against the manifest at that commit, exactly as before.

The result is cached in the Ori process for one hour, and the daily plugin update check refreshes it. While the releases API is failing, Ori retries at most every five minutes. One lookup has a ten-second budget. The review is bound to the release it shows: if the latest release changes between review and confirmation, the confirmation is refused as stale and must be reviewed again.

### Which installations the guided setup accepts

| Installed from                                           | Version                                 | Guided setup                                                                                                                                                                                     |
| -------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| An exact official commit (`…#sha=<40 hex>`)              | At or above the floor                   | **Verified** against its own version, with no network lookup. The step stays complete when a newer release appears; that update shows only on the Plugins page and in Home’s **Updates** flyout. |
| An exact official commit                                 | Below the floor                         | **Review verified replacement** with the latest release.                                                                                                                                         |
| The official unpinned URL (`…/reaper-plugin` or `….git`) | Any, up to the latest release           | **Review verified replacement** with the latest release, even at the same version number.                                                                                                        |
| The official unpinned URL                                | Newer than the latest release Ori knows | Blocked with **Manage integration**. Ori never offers a downgrade.                                                                                                                               |
| The configured local development copy                    | At or above the floor                   | Accepted and labelled **Local development copy — not release-verified**.                                                                                                                         |
| Anything else                                            | Any                                     | Blocked with **Manage integration**.                                                                                                                                                             |

A replacement or install is never applied from a status read or a review alone. Older Ori builds, from before the floor, still pin one exact release and report an identity mismatch for a newer installation; update Ori rather than reinstalling the plugin.

### Updates on the Plugins page

An installation from an exact official commit **or** from the official repository’s unpinned URL (`https://github.com/johnjallday/reaper-plugin`, with or without `.git`) follows the newest published stable release that this build can load. The update check never reads the repository’s development branch for these installations, so a version that `main` declares but that has no published release is never advertised. A release that needs a newer Ori (a host feature, protocol, program schema or platform this build lacks) is skipped in favour of the next one down; a release that cannot be verified for any other reason offers nothing rather than an older release, and the last result is kept.

The notice reads “Reviewed release X is available.” for these installations, and “Source version X is available.” for every other plugin.

**Update** on the Plugins page discloses the release’s trust report and replaces the plugin from that release’s exact commit, keeping its enabled state. It never downgrades. An unpinned installation with no newer loadable release is refused with a message (HTTP 409, `reviewed_release_current`) instead of being updated from the development branch; an exact-commit installation with nothing newer keeps following its own recorded commit, which changes nothing.

Local copies, other spellings of the official URL (a `#ref=` branch, SSH, `http`, a trailing slash, different letter case) and every other plugin keep following their recorded source and are never labelled as reviewed releases. Guided setup treats those spellings the same way: it blocks them with **Manage integration**.

### When the latest release cannot be checked

If the releases API is unreachable or rate-limited, Ori uses the last release it resolved in this process, or else the floor’s fallback commit. When the step then offers an install or replacement it adds: “The latest release could not be checked. Ori will install the minimum reviewed version.” The actions are unchanged. Installing still downloads the release asset from GitHub, so a fully offline machine cannot install. Restarting Ori clears the cache.

For demos and end-to-end tests, `ORI_INTEGRATION_RELEASES_API` overrides the releases API. It is accepted only as a plain `http` URL on `127.0.0.1`, `::1` or `localhost`; anything else is ignored with a warning. The tag-to-commit step always reads the real repository, so an override can only choose among official tags at or above the floor. To see the fallback note:

```bash
ORI_INTEGRATION_RELEASES_API=http://127.0.0.1:9 ./scripts/demo-server.sh 8931
```

### When the floor moves

A plugin release that keeps its blueprint version, program schema, protocol and required host features needs **no change to Ori** for compatibility. The owner separately approved raising the floor to 0.15.0 so the reviewed fallback also carries the shared assistant guidance. Version 0.8.0 changed those assumptions, so the floor moved only after the compatible host RC, Music package, REAPER tag and REAPER artifact were published and verified. Version 0.9.0 raised the blueprint to v10 (one REAPER Assistant) and moved the floor the same way, after its tag and artifact were published and verified. Future floor changes follow the same order:

1. Confirm the new tag and release exist on `johnjallday/reaper-plugin`, and record the tag’s resolved commit.
2. Download the published `darwin_arm64` asset and its checksum. Compare size and SHA-256 against the manifest at that commit, and confirm the executable reports the new version.
3. Update `MinimumVersion`, `FallbackCommit`, `MinimumBlueprintVersion`, `RequiredHostFeatures`, exact schema/protocol fields, registry tests, fallback digest and the evidence below.
4. Run the checks below.

A locally built candidate is not release evidence. A squash merge upstream changes its commit identity, so the fallback commit is always the published tag’s commit.

### Verification evidence for the fallback release

- [REAPER v0.15.0](https://github.com/johnjallday/reaper-plugin/releases/tag/v0.15.0) points to `1318eb908e5a5be27ab10356919b79a39db916bd` ([plugin PR #28](https://github.com/johnjallday/reaper-plugin/pull/28)). Its tree matches tested candidate `cc9728a`.
- Downloaded asset `reaper-plugin_v0.15.0_darwin_arm64`: **9,493,538 bytes**, SHA-256 `1f0b5c67c196552cd9c1edf62faf5a367824f0a9cfc295a3a304d4b1dddae02c`. The bytes, reproducible build, published checksum, release metadata and tagged manifest agree. The downloaded plugin CLI reported `0.15.0` with `version`; this did not open REAPER.
- Studio blueprint 2 updates the role wording and catalog guidance. Song blueprint 12, both v1 teams, the setup quest, service operations and protocol are unchanged. The [independent Music floor](architecture/independent-program-homes.md) supplies the Base.

### Rerun the checks

```bash
# Fresh install → separate enable, and official-URL install → reviewed
# replacement, once with the fallback forced and once with the live resolver.
ORI_TEST_REVIEWED_INTEGRATION_RELEASE=1 go test ./internal/setupjourney \
  -run '^TestReviewedIntegrationPublishedRelease$' -count=1 -v

# The published exact-commit source meets the host contract and the floor.
ORI_REVIEWED_PLUGIN_CANDIDATE='https://github.com/johnjallday/reaper-plugin#sha=1318eb908e5a5be27ab10356919b79a39db916bd' \
  go test ./internal/plugin ./internal/reviewedintegration \
  -run 'TestReviewedCandidateHostContract|TestReviewedCandidateMeetsTheFloor' -count=1 -v
```

The fallback run points the resolver at an unreachable loopback API and checks the fallback asset’s exact size and digest above. The live run resolves the latest release and checks that the installed record carries that release’s commit and that the artifact’s SHA-256 equals the digest its own manifest declares. Both use temporary plugin stores and inert component registrars: they download and verify release bytes but do not launch a plugin service, open or control REAPER, or touch user workspaces. The official-URL fixture fails for review if the external default branch is ahead of the latest release. Unauthenticated GitHub API calls are limited to 60 an hour, so export `GITHUB_TOKEN` for repeated runs. Release/install verification is not a live-project verification claim.

### Release history

- **0.5.0** (commit `1f494db5a39d8c13f6149943b28e6a506d19631a`, SHA-256 `2bbf6b77418119cb21e827a407c8d5886e3effdb593ec0ad274e20d7d69c2ca9`) declared no setup quest, so its install quest offered only **Open Plugins**. v0.5.1 and v0.5.2 require the retired `setup_quests_v1`, so this host refuses their manifests until the plugin is updated.
- **0.6.0** (commit `03af9fda3e6b9d8cc3c0496c5e9ef6df99e870b9`, SHA-256 `4def4fec14ecf083b0358c686c608514d4b9afff99dd810f1184213312770119`) is the first release that declares `reaper_setup` version 2 under `setup_quests_v2`, with blueprint version 7. It is below the floor, so an exact-commit installation is offered a reviewed replacement with the latest release.
- **0.6.1** only drops the retired agent `type` key from the blueprint roles (reaper-plugin#9, following ori-agent#490). It was the previous combined-contract floor.
- **0.8.0** separates Music-owned Base authority from REAPER-owned project authority, requires Music Project Management 0.1.0 and the independent-Base host feature, advances Reaper Song to v9 and setup quest to v3. It was the reviewed floor until 0.9.0.
- **0.9.0** (commit `0a597684f3b181735c961bfb44ed5c2b80994814`, SHA-256 `dd0df90c1735e9a059e61b2aa0c69bc4f128122ffc56d9ed1f3969a261d52ed7`) staffs one **REAPER Assistant** per project instead of a Producer, Mix Engineer and Songwriter, advances Reaper Song to v10 and setup quest to v4 (staffing copy only), keeps the project team at schema/version 1. It was the reviewed floor until 0.12.0. A project created from an earlier release keeps its recorded team.
- **0.10.0** and **0.11.0** added the template-list read (`home_profile_facts`, host feature `home_profile_v1`) and the REAPER Studio (the `reaper-studio` blueprint and `resource_catalog`, host feature `resource_workspaces_v1`). Neither moved the floor: an Ori that has the features accepts them, and one that lacks them refuses the manifest.
- **0.12.0** (commit `ea85c6692e49ddaaf83ae3f9e17ede17fe6385e3`, SHA-256 `29d2f5320f890a3067f674421d3239ce1debf4a0a46bd3baa379de1587c4c478`) adds the project reader (`project_facts`, host feature `project_facts_v1`): one read-only operation, `project.facts.read`, that reads the tempo, length and track count of project files Ori names (and, only when the person agreed, their track names, markers and regions) with no running REAPER. It was the reviewed floor until 0.12.1. Ori no longer reads project files itself, so this is the first release a Base can learn its songs from. An Ori build without `project_facts_v1` cannot verify it.
- **0.12.1** (commit `2c4044171f349d74cf2ab0ee6142bbb23a7c571c`, SHA-256 `5be4328ab818f4dfeba9cc8187d147dfaa0628c37bbf48221f39555b0dbd6877`) removes Live Control’s Ask Ori box and its suggested-question chips, drops `askOri` from both vendored surface SDKs, and stops declaring `host_intents.ask_ori`, because Ori retired its Ask Ori persona and refuses that intent. No protocol, blueprint, quest or host-feature version changed. It was the reviewed floor until 0.13.0. An installed 0.12.0 still mounts on this Ori; its Ask Ori box is refused without reaching a chat or model.
- **0.13.0** (commit `e4b3898ca63c697fd98b371c640b932698dfea0c`, SHA-256 `082c52ab953dac9dea77afa0e70911b35b6918dcc1e850e12c9733973ba723f6`) adds the private Recent Projects reader (`project.recents.read`, no host feature) and Song blueprint 11, which proposes **Music Production** for a new Base. It was the reviewed floor until 0.14.0. It still loads on this Ori; its `project_facts` operation is never called, and the Base says “Update REAPER to read songs.”
- **0.14.0** (commit `827c472ffa1c12df9c6389247cd39dab888350f7`, SHA-256 `145f13282667d2aac2c16221c3c3f51dc367e5a91f99b54c2827fee84e9f84b2`) replaces the project reader with `sheet_fill` (host feature `home_sheet_v1`): the REAPER Assistant fills a Base's sheet when the Base's manager or owner asks ([home-sheet.md](architecture/home-sheet.md)). Song blueprint 12 adds its skill. An Ori build without `home_sheet_v1` keeps 0.13.0.
- **0.14.2** (commit `bc666fdc2d1001de2f5404f3f8a9c5e920cea758`) added the waveform icon. It was the reviewed floor until 0.15.0.

Local plugin development remains separate. `scripts/reaper-demo.sh` stages an isolated copy and uses an explicit process-local source override; it labels the copy **not release-verified**. Installing a local directory or setting an arbitrary override is not a production recovery path.
