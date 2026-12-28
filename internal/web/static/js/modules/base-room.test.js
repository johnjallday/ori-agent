import test from 'node:test';
import assert from 'node:assert/strict';
import { baseKind, baseLandmarks, roomHTML, studyObjects } from './base-room.js';

test('only a verified current group gets Base landmarks', () => {
  const group = { id: 'one', name: 'Travel', kind: 'group' };
  const page = { membersPanel: { group }, interestBase: true };
  const c = { page, workspaceId: () => 'one' };
  for (const kind of ['', 'provider', 'documents']) {
    group.navigation_kind = kind;
    assert.equal(baseKind(c), '');
  }
  group.navigation_kind = 'base';
  assert.equal(baseKind(c), 'study');
  c.baseCollection = { id: 'other', collected: { appearance: 'travel' } };
  const labels = () => baseLandmarks(c).map(site => site.label);
  assert.deepEqual(labels(), ['Resources', 'Ideas & links']);
  c.baseCollection.id = 'one';
  assert.deepEqual(labels(), ['Saved places', 'Trip ideas & links']);
  page.interestBase = false;
  assert.deepEqual(labels(), []);
  assert.equal(baseKind(c), '');
  group.navigation_kind = 'music';
  assert.equal(baseKind(c), 'studio');
  assert.deepEqual(labels(), ['Song library', 'Ideas & links']);
  page.membersPanel.readFailed = true;
  assert.deepEqual(labels(), []);
  assert.equal(baseKind(c), '');
  page.membersPanel.readFailed = false;
  group.id = 'two';
  assert.equal(baseKind(c), '');
});

test('every object has a text control, even without matching artwork', () => {
  const options = { objects: studyObjects, title: 'Study', art: '', actions: '' };
  for (const markers of [true, false]) {
    const html = roomHTML({ ...options, markers });
    for (const [key] of studyObjects) {
      assert.ok(html.includes('link-' + key));
      assert.equal(html.includes('spot-' + key), markers);
    }
  }
});

test('room changes send an explicit state and a failed read never invents an empty study', async () => {
  const { readBaseRoom, updateBaseRoom } = await import('./music-collected.js');
  const requests = [];
  const send = async (url, options) => {
    requests.push([url, options.body]);
    return { ok: true, json: async () => ({ saved: true }) };
  };
  await assert.rejects(readBaseRoom('a/b', send), /could not be read/);
  await updateBaseRoom('a/b', { note_id: 'abc', pinned: false }, send);
  assert.deepEqual(requests, [
    ['/api/workspaces/a%2Fb/assistant-program/collected?room=1', undefined],
    ['/api/workspaces/a%2Fb/assistant-program/collected/room', '{"note_id":"abc","pinned":false}']
  ]);
});

test('an earlier collection read cannot replace another Base or render after navigation', async () => {
  const { loadBaseRoom } = await import('./interest-base.js');
  const original = globalThis.fetch;
  let resolve;
  const delayed = new Promise(done => {
    resolve = done;
  });
  let id = 'one';
  const renders = [];
  const c = {
    active: true,
    workspaceId: () => id,
    page: { interestBase: true, notes: [] },
    render: () => renders.push(id)
  };
  const answer = title => ({
    ok: true,
    json: async () => ({ appearance: 'study', items: [{ title }] })
  });
  try {
    globalThis.fetch = () => delayed;
    const old = loadBaseRoom(c);
    id = 'two';
    globalThis.fetch = async () => answer('new');
    await loadBaseRoom(c);
    resolve(answer('old'));
    await old;
    assert.deepEqual(renders, ['two']);
    assert.deepEqual(c.baseCollection.collected.items, [{ title: 'new' }]);
  } finally {
    globalThis.fetch = original;
  }
});
