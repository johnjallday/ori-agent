// Page-local projection of Files' asking-files read. Keep display facts, never
// the signed selections: only Files' fresh listing at the press can start work.
import { loadLinkedPage } from './home-tree-sources.js';

export const asksAboutDownloads = view =>
  view?.asks_where === true && ['reported', 'kept', 'set_up'].includes(view.state);
export const askingRows = rows => rows.filter(row => row.meta?.asks);

export function downloadsAnswer(page, now = Date.now()) {
  const rows = askingRows(page.rows);
  const count = rows.length;
  const undo = page.lastReview?.undo;
  const age = now - Date.parse(undo?.at);
  return {
    recentMove: !!page.lastReview?.moved && !undo?.blocked && age >= 0 && age < 24 * 60 * 60 * 1000,
    count,
    heading: `${count} ${page.reviewed ? 'new' : 'loose'} file${count === 1 ? '' : 's'}`,
    names: rows.slice(0, 6).map(row => row.label),
    sourceName: page.sourceName,
    lastReview: page.lastReview
  };
}

export function downloadNames({ names, count }, limit) {
  const shown = names.slice(0, limit);
  if (count > shown.length) shown.push(`and ${count - shown.length} more`);
  return shown.join(' · ');
}

export function readDownloads(workspaceId, link, fetchImpl) {
  return loadLinkedPage(
    { workspaceId, meta: { dirId: link, path: '' } },
    { asking: true, fetchImpl }
  ).then(downloadsAnswer);
}

// A link entering its finished state starts one read, not one per look poll.
// A report open always reads again. Out-of-order completions use the newer
// answer; removing a link (or leaving the workspace) drops in-flight reads.
export function downloadsAnswers(workspaceId, fetchImpl, changed) {
  const links = new Map();
  function observe(link, reading) {
    const slot = links.get(link);
    if (!slot) return null;
    const request = reading
      .catch(() => null)
      .then(answer => {
        if (links.get(link) !== slot) return null;
        if (slot.request !== request) return slot.request;
        const differs = JSON.stringify(slot.answer) !== JSON.stringify(answer);
        slot.answer = answer;
        if (differs) changed?.();
        return answer;
      });
    slot.request = request;
    return request;
  }
  function refresh(link) {
    if (!links.has(link)) return Promise.resolve(null);
    return observe(link, readDownloads(workspaceId, link, fetchImpl));
  }
  return {
    get: link => links.get(link)?.answer,
    refresh,
    report(link) {
      // A followed Memory run may finish in the dialog before the next look poll.
      if (!links.has(link)) links.set(link, {});
      return refresh(link);
    },
    fromFiles(link, reading) {
      if (links.has(link)) void observe(link, reading.then(downloadsAnswer));
    },
    sync(views) {
      const eligible = new Set(views.filter(asksAboutDownloads).map(view => view.link));
      for (const link of links.keys()) if (!eligible.has(link)) links.delete(link);
      for (const link of eligible)
        if (!links.has(link)) {
          links.set(link, {});
          void refresh(link);
        }
    },
    clear: () => links.clear()
  };
}
