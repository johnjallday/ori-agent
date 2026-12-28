import { workspaceRootURL } from './workspace-routes.js';
import { findTrashTwin, trashTwinCopy } from './trash-twin-choice.js';

export async function discoveryTwin(name, kind = 'workspace') {
  return findTrashTwin({ name, kind }, fetch, true);
}

export function twinWarning(twin) {
  const { title, consequence } = trashTwinCopy(twin);
  return title + '. ' + consequence + ' To bring it back, use Add workspace.';
}

export async function discoveryList(hq, musicRequest) {
  const response = await fetch('/api/workspaces?discovery_hq=' + encodeURIComponent(hq), {
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      ...(musicRequest ? { 'X-Ori-Music-Request': musicRequest } : {})
    }
  });
  const list = response.ok && (await response.json());
  const home = list.workspaces?.find(ws => ws.id === hq);
  if (
    !hq ||
    list.hq !== hq ||
    !list.owner ||
    home?.owner_user_id !== list.owner ||
    home.status !== 'active' ||
    !list.groups
  )
    throw Error('Couldn’t verify Personal HQ. Reopen discovery and try again.');
  return list;
}

const normalized = value => value?.trim().replace(/\s+/g, ' ').toLowerCase();
export const baseKind = kind => kind === 'base' || kind === 'music';
export function placeLabel(kind) {
  return { base: 'Base', music: 'Music Base', group: 'Group', workspace: 'Workspace' }[kind];
}

// Only the host classifies Bases. Names (including a verified original name)
// and old onboarding tags are search terms, never authority to reuse or hire.
export function destination(idea, { workspaces, owner, hq, groups }) {
  const music = idea.id === 'audio';
  const matches = [];
  for (const ws of workspaces) {
    if (ws.id === hq || ws.owner_user_id !== owner || ws.status === 'trashed') continue;
    const group = ws.kind === 'group' && groups[ws.id];
    const kind = ws.kind === 'workspace' ? 'workspace' : group?.kind;
    const same = normalized(ws.name) === normalized(idea.name);
    const legacy =
      idea.id &&
      kind === 'workspace' &&
      ws.shape === 'managed' &&
      ws.shared_data?.discovery_interest === idea.id;
    if (!kind || kind === 'unavailable' || (kind === 'music-unavailable' && (music || same)))
      throw Error('Couldn’t verify a Base. Check your map and review again.');
    const candidate = music
      ? kind === 'music'
      : kind === 'base' &&
        (same ||
          (idea.id && group.interest === idea.id) ||
          normalized(group.original_name) === normalized(idea.name));
    if (!candidate && !same && !legacy) continue;
    if (
      !ws.id ||
      ws.status !== 'active' ||
      !ws.folder_slug ||
      !ws.name ||
      !placeLabel(kind) ||
      workspaces.some(
        other =>
          other.id !== ws.id && other.folder_slug === ws.folder_slug && other.status !== 'trashed'
      )
    )
      throw Error('This destination changed. Check your map and review again.');
    matches.push({
      name: ws.name,
      id: ws.id,
      kind,
      candidate,
      same,
      url: workspaceRootURL(ws.folder_slug, baseKind(kind) ? { search: '?mode=details' } : {})
    });
  }
  matches.sort((a, b) => a.id.localeCompare(b.id));
  const bases = matches.filter(row => row.candidate);
  const context = { owner, hq, matches };
  if (bases.length === 1)
    return { ...context, ...bases[0], created: !!groups[bases[0].id].created };
  if (bases.length > 1) return { ...context, kind: 'ambiguous' };
  if (matches.some(row => row.same)) return { ...context, kind: 'conflict' };
  return { ...context, kind: music ? 'new-music' : 'new' };
}

// Keep every displayed alternative in the comparison, including its route.
// A map change requires another review even when the name stayed the same.
export function destinationKey(target) {
  return JSON.stringify([target.hq, target.owner, target.kind, target.matches, target.twin]);
}

export async function checkDestinations(ideas, hq, musicRequest) {
  const list = await discoveryList(hq, musicRequest);
  return Promise.all(
    ideas.map(async idea => {
      try {
        const target = destination(idea, list);
        if (target.kind === 'new') target.twin = await discoveryTwin(idea.name, 'group');
        return { idea, target };
      } catch (error) {
        return { idea, problem: error.message };
      }
    })
  );
}

export async function checkDestination(idea, hq) {
  const [row] = await checkDestinations([idea], hq);
  if (row.problem) throw new Error(row.problem);
  return row.target;
}

export async function recheckDestination(idea, hq, reviewed) {
  const latest = await checkDestination(idea, hq);
  if (destinationKey(latest) !== destinationKey(reviewed))
    throw Error('Your map changed. Review the updated choices.');
  return latest;
}
