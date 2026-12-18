import { classify } from './rules.js';
import { connect } from './bridge.js';

let pending;
function cancel() {
  pending?.abort();
  pending = null;
}

async function current() {
  const win = await chrome.windows.getLastFocused();
  if (!win.focused || win.incognito || win.type !== 'normal') return null;
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  if (!tab || tab.incognito || tab.status !== 'complete' || tab.discarded) return null;
  const result = classify(tab.url);
  return result && { id: tab.id, ...result };
}

async function observe(signal) {
  const { pairing } = await chrome.storage.local.get('pairing');
  if (!pairing || signal.aborted) return;
  const visit = await current();
  if (!visit || signal.aborted) return;
  const authorized = async () =>
    (await chrome.permissions.contains({ origins: [visit.site] })) &&
    (await chrome.idle.queryState(60)) === 'active' &&
    !signal.aborted;
  if (!(await authorized())) return;
  await connect(pairing, signal, async () => {
    const now = await current();
    if (now?.id !== visit.id || now.topic !== visit.topic || !(await authorized())) return null;
    return visit.topic;
  });
}

function start() {
  cancel();
  pending = new AbortController();
  // A vanished tab, sleeping worker or unavailable Ori loses this visit.
  void observe(pending.signal).catch(() => {});
}
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
chrome.tabs.onActivated.addListener(start);
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (!tab.active) return;
  if (change.status === 'loading' || change.url) cancel();
  if (change.status === 'complete' || (change.url && tab.status === 'complete')) start();
});
chrome.tabs.onRemoved.addListener(cancel);
chrome.windows.onFocusChanged.addListener(id =>
  id === chrome.windows.WINDOW_ID_NONE ? cancel() : start()
);
chrome.idle.onStateChanged.addListener(cancel);
chrome.permissions.onRemoved.addListener(cancel);
chrome.storage.onChanged.addListener(cancel);
