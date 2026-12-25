import { workspacePageURL } from './workspace-routes.js';

const INTENT_KEYS = [
  'update',
  'update_workspace',
  'update_session',
  'update_lead',
  'update_message'
];
const text = value => String(value ?? '');
const escape = value =>
  text(value).replace(
    /[&<>"']/g,
    char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  );
const hasControl = value =>
  Array.from(value).some(char => {
    const code = char.codePointAt(0);
    return code < 32 || (code >= 127 && code <= 159);
  });
const id = value =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 128 &&
  value.trim() === value &&
  !hasControl(value);
const count = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const known = state => ['ready', 'not_applicable', 'unconfigured'].includes(state);

// URLs carry a one-shot navigation request, never a seen mark or approval. A
// welcome names the saved identity selected here so a replacement lead/thread
// cannot inherit a stale link.
export function workspaceUpdateRoute(data, kind) {
  const slug = data?.folder_slug;
  if (
    !id(data?.workspace_id) ||
    typeof slug !== 'string' ||
    !slug ||
    slug.length > 255 ||
    slug.trim() !== slug ||
    slug === '.' ||
    slug === '..' ||
    /[\\/]/.test(slug) ||
    hasControl(slug)
  )
    return '';
  const welcome = data.welcome;
  if (kind !== 'welcome' || welcome?.state !== 'ready' || welcome.stale) return '';
  const message = welcome.messages?.find(item => !item.seen_at);
  if (!id(welcome.session_id) || !id(welcome.agent_instance_id) || !id(message?.message_id))
    return '';
  const query = new URLSearchParams({
    update: kind,
    update_workspace: data.workspace_id,
    update_session: welcome.session_id,
    update_lead: welcome.agent_instance_id,
    update_message: message.message_id
  });
  return workspacePageURL(slug, [], { search: query });
}

export function parseWorkspaceUpdateIntent(search) {
  const params = new URLSearchParams(search);
  if (!INTENT_KEYS.some(key => params.has(key))) return null;
  const kind = params.get('update');
  const intent = {
    kind,
    workspaceId: params.get('update_workspace'),
    sessionId: params.get('update_session') || '',
    leadId: params.get('update_lead') || '',
    messageId: params.get('update_message') || ''
  };
  const valid =
    INTENT_KEYS.every(key => params.getAll(key).length <= 1) &&
    kind === 'welcome' &&
    id(intent.workspaceId) &&
    id(intent.sessionId) &&
    id(intent.leadId) &&
    id(intent.messageId);
  return valid ? intent : { invalid: true };
}

export function withoutWorkspaceUpdateIntent(search) {
  const params = new URLSearchParams(search);
  for (const key of INTENT_KEYS) params.delete(key);
  return params.toString();
}

export function matchesWorkspaceUpdateIntent(intent, data) {
  if (!intent || intent.invalid || intent.workspaceId !== data?.workspace_id) return false;
  if (intent.kind !== 'welcome') return false;
  const welcome = data.welcome;
  return (
    welcome?.state === 'ready' &&
    !welcome.stale &&
    welcome.session_id === intent.sessionId &&
    welcome.agent_instance_id === intent.leadId &&
    Boolean(welcome.messages?.some(message => message.message_id === intent.messageId))
  );
}

// Ticket and library counts are independent of saved workspace messages.
export function workspaceUpdateSignals(view, { stale = false } = {}) {
  const data = view?.data;
  if (!data || view.state === 'not_found')
    return { state: view?.state || 'loading', signals: [], name: '', workspaceId: '' };
  const name = text(data.name || 'Workspace');
  const fresh = view.state === 'ready' && !view.stale && !stale;
  const signals = [];
  const welcome = data.welcome || {};
  const unread = count(welcome.unread_count);
  if (unread) {
    const current = fresh && welcome.state === 'ready' && !welcome.stale;
    const from = welcome.agent_name ? ` from ${welcome.agent_name}` : '';
    const spoken = `${unread} unread ${unread === 1 ? 'message' : 'messages'}${from}. Open the saved conversation.`;
    signals.push({
      kind: 'welcome',
      text: current ? 'New message' : 'New message · last known',
      label: `${name}: ${spoken}${current ? '' : ' Last known; refresh to confirm.'}`,
      route: current ? workspaceUpdateRoute(data, 'welcome') : '',
      stale: !current
    });
  }
  return {
    workspaceId: data.workspace_id,
    name,
    signals,
    state: fresh && known(welcome.state) ? 'ready' : 'unavailable'
  };
}

const TEAM_REPORT_ROUTE = '/?panel=team-report';
const MESSAGES = ['welcome', 'team_report'];

// My HQ's own message: what the person's team found. It is not a lead's welcome,
// and the HQ is not in the workspace updates, so the view is made here.
export function teamReportSignal(hq, name = 'My HQ') {
  return {
    workspaceId: hq,
    name,
    state: 'ready',
    signals: [
      {
        kind: 'team_report',
        text: 'New message',
        label: `${name}: your assistant has a message about what your team found. Open it.`,
        route: TEAM_REPORT_ROUTE,
        stale: false
      }
    ]
  };
}

// Hosts place this outside existing buttons (Map) or inside a non-button row
// (Tree). Text-only stale observations never carry a destination. Keyed hosts
// can preserve focused controls and avoid repainting unchanged labels.
export function safeSignalRoute(view, signal) {
  if (signal.kind === 'team_report') return signal.route === TEAM_REPORT_ROUTE ? signal.route : '';
  if (typeof signal.route !== 'string' || !/^\/workspaces\/[^/?#]+\?/.test(signal.route)) return '';
  const parsed = new URL(signal.route, 'https://ori.invalid');
  const intent = parseWorkspaceUpdateIntent(parsed.search);
  return parsed.origin === 'https://ori.invalid' &&
    /^\/workspaces\/[^/]+$/.test(parsed.pathname) &&
    !parsed.hash &&
    intent &&
    !intent.invalid &&
    intent.workspaceId === view.workspaceId &&
    intent.kind === signal.kind &&
    [...parsed.searchParams.keys()].every(key => INTENT_KEYS.includes(key))
    ? signal.route
    : '';
}

export function renderWorkspaceUpdateSignals(view, { tabIndex = 0 } = {}) {
  if (view?.state === 'unavailable' && !view.signals.length)
    return '<span class="workspace-update-signal is-stale">Updates unavailable</span>';
  return (view?.signals || [])
    .map(signal =>
      safeSignalRoute(view, signal)
        ? `<a class="workspace-update-signal is-${escape(signal.kind)}" href="${escape(signal.route)}" data-workspace-update="${escape(signal.kind)}" data-update-workspace="${escape(view.workspaceId)}" draggable="false" tabindex="${tabIndex === -1 ? '-1' : '0'}" aria-label="${escape(signal.label)}">${escape(signal.text)}</a>`
        : `<span class="workspace-update-signal is-stale" title="${escape(signal.label)}">${escape(signal.text)}</span>`
    )
    .join('');
}

// Map labels live inside its existing tile button, so they must not introduce
// nested links/buttons. Pointer activation and the existing Shift+F10 menu
// expose the same exact routes; the tile's accessible name announces the menu.
export function renderWorkspaceUpdateMapMarkers(view, { ideas = false } = {}) {
  const signals = view?.signals || [];
  if (!signals.length && view?.state === 'unavailable')
    return '<span class="ws-map-update-markers"><span class="workspace-update-signal is-stale">Updates unavailable</span></span>';
  if (!signals.length && !ideas) return '';
  // With an unread message there is room for the bulb alone. A full strip
  // keeps both messages and the tile's menu still offers Ideas.
  const shortcut =
    ideas && signals.length < 2
      ? '<span class="workspace-update-signal" data-map-ideas title="Ideas for you"><i class="bi bi-lightbulb" aria-hidden="true"></i>' +
        (signals.length ? '' : 'Ideas for you') +
        '</span>'
      : '';
  return (
    '<span class="ws-map-update-markers">' +
    signals
      .map(signal => {
        const route = safeSignalRoute(view, signal);
        const label = route && MESSAGES.includes(signal.kind) ? 'Read new message' : signal.text;
        return `<span class="workspace-update-signal${route ? '' : ' is-stale'}"${route ? ` data-map-update-route="${escape(route)}"` : ''} title="${escape(signal.label)}"><span class="ws-map-update-text">${escape(label)}</span></span>`;
      })
      .join('') +
    shortcut +
    '</span>'
  );
}

export function workspaceUpdateBadgeText(page, views = []) {
  const signals = views.flatMap(view => view.signals);
  const message = signals.some(signal => MESSAGES.includes(signal.kind) && !signal.stale);
  const label = [
    message ? 'New message' : '',
    signals.some(signal => signal.stale) ? 'Last known updates' : ''
  ]
    .filter(Boolean)
    .join(' · ');
  if (label) return label;
  if (page?.state === 'unavailable' || views.some(view => view.state === 'unavailable'))
    return 'Updates unavailable';
  return page?.hasMore ? 'More to check' : '';
}

export function renderWorkspaceUpdateSection(page, read) {
  const current = page || { state: 'loading', ids: [] };
  const rows = (current.ids || []).map(id =>
    workspaceUpdateSignals(read(id), { stale: current.stale })
  );
  const shown = rows.filter(row => row.signals.length || row.state === 'unavailable');
  const busy = current.state === 'loading';
  const status =
    current.state === 'unavailable'
      ? 'Workspace updates are unavailable. Previous results may be out of date.'
      : busy
        ? 'Checking workspace messages…'
        : shown.length
          ? 'Open a workspace to read its messages.'
          : 'No pending workspace messages on this page.';
  const list = shown
    .map(
      row =>
        `<li class="cockpit-workspace-update" data-update-row="${escape(row.workspaceId)}"><span class="cockpit-workspace-update-name">${escape(row.name || 'Workspace')}</span><div>${renderWorkspaceUpdateSignals(row)}</div></li>`
    )
    .join('');
  return (
    `<h3>Workspace messages</h3><p class="cockpit-workspace-update-status">${escape(status)}</p>` +
    (list ? `<ul class="cockpit-workspace-update-list">${list}</ul>` : '') +
    `<p class="cockpit-workspace-update-coverage">${current.ids?.length || 0} ${current.ids?.length === 1 ? 'workspace' : 'workspaces'} in this page.${current.hasMore ? ' More workspaces have not been checked yet.' : current.after ? ' End of the workspace list. Earlier pages may still have updates.' : ''}</p>` +
    '<div class="cockpit-workspace-update-controls">' +
    `<button type="button" class="modern-btn modern-btn-secondary modern-btn-sm" data-workspace-updates-refresh${busy ? ' aria-disabled="true"' : ''}>${current.state === 'unavailable' ? 'Retry updates' : 'Refresh updates'}</button>` +
    (current.hasMore
      ? `<button type="button" class="modern-btn modern-btn-secondary modern-btn-sm" data-workspace-updates-more${busy ? ' aria-disabled="true"' : ''}>Check next workspaces</button>`
      : '') +
    (current.after
      ? `<button type="button" class="modern-btn modern-btn-secondary modern-btn-sm" data-workspace-updates-start${busy ? ' aria-disabled="true"' : ''}>First page</button>`
      : '') +
    '</div>'
  );
}

// The existing Map is a classic script. Share the same presenter rather than
// duplicating source/count/route rules there; importing performs no reads.
export const WorkspaceUpdateSignals = {
  view: workspaceUpdateSignals,
  render: renderWorkspaceUpdateSignals,
  renderMap: renderWorkspaceUpdateMapMarkers,
  safeRoute: safeSignalRoute
};
if (typeof window !== 'undefined') window.OriWorkspaceUpdateSignals = WorkspaceUpdateSignals;
