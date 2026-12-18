/**
 * Workspace Memory panel manager.
 *
 * Owns the memory pane that the Memory station's panel shows: loads MEMORY.md
 * entries from the memory API and renders what agents are shown (the budget
 * meter), what recent runs learned, the workspace's rules (approved and
 * waiting) above the entries grouped by kind with their provenance, and the
 * workspace's link to global memory; handles add / inline edit / delete /
 * promote, and the owner's rule actions. MEMORY.md on disk is canonical; this
 * is a thin CRUD surface over /api/workspaces/{id}/memory.
 *
 * Instantiated by WorkspaceDetailPage, which provides workspaceId,
 * workspaceSlug and escapeHtml through the host. The Command view's Memory
 * station loads it when its panel opens.
 *
 * @module workspace-detail-memory
 */

import { workspacePageURL } from './workspace-routes.js';
import { observePanel } from './observe.js';
import {
  droppedEntryCount,
  memoryDiffCounts,
  memoryEntryKind,
  notShownToAgents,
  plural
} from './memory-station.js';

const MEMORY_TYPES = ['fact', 'feedback', 'decision', 'dead-end', 'watch', 'thread'];

// The panel's sections, in order (PRD memory-station FR18). An entry copied
// from global memory is listed under "Copied from global" whatever its type;
// an entry of a type outside these lands with the facts.
export const MEMORY_SECTIONS = [
  { key: 'watching', title: 'Watching', types: ['watch', 'thread'] },
  { key: 'decisions', title: 'Decisions and dead ends', types: ['decision', 'dead-end'] },
  { key: 'facts', title: 'Facts and feedback', types: ['fact', 'feedback'] },
  { key: 'global', title: 'Copied from global', types: [] }
];

const RECENT_LEARNINGS_LIMIT = 5;

// Categories an entry can be promoted into: the explicit-save path takes the
// dossier sections a user states facts in.
const PROMOTE_CATEGORIES = [
  ['how_you_work', 'How you work'],
  ['people', 'People'],
  ['projects', 'Projects'],
  ['routines', 'Routines']
];

const PROFILE_GLOBAL_MEMORY = '/profile#personalHQKnowledge';
const PROFILE_INTERVIEW = '/profile#personalHQInterview';

// defaultPromoteCategory: user feedback is about how the user works; any other
// entry most often describes their projects.
export function defaultPromoteCategory(type) {
  return type === 'feedback' ? 'how_you_work' : 'projects';
}

// memoryBudgetMeter is what the budget meter shows (PRD memory-station FR15):
// how full the memory is against what agents are shown, capped at 100%, and
// how many entries the prompt drops (`in_prompt: false`, the server's own
// selection). Reviewed global-memory lines are never part of that section.
export function memoryBudgetMeter(meta, entries) {
  const rawSize = Number(meta?.rawSize) || 0;
  const charBudget = Number(meta?.charBudget) || 0;
  return {
    available: charBudget > 0,
    percent: charBudget > 0 ? Math.min(100, Math.round((rawSize / charBudget) * 100)) : 0,
    overBudget: Boolean(meta?.overBudget),
    dropped: droppedEntryCount(entries)
  };
}

// sectionKeyFor is the panel section an entry is listed under.
function sectionKeyFor(entry) {
  if (memoryEntryKind(entry) === 'global_copy') return 'global';
  const type = String(entry?.type || '');
  const section = MEMORY_SECTIONS.find(candidate => candidate.types.includes(type));
  return section ? section.key : 'facts';
}

// memorySections groups the entries for display (FR18): each section's rows
// newest first by date, file order kept for equal dates; empty sections are
// left out. Rows keep their file index, which edit and delete address, so
// the sort is display only. Reviewed global-memory lines are not here: they
// belong with the reviewed assistant learnings. Rules are not here either:
// they have their own group above the others (rulesGroup).
export function memorySections(entries) {
  const rows = new Map(MEMORY_SECTIONS.map(section => [section.key, []]));
  (Array.isArray(entries) ? entries : []).forEach((entry, index) => {
    const kind = memoryEntryKind(entry);
    if (kind !== 'managed' && kind !== 'rule')
      rows.get(sectionKeyFor(entry)).push({ entry, index });
  });
  return MEMORY_SECTIONS.map(section => ({
    key: section.key,
    title: section.title,
    rows: rows
      .get(section.key)
      .sort((a, b) => String(b.entry?.date || '').localeCompare(String(a.entry?.date || '')))
  })).filter(section => section.rows.length);
}

// The Rules group's sentence when it holds no rule (workspace-rules FR17).
export const RULES_EMPTY_SENTENCE =
  'A rule is a line you set that agents in this workspace follow on every run, in full, however long memory gets.';

// The refusal of a twenty-first rule (FR5); the server says the same.
export const RULES_FULL_SENTENCE =
  'This workspace has 20 rules, the most it can hold. Remove one first.';

// rulesGroup is the Rules group (workspace-rules FR17, FR20): approved rules
// and waiting rules, each in file order with its file index, and the count
// the heading shows ("3 of 20"). The server decides what is approved; the
// page never infers it from a line's type.
export function rulesGroup(entries, rules) {
  const approved = [];
  const waiting = [];
  (Array.isArray(entries) ? entries : []).forEach((entry, index) => {
    if (entry?.rule === 'approved') approved.push({ entry, index });
    else if (entry?.rule === 'waiting') waiting.push({ entry, index });
  });
  const max = Number(rules?.max) || 20;
  const count = Number.isInteger(rules?.count) ? rules.count : approved.length;
  const label = `${count} of ${max}` + (waiting.length ? ` · ${waiting.length} waiting` : '');
  return {
    approved,
    waiting,
    count,
    max,
    maxChars: Number(rules?.max_chars) || 300,
    full: count >= max,
    label
  };
}

// ruleCharCount is the character count under a rule's one-line input.
export function ruleCharCount(text, maxChars) {
  return `${String(text ?? '').length} / ${maxChars}`;
}

// recentMemoryLearnings picks the latest runs that wrote to memory (FR20):
// a run counts when its memory_diff artifact added or removed a line. The
// diff already leaves out reviewed global-memory lines.
export function recentMemoryLearnings(runs, limit = RECENT_LEARNINGS_LIMIT) {
  const list = Array.isArray(runs) ? runs : [];
  return list
    .map(run => {
      const { added, removed } = memoryDiffCounts(run?.artifacts);
      if (!run?.id || (!added.length && !removed.length)) return null;
      return {
        id: String(run.id),
        at: String(run.finished_at || run.created_at || ''),
        added: added.length,
        removed: removed.length
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, limit);
}

function shortDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Earlier';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// Only same-origin page links are rendered from server data.
function safeLocalHref(href, fallback) {
  const value = String(href || '');
  return value.startsWith('/') && !value.startsWith('//') ? value : fallback;
}

// contextFilesView reads the memory response's context_files: where Ori keeps
// this memory for the CLIs a user runs by hand, and whether the folder-root
// switch is on. Hidden when the server does not offer context files.
export function contextFilesView(contextFiles) {
  if (!contextFiles || typeof contextFiles !== 'object' || !contextFiles.context_dir) {
    return { visible: false, checked: false, contextDir: '', rootDir: '', names: [] };
  }
  const names = Array.isArray(contextFiles.file_names) ? contextFiles.file_names : [];
  return {
    visible: true,
    checked: Boolean(contextFiles.root_files),
    contextDir: String(contextFiles.context_dir),
    rootDir: String(contextFiles.root_dir || ''),
    names: names.length ? names : ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']
  };
}

// rootFilesConfirmation is the question asked before Ori starts writing into
// the user's own files (PRD FR25).
export function rootFilesConfirmation(rootDir) {
  const where = rootDir ? ` in ${rootDir}` : ' at the root of this workspace’s folder';
  return (
    `Ori will keep a block of this workspace's memory in AGENTS.md, CLAUDE.md and GEMINI.md${where}. ` +
    'Those files are visible to git and to any program that reads the folder. ' +
    'Ori changes only its own block, between its markers, and does not edit .gitignore. Turn this on?'
  );
}

export class WorkspaceMemoryManager {
  constructor(host) {
    this.host = host;
    this.loaded = false;
    this.entries = [];
    this.managedLearnings = [];
    this.unstructured = [];
    this.globalMemory = {};
    this.editingIndex = -1;
    this.promotingIndex = -1;
    this.notice = null;
    // Rules (workspace-rules): the file revision every rule action sends back,
    // the group's count and bounds, the rule being edited, whether the add form
    // is open, and the sentence of the last refused rule action.
    this.revision = '';
    this.rules = { count: 0, max: 20, max_chars: 300 };
    this.ruleEditingIndex = -1;
    this.ruleAdding = false;
    this.ruleNotice = null;
    this.elements = {};
    // Runs that wrote to memory, newest first (the "What recent runs learned"
    // strip); a token drops a slow response from an earlier opening.
    this.learnings = [];
    this.learningsRequest = 0;
    // Personal HQ: proposals from other workspaces waiting on the Profile,
    // counted by the Memory station from the Profile's own review queue.
    this.reviewQueue = 0;
    // Set by the Command view's Memory station; called with every payload.
    this.onPayload = null;
  }

  setReviewQueue(count) {
    const next = Math.max(0, Number(count) || 0);
    if (next === this.reviewQueue) return;
    this.reviewQueue = next;
    if (this.loaded) this.renderList();
  }

  get workspaceSlug() {
    return String(this.host?.workspaceSlug || '').trim();
  }

  get workspaceId() {
    return this.host?.workspaceId || '';
  }

  esc(text) {
    return this.host?.escapeHtml ? this.host.escapeHtml(text) : String(text ?? '');
  }

  bindEvents() {
    this.elements = {
      observe: document.getElementById('workspace-detail-observe'),
      tab: document.getElementById('workspace-detail-config-memory-tab'),
      meta: document.getElementById('workspace-detail-memory-meta'),
      learnings: document.getElementById('workspace-detail-memory-learnings'),
      list: document.getElementById('workspace-detail-memory-list'),
      global: document.getElementById('workspace-detail-memory-global'),
      context: document.getElementById('workspace-detail-memory-context'),
      addForm: document.getElementById('workspace-detail-memory-add-form'),
      addType: document.getElementById('workspace-detail-memory-add-type'),
      addText: document.getElementById('workspace-detail-memory-add-text')
    };

    // Lazy-load the first time the tab is shown (Bootstrap fires shown.bs.tab).
    this.elements.tab?.addEventListener('shown.bs.tab', () => {
      if (!this.loaded) this.load();
    });

    this.elements.observe?.addEventListener('observe-saved', () => this.load());
    this.elements.addForm?.addEventListener('submit', event => {
      event.preventDefault();
      this.addEntry();
    });

    // Event delegation for edit/delete/save/cancel on the list.
    this.elements.list?.addEventListener('click', event => this.handleListClick(event));
    // The Rules group's one-line forms: submit saves, typing updates the count.
    this.elements.list?.addEventListener('submit', event => this.handleRuleSubmit(event));
    this.elements.list?.addEventListener('input', event => this.handleRuleInput(event));

    this.elements.context?.addEventListener('change', event => {
      const input = event.target;
      if (input?.dataset?.action === 'root-files') this.toggleRootFiles(input);
    });
  }

  async load() {
    if (!this.workspaceId || !this.elements.list) return;
    void this.loadLearnings();
    try {
      const response = await fetch(
        `/api/workspaces/${encodeURIComponent(this.workspaceId)}/memory`
      );
      if (!response.ok) throw new Error('Failed to load workspace memory');
      this.applyPayload(await response.json());
      this.loaded = true;
      this.editingIndex = -1;
      this.promotingIndex = -1;
      this.ruleEditingIndex = -1;
      this.ruleNotice = null;
      this.render();
    } catch (error) {
      if (window.Toast) window.Toast.error(error.message || 'Failed to load workspace memory');
    }
  }

  // applyPayload takes the authoritative memory response of a read or a
  // mutation.
  applyPayload(payload) {
    this.entries = Array.isArray(payload?.entries) ? payload.entries : [];
    this.revision = String(payload?.revision || '');
    this.rules =
      payload?.rules && typeof payload.rules === 'object'
        ? payload.rules
        : { count: 0, max: 20, max_chars: 300 };
    this.managedLearnings = Array.isArray(payload?.managed_learnings)
      ? payload.managed_learnings
      : [];
    this.unstructured = Array.isArray(payload?.unstructured) ? payload.unstructured : [];
    this.globalMemory =
      payload?.global_memory && typeof payload.global_memory === 'object'
        ? payload.global_memory
        : {};
    this.meta = {
      rawSize: Number(payload?.raw_size) || 0,
      charBudget: Number(payload?.char_budget) || 0,
      overBudget: Boolean(payload?.over_budget)
    };
    this.contextFiles =
      payload?.context_files && typeof payload.context_files === 'object'
        ? payload.context_files
        : null;
    // The Memory station's badge follows every authoritative payload.
    if (typeof this.onPayload === 'function') this.onPayload(payload);
  }

  // loadLearnings reads the workspace's runs, which carry their artifacts
  // inline, for the "What recent runs learned" strip (FR20). Asked for only
  // when the panel loads; a failure just hides the strip.
  async loadLearnings() {
    if (!this.workspaceId) return;
    const request = this.learningsRequest + 1;
    this.learningsRequest = request;
    let learnings = [];
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(this.workspaceId)}/runs`);
      if (response.ok) learnings = recentMemoryLearnings((await response.json())?.runs);
    } catch {
      learnings = [];
    }
    if (request !== this.learningsRequest) return;
    this.learnings = learnings;
    this.renderLearnings();
  }

  render() {
    this.renderMeta();
    this.renderLearnings();
    this.renderList();
    this.renderGlobal();
    this.renderContextFiles();
  }

  // renderContextFiles is the line about this memory's context files for the
  // user's own CLI sessions, with the "Also write to the folder root" switch.
  renderContextFiles() {
    const row = this.elements.context;
    if (!row) return;
    const view = contextFilesView(this.contextFiles);
    if (!view.visible) {
      row.hidden = true;
      row.innerHTML = '';
      return;
    }
    const names = this.esc(view.names.join(', '));
    const root =
      view.checked && view.rootDir
        ? ` It also keeps a managed block in ${names} at <code>${this.esc(view.rootDir)}</code>.`
        : '';
    row.hidden = false;
    row.innerHTML = `
      <div class="form-check form-switch">
        <input class="form-check-input" type="checkbox" role="switch" id="workspace-detail-memory-root-files" data-action="root-files"${view.checked ? ' checked' : ''}>
        <label class="form-check-label" for="workspace-detail-memory-root-files">Also write to the folder root (${names})</label>
      </div>
      <p class="workspace-detail-memory-global-text">Codex, Claude Code and Gemini CLI sessions you start yourself can read this memory: Ori keeps it in <code>${this.esc(view.contextDir)}</code>.${root}</p>`;
  }

  // toggleRootFiles saves the switch, asking first when it would start
  // writing into the user's own files (FR25).
  async toggleRootFiles(input) {
    const on = Boolean(input.checked);
    const view = contextFilesView(this.contextFiles);
    if (
      on &&
      typeof window !== 'undefined' &&
      !window.confirm(rootFilesConfirmation(view.rootDir))
    ) {
      input.checked = false;
      return;
    }
    input.disabled = true;
    await this.mutate(
      'PATCH',
      `/api/workspaces/${encodeURIComponent(this.workspaceId)}/memory/settings`,
      { root_files: on }
    );
    input.disabled = false;
  }

  runHref(runId) {
    try {
      return workspacePageURL(this.workspaceSlug, ['runs', runId]);
    } catch {
      return '';
    }
  }

  // renderLearnings draws "What recent runs learned": each run's date (a link
  // to its record) and how many lines it remembered and forgot. Hidden when
  // no recent run wrote to memory.
  renderLearnings() {
    const strip = this.elements.learnings;
    if (!strip) return;
    if (!this.learnings.length) {
      strip.hidden = true;
      strip.innerHTML = '';
      return;
    }
    const rows = this.learnings
      .map(run => {
        const href = this.runHref(run.id);
        const date = this.esc(shortDate(run.at));
        const when = href
          ? `<a class="workspace-detail-memory-learning-link" href="${this.esc(href)}">${date}</a>`
          : `<span>${date}</span>`;
        return `<li class="workspace-detail-memory-learning">${when}<span class="workspace-detail-memory-learning-counts">remembered ${run.added} · forgot ${run.removed}</span></li>`;
      })
      .join('');
    strip.hidden = false;
    strip.innerHTML = `
      <h4 class="workspace-detail-memory-heading" id="workspace-detail-memory-learnings-title">What recent runs learned</h4>
      <ul class="workspace-detail-memory-learnings-list" aria-labelledby="workspace-detail-memory-learnings-title">${rows}</ul>`;
  }

  // The shared config node is parked (still connected) between visits. Never
  // leave the private view or its lock subscription in that hidden host.
  showObserve(open) {
    const observe = this.elements.observe;
    if (!observe) return;
    observe.hidden = !open;
    if (!open) observe.replaceChildren();
    else if (observe.firstElementChild?.hq !== this.workspaceId)
      observe.replaceChildren(observePanel(this.workspaceId, 'memory'));
  }

  // renderGlobal is the workspace's line to global memory (FR21): how many
  // entries were copied from it and where to browse it, or why it is not
  // there yet. The Personal HQ's memory is global memory, so it has no copies;
  // its header carries the ways into what Ori knows about the user instead
  // (PRD hq-details-landing FR19).
  renderGlobal() {
    const row = this.elements.global;
    if (!row) return;
    const global = this.globalMemory || {};
    if (global.is_personal_hq) {
      const review = safeLocalHref(global.review_href, PROFILE_GLOBAL_MEMORY);
      row.hidden = false;
      row.innerHTML = `
        <div class="workspace-detail-memory-global-head">
          <h4 class="workspace-detail-memory-heading" id="workspace-detail-memory-global-title">Global memory</h4>
          <nav class="workspace-detail-memory-global-links" aria-labelledby="workspace-detail-memory-global-title">
            <a href="${this.esc(review)}">Review what Ori knows about you</a>
            <a href="${PROFILE_INTERVIEW}">Start interview</a>
          </nav>
        </div>
        <p class="workspace-detail-memory-global-text">This workspace's memory is your global memory: what your personal assistant reads about you.</p>`;
      return;
    }
    row.hidden = false;
    if (!global.available) {
      const message = global.message || 'Global memory is unavailable.';
      const setup = global.setup_href
        ? ` <a href="${this.esc(safeLocalHref(global.setup_href, '/'))}">Go to Home</a>`
        : '';
      row.innerHTML = `<p class="workspace-detail-memory-global-text">${this.esc(message)}${setup}</p>`;
      return;
    }
    const copies = this.entries.filter(entry => memoryEntryKind(entry) === 'global_copy').length;
    const href = safeLocalHref(global.review_href, PROFILE_GLOBAL_MEMORY);
    row.innerHTML = `<p class="workspace-detail-memory-global-text">${copies} copied from global memory · <a href="${this.esc(href)}">Browse global memory on Profile</a></p>`;
  }

  // renderMeta draws the budget meter. The fill width is set through the
  // CSSOM after the markup is in place: no inline style attribute (CSP).
  renderMeta() {
    const meta = this.elements.meta;
    if (!meta) return;
    const meter = memoryBudgetMeter(this.meta, this.entries);
    if (!meter.available) {
      meta.innerHTML = '';
      return;
    }
    const shown = `${meter.percent}% of what agents are shown`;
    let over = '';
    if (meter.overBudget) {
      over = meter.dropped
        ? `Over budget: ${notShownToAgents(meter.dropped)}`
        : 'Over budget: every entry is still shown to agents, but the next ones may not be';
    }
    meta.innerHTML = `
      <div class="workspace-detail-memory-meter${meter.overBudget ? ' is-over-budget' : ''}">
        <div class="workspace-detail-memory-meter-bar" role="meter" aria-label="Share of the memory agents are shown" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${meter.percent}" aria-valuetext="${this.esc(shown)}">
          <span class="workspace-detail-memory-meter-fill"></span>
        </div>
        <div class="workspace-detail-memory-meter-text">${this.esc(shown)}</div>
        ${over ? `<div class="workspace-detail-memory-meter-over">${this.esc(over)}</div>` : ''}
      </div>`;
    const fill =
      typeof meta.querySelector === 'function'
        ? meta.querySelector('.workspace-detail-memory-meter-fill')
        : null;
    if (fill && fill.style) fill.style.width = `${meter.percent}%`;
  }

  renderList() {
    const list = this.elements.list;
    if (!list) return;

    // The Rules group is always first, above the other entries, even when it
    // is empty (workspace-rules FR17).
    const rulesHtml = this.rulesSectionHtml();
    const ordinary = this.entries.filter(entry => memoryEntryKind(entry) !== 'rule');
    if (!ordinary.length && !this.managedLearnings.length && !this.unstructured.length) {
      list.innerHTML = `${this.noticeHtml()}${this.reviewHtml()}${rulesHtml}
        <div class="workspace-detail-memory-empty">
          <p>No memory yet. As missions and chats run in this workspace, agents record durable facts here — or add one yourself.</p>
          <p class="workspace-detail-memory-empty-example">Example: <code>[watch] build baseline is ~7 min; flag if &gt;10</code></p>
          <p class="workspace-detail-memory-empty-note">Agents write here under every autonomy policy, including Watch.</p>
        </div>`;
      return;
    }

    const rowHtml = ({ entry, index }) => {
      if (index === this.editingIndex) return this.editRowHtml(entry, index);
      if (index === this.promotingIndex) return this.promoteRowHtml(entry, index);
      return this.entryRowHtml(entry, index);
    };
    const sectionsHtml = memorySections(this.entries)
      .map(section =>
        this.sectionHtml(
          section.key,
          section.title,
          section.rows.length,
          section.rows.map(rowHtml).join('')
        )
      )
      .join('');

    // Reviewed assistant learnings (Personal HQ): the reviewed global-memory
    // lines in this file and the learnings the assistant had approved, both
    // read-only here.
    const managedRows = this.entries
      .map((entry, index) => ({ entry, index }))
      .filter(row => memoryEntryKind(row.entry) === 'managed');
    const managedCount = managedRows.length + this.managedLearnings.length;
    const managedHtml = managedCount
      ? this.sectionHtml(
          'reviewed',
          'Reviewed assistant learnings',
          managedCount,
          managedRows.map(row => this.managedEntryHtml(row.entry, row.index)).join('') +
            this.managedLearnings.map(learning => this.managedLearningHtml(learning)).join('')
        )
      : '';

    const unstructuredHtml = this.unstructured.length
      ? this.sectionHtml(
          'unstructured',
          'Unstructured lines',
          this.unstructured.length,
          `<p class="workspace-detail-memory-section-note">Not injected as entries.</p>
          <ul class="workspace-detail-memory-unstructured-list">${this.unstructured
            .map(
              line => `<li class="workspace-detail-memory-unstructured-line">${this.esc(line)}</li>`
            )
            .join('')}</ul>`
        )
      : '';

    list.innerHTML =
      this.noticeHtml() +
      this.reviewHtml() +
      rulesHtml +
      sectionsHtml +
      managedHtml +
      unstructuredHtml;
  }

  // rulesSectionHtml is the Rules group (workspace-rules FR17–FR21): a count
  // ("3 of 20"), each approved rule with "Always sent", Edit and Remove, each
  // waiting rule with why it waits, Approve and Remove, and Add a rule.
  rulesSectionHtml() {
    const group = rulesGroup(this.entries, this.rules);
    const headingId = 'workspace-detail-memory-section-rules';
    const approved = group.approved
      .map(({ entry, index }) =>
        index === this.ruleEditingIndex
          ? this.ruleEditRowHtml(entry, index, group.maxChars)
          : this.ruleRowHtml(entry, index)
      )
      .join('');
    const waiting = group.waiting
      .map(({ entry, index }) => this.waitingRuleRowHtml(entry, index))
      .join('');
    const empty =
      !group.approved.length && !group.waiting.length
        ? `<p class="workspace-detail-memory-section-note">${this.esc(RULES_EMPTY_SENTENCE)}</p>`
        : '';
    const notice = this.ruleNotice?.message
      ? `<div class="workspace-detail-memory-notice workspace-detail-memory-rule-notice" role="status">${this.esc(this.ruleNotice.message)}${
          this.ruleNotice.reload
            ? ' <button type="button" class="workspace-detail-memory-action" data-action="rules-reload">Reload</button>'
            : ''
        }</div>`
      : '';
    const add = this.ruleAdding
      ? `<form class="workspace-detail-memory-rule-form" data-rule-form="add" autocomplete="off">
          <input type="text" class="form-control workspace-detail-memory-input" data-rule-text="new" maxlength="${group.maxChars}" placeholder="One line agents always follow, e.g. Never rename a project file." aria-label="New rule" aria-describedby="workspace-detail-memory-rule-count-new">
          <span class="workspace-detail-memory-rule-count" id="workspace-detail-memory-rule-count-new" data-rule-count="new">${this.esc(ruleCharCount('', group.maxChars))}</span>
          <span class="workspace-detail-memory-actions">
            <button type="submit" class="btn btn-primary btn-sm">Add rule</button>
            <button type="button" class="btn btn-outline-secondary btn-sm" data-action="rule-add-cancel">Cancel</button>
          </span>
        </form>`
      : '<div class="workspace-detail-memory-rule-add"><button type="button" class="workspace-detail-memory-action" data-action="rule-add-open">Add a rule</button></div>';
    return `
      <section class="workspace-detail-memory-section workspace-detail-memory-rules" data-memory-section="rules" aria-labelledby="${headingId}">
        <h4 class="workspace-detail-memory-heading" id="${headingId}">Rules <span class="workspace-detail-memory-heading-count">${this.esc(group.label)}</span></h4>
        ${notice}${empty}${approved}${waiting}${add}${this.reviewRulesHtml()}${this.suggestedRows()}
      </section>`;
  }

  reviewRulesHtml() {
    const review = this.rules?.review;
    const running = this.reviewingRules || review?.running;
    const status = running
      ? 'Reviewing rules…'
      : review?.reviewed_at
        ? `Last review: ${plural(review.count, 'new suggestion', 'new suggestions')}.`
        : '';
    return `<div class="workspace-detail-memory-actions"><button type="button" class="workspace-detail-memory-action" data-action="review-rules" ${running ? 'disabled' : ''}>Review rules</button>
      <span role="status">${this.esc(status)}</span>${review?.running ? ' <button type="button" class="workspace-detail-memory-action" data-action="rules-reload">Reload</button>' : ''}</div>`;
  }

  async reviewRules() {
    if (this.reviewingRules) return;
    this.reviewingRules = true;
    this.ruleNotice = null;
    this.renderList();
    try {
      await this.ruleMutate('POST', this.rulesURL('rules/review'), {});
    } finally {
      this.reviewingRules = false;
      this.renderList();
      this.keepFocus('[data-action="review-rules"]');
    }
  }

  suggestedRows() {
    const items = this.rules?.suggested || [];
    if (!items.length) return '';
    return (
      `<h5 class="workspace-detail-memory-heading">Suggested <span class="workspace-detail-memory-heading-count">${items.length}</span></h5>` +
      items
        .map(p => {
          const editing = this.editingProposal === p.id;
          const action = (name, label) =>
            `<button type="button" class="workspace-detail-memory-action" data-action="suggest-${name}">${label}</button>`;
          const add = !p.kind || p.kind === 'add';
          const before = (p.targets || [])
            .map(entry => `<li>${this.esc(entry.text)}</li>`)
            .join('');
          const label = {
            change: 'Change rule · Currently',
            drop: 'Remove rule',
            tidy: 'Forget memory entries'
          }[p.kind];
          return `<article class="workspace-detail-memory-entry" data-proposal="${this.esc(p.id)}">
        ${label ? `<strong>${label}</strong><ul>${before}</ul>` : ''}
        ${p.stale ? '<p>No longer applies. The original entry changed or was removed.</p>' : ''}
        ${editing ? `<input type="text" class="form-control" aria-label="Suggested rule text" maxlength="300" value="${this.esc(p.text)}">` : `<span class="workspace-detail-memory-text">${p.kind === 'change' ? 'Proposed: ' : ''}${this.esc(p.text)}</span>`}
        <p class="workspace-detail-memory-rule-note">${this.esc(p.reason)}</p>
        <div class="workspace-detail-memory-entry-foot"><span class="workspace-detail-memory-prov">${this.esc([p.source, p.file || (p.source === 'Conversation' ? p.source_id : '')].filter(Boolean).join(' · '))}</span>
        <span class="workspace-detail-memory-actions">${p.stale ? '' : action('accept', 'Accept')}${add && !p.stale ? (editing ? action('cancel', 'Cancel') : action('edit', 'Edit')) : ''}${action('dismiss', 'Dismiss')}</span></div></article>`;
        })
        .join('')
    );
  }

  // ruleRowHtml is one approved rule: always in the prompt, outside the
  // memory budget (FR21).
  ruleRowHtml(entry, index) {
    return `
      <article class="workspace-detail-memory-entry is-rule" data-index="${index}">
        <div class="workspace-detail-memory-entry-main">
          <span class="workspace-detail-memory-text">${this.esc(entry?.text || '')}</span>
        </div>
        <div class="workspace-detail-memory-entry-foot">
          <span class="workspace-detail-memory-prov"><span class="workspace-detail-memory-always">Always sent</span></span>
          <span class="workspace-detail-memory-actions">
            <button type="button" class="workspace-detail-memory-action" data-action="rule-edit" data-index="${index}">Edit</button>
            <button type="button" class="workspace-detail-memory-action is-danger" data-action="rule-remove" data-index="${index}">Remove</button>
          </span>
        </div>
      </article>`;
  }

  // waitingRuleRowHtml is a rule line Ori holds no approval for: never sent
  // to an agent until the owner approves it (FR7, FR20).
  waitingRuleRowHtml(entry, index) {
    const meta = [entry?.provenance, entry?.date]
      .filter(Boolean)
      .map(v => this.esc(v))
      .join(' · ');
    return `
      <article class="workspace-detail-memory-entry is-rule is-waiting" data-index="${index}">
        <div class="workspace-detail-memory-entry-main">
          <span class="workspace-detail-memory-badge workspace-detail-memory-badge-waiting">Waiting</span>
          <span class="workspace-detail-memory-text">${this.esc(entry?.text || '')}</span>
        </div>
        <p class="workspace-detail-memory-rule-note">${this.esc(entry?.rule_note || 'Agents do not follow it until you approve it.')}</p>
        <div class="workspace-detail-memory-entry-foot">
          <span class="workspace-detail-memory-prov">${meta}</span>
          <span class="workspace-detail-memory-actions">
            <button type="button" class="workspace-detail-memory-action" data-action="rule-approve" data-index="${index}">Approve</button>
            <button type="button" class="workspace-detail-memory-action is-danger" data-action="rule-remove" data-index="${index}">Remove</button>
          </span>
        </div>
      </article>`;
  }

  ruleEditRowHtml(entry, index, maxChars) {
    const text = String(entry?.text || '');
    return `
      <article class="workspace-detail-memory-entry is-rule is-editing" data-index="${index}">
        <form class="workspace-detail-memory-rule-form" data-rule-form="edit" data-index="${index}" autocomplete="off">
          <input type="text" class="form-control workspace-detail-memory-input" data-rule-text="${index}" maxlength="${maxChars}" value="${this.esc(text)}" aria-label="Rule text" aria-describedby="workspace-detail-memory-rule-count-${index}">
          <span class="workspace-detail-memory-rule-count" id="workspace-detail-memory-rule-count-${index}" data-rule-count="${index}">${this.esc(ruleCharCount(text, maxChars))}</span>
          <span class="workspace-detail-memory-actions">
            <button type="submit" class="workspace-detail-memory-action">Save</button>
            <button type="button" class="workspace-detail-memory-action" data-action="rule-cancel" data-index="${index}">Cancel</button>
          </span>
        </form>
      </article>`;
  }

  // reviewHtml sends the Personal HQ to the proposals waiting on the Profile
  // (FR29), above the sections.
  reviewHtml() {
    const count = this.reviewQueue;
    if (!count || !this.globalMemory?.is_personal_hq) return '';
    const href = safeLocalHref(this.globalMemory.review_href, PROFILE_GLOBAL_MEMORY);
    return `<a class="workspace-detail-memory-review" href="${this.esc(href)}">Review ${plural(count, 'proposal', 'proposals')} on Profile</a>`;
  }

  // sectionHtml is one titled group of the panel: a real heading with its
  // count, then its rows.
  sectionHtml(key, title, count, body) {
    const headingId = `workspace-detail-memory-section-${key}`;
    return `
      <section class="workspace-detail-memory-section" data-memory-section="${key}" aria-labelledby="${headingId}">
        <h4 class="workspace-detail-memory-heading" id="${headingId}">${this.esc(title)} <span class="workspace-detail-memory-heading-count">${count}</span></h4>
        ${body}
      </section>`;
  }

  noticeHtml() {
    if (!this.notice?.message) return '';
    const link = this.notice.href
      ? ` <a href="${this.esc(safeLocalHref(this.notice.href, PROFILE_GLOBAL_MEMORY))}">${this.esc(this.notice.label || 'Open')}</a>`
      : '';
    return `<div class="workspace-detail-memory-notice" role="status">${this.esc(this.notice.message)}${link}</div>`;
  }

  // promoteActionHtml: none in the Personal HQ itself (its memory already is
  // global memory), a disabled-looking button that explains why when there is
  // no assistant with a Personal HQ, and the Promote action otherwise.
  promoteActionHtml(index) {
    const global = this.globalMemory || {};
    if (global.is_personal_hq) return '';
    if (!global.available) {
      const reason = global.message || 'Global memory is unavailable.';
      return `<button type="button" class="workspace-detail-memory-action is-unavailable" data-action="promote" data-index="${index}" aria-disabled="true" title="${this.esc(reason)}">Promote to global</button>`;
    }
    return `<button type="button" class="workspace-detail-memory-action" data-action="promote" data-index="${index}">Promote to global</button>`;
  }

  // managedEntryHtml renders a reviewed global-memory line read-only: it
  // changes only through review on the Profile page.
  managedEntryHtml(entry, index) {
    const type = this.esc(entry?.type || 'fact');
    const href = safeLocalHref(this.globalMemory?.review_href, PROFILE_GLOBAL_MEMORY);
    return `
      <article class="workspace-detail-memory-entry is-global" data-index="${index}">
        <div class="workspace-detail-memory-entry-main">
          <span class="workspace-detail-memory-badge workspace-detail-memory-badge-${type}">${type}</span>
          <span class="workspace-detail-memory-text">${this.esc(entry?.text || '')}</span>
        </div>
        <div class="workspace-detail-memory-entry-foot">
          <span class="workspace-detail-memory-prov">Global memory (reviewed)</span>
          <span class="workspace-detail-memory-actions">
            <a class="workspace-detail-memory-action" href="${this.esc(href)}">Review on Profile</a>
          </span>
        </div>
      </article>`;
  }

  promoteRowHtml(entry, index) {
    const selected = defaultPromoteCategory(entry?.type);
    const options = PROMOTE_CATEGORIES.map(
      ([value, label]) =>
        `<option value="${value}"${value === selected ? ' selected' : ''}>${label}</option>`
    ).join('');
    return `
      <article class="workspace-detail-memory-entry is-promoting" data-index="${index}">
        <div class="workspace-detail-memory-promote-note">Promote to global memory: your assistant will know this on every page. The entry stays in this workspace.</div>
        <div class="workspace-detail-memory-edit">
          <select class="form-select workspace-detail-memory-type is-category" data-promote-category="${index}" aria-label="Global memory category">${options}</select>
          <input type="text" class="form-control workspace-detail-memory-input" data-promote-text="${index}" maxlength="500" value="${this.esc(entry?.text || '')}" aria-label="Wording for global memory">
        </div>
        <div class="workspace-detail-memory-entry-foot">
          <span class="workspace-detail-memory-prov">${this.esc(entry?.provenance || '')}</span>
          <span class="workspace-detail-memory-actions">
            <button type="button" class="workspace-detail-memory-action" data-action="promote-confirm" data-index="${index}">Promote</button>
            <button type="button" class="workspace-detail-memory-action" data-action="promote-cancel" data-index="${index}">Cancel</button>
          </span>
        </div>
      </article>`;
  }

  managedLearningHtml(learning) {
    const evidence = Array.isArray(learning?.evidence) ? learning.evidence : [];
    const evidenceItems = evidence
      .map(item => {
        const summary = this.esc(item?.summary || 'Evidence');
        const route = String(item?.route || '');
        return route.startsWith('/workspaces/')
          ? `<li><a href="${this.esc(route)}">${summary}</a></li>`
          : `<li>${summary}</li>`;
      })
      .join('');
    return `
      <article class="workspace-detail-memory-entry is-managed" data-learning-id="${this.esc(learning?.id || '')}">
        <div class="workspace-detail-memory-entry-main">
          <span class="workspace-detail-memory-badge">${this.esc(learning?.type || 'learning')}</span>
          <span class="workspace-detail-memory-text">${this.esc(learning?.text || '')}</span>
        </div>
        <div class="workspace-detail-memory-entry-foot">
          <span class="workspace-detail-memory-prov">assistant-approved · ${this.esc(learning?.confidence || '')} · ${evidence.length} evidence</span>
          <details><summary>Evidence</summary><ul>${evidenceItems}</ul></details>
        </div>
      </article>`;
  }

  entryRowHtml(entry, index) {
    const kind = memoryEntryKind(entry);
    if (kind === 'managed') return this.managedEntryHtml(entry, index);
    const type = this.esc(entry?.type || 'fact');
    // A copy of a global fact is ordinary memory; it no longer follows the
    // global fact, so say where it came from instead of its raw provenance.
    const origin = kind === 'global_copy' ? 'copied from global' : entry?.provenance;
    const meta = [origin, entry?.date]
      .filter(Boolean)
      .map(v => this.esc(v))
      .join(' · ');
    // Dropped by the prompt budget (FR17): said in words, not only by the
    // muted badge and rule; edit, delete and promote stay so it can be pruned.
    const dropped = entry?.in_prompt === false;
    const classes = [
      'workspace-detail-memory-entry',
      kind === 'global_copy' ? 'is-global-copy' : '',
      dropped ? 'is-not-in-prompt' : ''
    ]
      .filter(Boolean)
      .join(' ');
    return `
      <article class="${classes}" data-index="${index}">
        <div class="workspace-detail-memory-entry-main">
          <span class="workspace-detail-memory-badge workspace-detail-memory-badge-${type}">${type}</span>
          <span class="workspace-detail-memory-text">${this.esc(entry?.text || '')}</span>
        </div>
        <div class="workspace-detail-memory-entry-foot">
          <span class="workspace-detail-memory-prov">${[
            dropped
              ? '<span class="workspace-detail-memory-dropped">not shown to agents</span>'
              : '',
            meta
          ]
            .filter(Boolean)
            .join(' · ')}</span>
          <span class="workspace-detail-memory-actions">
            ${entry?.can_make_rule ? `<button type="button" class="workspace-detail-memory-action" data-action="make-rule" data-index="${index}">Make it a rule</button>` : ''}
            ${kind === 'ordinary' ? this.promoteActionHtml(index) : ''}
            <button type="button" class="workspace-detail-memory-action" data-action="edit" data-index="${index}">Edit</button>
            <button type="button" class="workspace-detail-memory-action is-danger" data-action="delete" data-index="${index}">Delete</button>
          </span>
        </div>
      </article>`;
  }

  editRowHtml(entry, index) {
    const options = MEMORY_TYPES.map(
      t => `<option value="${t}"${t === (entry?.type || 'fact') ? ' selected' : ''}>${t}</option>`
    ).join('');
    return `
      <article class="workspace-detail-memory-entry is-editing" data-index="${index}">
        <div class="workspace-detail-memory-edit">
          <select class="form-select workspace-detail-memory-type" data-edit-type="${index}" aria-label="Entry type">${options}</select>
          <input type="text" class="form-control workspace-detail-memory-input" data-edit-text="${index}" maxlength="500" value="${this.esc(entry?.text || '')}" aria-label="Entry text">
        </div>
        <div class="workspace-detail-memory-entry-foot">
          <span class="workspace-detail-memory-prov">${this.esc(entry?.provenance || '')}</span>
          <span class="workspace-detail-memory-actions">
            <button type="button" class="workspace-detail-memory-action" data-action="save" data-index="${index}">Save</button>
            <button type="button" class="workspace-detail-memory-action" data-action="cancel" data-index="${index}">Cancel</button>
          </span>
        </div>
      </article>`;
  }

  // The list is rebuilt from a string, so the control that was focused is
  // replaced and focus falls to <body>. Inside the Memory station's modal that
  // would also lose Escape and the focus trap, so focus goes back to the first
  // of `selectors` that exists in the list, else to the add input. Focus the
  // user has moved elsewhere is left alone.
  keepFocus(...selectors) {
    if (typeof document === 'undefined') return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const list = this.elements.list;
    const found =
      list && typeof list.querySelector === 'function'
        ? selectors.map(selector => list.querySelector(selector)).find(Boolean)
        : null;
    const target = found || this.elements.addText;
    if (target && typeof target.focus === 'function') target.focus();
  }

  handleListClick(event) {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const proposal = button.closest?.('[data-proposal]');
    if (proposal) {
      const id = proposal.dataset.proposal;
      const url = this.rulesURL(`suggestions/${encodeURIComponent(id)}`);
      switch (button.dataset.action) {
        case 'suggest-edit':
        case 'suggest-cancel':
          this.editingProposal = button.dataset.action === 'suggest-edit' ? id : null;
          this.renderList();
          this.keepFocus('[data-proposal] input');
          return;
        case 'suggest-accept': {
          const input = proposal.querySelector('input');
          void this.ruleMutate('POST', `${url}/accept`, {
            revision: this.revision,
            ...(input ? { text: input.value } : {})
          });
          return;
        }
        case 'suggest-dismiss':
          void this.ruleMutate('DELETE', url, null);
          return;
      }
    }
    // Rules group actions that address no entry.
    switch (button.dataset.action) {
      case 'review-rules':
        void this.reviewRules();
        return;
      case 'rule-add-open':
        if (rulesGroup(this.entries, this.rules).full) {
          this.ruleNotice = { message: RULES_FULL_SENTENCE };
          this.renderList();
          this.keepFocus('[data-action="rule-add-open"]');
          return;
        }
        this.ruleAdding = true;
        this.ruleEditingIndex = -1;
        this.ruleNotice = null;
        this.renderList();
        this.keepFocus('[data-rule-text="new"]');
        return;
      case 'rule-add-cancel':
        this.ruleAdding = false;
        this.renderList();
        this.keepFocus('[data-action="rule-add-open"]');
        return;
      case 'rules-reload':
        void this.load();
        return;
      default:
        break;
    }
    const index = Number(button.dataset.index);
    if (!Number.isInteger(index)) return;
    switch (button.dataset.action) {
      case 'rule-edit':
        this.ruleEditingIndex = index;
        this.ruleAdding = false;
        this.ruleNotice = null;
        this.renderList();
        this.keepFocus(`[data-rule-text="${index}"]`);
        return;
      case 'rule-cancel':
        this.ruleEditingIndex = -1;
        this.renderList();
        this.keepFocus(`[data-action="rule-edit"][data-index="${index}"]`);
        return;
      case 'rule-remove':
        void this.removeRule(index);
        return;
      case 'rule-approve':
        void this.approveRule(index);
        return;
      case 'make-rule':
        void this.makeRule(index);
        return;
      default:
        break;
    }
    const promoteButton = `[data-action="promote"][data-index="${index}"]`;
    const editButton = `[data-action="edit"][data-index="${index}"]`;
    switch (button.dataset.action) {
      case 'edit':
        this.editingIndex = index;
        this.promotingIndex = -1;
        this.renderList();
        this.keepFocus(`[data-edit-text="${index}"]`);
        break;
      case 'cancel':
        this.editingIndex = -1;
        this.renderList();
        this.keepFocus(editButton);
        break;
      case 'promote':
        if (!this.globalMemory?.available) {
          this.notice = {
            message: this.globalMemory?.message || 'Global memory is unavailable.',
            href: this.globalMemory?.setup_href || '/',
            label: 'Go to Home'
          };
        } else {
          this.promotingIndex = index;
          this.editingIndex = -1;
        }
        this.renderList();
        this.keepFocus(`[data-promote-text="${index}"]`, promoteButton);
        break;
      case 'promote-cancel':
        this.promotingIndex = -1;
        this.renderList();
        this.keepFocus(promoteButton, editButton);
        break;
      case 'promote-confirm':
        this.promoteEntry(index);
        break;
      case 'save':
        this.saveEdit(index);
        break;
      case 'delete':
        this.deleteEntry(index);
        break;
      default:
        break;
    }
  }

  async addEntry() {
    const text = (this.elements.addText?.value || '').trim();
    const type = this.elements.addType?.value || 'fact';
    if (!text) return;
    await this.mutate(
      'POST',
      `/api/workspaces/${encodeURIComponent(this.workspaceId)}/memory/entries`,
      { text, type },
      () => {
        if (this.elements.addText) this.elements.addText.value = '';
        if (window.Toast) window.Toast.success('Saved to workspace memory');
      }
    );
  }

  async saveEdit(index) {
    const typeEl = this.elements.list.querySelector(`[data-edit-type="${index}"]`);
    const textEl = this.elements.list.querySelector(`[data-edit-text="${index}"]`);
    const text = (textEl?.value || '').trim();
    const type = typeEl?.value || 'fact';
    if (!text) return;
    await this.mutate(
      'PUT',
      `/api/workspaces/${encodeURIComponent(this.workspaceId)}/memory/entries/${index}`,
      { text, type },
      () => {
        this.editingIndex = -1;
        if (window.Toast) window.Toast.success('Memory entry updated');
      }
    );
    this.keepFocus(`[data-action="edit"][data-index="${index}"]`);
  }

  async deleteEntry(index) {
    await this.mutate(
      'DELETE',
      `/api/workspaces/${encodeURIComponent(this.workspaceId)}/memory/entries/${index}`,
      null,
      () => {
        if (window.Toast) window.Toast.info('Memory entry removed');
      }
    );
    // The entry that took its place, else the one before it.
    this.keepFocus(
      `[data-action="edit"][data-index="${index}"]`,
      `[data-action="edit"][data-index="${index - 1}"]`
    );
  }

  // promoteEntry copies one entry into global memory as an approved fact. The
  // workspace entry is unchanged, so the list itself needs no refresh.
  async promoteEntry(index) {
    const categoryEl = this.elements.list.querySelector(`[data-promote-category="${index}"]`);
    const textEl = this.elements.list.querySelector(`[data-promote-text="${index}"]`);
    const text = (textEl?.value || '').trim();
    const category = categoryEl?.value || defaultPromoteCategory(this.entries[index]?.type);
    if (!text) return;
    try {
      const response = await fetch(
        `/api/workspaces/${encodeURIComponent(this.workspaceId)}/memory/entries/${index}/promote`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, category })
        }
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (payload?.code === 'global_memory_unavailable') {
          this.notice = {
            message: payload.message,
            href: this.globalMemory?.setup_href || '/',
            label: 'Go to Home'
          };
          this.promotingIndex = -1;
          this.renderList();
          this.keepFocus('.workspace-detail-memory-notice a');
          return;
        }
        throw new Error(
          payload?.message || payload?.error?.message || `Request failed (${response.status})`
        );
      }
      this.notice = {
        message: payload.message || 'Promoted to global memory.',
        href: payload.href || PROFILE_GLOBAL_MEMORY,
        label: 'Review on your Profile'
      };
      this.promotingIndex = -1;
      this.renderList();
      this.keepFocus(
        '.workspace-detail-memory-notice a',
        `[data-action="edit"][data-index="${index}"]`
      );
      if (window.Toast) window.Toast.success(this.notice.message);
    } catch (error) {
      if (window.Toast) window.Toast.error(error.message || 'Promote to global memory failed');
    }
  }

  // handleRuleSubmit saves the Rules group's add or edit form.
  handleRuleSubmit(event) {
    const form = event.target?.closest?.('[data-rule-form]');
    if (!form) return;
    event.preventDefault();
    if (form.dataset.ruleForm === 'add') {
      const text = (form.querySelector('[data-rule-text="new"]')?.value || '').trim();
      if (text) void this.addRule(text);
      return;
    }
    const index = Number(form.dataset.index);
    if (!Number.isInteger(index)) return;
    const text = (form.querySelector(`[data-rule-text="${index}"]`)?.value || '').trim();
    if (text) void this.saveRule(index, text);
  }

  // handleRuleInput keeps a rule input's character count current (FR18).
  handleRuleInput(event) {
    const input = event.target;
    const key = input?.dataset?.ruleText;
    if (key === undefined) return;
    const counter = this.elements.list?.querySelector?.(`[data-rule-count="${key}"]`);
    if (counter) {
      counter.textContent = ruleCharCount(
        input.value,
        rulesGroup(this.entries, this.rules).maxChars
      );
    }
  }

  rulesURL(suffix = '') {
    return `/api/workspaces/${encodeURIComponent(this.workspaceId)}/memory/${suffix}`;
  }

  async addRule(text) {
    const ok = await this.ruleMutate('POST', this.rulesURL('rules'), {
      text,
      revision: this.revision
    });
    if (!ok) return;
    this.ruleAdding = false;
    this.renderList();
    this.keepFocus('[data-action="rule-add-open"]');
    if (window.Toast) window.Toast.success('Rule added');
  }

  async saveRule(index, text) {
    const ok = await this.ruleMutate('PUT', this.rulesURL(`rules/${index}`), {
      text,
      revision: this.revision
    });
    if (!ok) return;
    this.ruleEditingIndex = -1;
    this.renderList();
    this.keepFocus(`[data-action="rule-edit"][data-index="${index}"]`);
    if (window.Toast) window.Toast.success('Rule updated');
  }

  async removeRule(index) {
    const url = this.rulesURL(`rules/${index}?revision=${encodeURIComponent(this.revision)}`);
    if (!(await this.ruleMutate('DELETE', url, null))) return;
    this.ruleEditingIndex = -1;
    this.renderList();
    this.keepFocus('[data-action="rule-add-open"]');
    if (window.Toast) window.Toast.info('Rule removed');
  }

  async approveRule(index) {
    if (
      !(await this.ruleMutate('POST', this.rulesURL(`rules/${index}/approve`), {
        revision: this.revision
      }))
    )
      return;
    this.keepFocus(
      `[data-action="rule-edit"][data-index="${index}"]`,
      '[data-action="rule-add-open"]'
    );
    if (window.Toast) window.Toast.success('Rule approved');
  }

  async makeRule(index) {
    if (
      !(await this.ruleMutate('POST', this.rulesURL(`entries/${index}/make-rule`), {
        revision: this.revision
      }))
    )
      return;
    this.keepFocus(
      `[data-action="rule-edit"][data-index="${index}"]`,
      '[data-action="rule-add-open"]'
    );
    if (window.Toast) window.Toast.success('Made it a rule');
  }

  // ruleMutate sends one rule action with the revision the page loaded. A
  // refusal is said in the Rules group (with Reload when the file changed
  // since the page loaded it, FR22) and nothing on the page changes.
  async ruleMutate(method, url, body) {
    try {
      const options = { method, headers: { 'Content-Type': 'application/json' } };
      if (body) options.body = JSON.stringify(body);
      const response = await fetch(url, options);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const code = payload?.error?.code || payload?.code || '';
        const message =
          payload?.error?.message || payload?.message || `Request failed (${response.status})`;
        this.ruleNotice = {
          message,
          reload: code === 'memory_changed' || code === 'proposal_gone'
        };
        this.renderList();
        this.keepFocus(
          '.workspace-detail-memory-rule-notice button',
          '[data-action="rule-add-open"]'
        );
        return false;
      }
      this.applyPayload(payload);
      this.promotingIndex = -1;
      this.editingIndex = -1;
      this.ruleNotice = null;
      this.render();
      return true;
    } catch (error) {
      this.ruleNotice = { message: error?.message || 'The rule was not saved.' };
      this.renderList();
      return false;
    }
  }

  // mutate performs a memory mutation, refreshes from the authoritative
  // response, and re-renders. onSuccess runs before re-render.
  async mutate(method, url, body, onSuccess) {
    try {
      const options = { method, headers: { 'Content-Type': 'application/json' } };
      if (body) options.body = JSON.stringify(body);
      const response = await fetch(url, options);
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(
          payload?.error?.message || payload?.message || `Request failed (${response.status})`
        );
      }
      this.applyPayload(await response.json());
      // Indexes may have shifted; never keep a promote form on another entry.
      this.promotingIndex = -1;
      if (typeof onSuccess === 'function') onSuccess();
      this.render();
    } catch (error) {
      if (window.Toast) window.Toast.error(error.message || 'Memory update failed');
    }
  }
}
