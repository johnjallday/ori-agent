import test from 'node:test';
import assert from 'node:assert/strict';
import { findingURL, findingTarget } from './away-links.js';

test('a paired finding carries both checks but no paths or file data', () => {
  const ref = { row: 3, stamp: 'a'.repeat(64) };
  const peer = { row: 7, stamp: 'b'.repeat(64) };
  const room = { key: 'downloads', slug: 'mailroom' };
  const url = findingURL(room, { ref, peer, path: 'private.txt' });
  assert.ok(url.startsWith('/workspaces/mailroom?mode=details#away.downloads.'));
  assert.ok(!url.includes('private'));
  const hash = new URL(url, 'http://localhost').hash;
  assert.deepEqual(findingTarget(hash, room.key), { ref, peer });
  assert.equal(findingTarget(hash, 'desktop'), null);
  assert.equal(findingTarget(hash.slice(0, -1), room.key), null);
  assert.equal(findingTarget(hash + '.unexpected', room.key), null);
  assert.equal(findingURL({ ...room, slug: '../other' }, { ref }), '');
  assert.equal(findingURL(room, { ref: { ...ref, row: -1 } }), '');
});

test('a connection link carries only the report and opaque source hint to its room', () => {
  const ref = { row: 4, stamp: 'a'.repeat(64), review: '01234567-abcd-abcd-abcd-0123456789ab' };
  const room = { key: 'desktop', slug: 'desk' };
  const url = findingURL(room, { ref, filename: 'private.txt', reference: 'OAK-413' });
  assert.doesNotMatch(url, /private|OAK/);
  const hash = new URL(url, 'http://localhost').hash;
  assert.deepEqual(findingTarget(hash, 'desktop'), { ref, peer: undefined });
  assert.equal(findingTarget(hash.slice(0, -1), 'desktop'), null);
  assert.equal(findingTarget(hash, 'downloads'), null);
  assert.equal(findingURL(room, { ref, peer: ref }), '');
  assert.equal(findingURL(room, { ref: { ...ref, review: '../' } }), '');
  const scan = { ...ref, review: `scan-${ref.review}` };
  const link = new URL(findingURL(room, { ref: scan }), 'http://localhost');
  assert.deepEqual(findingTarget(link.hash, room.key), { ref: scan, peer: undefined });
  assert.equal(findingTarget(link.hash.replace('scan-', 'scan-scan-'), room.key), null);
});
