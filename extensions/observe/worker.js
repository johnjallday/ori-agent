import { classify, eligibleSite, sites } from './rules.js';
import { connect } from './bridge.js';

let pending;
function cancel() {
  pending?.controller.abort();
  pending = null;
}

// Keep no tab snapshot or address during dwell. Re-read the active tab and
// classify only after Ori authenticates and authorizes this category.
async function current(classifying) {
  const win = await chrome.windows.getLastFocused();
  if (!win.focused || win.incognito || win.type !== 'normal') return null;
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  if (!tab || tab.incognito || tab.status !== 'complete' || tab.discarded) return null;
  const site = eligibleSite(tab.url);
  return site && { id: tab.id, site, topic: classifying ? classify(tab.url)?.topic : null };
}

async function observe(attempt) {
  const { signal } = attempt.controller;
  const { pairing } = await chrome.storage.local.get('pairing');
  if (!pairing || signal.aborted) return;
  const visit = await current(false);
  if (!visit || signal.aborted) return;
  attempt.id = visit.id;
  const authorized = async () =>
    (await chrome.permissions.contains({ origins: [visit.site] })) &&
    (await chrome.idle.queryState(60)) === 'active' &&
    !signal.aborted;
  if (!(await authorized())) return;
  await connect(pairing, signal, {
    category: visit.site === sites[0] ? 'web' : 'python',
    async topic() {
      if (!(await authorized())) return null;
      const now = await current(true);
      if (now?.id !== visit.id || now.site !== visit.site) return null;
      return now.topic;
    }
  });
}

function start(id, windowId) {
  cancel();
  pending = { controller: new AbortController(), id, windowId };
  void observe(pending).catch(() => {});
}
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
chrome.tabs.onActivated.addListener(({ tabId, windowId } = {}) => {
  if (pending?.windowId == null || pending.windowId === windowId) start(tabId, windowId);
});
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (!tab.active || (pending?.windowId != null && pending.windowId !== tab.windowId)) return;
  if (change.status === 'loading' || change.url) cancel();
  if (change.status === 'complete' || (change.url && tab.status === 'complete'))
    start(id, tab.windowId);
});
chrome.tabs.onRemoved.addListener(id => {
  if (pending?.id === id) cancel();
});
chrome.windows.onFocusChanged.addListener(id =>
  id === chrome.windows.WINDOW_ID_NONE ? cancel() : start(null, id)
);
chrome.idle.onStateChanged.addListener(cancel);
chrome.permissions.onRemoved.addListener(cancel);
chrome.storage.onChanged.addListener(cancel);
