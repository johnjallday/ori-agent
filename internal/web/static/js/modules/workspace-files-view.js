import { attachTagRows, attachTagPreview } from './file-tags.js';
// Workspace detail reader. Browsing never launches an app or changes a file.
import {
  itemKey,
  loadFilePreview,
  loadFilesLayout,
  loadLinkedPage,
  loadNote,
  loadWorkspaceContents,
  openWorkspaceFile,
  responseError,
  sectionKey
} from './home-tree-sources.js';
import {
  findWorkspaceNode,
  directMembers,
  flattenTree,
  isGroupNode,
  readWorkspaceTree
} from './workspace-detail-members.js';
import { iconHTML, rowIconName } from './home-tree-icons.js';
import { chooseFolderColor, folderColor } from './workspace-folder-colors.js';
import {
  canDrop,
  countItems,
  isFolder,
  movable,
  moveLines,
  movePlace,
  reviewItems,
  reviewMove,
  trashAccessHelp,
  trashable,
  trashLabel
} from './workspace-files-actions.js';
import { openRowMenu, closeRowMenu } from './home-tree-menu.js';
import { escapeHtml as esc, renderMarkdown } from './note-editor.js';

import { mountSplitView } from './workspace-files-split.js';
import { canSuggest, mountFolderProposal } from './workspace-folder-proposal.js';
import { openSuggestList } from './workspace-suggest-places.js';
import {
  moveTag,
  moveTags,
  movedText,
  readTicketMoveHold,
  readTicketMoveReview,
  ticketMoveHTML,
  ticketMoveTitle,
  ticketMoveURL
} from './workspace-ticket-move.js';
import { parentOf } from './workspace-split-directory.js';
import { askingRows } from './downloads-answer.js';
import { reviewLimit } from './downloads-report.js';
import { openLearnedDialog, ruleOfferRow } from './downloads-learned.js';
import { mountWorkspaceFilesSearch } from './workspace-files-search.js';
import { supportsFolderCopy, copyFolderLabel, openCopyFolder } from './workspace-folder-copy.js';
import { linkedFolderSign, openChooseFolder } from './workspace-link-folder.js';
import { prepareVisit } from './base-place.js';
import { workspacePageURL } from './workspace-routes.js';
import { collapsedLinkParent, diskLayout, placedEntries } from './workspace-files-layout.js';
import { factCell, lastSavedLabel, openSongChecking, unheldFocus } from './library-open.js';
import {
  NAME_COLUMN,
  filling,
  learnLine,
  nextSort,
  openInApp,
  openingSort,
  songAction,
  startFill
} from './workspace-files-tree.js';
import {
  HOME_FILES,
  OTHER_FOLDERS,
  groupRow,
  onlySongsLine,
  PROJECT_FOLDER_LINE,
  readSongsPage,
  songAway,
  songMark,
  songRow,
  songsHeading,
  songsKey
} from './workspace-files-songs.js';

// A Home's songs section opens its groups at first only while there are few
// of them: each open group is one read (home-songs-first A4).
const OPEN_GROUPS_AT_FIRST = 8;

// How often a declared tree re-reads its values while a fill runs (R30).
const FILL_POLL_MS = 3000;
const ROW_ACTION = '[data-row-action]';

// The channel the Plugins page announces an enable, disable, update or removal
// on (plugin-lifecycle.js), so a declared tree's columns go at once (R8).
const PLUGIN_CHANGE_CHANNEL = 'ori-plugins';

// The declared tree's columns as they may show now, or null. The server sends
// them only on the Home its plugin provides, and leaves the sheet's columns out
// while the Home's song-details switch is off (home-song-tree R5, R14).
export function treeColumns(marks) {
  const columns = Array.isArray(marks?.tree?.columns) ? marks.tree.columns : [];
  const shown = columns.filter(column => column?.id && column?.label && column?.kind);
  return shown.length ? shown : null;
}

// treeCellText is one song row's value in one column, formatted by the Project
// shelf's own code: "Saved 3 days ago", "92", "92, varies", "3:41", "14". An
// unknown value is '' and the cell stays empty (R13).
export function treeCellText(values, column) {
  if (!values || !column) return '';
  if (column.kind === 'last_saved') return lastSavedLabel(values.last_saved_at);
  return factCell(values.facts, column.kind) || '';
}

const sections = [
  ['files', 'Files'],
  ['notes', 'Notes']
];

// A row a song's mark can name: a folder, or a project folder listed as one
// row (a song that sits beside others is its project folder).
const markable = row =>
  row.kind === 'linkedFolder' || (row.kind === 'linkedFile' && row.meta?.project === true);
// A link that is itself one project folder is one row, never a branch.
const linkedBranch = row =>
  (row.kind === 'linked' && !row.meta?.project) || row.kind === 'linkedFolder';
// A song row lists its folder through the place its row names, like a linked
// folder; a song that is away has no place and lists nothing.
const songFolder = row => row.kind === 'song' && !!row.contentsSource;
const PROJECT_CONTROLS =
  '[data-cmd-project-action], [data-cmd-project-surface], [data-cmd-project-setup]';
const countNotes = n => `${n} note${n === 1 ? '' : 's'}`;
const loadable = row => row.kind === 'section' || linkedBranch(row) || songFolder(row);
const SONG_BRANCHES = ['songs', 'songGroup', 'song'];

async function linkedRequest(row, action, selection, fetchImpl, destination = {}) {
  const base = `/api/workspaces/${encodeURIComponent(row.workspaceId)}/directories/${encodeURIComponent(row.meta.dirId)}`;
  const response = await fetchImpl(`${base}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: row.meta.path, selection, ...destination })
  });
  if (!response.ok) throw await responseError(response);
  return response.json();
}

export function openLinkedOriginal(row, fetchImpl = fetch) {
  return linkedRequest(row, 'open', row.meta.selection, fetchImpl);
}

export async function readPreview(row, options = {}) {
  if (row.kind === 'linkedFile')
    return row.meta.previewSelection
      ? linkedRequest(row, 'preview', row.meta.previewSelection, options.fetchImpl || fetch)
      : { kind: 'none' };
  if (row.kind === 'file')
    return loadFilePreview(row.workspaceId, row.meta.path, { ...options, size: row.meta.size });
  if (row.kind !== 'note') throw new Error('Unsupported item');
  const note = await loadNote(row.meta.noteId, options);
  if (note.workspaceId !== row.workspaceId || note.id !== row.meta.noteId)
    throw new Error('This note is no longer in this workspace.');
  return { kind: 'markdown', text: note.content };
}

export function previewHTML(value, name) {
  if (value.tooLarge) return '<p>This file is too large to preview here.</p>';
  if (value.kind === 'markdown') {
    // Only document formatting belongs here. Embedded resources in Markdown
    // must not make requests on behalf of the reader or mount a live form.
    const purifier = globalThis.window?.DOMPurify;
    if (purifier?.sanitize)
      return purifier.sanitize(renderMarkdown(value.text), {
        ALLOWED_TAGS: [
          'p',
          'br',
          'hr',
          'h1',
          'h2',
          'h3',
          'h4',
          'h5',
          'h6',
          'em',
          'strong',
          'del',
          'pre',
          'code',
          'ol',
          'ul',
          'li',
          'blockquote',
          'table',
          'thead',
          'tbody',
          'tr',
          'td',
          'th',
          'a'
        ],
        ALLOWED_ATTR: ['href', 'title']
      });
    // Without marked, the shared renderer only formats escaped text.
    if (!globalThis.window?.marked?.parse) return renderMarkdown(value.text);
    return `<pre>${esc(value.text)}</pre>`;
  }
  if (value.kind === 'text') return `<pre>${esc(value.text)}</pre>`;
  if (value.kind === 'image') return `<img src="${esc(value.url)}" alt="${esc(name)}">`;
  return '<p>No preview available</p>';
}

export class WorkspaceFilesView {
  // `doors` are the page's own flows: addFiles, linkFolder, unlinkFolder and
  // relinkFolder. This view only offers them and repaints what they changed.
  constructor(host, root, openSetup, doors = {}) {
    this.openSetup = openSetup;
    this.doors = doors;
    this.host = host;
    this.root = root;
    this.expanded = new Set([root.id]);
    this.sections = new Map();
    this.members = new Map();
    this.membershipVersion = 0;
    this.linkedKey = sectionKey(root.id, 'members');
    this.diskKey = sectionKey(root.id, 'disk');
    this.storedKey = sectionKey(root.id, 'stored-contents');
    this.songsKey = songsKey(root.id);
    // The songs read: one entry per level ('' is the top, else a group id),
    // each { items, next, status, request }, read in the sort songSort names.
    this.songPages = new Map();
    this.songSort = '';
    this.defaulted = new Set();
    this.expanded.add(this.diskKey);
    this.focusKey = root.id;
    this.previewVersion = 0;
    this.opening = new Set();
    this.picked = new Map(); // visible rows and the exact tokens originally selected
    // A sort the person picks in a declared tree lasts for this visit to the
    // page and is stored nowhere (R19).
    this.treeSort = null;
  }

  enter(root, home = false) {
    const changedHome = this.home !== home;
    this.home = home;
    // The page says, as it loads, that this Home's Files tab is a declared
    // tree; the marks decide once read (they follow a plugin turned off since).
    this.treeHint = home && globalThis.document?.body?.dataset?.fileTree === '1';
    const renamed = this.root.name !== root.name;
    this.root = root;
    if (this.controller) {
      if (changedHome) void this.readMarks();
      if (this.readProject() && !renamed) this.paintTree();
      if (renamed) {
        this.tree.setAttribute('aria-label', `${root.name} contents`);
        this.paintTree();
        this.paintPreview();
      }
      return;
    }
    this.controller = new AbortController();
    this.readProject();
    this.host.innerHTML = `<aside class="wf-index"><h2 class="wf-kicker">Contents</h2><div class="wf-doors"><button type="button" class="wf-action" data-add-files>Add files</button><button type="button" class="wf-action" data-link-folder>Link a folder</button>${supportsFolderCopy(root) ? `<button type="button" class="wf-action" data-copy-folder>${copyFolderLabel}</button>` : ''}</div><div class="wf-link-actions" role="group" aria-label="Linked folder" hidden><button type="button" class="wf-action" data-look-folder hidden></button><button type="button" class="wf-action" data-relink-folder>Relink…</button><button type="button" class="wf-action" data-unlink-folder>Unlink…</button></div><p class="wf-select-hint" hidden>Drag items to a folder, ⌘/Ctrl-click to select, or Shift-click a range.</p><button class="wf-action" type="button" data-color-picked hidden>Folder color…</button><button class="wf-action" type="button" data-move-picked hidden>Move to…</button><button class="wf-action" type="button" data-suggest-picked hidden title="Ask your agent using only selected filenames, types and available folder names, with earlier decisions and rules from this folder">Suggest folders…</button><button class="wf-action" type="button" data-trash-picked hidden></button><button class="wf-action" type="button" data-copy-notes hidden></button><button class="wf-action" type="button" data-delete-notes hidden></button><div class="wf-trash-status" role="status"></div><div class="wf-undo-line" role="status" hidden><span class="wf-undo-text"></span><button type="button" class="wf-action" data-undo-move>Undo</button> <button type="button" class="wf-action" data-ticket-back hidden></button></div><div class="wf-learned-line" hidden></div><button class="wf-action" type="button" data-refresh-trash-folder hidden>Refresh folder</button><div class="wf-columns" role="group" aria-label="Sort the tree" hidden></div><div class="wf-tree" role="tree" aria-multiselectable="true" aria-label="${esc(root.name)} contents"></div><div class="wf-learn" hidden><span class="wf-learn-text" role="status"></span><button type="button" class="wf-action" data-learn-action hidden></button></div></aside><article class="wf-preview" aria-label="Item preview"><button type="button" class="wf-back" data-files-back>${iconHTML('back')}Back to files</button><button type="button" class="wf-close" data-files-close>Close</button><span class="wf-kicker">Preview</span><p class="wf-crumb"></p><h2 tabindex="-1" aria-live="polite" aria-atomic="true"></h2><div class="wf-body"></div></article>`;
    this.tree = this.host.querySelector('[role="tree"]');
    this.columnsHead = this.host.querySelector('.wf-columns');
    this.article = this.host.querySelector('article');
    const options = { signal: this.controller.signal };
    // The heading row scrolls sideways with the tree it heads.
    this.tree.addEventListener?.(
      'scroll',
      () => {
        if (this.columnsHead) this.columnsHead.scrollLeft = this.tree.scrollLeft;
      },
      options
    );
    this.watchPlugins(options);
    mountWorkspaceFilesSearch(this.host, root, { readPreview, previewHTML, ...options });
    this.host
      .querySelector('.wf-search-tools')
      .insertAdjacentHTML(
        'beforeend',
        '<button type="button" data-split-view class="wf-action" hidden>Split view</button>'
      );
    this.host.addEventListener('click', e => this.click(e), options);
    this.tree.addEventListener('keydown', e => this.keydown(e), options);
    this.tree.addEventListener('dblclick', e => this.doubleClick(e), options);
    this.host.addEventListener('keydown', e => this.escapePanel(e), options);
    this.tree.addEventListener('contextmenu', e => this.contextMenu(e), options);
    for (const type of ['dragstart', 'dragover', 'dragleave', 'drop', 'dragend'])
      this.tree.addEventListener(type, e => this.drag(e), options);
    // Back from Backup & Recovery or from the check: a held review asks again.
    const lookAgain = () => void this.refreshTicketHold();
    for (const type of ['focus', 'pageshow'])
      globalThis.window?.addEventListener?.(type, lookAgain, options);
    globalThis.document?.addEventListener?.(
      'visibilitychange',
      () => globalThis.document.visibilityState === 'visible' && lookAgain(),
      options
    );
    this.paintTree();
    this.paintPreview();
    void this.readLayout();
    this.syncExpanded();
  }

  async readLayout() {
    const request = (this.layoutRequest = {});
    let result;
    try {
      result = await loadFilesLayout(this.root.id, { fetchImpl: this.scopedFetch() });
    } catch {
      // The prior per-workspace tree remains a usable retry path.
    }
    if (!this.controller || this.layoutRequest !== request) return;
    this.layoutRequest = null;
    this.layout = result;
    this.layoutFailed = !result;
    if (result) this.lastMove = result.lastMove || null;
    if (this.split && !result?.folders.some(r => r.id === this.split.root.id)) this.split.close();
    this.split?.syncRoots();
    this.paintUndoLine();
    if (this.root.kind === 'group' && result?.folders.length && !this.membershipStatus)
      void this.loadMembers();
    this.applyLayout();
    this.paintTree();
    this.showMovePlace();
    void this.readMarks();
    this.syncExpanded();
    this.settleReveal();
  }

  // A plugin turned on, off, updated or removed here or in another browser tab
  // re-reads the marks, which carry the Home's declared tree: its columns come
  // or go at once, and the Files tab itself stays (R8).
  watchPlugins(options) {
    const reread = () => {
      if (this.controller && this.home) void this.readMarks();
    };
    globalThis.document?.addEventListener?.('ori:capabilities-changed', reread, options);
    const Channel = globalThis.BroadcastChannel;
    if (typeof Channel !== 'function') return;
    try {
      const channel = new Channel(PLUGIN_CHANGE_CHANNEL);
      channel.addEventListener?.('message', reread);
      options.signal.addEventListener?.('abort', () => channel.close?.());
    } catch {
      /* Without the channel the columns follow the next read. */
    }
  }

  async readMarks() {
    const request = (this.marksRequest = {});
    let result;
    if (!this.home && !this.marks) {
      this.marksRequest = null;
      return;
    }
    // A Home with a declared tree reads its marks even with no linked folder:
    // its songs section says so and offers Link a folder (A13).
    if (this.home && (this.layout?.folders.length || this.treeHint)) {
      try {
        const res = await this.scopedFetch()(
          `/api/workspaces/${encodeURIComponent(this.root.id)}/assistant-program/map-folders?files=1`
        );
        if (res.ok) result = await res.json();
      } catch {
        /* Plain folders remain usable. */
      }
    }
    if (!this.controller || this.marksRequest !== request) return;
    this.marksRequest = null;
    this.marksSettled = true;
    this.marks = result;
    // New marks can bring new numbers (a fill), a new noun or no tree at all:
    // the songs are read again, keeping what shows until the new page lands.
    this.refreshSongs();
    this.paintTree();
    this.paintPreview();
    this.syncExpanded();
    this.watchFill();
  }

  // --- A Home's songs first (home-songs-first) ---------------------------
  // On a Home whose Files tab is a declared tree, the top of the tree is the
  // Home's songs, "Other folders" and "Home files and notes". The marks decide;
  // until the first marks read settles, the page's own hint holds the layout
  // so the headings do not change under the person.
  songsFirst() {
    if (!this.home) return false;
    if (this.marks) return !!this.marks.tree;
    return !!this.treeHint && !this.marksSettled;
  }

  // The songs read answered: song folders and song workspaces then leave the
  // other sections. While it is unread or failed, every folder and workspace
  // stays listed there, so every file is still reachable (A13).
  songsListed() {
    return this.songsFirst() && this.songPages.get('')?.status === 'ready';
  }

  // A song's folder in a fed station's listing, or a song workspace's own link.
  isSongPlace(row) {
    const marks = this.marks;
    if (!marks || !row) return false;
    const source = row.contentsSource || row;
    if (marks.songs?.[source.workspaceId] && marks.songs[source.workspaceId] === source.meta?.dirId)
      return true;
    const stamp = markable(row) && row.meta?.folderStamp;
    return !!stamp && Object.hasOwn(marks.projects || {}, stamp);
  }

  isSongWorkspace(id) {
    return Object.hasOwn(this.marks?.songs || {}, id);
  }

  songSortKey() {
    const sort = this.treeSortNow() || { column: NAME_COLUMN, direction: 'asc' };
    return `${sort.column}:${sort.direction}`;
  }

  // Read every level that shows again: on new marks or a new sort. What
  // shows stays until each new page lands; "Show more" pages start over.
  refreshSongs() {
    if (!this.songsFirst() || !this.marks?.tree) {
      this.songPages.clear();
      this.songSort = '';
      return;
    }
    // The songs section opens at first; Other folders and Home files and
    // notes wait to be opened (PRD section 6).
    if (!this.defaulted.has(this.songsKey)) {
      this.defaulted.add(this.songsKey);
      this.expanded.add(this.songsKey);
      this.expanded.delete(this.diskKey);
    }
    this.songSort = this.songSortKey();
    // An answer still on its way was asked in the old sort or marks: drop it.
    for (const [group, page] of this.songPages)
      this.songPages.set(group, { ...page, request: null, stale: true });
  }

  ensureSongs(group) {
    if (!this.marks?.tree) return;
    const page = this.songPages.get(group);
    if (!page || (page.stale && !page.request)) void this.loadSongs(group);
  }

  async loadSongs(group = '', { more = false } = {}) {
    if (!this.controller || !this.marks?.tree) return;
    const previous = this.songPages.get(group);
    if (more && (!previous?.next || previous.request)) return;
    const request = {};
    const page = {
      items: previous?.items || [],
      next: previous?.next || '',
      status: previous?.status === 'ready' ? 'ready' : 'loading',
      request,
      more
    };
    this.songPages.set(group, page);
    if (!previous || previous.status !== 'ready') this.paintTree();
    const [column, direction] = this.songSort.split(':');
    let result;
    let error = null;
    try {
      result = await readSongsPage(
        this.root.id,
        { sort: { column, direction }, group, cursor: more ? previous.next : '' },
        this.scopedFetch()
      );
    } catch (err) {
      error = err;
    }
    if (!this.controller || this.songPages.get(group)?.request !== request) return;
    if (error?.status === 409 && more) {
      // The list changed since the last page: read this level from the top.
      this.songPages.set(group, { ...page, request: null, stale: true });
      void this.loadSongs(group);
      return;
    }
    this.songPages.set(
      group,
      error
        ? { items: [], next: '', status: 'failed', request: null }
        : {
            items: more ? [...previous.items, ...result.items] : result.items,
            next: result.next,
            status: 'ready',
            request: null
          }
    );
    if (!error && !group) this.openGroupsAtFirst(result.items);
    this.paintTree();
    this.paintPreview();
    this.syncExpanded();
  }

  // Groups open at first only while they are few: each open one is a read.
  openGroupsAtFirst(items) {
    const groups = items.filter(item => item.group);
    if (groups.length > OPEN_GROUPS_AT_FIRST) return;
    for (const item of groups) {
      const key = groupRow(this.root.id, item.group).id;
      if (!this.defaulted.has(key)) this.expanded.add(key);
      this.defaulted.add(key);
    }
  }

  // The rows under a songs level: its groups and songs, then "Show more", or
  // why there are none.
  songLevelRows(group, child) {
    const page = this.songPages.get(group);
    const parent = group ? groupRow(this.root.id, { id: group }).id : this.songsKey;
    const heading = songsHeading(this.marks).toLowerCase();
    if (!group && !Object.keys(this.marks?.feeds || {}).length && !page?.items.length) {
      child({ id: `${parent}/no-folder`, kind: 'status', label: 'No folder is linked yet.' });
      if (this.doors.linkFolder)
        child({ id: `${parent}/link`, kind: 'songsLink', label: 'Link a folder' });
      return;
    }
    if (!page || (page.status === 'loading' && !page.items.length)) {
      child({ id: `${parent}/status`, kind: 'status', label: 'Loading…' });
      return;
    }
    if (page.status === 'failed') {
      child({
        id: `${parent}/status`,
        kind: 'songsRetry',
        label: `The ${heading} could not be loaded. Retry`,
        meta: { group }
      });
      return;
    }
    for (const item of page.items) {
      if (item.group) child(groupRow(this.root.id, item.group));
      else if (item.song) child(songRow(this.root.id, item.song));
    }
    if (page.next)
      child({
        id: `${parent}/more`,
        kind: 'songsMore',
        label: page.request ? 'Loading…' : 'Show more',
        meta: { group }
      });
    else if (!page.items.length)
      child({ id: `${parent}/status`, kind: 'status', label: `No ${heading} yet` });
  }

  // What opens under a song: its folder's contents from its place, then, for
  // a song set up, its Notes and, when it holds any, its Files in Ori (A6).
  // A song that is away says why instead of listing its folder (A10 to A12).
  songChildren(row, child, entriesOf) {
    const away = songAway(row);
    if (away) child({ id: `${row.id}/away`, kind: 'status', label: away.line });
    else if (row.meta?.projectFolder)
      child({ id: `${row.id}/project`, kind: 'status', label: PROJECT_FOLDER_LINE });
    else if (songFolder(row)) entriesOf(row);
    if (!row.song) return;
    child({
      id: sectionKey(row.song, 'notes'),
      workspaceId: row.song,
      kind: 'section',
      section: 'notes',
      label: 'Notes'
    });
    const stored = this.sections.get(sectionKey(row.song, 'files'));
    if (stored?.rows?.length || stored?.error)
      child({
        id: sectionKey(row.song, 'files'),
        workspaceId: row.song,
        kind: 'section',
        section: 'files',
        label: 'Files in Ori'
      });
  }

  // While a fill runs, the tree re-reads its values until it ends, then shows
  // the new numbers without a reload (R30). One timer at a time.
  watchFill() {
    if (this.fillTimer || !filling(this.marks)) return;
    this.fillTimer = setTimeout(() => {
      this.fillTimer = 0;
      if (this.controller && this.home) void this.readMarks();
    }, FILL_POLL_MS);
  }

  applyLayout() {
    const old = this.disk;
    const disk = diskLayout(
      this.layout?.folders || [],
      id => id === this.root.id || this.members.has(id)
    );
    this.disk = disk.roots.length ? disk : null;
    if (!!old !== !!this.disk) {
      for (const key of this.sections.keys())
        if (key.endsWith('/s/files')) this.sections.delete(key);
    }
    // Cached listings at a nested boundary belong to the source that served
    // them. Rebinding or removing that source must not leave its children.
    for (const row of this.rows || []) {
      if (!isFolder(row)) continue;
      const nested = this.disk?.nested.get(`${row.workspaceId}/l/${row.meta.dirId}`);
      if (nested?.find(grant => grant.inside.path === row.meta.path)?.id !== row.contentsSource?.id)
        this.sections.delete(row.id);
    }
    for (const row of disk.roots) {
      if (!this.defaulted.has(row.id)) this.expanded.add(row.id);
      this.defaulted.add(row.id);
    }
  }

  // On re-entry only re-read sections reached through live, expanded parents.
  // A remembered key is not permission to fetch a row or a member.
  syncExpanded() {
    for (const row of this.rows) {
      if (!this.expanded.has(row.id)) continue;
      if (row.kind === 'members' && !this.membershipStatus) void this.loadMembers();
      if (row.kind === 'songs') this.ensureSongs('');
      else if (row.kind === 'songGroup') this.ensureSongs(row.meta.groupId);
      // Whether a song set up has Files in Ori is known once they are read.
      else if (row.kind === 'song' && row.song) {
        const stored = sectionKey(row.song, 'files');
        if (!this.sections.has(stored))
          void this.load({ id: stored, workspaceId: row.song, kind: 'section', section: 'files' });
      }
      // While the layout is re-read, a linked folder in the old one may be the
      // one just unlinked: wait for the new layout rather than ask for it.
      if ((linkedBranch(row) || songFolder(row)) && this.layoutRequest) continue;
      if (loadable(row) && !this.sections.has(row.id)) void this.load(row);
    }
    this.restoreSelection();
  }

  restoreSelection() {
    if (!this.saved) return;
    const row = this.rows.find(r => r.id === this.saved.key);
    const pending =
      !!this.layoutRequest ||
      !!this.marksRequest ||
      this.membershipStatus === 'loading' ||
      [...this.songPages.values()].some(page => page.request) ||
      [...this.sections.values()].some(s => !s.rows && !s.error);
    if (
      (!row && pending) ||
      (isFolder(row) && this.saved.hadPreview && (this.layoutRequest || this.marksRequest))
    )
      return;
    const saved = this.saved;
    this.saved = null;
    this.focusKey =
      row?.id || saved.ancestors.find(key => this.rows.some(r => r.id === key)) || this.root.id;
    if (row && saved.hadPreview && (!isFolder(row) || row.song || row.project)) {
      this.showPreview = saved.showPreview;
      void this.select(row, { restore: true });
    } else {
      this.branchSelection = !row || saved.wasSelected ? this.focusKey : null;
      this.paintTree();
    }
    this.tree.scrollTop = saved.scroll;
  }

  leave() {
    if (!this.controller) return;
    // Store keys, never the content or the membership snapshot. A fast second
    // switch while revalidating must not replace the original saved position.
    if (!this.saved && this.tree) {
      const key = this.selected?.id || this.focusKey;
      const ancestors = [];
      let r = this.rows.find(row => row.id === key);
      while (r?.parent) {
        ancestors.push(r.parent);
        r = this.rows.find(row => row.id === r.parent);
      }
      this.saved = {
        key,
        ancestors,
        hadPreview: !!this.selected,
        wasSelected: this.branchSelection === key,
        scroll: this.tree.offsetHeight ? this.tree.scrollTop : this.previewScroll,
        showPreview: this.showPreview
      };
    }
    closeRowMenu({ restoreFocus: false });
    clearTimeout(this.fillTimer);
    this.fillTimer = 0;
    this.picked.clear();
    this.pickAnchor = this.trashRefreshParent = this.dragRows = null;
    this.stopWatchingLink();
    this.controller.abort();
    this.controller = null;
    this.membershipVersion++;
    this.members.clear();
    this.membershipStatus = null;
    this.layoutRequest = this.disk = this.layout = this.lastMove = null;
    this.revealFile = this.reveal = null;
    this.layoutFailed = false;
    this.marksRequest = this.marks = null;
    this.marksSettled = false;
    this.songPages.clear();
    this.songSort = '';
    this.sections.clear();
    this.previewVersion++;
    this.selected = this.value = this.error = null;
    this.showPreview = false;
    this.ticketMove = null;
    this.split?.close(false);
    this.host.classList?.remove?.('wf-columned', 'wf-reading', 'wf-ticket-moving');
    this.host.replaceChildren();
    this.tree = this.article = this.columnsHead = null;
  }

  // Only the confirmed root's subtree is retained. Neither the global tree
  // nor source-folder labels are an authority for an item's owner.
  membershipRead(rootId, group) {
    if (!this.controller || rootId !== this.root.id || !this.membershipStatus) return;
    ++this.membershipVersion;
    const ok = group?.id === rootId && isGroupNode(group);
    const previous = this.members;
    this.membershipStatus = ok ? 'ready' : 'failed';
    if (!ok && this.layout?.folders.length) {
      this.expanded.add(this.linkedKey);
      this.expanded.add(this.storedKey);
    }
    this.members = new Map((ok ? flattenTree([group]) : []).map(node => [node.id, node]));
    if (this.split && !allowed(this.split.root.id)) this.split.close();
    this.split?.syncRoots();
    const allowed = key => {
      const owner = key.split('/')[0];
      return owner === rootId || this.members.has(owner);
    };
    this.applyLayout();
    if (
      ok &&
      previous.size &&
      this.layout &&
      (previous.size !== this.members.size ||
        [...previous.keys()].some(id => !this.members.has(id)))
    )
      void this.readLayout();
    if (this.watchedOwner && !allowed(this.watchedOwner)) this.stopWatchingLink();
    for (const key of this.sections.keys()) if (!allowed(key)) this.sections.delete(key);
    for (const key of this.expanded) if (!allowed(key)) this.expanded.delete(key);
    if (this.selected && !allowed(this.selected.id)) {
      ++this.previewVersion;
      this.selected = this.value = this.error = null;
      this.focusKey = this.linkedKey;
    }
    this.paintTree();
    this.paintPreview();
    if (this.rows) this.syncExpanded();
  }

  async loadMembers() {
    const version = ++this.membershipVersion;
    this.membershipStatus = 'loading';
    this.paintTree();
    let group;
    try {
      group = findWorkspaceNode(
        await readWorkspaceTree({ signal: this.controller.signal }),
        this.root.id
      );
    } catch {
      /* No confirmed membership; leave retry in the branch. */
    }
    if (version === this.membershipVersion) this.membershipRead(this.root.id, group);
  }

  // markRow adds the Home's marks to a listing row: a song with its own
  // workspace ("on the map") or a saved project not set up. Marks are
  // annotations only; they never add a row.
  markRow(row, inFeed) {
    if (row.song || row.project) return row;
    const source = row.contentsSource || row;
    const inSong =
      inFeed &&
      row.contentsSource &&
      this.marks?.songs?.[source.workspaceId] === source.meta.dirId &&
      this.members.has(source.workspaceId);
    const project = markable(row) && this.marks?.projects?.[row.meta.folderStamp];
    if (inSong) return { ...row, song: source.workspaceId };
    if (project) return { ...row, project };
    return row;
  }

  // The declared tree's sort now: the one picked this visit while its column
  // still shows, else the one the tree opens with. Null without a tree.
  treeSortNow() {
    const columns = treeColumns(this.marks);
    if (!columns) return null;
    const shown = column => column === NAME_COLUMN || columns.some(c => c.id === column);
    if (this.treeSort && shown(this.treeSort.column)) return this.treeSort;
    const opening = openingSort(this.marks);
    return shown(opening.column) ? opening : { column: NAME_COLUMN, direction: 'asc' };
  }

  // Flatten visible rows only. A section is queried only when disclosed.
  visibleRows() {
    const rows = [];
    const songsFirst = this.songsFirst();
    const songsListed = this.songsListed();
    const visit = (row, level, parent, inFeed = false) => {
      const source = row.contentsSource || row;
      // On a songs-first Home the marks only leave songs out of the other
      // sections; a song's row is its own (home-songs-first).
      if (!songsFirst) row = this.markRow(row, inFeed);
      rows.push({ ...row, level, parent });
      if (!this.expanded.has(row.id)) return;
      const fed =
        inFeed ||
        (source.kind === 'linked' && this.marks?.feeds?.[source.workspaceId] === source.meta.dirId);
      const child = entry => visit(entry, level + 1, row.id, fed);
      // A song's workspace is listed under its song, not among the Home's.
      const memberRows = owner =>
        directMembers(this.members.get(owner))
          .filter(node => !(songsListed && this.isSongWorkspace(node.id)))
          .forEach(node =>
            child({
              id: node.id,
              kind: isGroupNode(node) ? 'group' : 'workspace',
              label: node.name
            })
          );
      // A linked folder's listing, or a song folder's, read from its place.
      const listEntries = branch => {
        const state = this.sections.get(branch.id);
        let entries =
          state?.rows || state?.error
            ? placedEntries(branch, state.rows || [], this.disk)
            : state?.rows;
        // "Other folders" leaves out every song's folder, which has its own
        // row there; a folder that held only those says so (A3, A7). Folders
        // stay in name order: the tree's sort orders the songs, on the server
        // (A9).
        const listed = entries?.length || 0;
        if (songsListed && fed && entries) entries = entries.filter(e => !this.isSongPlace(e));
        if (entries?.length) entries.forEach(child);
        if (!entries?.length || state?.error)
          child({
            id: `${branch.id}/status`,
            kind: state?.error ? 'retry' : 'status',
            label: state?.error
              ? 'Folder unavailable. Retry'
              : state?.rows
                ? listed
                  ? onlySongsLine(this.marks)
                  : 'Empty folder'
                : 'Loading…'
          });
      };
      if (row.id === this.root.id && songsFirst) {
        if (!this.marks) {
          child({ id: `${row.id}/songs-wait`, kind: 'status', label: 'Loading…' });
          return;
        }
        child({ id: this.songsKey, kind: 'songs', label: songsHeading(this.marks) });
        const others = (this.disk?.roots || []).filter(
          folder => !(songsListed && this.isSongPlace(folder))
        );
        child({ id: this.diskKey, kind: 'folder', label: OTHER_FOLDERS, children: others });
        child({ id: this.storedKey, kind: 'stored', label: HOME_FILES });
      } else if (row.kind === 'songs') this.songLevelRows('', child);
      else if (row.kind === 'songGroup') this.songLevelRows(row.meta.groupId, child);
      else if (row.kind === 'song') this.songChildren(row, child, listEntries);
      else if (row.id === this.diskKey && songsFirst) {
        if (row.children.length) row.children.forEach(child);
        else child({ id: `${row.id}/status`, kind: 'status', label: 'No other folders' });
      } else if (row.id === this.root.id && this.disk) {
        child({
          id: this.diskKey,
          kind: 'folder',
          label: this.layout.local ? 'Folders on this Mac' : 'Linked folders',
          children: this.disk.roots
        });
        child({ id: this.storedKey, kind: 'stored', label: 'Stored in Ori' });
      } else if (row.kind === 'workspace' || row.kind === 'group' || row.kind === 'stored') {
        const owner = row.kind === 'stored' ? this.root.id : row.id;
        for (const [section, label] of sections)
          child({
            id: sectionKey(owner, section),
            workspaceId: owner,
            kind: 'section',
            section,
            label:
              row.id === this.root.id &&
              section === 'files' &&
              this.root.shared_data?.manual_agentless_workspace === true
                ? 'Stored in Ori'
                : label
          });
        if (
          row.kind === 'stored' &&
          this.root.kind === 'group' &&
          this.membershipStatus === 'ready'
        )
          memberRows(owner);
        else if (row.kind === 'group' || (row.kind === 'stored' && this.root.kind === 'group')) {
          if (owner === this.root.id)
            child({ id: this.linkedKey, kind: 'members', label: 'Linked workspaces' });
          else memberRows(row.id);
        }
      } else if (row.kind === 'members') {
        if (
          this.membershipStatus === 'ready' &&
          directMembers(this.members.get(this.root.id)).length
        )
          memberRows(this.root.id);
        else
          child({
            id: `${row.id}/status`,
            kind: this.membershipStatus === 'failed' ? 'retry' : 'status',
            label:
              this.membershipStatus === 'failed'
                ? 'Could not load linked workspaces. Retry'
                : this.membershipStatus === 'ready'
                  ? 'No linked workspaces'
                  : 'Loading…'
          });
      } else if (linkedBranch(row)) listEntries(row);
      else if (loadable(row)) {
        const state = this.sections.get(row.id);
        // New note sits at the top of this workspace's own notes (FR-33).
        if (row.kind === 'section' && row.section === 'notes' && row.workspaceId === this.root.id)
          child({
            id: `${row.id}/new`,
            kind: 'newNote',
            workspaceId: row.workspaceId,
            label: 'New note'
          });
        const entries = state?.rows;
        if (entries?.length) entries.forEach(child);
        if (!entries?.length || state?.error)
          child({
            id: `${row.id}/status`,
            kind: state?.error ? 'retry' : 'status',
            label: state?.error
              ? `Could not load ${row.label.toLowerCase()}. Retry`
              : state?.rows
                ? `No ${row.label.toLowerCase()} yet`
                : 'Loading…'
          });
      } else row.children?.forEach(child);
      if (row.id === this.root.id && this.layoutFailed)
        child({
          id: sectionKey(row.id, 'layout-failed'),
          kind: 'layoutRetry',
          label: 'Linked folders unavailable. Retry'
        });
    };
    visit(
      {
        id: this.root.id,
        kind: this.root.kind === 'group' ? 'group' : 'workspace',
        label: this.root.name
      },
      1,
      null
    );
    return rows;
  }

  paintTree() {
    const focused = this.tree.contains(document.activeElement);
    const control = focused ? document.activeElement.closest?.(PROJECT_CONTROLS) : null;
    if (control) {
      const attribute = [
        'data-cmd-project-action',
        'data-cmd-project-surface',
        'data-cmd-project-setup'
      ].find(name => control.hasAttribute(name));
      this.projectFocus = { attribute, value: control.getAttribute(attribute) };
    }
    this.rows = this.visibleRows();
    if (isFolder(this.selected)) {
      const current = this.rows.find(r => r.id === this.selected.id);
      if (current?.song !== this.selected.song || current?.project !== this.selected.project) {
        ++this.previewVersion;
        this.selected = this.value = this.error = null;
        this.showPreview = false; // New marks never upgrade an old selection's action tokens.
      }
    }
    const live = new Map(
      this.rows.filter(r => this.pickable(r)).map(r => [r.id, this.pickToken(r)])
    );
    for (const [id, r] of this.picked)
      if (live.get(id) !== this.pickToken(r)) this.picked.delete(id);
    const bulk = this.host.querySelector('[data-trash-picked]');
    const picks = [...this.picked.values()];
    const notes = picks.length > 0 && picks.every(r => this.ownNote(r));
    const many =
      !!this.picked.size &&
      !(this.picked.size === 1 && this.selected?.id === this.picked.keys().next().value);
    // A song row can be moved, never trashed: Trash offers only when every
    // pick can go there.
    bulk.hidden = !many || notes || !picks.every(trashable);
    for (const [selector, label] of [
      ['[data-copy-notes]', `Copy ${countNotes(picks.length)}`],
      ['[data-delete-notes]', `Delete ${countNotes(picks.length)}…`]
    ]) {
      const button = this.host.querySelector(selector);
      button.hidden = !many || !notes;
      button.textContent = label;
      button.disabled = !!this.noteBusy;
    }
    bulk.textContent = trashLabel(picks);
    this.host.querySelector('[data-color-picked]').hidden =
      !picks.length || !picks.every(r => r.meta?.colorKey);
    const move = this.host.querySelector('[data-move-picked]');
    move.hidden = !many || notes || !picks.every(movable);
    const suggest = this.host.querySelector('[data-suggest-picked]');
    suggest.hidden = !many || !canSuggest(picks);
    suggest.disabled = !!this.trashing;
    const split = this.host.querySelector('[data-split-view]');
    if (split) split.hidden = !this.splitRoots().length;
    move.disabled = !!this.trashing;
    bulk.disabled = !!this.trashing;
    this.host.querySelector('.wf-select-hint').hidden = !live.size;
    this.host.querySelector('[data-refresh-trash-folder]').hidden =
      !this.trashRefreshParent ||
      !this.rows.some(r => r.id === this.trashRefreshParent && this.expanded.has(r.id));
    // Disclosure, relinking or a membership update can prune the last pick
    // without a click. Don't leave a stale selection summary in Preview.
    if (!this.selected) this.paintPreview();
    this.paintLinkActions();
    if (!this.rows.some(r => r.id === this.focusKey)) this.focusKey = this.root.id;
    const columns = this.paintColumnsHead();
    this.tree.innerHTML = this.rows
      .map((r, i) => {
        const branch =
          linkedBranch(r) ||
          SONG_BRANCHES.includes(r.kind) ||
          ['workspace', 'group', 'section', 'members', 'folder', 'stored'].includes(r.kind);
        const expanded = this.expanded.has(r.id);
        const color = folderColor(r);
        const icon =
          r.kind === 'members'
            ? 'linkedFolders'
            : r.kind === 'stored' || SONG_BRANCHES.includes(r.kind)
              ? 'folder'
              : rowIconName(r);
        return `<div role="treeitem" ${color ? `data-folder-color="${color.name}" aria-description="${color.name} folder"` : ''} tabindex="${r.id === this.focusKey ? 0 : -1}" data-row="${i}" ${r.meta?.moveSelection ? 'draggable="true"' : ''} data-key="${esc(r.id)}" aria-level="${r.level}" aria-selected="${this.picked.size ? this.picked.has(r.id) : (this.selected?.id || this.branchSelection) === r.id}" ${branch ? `aria-expanded="${expanded}"` : ''} style="--wf-level:${r.level};${color ? `--wf-folder-color:${color.hex}` : ''}">${branch ? iconHTML(expanded ? 'caretDown' : 'caretRight', { size: 12 }) : '<span class="wf-spacer"></span>'}${iconHTML(icon)}<span>${esc(r.label)}</span>${this.rowMarkHTML(r)}${r.kind === 'linked' ? `<small class="wf-source-label">${r.meta.missing ? 'Folder not found' : r.meta.project ? 'Project, not opened here' : esc([this.isAnchorRow(r) ? 'Anchored folder' : linkedFolderSign(r.meta.access), this.doors.lookSign?.(r.meta.dirId)].filter(Boolean).join(' · '))}</small>` : ''}${columns ? this.rowCellsHTML(r, columns) : ''}${this.projectRowId() === r.id ? `<div class="wf-project-entry">${this.projectHTML}</div>` : ''}</div>`;
      })
      .join('');
    attachTagRows(this.tree, this.rows, picks);
    if (focused) this.focusRow(this.focusKey);
    this.restoreProjectFocus();
  }

  // --- A declared tree's columns (home-song-tree R9 to R14) ----------------
  // The Home's plugin names the columns; the rows, nesting, marks and
  // everything else are Files' own. Only a row Files already marks as a song
  // shows values, looked up by the key its mark holds; every other row keeps
  // empty cells so the columns line up.
  paintColumnsHead() {
    const columns = treeColumns(this.marks);
    this.host.classList?.toggle?.('wf-columned', !!columns);
    const head = this.columnsHead;
    if (head) {
      const active = globalThis.document?.activeElement;
      const focused = head.contains?.(active) ? active.getAttribute?.('data-tree-sort') : null;
      const sort = this.treeSortNow();
      // Each heading sorts the rows inside every folder; pressing it again
      // reverses them. The heading says which column is sorted and how (R15).
      const heading = (id, label, kind = '') => {
        const sorted = sort?.column === id;
        const arrow = sorted ? (sort.direction === 'asc' ? ' ↑' : ' ↓') : '';
        const said = sorted
          ? sort.direction === 'asc'
            ? ', sorted ascending'
            : ', sorted descending'
          : '';
        const kindAttribute = kind ? ` data-kind="${esc(kind)}"` : '';
        return `<button type="button" class="${kind ? 'wf-cell' : 'wf-columns-name'}"${kindAttribute} data-tree-sort="${esc(id)}" aria-pressed="${sorted}">${esc(label)}<span aria-hidden="true">${arrow}</span><span class="visually-hidden">${said}</span></button>`;
      };
      head.hidden = !columns;
      head.innerHTML = columns
        ? `<div class="wf-columns-row">${heading(NAME_COLUMN, 'Name')}<span class="wf-cells">${columns
            .map(column => heading(column.id, column.label, column.kind))
            .join('')}</span></div>`
        : '';
      // A repaint keeps the heading where the tree is scrolled to (R27).
      if (columns && this.tree) head.scrollLeft = this.tree.scrollLeft || 0;
      if (focused)
        head
          .querySelector?.(`[data-tree-sort="${CSS.escape(focused)}"]`)
          ?.focus({ preventScroll: true });
    }
    this.paintLearn();
    return columns;
  }

  // The one line under a declared tree (R29 to R31).
  paintLearn() {
    const box = this.host.querySelector?.('.wf-learn');
    if (!box) return;
    const said = learnLine(this.marks);
    // The songs section says itself that the list could not be loaded.
    const line = said?.status === 'unavailable' && this.songsFirst() ? null : said;
    box.hidden = !line;
    box.querySelector('.wf-learn-text').textContent = line?.text || '';
    const button = box.querySelector('[data-learn-action]');
    button.hidden = !line?.action;
    button.textContent = line?.action?.label || '';
    button.disabled = !!this.learnBusy;
    this.learnLineAction = line?.action?.id || '';
  }

  async learnAction() {
    const action = this.learnLineAction;
    if (this.learnBusy || !action || !this.controller) return;
    if (action === 'retry') {
      void this.readMarks();
      return;
    }
    if (action !== 'fill' || this.marks?.read_only) return;
    this.learnBusy = true;
    this.paintLearn();
    this.fillKey ||= globalThis.crypto.randomUUID();
    try {
      await startFill(this.root.id, this.fillKey, this.scopedFetch());
      this.fillKey = '';
    } catch (error) {
      this.say(error.message || 'The fill could not be started.');
    } finally {
      this.learnBusy = false;
    }
    if (this.controller) await this.readMarks();
  }

  // A song row's one action, from its button or a double-click (R20 to R23).
  // The outcome is said in the view's one status line.
  async rowAction(row, trigger) {
    const action = songAction(row, this.marks);
    if (!action || action.disabled || !this.controller) return;
    if (action.kind === 'setup') {
      this.openSetup?.(trigger, action.entryId);
      return;
    }
    if (action.kind === 'workspace') {
      // A song with no app opens its workspace, as the panel's link does.
      const slug = this.members.get(action.workspaceId)?.folder_slug;
      if (slug) {
        prepareVisit(action.workspaceId);
        globalThis.location?.assign?.(workspacePageURL(slug));
      } else this.say('That workspace page could not be found right now. Nothing was changed.');
      return;
    }
    if (this.opening.has(row.id)) return;
    this.opening.add(row.id);
    if (trigger) trigger.disabled = true;
    this.say(openSongChecking(action.app));
    try {
      const message = await openInApp(
        this.root.id,
        action,
        this.scopedFetch(),
        row.label,
        this.marks?.words
      );
      if (this.controller) this.say(message);
    } finally {
      this.opening.delete(row.id);
      if (trigger) {
        trigger.disabled = false;
        // A song with several project files asked which one in a dialog; the
        // button was disabled meanwhile, so the browser could not hand it the
        // focus back.
        if (trigger.isConnected && unheldFocus(trigger.ownerDocument)) trigger.focus();
      }
    }
  }

  doubleClick(event) {
    if (event.target.closest(ROW_ACTION) || event.target.closest(PROJECT_CONTROLS)) return;
    const target = event.target.closest('[data-row]');
    const row = target && this.rows[Number(target.dataset.row)];
    if (!row || !songAction(row, this.marks)) return;
    void this.rowAction(row, target.querySelector(ROW_ACTION));
  }

  // In a declared tree the panel opens beside the tree only for a selected row
  // and closes with Close or Escape, giving focus back to that row (R25).
  closePanel() {
    if (!this.showPreview) return;
    this.showPreview = false;
    this.host.classList.remove('wf-reading');
    this.tree.scrollTop = this.previewScroll || this.tree.scrollTop;
    this.focusRow(this.selected?.id || this.focusKey);
  }

  escapePanel(event) {
    if (
      event.key === 'Escape' &&
      this.split &&
      !this.trashing &&
      !event.target.closest?.('dialog, [role="menu"]')
    ) {
      event.preventDefault();
      // Escape is the pane's Cancel: a folder proposal ends for both views.
      if (this.split.dismiss) this.split.dismiss();
      else this.split.close();
      return;
    }
    // Escape is this review's Cancel too.
    if (
      event.key === 'Escape' &&
      this.ticketMove?.stage === 'review' &&
      !this.trashing &&
      !event.target.closest?.('dialog, [role="menu"], input')
    ) {
      event.preventDefault();
      this.backToTicket();
      return;
    }
    if (event.key !== 'Escape' || !treeColumns(this.marks) || !this.showPreview) return;
    if (event.target.closest?.('dialog, [role="menu"]')) return;
    event.preventDefault();
    this.closePanel();
  }

  // The words beside a row's name: a song's "not set up" or why it is away; a
  // group that shares its name with another, its linked folder (A4, A5, A10
  // to A12). Outside a songs-first Home, the marks' own words.
  rowMarkHTML(row) {
    const label =
      row.kind === 'song'
        ? songMark(row)
        : row.kind === 'songGroup'
          ? row.meta.folderLabel
          : row.song || row.project
            ? row.song
              ? 'on the map'
              : 'not set up'
            : '';
    const into = moveTag(this.ticketMove?.tags, row.meta && movePlace(row));
    const tag = into
      ? `<small class="wf-source-label wf-will-move">moves to ${esc(into)}</small>`
      : '';
    return (label ? `<small class="wf-source-label">${esc(label)}</small>` : '') + tag;
  }

  rowValues(row) {
    if (row.kind === 'song') return row.songValues || null;
    return null;
  }

  rowCellsHTML(row, columns) {
    const values = this.rowValues(row);
    // A song row's one action, in one press (R20, R21); other rows have none
    // (R24). Its open action stays in the panel for every other row. A song
    // whose folder is away keeps its button, disabled (A10, A11).
    const action = songAction(row, this.marks);
    const button = action
      ? `<button type="button" class="wf-row-action" data-row-action="${action.kind}"${action.disabled ? ' disabled' : ''}>${esc(action.label)}</button>`
      : '';
    return `${button}<span class="wf-cells">${columns
      .map(column => {
        const text = treeCellText(values, column);
        // The heading is read with the value, since the heading row is hidden
        // from assistive technology.
        return `<span class="wf-cell" data-kind="${esc(column.kind)}">${text ? `<span class="visually-hidden">${esc(column.label)}: </span>${esc(text)}` : ''}</span>`;
      })
      .join('')}</span>`;
  }

  // --- The project folder's row (FR-55) ---------------------------------
  // Its actions and protection note are the page's own, drawn on the row of
  // the folder the workspace is a project of: a linked folder, or this
  // workspace's own folder (its root row).
  projectRowId() {
    if (!this.projectHTML) return '';
    const dirId = this.projectDirId;
    if (!dirId) return this.root.id;
    const row = this.rows?.find(
      r => r.kind === 'linked' && r.workspaceId === this.root.id && r.meta.dirId === dirId
    );
    return row ? row.id : this.root.id;
  }

  readProject() {
    const project = this.doors.projectEntry?.() || null;
    const html = project?.html || '';
    const dirId = project?.dirId || '';
    if (html === this.projectHTML && dirId === this.projectDirId) return false;
    this.projectHTML = html;
    this.projectDirId = dirId;
    return true;
  }

  restoreProjectFocus() {
    const key = this.projectFocus;
    this.projectFocus = null;
    if (!key) return;
    Array.from(this.tree.querySelectorAll(PROJECT_CONTROLS))
      .find(node => node.getAttribute(key.attribute) === key.value)
      ?.focus({ preventScroll: true });
  }

  // --- Notes (FR-33 to FR-36) ---------------------------------------------
  // Only this workspace's own notes are chosen and changed here.
  ownNote(row) {
    return row?.kind === 'note' && row.workspaceId === this.root.id && !!row.meta?.noteId;
  }

  pickable(row) {
    return trashable(row) || this.ownNote(row) || this.movableSong(row);
  }

  // A Home's song row can be picked and moved, never trashed (C16).
  movableSong(row) {
    return row?.kind === 'song' && movable(row);
  }

  pickToken(row) {
    if (this.ownNote(row)) return 'note:' + row.meta.noteId;
    return this.movableSong(row) ? 'move:' + row.meta.moveSelection : row?.meta?.trashSelection;
  }

  refreshNotes() {
    if (!this.controller) return;
    const key = sectionKey(this.root.id, 'notes');
    this.sections.delete(key);
    if (this.selected?.kind === 'note') {
      ++this.previewVersion;
      this.selected = this.value = this.error = null;
      this.showPreview = false;
      this.paintPreview();
    }
    this.picked.clear();
    this.paintTree();
    this.syncExpanded();
  }

  async noteAction(action, rows, trigger) {
    const ids = rows.filter(r => this.ownNote(r)).map(r => r.meta.noteId);
    if (!ids.length || this.noteBusy) return;
    if (action === 'edit') {
      this.doors.editNote?.(ids[0], trigger);
      return;
    }
    this.noteBusy = true;
    this.paintTree();
    try {
      if (action === 'copy') await this.doors.copyNotes?.(ids);
      else await this.doors.deleteNotes?.(ids);
    } finally {
      this.noteBusy = false;
      if (this.controller) {
        this.paintTree();
        // The deleted note's buttons are gone: the Notes row takes focus.
        if (action === 'delete' && !this.host.contains?.(globalThis.document?.activeElement))
          this.focusRow(sectionKey(this.root.id, 'notes'));
      }
    }
  }

  focusRow(key) {
    const index = this.rows.findIndex(r => r.id === key);
    if (index < 0) return;
    this.focusKey = key;
    const old = this.tree.querySelector('[tabindex="0"]');
    if (old) old.tabIndex = -1;
    const el = this.tree.children[index];
    el.tabIndex = 0;
    el.focus({ preventScroll: true });
    // Keep the current page position while moving inside Contents.
    const box = el.getBoundingClientRect(),
      tree = this.tree.getBoundingClientRect();
    if (box.top < tree.top) this.tree.scrollTop += box.top - tree.top;
    else if (box.bottom > tree.bottom) this.tree.scrollTop += box.bottom - tree.bottom;
    // On phones the floating chat button can obscure the focused row even
    // when it fits inside the tree. Check after the tree itself has scrolled.
    const viewport = el.ownerDocument?.defaultView;
    if (viewport?.matchMedia('(max-width: 700px)').matches) {
      const current = el.getBoundingClientRect();
      const launcher = el.ownerDocument
        .getElementById('personalAssistantLauncher')
        ?.getBoundingClientRect();
      if (
        current.top < 0 ||
        current.bottom > (launcher?.height ? launcher.top : viewport.innerHeight)
      )
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }

  // isAnchorRow says the row is this workspace's own anchored folder: never
  // signed as a linked folder (linked-folder-becomes-place PRD 10).
  isAnchorRow(row) {
    const anchor = this.root?.anchor?.directory_reference_id;
    return !!anchor && row?.workspaceId === this.root.id && row?.meta?.dirId === anchor;
  }

  // Unlink and Relink belong to this workspace's own links: a member's folder is
  // changed from that member, and the anchored folder is never unlinked.
  linkRow() {
    return this.rows?.find(
      r => r.kind === 'linked' && r.id === this.branchSelection && r.workspaceId === this.root.id
    );
  }

  paintLinkActions() {
    const group = this.host.querySelector('.wf-link-actions');
    if (!group) return;
    const row = this.linkRow();
    const anchored = !!row && row.meta.dirId === this.root.anchor?.directory_reference_id;
    const unlink = !!row && !anchored && !!this.doors.unlinkFolder;
    const relink = !!row?.meta.missing && !!this.doors.relinkFolder;
    // The lead's look at this folder: Look around, View progress or View
    // report, one at a time (link-folder-look PRD 20).
    const look = row && !anchored ? this.doors.lookAction?.(row.meta.dirId) || '' : '';
    const lookButton = group.querySelector('[data-look-folder]');
    if (lookButton) {
      lookButton.hidden = !look;
      lookButton.textContent = look;
    }
    group.hidden = !unlink && !relink && !look;
    for (const [name, label, shown] of [
      ['unlink', 'Unlink', unlink],
      ['relink', 'Relink', relink]
    ]) {
      const button = group.querySelector(`[data-${name}-folder]`);
      button.hidden = !shown;
      button.textContent = `${label} ${row?.label || ''}…`;
    }
  }

  say(message) {
    const status = this.host.querySelector('.wf-trash-status');
    if (status) status.textContent = message;
  }

  // The page's Link a folder flow, from the toolbar or a songs section with no
  // folder linked yet.
  linkFolder(trigger) {
    this.doors.linkFolder?.(trigger, linked => {
      if (!this.controller) return;
      this.revealLinked(linked.directory.id);
      this.say(linked.note || `Linked ${linked.directory.name}.`);
    });
  }

  async unlinkRow(row, trigger) {
    if (!row || !this.doors.unlinkFolder) return;
    if (!(await this.doors.unlinkFolder(row.meta.dirId, trigger)) || !this.controller) return;
    this.branchSelection = null;
    this.focusKey = this.root.id;
    this.refreshLinks(this.root.id);
    this.say(`Unlinked ${row.label}. The folder on disk was not changed.`);
    this.focusRow(this.focusKey);
  }

  click(event) {
    const split = event.target.closest('[data-split-view]');
    if (split) {
      this.openSplit(null, [], split);
      return;
    }
    // A declared tree's own controls: a song row's button, the sort headings,
    // the line under the tree, the panel's Open and Close.
    const rowButton = event.target.closest(ROW_ACTION);
    if (rowButton && this.tree.contains(rowButton)) {
      const row = this.rows[Number(rowButton.closest('[data-row]')?.dataset.row)];
      if (row) void this.rowAction(row, rowButton);
      return;
    }
    const sortButton = event.target.closest('[data-tree-sort]');
    if (sortButton) {
      this.treeSort = nextSort(this.treeSortNow(), sortButton.dataset.treeSort);
      // The songs are sorted where they are read: read them again (A9).
      this.refreshSongs();
      this.paintTree();
      this.syncExpanded();
      return;
    }
    const learn = event.target.closest('[data-learn-action]');
    if (learn) {
      void this.learnAction();
      return;
    }
    if (event.target.closest('[data-files-close]')) {
      this.closePanel();
      return;
    }
    const panelOpen = event.target.closest('[data-panel-open-app]');
    if (panelOpen) {
      const row = this.rows.find(r => r.id === this.selected?.id);
      if (row) void this.rowAction(row, panelOpen);
      return;
    }
    const project = event.target.closest(PROJECT_CONTROLS);
    if (project) {
      for (const [attribute, kind] of [
        ['data-cmd-project-action', 'run'],
        ['data-cmd-project-surface', 'open'],
        ['data-cmd-project-setup', 'setup']
      ])
        if (project.hasAttribute(attribute))
          this.doors.runProjectAction?.(kind, project.getAttribute(attribute), project);
      return;
    }
    const noteButton = event.target.closest(
      '[data-note-edit], [data-note-copy], [data-note-delete], [data-copy-notes], [data-delete-notes]'
    );
    if (noteButton) {
      const bulk = noteButton.matches('[data-copy-notes], [data-delete-notes]');
      const rows = bulk ? [...this.picked.values()] : [this.selected];
      const action = noteButton.matches('[data-note-edit]')
        ? 'edit'
        : noteButton.matches('[data-note-copy], [data-copy-notes]')
          ? 'copy'
          : 'delete';
      void this.noteAction(action, rows, noteButton);
      return;
    }
    if (event.target.closest('[data-add-files]')) {
      this.doors.addFiles?.(event.target.closest('button'));
      return;
    }
    if (event.target.closest('[data-link-folder]')) {
      this.linkFolder(event.target.closest('button'));
      return;
    }
    const lookAction = event.target.closest('[data-look-folder]');
    if (lookAction) {
      const row = this.linkRow();
      if (!row || lookAction.disabled) return;
      lookAction.disabled = true;
      void Promise.resolve(this.doors.runLook?.(row.meta.dirId, lookAction)).then(result => {
        lookAction.disabled = false;
        if (result && !result.ok && this.controller) this.say(result.error);
        this.paintLinkActions();
      });
      return;
    }
    const linkAction = event.target.closest('[data-unlink-folder], [data-relink-folder]');
    if (linkAction) {
      const row = this.linkRow();
      if (linkAction.hasAttribute('data-unlink-folder')) void this.unlinkRow(row, linkAction);
      else if (row) void this.doors.relinkFolder(row.meta.dirId, linkAction);
      return;
    }
    if (event.target.closest('[data-copy-folder]')) {
      openCopyFolder(this.root.id, () => {
        if (!this.controller) return;
        this.expanded.add(sectionKey(this.root.id, 'files'));
        this.refreshLinks(this.root.id);
        this.host.querySelector('.wf-trash-status').textContent = 'Folder copied to Files.';
      });
      return;
    }
    if (
      event.target.closest('[data-reveal-owned]') &&
      this.selected?.kind === 'file' &&
      this.layout?.local
    ) {
      const row = this.selected;
      void openWorkspaceFile(row.workspaceId, row.meta.path, {
        reveal: true,
        fetchImpl: this.scopedFetch()
      }).catch(error => {
        if (this.selected === row)
          this.host.querySelector('.wf-trash-status').textContent = error.message;
      });
      return;
    }
    if (event.target.closest('[data-files-back]')) {
      this.showPreview = false;
      this.host.classList.remove('wf-reading');
      this.tree.scrollTop = this.previewScroll || 0;
      this.focusRow(this.selected?.id || this.focusKey);
      return;
    }
    if (event.target.closest('[data-color-picked]')) {
      this.colorRows([...this.picked.values()]);
      return;
    }
    const setup = event.target.closest('[data-files-setup]');
    if (setup) {
      const project = this.rows.find(r => r.id === this.selected?.id)?.project;
      if (project && this.marks?.can_set_up) this.openSetup?.(setup, project);
      return;
    }
    const suggest = event.target.closest('[data-suggest-picked], [data-suggest-linked]');
    if (suggest) {
      this.askWhere(
        suggest.hasAttribute('data-suggest-picked') ? [...this.picked.values()] : [this.selected],
        suggest
      );
      return;
    }
    if (event.target.closest('[data-open-linked]')) {
      void this.openSelected();
      return;
    }
    if (event.target.closest('[data-ticket-move]')) {
      void this.runTicketMove();
      return;
    }
    if (event.target.closest('[data-ticket-cancel], [data-ticket-back]')) {
      this.backToTicket();
      return;
    }
    if (event.target.closest('[data-ticket-open-check]')) {
      const check = this.ticketMove?.view?.hold?.check;
      if (check && !this.trashing) this.doors.openTicket?.(check.workspace_id, check.id);
      return;
    }
    if (event.target.closest('[data-ticket-protection]')) {
      void this.openTicketProtection();
      return;
    }
    if (event.target.closest('[data-undo-move]')) {
      void this.undoMove();
      return;
    }
    if (
      event.target.closest(
        '[data-trash-linked], [data-trash-picked], [data-move-linked], [data-move-picked]'
      )
    ) {
      const picks = event.target.closest('[data-trash-picked], [data-move-picked]')
        ? [...this.picked.values()]
        : [this.selected];
      void this.changeItems(
        picks,
        !!event.target.closest('[data-move-linked], [data-move-picked]')
      );
      return;
    }
    if (event.target.closest('[data-refresh-trash-folder]')) {
      const parent = this.rows.find(r => r.id === this.trashRefreshParent);
      this.trashRefreshParent = null;
      this.host.querySelector('.wf-trash-status').textContent = '';
      if (parent && this.expanded.has(parent.id)) {
        if (this.selected?.parent === parent.id) {
          ++this.previewVersion;
          this.selected = this.value = this.error = null;
        }
        void this.load(parent);
        this.focusRow(parent.id);
      }
      return;
    }
    if (event.target.closest('[data-refresh-links]') && this.selected) {
      this.refreshLinks(this.selected.workspaceId);
      this.focusRow(this.focusKey);
      return;
    }
    const target = event.target.closest('[data-row]');
    if (target && this.tree.contains(target)) {
      const row = this.rows[Number(target.dataset.row)];
      this.focusKey = row.id;
      if (this.pickable(row) && (event.metaKey || event.ctrlKey || event.shiftKey))
        this.pick(row, event.shiftKey ? 'range' : 'toggle');
      else this.activate(row);
    } else if (event.target.closest('[data-retry-preview]') && this.selected)
      this.select(this.selected);
  }

  pick(row, mode) {
    this.watchLink(row.workspaceId);
    const sameFolder = [...this.picked.values()].every(r => r.parent === row.parent);
    if (!sameFolder || mode === 'only') this.picked.clear();
    if (mode === 'range' && sameFolder && this.pickAnchor?.parent === row.parent) {
      const files = this.rows.filter(r => r.parent === row.parent && this.pickable(r));
      const start = files.findIndex(
        r => r.id === this.pickAnchor.id && this.pickToken(r) === this.pickToken(this.pickAnchor)
      );
      const end = files.findIndex(r => r.id === row.id);
      this.picked.clear();
      if (start !== -1)
        for (const r of files.slice(Math.min(start, end), Math.max(start, end) + 1))
          this.picked.set(r.id, r);
      else this.pickAnchor = row;
      this.picked.set(row.id, row);
    } else {
      if (mode === 'toggle' && this.picked.has(row.id)) this.picked.delete(row.id);
      else this.picked.set(row.id, row);
      this.pickAnchor = row;
    }
    ++this.previewVersion;
    this.selected = this.value = this.error = this.branchSelection = null;
    this.showPreview = false;
    this.focusKey = row.id;
    this.paintTree();
    this.paintPreview();
    this.focusRow(row.id);
  }

  destination(row, source) {
    // A group whose folder Files can list takes a dropped song (C16).
    if (row?.kind === 'songGroup')
      return row.drop
        ? {
            ...row.drop,
            id: row.id,
            label: row.label,
            destinationSelection: row.drop.meta.destinationSelection
          }
        : null;
    if (!row || !linkedBranch(row)) return null;
    const inner = row.contentsSource;
    const target =
      inner && inner.workspaceId === source?.workspaceId && inner.meta.dirId === source.meta.dirId
        ? inner
        : row;
    const destinationSelection =
      target.meta.destinationSelection ||
      ((!inner || target === inner) && this.sections.get(row.id)?.destinationSelection);
    return destinationSelection ? { ...target, id: row.id, destinationSelection } : null;
  }

  drag(event) {
    const el = event.target.closest('[data-row]');
    const row = el && this.rows[Number(el.dataset.row)];
    if (event.type === 'dragstart') {
      if (!row?.meta?.moveSelection || this.trashing) return;
      this.dragRows = this.picked.has(row.id) ? [...this.picked.values()] : [row];
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-ori-tree-selection', 'move');
      return;
    }
    if (!this.dragRows) return; // never interpret external filenames or paths
    this.tree.querySelector('.wf-drop-target')?.classList.remove('wf-drop-target');
    if (event.type === 'dragend') {
      this.dragRows = null;
      return;
    }
    if (!event.dataTransfer?.types.includes('application/x-ori-tree-selection')) return;
    const dest = this.destination(row, this.dragRows[0]);
    if (!canDrop(this.dragRows, dest)) return;
    if (event.type === 'dragover') {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      el.classList.add('wf-drop-target');
    } else if (event.type === 'drop') {
      event.preventDefault();
      const rows = this.dragRows;
      this.dragRows = null;
      void this.changeItems(rows, true, dest);
    }
  }

  colorRows(rows) {
    if (
      !this.controller ||
      !rows.length ||
      !rows.every(
        r =>
          r.meta?.colorKey &&
          this.rows.some(live => live.id === r.id && live.meta?.colorKey === r.meta.colorKey)
      )
    )
      return;
    chooseFolderColor(rows, this.controller.signal, message => {
      this.host.querySelector('.wf-trash-status').textContent = message;
      this.paintTree();
    });
  }

  contextMenu(event, keyboard = false) {
    const el = event.target.closest('[data-row]');
    const row = el && this.rows[Number(el.dataset.row)];
    if (this.ownNote(row) && !this.trashing) {
      event.preventDefault();
      if (!this.picked.has(row.id)) this.pick(row, 'only');
      const notes = [...this.picked.values()].filter(r => this.ownNote(r));
      const box = el.getBoundingClientRect();
      openRowMenu({
        items: [
          { action: 'copy', label: `Copy ${countNotes(notes.length)}` },
          { action: 'delete', label: `Delete ${countNotes(notes.length)}…`, danger: true }
        ],
        label:
          notes.length === 1
            ? `Actions for ${row.label}`
            : `Actions for ${countNotes(notes.length)}`,
        at: keyboard ? { x: box.left + 16, y: box.bottom } : { x: event.clientX, y: event.clientY },
        findOrigin: () => this.tree?.querySelector(`[data-key="${CSS.escape(row.id)}"]`),
        event,
        onChoose: action => void this.noteAction(action, notes)
      });
      return;
    }
    if ((!trashable(row) && !row?.meta?.colorKey && !this.movableSong(row)) || this.trashing)
      return;
    event.preventDefault();
    const unlinkable =
      row.kind === 'linked' &&
      row.workspaceId === this.root.id &&
      row.meta.dirId !== this.root.anchor?.directory_reference_id &&
      !!this.doors.unlinkFolder;
    const box = el.getBoundingClientRect();
    const picks = trashable(row) || this.movableSong(row);
    if (picks && !this.picked.has(row.id)) this.pick(row, 'only');
    else this.focusRow(row.id);
    const rows = picks ? [...this.picked.values()] : [row];
    openRowMenu({
      items: [
        ...(rows.every(r => r.meta.colorKey) ? [{ action: 'color', label: 'Folder color…' }] : []),
        ...(rows.every(r => r.meta.moveSelection) ? [{ action: 'move', label: 'Move to…' }] : []),
        ...(canSuggest(rows) ? [{ action: 'suggest', label: 'Suggest folders…' }] : []),
        ...(rows.every(trashable)
          ? [{ action: 'trash', label: trashLabel(rows), danger: true }]
          : []),
        ...(unlinkable ? [{ action: 'unlink', label: 'Unlink…' }] : [])
      ],
      label: rows.length === 1 ? `Actions for ${row.label}` : `Actions for ${countItems(rows)}`,
      at: keyboard ? { x: box.left + 16, y: box.bottom } : { x: event.clientX, y: event.clientY },
      findOrigin: () => this.tree?.querySelector(`[data-key="${CSS.escape(row.id)}"]`),
      event,
      onChoose: action =>
        action === 'color'
          ? this.colorRows(rows)
          : action === 'unlink'
            ? void this.unlinkRow(row)
            : action === 'suggest'
              ? this.askWhere(rows, this.suggestTrigger())
              : void this.changeItems(rows, action === 'move')
    });
  }

  keydown(event) {
    const target = event.target.closest('[data-row]');
    // A project action or a song row's action inside a row is a button of its own.
    if (!target || event.target.closest(PROJECT_CONTROLS) || event.target.closest(ROW_ACTION))
      return;
    const i = Number(target.dataset.row),
      row = this.rows[i];
    switch (event.key) {
      case 'ContextMenu':
      case 'F10':
        if (event.key === 'F10' && !event.shiftKey) return;
        this.contextMenu(event, true);
        return;
      case 'Backspace':
      case 'Delete':
        if (this.ownNote(row)) {
          if (!event.repeat)
            void this.noteAction('delete', this.picked.size ? [...this.picked.values()] : [row]);
          break;
        }
        if (!trashable(row) || (this.picked.size && !this.picked.has(row.id))) return;
        if (!event.repeat)
          void this.changeItems(this.picked.size ? [...this.picked.values()] : [row]);
        break;
      case 'ArrowDown':
        this.focusRow(this.rows[i + 1]?.id);
        break;
      case 'ArrowUp':
        this.focusRow(this.rows[i - 1]?.id);
        break;
      case 'Home':
        this.focusRow(this.rows[0].id);
        break;
      case 'End':
        this.focusRow(this.rows.at(-1).id);
        break;
      case 'ArrowRight':
        if (target.getAttribute('aria-expanded') === 'false') this.activate(row);
        else if (this.rows[i + 1]?.parent === row.id) this.focusRow(this.rows[i + 1].id);
        break;
      case 'ArrowLeft':
        if (this.expanded.has(row.id)) this.activate(row);
        else this.focusRow(row.parent);
        break;
      case ' ':
        if (this.pickable(row) && (event.metaKey || event.ctrlKey || event.shiftKey)) {
          this.pick(row, event.shiftKey ? 'range' : 'toggle');
          break;
        }
      // fall through to ordinary activation
      case 'Enter':
        this.focusKey = row.id;
        this.activate(row);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  activate(row) {
    if (row.kind === 'status') return;
    if (row.kind === 'newNote') {
      this.doors.newNote?.(this.tree?.querySelector(`[data-key="${CSS.escape(row.id)}"]`));
      return;
    }
    if (row.kind === 'layoutRetry') {
      void this.readLayout();
      return;
    }
    if (row.kind === 'songsRetry' || row.kind === 'songsMore') {
      void this.loadSongs(row.meta.group, { more: row.kind === 'songsMore' });
      return;
    }
    if (row.kind === 'songsLink') {
      this.linkFolder(this.tree?.querySelector(`[data-key="${CSS.escape(row.id)}"]`));
      return;
    }
    this.saved = null;
    this.picked.clear();
    this.pickAnchor = null;
    // A linked folder is chosen as well as opened: its actions are about the
    // link, and stay while its contents are browsed.
    this.branchSelection = row.kind === 'linked' ? row.id : null;
    if (row.kind === 'linked' && this.selected) {
      ++this.previewVersion;
      this.selected = this.value = this.error = null;
      this.showPreview = false;
    }
    if (linkedBranch(row)) this.watchLink((row.contentsSource || row).workspaceId);
    if (row.kind === 'file' || row.kind === 'note' || row.kind === 'linkedFile') {
      void this.select(row);
      return;
    }
    if (row.song || row.project) void this.select(row);
    else if (isFolder(row) && trashable(row)) {
      this.picked.set(row.id, row);
      this.pickAnchor = row;
      ++this.previewVersion;
      this.selected = this.value = this.error = null;
      this.showPreview = false;
    }
    if (row.kind === 'retry') {
      if (row.parent === this.linkedKey) void this.loadMembers();
      else void this.load(this.rows.find(r => r.id === row.parent));
      return;
    }
    if (this.expanded.has(row.id)) {
      // Never reuse a cached link or its children on a new disclosure.
      if (loadable(row)) {
        const descendants = new Set([row.id]);
        for (const visible of this.rows) {
          if (descendants.has(visible.parent)) descendants.add(visible.id);
        }
        for (const key of descendants) this.sections.delete(key);
      }
      this.expanded.delete(row.id);
      if (this.selected && !this.visibleRows().some(r => r.id === this.selected.id)) {
        ++this.previewVersion;
        this.selected = this.value = this.error = null;
        this.branchSelection = row.id;
        this.paintPreview();
      }
    } else {
      this.expanded.add(row.id);
    }
    this.paintTree();
    this.syncExpanded();
  }

  // View all from Overview should show the list even if the previous visit
  // ended inside a full-screen preview.
  revealContents() {
    if (!this.controller) return;
    this.saved = this.reveal = this.revealFile = null;
    this.expanded.add(this.diskKey);
    this.refreshStored();
    this.focusRow(this.root.id);
    this.scrollRowIntoPage(this.root.id);
  }

  /** Show the linked folders: "More folders" on the map lands here. */
  revealLinkedFolders() {
    // Until the layout is read there is no branch to open; settleReveal comes
    // back here once it is.
    this.reveal = '*';
    if (!this.controller || this.layoutRequest || !this.rows) return;
    this.reveal = null;
    this.expanded.add(this.diskKey);
    this.paintTree();
    this.syncExpanded();
    const branch = this.rows.find(r => r.id === this.diskKey);
    this.branchSelection = branch ? branch.id : null;
    this.focusRow(branch ? branch.id : this.root.id);
    if (branch) this.scrollRowIntoPage(branch.id);
  }

  /** Show this workspace's own notes, open, with focus on their row. */
  revealNotes() {
    this.revealSection('notes');
  }

  /** Show the files Ori keeps for this workspace, open, with focus on their row. */
  revealStoredFiles() {
    this.revealSection('files');
  }

  revealSection(section) {
    this.reveal = `section:${section}`;
    if (!this.controller || this.layoutRequest || !this.rows) return;
    this.reveal = null;
    const key = sectionKey(this.root.id, section);
    this.expanded.add(this.storedKey);
    this.expanded.add(key);
    this.paintTree();
    this.syncExpanded();
    const row = this.rows.find(r => r.id === key);
    this.branchSelection = row ? row.id : null;
    this.focusRow(row ? row.id : this.root.id);
    if (row) this.scrollRowIntoPage(row.id);
  }

  // A door from the Map lands on a row that may be below the fold of the
  // page (focusRow scrolls only the Contents list): bring it into view once
  // the page has settled, so the press visibly did something.
  scrollRowIntoPage(key) {
    const escaped =
      typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(key) : key.replace(/["\\]/g, '\\$&');
    const scroll = () =>
      this.tree?.querySelector?.(`[data-key="${escaped}"]`)?.scrollIntoView?.({ block: 'center' });
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scroll);
    else scroll();
  }

  /** Show one linked folder of this workspace, selected and open. */
  revealLinked(dirId, stamp = '', name = '') {
    this.saved = this.revealFile = null;
    this.expanded.add(this.root.id);
    this.reveal = dirId;
    this.revealName = name;
    this.revealStamp = stamp;
    if (stamp) {
      // Going to a collection member selects the original, never lists inside
      // it or restores a previously selected document.
      for (const key of this.expanded)
        if (key.startsWith(`${this.root.id}/ld/${dirId}/`)) this.expanded.delete(key);
    }
    if (!this.controller) return;
    // Read what is there now: a folder linked a moment ago is not in the tree.
    this.refreshLinks(this.root.id);
  }

  // Called after every read: the row appears when the layout that holds it does.
  settleReveal() {
    this.settleRevealFile();
    if (!this.reveal || !this.rows || this.layoutRequest) return;
    if (this.reveal === '*') {
      this.revealLinkedFolders();
      return;
    }
    if (this.reveal.startsWith?.('section:')) {
      this.revealSection(this.reveal.slice('section:'.length));
      return;
    }
    const key = itemKey(this.root.id, 'linked', this.reveal);
    const row = this.rows.find(r =>
      r.kind === 'linked' ? r.id === key : r.kind === 'linkedFolder' && r.contentsSource?.id === key
    );
    if (!row) {
      const branch = this.rows.find(r => r.id === this.diskKey && !this.expanded.has(r.id));
      const files = this.rows.find(
        r => r.id === sectionKey(this.root.id, 'files') && !this.expanded.has(r.id)
      );
      const next =
        branch ||
        (!this.disk && files) ||
        collapsedLinkParent(this.disk, this.rows, this.expanded, key);
      if (next) {
        this.expanded.add(next.id);
        this.paintTree();
        this.syncExpanded();
      }
      return;
    }
    let target = row;
    if (this.revealStamp) {
      const listing = this.sections.get(row.id);
      if (!listing?.rows && !listing?.error) {
        this.expanded.add(row.id);
        this.paintTree();
        this.syncExpanded();
        return;
      }
      target = this.rows.find(
        r =>
          r.kind === 'linkedFolder' &&
          r.parent === row.id &&
          r.workspaceId === this.root.id &&
          r.meta.dirId === this.reveal &&
          r.meta.folderStamp === this.revealStamp
      );
      this.revealStamp = this.revealName = '';
      if (!target) {
        this.reveal = null;
        this.say('Original folder unavailable. No folder selected.');
        return;
      }
    }
    this.reveal = null;
    this.saved = null;
    this.picked.clear();
    ++this.previewVersion;
    this.selected = this.value = this.error = null;
    this.showPreview = false;
    this.branchSelection = target.id;
    this.expanded.add(row.id);
    this.paintTree();
    this.paintPreview();
    this.focusRow(target.id);
    this.scrollRowIntoPage(target.id);
    this.syncExpanded();
  }

  stopWatchingLink() {
    this.unwatch?.();
    this.unwatch = this.watchedOwner = null;
  }

  // The linked folders' looks changed: their rows and their one action say so.
  repaintLooks() {
    if (!this.controller || !this.rows) return;
    this.paintTree();
    this.paintLinkActions();
  }

  // Share the existing stream for the active owner. A directory update revokes
  // even in-flight listings before the source summary is requested again.
  watchLink(owner) {
    if (this.watchedOwner === owner) return;
    this.stopWatchingLink();
    this.watchedOwner = owner;
    this.unwatch = globalThis.window?.workspaceRealtime?.subscribeToWorkspace(owner, event => {
      const data = event.data?.data || event.data;
      if (event.type === 'workspace.updated' && data?.action?.startsWith('directory_'))
        this.refreshLinks(owner);
    });
  }

  refreshLinks(owner) {
    if (!this.controller) return;
    if (this.split?.root.workspaceId === owner) this.split.relist();
    for (const key of this.sections.keys()) {
      if (
        key === sectionKey(owner, 'files') ||
        key.startsWith(`${owner}/l/`) ||
        key.startsWith(`${owner}/ld/`)
      )
        this.sections.delete(key);
    }
    if (this.selected?.workspaceId === owner && this.selected.meta.dirId) {
      ++this.previewVersion;
      this.selected = this.value = this.error = null;
      this.focusKey = sectionKey(owner, 'files');
      this.paintPreview();
    }
    for (const row of this.rows || [])
      if (row.contentsSource?.workspaceId === owner) this.sections.delete(row.id);
    if (this.layout || this.layoutFailed) void this.readLayout();
    this.paintTree();
    this.syncExpanded();
  }

  // A direct link opens the preview, including on a narrow screen. A
  // background upload only selects the new row in the current layout.
  refreshStored(path = '', { preview = false } = {}) {
    if (!this.controller) return;
    const id = this.root.id;
    for (const branch of [id, this.storedKey, sectionKey(id, 'files')]) this.expanded.add(branch);
    if (path) {
      this.saved = this.reveal = null;
      this.expanded.add(sectionKey(id, 'stored'));
      for (let cut = path.indexOf('/'); cut >= 0; cut = path.indexOf('/', cut + 1))
        this.expanded.add(itemKey(id, 'folder', path.slice(0, cut)));
      this.revealFile = { key: itemKey(id, 'file', path), preview };
    }
    this.refreshLinks(id);
  }

  settleRevealFile() {
    if (!this.revealFile || !this.rows || this.layoutRequest) return;
    const { key, preview } = this.revealFile;
    const row = this.rows.find(r => r.id === key);
    if (!row) return;
    this.revealFile = null;
    this.focusKey = row.id;
    void this.select(row, { restore: !preview });
    if (preview && globalThis.window?.matchMedia('(max-width: 700px)').matches) return;
    this.focusRow(row.id);
    this.scrollRowIntoPage(row.id);
  }

  async load(row) {
    const pending = {};
    this.sections.set(row.id, pending);
    this.paintTree();
    let result;
    try {
      const options = {
        fetchImpl: this.scopedFetch(),
        storedOnly: this.layout?.folders.some(f => f.workspaceId === row.workspaceId) && !!this.disk
      };
      const listing = linkedBranch(row) || songFolder(row);
      if (listing && !this.watchedOwner) this.watchLink((row.contentsSource || row).workspaceId);
      const source = row.contentsSource || row;
      if (
        listing &&
        !source.meta.path &&
        source.workspaceId === this.root.id &&
        source.meta.dirId === this.reveal &&
        this.revealStamp &&
        this.revealName
      ) {
        const read = options.fetchImpl;
        const name = encodeURIComponent(this.revealName),
          stamp = this.revealStamp;
        options.fetchImpl = (url, init) =>
          read(url, {
            ...init,
            headers: { ...init.headers, 'X-Ori-Folder-Name': name, 'X-Ori-Folder-Stamp': stamp }
          });
      }
      if (
        listing &&
        !source.meta.path &&
        this.doors.isDownloads?.(source.workspaceId, source.meta.dirId)
      ) {
        const reading = loadLinkedPage(source, { ...options, asking: true });
        this.doors.downloadsListing?.(source.meta.dirId, reading);
        // Direct browsing can still work when this Mac cannot offer moves.
        result = await reading.catch(() => loadLinkedPage(source, options));
      } else
        result = listing
          ? await loadLinkedPage(source, options)
          : await loadWorkspaceContents(row.workspaceId, row.section, options);
    } catch (error) {
      result = { error };
    }
    if (this.sections.get(row.id) !== pending) return;
    this.sections.set(row.id, result);
    this.paintTree();
    this.syncExpanded();
    this.settleReveal();
  }

  scopedFetch() {
    const { signal } = this.controller;
    return (url, init) => fetch(url, { ...init, signal });
  }

  async select(row, { restore = false } = {}) {
    if (this.ticketMove && !restore) {
      if (['loading', 'review'].includes(this.ticketMove.stage)) {
        this.say('Finish the open review first: Move or Cancel.');
        return;
      }
      this.setTicketMove(null);
    }
    const version = ++this.previewVersion;
    this.selected = row;
    this.picked.clear();
    this.pickAnchor = null;
    if (this.pickable(row)) {
      this.pickAnchor = row;
      this.picked.set(row.id, row);
    }
    this.openResult = null;
    if (row.kind === 'linkedFile') this.watchLink(row.workspaceId);
    this.branchSelection = null;
    if (!restore) {
      this.previewScroll = this.tree?.scrollTop || 0;
      this.showPreview = true;
    }
    this.value = this.error = null;
    this.paintTree();
    this.paintPreview();
    if (!this.split && !restore && globalThis.window?.matchMedia('(max-width: 700px)').matches) {
      this.article.querySelector('h2').focus({ preventScroll: true });
      this.host.scrollIntoView({ behavior: 'instant', block: 'start' });
    }
    try {
      let value;
      if (row.song && this.members.has(row.song)) {
        const { rows } = await loadWorkspaceContents(row.song, 'notes', {
          fetchImpl: this.scopedFetch()
        });
        value = { notes: rows };
      } else if (row.project) value = {};
      else value = await readPreview(row, { fetchImpl: this.scopedFetch() });
      if (version !== this.previewVersion) return;
      this.value = value;
    } catch (error) {
      if (version !== this.previewVersion) return;
      this.error = error;
    }
    this.paintPreview();
  }

  async changeItems(rows, move = false, dropped = null) {
    if (move) return this.moveItems(rows, dropped);
    const controller = this.controller;
    const field = 'trashSelection';
    const live = row =>
      controller === this.controller &&
      trashable(row) &&
      !this.opening.has(row.id) &&
      (row.workspaceId === this.root.id || this.members.has(row.workspaceId)) &&
      !!row.meta[field] &&
      this.rows.some(r => r.id === row.id && r.meta?.[field] === row.meta[field]);
    if (!controller || this.trashing || !rows.length) return;
    const status = this.host.querySelector('.wf-trash-status');
    if (!rows.every(r => live(r) && r.parent === rows[0].parent)) {
      status.textContent = 'Selection unavailable. Select the items again.';
      return;
    }
    this.trashing = true;
    const parent = rows[0].parent;
    let moved = 0;
    try {
      const reviewRows = rows.map(row => this.rows.find(r => r.id === row.id) || row);
      const choice = await reviewItems(reviewRows, controller.signal, null, null);
      if (!choice) return;
      const target = 'Trash';
      this.trashRefreshParent = null;
      for (const row of rows) {
        if (!live(row)) throw new Error('The selection changed. Refresh Files and select again.');
        status.textContent = `Moving ${row.label} to ${target}…`;
        await linkedRequest(
          row,
          isFolder(row) ? 'trash-folder' : 'trash-file',
          row.meta[field],
          this.scopedFetch()
        );
        moved++;
        if (controller !== this.controller) return;
        const state = this.sections.get(row.parent);
        if (state?.rows)
          state.rows = state.rows.filter(
            r => r.id !== row.id || r.meta?.trashSelection !== row.meta.trashSelection
          );
        if (
          this.selected?.id === row.id &&
          this.selected.meta.trashSelection === row.meta.trashSelection
        ) {
          ++this.previewVersion;
          this.selected = this.value = this.error = null;
          this.showPreview = false;
        }
        if (isFolder(row)) {
          for (const key of this.expanded)
            if (key === row.id || key.startsWith(`${row.id}/`)) this.expanded.delete(key);
          for (const key of this.sections.keys())
            if (key === row.id || key.startsWith(`${row.id}/`)) this.sections.delete(key);
          if (
            this.selected?.workspaceId === row.workspaceId &&
            this.selected.meta.dirId === row.meta.dirId &&
            this.selected.meta.path?.startsWith(`${row.meta.path}/`)
          ) {
            ++this.previewVersion;
            this.selected = this.value = this.error = null;
            this.showPreview = false;
          }
        }
        if (this.focusKey === row.id) this.focusKey = parent;
        this.paintTree();
      }
      status.textContent = `${rows.length === 1 ? rows[0].label : countItems(rows)} moved to ${target}.`;
    } catch (err) {
      if (controller === this.controller) {
        this.trashRefreshParent = parent;
        status.textContent = `${moved} of ${rows.length} confirmed moved. Stopped at ${rows[moved]?.label || 'file'}: ${err.message || 'Could not confirm the move.'}`;
        const message = status.textContent;
        const accessCode = err.code;
        const help = trashAccessHelp(accessCode);
        if (help) status.insertAdjacentHTML('beforeend', help);
        // On a narrow screen Contents is hidden while reading one file.
        if (this.selected && this.selected.id === rows[moved]?.id) {
          this.openResult = { message, accessCode, stale: [404, 409].includes(err.status) };
          this.paintPreview();
        }
      }
    } finally {
      this.trashing = false;
      if (controller === this.controller) {
        this.paintTree();
        if (moved && this.focusKey === parent) this.focusRow(parent);
      }
    }
  }

  // --- Moves (home-songs-move) -------------------------------------------
  // One confirmation is one move: every item goes to the server in one
  // request, which checks them all, moves them one at a time, carries any song
  // they hold and keeps the move for its Undo.

  moveBase(row) {
    const place = movePlace(row);
    return `/api/workspaces/${encodeURIComponent(place.workspaceId)}/directories/${encodeURIComponent(place.dirId)}`;
  }

  async postMove(url, body) {
    const response = await this.scopedFetch()(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!response.ok) throw await responseError(response);
    return response.json();
  }

  // What a move's confirmation says, from the server's review of it.
  async describeMove(base, items, choice, newFolder) {
    const review = await this.postMove(`${base}/move-review`, {
      items,
      destination: choice.meta.path,
      destination_selection: choice.destinationSelection,
      ...(newFolder == null ? {} : { new_folder: newFolder })
    });
    if (review.refusal) return { refusal: review.refusal };
    return { lines: this.songLines(review) };
  }

  moveRowsLive(rows, link) {
    return (
      !!this.controller &&
      rows.length > 0 &&
      rows.every(row => {
        const place = movePlace(row);
        return (
          movable(row) &&
          !this.opening.has(row.id) &&
          row.parent === rows[0].parent &&
          place.workspaceId === link.workspaceId &&
          place.dirId === link.dirId &&
          (place.workspaceId === this.root.id || this.members.has(place.workspaceId)) &&
          this.rows.some(r => r.id === row.id && r.meta?.moveSelection === row.meta.moveSelection)
        );
      })
    );
  }

  splitRoots() {
    const roots = this.layout?.folders || this.rows?.filter(r => r.kind === 'linked') || [];
    return roots.filter(
      r => !r.meta.missing && (r.workspaceId === this.root.id || this.members.has(r.workspaceId))
    );
  }

  openSplit(explicit = null, seeds = [], trigger = null) {
    if (!this.controller || this.trashing || this.split) return;
    const roots = this.splitRoots();
    const selected =
      seeds[0] ||
      this.selected ||
      this.picked.values().next().value ||
      this.rows.find(r => r.id === (this.branchSelection || this.focusKey));
    const place = movePlace(selected);
    const current = roots.find(
      r => r.workspaceId === place.workspaceId && r.meta.dirId === place.dirId
    );
    const root = explicit || current || (!seeds.length && roots[0]);
    if (!root || !roots.some(r => r.id === root.id)) {
      this.host.querySelector('.wf-trash-status').textContent =
        'Linked folder unavailable. Refresh Files and select it again.';
      return;
    }
    const path =
      !explicit && current && place.path
        ? !seeds.length && isFolder(selected)
          ? place.path
          : parentOf(place.path)
        : '';
    this.watchLink(root.workspaceId);
    this.split = mountSplitView(
      this,
      root,
      path,
      seeds,
      trigger || this.host.querySelector('[data-split-view]')
    );
  }

  // A report press lists afresh. Keep the actual listing in the Contents tree
  // so Cancel returns to the same live, checked rows as a manual selection.
  async suggestAskingDownloads(dirId, place) {
    const controller = this.controller;
    if (!controller) return;
    const status = this.host.querySelector('.wf-trash-status');
    if (this.split || this.trashing) {
      status.textContent = 'Finish the open Split view first.';
      return;
    }
    try {
      await this.readLayout();
      if (controller !== this.controller) return;
      const root = this.splitRoots().find(
        r => r.workspaceId === this.root.id && r.meta.dirId === dirId
      );
      if (!root) throw new Error();
      const reading = loadLinkedPage(root, { asking: true, fetchImpl: this.scopedFetch() });
      this.doors.downloadsListing?.(dirId, reading);
      const page = await reading;
      if (controller !== this.controller || this.split || this.trashing) return;
      this.sections.set(root.id, page);
      this.expanded.add(this.diskKey);
      this.expanded.add(root.id);
      this.paintTree();
      if (place === null) {
        this.picked.clear();
        this.selected = this.value = this.error = null;
        this.branchSelection = root.id;
        this.paintTree();
        this.paintPreview();
        this.lastMove = page.lastReview?.undo || null;
        this.paintUndoLine();
        if (this.lastMove) this.host.querySelector('[data-undo-move]')?.focus();
        else status.textContent = 'That move can no longer be undone. Refresh Files.';
        return;
      }
      const rows = askingRows(this.rows.filter(r => r.parent === root.id)).slice(0, reviewLimit);
      if (rows.length !== Math.min(askingRows(page.rows).length, reviewLimit)) throw new Error();
      this.picked.clear();
      this.selected = this.value = this.error = null;
      this.branchSelection = root.id;
      for (const row of rows) this.picked.set(row.id, row);
      this.focusKey = rows[0]?.id || root.id;
      this.paintTree();
      this.paintPreview();
      if (rows.length) this.suggestFolders(rows, null, place);
      else status.textContent = 'No loose files in Downloads now.';
    } catch {
      if (controller === this.controller)
        status.textContent = 'Linked folder unavailable. Refresh Files and select it again.';
    }
  }

  // askWhere opens the list under Suggest folders…: beside the files, another
  // linked folder Files could move them into, or Choose a folder…. Nothing is
  // sent until an entry is chosen; choose(dirId) then asks ("" is beside).
  askWhere(
    rows,
    trigger,
    // relisted: Files may have listed the rows again since they were picked
    // (a link was just made); the server proves every selection anyway.
    choose = (dirId, relisted = false) => this.suggestFolders(rows, trigger, dirId, relisted)
  ) {
    if (this.trashing || !canSuggest(rows)) return;
    const place = movePlace(rows[0]);
    const root = this.splitRoots().find(
      r => r.workspaceId === place.workspaceId && r.meta.dirId === place.dirId
    );
    if (!root) return;
    if (!trigger) {
      choose('');
      return;
    }
    const parent = String(place.path || '')
      .split('/')
      .slice(0, -1);
    openSuggestList({
      trigger,
      here: [root.label || 'Downloads', ...parent].join(' › '),
      placesUrl: `${this.moveBase(rows[0])}/suggest-places`,
      fetchImpl: this.scopedFetch(),
      onChoose: entry => choose(entry.dirId),
      // Choose a folder…: the folder dialog, a read-only link, then at once
      // the request for that folder, as if its entry had been pressed.
      onBrowse: list => {
        list.close();
        // A cancelled dialog gives focus back to what had it: the button.
        trigger.focus();
        openChooseFolder({
          workspaceId: place.workspaceId,
          suggestFrom: place.dirId,
          fetchImpl: this.scopedFetch(),
          onChosen: ({ directory }) => {
            choose(directory.id, true);
            this.refreshLinks(place.workspaceId);
          }
        });
      }
    });
  }

  // The visible Suggest folders… button the row menu's entry opens the list
  // under: the list always hangs off a button.
  suggestTrigger() {
    return [...this.host.querySelectorAll('[data-suggest-picked], [data-suggest-linked]')].find(
      b => !b.hidden && b.offsetParent
    );
  }

  suggestFolders(rows, trigger, placeDirId = '', relisted = false) {
    if (
      this.trashing ||
      this.split ||
      !canSuggest(rows) ||
      (!relisted && !this.moveRowsLive(rows, movePlace(rows[0])))
    )
      return;
    const root = this.splitRoots().find(
      r => r.workspaceId === rows[0].workspaceId && r.meta.dirId === rows[0].meta.dirId
    );
    if (!root) return;
    this.watchLink(root.workspaceId);
    this.split = mountFolderProposal(this, root, rows, trigger, null, placeDirId);
  }

  // Rows checked in one pane of the manual Split view: that pane listed them
  // with its own selections, so they are not the Contents tree's rows. The
  // manual view gives way to the proposal pane for the same selection; the
  // server proves every selection again before it asks the lead.
  suggestFromSplit(rows, placeDirId = '') {
    if (this.trashing || !canSuggest(rows)) return false;
    const first = movePlace(rows[0]);
    if (
      !rows.every(r => {
        const place = movePlace(r);
        return (
          place.workspaceId === first.workspaceId &&
          place.dirId === first.dirId &&
          r.parent === rows[0].parent &&
          !this.opening.has(r.id)
        );
      })
    )
      return false;
    const root = this.splitRoots().find(
      r => r.workspaceId === first.workspaceId && r.meta.dirId === first.dirId
    );
    if (!root) return false;
    this.split?.close(false);
    this.watchLink(root.workspaceId);
    this.split = mountFolderProposal(this, root, rows, null, null, placeDirId);
    return true;
  }

  // The chat card's "Review in Files": Split view on a proposal Files asked
  // for before, after a reload or with the pane closed. Nothing is sent. The
  // link's listing may still be loading when Files opens for it.
  reviewProposal(proposal, attempt = 0) {
    if (!proposal || !this.controller) return;
    if (this.split?.proposalId?.() === proposal.id) {
      this.host.querySelector('.wf-proposal h2')?.focus();
      return;
    }
    const status = this.host.querySelector('.wf-trash-status');
    if (this.split || this.trashing) {
      if (status) status.textContent = 'Finish the open Split view first.';
      return;
    }
    const root = this.splitRoots().find(
      r => r.workspaceId === proposal.workspace_id && r.meta.dirId === proposal.dir_id
    );
    if (!root) {
      if (attempt < 20) setTimeout(() => this.reviewProposal(proposal, attempt + 1), 150);
      else if (status)
        status.textContent = 'Linked folder unavailable. Refresh Files and select it again.';
      return;
    }
    const rows = proposal.paths.map(
      (path, i) =>
        this.rows.find(
          r =>
            r.kind === 'linkedFile' &&
            movePlace(r).workspaceId === proposal.workspace_id &&
            movePlace(r).dirId === proposal.dir_id &&
            movePlace(r).path === path
        ) || {
          id: `proposal:${proposal.id}:${i}`,
          kind: 'linkedFile',
          label: proposal.files[i],
          workspaceId: proposal.workspace_id,
          meta: { path, dirId: proposal.dir_id }
        }
    );
    this.watchLink(root.workspaceId);
    this.split = mountFolderProposal(this, root, rows, null, proposal);
  }

  // --- A ticket's own move ------------------------------------------------
  // Opened from the ticket, in the pane beside the tree. The server says what
  // would move and whether it can; this page sends back only the review's name.

  /** Opens the review of a ticket's move: { workspaceId, ticketId, number }. */
  async reviewTicketMove(ticket, { message = '', attempt = 0 } = {}) {
    const controller = this.controller;
    if (!controller || !ticket?.ticketId) return;
    if (this.split || this.trashing) {
      // A move still running ends by itself; an open Split view is the person's.
      if (!this.split && attempt < 20)
        setTimeout(() => {
          if (controller === this.controller)
            void this.reviewTicketMove(ticket, { message, attempt: attempt + 1 });
        }, 150);
      else this.say('Finish the open Split view first.');
      return;
    }
    const state = { ...ticket, stage: 'loading' };
    this.setTicketMove(state, { focus: true });
    try {
      const view = await readTicketMoveReview(ticket, this.scopedFetch());
      if (this.ticketMove !== state) return;
      this.setTicketMove(
        {
          ...state,
          stage: 'review',
          message,
          number: view.ticket?.number || ticket.number,
          view,
          tags: moveTags(view)
        },
        { focus: true }
      );
      this.showMovePlace();
    } catch (error) {
      if (this.ticketMove !== state) return;
      this.setTicketMove({ ...state, stage: 'failed', message: error.message }, { focus: true });
    }
  }

  setTicketMove(state, { focus = false } = {}) {
    this.ticketMove = state;
    this.paintTree();
    this.paintPreview();
    this.paintUndoLine();
    if (!focus) return;
    this.article.querySelector('h2').focus({ preventScroll: true });
    if (globalThis.window?.matchMedia?.('(max-width: 700px)').matches)
      this.host.scrollIntoView({ behavior: 'instant', block: 'start' });
  }

  /** Opens the folder a review is about, so the tagged rows can be seen. */
  showMovePlace() {
    const folder = this.ticketMove?.stage === 'review' && this.ticketMove.view.folder;
    if (!folder) return;
    const opened = row => {
      if (!row || this.expanded.has(row.id)) return;
      this.expanded.add(row.id);
      this.paintTree();
      this.syncExpanded();
    };
    opened(this.rows.find(r => r.id === this.diskKey));
    opened(
      this.rows.find(
        r =>
          r.kind === 'linked' &&
          r.workspaceId === folder.workspace_id &&
          r.meta.dirId === folder.dir_id
      )
    );
  }

  async runTicketMove() {
    const state = this.ticketMove;
    const controller = this.controller;
    if (!controller || state?.stage !== 'review' || this.trashing) return;
    this.trashing = true;
    this.showLearned(null);
    this.say('');
    this.setTicketMove({ ...state, busy: true, message: `Moving ${state.view.total}…` });
    let next;
    let answer;
    let again = '';
    try {
      answer = await this.postMove(ticketMoveURL(state), { review: state.view.review });
      const message = movedText(answer);
      next = answer.moved
        ? { ...state, stage: 'moved', tags: null, message, inReview: !!answer.in_review }
        : { ...state, message };
    } catch (error) {
      if (error.code === 'review_again') again = error.message;
      // The folder turned held while this review was open. Nothing moved: read
      // the review again, which says so and why.
      if (error.code === 'move_held') {
        this.trashing = false;
        if (controller === this.controller)
          await this.reviewTicketMove(state, { message: 'Nothing was moved.' });
        return;
      }
      // Without an answer nobody knows yet. Pressing Move again asks the server,
      // which moves nothing twice.
      next = {
        ...state,
        message: error.status
          ? error.message
          : 'Move not confirmed. Press Move again: Ori moves nothing twice.'
      };
    } finally {
      this.trashing = false;
    }
    if (answer?.move_id)
      this.doors.moveChanged?.(state.view.folder.workspace_id, state.view.folder.dir_id);
    if (answer) this.doors.ticketChanged?.(state.workspaceId);
    if (controller !== this.controller) return;
    if (answer?.undo) this.lastMove = answer.undo;
    if (again) {
      await this.reviewTicketMove(state, { message: again });
      return;
    }
    this.setTicketMove(next, { focus: true });
    if (answer?.moved) this.afterMove(state.view.folder.workspace_id);
  }

  /**
   * Reads a held review again, when the person comes back to the page. A hold
   * comes and goes with the backup check and the evidence, and no event says so.
   */
  async refreshTicketHold() {
    const state = this.ticketMove;
    if (!this.controller || state?.stage !== 'review' || !state.view.hold || state.busy) return;
    if (this.holdReading) return;
    this.holdReading = true;
    try {
      // Only the hold is read: the review shown keeps its name, and no new one
      // is made on the server for each return to the page.
      const hold = await readTicketMoveHold(state, this.scopedFetch());
      if (this.ticketMove !== state) return;
      if (JSON.stringify(hold) === JSON.stringify(state.view.hold)) return;
      this.setTicketMove({ ...state, view: { ...state.view, hold }, message: '' });
    } catch {
      // It stays as shown: the press asks the server again whatever this says.
    } finally {
      this.holdReading = false;
    }
  }

  /**
   * Check protection, for a held move with no check open: Backup & Recovery,
   * through the door the check's own button uses. With nowhere to open, it says
   * why. It changes nothing.
   */
  async openTicketProtection() {
    const state = this.ticketMove;
    if (state?.stage !== 'review' || this.trashing) return;
    const answer = (await this.doors.protectionRoute?.(state.workspaceId)) || {};
    if (answer.route) {
      globalThis.window.location.assign(answer.route);
      return;
    }
    if (this.ticketMove !== state) return;
    this.setTicketMove({
      ...state,
      message: answer.why || 'Ori has no place to open for this folder’s protection right now.'
    });
  }

  /** Back to the ticket this pane is about, unchanged by it. */
  backToTicket(ticket = this.ticketMove || this.lastMove?.ticket) {
    if (!ticket || this.trashing) return;
    this.doors.openTicket?.(
      ticket.workspaceId || ticket.workspace_id,
      ticket.ticketId || ticket.id
    );
  }

  async moveItems(rows, dropped = null) {
    const controller = this.controller;
    if (!controller || this.trashing || !rows.length) return;
    const status = this.host.querySelector('.wf-trash-status');
    const first = movePlace(rows[0]);
    if (!this.moveRowsLive(rows, first)) {
      status.textContent = 'Selection unavailable. Select the items again.';
      return;
    }
    if (!dropped) {
      this.openSplit(null, rows);
      return;
    }
    // Ordinary single-tree drops keep their existing modal review.
    const destinations = this.rows
      .map(r => this.destination(r, rows[0]))
      .filter(d => canDrop(rows, d));
    if (
      !destinations.some(
        d => d.id === dropped.id && d.destinationSelection === dropped.destinationSelection
      )
    )
      return;
    this.trashing = true;
    const base = this.moveBase(rows[0]);
    const items = rows.map(r => ({ path: movePlace(r).path, selection: r.meta.moveSelection }));
    try {
      const reviewRows = rows.map(row => this.rows.find(r => r.id === row.id) || row);
      const destination = await reviewMove(
        reviewRows,
        controller.signal,
        destinations,
        dropped,
        d => this.describeMove(base, items, d, null)
      );
      if (!destination) return;
      if (controller !== this.controller || !this.moveRowsLive(rows, first))
        throw new Error('The selection changed. Refresh Files and select again.');
      if (
        !this.rows.some(
          r =>
            r.id === destination.id &&
            this.destination(r, rows[0])?.destinationSelection === destination.destinationSelection
        )
      )
        throw new Error('The destination changed. Select it again.');
      await this.commitMove(rows, items, destination, null);
    } catch (err) {
      if (controller === this.controller) status.textContent = err.message;
    } finally {
      this.trashing = false;
      if (controller === this.controller) this.paintTree();
    }
  }

  commitMove(rows, items, destination, newFolder) {
    return this.sendMove(rows, 'move-items', {
      items,
      destination: destination.meta.path,
      destination_selection: destination.destinationSelection,
      ...(newFolder == null ? {} : { new_folder: newFolder })
    });
  }

  // The line under a Suggest folders review's result: the tally of how the
  // lead's suggestions fared in this Downloads, and the way to what it
  // learned. The next move or Undo clears it.
  showLearned(learned, proposal) {
    const line = this.host?.querySelector?.('.wf-learned-line');
    if (!line?.replaceChildren) return;
    line.replaceChildren();
    line.hidden = !learned;
    if (!learned) return;
    const doc = line.ownerDocument;
    const text = (tag, words, cls) => {
      const el = doc.createElement(tag);
      el.textContent = words;
      if (cls) el.className = cls;
      return el;
    };
    if (learned.tally?.line) line.append(text('p', learned.tally.line, 'wf-tally'));
    if (learned.tally?.before) line.append(text('p', learned.tally.before, 'wf-tally-before'));
    const open = text('button', 'Learned in Downloads', 'wf-action');
    open.type = 'button';
    open.onclick = () =>
      openLearnedDialog({ workspaceId: proposal.workspace_id, link: proposal.dir_id });
    line.append(open);
    // One row offering a rule this review taught, when it taught one.
    if (learned.offer)
      line.append(
        ruleOfferRow({
          doc,
          workspaceId: proposal.workspace_id,
          offer: learned.offer,
          buttonClass: 'wf-action'
        })
      );
  }

  async sendMove(rows, action, body) {
    const controller = this.controller;
    const first = movePlace(rows[0]);
    const base = this.moveBase(rows[0]);
    const status = this.host.querySelector('.wf-trash-status');
    this.showLearned(null);
    this.trashing = true;
    let answer;
    try {
      status.textContent = `Moving ${countItems(rows)}…`;
      answer = await this.postMove(`${base}/${action}`, {
        request_id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
        ...body
      });
      if (answer.move_id) this.doors.moveChanged?.(first.workspaceId, first.dirId);
      if (controller !== this.controller) return;
      // A clean move says itself in the Undo line; the status line only adds
      // what stayed or could not be matched.
      const clean = answer.undo && answer.message === `${answer.undo.text}.`;
      status.textContent = clean ? '' : answer.message || '';
      if (answer.undo) this.lastMove = answer.undo;
    } catch (err) {
      if (controller === this.controller)
        status.textContent = `Move not confirmed. ${err.message || 'Refresh Files to check the originals.'}`;
    } finally {
      this.trashing = false;
      if (controller === this.controller) {
        if (answer?.moved) {
          const moved = new Set(answer.outcomes.filter(o => o.result === 'moved').map(o => o.path));
          this.afterMove(
            first.workspaceId,
            rows.filter(r => moved.has(movePlace(r).path))
          );
        } else if (this.split) this.refreshLinks(first.workspaceId);
        // A completed Downloads review that moved nothing can replace this
        // link's Undo record. Read the current line, never offer a stale Undo.
        else if (answer?.move_id && action.startsWith('folder-proposals/')) void this.readLayout();
        else this.paintTree();
        this.paintUndoLine();
      }
    }
    return answer;
  }

  // After a move or its Undo every listing in the linked folder and every
  // song level is read again: tokens name the places they were listed at.
  afterMove(owner, rows = []) {
    if (!this.controller) return;
    for (const row of rows) {
      for (const key of this.expanded)
        if (key === row.id || key.startsWith(`${row.id}/`)) this.expanded.delete(key);
      if (this.focusKey === row.id) this.focusKey = row.parent || this.root.id;
    }
    if (this.selected && rows.some(row => row.id === this.selected.id)) {
      ++this.previewVersion;
      this.selected = this.value = this.error = null;
      this.showPreview = false;
    }
    this.picked.clear();
    for (const key of [...this.sections.keys()])
      if (key.includes('/l/') || key.includes('/ld/') || key.includes('/s/'))
        this.sections.delete(key);
    this.refreshLinks(owner);
  }

  // The one line after a move: "Moved N items to <folder> · Undo". It is the
  // server's record, so it is still there after a reload (C5, C7).
  paintUndoLine() {
    const line = this.host?.querySelector?.('.wf-undo-line');
    if (!line) return;
    const move = this.layout?.local ? this.lastMove : null;
    line.hidden = !move;
    if (!move) return;
    // A move into a folder that was unlinked since says why instead of Undo.
    line.querySelector('.wf-undo-text').textContent = move.blocked
      ? `${move.text}. ${move.blocked}`
      : `${move.text} · `;
    const undo = line.querySelector('[data-undo-move]');
    undo.hidden = !!move.blocked;
    undo.disabled = !!this.trashing;
    // A move that came from a ticket leads back to it, after a reload too. The
    // pane beside the tree has the same button while it is open.
    const back = line.querySelector('[data-ticket-back]');
    if (!back) return;
    back.hidden = !move.ticket || !!this.ticketMove || !this.doors.openTicket;
    back.disabled = !!this.trashing;
    back.textContent = `Back to ticket ${move.ticket?.number || ''}`;
  }

  async undoMove() {
    const move = this.lastMove;
    const controller = this.controller;
    if (!controller || !move || this.trashing) return;
    this.trashing = true;
    this.showLearned(null);
    this.paintUndoLine();
    const status = this.host.querySelector('.wf-trash-status');
    status.textContent = 'Putting the items back…';
    let done = false;
    let undone = null;
    try {
      const answer = await this.postMove(
        `/api/workspaces/${encodeURIComponent(move.workspace_id)}/directories/${encodeURIComponent(move.dir_id)}/undo-move`,
        { move_id: move.move_id }
      );
      this.doors.moveChanged?.(move.workspace_id, move.dir_id);
      if (controller !== this.controller) return;
      status.textContent = answer.message || '';
      done = true;
      if (move.ticket) {
        this.doors.ticketChanged?.(move.ticket.workspace_id);
        undone = {
          workspaceId: move.ticket.workspace_id,
          ticketId: move.ticket.id,
          number: move.ticket.number,
          stage: 'back',
          back: answer.back,
          message: answer.message || ''
        };
      }
    } catch (err) {
      if (controller === this.controller)
        status.textContent = err.message || 'Could not undo the move.';
      done = err.status === 409 && /no longer/.test(err.message || '');
    } finally {
      this.trashing = false;
      if (controller === this.controller) {
        if (done) this.lastMove = null;
        this.paintUndoLine();
        // The pane says it, with the way back to the ticket, so the line does not.
        if (undone && !this.split) {
          status.textContent = '';
          this.setTicketMove(undone, { focus: true });
        }
        this.afterMove(move.workspace_id);
        if (!this.split && !undone) this.focusRow(this.focusKey);
      }
    }
  }

  async openSelected() {
    const row = this.selected;
    const version = this.previewVersion;
    const selection = row?.meta?.selection;
    if (
      !this.controller ||
      row?.kind !== 'linkedFile' ||
      !selection ||
      this.opening.has(row.id) ||
      this.openResult?.stale ||
      (row.workspaceId !== this.root.id && !this.members.has(row.workspaceId)) ||
      this.trashing ||
      !this.rows.some(current => current.id === row.id && current.meta?.selection === selection)
    )
      return;
    this.opening.add(row.id);
    this.openResult = null;
    this.paintPreview();
    let result;
    try {
      result = await openLinkedOriginal(row, this.scopedFetch());
    } catch (err) {
      result = {
        message: err.message || 'File action failed.',
        stale: [404, 409].includes(err.status)
      };
    } finally {
      this.opening.delete(row.id);
    }
    if (version === this.previewVersion) this.openResult = result;
    if (this.controller && this.selected?.id === row.id) this.paintPreview();
  }

  // The pane while a ticket's move is open in it; false when it is not.
  paintTicketMove() {
    const state = this.ticketMove;
    this.host.classList.toggle('wf-ticket-moving', !!state);
    const kicker = this.article.querySelector('.wf-kicker');
    if (kicker)
      kicker.textContent =
        state && !['moved', 'back'].includes(state.stage)
          ? `From ticket ${state.number || ''}`
          : 'Preview';
    if (!state) {
      this.ticketMoveShown = '';
      return false;
    }
    this.host.classList.add('wf-reading');
    this.article.querySelector('.wf-crumb').textContent = state.view?.folder?.name || '';
    // The Base's own words can arrive after the review. A repaint that changes
    // nothing leaves the pane alone, and one that does keeps focus on its button.
    const lines = state.view ? this.songLines(state.view.songs) : [];
    const html = ticketMoveHTML({ ...state, lines });
    const body = this.article.querySelector('.wf-body');
    if (body.innerHTML && this.ticketMoveShown === html) return true;
    this.ticketMoveShown = html;
    const held = [
      'data-ticket-move',
      'data-ticket-cancel',
      'data-ticket-back',
      'data-ticket-open-check',
      'data-ticket-protection'
    ].find(name => globalThis.document?.activeElement?.hasAttribute?.(name));
    this.article.querySelector('h2').textContent = ticketMoveTitle(state);
    body.innerHTML = html;
    // A link that changed kind hands focus to the one in its place. A hold that
    // went takes its link with it: focus goes to Move, now on.
    if (held)
      (
        body.querySelector(`[${held}]:not(:disabled)`) ||
        body.querySelector('[data-ticket-open-check], [data-ticket-protection]') ||
        body.querySelector('[data-ticket-move]')
      )?.focus({ preventScroll: true });
    return true;
  }

  // What the server's songs review says, in the Home's own words.
  songLines(review) {
    const words = this.marks?.words || {};
    return moveLines(review, {
      noun: (typeof words.noun === 'string' && words.noun.trim().toLowerCase()) || 'project',
      nouns: songsHeading(this.marks).toLowerCase(),
      app: this.marks?.project_app?.name || ''
    });
  }

  paintPreview() {
    if (this.paintTicketMove()) {
      attachTagPreview(this.article, null);
      return;
    }
    const row = this.selected;
    this.host.classList.toggle('wf-reading', !!row && !!this.showPreview);
    const owner =
      row?.workspaceId === this.root.id ? this.root.name : this.members.get(row?.workspaceId)?.name;
    this.article.querySelector('.wf-crumb').textContent = !row
      ? ''
      : row.kind === 'song'
        ? `${songsHeading(this.marks)} / ${row.label}`
        : [
            owner,
            row.kind === 'note' ? 'Notes' : 'Files',
            row.meta.dirName,
            row.meta.path || row.label
          ]
            .filter(Boolean)
            .join(' / ');
    const title =
      row?.kind === 'file' && this.doors.storedFileTitle?.(row.workspaceId, row.meta.path);
    this.article.querySelector('h2').textContent =
      title ||
      row?.label ||
      (this.picked.size ? `${this.picked.size} selected` : 'Select a file or note');
    this.article.querySelector('.wf-body').innerHTML = !row
      ? this.picked.size
        ? '<p>Right-click a selected file for actions.</p>'
        : '<p>Open a section in Contents to start reading.</p>'
      : this.error
        ? `<p>${esc(this.error.message)}</p><button type="button" data-retry-preview>Retry preview</button>`
        : this.value
          ? previewHTML(this.value, row.label)
          : '<p role="status">Loading preview…</p>';
    if (this.ownNote(row) && !this.error) {
      const busy = this.noteBusy ? ' disabled' : '';
      this.article
        .querySelector('.wf-body')
        .insertAdjacentHTML(
          'afterbegin',
          `<div class="wf-actions" role="group" aria-label="Note"><button type="button" class="wf-action" data-note-edit${busy}>Edit</button><button type="button" class="wf-action" data-note-copy${busy}>Copy</button><button type="button" class="wf-action" data-note-delete${busy}>Delete…</button></div>`
        );
    }
    if (row?.kind === 'file' && this.layout?.local)
      this.article
        .querySelector('.wf-body')
        .insertAdjacentHTML(
          'beforeend',
          '<button type="button" class="wf-action" data-reveal-owned>Reveal in Finder</button>'
        );
    if (row?.song || row?.project) {
      const body = this.article.querySelector('.wf-body');
      if (row.song) {
        const member = this.members.get(row.song);
        const notes = this.value?.notes;
        const open = member?.folder_slug
          ? ` · <a href="${esc(workspacePageURL(member.folder_slug))}" data-files-member="${esc(row.song)}">Open workspace</a>`
          : '';
        // In a declared tree the panel also opens the song in its app; it
        // never repeats the row's numbers or save date (R26).
        const appAction = treeColumns(this.marks) ? songAction(row, this.marks) : null;
        const openApp =
          appAction?.kind === 'open'
            ? `<div class="wf-actions"><button type="button" class="wf-action" data-panel-open-app${appAction.disabled ? ' disabled' : ''}>${esc(appAction.label)}</button></div>`
            : '';
        // A song row is in the songs section already; its panel names why it
        // is away, if it is (A10 to A12).
        const link = member?.folder_slug
          ? `<a href="${esc(workspacePageURL(member.folder_slug))}" data-files-member="${esc(row.song)}">Open workspace</a>`
          : '';
        const lead =
          row.kind === 'song'
            ? `<p>${[esc(songAway(row)?.line || ''), link].filter(Boolean).join(' ')}</p>`
            : `<p>Song on the map${open}</p>`;
        body.innerHTML = member
          ? `${lead}${openApp}<h3>Notes</h3>${this.error ? '<p>Notes unavailable.</p><button type="button" data-retry-preview>Retry</button>' : !notes ? '<p>Loading notes…</p>' : notes.length ? `<ul>${notes.map(n => `<li>${esc(n.label)}</li>`).join('')}</ul>` : '<p>No notes yet</p>'}`
          : '';
      } else {
        const away = songAway(row);
        body.innerHTML = away
          ? `<p>${esc(away.line)}</p>`
          : `<p>Project not set up</p>${this.marks?.can_set_up ? '<button type="button" class="wf-action" data-files-setup>Set up this project</button>' : ''}`;
      }
    }
    if (
      (row?.kind === 'linkedFile' || row?.song || row?.project) &&
      (row.meta.selection || row.meta.trashSelection || row.meta.moveSelection)
    ) {
      const pending = this.opening.has(row.id);
      const stale = this.openResult?.stale || [404, 409].includes(this.error?.status);
      const disabled = pending || stale ? 'disabled' : '';
      this.article
        .querySelector('.wf-body')
        .insertAdjacentHTML(
          'afterbegin',
          `<div class="wf-actions">${row.meta.moveSelection ? `<button type="button" class="wf-action" data-move-linked ${disabled}>Move to…</button>` : ''}${canSuggest([row]) ? `<button type="button" class="wf-action" data-suggest-linked ${disabled} title="Ask your agent using only selected filenames, types and available folder names, with earlier decisions and rules from this folder">Suggest folders…</button>` : ''}${row.meta.selection ? `<button type="button" class="wf-action" data-open-linked ${disabled}>${esc(row.meta.openLabel || 'Open in default app')}</button>` : ''}${row.meta.trashSelection ? `<button type="button" class="wf-action" data-trash-linked ${disabled}>Move to Trash…</button>` : ''}${stale ? '<button type="button" class="wf-action" data-refresh-links>Refresh Files</button>' : ''}</div><p role="status">${esc(pending ? 'Working…' : this.openResult?.message || '')}</p>${pending ? '' : trashAccessHelp(this.openResult?.accessCode)}`
        );
    }
    attachTagPreview(
      this.article,
      this.error || !this.value || this.openResult?.stale ? null : row
    );
  }
}
