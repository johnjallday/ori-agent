// A handoff is for one destination in this tab. Back/Forward and reload use
// the individual history entry. Never copy a URL, file path or setup intent.
import { isBase, flattenWorkspaceTree } from './workspace-map-snapshot.js';
import { workspaceRootURL } from './workspace-routes.js';
import { isPluginDashboardMode } from './workspace-url-state.js';

const nextKey = 'ori.base.next';
const modeOf = mode =>
  ['details', 'map', 'files', 'tickets', 'dashboard'].includes(mode) || isPluginDashboardMode(mode)
    ? mode
    : 'details';

function cameraOf(value) {
  if (!value) return null;
  const { centerX, centerY, zoom } = value;
  return [centerX, centerY, zoom].every(Number.isFinite) && zoom > 0
    ? { centerX, centerY, zoom }
    : null;
}

export function captureBase(cmd, map) {
  const panel = cmd?.page?.membersPanel;
  const group = panel?.group;
  if (panel?.readFailed || !isBase(group) || group.id !== cmd.workspaceId()) return null;
  const place = { base: group.id, owner: group.owner_user_id, mode: modeOf(cmd.viewMode) };
  if (
    place.mode === 'map' &&
    map?.getScopeGroupId?.() === group.id &&
    map.getLayoutState().status !== 'loading'
  ) {
    if (cmd.selectedAgentKey) place.agent = cmd.selectedAgentKey;
    place.camera = cameraOf(map.getCamera());
    place.selected = map.getSelectedId() || '';
  }
  return place;
}

export function parentPlace(visit, parent) {
  const origin = visit?.origin;
  if (
    !parent?.base ||
    visit?.target !== parent.workspaceId ||
    origin?.base !== parent.id ||
    !parent.owner ||
    origin.owner !== parent.owner
  )
    return null;
  return origin;
}

export function baseURL(parent, origin) {
  const mode = modeOf(origin?.mode);
  const search = mode === 'tickets' ? 'tickets=all' : new URLSearchParams({ mode });
  return workspaceRootURL(parent.slug, { search });
}

// The return trip must still be possible in the live tree. In particular a
// newly unrelated workspace with the old slug cannot inherit the selection.
export function restoreBaseMap(visit, group, members) {
  const place = visit?.place;
  if (
    !isBase(group) ||
    !group.owner_user_id ||
    visit?.target !== group.id ||
    place?.base !== group.id ||
    place.owner !== group.owner_user_id ||
    place.mode !== 'map'
  )
    return null;
  if (visit.child && !flattenWorkspaceTree(group.children).some(row => row.id === visit.child))
    return null;
  if (place.selected && !members.some(row => row.id === place.selected)) return null;
  const camera = cameraOf(place.camera);
  return camera && { camera, selected: place.selected || '' };
}

// A deep link owns the first paint. Command may also have serialized the
// automatically selected agent into this history entry on the way out.
export function canRestoreBaseMap(visit, win) {
  const location = win?.location;
  if (!visit?.place || !location || location.hash || win.history?.state?.musicMap) return false;
  const query = new URLSearchParams(location.search);
  if (query.get('mode') === 'map') query.delete('mode');
  if (visit.place.agent && query.get('agent') === visit.place.agent) query.delete('agent');
  return query.size === 0;
}

export function canAutoStartSetup(page) {
  const row = page.currentDestination;
  return Boolean(
    row &&
    row.id === page.workspaceId &&
    !page.baseVisit &&
    !page.parentGroup?.base &&
    !isBase(row) &&
    !page.workspace?.assistant_program?.link
  );
}

export function takeVisit(id, win) {
  let next;
  try {
    const value = win.sessionStorage.getItem(nextKey);
    win.sessionStorage.removeItem(nextKey);
    next = JSON.parse(value);
  } catch {
    // A failed or blocked handoff cannot establish a first visit. Keep
    // ordinary links usable without falling into template auto-start.
    next = { target: id };
  }
  const saved = win.history?.state?.baseVisit;
  return saved?.target === id ? saved : next?.target === id ? next : null;
}

export function prepareVisit(
  target,
  returning = false,
  page = globalThis.window?.workspaceCommand?.page
) {
  if (!target) return;
  const cmd = globalThis.window?.workspaceCommand;
  const visit = { target };
  if (returning) {
    visit.place = parentPlace(page?.baseVisit, page?.parentGroup);
    visit.child = page?.workspaceId;
  } else {
    visit.origin = captureBase(cmd, globalThis.window?.OriWorkspaceMap);
  }
  try {
    window.sessionStorage.setItem(nextKey, JSON.stringify(visit));
  } catch {
    // The href already carries the requested view.
  }
}

export function receiveVisit(page) {
  const win = window;
  page.baseVisit = takeVisit(page.workspaceId, win);
  if (page.baseVisit) {
    try {
      win.history.replaceState({ ...win.history.state, baseVisit: page.baseVisit }, '');
    } catch {
      // This arrival still has an in-memory origin.
    }
  }
}

export function bindBaseVisits(page) {
  const win = window;
  receiveVisit(page);
  page.listenToPage(document, 'click', event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button) return;
    const link = event.target?.closest?.(
      '[data-base-return], [data-member-id], [data-map-member], [data-files-member]'
    );
    if (link?.hasAttribute('data-base-return')) prepareVisit(page.parentGroup?.id, true);
    else if (link)
      prepareVisit(link.dataset.memberId || link.dataset.mapMember || link.dataset.filesMember);
  });
  page.listenToPage(win, 'pagehide', () => {
    const cmd = win.workspaceCommand;
    if (cmd?.page !== page) return;
    const place = captureBase(cmd, win.OriWorkspaceMap);
    const origin = parentPlace(page.baseVisit, page.parentGroup);
    if (!place && !origin && !page.parentGroup?.base) return;
    const baseVisit = { target: page.workspaceId, place, origin, mode: modeOf(cmd.viewMode) };
    try {
      win.history.replaceState({ ...win.history.state, baseVisit }, '');
    } catch {
      // History writes can be denied during teardown.
    }
  });
  // A change in another tab does not have to emit a signal in this one.
  // Invalidate the old link immediately, before awaiting the new tree.
  const refresh = () => {
    if (document.hidden || !page.workspace) return;
    void page.loadChildren();
    if (win.workspaceCommand?.page === page && win.workspaceCommand.isGroupWorkspace())
      void win.workspaceCommand.handleWorkspacesChanged();
  };
  page.listenToPage(document, 'visibilitychange', refresh);
  page.listenToPage(win, 'focus', refresh);
  page.listenToPage(win, 'pageshow', event => {
    if (event.persisted) refresh();
  });
}
