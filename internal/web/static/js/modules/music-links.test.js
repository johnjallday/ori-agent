import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkMusicRoots, listMusicRoot, listingLine, reviewMusicTools } from './music-links.js';

const shown = {
  revision: 2,
  provider_read_only: false,
  tree_scan_scope: 'names only',
  tree_scan_limit: 5000
};
const row = {
  name: 'Albums',
  path: '/Albums',
  key: 'A',
  request: { source: 'scan', scan: 'survey' }
};
const scan = {
  token: 'listing',
  root_path: row.path,
  root_id: 'r',
  includes_scan: true,
  scope: shown.tree_scan_scope,
  max_entries: 5000,
  interrupts_prior_scan: false
};
const yes = () => true,
  noop = () => {};
function fixture(review = scan) {
  const calls = [];
  const client = {
    request: async path => {
      assert.equal(path, '/roots');
      return shown;
    },
    post: async (path, data) => {
      calls.push([path, data]);
      switch (path) {
        case '/roots/music':
          return { token: data.choice, root_path: row.path, includes_scan: false };
        case '/roots/commit':
          return { root_id: 'r' };
        case '/roots/r/scans/review':
          return review;
        case '/roots/r/scans/commit':
          return { root_id: 'r', status: 'complete' };
        default:
          throw Error('unexpected call ' + path);
      }
    }
  };
  return { client, calls };
}
test('linking sends just the selected handle and never a path or implied scan', async () => {
  const { client, calls } = fixture();
  await linkMusicRoots(client, [row], shown, false, yes, noop);
  assert.deepEqual(calls[0], ['/roots/music', { source: 'scan', scan: 'survey', choice: 'A' }]);
  assert.equal(calls[1][1].review_token, 'A');
  assert.equal(calls.length, 2);
  assert.doesNotMatch(JSON.stringify(calls), /Albums/);
});
test('native choices use their own receipt, and listing needs a separate reviewed operation', async () => {
  const { client, calls } = fixture();
  await linkMusicRoots(
    client,
    [{ ...row, review: { token: 'native', root_path: row.path, includes_scan: false } }],
    shown,
    true,
    yes,
    noop
  );
  assert.deepEqual(
    calls.map(([path]) => path),
    ['/roots/commit', '/roots/r/scans/review', '/roots/r/scans/commit']
  );
  assert.equal(calls[0][1].review_token, 'native');
  assert.equal(calls[2][1].review_token, 'listing');
  assert.notEqual(calls[0][1].idempotency_key, calls[2][1].idempotency_key);
});
test('after a changed listing review no scan or further links run', async () => {
  for (const change of [
    { scope: 'wider' },
    { root_path: '/replaced' },
    { max_entries: 10000 },
    { reads_song_facts: true },
    { interrupts_prior_scan: true },
    { splits: ['song'] },
    { token: '' }
  ]) {
    const { client, calls } = fixture({ ...scan, ...change });
    await assert.rejects(linkMusicRoots(client, [row, row], shown, true, yes, noop), /new review/);
    assert.deepEqual(
      calls.map(([path]) => path),
      ['/roots/music', '/roots/commit', '/roots/r/scans/review']
    );
  }
});
test('a stopped run reports each saved link, so a retry offers only the rest', async () => {
  const { client } = fixture({ ...scan, token: '' });
  const linked = [];
  await assert.rejects(
    linkMusicRoots(client, [row, row], shown, true, yes, noop, done => linked.push(done)),
    /new review/
  );
  assert.deepEqual(linked, [row]);
});
test('unlisted, partial and failed listings each have their own words', () => {
  const lines = [undefined, 'complete', 'partial', 'running', 'failed', 'interrupted'].map(status =>
    listingLine({ last_scan: status && { status } })
  );
  assert.equal(lines[0], 'Not listed yet');
  assert.equal(new Set(lines).size, 5);
  assert.equal(lines[4], lines[5]);
  assert.equal(listingLine({ last_scan: { status: 'running', cut_off: true } }), lines[4]);
  assert.equal(listingLine({ needs_review: true }), 'Needs review');
});
test('only a listing that Ori cut off by stopping is taken over by the next one', async () => {
  const root = { id: 'r', path: row.path, last_scan: { status: 'running', cut_off: true } };
  const { client, calls } = fixture({ ...scan, interrupts_prior_scan: true });
  await listMusicRoot(client, root, shown, yes);
  assert.equal(calls.at(-1)[0], '/roots/r/scans/commit');
  const live = { ...root, last_scan: { status: 'running' } };
  await assert.rejects(listMusicRoot(client, live, shown, yes), /new review/);
});
test('a changed source or stale dialog has no authority', async () => {
  const { client, calls } = fixture();
  await assert.rejects(
    linkMusicRoots(client, [{ ...row, path: '/elsewhere' }], shown, false, yes, noop),
    /list changed/
  );
  await assert.rejects(
    listMusicRoot(client, { id: 'r', path: row.path }, shown, () => false),
    /list changed/
  );
  assert.equal(calls.length, 1);
});

test('a missing or changed offer cannot open a different plugin review', async () => {
  const shownOffer = {
    key: 'ori_reaper',
    quest_id: 'install_ori_reaper',
    format: 'reaper',
    display_name: 'REAPER',
    plugin_name: 'Ori REAPER Plugin'
  };
  for (const updated of [
    null,
    { ...shownOffer, key: 'other', quest_id: 'install_other' },
    { ...shownOffer, quest_id: 'other' },
    { ...shownOffer, format: 'other' },
    { ...shownOffer, display_name: 'Other' },
    { ...shownOffer, plugin_name: 'Other Plugin' }
  ])
    await assert.rejects(reviewMusicTools(shownOffer, updated, yes), /status changed/);
});
