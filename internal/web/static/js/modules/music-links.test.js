import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkMusicFolders,
  checkResult,
  watchMusicFolders,
  linkMusicRoots,
  listMusicRoot,
  listingLine,
  reviewMusicTools
} from './music-links.js';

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
  const root = {
    id: 'r',
    path: row.path,
    last_scan: { id: 'old', status: 'running', cut_off: true }
  };
  const { client, calls } = fixture({ ...scan, interrupts_prior_scan: true });
  client.request = async () => ({ ...shown, roots: [root] });
  await listMusicRoot(client, root, shown, yes);
  assert.equal(calls.at(-1)[0], '/roots/r/scans/commit');
  const live = { ...root, last_scan: { status: 'running' } };
  await assert.rejects(listMusicRoot(client, live, shown, yes), /new review/);
  const before = calls.length;
  for (const last_scan of [
    { id: 'new', status: 'running' },
    { id: 'later', status: 'running', cut_off: true }
  ]) {
    client.request = async () => ({ ...shown, roots: [{ ...root, last_scan }] });
    await assert.rejects(listMusicRoot(client, root, shown, yes, true), /list changed/);
    assert.equal(calls.length, before);
  }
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

test('one review covers only current linked roots, leaves unchanged songs alone and reports failures', async () => {
  const root = { id: 'r', path: row.path, revision: 3 };
  const all = {
    ...shown,
    roots: [
      root,
      { ...root, id: 'unchanged' },
      { ...root, id: 'deferred' },
      { ...root, id: 'blocked', needs_review: true },
      { ...root, id: 'busy', last_scan: { status: 'running' } },
      { ...root, id: 'offline' }
    ]
  };
  const posts = [];
  const client = {
    request: async () => all,
    post: async (path, body) => {
      posts.push([path, body]);
      const id = path.split('/')[2];
      if (id === 'offline') throw Error('offline');
      if (id === 'unchanged') return { root_id: id, unchanged: true };
      if (path.endsWith('/review')) return { ...scan, root_id: id };
      return { root_id: id, status: id === 'deferred' ? 'partial' : 'complete' };
    }
  };
  const out = await checkMusicFolders(client, all, yes);
  assert.deepEqual(out, { updated: 1, unchanged: 1, partial: 1, failed: 2 });
  assert.match(
    checkResult(out),
    /1 folder updated · 1 folder unchanged · 1 folder partly listed · 2 folders could not be checked/
  );
  assert.deepEqual(posts[0][1].check, {
    confirm: true,
    root_revision: 3,
    scope: 'names only',
    max_entries: 5000
  });
  assert.deepEqual(
    posts.map(([p]) => p),
    [
      '/roots/r/scans/review',
      '/roots/r/scans/commit',
      '/roots/unchanged/scans/review',
      '/roots/deferred/scans/review',
      '/roots/deferred/scans/commit',
      '/roots/offline/scans/review'
    ]
  );
  for (const diff of [
    { roots: [root] },
    { tree_scan_limit: 1 },
    { song_details: { state: 'on' } },
    { roots: all.roots.map(r => ({ ...r, revision: 4 })) }
  ])
    await assert.rejects(checkMusicFolders(client, { ...all, ...diff }, yes), /list changed/);
  assert.equal(posts.length, 6);
});
test('stopping a check while a review is in flight prevents its commit', async () => {
  const state = { ...shown, roots: [{ id: 'r', path: row.path, revision: 1 }] };
  let open = true;
  const posts = [];
  await assert.rejects(
    checkMusicFolders(
      {
        request: async () => state,
        post: async path => {
          posts.push(path);
          open = false;
          return scan;
        }
      },
      state,
      () => open
    ),
    /list changed/
  );
  assert.deepEqual(posts, ['/roots/r/scans/review']);
});
test('no immediate or hidden timer check and stopping cancels the next check', async t => {
  const ticks = [];
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    ticks.push({ fn, ms });
    return ticks.length;
  });
  const clear = t.mock.method(globalThis, 'clearTimeout', noop);
  let active = true;
  const cancel = watchMusicFolders({
    id: 'demo',
    shown,
    current: () => active,
    idle: () => false,
    done: assert.fail,
    stop: () => {
      active = false;
    }
  });
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0].ms, 900000);
  await ticks[0].fn();
  assert.equal(ticks.length, 2);
  cancel();
  assert.deepEqual(clear.mock.calls[0].arguments, [2]);
  await ticks[1].fn();
  assert.equal(ticks.length, 2);
  assert.equal(active, false);
});

test('a concurrent manager receipt allows only one fresh comparison of the same grants, never another commit', async () => {
  const root = { id: 'r', revision: 1, path: row.path };
  const state = { ...shown, roots: [root] };
  for (const outcome of ['receipt', 'revoke', 'scope', 'busy', 'stale', 'commit', 'offline']) {
    const calls = [];
    const stale = Object.assign(Error('changed'), { status: 409, reason: 'stale_review' });
    const client = {
      request: async () => {
        if (!calls.length) return state;
        const latest = { ...state, revision: 3 };
        if (outcome === 'revoke') latest.roots = [];
        if (outcome === 'busy') latest.roots = [{ ...root, last_scan: { status: 'running' } }];
        if (outcome === 'scope') latest.tree_scan_scope = 'now reads details';
        return latest;
      },
      post: async (path, body) => {
        calls.push([path, body.if_revision]);
        if (outcome === 'commit') {
          if (path.endsWith('/review')) return scan;
          throw stale;
        }
        if (outcome === 'offline') throw Error('lost');
        if (calls.length === 1 || outcome === 'stale') throw stale;
        return { root_id: 'r', unchanged: true };
      }
    };
    const result = await checkMusicFolders(client, state, yes);
    assert.equal(result.unchanged, outcome === 'receipt' ? 1 : 0, outcome);
    assert.equal(result.failed, outcome === 'receipt' ? 0 : 1, outcome);
    const again = ['receipt', 'stale'].includes(outcome);
    assert.equal(calls.length, again || outcome === 'commit' ? 2 : 1, outcome);
    if (again) assert.deepEqual(calls[1], ['/roots/r/scans/review', 3]);
    if (outcome === 'commit') assert.equal(calls[1][0], '/roots/r/scans/commit');
  }
});

test('a split stops before commit and names the affected folder and its actual review screen', async () => {
  const state = { ...shown, roots: [{ id: 'r', path: row.path, revision: 2 }] };
  const { client, calls } = fixture({ ...scan, splits: [{ name: 'A.logicx' }] });
  client.request = async () => state;
  const result = await checkMusicFolders(client, state, yes);
  assert.equal(result.failed, 1);
  assert.deepEqual(
    calls.map(([p]) => p),
    ['/roots/r/scans/review']
  );
  assert.match(checkResult(result), /Review Albums in Team and settings → Folders/);
  assert.doesNotMatch(checkResult(result), /Manage folders/);
});
