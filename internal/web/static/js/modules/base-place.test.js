import test from 'node:test';
import assert from 'node:assert/strict';
import { flattenWorkspaceTree, resolveParentGroup } from './workspace-map-snapshot.js';
import {
  canRestoreBaseMap,
  canAutoStartSetup,
  captureBase,
  parentPlace,
  baseURL,
  restoreBaseMap,
  takeVisit
} from './base-place.js';
const child = { id: 'project' };
const group = {
  kind: 'group',
  navigation_kind: 'music',
  id: 'g',
  owner_user_id: 'owner',
  children: [child]
};
const parent = { base: true, id: 'g', owner: 'owner', slug: 'new name', workspaceId: child.id };
const place = {
  base: 'g',
  owner: 'owner',
  mode: 'map',
  camera: { centerX: 117, centerY: -67, zoom: 0.82 },
  selected: child.id
};
const visit = { target: child.id, origin: place };

test('only the current verified Base can pass its own map position on', () => {
  const panel = { group };
  const cmd = { page: { membersPanel: panel }, viewMode: 'map', workspaceId: () => group.id };
  const map = {
    getScopeGroupId: () => group.id,
    getLayoutState: () => ({ status: 'ready' }),
    getCamera: () => place.camera,
    getSelectedId: () => child.id
  };
  assert.deepEqual(captureBase(cmd, map), place);
  assert.equal(captureBase(cmd, { ...map, getScopeGroupId: () => '' }).camera, undefined);
  panel.readFailed = true;
  assert.equal(captureBase(cmd, map), null);
  panel.readFailed = false;
  panel.group = { ...group, navigation_kind: '' };
  assert.equal(captureBase(cmd, map), null);
});

test('returns follow the current slug, discard moves and never carry commands', () => {
  assert.equal(baseURL(parent, parentPlace(visit, parent)), '/workspaces/new%20name?mode=map');
  for (const change of [
    { id: 'new' },
    { owner: 'other' },
    { workspaceId: 'someone' },
    { base: false }
  ]) {
    assert.equal(parentPlace(visit, { ...parent, ...change }), null);
  }
  assert.equal(
    baseURL(parent, { mode: 'map&role=agent#setup' }),
    '/workspaces/new%20name?mode=details'
  );
  assert.equal(baseURL(parent, { mode: 'tickets' }), '/workspaces/new%20name?tickets=all');
  assert.equal(baseURL(parent, { mode: 'files' }), '/workspaces/new%20name?mode=files');
});

test('discard stale child, selection, camera, owner and scope on return', () => {
  const back = { target: 'g', child: child.id, place };
  const restored = restoreBaseMap(back, group, [child]);
  assert.deepEqual(restored, { camera: place.camera, selected: child.id });
  for (const edit of [
    { children: [] },
    { owner_user_id: 'else' },
    { id: 'new' },
    { navigation_kind: null }
  ]) {
    assert.equal(restoreBaseMap(back, { ...group, ...edit }, [child]), null);
  }
  for (const edit of [
    { selected: 'moved' },
    { camera: { ...place.camera, zoom: Infinity } },
    { camera: { zoom: 1 } },
    { mode: 'files' }
  ]) {
    assert.equal(restoreBaseMap({ ...back, place: { ...place, ...edit } }, group, [child]), null);
  }
});

test('one pending visit is consumed once and never overrides a history entry', () => {
  let pending = JSON.stringify(visit);
  const win = { sessionStorage: { getItem: () => pending, removeItem: () => (pending = null) } };
  assert.deepEqual(takeVisit(child.id, win), visit);
  assert.equal(takeVisit(child.id, win), null);
  pending = JSON.stringify(visit);
  assert.equal(takeVisit('other', win), null);
  assert.equal(pending, null);
  pending = JSON.stringify(visit);
  const saved = { target: child.id, origin: { ...place, mode: 'files' } };
  assert.equal(takeVisit(child.id, { ...win, history: { state: { baseVisit: saved } } }), saved);
  assert.deepEqual(takeVisit(child.id, {}), { target: child.id });
});

test('unknown membership and unavailable storage never mean template setup', () => {
  const ordinary = { workspaceId: 'p', currentDestination: { id: 'p', kind: 'workspace' } };
  assert.equal(canAutoStartSetup(ordinary), true);
  for (const failed of [
    { currentDestination: null },
    { currentDestination: group, workspaceId: 'g' },
    { parentGroup: parent },
    { workspace: { assistant_program: { link: { station_workspace_id: 'g' } } } },
    {
      baseVisit: takeVisit('p', {
        get sessionStorage() {
          throw new Error('storage blocked');
        }
      })
    }
  ])
    assert.equal(canAutoStartSetup({ ...ordinary, ...failed }), false);
});

test('nested member follows the current Base and keeps the intervening group link', () => {
  const nested = {
    ...group,
    folder_slug: 'music',
    children: [{ id: 'a', name: 'Albums', kind: 'group', folder_slug: 'albums', children: [child] }]
  };
  const resolved = resolveParentGroup(flattenWorkspaceTree([nested]), child.id);
  assert.equal(resolved.id, group.id);
  assert.equal(resolved.via[0].slug, 'albums');
  assert.equal(parentPlace(visit, resolved).mode, 'map');
  assert.equal(
    restoreBaseMap({ target: group.id, child: child.id, place }, nested, [child]).selected,
    child.id
  );
  const moved = resolveParentGroup(flattenWorkspaceTree(nested.children), child.id);
  assert.equal(moved.id, 'a');
  assert.equal(parentPlace(visit, moved), null);
});

test('a remembered automatic agent can accompany a map but fresh intents win', () => {
  const allowed = (search, hash = '') =>
    canRestoreBaseMap({ place: { ...place, agent: 'lead' } }, { location: { search, hash } });
  assert.ok(allowed('?mode=map&agent=lead'));
  assert.ok(allowed('?mode=map'));
  for (const search of [
    '?mode=map&agent=new',
    '?mode=files',
    '?tickets=all',
    '?mode=map&task=work',
    '?role=writer'
  ])
    assert.equal(allowed(search), false);
  assert.equal(allowed('?mode=map', '#setup'), false);
});
