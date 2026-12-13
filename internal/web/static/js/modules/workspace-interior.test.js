import test from 'node:test';
import assert from 'node:assert/strict';
import { interiorFor, interiorHTML, incoming, bindInterior } from './workspace-interior.js';

function fixture(kind = 'downloads') {
  const manager = 'Jo <Lee>';
  const dir = { id: 'd', source: 'reference', overview_room: { kind, manager } };
  const page = {
    workspaceId: 'w',
    workspace: { name: 'Renamed', shared_data: { anchor_directory_reference_id: 'd' } },
    directoriesLoaded: true,
    directories: [dir],
    isWorkspaceEntryAgent: name => name === manager
  };
  return { page, dir, manager };
}

test('the host-verified anchor and its live manager, never the title or incidental link, select a room', () => {
  const { page, dir } = fixture();
  const c = { page, isGroupWorkspace: () => false, agentCharacterHTML: () => 'portrait' };
  assert.match(interiorHTML(c), /Mailroom.*Jo &lt;Lee&gt;/);
  for (const change of [
    { missing: true },
    { internal: true },
    { on_map: true },
    { id: 'other' },
    { source: 'attachment' },
    { overview_room: { kind: 'downloads', manager: 'Old' } }
  ]) {
    page.directories = [{ ...dir, ...change }];
    assert.equal(interiorFor(page), null);
  }
  page.workspace.name = 'Downloads';
  page.directories = [{ id: 'd', source: 'reference', downloads: true }];
  assert.equal(interiorFor(page), null);
  page.directories = [dir];
  for (const ws of [{ kind: 'group' }, { designation: 'personal_hq' }])
    assert.equal(interiorFor({ ...page, workspace: { ...page.workspace, ...ws } }), null);
  assert.equal(interiorFor({ ...page, directoriesLoadFailed: true }), null);
});

test('Downloads lists only display facts, caps rows and uses the inbox’s unique linked match', () => {
  const answer = {
    count: 6,
    heading: '6 loose files',
    names: ['Travel Receipt.pdf', 'Travel-Food.pdf', 'C', 'D', 'E', 'F']
  };
  const places = [{ name: 'Travel' }, { name: 'Food' }];
  const view = incoming(answer, places);
  assert.equal(view.rows.length, 4);
  assert.deepEqual(view.rows.slice(0, 2), [
    ['Travel Receipt.pdf', 'Name matches Travel'],
    ['Travel-Food.pdf', '']
  ]);
  assert.match(incoming(answer, null).note, /unavailable/);
  assert.equal(incoming(null, places), null);
  assert.equal(incoming({ ...answer, readOnly: true }, places).disabled, true);
  assert.match(incoming({ count: 0, partial: true, names: [] }, places).title, /Incomplete/);
  assert.equal(incoming({ count: 0, names: [] }, places).title, 'No loose files');
});

test('Quick setup has no listing, suggestion, look or write until asked; departed rooms discard late reads', async t => {
  const { page } = fixture();
  const calls = [];
  let complete;
  const original = globalThis.window;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  t.after(() => {
    globalThis.window = original;
  });
  t.mock.method(globalThis, 'fetch', url => {
    calls.push(url);
    return new Promise(resolve => {
      complete = resolve;
    });
  });
  const field = {};
  const host = { isConnected: true, querySelector: () => field, addEventListener() {} };
  const c = { page, viewMode: 'details', container: { querySelector: () => host } };
  bindInterior(c);
  bindInterior(c);
  assert.deepEqual(calls, []);
  assert.match(field.innerHTML, /Show incoming files/);
  c.interior.activate('open');
  c.viewMode = 'map';
  bindInterior(c);
  complete(Response.json({ directory_references: page.directories }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['/api/workspaces/w']);
  assert.equal(c.interior, null);
});
