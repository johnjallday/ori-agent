import test from 'node:test';
import assert from 'node:assert/strict';
import { copySelectedFolder } from './workspace-folder-copy.js';

test('copy only confirms the preview the user accepted, for either entry point', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return {
      ok: true,
      json: async () => ({
        source: 'Brand Assets',
        destination: 'Branding/files/Brand Assets',
        review_token: 'review'
      })
    };
  });
  const base = '/api/workspaces/branding/folder-copy/';
  for (const selection of [
    { selection_token: 'scoped' },
    { creator_source: 'search', creator_selection: 'reviewed' },
    { setup_selection: 'setup' }
  ]) {
    for (const accepted of [false, true]) {
      calls.length = 0;
      const result = await copySelectedFolder('branding', selection, {
        review: async p => {
          assert.equal(p.destination, 'Branding/files/Brand Assets');
          return accepted;
        }
      });
      assert.equal(result, accepted);
      assert.deepEqual(calls, [
        [base + 'preview', selection],
        ...(accepted ? [[base + 'confirm', { review_token: 'review' }]] : [])
      ]);
    }
  }
});
