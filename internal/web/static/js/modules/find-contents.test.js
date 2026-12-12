import test from 'node:test';
import assert from 'node:assert/strict';
import { contentsSearch, contentsGroups, contentsStatus } from './find-contents.js';

test('scope is present on both reads; an unavailable source is not a miss', async t => {
  const posts = [];
  let available = false;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    posts.push([url, JSON.parse(init.body)]);
    if (url === '/api/file-search/query')
      return available
        ? Response.json({ hits: [], sources: [] })
        : new Response(null, { status: 503 });
    return Response.json({
      kinds: ['notes', 'files'].map(kind => ({ kind, items: [], count: 0, status: 'ok' }))
    });
  });
  const ws = { id: 'one', kind: 'group' };
  const search = contentsSearch(ws, true, undefined, { type: 'wav', local_only: true });
  const summary = () => contentsStatus(search.snapshot(), contentsGroups(search.snapshot(), ws));
  await search.restore({ term: 'Cue' });
  assert.deepEqual(posts, [
    [
      '/api/name-search',
      { term: 'Cue', scope: { workspace_id: 'one' }, kinds: ['notes', 'files'] }
    ],
    [
      '/api/file-search/query',
      { term: 'Cue', cursor: '', limit: 25, workspace_id: 'one', type: 'wav', local_only: true }
    ]
  ]);
  assert.equal(summary().incomplete, true);
  assert.ok(!summary().miss);
  available = true;
  await search.restore({ term: 'Cue' });
  assert.equal(summary().miss, true);
  search.dispose();
});
