// The manager points to saved entries. A suggestion is never a file choice,
// activation token or permission to create or staff a workspace.
export function mapSongSuggestions(page, items) {
  const matches = new Map(items.filter(i => i.checkable).map(i => [i.id, i]));
  const seen = new Set();
  const picks = [];
  for (const row of page?.rows || []) {
    const p = row.proposal;
    if (row.status !== 'ready' || p?.kind !== 'project_review' || seen.has(p.entry_id)) continue;
    const item = matches.get(p.entry_id);
    if (!item) continue;
    seen.add(item.id);
    picks.push({
      id: item.id,
      name: item.name,
      reason: p.reason,
      agent: p.agent_name,
      file: item.file
    });
  }
  return picks;
}

// Reads only. Leave the owner's ticks and current confirmation alone while
// the bounded post-scan manager turn finishes. Stop polling on close.
export function songSuggestionReader(api, changed) {
  let closed = false,
    timer,
    reads = 0;
  const data = { page: null, message: 'Checking for manager suggestions…' };
  const read = async () => {
    try {
      const [summary, page] = await Promise.all([
        api.request('/summary'),
        api.request('/proposals')
      ]);
      if (closed) return;
      const run = summary?.proposal_run;
      const pending = summary?.digest && (!run || run.status === 'started');
      data.page = page;
      data.message = pending
        ? 'Waiting for your manager’s suggestions. You can also choose songs yourself.'
        : run?.status === 'skipped'
          ? `No manager suggestions for this scan (${String(run.reason || 'unavailable').replaceAll('_', ' ')}). You can choose songs yourself.`
          : 'No current workspace suggestions for these songs. You can choose songs yourself.';
      if (pending && ++reads < 30) timer = setTimeout(read, 2500);
    } catch (_) {
      data.message = 'Manager suggestions could not be read. You can still choose songs yourself.';
    }
    if (!closed) changed();
  };
  return {
    data,
    read,
    close() {
      closed = true;
      clearTimeout(timer);
    }
  };
}
