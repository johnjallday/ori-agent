import test from 'node:test';
import assert from 'node:assert/strict';
import { resultTypes, findPage } from './find-sources.js';

test('only the selected Music Home offers Projects; Files is conditional and global', () => {
  const group_template = {
    kind: 'managed_home',
    program_id: 'music-producer-assistant',
    plugin_id: 'music-project-management'
  };
  assert.deepEqual(resultTypes(null, false), ['names', 'global']);
  assert.deepEqual(resultTypes(null, true), ['names', 'global', 'files']);
  assert.deepEqual(resultTypes({ kind: 'group', group_template }, true), [
    'projects',
    'members',
    'notes',
    'contents'
  ]);
  assert.deepEqual(resultTypes({ kind: 'group' }, true), ['members', 'notes', 'contents']);
  assert.deepEqual(resultTypes({ kind: 'workspace' }, true), ['notes', 'contents']);
});
test('local title reads never widen, including malformed or failed responses', async t => {
  const query = { workspace: { id: 'ws/1' }, type: 'notes', text: 'Night Drive' };
  let response = { notes: [] };
  const get = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/workspaces/ws%2F1/notes?title=Night%20Drive');
    return Response.json(response);
  });
  assert.deepEqual((await findPage(query)).rows, []);
  response = {};
  await assert.rejects(findPage(query), /unavailable/);
  assert.equal(get.mock.callCount(), 2);
});
