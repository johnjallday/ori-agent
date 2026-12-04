/**
 * workspace-url-state.js
 *
 * Isolated, unit-testable URL/history helpers for the workspace detail page
 * (PRD section F, FR80-FR96). Pure functions only — no DOM/window access —
 * so parsing, sanitizing, and diffing can be exercised from fixtures. The
 * caller (workspace-command.js) is responsible for reading `location.search`,
 * calling `history.pushState`/`replaceState`, and re-rendering.
 *
 * Canonical query params (FR80-81): `mode` (map|files|details|dashboard|plugin:<id>, replaces the retired
 * `view` param), `panel` (`tasks` or `backlog` — PRD workspace-backlog FR59:
 * the global Workspace Map's owning-workspace deep link opens the Backlog
 * drawer this way), `task` (the selected item ID within whichever drawer
 * `panel` names), `agent`, and an optional `run`. Per the group-1 backend
 * audit, execution monitoring is TASK-ID-KEYED (there is no separate run-ID
 * surfaced to the frontend yet), so `run` is treated as a task ID naming
 * which tracked run the tray should show — documented here rather than
 * invented silently. `role` asks the page to open one empty role's setup form
 * once (the group creator lands on a group this way); it is consumed, never
 * kept as view state.
 */

// `dashboard` names a user-authored dashboard view, which exists only for
// workspaces that have one. This module is pure and has no way to check that,
// so it accepts the value as well-formed and leaves availability to the caller
// (workspace-command.js normalizeCommandViewMode), which falls back to details
// when the workspace has no dashboard. Tickets keeps its existing `ticket` /
// `tickets` vocabulary, not a new mode value; workspace-ticket-url-state.js
// bridges that owner's presentation into the shared history.
export const MODE = Object.freeze({
  MAP: 'map',
  FILES: 'files',
  DETAILS: 'details',
  DASHBOARD: 'dashboard'
});
const VALID_MODES = new Set(Object.values(MODE));

// A plugin's dashboard tab is the mode `plugin:<plugin id>`: a plugin ships at
// most one dashboard, so its id names the tab. Like `dashboard`, the value is
// only checked for shape here; whether this workspace has that plugin's
// dashboard is the caller's decision once the surface catalog has answered.
const PLUGIN_DASHBOARD_MODE = /^plugin:[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const MAX_PLUGIN_DASHBOARD_MODE = 'plugin:'.length + 64;

/** Whether a mode names a plugin's dashboard tab (shape only). */
export function isPluginDashboardMode(mode) {
  const value = String(mode || '');
  return value.length <= MAX_PLUGIN_DASHBOARD_MODE && PLUGIN_DASHBOARD_MODE.test(value);
}

/** The mode for one plugin's dashboard tab, or '' for a malformed plugin id. */
export function pluginDashboardMode(pluginId) {
  const mode = 'plugin:' + String(pluginId || '');
  return isPluginDashboardMode(mode) ? mode : '';
}

function validMode(mode) {
  return VALID_MODES.has(mode) || isPluginDashboardMode(mode);
}
// `settings` opens the Manager Settings surface. It is here because pages link
// to it (setup receipts, the Home's knowledge rows, the folder capability
// actions): a link that gets sanitized away lands the user on the workspace
// with a confusing "some link details were out of date" toast and no settings
// in sight.
const VALID_PANELS = new Set(['tasks', 'backlog', 'settings']);
// Panels a capability console owns on the same page: File Janitor's console
// (`?panel=file-janitor`, its History deep link from Today) and Calendar Ops'
// (`?panel=calendar`), and Backup & Recovery (`?panel=backup-recovery`).
// Those consoles capture their own query before async initialization. They are
// not this page's drawers, so they are neither applied nor reported as stale.
// The same holds for Calendar Ops' meeting deep link from Today and the Daily
// Brief (`&event=<id>&calendar=<id>`): those params are not parsed here, so
// they are never reported as stale either. Serialization preserves their
// parameters while updating only Command-owned view state.
// `?panel=assistant` is the assistant drawer's: it opens on the workspace's
// entry agent and removes the param itself once it has opened. `?panel=songs`
// (with optional `song` and `tab`) is a Home's Songs dialog (home-songs.js),
// which also removes its params once it has opened.
const CONSOLE_PANELS = new Set([
  'file-janitor',
  'calendar',
  'backup-recovery',
  'assistant',
  'songs'
]);

/** Parse a query string (with or without a leading `?`) into raw URL state. */
export function parseWorkspaceURLState(search) {
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  const mode = params.get('mode');
  return {
    mode: mode && validMode(mode) ? mode : null,
    panel: params.get('panel') || '',
    task: params.get('task') || '',
    agent: params.get('agent') || '',
    run: params.get('run') || '',
    role: params.get('role') || ''
  };
}

/** Serialize state back into a query string (no leading `?`). Omits empty/null fields. */
export function serializeWorkspaceURLState(state) {
  const params = new URLSearchParams();
  const s = state || {};
  if (s.mode && validMode(s.mode)) params.set('mode', s.mode);
  if (s.panel) params.set('panel', s.panel);
  if (s.task) params.set('task', s.task);
  if (s.agent) params.set('agent', s.agent);
  if (s.run) params.set('run', s.run);
  if (s.role) params.set('role', s.role);
  return params.toString();
}

/**
 * Sanitize state against the currently loaded workspace (FR91): unknown,
 * stale, deleted, or unauthorized values are dropped rather than applied.
 * `context` supplies the authoritative sets to validate against.
 *
 * @param {object} state
 * @param {{validTaskIds?: Iterable<string>, validAgentKeys?: Iterable<string>, validRunTaskIds?: Iterable<string>, validBacklogIds?: Iterable<string>, validRoleIds?: Iterable<string>}} context
 * @returns {{state: object, dropped: string[]}} the sanitized state and which fields were dropped (for a concise notice).
 */
export function sanitizeWorkspaceURLState(state, context = {}) {
  const validTaskIds = new Set(context.validTaskIds || []);
  const validAgentKeys = new Set(context.validAgentKeys || []);
  const validRunTaskIds = new Set(context.validRunTaskIds || validTaskIds);
  const validBacklogIds = new Set(context.validBacklogIds || []);
  const validRoleIds = new Set(context.validRoleIds || []);
  const s = state || {};
  const dropped = [];
  const out = { mode: s.mode || null, panel: '', task: '', agent: '', run: '', role: '' };

  if (s.panel && VALID_PANELS.has(s.panel)) out.panel = s.panel;
  else if (s.panel && !CONSOLE_PANELS.has(s.panel)) dropped.push('panel');

  // `task` names the selected item within whichever drawer `panel` opens —
  // validate it against that drawer's own ID set (tasks and backlog items
  // are disjoint since Ready+ excludes Backlog, FR40).
  const taskIdSet = out.panel === 'backlog' ? validBacklogIds : validTaskIds;
  if (s.task && taskIdSet.has(s.task)) out.task = s.task;
  else if (s.task) dropped.push('task');

  if (s.agent && validAgentKeys.has(s.agent)) out.agent = s.agent;
  else if (s.agent) dropped.push('agent');

  if (s.run && validRunTaskIds.has(s.run)) out.run = s.run;
  else if (s.run) dropped.push('run');

  // `role` names one role in the loaded roster whose setup form should open
  // (the group creator's landing link). It is a one-shot request, not view
  // state: the page opens it at most once and removes it from the URL.
  if (s.role && validRoleIds.has(s.role)) out.role = s.role;
  else if (s.role) dropped.push('role');

  // panel=tasks without a valid task is still a meaningful "drawer open" state
  // (FR82 requires panel+task together only to restore the PREVIEW, not to
  // gate opening the drawer itself).
  return { state: out, dropped };
}

/** Whether two (sanitized) states are equivalent for history-entry purposes (FR86). */
export function statesEqual(a, b) {
  const x = a || {};
  const y = b || {};
  return (
    (x.mode || null) === (y.mode || null) &&
    (x.panel || '') === (y.panel || '') &&
    (x.task || '') === (y.task || '') &&
    (x.agent || '') === (y.agent || '') &&
    (x.run || '') === (y.run || '') &&
    (x.role || '') === (y.role || '')
  );
}

/**
 * Resolve the effective mode: URL wins; otherwise the local preference; else
 * the default (FR85).
 */
export function resolveEffectiveMode(urlMode, localPreferenceMode, defaultMode = MODE.DETAILS) {
  if (urlMode && validMode(urlMode)) return urlMode;
  if (localPreferenceMode && validMode(localPreferenceMode)) return localPreferenceMode;
  return defaultMode;
}

/**
 * Build the safe, same-origin return target embedded in a task-page link
 * (FR92). Only ever a relative path scoped to this workspace — never an
 * absolute URL or another workspace's route, so it can't become an open
 * redirect vector.
 */
export function buildReturnTarget(workspaceSlug, state) {
  const slug = String(workspaceSlug || '').trim();
  if (!slug) return '';
  const query = serializeWorkspaceURLState(state);
  const path = '/workspaces/' + encodeURIComponent(slug);
  return query ? path + '?' + query : path;
}

/**
 * Validate a return-target string before navigating to it (FR93): must be a
 * relative, same-workspace `/workspaces/{slug}` path — reject absolute URLs,
 * protocol-relative (`//host`) links, and any other workspace's route.
 */
export function isSafeReturnTarget(raw, workspaceSlug) {
  const value = String(raw || '');
  const slug = String(workspaceSlug || '').trim();
  if (!value || !slug) return false;
  if (!value.startsWith('/')) return false; // rejects absolute URLs and bare hosts
  if (value.startsWith('//')) return false; // rejects protocol-relative URLs
  const expectedPrefix = '/workspaces/' + encodeURIComponent(slug);
  return (
    value === expectedPrefix ||
    value.startsWith(expectedPrefix + '?') ||
    value.startsWith(expectedPrefix + '/')
  );
}

/**
 * Build the full path+query for the workspace detail page from a state object,
 * given the current pathname (used for pushState/replaceState targets).
 */
export function buildWorkspaceURL(pathname, state, search = '', hash = '') {
  const params = new URLSearchParams(search);
  const consolePanel = CONSOLE_PANELS.has(params.get('panel')) && !state?.panel;
  for (const key of ['mode', 'task', 'agent', 'run', 'role']) params.delete(key);
  if (!consolePanel) params.delete('panel');
  for (const [key, value] of new URLSearchParams(serializeWorkspaceURLState(state))) {
    params.set(key, value);
  }
  const query = params.toString();
  return (query ? pathname + '?' + query : pathname) + hash;
}
