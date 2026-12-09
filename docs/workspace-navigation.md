# Workspace navigation

The shared workspace header is intentionally small. **Overview** retains the
internal `details` preference and URL key; this is not a route migration.

## Destinations

| Previously prominent control                      | Current destination and owner                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Details                                           | Overview (`mode=details`)                                                                        |
| Large Tickets statistic / Map Tickets belt button | Tickets, with canonical server counts beside it                                                  |
| Map Backlog button                                | Tickets → Backlog; old drawer links remain adapters                                              |
| Map Inventory / Stations buttons                  | Overview → Stations (Agent memory among them); installed stations still open their consoles      |
| Separate global work buttons                      | One shared **Give work**, using the existing capture, draft and explicit start controls          |
| Three identity Edit buttons                       | Settings → General; name, description and tags retain their separate save APIs                   |
| Goal, schedule, triggers, manager policy          | Settings → Goal & automation, with each existing owner's scope and consent                       |
| MCP, skills, plugins, capabilities, calendar      | Settings → Tools & connections; installation and runtime grants remain separate                  |
| Resources (retired)                               | See [Adding files and folders](#adding-files-and-folders) for where each of its actions went     |
| Successful setup/portability badges               | Settings → Advanced; failures, missing requirements and imported routines-off remain visible     |
| Full agent deck                                   | Overview → Team → Manage team; existing selection, staffing and agent controls                   |
| Group Build / Add existing                        | Add workspace → Create new / Add existing, through the locked creator or member picker           |
| Plans (More views)                                | None for a new workspace; see [Plans](#plans-retired-creation-supported-api) for an existing one |
| Canvas (retired)                                  | None: `/workspaces/{slug}/canvas` is a 404; see Overview, Tickets and Files                      |
| Program/profile/catalog links                     | Declaration-owned destinations; the profile jump stays on its owning assistant page              |
| Project shelf (Team and settings, section 06)     | **Songs** beside Team and settings opens the song list; folder controls stay under **Folders**   |

Dashboard appears only when configured. Personal HQ keeps its station-first body;
custom dashboards and plugin consoles retain their own DOM, session and bridge.
Generic workspace names do not confer HQ or program behavior.

There is no **More views** menu. Plans was its only item, so the menu went with
it.

## Adding files and folders

There is no **Resources** button. Every Map (an ordinary workspace, a group or
Base, and the Personal HQ) has one icon button, a folder with a plus, named
**Add files or a folder**. In a group or Base it is the first control of the
group map toolbar. It opens one dialog with two choices:

- **Copy into this workspace** opens the existing upload (**Choose files…**) and,
  where the workspace can copy a folder, the existing **Copy folder into
  workspace** review (**Choose a folder…**). Copies show under **Stored in Ori**
  (**Base files and notes** on a Base whose Files lists its songs first; a
  folder linked there shows under **Other folders**).
- **Link a folder** opens the existing **Link a folder** dialog. The dialog says
  who will work there before a folder is chosen. A folder linked from here, or
  from the Files tab, can be changed by the workspace's agents: they can add,
  change, overwrite and move files in it, with the same file tools they use on
  the workspace's own folder. Nothing can be deleted with those tools.

In an ordinary workspace with a lead agent, the dialog also says, before a
folder is chosen, that the lead looks around the folder first and suggests what
to set up, reading names only, with nothing opened, moved or installed. Linking
from either door then starts that look (see [The lead's look at a linked
folder](#the-leads-look-at-a-linked-folder)). Opening or cancelling the dialog
changes nothing. It never feeds a Base, hires or installs; a Base that can be
fed points to its own **From a folder…** under **Add workspace**. Groups, Bases
and the Personal HQ keep a plain link with no look and no such sentence. The
link API's default is still read-only, so every
other way of linking a folder (setup flows, the folder picker helper, plugins,
scripts) gives agents read access only, as before. A folder linked before this
change keeps the access it had.

A link is made read-only, and the person is told why, when the folder is,
contains or lies inside: this workspace's anchored folder; a folder Filing
manages; a folder another connection narrows to reading; a folder a capability
keeps to itself; a folder this workspace already has linked read-only; the
anchored or Filing folder of any other workspace; or a folder Ori protects from
changes (a whole drive, the home folder, Ori's own data or workspaces, credential
folders). Unlinking removes the access in the same step. Access lives on the
workspace's file connection on this machine and is never exported with the
workspace.

Each linked folder is a building on the Map, signed **Linked folder**, **Linked
folder · read only**, **Anchored folder** (drawn first) or **Folder not found**
(press it to Relink). While the lead looks at a linked folder its building is
signed **Looking…** (or **Waiting to look**), and **Report ready** once the
report waits. Four are shown; the rest are behind **More folders**, which is
signed **Report ready** when one of them waits. Pressing a building whose report
waits opens the report over the Map; otherwise it opens Files at that folder. A
folder already drawn as a workspace of its own (a member, or a Base's fed
folder) gets no second building.

Every ordinary workspace's Map also has, after **Agent memory**:

- **Notes**: the workspace's own notes. Its panel opens over the Map with
  **New note**, each note's **Edit**, picking several notes to **Copy** or
  **Delete**, and **Open in Files**. The Personal HQ keeps its own Notes station
  (My Notes); group maps draw their members instead.
- **Stored in Ori**: the files Ori keeps for the workspace (uploads and copies).
  Its sign counts them; pressing it opens Files → Stored in Ori. On a Base whose
  Files lists its songs first the building is named **Base files and notes** and
  opens that section.
- **Filing**, an unbuilt station signed **Not built**, in a workspace with no
  anchored folder once a linked folder's report recommends Filing (a folder of
  loose files, or the person's own Downloads, Desktop or Documents) and Filing
  is not added. A folder of projects draws no plot. Its
  panel asks which linked folder (one folder is chosen for you); **Review
  station build** adds Filing and opens Filing's review for that folder, and
  **Not now** takes the plot off the Map. A linked
  folder's row in Files offers the same (**Build a Filing station**, **Set up
  Filing here** or **Open Filing station**). Nothing is scanned or moved until
  the person allows it in the review. A Documents or Downloads workspace keeps
  its Manager's Filing offer instead.

Below 768px wide, every building stands in rows of three under the Manager's
card and cannot be dragged; spots set by dragging apply on wider screens.

| Resources offered                     | New home                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| New note                              | **Write a note** in the header; the Notes building; Files → Notes                                       |
| Select all, copy or delete notes      | The Notes building; Files → Notes (⌘/Ctrl- or Shift-click)                                              |
| Open a note                           | The Notes building → the note; Files → Notes → **Edit**                                                 |
| Browse workspace files                | The Stored in Ori building; Files → **Stored in Ori** (on a songs-first Base, **Base files and notes**) |
| Upload files                          | **Add files or a folder** → Copy; Files → **Add files**                                                 |
| Copy folder into workspace…           | **Add files or a folder** → Copy → Choose a folder…; Files                                              |
| Link folder                           | **Add files or a folder** → Link; Files → **Link a folder**                                             |
| Open a linked folder                  | Its building on the Map; Files                                                                          |
| Relink a missing folder               | Its building; the header notice; Files → **Relink…**                                                    |
| Project actions on the project folder | Files → the project folder's row                                                                        |
| Open memory manager                   | The Agent memory building; Overview → Stations                                                          |
| New conversation, open a conversation | Overview → **Conversations** (the HQ: its Sessions rail section)                                        |

### The lead's look at a linked folder

Linking a folder to an ordinary workspace from either door (the Map's **Add
files or a folder → Link a folder**, or **Link a folder** on the Files tab)
starts the folder agent's look at it, done by the workspace's lead agent (the
Commander; in a blank workspace, its Manager). It is the same look as feeding a
folder: Ori walks the folder reading names, kinds, sizes and dates, then the
lead takes one bounded turn with a listing tool only. The look opens the ticket
**Look around <folder>** and closes it with what it found. It opens no file,
changes nothing on disk, installs, hires and creates nothing, and leaves the
lead's Toolbox, the workspace's memory and its other tickets as they were. A
link Ori makes read only still gets a look. In a group, Base or the Personal
HQ, no look starts.

**Hiring a manager starts the look.** A workspace made with Home's **New
workspace** form and a folder opens with nobody in it, and its empty state (on
the Map and in Overview's team card) reads "<folder> is linked." and "Hire a
manager to look around it." (with several: "<n> folders are linked." and "…look
around them."). The hire dialog (**Hire a manager**, or putting one of your
agents in the role) then says "The manager looks around <folder> first and
suggests what to set up. It reads names only. Nothing is opened, moved or
installed." Confirming the hire starts the look at every linked folder that has
had none, one at a time, with no visit to Files, and the manager's first
message says it is looking around the folder (or that it looked and the report
waits on the Map). A folder that already has a report is left as it is. A
workspace with no linked folder shows the dialog and welcome as before.

**Look around on the Map.** In a workspace with a lead, a linked folder that
has had no look (linked before this feature, by a setup flow, a plugin or
script, or while a lead arrived another way) has its building signed **Look
around**; pressing it starts the look. Where the Next action strip would
otherwise say "No open work", it says "<folder> hasn’t been looked at." with
**Look around**, the oldest such folder first, and how many more there are. Its
Files row also offers **Look around**.

While it looks, the building reads **Looking…**, and the Commander's card, its
balloon and the Next action strip say "<lead> is looking around <folder>". When
the report is ready the building reads **Report ready**, the balloon shows the
report's first sentence with **Review**, and the strip says "<lead> looked
around <folder>" with **Review**; with several reports waiting they show the
oldest and how many more wait. **Review** opens the report card over the Map.
Looks in one workspace run one at a time; a folder waiting its turn is signed
**Waiting to look**. Unlinking a folder stops its look and removes its report.
A folder that is missing, or is not the one that was linked, is reported as
such and offers nothing to set up; with no usable model the report is built from
the walk with Ori's default steps and says so.

The report recommends by what the folder holds, and every step runs in this
workspace without changing its shape (no group or Base step is ever offered for
a linked folder):

- **One project:** **Install <app> tools and connect them to <folder>**, run
  with **Set it up** as on the fed path.
- **Loose files, or your own Downloads, Desktop or Documents:** the Filing step,
  whose button is **Review station build**. It adds Filing if needed and opens
  Filing's own review for that folder; nothing is scanned or moved until you
  allow it there. **Projects inside** lists the project folders found, each with
  **Set up <name>**, which opens its own hire card.
- **Many projects, the workspace's only folder:** one plan under one button,
  headed **Set up the <count> <projects> in <folder>** with the reason in sight
  ("As a linked folder, its 8 songs get no workspaces of their own. As this
  workspace's work folder, they can."). Its first step is **Make <folder> this
  workspace's work folder**, always in (its box is ticked and locked): the
  folder becomes this workspace's anchored folder, the workspace keeps its
  notes, tickets, conversations, Memory, stored files, lead and the access its
  link had, and nothing is created or looked at again. Under it, **Rename this
  workspace <folder> and its manager <folder> Manager**, ticked, shown only
  when the names differ (the manager only when the lead is the workspace's own
  Manager with its default name), and two marks: "<lead> stays in charge" and
  what agents can do there ("Agents can still change files" or "Agents can
  still only read it"). The steps after it are the plan Ori would show for the
  workspace once the folder is its own, numbered on from 2 in the order they
  run: the app's tools are installed and connected, then the group or Base is
  built. Above the list the two shapes sit side by side (**A group**, "One
  workspace per song", and the Base, "One shelf for every song"), the chosen
  one marked and the other one press away; the one in Ori's own plan carries
  **Recommended** whichever is chosen. For a folder of an app's projects that
  is the Base, whether or not you have one yet; its plugins join the install
  list. Each shape is drawn in its step: the group with one tile per workspace
  it makes, the Base with the folder on its shelf and a mark per project it
  lists ("8 songs on its shelf"). The plan ends on one note, "Nothing in
  <folder> is moved, copied or read." Unticking the rename, taking the other
  shape or unticking a step asks for the plan again, so the names in it and the
  button ("Install plugins & set up", or "Set it up" when nothing is installed)
  are always those of the plan the press confirms.
  One press does both: the folder becomes the work folder and the plan starts,
  and the card follows the run on the workspace's own report (at the new
  address when it was renamed). What can be known beforehand is checked before
  anything changes: a plan that changed since it was shown, or one of the
  workspace's tickets running or waiting for a choice while the plan holds the
  group or Base step (the report names it above the button), refuses the press
  with the folder still linked. Once the folder is the work folder nothing is
  undone: if the rename fails, or setting up cannot start after all, the same
  card shows the workspace's own report with the plan to confirm, on the steps
  you had ticked, and one sentence saying where things stand. During the run
  each group tile follows its own workspace, and once it is over the tiles
  stay, each one opening the workspace it made.
  A report from before this plan was sent with it shows the earlier card: the
  step alone as one picture (the workspace **Now** and **After**), the button
  **Make it <workspace>'s work folder**, and **Set it up** as a second press.
- **Many projects, the workspace links other folders** (or chosen under
  **Other ways to set this up**): **Give <folder> a workspace of its own**, whose
  line is "Creates a workspace named <name>. You choose its manager next." The
  button is **Create its own workspace…**, which opens the hire card ("Hire &
  build gives <folder> a workspace of its own. <workspace> keeps a read-only
  link to it."), with this workspace's lead listed among your agents, not
  chosen. When the link let agents change files, the card also shows **Let its
  agents change files in <folder>**, ticked. **Hire & build** creates the
  folder's own workspace and opens it ("Opening <name>…"); its report is the
  first look's ("This is what Ori found when <lead> looked in <workspace>."),
  with nothing looked at again. This workspace's link becomes read only, its
  building reads **Has its own workspace**, and its report becomes a receipt
  with **Open <name>**.
- Becoming the work folder, a workspace of its own and an app's tools for the
  folder as a link exclude one another; choosing one under **Other ways to set
  this up** sets the others aside, and the plan that follows becoming with
  them. Where the hire card is not available (no Personal HQ), neither is
  offered.

Every report whose look left a sentence about the folder also offers
**Remember what <folder> is**, ticked, with the sentence under it. **Set it
up** with it ticked saves one entry in the workspace's Memory, "What <folder>
is: …", which you can edit or delete in the Memory station; setting the same
folder up again replaces it. Unticked, nothing is saved.

**Keep the folder as it is** closes the report, saves nothing, and returns the
building to **Linked folder**. In Files, each linked folder's row shows the look's state
and one action: **Look around** (no look yet, and a lead exists), **View
progress** or **View report**.

A workspace created with **New Workspace → Use an existing folder** starts the
same look on its anchored folder as soon as it has a lead; hiring its Manager
afterwards starts it too unless you untick **Start a first-look ticket after
hiring**. The anchored folder's **Look around** button stays for a workspace
where no look has run.

## Plans: retired creation, supported API

Ori's own screens no longer start new structured Plans. A workspace with no Plans
has no Plans destination, no setup prompt for one and no creation form. To hand a
workspace work, use **Give work** or add a ticket; talking about work in chat
starts nothing, and chat answers several-step requests with advice that names
Give work.

A finished first assessment still suggests one next ticket. **Review suggested
ticket** opens `/workspaces/{slug}?next=assessment`: Give work opens once with the
suggestion typed in as plain text, nobody assigned and Start now off. Nothing is
saved unless you press **Give work**; cancelling, reloading, Back and Forward
create nothing. The old `/workspaces/{slug}/plans?next=assessment` bookmark is
redirected to the same place.

What is **retired** is the first-party creation UI. What is **supported** is
unchanged: the Plan API (including `POST …/plans`), every stored Plan, version,
approval, export and Ticket/Run link, the Plans collection
(`/workspaces/{slug}/plans`) and its detail pages. A workspace that has at least
one Plan, active or in History, shows a secondary **Existing plans** link under
**Tickets**; opening a Plan changes nothing, and review, approval, start, pause and
cancel keep their original gates. If that check cannot be read the link area says
so and offers **Try again** instead of hiding the link. In Settings the planning
controls are folded into **Existing plans**; saving settings writes every value
back exactly as loaded.

## Work, unknown data and attention

Overview leads with the existing [Next action](workspace-next-action.md), ongoing
work and meaningful configured goal state. Team, Conversations and Stations are compact;
linked-workspace content appears only for groups. Optional unconfigured goal
controls live in Settings rather than becoming a missing-setup warning.

Unavailable is not empty. Roster, membership, resource and work read failures keep
an explicit unknown/unavailable state and an existing retry/repair destination.
A rendered zero must come from a successful canonical read. An idle agent's
**Ready to help** is not proof that a workspace has no queued work.

## Folders on a Base’s map

On a writable Music Production Base, **Map → + Add folder** opens the system folder picker. Hire the folder’s manager and review its plan, just as you would from **Explore a folder**. Choosing alone creates nothing. **Hire & build** creates the folder workspace and its manager inside this Base immediately, on both maps. **Set up** confirms the shelf and other steps you choose; it does not move the workspace to another Base. If you leave while the manager is looking, return to Map and press the pending folder’s name to reopen its card.

Press a folder’s name to select and frame its station without moving anything. The song count is what is on the map; **n to set up** opens that folder’s shelf projects. Projects from shelf-only roots remain on the Base-wide setup button. Four folders are shown by name; the rest are in **more folders**. Ordinary groups and Bases without a fed folder keep **Linked workspaces**. **Add workspace** and **Group projects by folder** are separate controls.

## Songs on a Base

A Base that keeps a song list shows **Songs _n_** beside **Team and settings**, on every tab: its plugin's plural noun (**Projects** when it names none) and how many songs the Base keeps. It opens the Base's whole song list in a dialog, with the cursor in the search box. This is the Base's one song list: there is no separate song shelf page, and every Music Production Base opens the same way.

- **How many are on the map.** On a Music Production Base one line says "_n_ of _m_ on the map." with **Put all on the map** (or **Put _k_ on the map** while _k_ songs are ticked), which opens the one review: the Base drawn as it will look on the Map, each song a building, grouped by folder unless you switch it, and what happens to the Base's assistant. The Map's **n to put on the map** opens the same review. Nothing is put on the map until you press it there. When every song has a workspace the line reads "All _m_ on the map." and its button is **Review workspace assistants**. To list only the songs that have a workspace, open **Filters** and choose **Connected**.
- The list starts newest save first and narrows as you type; there is no Find button. **Enter** does what the first row's button does: **Open in _app_** opens a set-up song, with every check Open makes, and **Put on the map** opens the one review, which puts nothing on the map until you press it there. A row with neither says why.
- The columns are Name, with the song's group under it, then the columns the plugin declares (for the Music Production Base: Last saved, Tempo, Length, Tracks). Press a heading to sort by it and again to reverse. A song with no value shows a dash and stays last. **Filters** offers a lowest and highest value for each number column (Length takes m:ss). With the Base's song details switched off only Name and Last saved show, and the dialog says so.
- **Group by** puts the list under headings: **None** (one list, as it opens), **Year** (the year each song was last saved, as its row shows it, newest first, then **No save date**) or **Folder** (the folders the Files tab nests songs under, by name, then **Not in a folder**; two folders of one name each show their linked folder's name). Each heading shows how many songs of the filtered list it holds and opens or closes when pressed; the first is open, and each has its own **More projects**. Your choice is kept for the Base when the dialog closes; which headings were open is not. While the search box has text the list is one list again.
- **Make the folders match.** Grouped by **Year** or **Folder**, the foot of the list says the folders on this Mac can follow these groups, with **Make the folders match**, whenever a linked folder has loose songs (project folders directly inside it) that would move. Nothing moves from there. The link opens a picture of one linked folder (several: choose one first), **Now** beside **After**: each loose song goes into a folder for the year it was last saved (new, or already there), the older versions you confirmed in a review go into one folder, **Older versions**, and every folder that already holds songs stays as it is. What stays loose says why (away, no save date, its name already taken there, or one of two folders that look like versions of one song you have not reviewed: **Open the review**). Untick a folder to leave its songs where they are; the button counts the folders that would move, and one line says how many go where. **Leave the folders alone** brings the list back where it was. The press moves every ticked folder as one move, with **Undo all**; the same Undo shows in **Files**, also after a reload, and puts every folder back, removing the folders the move made while they are empty. Each song keeps its numbers, notes, tags and workspace with no Rescan; the year folders are kept by the Base and **Older versions** left out, so the list holds the same songs, a song saved into a year folder later is listed with nothing asked, and one put into **Older versions** is not. A folder renamed or replaced since the picture stays and is named; when the Base's list changed since the picture was drawn, nothing moves and the new picture shows. On a Base that cannot be written, from another computer, or for a linked folder that is away, the link is disabled and one line says why. No model or manager is part of it, and nothing is renamed, deleted or sent to the Trash.
- Press a row anywhere outside its button to open its **Overview / Files / Sessions** pane beside the list; in a narrow window the pane replaces the list, with **Back to projects**. The quick views, Collections, filters, selection, bulk edits and their Undo, the set-up queue and **More projects** work as they did on the old shelf, and your filters, order and selection are remembered in this tab. **Escape** closes the dialog and returns focus to the button.
- `/workspaces/<home>?panel=songs`, optionally with `&song=<id>&tab=overview|files|sessions`, opens the dialog on that song (in a grouped list its heading opens with its row shown); arriving opens, sets up and selects nothing. A song card's **Open in Base**, a folder setup's receipt, **View session notes** and **Back to your song** open it the same way.

**Team and settings** no longer lists songs. Its **Folders** section holds **Add folder**, the last scan and **Rescan**, the linked folders, the review of which folders are songs, the line with **Learn them**, an **Open Songs** link, and **Library tools and saved activity**. Its panels are numbered in the order shown, with no number skipped. Links to a folder control, the manager's suggestions, the shared-assistant or song-details switch, or arrangements still land there; an older link to a song's session notes there opens the Songs dialog instead.

## Files inside a workspace

Open a workspace’s **Files** tab. **Folders on this Mac** (**Linked folders** on another device) lists the connected folders with their first level already open. In a group this includes members’ folders: if one lies inside another, expand it there rather than looking for a second copy at the top. **Stored in Ori** below holds the workspace’s own files and notes, and those of group members under their names. With no linked folders the usual **Files**, **Notes** and (for a group) **Linked workspaces** tree stays in place.

**A Base whose plugin declares a file tree lists its songs first.** Its Files tab has three sections instead: the plugin's plural noun (**Songs** for the Music Production Base; **Projects** when the plugin names none), **Other folders**, and **Base files and notes**. The old headings do not appear.

- **Songs** lists every song the Base keeps, on the map or not, the same set the Base's song list counts, each once. A song sits under its group (the group the Base uses on the map and the song list: the folder a confirmed reading names, otherwise the first folder below the linked folder) or directly under the heading. Two groups of one name each show their linked folder's name. A group is a heading only: no numbers, nothing to drag. Groups open by themselves while there are at most eight. A song's row shows the declared columns, **not on the map** where it applies, and its **Open in …** or **Put on the map** button. Opened, it lists its folder's contents (with the usual preview, Open, Move and Trash for what is inside), then, for a song that is set up, **Notes** and, when that workspace holds stored files, **Files in Ori**. A song's row moves its folder: drag it onto a group or onto a folder of the same linked folder, or choose **Move to…** on the row (see **Moving songs** below). It never offers Trash, and a song that is away, or a Base that cannot be written, offers no Move. The column headings sort the songs and their groups (on the server, so a long list stays in order across pages); valueless songs come last in name order. Songs arrive a page (100) at a time, with **Show more**.
- A song that is away stays listed with its saved numbers and notes, says which, and cannot be opened or set up: **folder not available** (its folder or drive is not there), **not connected** (the folder it came from was disconnected from the Base's song list), **not linked for browsing** (the Base knows the folder but no workspace links it). Opened, it shows one line saying so, then its notes. Linking the same folder again returns the row to normal, unless the folder was disconnected with **Disconnect folder**: that makes new records when it is connected again (a known limit).
- **Other folders** lists the linked folders as before, without any song's folder. A folder that holds nothing but songs stays listed and, opened, says so. Folders stay in name order.
- **Base files and notes** holds the Base's own **Files** and **Notes** and each member workspace that is not a song, under its name.
- With no folder linked, **Songs** says so and offers **Link a folder**. When the song list cannot be read, **Songs** says so with **Retry**, and every folder and workspace stays listed under the other two sections. Turning the plugin off returns the two original headings at once; turning it on brings the three sections back. A Base that cannot be written offers no **Put on the map**.

On a Base without a declared tree, inside its fed folder, select a folder marked **on the map** to open the song’s workspace or see its notes. **Not set up** means the shelf already knows about the project. On a writable Base, **Set up this project** opens its existing review sheet; nothing is set up until you confirm there. If the shelf can’t be read, you can still browse the folders. Move and Trash confirmations identify a selected song on the map and can be cancelled.

On the local Mac, selecting a linked text or source file shows its plain text in the preview pane (up to 512 KiB); common raster images preview up to 8 MiB. Selecting a file never launches an app. **Open in editor** opens source files such as `.py` as documents in TextEdit, not as programs. **Open in viewer** uses the system reader for supported images, PDFs and media. On the Mac running Ori, select an eligible `.rpp` project and choose **Open in default app** to request that exact original, even if another project is the workspace’s primary. The default application is chosen by macOS. Remote clients can browse but cannot launch it. If the folder is unavailable, reconnect it and retry; if the selection changed or expired, refresh Files and select it again. Browsing a linked folder does not copy its files or make it searchable.

**Select and organize originals.** Open **Files → Split view** before selecting anything, or choose **Move to…** to bring a Contents selection into the left pane. Both panes show independent trees of the same linked folder. Press the disclosure arrow **before** a folder name to expand or collapse its children without changing the pane’s location. To make a folder the pane’s current location, double-click its name or use its right-hand **Open** arrow. The folder-up icon (**Up one folder**) goes to the parent. On a focused name, ↑/↓ move through visible rows and ←/→ collapse or expand branches.

Click a name to select one item. To move several items from the **same folder**, tick their checkboxes, ⌘/Ctrl-click individual names, or Shift-click a range. There’s no selection mode to turn on. Collapsing a branch clears selections that are no longer visible.

Drag the selection onto the **other pane** to move the originals into its open folder. Drop on a **folder row** to move inside that folder instead. When a branch is expanded, dropping among its children targets their containing folder; check the highlighted folder before releasing. The highlighted target receives the files **on drop**; there is no second click for an ordinary move. Both locations stay open. For keyboard or touch, open the destination in the other pane and press the source pane’s **Move** arrow. On a phone the panes stack. **New folder…** beside the arrow lets you name a new folder under the other pane’s current location; it is made only by the move. **Done** restores Contents and Preview. Dragging between rows in ordinary Contents still asks for confirmation.

Ori checks the selection before moving it and shows any song-specific warnings. It won’t overwrite a name, move a folder into itself, or move between links. If only some items move, the result names those that stayed.

**Undo the last move.** After a move, one line reads **Moved N items to <folder> · Undo**. It is still there after a reload and after Ori restarts; the next move in the same linked folder replaces it, and unlinking the folder drops it. Undo puts each item back. An item whose old place is taken, or that was moved, renamed or replaced since, stays where it is and is named; the others go back. A folder the move made is removed if it is then empty. Pressing Undo twice, or in two tabs, moves nothing twice. Trash has no Undo.

**Moving songs.** A move that takes a Base's songs keeps each of them: its row is at the new place with the same numbers, notes, workspace and saved values, with no Rescan. A song that is set up keeps its workspace: its own Files lists the folder at the new place, its agents keep their access, and **Open in …** still opens it. The confirmation names the songs, asks you to close a set-up song in its application first (an open project may be saved back to the old place), and says when the Base's confirmed choices leave the destination out (the song then leaves the list; Undo brings it back). A folder that holds another workspace's linked folder, one that is not a song of this Base, is refused, as is a folder holding a set-up song while the Base cannot be written. On such a Base a folder of songs that are not set up still moves, and those songs show as not found until the Base can be written and is scanned. If Ori cannot match a moved folder to exactly one song, it merges nothing and the song shows as not available until a Rescan finds it.

**Move to Trash.** Right-click the selection and choose **Move to Trash…**, or press Delete while a selected row is focused. Keyboard users can toggle with Ctrl/⌘-Space and open the row menu with Shift-F10. Confirm the paths once. A folder moves intact, **including all its contents**. If a move to Trash fails, Ori stops and reports how many it confirmed. The linked root itself cannot be moved or trashed here. There is no permanent-delete fallback.

If macOS refuses a Trash request, check which access Ori reports. For **folder access**, go to **System Settings → Privacy & Security → Files & Folders**, expand the app that launched Ori, and enable **Downloads Folder** if listed. A locked item or a read-only parent can also prevent a move; check **Get Info** in Finder. For **access to Trash itself**, enabling Downloads won’t help. Select the item in Finder and press **⌘-Delete** to avoid granting broader access. Ori also offers instructions for optional Full Disk Access for the launching app. Neither opening Settings nor refreshing a folder retries a move; select the item and confirm again.

**Color folders.** Right-click a linked folder and choose **Folder color…**, or select several sibling folders to color them together. Choose a named color or **Clear color**. The color stays with a subfolder moved within that link. Colors are saved in this browser’s Files view, not written to Finder tags or the originals.

## Files and Map

Home has one switcher, the rail on its left: **Files** and **Map**. Files is Home's tree (`/?view=tree`), with one **Search by name…** box and, beside the tree, a **Results** tab for what it finds; there is no separate Map/Tree toggle. Map is the workspace map. The rail shows for everyone, switching is in the page (no reload), and on a narrow screen it becomes the **Destination** picker. The global app bar and workspace controls remain on Map. Visiting either does not change your starting page or grant a search folder to a workspace.

Switch Files → Map → Files in the same tab and the search term, scope, selected result and loaded pages are still there; Map's camera and selection are recovered as before. After leaving the page, **Back** restores both on the Mac that runs Ori. The Commander reads the current question; following a destination never answers it. Workspace and ticket deep links keep their normal meaning.

On a local Mac with filename search available, searchable folders are managed in Files. Each linked folder's row says whether it is searchable, and its menu offers **Make searchable**, **Refresh index**, **Remove from search** and **Search in this folder**, as its state allows. Searchable folders with no workspace sit in a **Search-only folders** group at the foot of the tree, with **Connect to workspace**. **Add folder…** below the tree opens the same Explore card as the first-run page, and the button beside the Files heading chooses the starting page: **Make Files my starting page** or **Start on Map instead**. Once a workspace exists, `/search` opens Files; before that it is the first-run page, which also manages folders while setup is incomplete. On a workspace page, **Search _folder name_ in Files** opens Files scoped to that folder in the same tab. Removing the filename index leaves the workspace, its link, notes and tickets on Map and in Files; neither view watches Finder or regrants search. See [searching one folder](search-first.md) for consent, scope, selection and restoration limits.

## Home workspace panel

Select a workspace on Home's map to open its context panel. **Team** shows the
commander once, first with a text **Commander** badge, then the other agents.
Chosen characters and uploaded images retain their saved appearance; generated
agents keep the map's resident portrait. While agent records load, names remain
visible in stable empty slots. Unknown agent data is not presented as an empty team.

On a group's own **Map** tab, agent units use the shared avatar for all modes,
including the initials-based Generated avatar, rather than substituting a resident.
Chosen characters and workspace-scoped uploads remain authoritative. This does not
assign a character or change any saved appearance.

The Commander's balloon and the chat drawer (header, launcher and the line above
each message) take the Commander's face from the page, so they match its card: on
a group's page that is the group-map unit's avatar, on any other workspace page
the resident figure for a generated agent. Until the page has the agent's record,
and on Home, the drawer keeps its own face.

## State and history

- Tickets retains `?ticket=<stable-id>` and `?tickets=<state[,state]>`, not a new
  `mode=tickets`. Selection and state filters remain owned by the ticket module.
  Back/Forward restores them without pushing another return entry; late reads
  cannot overwrite a newer query, selection or workspace. Same-ticket live edit
  drafts survive refresh/restore.
- Existing `panel=tasks&task=...`, Backlog, run and station arrivals still delegate
  to their owners. Full-ticket return targets retain workspace, selection and
  filter. A run link monitors an existing run; it is not start admission.
- Settings and the Add dialog keep live editors outside disposable shared chrome. Refresh
  does not clone forms/iframes or discard drafts. Child editors suspend their
  parent; cancel/return resolves a live opener. Dirty and protected confirmations
  retain their existing guards.
- Scoped Map camera and selection survive view-only round trips in memory.
  Navigation does not move buildings or persist a new layout. Actual moves,
  placement, membership changes and creation still require their existing actions.
- Opening a menu does not create a workspace, install tools, approve operations or
  grant capabilities. File review remains in Filing.

### Configured first-goal boundary

**Approved exception:** the existing pending-first-goal loader may POST
`mission/first-open` when a configured pending goal is first opened. The product
owner explicitly chose to preserve this behavior. This branch does not change
execution admission or add another automatic run path. Subsequent navigation,
refresh and view changes must not duplicate that first run.

All other navigation guarantees above still apply. Opening a menu or configuration
section does not itself authorize a run, filing operation, grant or activation.
Validate this exception separately from no-goal navigation using the deterministic
goal fixture; its model output is not live-provider evidence.

## Verification and evidence

`playwright.workspace-ui.config.ts` covers Chromium/WebKit, both themes, narrow
and desktop widths, keyboard-only navigation, refresh/history, and a 720×450 CSS
viewport equivalent to 1440×900 at 200% zoom. Safari's default macOS mode uses
Option-Tab to include buttons and links. Native VoiceOver and browser-chrome zoom
still require a separate manual check.

`tests/workspace-surface-plugin.spec.ts` exercises the repository-owned fixture's
actual trust/grant/protected-operation, frame and lifecycle paths.
`tests/workspace-declared-navigation.spec.ts` exercises actual declared Base,
profile and resource Catalog routes. These are host integration evidence, not
certification of an external plugin, catalog scan, native DAW or paid model.

README capture photographs the real compact Team/Next action composition. A
changed capture contract does not accept new images: root README copy, accepted
screenshots and acceptance hashes remain under the separate approvals in
[README maintenance](README_MAINTENANCE.md).
