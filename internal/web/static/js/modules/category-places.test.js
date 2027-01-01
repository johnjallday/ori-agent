import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryPlaces, relatedWorkspaces } from './category-places.js';

const hq = { id: 'hq', designation: 'personal_hq', owner_user_id: 'local' };
const member = { path: '/Music/Releases' };

test('related workspaces use distinct visible references and imported roots in this HQ owner’s tree', () => {
  const desk = {
    id: 'desk',
    name: 'Release desk',
    owner_user_id: 'local',
    folder_slug: 'a b',
    directory_references: [{ path: '/Music' }, { ...member, workspace_id: 'desk' }]
  };
  const imported = {
    ...desk,
    id: 'i',
    name: 'Mix',
    shape: 'imported',
    folder_slug: 'mix',
    directory_references: [],
    shared_data: { folder_import: member }
  };
  const tree = [hq, { children: [desk, desk, imported] }];
  assert.deepEqual(relatedWorkspaces(tree, 'hq', [member]), [
    { id: 'desk', name: 'Release desk', url: '/workspaces/a%20b' },
    { id: 'i', name: 'Mix', url: '/workspaces/mix' }
  ]);
  assert.deepEqual(relatedWorkspaces(tree, 'missing', [member]), []);
  assert.deepEqual(relatedWorkspaces(tree, 'hq', []), []);
});

test('never infer a relationship by name, ancestor, private reference, inactive workspace or other owner', () => {
  const row = {
    id: 'desk',
    name: 'Releases',
    owner_user_id: 'local',
    folder_slug: 'desk',
    directory_references: [member]
  };
  for (const patch of [
    { directory_references: [] },
    { directory_references: [{ path: '/Music' }] },
    { directory_references: [{ ...member, workspace_id: 'other' }] },
    { directory_references: [{ ...member, purpose: 'sample_library' }] },
    { directory_references: [{ ...member, attached_file_stamp: 'file' }] },
    { status: 'trashed' },
    { status: 'missing' },
    { owner_user_id: 'someone-else' },
    { folder_slug: '' },
    { designation: 'personal_hq' }
  ]) {
    assert.deepEqual(relatedWorkspaces([hq, { ...row, ...patch }], 'hq', [member]), []);
  }
});

test('Places discards stale replies and clears labels when the active HQ is lost', async t => {
  const pending = [];
  const updates = [];
  const previous = {
    document: globalThis.document,
    window: globalThis.window,
    fetch: globalThis.fetch
  };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.document = new EventTarget();
  globalThis.window = new EventTarget();
  window.PersonalAssistantPanel = {
    _state: {
      personalAssistant: {
        state: 'active',
        assistant_id: 'first',
        hq_workspace_id: 'hq'
      }
    }
  };
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/personal-assistant/home-categories');
    assert.deepEqual(JSON.parse(options.body), { hq: 'hq', action: 'navigation' });
    return new Promise(resolve =>
      pending.push(name =>
        resolve({ ok: true, json: async () => ({ categories: [{ name, count: 0 }] }) })
      )
    );
  };
  const show = categoryPlaces((id, entries) => updates.push([id, entries]));
  const settle = () => new Promise(resolve => setImmediate(resolve));
  show([]);
  assert.equal(pending.length, 0);
  show([hq]);
  show([hq]);
  assert.equal(pending.length, 1);
  document.dispatchEvent(new CustomEvent('home-categories:changed', { detail: { hq: 'hq' } }));
  pending[1]('Current');
  pending[0]('Outdated');
  await settle();
  assert.deepEqual(updates.at(-1), ['hq', [{ name: 'Current', count: 0 }]]);
  document.dispatchEvent(
    new CustomEvent('personal-assistant:status', {
      detail: {
        personalAssistant: { state: 'active', hq_workspace_id: 'hq', assistant_id: 'second' }
      }
    })
  );
  assert.deepEqual(updates.at(-1), ['hq', []]);
  pending[2]('Second');
  await settle();
  assert.deepEqual(updates.at(-1), ['hq', [{ name: 'Second', count: 0 }]]);
  document.dispatchEvent(new Event('visibilitychange'));
  document.dispatchEvent(
    new CustomEvent('personal-assistant:status', {
      detail: { personalAssistant: { state: 'paused', hq_workspace_id: 'hq' } }
    })
  );
  pending[3]('Private');
  await settle();
  assert.deepEqual(updates.at(-1), [undefined, []]);
});
