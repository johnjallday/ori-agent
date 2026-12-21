import { report, validPairing } from './bridge.js';

// Exchanges still open, so that disconnecting here ends them too.
const open = new Set();

// A finished download is one exchange at most, now or never. Nothing is kept
// for later, retried, or looked for in Chrome's download history: Chrome is
// asked about this one download, by its id, and nothing else.
export async function finished(id) {
  const { pairing } = await chrome.storage.local.get('pairing');
  if (!validPairing(pairing)) return;
  const [item] = await chrome.downloads.search({ id });
  if (!item || item.incognito || item.state !== 'complete' || item.exists === false) return;
  if (typeof item.filename !== 'string' || !item.filename.startsWith('/')) return;
  const controller = new AbortController();
  open.add(controller);
  try {
    await report(pairing, item.filename, controller.signal);
  } catch {
    // Refused, interrupted or Ori is not running: the download is not reported.
  } finally {
    open.delete(controller);
  }
}

chrome.downloads.onChanged.addListener(delta => {
  if (delta?.state?.current === 'complete') void finished(delta.id).catch(() => {});
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !('pairing' in changes)) return;
  for (const controller of open) controller.abort();
});
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
