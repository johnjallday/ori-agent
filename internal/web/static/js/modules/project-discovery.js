// An invitation is a preference, never authority to search. Keep the current
// Home's everyday workspace IDs in the tab, so visiting any other detail page
// leaves no record here. No folder names, paths, or scan results are stored.
const tabKey = 'ori.projects.everyday.v1';
export const discoveryPreference = hq => `ori.projects.later.v1.${hq}`;
const dismissed = new Set();
const everyday = new Set(['desktop', 'documents', 'downloads']);

function readTab() {
  const tab = JSON.parse(sessionStorage.getItem(tabKey));
  return tab?.hq && Array.isArray(tab.ids) ? tab : null;
}

export function inviteToDiscover(hq, workspaces) {
  if (!hq || dismissed.has(hq)) return false;
  try {
    if (localStorage.getItem(discoveryPreference(hq)) === '1') return false;
    const ids = workspaces
      .filter(ws => everyday.has(ws.everyday_folder) || everyday.has(ws.quick_setup_ready_folder))
      .map(ws => ws.id)
      .filter(Boolean);
    const tab = readTab();
    const visited = tab?.hq === hq && ids.includes(tab.visited) ? tab.visited : '';
    if (
      tab?.hq !== hq ||
      tab.visited !== visited ||
      JSON.stringify(tab.ids) !== JSON.stringify(ids)
    )
      sessionStorage.setItem(tabKey, JSON.stringify({ hq, ids, visited }));
    return Boolean(visited);
  } catch {
    // If browser storage is unavailable, Add workspace still works.
    return false;
  }
}

function rememberVisit(ids, hq) {
  try {
    const tab = readTab();
    if (!tab || (hq && tab.hq !== hq)) return;
    const visited = ids.find(id => tab.ids.includes(id));
    if (visited && tab.visited !== visited)
      sessionStorage.setItem(tabKey, JSON.stringify({ ...tab, visited }));
  } catch {
    // The hint is optional.
  }
}

export function visitedEverydayWorkspace(pageID, workspace) {
  if (pageID && workspace?.id === pageID) rememberVisit([pageID]);
}

export function readEverydayReport(hq, places) {
  if (hq && Array.isArray(places))
    rememberVisit(
      places.filter(row => row.state === 'done').map(row => row.workspace_id),
      hq
    );
}

export function deferDiscovery(hq) {
  if (!hq) return;
  dismissed.add(hq);
  try {
    localStorage.setItem(discoveryPreference(hq), '1');
  } catch {
    // Still dismissed for this page.
  }
}
