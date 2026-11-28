// A cross-page reveal carries identities, never a cached card or setup intent.
// The origin verifies before navigating; the mounted destination verifies again.
import { readMembers } from './find-sources.js';
import { readFinderSelection } from './music-map-finder.js';
import { createLibraryClient } from './library-setup.js';
import { workspacePageURL } from './workspace-routes.js';

const key = 'ori.find.map-arrival';
const changed = 'This workspace or its link changed. Search again.';
export async function verifyMember(group, id, signal) {
  if (!(await readMembers(group, signal)).some(member => member.id === id))
    throw new Error(changed);
}
export function mountedMap(home) {
  const cmd = window.workspaceCommand;
  return cmd?.active &&
    cmd.viewMode === 'map' &&
    cmd.workspaceId() === home &&
    window.OriWorkspaceMap?.getScopeGroupId() === home
    ? cmd
    : null;
}
export function showOnMap(home, row, view, query) {
  const cmd = mountedMap(home.id);
  if (cmd) {
    if (view) cmd.musicQuery = query;
    const focus = view ? cmd.revealMusicProject(row, view) : cmd.revealFindMember(row.id);
    if (!focus)
      throw new Error(
        'The linked building is not visible on this map. Search again after refreshing the map.'
      );
    return focus;
  }
  if (!home.folder_slug) throw new Error('This map is unavailable.');
  const token = crypto.randomUUID();
  sessionStorage.setItem(
    key,
    JSON.stringify({
      token,
      home: home.id,
      member: view ? row.workspace_id : row.id,
      entry: view ? row.id : '',
      query,
      created: Date.now()
    })
  );
  window.location.assign(
    workspacePageURL(home.folder_slug, [], { search: 'mode=map', hash: `find=${token}` })
  );
  return null;
}
export async function deliverFindArrival(cmd) {
  const hash = globalThis.window?.location?.hash || '';
  if (!hash.startsWith('#find=') || !mountedMap(cmd.workspaceId())) return;
  const map = window.OriWorkspaceMap;
  if (map.getLayoutState().status === 'loading' || !cmd.page?.membersPanel?.group) return;
  let saved;
  try {
    saved = JSON.parse(sessionStorage.getItem(key));
  } catch {
    /* unavailable storage */
  }
  if (saved?.entry && !cmd.groupTemplateStatus && cmd.groupTemplateStatusPending) {
    await cmd.groupTemplateStatusPending;
    if (window.location.hash !== hash || !mountedMap(cmd.workspaceId())) return;
  }
  window.history.replaceState(
    window.history.state,
    '',
    window.location.pathname + window.location.search
  );
  if (!saved || hash !== `#find=${saved.token}`) return;
  sessionStorage.removeItem(key);
  const home = cmd.workspaceId(),
    turn = (cmd.musicResumeTurn = Symbol());
  const current = () => cmd.musicResumeTurn === turn && mountedMap(home) === cmd;
  try {
    if (saved.home !== home || Date.now() - saved.created > 60000) throw new Error(changed);
    const row = { id: saved.entry, workspace_id: saved.member, connection: 'connected' };
    let view;
    if (saved.entry) {
      if (!cmd.isMusicHomeMap()) throw new Error(changed);
      ({ view } = await readFinderSelection(home, row, createLibraryClient(home)));
    } else await verifyMember(home, saved.member);
    if (!current()) return;
    const focus = view ? cmd.revealMusicProject(row, view) : cmd.revealFindMember(saved.member);
    if (!focus) throw new Error(changed);
    if (view) cmd.musicQuery = saved.query;
    focus();
  } catch (err) {
    if (current())
      window.SearchPalette?.open(
        home,
        document.querySelector('[data-workspace-find]'),
        err.message || changed
      );
  }
}
