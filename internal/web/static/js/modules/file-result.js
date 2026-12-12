// A location is a current observation or a last-known one. A receipt is
// deliberately separate: a matching name alone cannot join the two objects.
export function fileFacts(hit, source, capabilities) {
  const offline = source?.state === 'offline';
  const lastKnown = offline || !!hit.last_known;
  const details = [];
  if (lastKnown) {
    const checked = source?.mappedAt ?? source?.mapped_at;
    details.push(
      `${offline ? 'Drive offline' : 'File changed or unavailable'} · Last known location${checked ? ` as of ${new Date(checked * 1000).toLocaleString()}` : ''}`
    );
  }
  if (hit.native) details.push('Found by Spotlight');
  for (const [label, date] of [
    ['Modified', hit.modified],
    ['Downloaded', hit.downloaded],
    ['First seen by Ori', hit.first_seen]
  ]) {
    if (date) details.push(`${label} ${new Date(date).toLocaleString()}`);
  }
  if (hit.previous && hit.relocated) {
    const prior = hit.previous.split('/');
    const oldName = prior.pop();
    const moved = prior.join('/') !== (hit.parent || '');
    const renamed = oldName !== hit.name;
    const what = moved && renamed ? 'Moved and renamed' : moved ? 'Moved' : 'Renamed';
    details.push(
      `${what} from ${hit.previous} · Observed ${new Date(hit.relocated).toLocaleString()}`
    );
  }
  return { lastKnown, desktop: !lastKnown && capabilities?.desktop_actions !== false, details };
}

export function filingSummary(events) {
  if (!events?.length) return 'No matching Filing records for this folder.';
  const lines = events.map(event => {
    const undo = event.undone ? ` Undo: ${new Date(event.undone).toLocaleString()}.` : '';
    return `${new Date(event.when).toLocaleString()} — ${event.name}: ${event.outcome}${undo}`;
  });
  return `Filing history by name, not a current location: ${lines.join(' · ')}`;
}

export async function openFileWorkspace(request, hit, workspace, link, current) {
  const match = await request('open-workspace', {
    id: hit.id,
    generation: hit.generation,
    workspace,
    link
  });
  if (current() && match?.id === workspace && match.link === link && match.slug) {
    location.assign(`/workspaces/${encodeURIComponent(match.slug)}`);
  }
}
