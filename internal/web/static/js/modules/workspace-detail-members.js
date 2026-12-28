/**
 * Workspace Members Panel (groups only)
 *
 * Ported from the retired group-detail page: when the workspace loaded on
 * /workspaces/{id} is a group, this module shows the Members bento panel
 * (member list with open/add/create/remove/reorder) plus lazy roll-ups of the
 * direct members' open tasks, notes, and files. It also decorates the page
 * header with the group badge, color swatch (click to change color), and
 * member count. For concrete workspaces everything stays hidden.
 *
 * Roll-ups are lazy: the per-member requests fire only on the first expansion
 * of the panel, never during initial page load.
 *
 * @module workspace-detail-members
 */

import { openLibrarySheet } from './map-library-sheet.js';
import { renderRoster, rosterURL, rosterView } from './home-song-roster.js';
import { nodeAgentNames, rowAgentsLine } from './linked-agents.js';
import { hasMusicFolderContext, readWorkspaceSourceFolders } from './workspace-source-folders.js';

// --- Pure helpers (exported for unit testing) ----------------------------------

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeWorkspaceKind(kind) {
  return String(kind || '')
    .trim()
    .toLowerCase() === 'group'
    ? 'group'
    : 'workspace';
}

export function isGroupNode(node) {
  return !!node && normalizeWorkspaceKind(node.kind) === 'group';
}

// Depth-first search for a node by id across a nested workspace tree.
export function findWorkspaceNode(nodes, id) {
  if (!id) return null;
  const stack = Array.isArray(nodes) ? [...nodes] : [];
  while (stack.length > 0) {
    const node = stack.shift();
    if (!node) continue;
    if (node.id === id) return node;
    if (Array.isArray(node.children) && node.children.length > 0) {
      stack.unshift(...node.children);
    }
  }
  return null;
}

export async function readWorkspaceTree({ signal } = {}) {
  const res = await fetch('/api/workspaces?tree=true', { signal });
  if (!res.ok) throw new Error(`tree fetch failed: ${res.status}`);
  const data = await res.json();
  return data.workspaces || data.folders || [];
}

export function directMembers(group) {
  return group && Array.isArray(group.children) ? group.children : [];
}

export function flattenTree(nodes) {
  const out = [];
  const walk = list =>
    (list || []).forEach(node => {
      if (!node || !node.id) return;
      out.push(node);
      walk(node.children);
    });
  walk(nodes);
  return out;
}

export function collectDescendantIds(node) {
  const ids = new Set();
  const walk = n =>
    (n && Array.isArray(n.children) ? n.children : []).forEach(child => {
      if (!child || !child.id) return;
      ids.add(child.id);
      walk(child);
    });
  walk(node);
  return ids;
}

// Workspaces/groups eligible to be added to `group`: everything except the
// group itself, its descendants (which already include current direct members).
// Move-ineligible linked workspaces are rejected server-side and surfaced then.
export function eligibleAddTargets(tree, group) {
  if (!group || !group.id) return [];
  const excluded = collectDescendantIds(group);
  excluded.add(group.id);
  return flattenTree(tree).filter(node => !excluded.has(node.id));
}

export function formatMemberCount(count) {
  return `${count} member${count === 1 ? '' : 's'}`;
}

// Color choices for group color editing ('' = no color).
export const GROUP_COLOR_PRESETS = [
  '',
  '#ef4444',
  '#f59e0b',
  '#10b981',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#6b7280'
];

// Decide which save calls a metadata edit needs: the name uses the rename
// endpoint, description/color use PATCH. Returns flags so callers only hit
// changed paths.
export function metadataChanges(group, next) {
  const cur = group || {};
  return {
    nameChanged: String(next.name ?? '') !== String(cur.name ?? ''),
    metaChanged:
      String(next.description ?? '') !== String(cur.description ?? '') ||
      String(next.color ?? '') !== String(cur.color ?? '')
  };
}

// --- Task roll-up helpers ------------------------------------------------------

export const OPEN_TASK_STATUSES = new Set([
  'pending',
  'assigned',
  'in_progress',
  'waiting_for_choice'
]);

export function normalizeStatus(status) {
  return String(status || '')
    .trim()
    .toLowerCase();
}

export function isOpenTask(task) {
  return OPEN_TASK_STATUSES.has(normalizeStatus(task && task.status));
}

export function isScheduledTask(task) {
  return !!(task && task.schedule);
}

// Earliest created_at (ms) a task may have to pass a date-range filter; null = any.
export function taskCreatedCutoff(range, now = Date.now()) {
  if (range === 'today') {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  if (range === '7d') return now - 7 * 24 * 60 * 60 * 1000;
  if (range === '30d') return now - 30 * 24 * 60 * 60 * 1000;
  return null;
}

// filters: { status: 'default'|'all'|<status>, member: 'all'|<id>, dateRange: 'any'|'today'|'7d'|'30d' }.
// The default status view is the open + scheduled roll-up.
export function taskMatchesFilters(task, filters = {}, now = Date.now()) {
  if (!task) return false;
  const status = filters.status || 'default';
  if (status === 'default') {
    if (!isOpenTask(task) && !isScheduledTask(task)) return false;
  } else if (status !== 'all' && normalizeStatus(task.status) !== status) {
    return false;
  }

  if (
    filters.member &&
    filters.member !== 'all' &&
    (task.__workspaceId || task.workspace_id) !== filters.member
  ) {
    return false;
  }

  const cutoff = taskCreatedCutoff(filters.dateRange || 'any', now);
  if (cutoff !== null) {
    const created = Date.parse(task.created_at);
    if (Number.isNaN(created) || created < cutoff) return false;
  }
  return true;
}

// Sort the roll-up newest-first by created_at.
export function sortTasksForRollup(tasks) {
  return [...(tasks || [])].sort(
    (a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0)
  );
}

// --- Notes/files helpers -------------------------------------------------------

// A workspace attachment counts as a "file" when it carries file metadata.
export function isFileAttachment(attachment) {
  const meta = attachment && attachment.file_meta;
  return !!(meta && (meta.name || meta.url));
}

export function extractFileItems(attachments) {
  return (attachments || []).filter(isFileAttachment).map(attachment => ({
    id: attachment.id,
    title: attachment.title || attachment.file_meta.name || 'File',
    url: attachment.file_meta.url || ''
  }));
}

// --- Panel controller -----------------------------------------------------------

/**
 * The member list's empty block (folder-to-map-handoff FR-7). A Home whose
 * library has projects to set up says how many and offers the setup sheet;
 * anything else keeps the plain copy. `library` is { shelf, toSetUp } or null.
 * Pure.
 */
export function membersEmptyHTML(library, quiet = null) {
  if (quiet) {
    return '<div class="group-detail-empty">No workspaces yet. Start one when a project needs its own goal, files and tickets.</div>';
  }
  const toSetUp = library && Number.isInteger(library.toSetUp) ? library.toSetUp : 0;
  if (toSetUp < 1) {
    return '<div class="group-detail-empty">No members yet. Add an existing workspace or create a new one.</div>';
  }
  const shelf =
    Number.isInteger(library.shelf) && library.shelf >= toSetUp ? library.shelf : toSetUp;
  return (
    '<div class="group-detail-empty group-detail-empty-library">' +
    `<span>${shelf} ${shelf === 1 ? 'project' : 'projects'} on the shelf · <b>${toSetUp}</b> to set up</span>` +
    '<button type="button" class="modern-btn modern-btn-secondary" data-members-setup-projects>Set up projects…</button>' +
    '</div>'
  );
}

/**
 * For a Base whose Overview asks which songs the owner works on, its own
 * nouns ({ one, many }, lower case), so its set-up button and song list speak
 * of songs and the Map; null for any other Home. Pure.
 */
export function quietLibrary(summary) {
  if (summary?.overview !== true) return null;
  const words = summary.words && typeof summary.words === 'object' ? summary.words : {};
  const one = String(words.noun || '').trim() || 'Song';
  const many = String(words.noun_plural || '').trim() || one + 's';
  return { one: one.toLowerCase(), many: many.toLowerCase() };
}

/**
 * The { shelf, toSetUp } a library summary implies, or null. A Base whose
 * Overview asks which songs the owner works on counts none
 * (music-base-active-songs). Pure.
 */
export function libraryEmptyStateFromSummary(summary) {
  if (summary?.overview === true) return null;
  const digest = summary && summary.digest;
  if (!digest || digest.setup_note) return null;
  const toSetUp = Number(digest.activatable);
  if (!Number.isInteger(toSetUp) || toSetUp < 1) return null;
  const shelf = Number(digest.projects);
  return { shelf: Number.isInteger(shelf) && shelf >= toSetUp ? shelf : toSetUp, toSetUp };
}

export class WorkspaceMembersPanel {
  constructor(workspaceId) {
    this.workspaceId = workspaceId;
    this._destroyed = false;
    this._readController = new AbortController();
    this._reloadGeneration = 0;
    this._syncGeneration = 0;
    this.group = null; // tree node for this workspace (groups only)
    this.tree = [];
    this.els = {};
    this.active = false;
    this.rollupsLoaded = false;
    this.rollupObserver = null;
    this.allTasks = [];
    this.taskLoadFailures = 0;
    this.taskFilters = { status: 'default', member: 'all', dateRange: 'any' };
    this.colorPopoverOpen = false;
    this.library = null; // { shelf, toSetUp } for a managed Home with projects waiting
    this.libraryQuiet = null; // { one, many } for a Base whose Overview asks (quietLibrary)
    this.songRosterRows = null; // connected songs of a managed Home, server order
    this.songRosterWords = null; // the roster response's words (neutral when absent)
    this.songRosterExpanded = false;
  }

  // A managed Home's library summary, read with the tree (folder-to-map-handoff
  // FR-7, FR-9). Never polls; anything unreadable is null and the plain copy.
  async loadLibrary(signal) {
    // A read that fails or another Base never keeps the last Base's words.
    this.libraryQuiet = null;
    if (this.group?.group_template?.kind !== 'managed_home') return null;
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(this.workspaceId)}/assistant-program/library/summary`,
        { headers: { Accept: 'application/json' }, cache: 'no-store', signal }
      );
      if (!res.ok) return null;
      const summary = await res.json();
      this.libraryQuiet = quietLibrary(summary);
      return libraryEmptyStateFromSummary(summary);
    } catch (_) {
      return null;
    }
  }

  // "Songs and assistants" (song-card PRD FR15–FR20): a managed Home's
  // connected songs with keeper, last session and open work, read with the
  // tree. Never polls; an unreadable roster leaves the section hidden.
  async loadSongRoster(signal, isCurrent = () => true) {
    if (this.group?.group_template?.kind !== 'managed_home') {
      this.songRosterRows = null;
      this.renderSongRoster();
      return;
    }
    let rows = null;
    let words = null;
    try {
      const res = await fetch(rosterURL(this.workspaceId), {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal
      });
      if (res.ok) {
        const body = await res.json();
        rows = Array.isArray(body?.rows) ? body.rows : [];
        words = body?.words || null;
      }
    } catch (_) {
      rows = null;
    }
    if (!isCurrent()) return;
    this.songRosterRows = rows;
    this.songRosterWords = words;
    this.renderSongRoster();
    this.onSongRosterRead?.();
  }

  renderSongRoster() {
    const mount = this.els.songRoster;
    if (!mount) return;
    if (!Array.isArray(this.songRosterRows)) {
      renderRoster(mount, null);
      return;
    }
    const slug = String(this.group?.folder_slug || '').trim();
    const sheet = slug
      ? { href: `/workspaces/${encodeURIComponent(slug)}/assistant#projectLibraryProposals` }
      : null;
    // A refresh replaces the rows; keep the keyboard on the song it was on.
    const active = globalThis.document?.activeElement;
    const focusedHref =
      active && mount.contains?.(active) ? active.getAttribute?.('href') || '' : '';
    renderRoster(
      mount,
      rosterView(this.songRosterRows, {
        expanded: this.songRosterExpanded,
        sheet,
        words: this.songRosterWords,
        quiet: this.libraryQuiet
      }),
      {
        onShowAll: event => {
          event?.stopPropagation?.();
          this.songRosterExpanded = true;
          this.renderSongRoster();
          // Keep the keyboard where the button was: on the first newly shown song.
          mount.querySelectorAll?.('.song-roster-song')?.[10]?.focus?.();
        },
        onOpenSheet: event => {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          this.openLibrarySheet(event?.currentTarget || null);
        }
      }
    );
    if (focusedHref) {
      const again = Array.from(mount.querySelectorAll?.('a[href]') || []).find(
        link => link.getAttribute('href') === focusedHref
      );
      again?.focus?.({ preventScroll: true });
    }
  }

  openLibrarySheet(trigger) {
    const slug = String(this.group?.folder_slug || '').trim();
    openLibrarySheet({
      homeID: this.workspaceId,
      homeName: String(this.group?.name || '').trim() || 'this Base',
      anchor: trigger || null,
      beside: trigger || null,
      shelfRoute: slug
        ? `/workspaces/${encodeURIComponent(slug)}/assistant#projectLibraryProposals`
        : '',
      // A Base whose Overview asks: the list with nothing ticked, so only the
      // songs the owner picks go on the Map (music-base-active-songs).
      ...(this.libraryQuiet ? { quiet: true, choose: true, noun: { ...this.libraryQuiet } } : {}),
      // The new workspaces become rows; the count goes when nothing is left.
      onDone: () => void this.reload()
    });
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    this._readController.abort();
    this.rollupObserver?.disconnect();
    this.rollupObserver = null;
  }

  cacheElements() {
    this.els = {
      bento: document.querySelector('.workspace-detail-bento'),
      panel: document.getElementById('workspace-detail-members-panel'),
      list: document.getElementById('workspace-detail-members-list'),
      error: document.getElementById('workspace-detail-members-error'),
      addBtn: document.getElementById('workspace-detail-add-member-btn'),
      setupBtn: document.getElementById('workspace-detail-setup-projects-btn'),
      createBtn: document.getElementById('workspace-detail-create-member-btn'),
      picker: document.getElementById('workspace-detail-member-picker'),
      rollups: document.getElementById('workspace-detail-members-rollups'),
      songRoster: document.getElementById('workspace-detail-song-roster'),
      // Header identity
      badge: document.getElementById('workspace-group-badge'),
      swatch: document.getElementById('workspace-group-color'),
      memberStat: document.getElementById('workspace-member-stat'),
      memberCount: document.getElementById('workspace-member-count')
    };
  }

  /**
   * Called by the page after the workspace loads. Activates the panel and
   * group header identity when the workspace is a group; hides them otherwise.
   */
  async syncWorkspace(workspace, options = {}) {
    if (this._destroyed) return false;
    const generation = ++this._syncGeneration;
    const isCurrent = () =>
      !this._destroyed &&
      generation === this._syncGeneration &&
      (!options.isCurrent || options.isCurrent());
    if (!isCurrent()) return false;
    this.cacheElements();
    if (!isGroupNode(workspace)) {
      this._reloadGeneration++;
      this.deactivate();
      return false;
    }

    this.bindControlsOnce();
    await this.reload({ ...options, isCurrent });
    if (!isCurrent()) return false;
    if (!this.group) {
      // Tree did not confirm the group (e.g. trashed); keep everything hidden.
      this.deactivate();
      return false;
    }

    this.activate();
    return true;
  }

  activate() {
    if (this._destroyed) return;
    this.active = true;
    if (this.els.panel) this.els.panel.hidden = false;
    if (this.els.bento) this.els.bento.classList.add('has-members-panel');
    if (this.els.badge) this.els.badge.hidden = false;
    if (this.els.memberStat) this.els.memberStat.hidden = false;
    this.applyHeaderIdentity();
    this.armLazyRollups();
  }

  deactivate() {
    this.active = false;
    if (this.els.panel) this.els.panel.hidden = true;
    if (this.els.bento) this.els.bento.classList.remove('has-members-panel');
    if (this.els.badge) this.els.badge.hidden = true;
    if (this.els.memberStat) this.els.memberStat.hidden = true;
    if (this.els.swatch) this.els.swatch.hidden = true;
  }

  // Reload the workspace tree and re-render the member list (+ rollups when
  // they were already loaded).
  async reload(options = {}) {
    if (this._destroyed) return;
    const generation = ++this._reloadGeneration;
    const signal = options.signal || this._readController.signal;
    const isCurrent = () =>
      !this._destroyed &&
      generation === this._reloadGeneration &&
      !signal.aborted &&
      (!options.isCurrent || options.isCurrent());
    if (!isCurrent()) return;
    this.sourceFolders = null;
    this.sourceFoldersRead = null;
    this.onSourceFoldersChanged?.();
    this.paintSourceFolders();
    try {
      const tree = await readWorkspaceTree({ signal });
      if (!isCurrent()) return;
      this.readFailed = false;
      this.tree = tree;
      this.group = findWorkspaceNode(this.tree, this.workspaceId);
      this.onMembershipRead?.(isGroupNode(this.group) ? this.group : null);
      if (!isGroupNode(this.group)) {
        this.group = null;
        return;
      }
      // Read for a Home with members too: whether its Overview asks decides
      // how its set-up button and song list speak (music-base-active-songs).
      const library = await this.loadLibrary(signal);
      if (!isCurrent()) return;
      this.library = directMembers(this.group).length ? null : library;
      this.renderMembers();
      if (hasMusicFolderContext(this.tree, this.workspaceId)) {
        this.sourceFoldersRead = this.loadSourceFolders(signal, isCurrent);
      }
      void this.loadSongRoster(signal, isCurrent);
      this.applyHeaderIdentity();
      if (this.rollupsLoaded) {
        void this.loadRollups();
      }
    } catch (err) {
      if (!isCurrent()) return;
      console.error('Failed to load group members:', err);
      this.readFailed = true;
      this.onMembershipRead?.(null);
      if (this.interestBase) {
        this.group = null;
        this.els.list?.replaceChildren();
        const count = this.els.list
          ?.closest('.ws-cmd-linked-workspaces')
          ?.querySelector('[data-members-count]');
        if (count) count.textContent = '';
      }
      this.showError(
        this.interestBase
          ? 'Projects are unavailable. Reload to try again.'
          : 'Failed to load members.'
      );
    }
  }

  async loadSourceFolders(signal, isCurrent) {
    const labels = await readWorkspaceSourceFolders(this.workspaceId, { signal }).catch(() => null);
    if (!isCurrent()) return null;
    this.sourceFolders = labels;
    this.onSourceFoldersChanged?.();
    this.paintSourceFolders();
    return labels;
  }

  paintSourceFolders() {
    this.els.list?.querySelectorAll('[data-member-folder]').forEach(line => {
      const button = line.parentElement;
      const section = this.sourceFolders?.get(button.dataset.memberId);
      const label = section?.label;
      const badge = line.querySelector('.music-source-tag');
      badge.textContent = label || '';
      if (label) badge.style.setProperty('--folder-hue', section.hue);
      else badge.style.removeProperty('--folder-hue');
      line.hidden = !label;
      if (label) button.setAttribute('aria-describedby', line.id);
      else button.removeAttribute('aria-describedby');
    });
  }

  applyHeaderIdentity() {
    if (this.els.setupBtn) {
      this.els.setupBtn.hidden = this.group?.group_template?.kind !== 'managed_home';
      // The same sheet; on a quiet Base it adds songs to the Map.
      const quiet = this.libraryQuiet;
      this.els.setupBtn.textContent = quiet ? `Add ${quiet.one}…` : 'Set up projects…';
      this.els.setupBtn.title = quiet
        ? `Add ${quiet.many} to the Map`
        : "Set up this Base's projects, or add its shared assistant to projects already on the map";
    }
    if (!this.group) return;
    const members = directMembers(this.group);
    if (this.els.memberCount) this.els.memberCount.textContent = String(members.length);
    if (this.els.swatch) {
      this.els.swatch.hidden = false;
      this.els.swatch.style.setProperty('--accent', this.group.color || '#6c757d');
      this.els.swatch.title = 'Change group color';
    }
  }

  bindControlsOnce() {
    if (this.controlsBound) return;
    this.controlsBound = true;

    const { addBtn, createBtn, swatch, setupBtn } = this.els;
    if (addBtn) addBtn.addEventListener('click', () => this.openAddPicker());
    // A managed Home's setup sheet, reachable even when nothing is left to
    // place: it is also where projects already on the map get the Home's
    // shared assistant (library-setup-staffing).
    if (setupBtn)
      setupBtn.addEventListener('click', event => this.openLibrarySheet(event.currentTarget));
    if (createBtn) createBtn.addEventListener('click', () => this.openCreateMember(createBtn));
    if (swatch) swatch.addEventListener('click', () => this.toggleColorPopover());
  }

  // --- Lazy roll-ups ------------------------------------------------------------

  // Fire the per-member roll-up requests only when the panel is first
  // expanded (initPanelExpansion flips aria-expanded to "true").
  armLazyRollups() {
    if (this._destroyed || this.rollupObserver || !this.els.panel) return;
    if (this.els.rollups) {
      this.els.rollups.innerHTML =
        '<div class="group-detail-empty">Member inventory includes tickets, notes, and files.</div>';
    }
    this.rollupObserver = new MutationObserver(() => {
      if (
        !this._destroyed &&
        this.els.panel.getAttribute('aria-expanded') === 'true' &&
        !this.rollupsLoaded
      ) {
        this.rollupsLoaded = true;
        void this.loadRollups();
      }
    });
    this.rollupObserver.observe(this.els.panel, {
      attributes: true,
      attributeFilter: ['aria-expanded']
    });
  }

  async loadRollups() {
    if (this._destroyed || !this.els.rollups || !this.group) return;
    const group = this.group;
    this.els.rollups.innerHTML =
      '<div class="group-detail-empty">Loading member tickets, notes &amp; files…</div>';
    await Promise.all([this.loadTasks(), this.loadNotesFiles()]);
    if (this._destroyed || this.group !== group) return;
    this.renderRollups();
  }

  renderRollups() {
    const container = this.els.rollups;
    if (!container) return;
    const hasSubgroups = directMembers(this.group).some(isGroupNode);

    container.innerHTML = `
      ${hasSubgroups ? '<div class="group-detail-hint">Items from member sub-groups are not included.</div>' : ''}
      <h3 class="group-detail-subtitle mt-2">Member tickets</h3>
      <div id="workspace-detail-members-tasks"></div>
      <h3 class="group-detail-subtitle mt-3">Member notes &amp; files</h3>
      <div id="workspace-detail-members-notesfiles"></div>
    `;
    this.renderTasks();
    this.renderNotesFiles();
  }

  // --- Members (list, open, add, remove, reorder) ------------------------------

  renderMembers() {
    const container = this.els.list;
    if (!container) return;
    this.hideError();

    const members = directMembers(this.group);
    const total = container
      .closest?.('.ws-cmd-linked-workspaces')
      ?.querySelector('[data-members-count]');
    if (total) total.textContent = '(' + members.length + ')';
    if (members.length === 0) {
      container.innerHTML = this.interestBase
        ? '<div class="group-detail-empty">No project workspaces yet. Start one whenever you’re ready.</div>'
        : membersEmptyHTML(this.library, this.libraryQuiet);
      container
        .querySelector('[data-members-setup-projects]')
        ?.addEventListener('click', event => this.openLibrarySheet(event.currentTarget));
      return;
    }

    const showSources = hasMusicFolderContext(this.tree, this.workspaceId);
    container.innerHTML = `<div class="group-member-list" role="list">${members.map((member, index) => this.memberRowHtml(member, index, members.length, showSources)).join('')}</div>`;
    if (showSources) this.paintSourceFolders();
    this.bindMemberActions();
  }

  memberRowHtml(member, index, total, showSources = false) {
    const isGroup = isGroupNode(member);
    const name = member.name || (isGroup ? 'Untitled Group' : 'Untitled Workspace');
    const kindLabel = isGroup ? 'Group' : 'Workspace';
    const meta = isGroup
      ? formatMemberCount(directMembers(member).length)
      : member.status
        ? `Status: ${member.status}`
        : '';
    const desc = member.description || '';
    const safeId = escapeHtml(member.id);
    const safeSlug = escapeHtml(member.folder_slug || '');
    const safeName = escapeHtml(name);
    // Who works in it, from the tree this list was drawn from. A nested group
    // names its own agents; the ones further down are in the page's Team.
    const agentNames = nodeAgentNames(member);
    const agents = escapeHtml(rowAgentsLine(agentNames));
    // The button's label replaces its text for a screen reader, so the agents
    // are said there too, every one of them.
    const openLabel = agentNames.length
      ? `Open ${safeName}. ${agentNames.length === 1 ? 'Agent' : 'Agents'}: ${escapeHtml(agentNames.join(', '))}`
      : `Open ${safeName}`;

    return `
      <div class="group-member-row" role="listitem">
        <button type="button" class="group-member-open" data-member-id="${safeId}" data-member-slug="${safeSlug}" aria-label="${openLabel}">
          <span class="group-member-kind">${kindLabel}</span>
          <span class="group-member-name">${safeName}</span>
          ${showSources && !isGroup ? `<span class="group-member-source-folder" data-member-folder id="member-source-${safeId}" hidden>Source folder: <span class="music-source-tag"></span></span>` : ''}
          ${agents ? `<span class="group-member-agents">${agents}</span>` : ''}
          ${desc ? `<span class="group-member-desc">${escapeHtml(desc)}</span>` : ''}
          ${meta ? `<span class="group-member-meta">${escapeHtml(meta)}</span>` : ''}
        </button>
        <div class="group-member-actions">
          <button type="button" class="group-member-move" data-member-up="${safeId}" aria-label="Move ${safeName} up"${index === 0 ? ' disabled' : ''}>&uarr;</button>
          <button type="button" class="group-member-move" data-member-down="${safeId}" aria-label="Move ${safeName} down"${index === total - 1 ? ' disabled' : ''}>&darr;</button>
          <button type="button" class="group-member-remove" data-member-remove="${safeId}" aria-label="Remove ${safeName} from group">Remove</button>
        </div>
      </div>`;
  }

  bindMemberActions() {
    const container = this.els.list;
    if (!container) return;
    container.querySelectorAll('[data-member-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const slug = String(btn.getAttribute('data-member-slug') || '').trim();
        if (slug) window.location.href = `/workspaces/${encodeURIComponent(slug)}`;
      });
    });
    container.querySelectorAll('[data-member-remove]').forEach(btn => {
      btn.addEventListener(
        'click',
        () => void this.removeMember(btn.getAttribute('data-member-remove'))
      );
    });
    container.querySelectorAll('[data-member-up]').forEach(btn => {
      btn.addEventListener(
        'click',
        () => void this.moveMember(btn.getAttribute('data-member-up'), 'up')
      );
    });
    container.querySelectorAll('[data-member-down]').forEach(btn => {
      btn.addEventListener(
        'click',
        () => void this.moveMember(btn.getAttribute('data-member-down'), 'down')
      );
    });
  }

  async removeMember(memberId) {
    if (!memberId) return;
    // Removal moves the member to this group's parent (root if top-level); it
    // never deletes the workspace/group.
    const newParent = (this.group && this.group.parent_id) || '';
    try {
      await this.sendJson(
        `/api/workspaces/${encodeURIComponent(memberId)}`,
        'PATCH',
        { parent_id: newParent },
        'Failed to remove member'
      );
      await this.reload();
    } catch (err) {
      console.error('Failed to remove member:', err);
      this.showError(err.message || 'Failed to remove member.');
    }
  }

  async moveMember(memberId, direction) {
    const members = directMembers(this.group).slice();
    const i = members.findIndex(m => m && m.id === memberId);
    const j = direction === 'up' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= members.length) return;
    [members[i], members[j]] = [members[j], members[i]];

    try {
      // Persist a sequential order_index for the new order.
      for (let k = 0; k < members.length; k += 1) {
        await this.sendJson(
          `/api/workspaces/${encodeURIComponent(members[k].id)}`,
          'PATCH',
          { order_index: k + 1 },
          'Failed to reorder members'
        );
      }
      await this.reload();
    } catch (err) {
      console.error('Failed to reorder members:', err);
      this.showError(err.message || 'Failed to reorder members.');
      // Reload so the UI matches the persisted state after a partial failure.
      await this.reload();
    }
  }

  openAddPicker() {
    const picker = this.els.picker;
    if (!picker) return;
    this.renderAddPickerInto(picker, { onCancel: () => (picker.hidden = true) });
  }

  /**
   * Render the eligible-workspace picker into any host.
   *
   * The Detachment map zone offers Add existing too, and there must be one
   * picker, one eligibility rule, and one membership PATCH behind both
   * (group-map-build FR-24). Callers supply the host and the outcome hooks;
   * everything else stays here.
   */
  renderAddPickerInto(host, { onAdded, onCancel, onBusy, onFailure, focus = true } = {}) {
    if (!host) return false;
    const targets = eligibleAddTargets(this.tree, this.group);
    host.hidden = false;
    if (targets.length === 0) {
      host.innerHTML = '<div class="group-detail-empty">No eligible workspaces to add.</div>';
      return false;
    }
    const options = targets
      .map(
        t =>
          `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name || t.id)}${isGroupNode(t) ? ' (group)' : ''}</option>`
      )
      .join('');
    host.innerHTML = `
      <div class="d-flex gap-2 align-items-center">
        <select class="form-select form-select-sm" data-member-add-select aria-label="Workspace to add">${options}</select>
        <button type="button" class="modern-btn modern-btn-primary" data-member-add-confirm>Add</button>
        <button type="button" class="modern-btn modern-btn-secondary" data-member-add-cancel>Cancel</button>
      </div>`;
    host.querySelector('[data-member-add-confirm]').addEventListener('click', () => {
      const select = host.querySelector('[data-member-add-select]');
      const id = select && select.value;
      onBusy?.(true);
      void this.addMember(id, onFailure).then(added => {
        onBusy?.(false);
        if (added) onAdded?.(id);
      });
    });
    host.querySelector('[data-member-add-cancel]').addEventListener('click', () => {
      if (typeof onCancel === 'function') onCancel();
      else host.hidden = true;
    });
    const select = host.querySelector('[data-member-add-select]');
    if (focus && select && typeof select.focus === 'function') select.focus();
    return true;
  }

  async addMember(memberId, onFailure) {
    if (!memberId) {
      onFailure?.('Choose a workspace to add.');
      return false;
    }
    try {
      await this.sendJson(
        `/api/workspaces/${encodeURIComponent(memberId)}`,
        'PATCH',
        { parent_id: this.workspaceId },
        'Failed to add member'
      );
      if (this.els.picker) this.els.picker.hidden = true;
      await this.reload();
      return true;
    } catch (err) {
      if (onFailure) {
        // A lost reply or failed reload cannot prove the move was refused.
        onFailure(err.status >= 400 && err.status < 500 ? err.message : '');
      } else {
        console.error('Failed to add member:', err);
        this.showError(err.message || 'Failed to add member.');
      }
      return false;
    }
  }

  /**
   * Build a new member through the shared Create Workspace wizard.
   *
   * The panel used to POST /api/workspaces from a bare name+description form,
   * which skipped blueprint and team selection entirely. There is one creator
   * now; this page only says which group it must build into
   * (group-map-build FR-21, FR-22).
   */
  openCreateMember(invoker) {
    if (this.els.picker) this.els.picker.hidden = true;
    this.hideError();
    const manager = typeof window === 'undefined' ? null : window.sessionManager;
    if (!manager || typeof manager.showAddWorkspaceModal !== 'function') {
      this.showError('The Create Workspace dialog is unavailable on this page.');
      return;
    }
    manager.showAddWorkspaceModal({
      parentId: this.workspaceId,
      parentName: (this.group && this.group.name) || '',
      parentLocked: true,
      entryPoint: 'group_detail_build',
      // The user is managing this group, not leaving it: creating a member
      // returns to the group page rather than opening the new workspace
      // (group-map-build FR-18).
      stayAfterCreate: true,
      invoker: invoker || null
    });
  }

  // --- Group color (header swatch popover) --------------------------------------

  toggleColorPopover() {
    if (!this.active || !this.els.swatch) return;
    const existing = document.getElementById('workspace-group-color-popover');
    if (existing) {
      existing.remove();
      this.colorPopoverOpen = false;
      return;
    }
    const popover = document.createElement('div');
    popover.id = 'workspace-group-color-popover';
    popover.className = 'workspace-group-color-popover';
    popover.setAttribute('role', 'group');
    popover.setAttribute('aria-label', 'Group color');
    GROUP_COLOR_PRESETS.forEach(color => {
      const isSelected = color === (this.group?.color || '');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `group-color-btn${isSelected ? ' is-selected' : ''}${color ? '' : ' is-none'}`;
      btn.setAttribute('aria-label', color ? `Color ${color}` : 'No color');
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      if (color) {
        btn.style.background = color;
      } else {
        btn.textContent = 'None';
      }
      btn.addEventListener('click', () => void this.saveColor(color));
      popover.appendChild(btn);
    });
    this.els.swatch.insertAdjacentElement('afterend', popover);
    this.colorPopoverOpen = true;
  }

  async saveColor(color) {
    try {
      await this.sendJson(
        `/api/workspaces/${encodeURIComponent(this.workspaceId)}`,
        'PATCH',
        { color },
        'Failed to update group color'
      );
      const popover = document.getElementById('workspace-group-color-popover');
      if (popover) popover.remove();
      this.colorPopoverOpen = false;
      await this.reload();
    } catch (err) {
      console.error('Failed to update group color:', err);
      this.showError(err.message || 'Failed to update group color.');
    }
  }

  // --- Notes & files roll-up (direct concrete members only) --------------------

  async loadNotesFiles() {
    if (this._destroyed || !this.group) return;
    const group = this.group;
    const members = directMembers(group).filter(m => !isGroupNode(m));

    const noteResults = await Promise.allSettled(
      members.map(async member => {
        const res = await fetch(`/api/workspaces/${encodeURIComponent(member.id)}/notes`, {
          signal: this._readController.signal
        });
        if (!res.ok) throw new Error(`notes fetch failed: ${res.status}`);
        const data = await res.json();
        return (data.notes || []).map(note => ({
          ...note,
          __wsId: member.id,
          __wsSlug: member.folder_slug || '',
          __wsName: member.name || member.id
        }));
      })
    );

    if (this._destroyed || this.group !== group) return;
    const fileResults = await Promise.allSettled(
      members.map(async member => {
        const res = await fetch(`/api/workspaces/${encodeURIComponent(member.id)}`, {
          signal: this._readController.signal
        });
        if (!res.ok) throw new Error(`files fetch failed: ${res.status}`);
        const data = await res.json();
        const attachments =
          data.attachments || (data.workspace && data.workspace.attachments) || [];
        return extractFileItems(attachments).map(file => ({
          ...file,
          __wsId: member.id,
          __wsSlug: member.folder_slug || '',
          __wsName: member.name || member.id
        }));
      })
    );

    if (this._destroyed || this.group !== group) return;
    const notes = [];
    const files = [];
    let failures = 0;
    noteResults.forEach(r => (r.status === 'fulfilled' ? notes.push(...r.value) : (failures += 1)));
    fileResults.forEach(r => (r.status === 'fulfilled' ? files.push(...r.value) : (failures += 1)));

    this.memberNotes = notes;
    this.memberFiles = files;
    this.notesFilesFailures = failures;
  }

  renderNotesFiles() {
    const container = document.getElementById('workspace-detail-members-notesfiles');
    if (!container) return;
    const notes = this.memberNotes || [];
    const files = this.memberFiles || [];

    const notesHtml =
      notes.length === 0
        ? '<div class="group-detail-empty">No notes.</div>'
        : `<div class="group-task-list" role="list">${notes.map(note => this.noteRowHtml(note)).join('')}</div>`;
    const filesHtml =
      files.length === 0
        ? '<div class="group-detail-empty">No files.</div>'
        : `<div class="group-task-list" role="list">${files.map(file => this.fileRowHtml(file)).join('')}</div>`;

    container.innerHTML = `
      ${this.notesFilesFailures > 0 ? '<div class="text-warning small mb-2" role="alert">Some members’ notes or files could not be loaded.</div>' : ''}
      <h4 class="group-detail-subtitle">Notes</h4>
      ${notesHtml}
      <h4 class="group-detail-subtitle mt-3">Files</h4>
      ${filesHtml}
    `;
  }

  noteRowHtml(note) {
    const workspaceSlug = note.__wsSlug || note.workspace_slug;
    const link = `/workspaces/${encodeURIComponent(workspaceSlug)}/notes/${encodeURIComponent(note.id)}`;
    return `
      <a class="group-task-row" role="listitem" href="${escapeHtml(link)}">
        <span class="group-task-desc">${escapeHtml(note.name || 'Untitled note')}</span>
        <span class="group-task-meta">${escapeHtml(note.__wsName || '')}</span>
      </a>`;
  }

  fileRowHtml(file) {
    const href = file.url || `/workspaces/${encodeURIComponent(file.__wsSlug)}`;
    return `
      <a class="group-task-row" role="listitem" href="${escapeHtml(href)}">
        <span class="group-task-desc">${escapeHtml(file.title || 'File')}</span>
        <span class="group-task-meta">${escapeHtml(file.__wsName || '')}</span>
      </a>`;
  }

  // --- Tasks roll-up (default open + scheduled; status/created-date/member filters)

  async loadTasks() {
    if (this._destroyed || !this.group) return;
    const group = this.group;

    // Direct concrete workspace members only; sub-group tasks are excluded.
    const members = directMembers(group).filter(m => !isGroupNode(m));
    const results = await Promise.allSettled(
      members.map(async member => {
        const res = await fetch(
          `/api/orchestration/tasks?workspace_id=${encodeURIComponent(member.id)}`,
          { signal: this._readController.signal }
        );
        if (!res.ok) throw new Error(`tickets fetch failed: ${res.status}`);
        const data = await res.json();
        return (data.tasks || []).map(task => ({
          ...task,
          __workspaceId: member.id,
          __workspaceSlug: member.folder_slug || '',
          __workspaceName: member.name || member.id
        }));
      })
    );

    if (this._destroyed || this.group !== group) return;
    const all = [];
    let failures = 0;
    results.forEach(r => {
      if (r.status === 'fulfilled') all.push(...r.value);
      else failures += 1;
    });
    this.allTasks = all;
    this.taskLoadFailures = failures;
  }

  renderTasks() {
    const container = document.getElementById('workspace-detail-members-tasks');
    if (!container) return;

    const filtered = sortTasksForRollup(
      this.allTasks.filter(task => taskMatchesFilters(task, this.taskFilters))
    );

    container.innerHTML = `
      ${this.taskFiltersHtml()}
      ${this.taskLoadFailures > 0 ? '<div class="text-warning small mb-2" role="alert">Some members’ tickets could not be loaded.</div>' : ''}
      ${
        filtered.length === 0
          ? '<div class="group-detail-empty">No tickets match the current filters.</div>'
          : `<div class="group-task-list" role="list">${filtered.map(task => this.taskRowHtml(task)).join('')}</div>`
      }
    `;
    this.bindTaskFilters();
  }

  taskFiltersHtml() {
    const members = directMembers(this.group).filter(m => !isGroupNode(m));
    const statuses = [
      'pending',
      'assigned',
      'in_progress',
      'waiting_for_choice',
      'completed',
      'failed',
      'cancelled'
    ];
    const sel = cond => (cond ? ' selected' : '');
    const statusOptions = [
      `<option value="default"${sel(this.taskFilters.status === 'default')}>Open + scheduled</option>`,
      `<option value="all"${sel(this.taskFilters.status === 'all')}>All statuses</option>`,
      ...statuses.map(
        s => `<option value="${s}"${sel(this.taskFilters.status === s)}>${s}</option>`
      )
    ].join('');
    const memberOptions = [
      `<option value="all"${sel(this.taskFilters.member === 'all')}>All members</option>`,
      ...members.map(
        m =>
          `<option value="${escapeHtml(m.id)}"${sel(this.taskFilters.member === m.id)}>${escapeHtml(m.name || m.id)}</option>`
      )
    ].join('');
    const dates = [
      ['any', 'Any time'],
      ['today', 'Created today'],
      ['7d', 'Created last 7 days'],
      ['30d', 'Created last 30 days']
    ];
    const dateOptions = dates
      .map(([v, l]) => `<option value="${v}"${sel(this.taskFilters.dateRange === v)}>${l}</option>`)
      .join('');

    return `
      <div class="group-task-filters d-flex gap-2 flex-wrap mb-2">
        <select id="workspace-detail-members-task-status" class="form-select form-select-sm" aria-label="Filter tickets by status">${statusOptions}</select>
        <select id="workspace-detail-members-task-member" class="form-select form-select-sm" aria-label="Filter tickets by member workspace">${memberOptions}</select>
        <select id="workspace-detail-members-task-date" class="form-select form-select-sm" aria-label="Filter tickets by created date">${dateOptions}</select>
      </div>`;
  }

  bindTaskFilters() {
    const container = document.getElementById('workspace-detail-members-tasks');
    if (!container) return;
    const bind = (id, key) => {
      const el = container.querySelector(`#${id}`);
      if (el) {
        el.addEventListener('change', () => {
          this.taskFilters[key] = el.value;
          this.renderTasks();
        });
      }
    };
    bind('workspace-detail-members-task-status', 'status');
    bind('workspace-detail-members-task-member', 'member');
    bind('workspace-detail-members-task-date', 'dateRange');
  }

  taskRowHtml(task) {
    const desc = task.description || 'Untitled ticket';
    const status = normalizeStatus(task.status);
    const wsName = task.__workspaceName || '';
    const scheduled = isScheduledTask(task) ? ' · scheduled' : '';
    const workspaceSlug = task.__workspaceSlug || task.workspace_slug;
    const link = `/workspaces/${encodeURIComponent(workspaceSlug)}/task/${encodeURIComponent(task.id)}`;
    return `
      <a class="group-task-row" role="listitem" href="${escapeHtml(link)}">
        <span class="group-task-desc">${escapeHtml(desc)}</span>
        <span class="group-task-meta">${escapeHtml(wsName)} · ${escapeHtml(status)}${scheduled}</span>
      </a>`;
  }

  // --- Misc -----------------------------------------------------------------

  async sendJson(url, method, body, failMessage) {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let message = text;
      try {
        const data = JSON.parse(text);
        message =
          data?.error?.message || data?.message || (typeof data?.error === 'string' && data.error);
      } catch {
        // This endpoint can also return a plain-text refusal.
      }
      const error = new Error(message || failMessage);
      error.status = res.status;
      throw error;
    }
    return res;
  }

  showError(message) {
    if (!this.els.error) return;
    this.els.error.textContent = message;
    this.els.error.hidden = false;
  }

  hideError() {
    if (this.els.error) this.els.error.hidden = true;
  }
}
