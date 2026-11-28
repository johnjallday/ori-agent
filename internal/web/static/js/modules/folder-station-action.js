// A report may outlive the offer it pictured. Ask only the named workspace's
// read-only progress and review endpoints; never prepare, grant, or scan here.
export async function readStationAction(id, fetchImpl = globalThis.fetch) {
  const url = `/api/workspaces/${encodeURIComponent(id)}/file-janitor/setup-review?station=`;
  const read = async query => {
    const response = await fetchImpl(url + query, { cache: 'no-store' });
    return response.ok ? response.json() : null;
  };
  try {
    const progress = (await read('progress'))?.build;
    if (!progress) return 'unavailable';
    // An explicit stop before install can leave a plot note. It still needs
    // a fresh, complete Build review below; no interrupted operation qualifies.
    if (progress.repair && (progress.part !== 'plot' || progress.operation_id))
      return 'unavailable';
    if (progress.running) return progress.operation_id ? 'building' : 'unavailable';
    if (progress.part === 'open') return 'open';
    if (progress.part !== 'plot' || progress.operation_id) return 'unavailable';
    const review = (await read('build'))?.review;
    return review?.workspace_id === id &&
      review.build_station === true &&
      review.state === 'review' &&
      !review.operation_id
      ? 'build'
      : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

// Watch only while a report or Commander is mounted. Local admission replaces
// Build synchronously; a slow GET cannot redraw it after that press. An active
// build in another tab is followed with GETs only.
export function watchStationAction(id, draw, doc = document, read = readStationAction) {
  let revision = 0;
  let timer;
  let shown;
  const show = action => {
    if (shown === action) return;
    shown = action;
    draw(action);
  };
  const refresh = async event => {
    if (event?.detail?.workspaceId && event.detail.workspaceId !== id) return;
    const token = ++revision;
    clearTimeout(timer);
    if (doc.defaultView?.FileJanitorConsole?.preparingStation?.(id)) {
      show('building');
      return;
    }
    if (shown === 'build') show('checking');
    const action = await read(id);
    if (token !== revision) return;
    show(action);
    if (action === 'building') timer = setTimeout(refresh, 700);
  };
  doc.addEventListener('ori:station-action-changed', refresh);
  doc.addEventListener('ori:capabilities-changed', refresh);
  void refresh();
  return () => {
    revision++;
    clearTimeout(timer);
    doc.removeEventListener('ori:station-action-changed', refresh);
    doc.removeEventListener('ori:capabilities-changed', refresh);
  };
}
