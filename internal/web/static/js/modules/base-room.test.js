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

test('a solo Base shows separate shortcuts with escaped names, never paths or unavailable items', async () => {
  const { interestBaseHTML } = await import('./interest-base.js');
  const file = (id, path) => ({ id, title: 'Brief <draft>', file_meta: { relative_path: path } });
  const page = {
    workspaceId: 'one',
    workspace: { id: 'one' },
    interestBase: true,
    directories: [
      { id: 'a', path: '/private/Quotes', source: 'reference' },
      { id: 'b', name: 'Hidden', source: 'reference', internal: true },
      { id: 'c', name: 'Gone', source: 'reference', missing: true },
      { id: 'd', name: 'Legacy', source: 'attachment' }
    ],
    files: [
      file('file-1', 'private/brief.txt'),
      file('file-2', 'second/brief.txt'),
      file('list', 'BACKLOG.md'),
      file('hidden', '.ori/config'),
      { ...file('vault', 'bank'), vault_reference: {} },
      { ...file('trashed', 'old'), deleted_at: 'yesterday' },
      { ...file('foreign', 'other'), workspace_id: 'two' },
      { id: 'missing', file_meta: { relative_path: 'moved', status: 'missing' } }
    ]
  };
  const c = {
    page,
    workspaceId: () => 'one',
    baseManagerRole: () => null,
    isGroupWorkspace: () => true
  };
  const html = interestBaseHTML(c);
  assert.match(html, /Your collection \(3\)/);
  assert.match(html, /base-folder-a" title="Quotes"/);
  assert.match(html, /base-file-file-1" title="Brief &lt;draft&gt;"/);
  assert.match(html, /base-file-file-2" title="Brief &lt;draft&gt;"/);
  assert.doesNotMatch(html, /<draft>|private\/|brief\.txt|Hidden|Gone|Legacy/);
  assert.ok(html.indexOf('base-files') < html.indexOf('class="base-room"'));
  for (let i = 0; i < 6; i++) {
    page.files.push(file('new-' + i, i + '.txt'));
    page.directories.push({ id: 'more-' + i, name: String(i), source: 'reference' });
  }
  const many = interestBaseHTML(c);
  assert.match(many, /Your collection \(15\)/);
  assert.equal(many.match(/data-home-press="base-file-/g).length, 8);
  assert.equal(many.match(/data-home-press="base-folder-/g).length, 7);
  assert.match(many, /View all in Files/);
  page.workspace.id = 'two';
  assert.doesNotMatch(interestBaseHTML(c), /base-files/);
  page.workspace.id = 'one';
  page.files = page.directories = [];
  assert.doesNotMatch(interestBaseHTML(c), /base-files/);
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

test('saved views follow live identities, including equally named projects and references', async () => {
  const { collectionHTML } = await import('./base-collection.js');
  const page = {
    workspace: { id: 'code' },
    directories: ['a', 'b'].map(id => ({
      id,
      name: 'Atlas',
      source: 'reference',
      access: 'read',
      base_project_marker: 'Go module'
    }))
  };
  const c = { page, workspaceId: () => page.workspace.id };
  const view = {
    collection: {
      interest: 'code',
      stars: { b: true, gone: true },
      groups: { 'folder:a': 'Clients <A>', 'folder:gone': 'Expired', 'note:x': 'Reading' }
    },
    items: [{ id: 'x', title: 'Examples', kind: 'reference' }]
  };
  const all = collectionHTML(c, view);
  assert.match(all, /Clients &lt;A&gt;/);
  assert.match(all, /Go module · 1 of 2/);
  assert.match(all, /Go module · 2 of 2/);
  assert.match(all, /Other items/);
  assert.doesNotMatch(all, /Examples|Expired|<A>/);
  c.baseFilter = { id: 'code', value: 'active' };
  const active = collectionHTML(c, view);
  assert.match(active, /base-folder-b/);
  assert.doesNotMatch(active, /base-folder-a|Clients/);
  c.baseFilter.value = 'ideas';
  const ideas = collectionHTML(c, view);
  assert.match(ideas, /Reading/);
  assert.match(ideas, /Examples/);
  assert.doesNotMatch(ideas, /Atlas/);
  view.collection.interest = '';
  const general = collectionHTML(c, view);
  assert.doesNotMatch(general, /Unstar|Active projects/);
  assert.match(general, /base-folder-a/);
  assert.match(general, /Examples/);
});
