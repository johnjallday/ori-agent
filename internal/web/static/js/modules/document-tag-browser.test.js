import assert from 'node:assert/strict';
import test from 'node:test';
import { filterTaggedFiles } from './document-tag-browser.js';
test('all filters must match and suggestions never silently count as saved', () => {
  const saved = { name: 'Music', state: 'saved' };
  const pending = { name: 'Studio', state: 'pending' };
  const files = [
    { path: 'One/manuel', tags: [saved, pending] },
    { path: 'Two/receipt', tags: [saved, { ...pending, state: 'saved' }] },
    { path: 'Three/scan', tags: [pending] }
  ];
  const tags = ['music', 'studio'];
  assert.deepEqual(filterTaggedFiles(files, { tags }), { saved: [files[1]], pending: [files[0]] });
  assert.deepEqual(filterTaggedFiles(files, { tags, hide: true }), {
    saved: [files[1]],
    pending: []
  });
  assert.deepEqual(filterTaggedFiles(files, { untagged: true }), {
    saved: [files[2]],
    pending: []
  });
  assert.deepEqual(filterTaggedFiles(files, { tags: ['music'], term: 'ONE/' }), {
    saved: [files[0]],
    pending: []
  });
});
