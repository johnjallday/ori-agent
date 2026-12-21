// Page-local projection of Files' asking-files read. Keep display facts, never
// the signed selections: only Files' fresh listing at the press can start work.
import { loadLinkedPage } from './home-tree-sources.js';

export const asksAboutDownloads = view =>
  view?.asks_where === true && ['reported', 'kept', 'set_up'].includes(view.state);
export const askingRows = rows => rows.filter(row => row.meta?.asks);

export function downloadsAnswer(page) {
  const rows = askingRows(page.rows);
  const count = rows.length;
  return {
    count,
    reviewed: !!page.reviewed,
    partial: !!page.partial,
    ...(page.readOnly ? { readOnly: true } : {}),
    heading: `${count} ${page.reviewed ? 'new' : 'loose'} file${count === 1 ? '' : 's'}${page.partial ? ' · partial' : ''}`,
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

// Downloads the person asked Ori not to list by itself. Nothing is counted
// until they open it.
export const UNREAD = Object.freeze({ unread: true });

// A link entering its finished state starts one read, not one per look poll.
// A report open always reads again. Out-of-order completions use the newer
// answer; removing a link (or leaving the workspace) drops in-flight reads.
// mayList says whether reads nobody asked for may happen: undefined is not
// known yet, and waits. confirm asks again first where that answer may be old.
export function downloadsAnswers(
  workspaceId,
  fetchImpl,
  changed,
  mayList = () => true,
  confirm = null
) {
  const links = new Map();
  let references = [];
  let reports = [];
  let allowed = mayList();
  const unasked = read => {
    if (!confirm) return read();
    void confirm().then(may => may && allowed && read());
  };
  function begin(link) {
    if (allowed) return unasked(() => void refresh(link));
    if (allowed === undefined) return;
    const slot = links.get(link);
    slot.request = null;
    if (slot.answer === UNREAD) return;
    slot.answer = UNREAD;
    changed?.(link);
  }
  function sync() {
    const eligible = new Set([...references, ...reports]);
    for (const link of links.keys()) if (!eligible.has(link)) links.delete(link);
    for (const link of eligible) {
      if (links.has(link)) continue;
      links.set(link, {});
      begin(link);
    }
  }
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
        if (differs) changed?.(link);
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
      reports = views.filter(asksAboutDownloads).map(view => view.link);
      sync();
    },
    directories(dirs) {
      references = (dirs || [])
        .filter(dir => dir.downloads && !dir.missing && !dir.internal && !dir.on_map)
        .map(dir => dir.id);
      sync();
    },
    refreshDirectories() {
      if (!allowed || globalThis.document?.hidden) return;
      unasked(() => {
        for (const link of references)
          if (!globalThis.document?.hidden && links.has(link)) void refresh(link);
      });
    },
    /** The person chose when Ori lists Downloads: start over from there. */
    modeChanged() {
      const may = mayList();
      if (may === allowed) return;
      allowed = may;
      for (const link of links.keys()) begin(link);
    },
    clear: () => links.clear()
  };
}
