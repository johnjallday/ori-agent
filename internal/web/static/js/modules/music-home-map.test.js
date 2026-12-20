import test from 'node:test';
import assert from 'node:assert/strict';
import { mountMapSetupCard } from './music-home-map.js';

const TREE_SCOPE = 'selected folder and subfolders: names/project markers (no file contents)';

// A fake Base: its set-up record and library, answering the routes the card
// uses as the server does (base-setup-one-press).
function fixture(
  t,
  {
    open = true,
    initialized = false,
    rootID = '',
    scan = null,
    linked = 0,
    picked = '/music/Ori Music Demo',
    cancel = false,
    changedScope = false,
    result = 'complete',
    withSongs = true,
    // base-hires-assistant: what the set-up's press left for the Map.
    tools = false,
    assistant = false,
    installs = true,
    // lead-asks-to-learn: the Base's offer and its lead's question, and how a
    // fill the card asks for goes.
    asks = false,
    lead = true,
    fillReason = '',
    fillEnds = 'completed',
    // music-base-active-songs: the Base's Overview asks instead.
    overview = false
  } = {}
) {
  const global = (name, value) => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() =>
      saved ? Object.defineProperty(globalThis, name, saved) : delete globalThis[name]
    );
  };
  const dataset = { workspaceViewMode: 'map' };
  global('document', { body: { dataset }, addEventListener() {} });
  const ui = new Map();
  const mount = {
    querySelector(key) {
      if (!ui.has(key))
        ui.set(key, {
          focus() {},
          addEventListener(k, f) {
            this[k] = f;
          }
        });
      return ui.get(key);
    }
  };
  const get = k => mount.querySelector(k);
  const base = {
    open,
    initialized,
    rootID,
    scan,
    root: rootID ? '/music/Ori Music Demo' : '',
    tools,
    assistant
  };
  const approved = {
    label: 'REAPER Assistant',
    name: 'REAPER Assistant',
    team_digest: 'c'.repeat(64)
  };
  const view = () => {
    if (!base.open) return { open: false };
    const out = {
      open: true,
      folder: 'Ori Music Demo',
      tree_scan_scope: TREE_SCOPE,
      tree_scan_limit: 5000,
      picker_available: true,
      ...(overview ? { overview: true } : {})
    };
    if (base.tools)
      return {
        ...out,
        stage: 'tools',
        tools: {
          key: 'ori_reaper',
          quest_id: 'install_ori_reaper',
          plugin_name: 'Ori REAPER Plugin'
        },
        ...(base.assistant ? { assistant: approved } : {})
      };
    if (base.assistant) return { ...out, stage: 'assistant', assistant: approved };
    if (!base.initialized) return { ...out, stage: 'start', linked };
    out.revision = 4;
    if (!base.rootID) return { ...out, stage: 'connect' };
    Object.assign(out, { root_id: base.rootID, path: base.root, stage: 'list' });
    if (base.scan) out.status = base.scan;
    if (base.scan === 'running') out.stage = 'listing';
    if (base.scan === 'cut-off') Object.assign(out, { stage: 'interrupted', status: 'running' });
    if (['complete', 'partial'].includes(base.scan))
      Object.assign(out, { stage: 'result', songs: 8, partial: base.scan === 'partial' });
    return out;
  };
  // The Base's library as its summary tells it: the offer and the lead's
  // question while it was never asked; the fill once its details are on.
  const library = {
    question: asks
      ? {
          rows: 7,
          reader_name: 'Ori REAPER Plugin',
          not_read: [{ name: 'Logic Pro', count: 1 }],
          ...(lead ? { lead: { name: 'Music Production Manager', role: 'manager' } } : {})
        }
      : null,
    consent: false,
    dismissed: false,
    fill: null,
    polls: 0
  };
  const words = { noun: 'Song', noun_plural: 'Songs', roster_title: 'Songs' };
  const summary = () => {
    if (library.consent) {
      if (library.fill?.request?.state === 'working' && ++library.polls > 1) {
        library.fill =
          fillEnds === 'completed'
            ? {
                unfilled: 0,
                request: {
                  state: 'completed',
                  rows: 7,
                  started_by: 'owner',
                  filler_name: 'REAPER Assistant',
                  counts: { filled: 7 }
                }
              }
            : {
                unfilled: 4,
                request: {
                  state: 'stopped',
                  reason: 'plugin_failed',
                  rows: 7,
                  started_by: 'owner',
                  filler_name: 'REAPER Assistant',
                  counts: { filled: 3, left: 4 }
                }
              };
      }
      return {
        words,
        ...(library.fill ? { fill: library.fill } : { fill: { unfilled: 7 } }),
        ...(library.fill?.request?.state === 'completed'
          ? { fill_ranges: '6–24 tracks, 84–128 BPM' }
          : {}),
        ...(library.fill?.reason ? { fill_role: 'REAPER Assistant' } : {})
      };
    }
    if (!library.question) return { words };
    return {
      words,
      fill_offer: { rows: 7 },
      ...(library.dismissed ? {} : { fill_question: library.question })
    };
  };
  const calls = [];
  const fetchImpl = (url, options) => {
    const path = url.split('/library')[1];
    const body = JSON.parse(options.body || '{}');
    calls.push({ path, body, method: options.method || 'GET' });
    switch (path) {
      case '/base-setup':
        return Response.json(view());
      case '/summary':
        return Response.json(summary());
      case '/song-details':
        assert.deepEqual(
          { enabled: body.enabled, names: body.names, learn: body.learn },
          { enabled: true, names: true, learn: true }
        );
        if (library.consent || library.dismissed || !library.question)
          return Response.json(
            { error: 'Not set up to read', reason: 'song_details_not_granted' },
            { status: 409 }
          );
        library.consent = true;
        return Response.json({ song_details: { state: 'on', names: true } });
      case '/song-details/offer':
        assert.match(body.request_id, /^library-not-now-/);
        library.dismissed = true;
        return Response.json({ fill_question: null });
      case '/fill':
        assert.match(body.request_id, /^library-fill-/);
        library.fill = fillReason
          ? {
              unfilled: 7,
              reason: fillReason,
              request: { state: 'needs_owner', reason: fillReason, rows: 7, started_by: 'owner' }
            }
          : {
              unfilled: 7,
              request: {
                state: 'working',
                rows: 7,
                started_by: 'owner',
                filler_name: 'REAPER Assistant'
              }
            };
        return Response.json({ fill: library.fill });
      case '/initialize/review':
        return Response.json({ linked_count: linked, token: 'init' });
      case '/initialize/commit':
        base.initialized = true;
        return Response.json({});
      case '/roots/pick':
        return Response.json(cancel ? { cancelled: true } : { selection_token: 'pick' });
      case '/roots/review':
        assert.equal(body.selection_token, 'pick');
        return Response.json({
          root_path: picked,
          scope: 'folder names and project markers only',
          includes_scan: false,
          token: 'connect'
        });
      case '/roots/commit':
        base.root = picked;
        return Response.json({ root_id: 'root' });
      case '/base-setup/root':
        assert.deepEqual(body, { root_id: 'root' });
        base.rootID = 'root';
        return Response.json(view());
      case '/base-setup/dismiss':
        base.open = false;
        return Response.json(view());
      case '/sharing':
        assert.equal(body.enabled, true);
        assert.equal(body.hire, true);
        assert.equal(body.team_digest, 'c'.repeat(64));
        assert.match(body.request_id, /^library-base-setup-assistant-/);
        base.assistant = false;
        return Response.json({
          sharing: { state: 'on', hired: true, agent_name: 'REAPER Assistant' }
        });
      case '/roots/root/scans/review':
        assert.equal(body.include_subfolders, true);
        return Response.json({
          root_id: 'root',
          includes_scan: true,
          root_path: base.root,
          scope: changedScope ? 'also reads song details' : TREE_SCOPE,
          max_entries: 5000,
          interrupts_prior_scan: base.scan === 'cut-off',
          token: 'scan'
        });
      case '/roots/root/scans/commit':
        assert.equal(body.review_token, 'scan');
        base.scan = result;
        return Response.json({
          status: result,
          entries_seen: 40,
          skipped_links: 0,
          skipped_other: 0
        });
      default:
        throw Error(path);
    }
  };
  // The page's Songs dialog: the card opens it and reports each finished press.
  const songs = { opened: 0, changed: 0 };
  const page = withSongs
    ? { openSongs: () => songs.opened++, onSongsChanged: () => songs.changed++ }
    : {};
  // The tools' own install review: it installs them, or is closed.
  const reviewed = [];
  const reviewTools = async offer => {
    reviewed.push(offer);
    if (installs) base.tools = false;
    return installs ? 'continue' : 'cancel';
  };
  const load = () =>
    mountMapSetupCard(
      { workspaceId: 'home', workspaceSlug: 'home', fetchImpl, reviewTools, ...page },
      mount
    );
  const posts = () => calls.filter(c => c.method === 'POST').map(c => c.path);
  return { get, load, mount, base, calls, posts, songs, dataset, reviewed, library };
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
};

// lead-asks-to-learn: at "8 songs found" the Base's lead asks once, with every
// word of the switch's question, and one press learns them.
test('the lead asks at "8 songs found"; Learn them grants, fills once and ends on the result', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { initialized: true, rootID: 'root', scan: 'complete', asks: true });
  await f.load();
  assert.equal(f.get('h2').textContent, '8 songs found');
  assert.equal(f.get('[data-folder-ask]').hidden, false);
  assert.equal(f.get('[data-folder-ask-who]').hidden, false);
  assert.equal(f.get('[data-folder-ask-name]').textContent, 'Music Production Manager');
  assert.equal(f.get('[data-folder-ask-question]').textContent, 'Want me to learn the 7 songs?');
  assert.equal(
    f.get('[data-folder-ask-reads]').textContent,
    'Ori REAPER Plugin reads tempo, length, track count, track names, markers and regions from each project file, and Ori keeps only those. Nothing is changed, and audio is not opened. Turning this off clears everything it read.'
  );
  assert.equal(
    f.get('[data-folder-ask-unread]').textContent,
    "1 Logic Pro song can't be read this way."
  );
  assert.equal(f.get('[data-folder-later]').textContent, 'Dismiss');
  assert.deepEqual(f.posts(), [], 'opening the Map asks and reads nothing');

  // Opening Songs before answering keeps the card and its question.
  f.get('[data-folder-songs]').click();
  await settle();
  assert.equal(f.songs.opened, 1);
  assert.deepEqual(f.posts(), []);
  assert.equal(f.mount.hidden, false);

  await f.get('[data-folder-ask-learn]').click();
  assert.deepEqual(f.posts(), ['/song-details', '/fill']);
  assert.equal(f.get('[data-folder-ask]').hidden, true);
  assert.equal(f.get('[data-folder-fill]').hidden, false);
  assert.equal(
    f.get('[data-folder-fill-text]').textContent,
    'REAPER Assistant is reading details for 7 songs…'
  );
  assert.equal(f.get('[data-folder-later]').hidden, true, 'nothing to dismiss while it fills');
  assert.equal(f.get('[data-folder-path]').hidden, true);
  // Songs while it fills: the card stays and follows the fill.
  f.get('[data-folder-songs]').click();
  await settle();
  assert.equal(f.mount.hidden, false);
  assert.ok(!f.posts().includes('/base-setup/dismiss'));

  const changed = f.songs.changed;
  t.mock.timers.tick(2500);
  await settle();
  t.mock.timers.tick(2500);
  await settle();
  assert.equal(
    f.get('[data-folder-fill-text]').textContent,
    'Details read for 7 songs · read by REAPER Assistant.'
  );
  assert.equal(f.get('[data-folder-fill-ranges]').textContent, '6–24 tracks, 84–128 BPM.');
  assert.equal(f.get('[data-folder-later]').hidden, false);
  assert.ok(f.songs.changed > changed, 'the list is read again once filled');
  assert.deepEqual(f.posts(), ['/song-details', '/fill'], 'one consent and one fill');
  // A reload ends on the same result.
  await f.load();
  assert.equal(f.get('[data-folder-ask]').hidden, true);
  assert.match(f.get('[data-folder-fill-text]').textContent, /Details read for 7 songs/);
  // Open Songs now finishes the set-up, as before.
  f.get('[data-folder-songs]').click();
  await settle();
  assert.equal(f.posts().at(-1), '/base-setup/dismiss');
});

test('Not now records only the answer: no grant, no fill, and the card does not ask again', async t => {
  const f = fixture(t, { initialized: true, rootID: 'root', scan: 'complete', asks: true });
  await f.load();
  await f.get('[data-folder-ask-later]').click();
  assert.deepEqual(f.posts(), ['/song-details/offer']);
  assert.equal(f.library.consent, false);
  assert.equal(f.get('[data-folder-ask]').hidden, true);
  assert.equal(f.get('[data-folder-fill]').hidden, true);
  assert.equal(
    f.get('[data-folder-copy]').textContent,
    'They are in Songs. You choose which songs get a workspace.'
  );
  await f.load();
  assert.equal(f.get('[data-folder-ask]').hidden, true, 'not asked again after a reload');
});

test('a question answered elsewhere while the card was open is not answered twice', async t => {
  const f = fixture(t, { initialized: true, rootID: 'root', scan: 'complete', asks: true });
  await f.load();
  f.library.dismissed = true; // Not now from the lead's chip, or another tab.
  await f.get('[data-folder-ask-learn]').click();
  assert.deepEqual(f.posts(), []);
  assert.equal(f.library.consent, false);
  assert.match(f.get('[role="status"]').textContent, /answered somewhere else/);
  assert.equal(f.get('[data-folder-ask]').hidden, true);
});

test('with no assistant to fill them, the card says so after the press and links its one action', async t => {
  const f = fixture(t, {
    initialized: true,
    rootID: 'root',
    scan: 'complete',
    asks: true,
    fillReason: 'no_assistant'
  });
  await f.load();
  await f.get('[data-folder-ask-learn]').click();
  assert.equal(
    f.get('[data-folder-fill-text]').textContent,
    'This Base has no REAPER Assistant to read the songs’ details yet.'
  );
  const link = f.get('[data-folder-fill-link]');
  assert.equal(link.hidden, false);
  assert.equal(link.textContent, 'Add your REAPER Assistant');
  assert.equal(link.href, '/workspaces/home/assistant#projectLibrarySharing');
  assert.equal(f.get('[data-folder-fill-action]').hidden, true);
});

test('a fill that stops says how far it got and offers Try again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, {
    initialized: true,
    rootID: 'root',
    scan: 'complete',
    asks: true,
    fillEnds: 'stopped'
  });
  await f.load();
  await f.get('[data-folder-ask-learn]').click();
  t.mock.timers.tick(2500);
  await settle();
  t.mock.timers.tick(2500);
  await settle();
  assert.equal(f.get('[data-folder-fill-text]').textContent, 'Reading stopped after 3 of 7 songs.');
  const again = f.get('[data-folder-fill-action]');
  assert.equal(again.hidden, false);
  assert.equal(again.textContent, 'Try again');
  await again.click();
  assert.deepEqual(f.posts(), ['/song-details', '/fill', '/fill']);
});

test("no offer leaves today's card: no question and no fill line", async t => {
  const f = fixture(t, { initialized: true, rootID: 'root', scan: 'complete' });
  await f.load();
  assert.equal(f.get('[data-folder-ask]').hidden, true);
  assert.equal(f.get('[data-folder-fill]').hidden, true);
  assert.equal(f.get('[data-folder-later]').textContent, 'Dismiss');
});

test("a missing or paused lead: the card still asks, in the offer's words, without a face", async t => {
  const f = fixture(t, {
    initialized: true,
    rootID: 'root',
    scan: 'complete',
    asks: true,
    lead: false
  });
  await f.load();
  assert.equal(f.get('[data-folder-ask]').hidden, false);
  assert.equal(f.get('[data-folder-ask-who]').hidden, true);
  assert.equal(f.get('[data-folder-ask-question]').textContent, 'Want me to learn the 7 songs?');
});

// base-hires-assistant: a set-up that stopped before its tools and assistant
// finishes them first, in the press's order: the tools' own review, then the
// Base's own hire of the approved assistant, then the song list.
test('one press installs the tools through their own review, hires the approved assistant, then lists', async t => {
  const f = fixture(t, { tools: true, assistant: true });
  await f.load();
  assert.equal(f.get('h2').textContent, 'Install Ori REAPER Plugin');
  assert.match(f.get('[data-folder-copy]').textContent, /so REAPER Assistant was not hired/);
  assert.equal(f.get('[data-folder-action]').textContent, 'Install tools');
  assert.deepEqual(f.posts(), [], 'opening the Map runs nothing');
  await f.get('[data-folder-action]').click();
  assert.deepEqual(f.reviewed, [{ key: 'ori_reaper', quest_id: 'install_ori_reaper' }]);
  assert.deepEqual(f.posts(), [
    '/sharing',
    '/initialize/review',
    '/initialize/commit',
    '/roots/pick',
    '/roots/review',
    '/roots/commit',
    '/base-setup/root',
    '/roots/root/scans/review',
    '/roots/root/scans/commit'
  ]);
  assert.equal(f.get('h2').textContent, '8 songs found');
});

test('a closed tools review installs nothing and hires nobody', async t => {
  const f = fixture(t, { tools: true, assistant: true, installs: false });
  await f.load();
  await f.get('[data-folder-action]').click();
  assert.equal(f.reviewed.length, 1);
  assert.deepEqual(f.posts(), []);
  assert.equal(f.get('h2').textContent, 'Install Ori REAPER Plugin');
  assert.match(f.get('[role="status"]').textContent, /Nothing was installed/);
});

test('an approved assistant the press did not hire is hired from the Map, songs already listed', async t => {
  const f = fixture(t, { initialized: true, rootID: 'root', scan: 'complete', assistant: true });
  await f.load();
  assert.equal(f.get('h2').textContent, 'Hire REAPER Assistant');
  assert.match(
    f.get('[data-folder-copy]').textContent,
    /Turn that off any time in Team and settings/
  );
  assert.equal(f.get('[data-folder-songs]').hidden, true);
  await f.get('[data-folder-action]').click();
  assert.deepEqual(f.posts(), ['/sharing']);
  assert.equal(f.get('h2').textContent, '8 songs found');
  assert.deepEqual(f.reviewed, []);
});

for (const result of ['complete', 'partial'])
  test(`one press finishes what is left in order; the ${result} result stays until dismissed`, async t => {
    const f = fixture(t, { result });
    await f.load();
    assert.equal(f.mount.hidden, false);
    assert.equal(f.get('[data-folder-action]').textContent, 'Finish setup');
    assert.equal(f.get('[data-folder-songs]').hidden, true);
    assert.deepEqual(f.posts(), [], 'opening the Map runs nothing');
    await f.get('[data-folder-action]').click();
    assert.deepEqual(f.posts(), [
      '/initialize/review',
      '/initialize/commit',
      '/roots/pick',
      '/roots/review',
      '/roots/commit',
      '/base-setup/root',
      '/roots/root/scans/review',
      '/roots/root/scans/commit'
    ]);
    assert.equal(f.get('h2').textContent, '8 songs found');
    assert.equal(f.get('[data-folder-path]').textContent, '/music/Ori Music Demo');
    assert.equal(
      f.get('[data-folder-copy]').textContent.includes('weren’t checked'),
      result === 'partial'
    );
    // A reload shows the same result: it is the server's.
    await f.load();
    assert.equal(f.get('h2').textContent, '8 songs found');
    const open = f.get('[data-folder-songs]');
    assert.equal(open.hidden, false);
    assert.equal(open.textContent, 'Open Songs');
    assert.equal(f.get('[data-folder-later]').textContent, 'Dismiss');
    assert.ok(f.songs.changed >= 1);
    // Opening the list finishes the set-up: the card ends for good.
    open.click();
    assert.equal(f.songs.opened, 1);
    for (let i = 0; i < 3; i++) await new Promise(setImmediate);
    assert.equal(f.mount.hidden, true);
    assert.equal(f.posts().at(-1), '/base-setup/dismiss');
    await f.load();
    assert.equal(f.mount.hidden, true, 'finished for good');
  });

// music-base-active-songs: a Base whose Overview asks which songs the owner
// works on, and about reading them, ends the card at what was found. Nothing
// is asked or read here; one press goes to Overview and ends the card.
test('with an Overview that asks, "8 songs found" asks nothing and points there', async t => {
  const f = fixture(t, {
    initialized: true,
    rootID: 'root',
    scan: 'complete',
    asks: true,
    overview: true
  });
  const clicked = [];
  globalThis.document.querySelector = selector => ({ click: () => clicked.push(selector) });
  await f.load();
  assert.equal(f.get('h2').textContent, '8 songs found');
  assert.equal(
    f.get('[data-folder-copy]').textContent,
    'Choose the ones you’re working on from Overview.'
  );
  assert.equal(f.get('[data-folder-ask]').hidden, true, 'the question is the Overview’s');
  assert.equal(f.get('[data-folder-fill]').hidden, true);
  assert.equal(f.get('[data-folder-songs]').hidden, true);
  assert.equal(f.get('[data-folder-action]').textContent, 'Go to Overview');
  await f.get('[data-folder-action]').click();
  await settle();
  assert.deepEqual(clicked, ['[data-cmd-view-mode="details"]']);
  assert.deepEqual(f.posts(), ['/base-setup/dismiss'], 'nothing granted, read or filled');
});

test('with an Overview, every step before the result stays on the card', async t => {
  const f = fixture(t, { initialized: true, rootID: 'root', scan: 'cut-off', overview: true });
  await f.load();
  assert.match(f.get('h2').textContent, /was cut off/);
  assert.equal(f.get('[data-folder-action]').textContent, 'Find songs');
});

test('Dismiss ends the set-up for good without opening the list', async t => {
  const f = fixture(t, { initialized: true, rootID: 'root', scan: 'complete' });
  await f.load();
  await f.get('[data-folder-later]').click();
  assert.equal(f.mount.hidden, true);
  assert.equal(f.songs.opened, 0);
  assert.deepEqual(f.posts(), ['/base-setup/dismiss']);
  await f.load();
  assert.equal(f.mount.hidden, true);
});

test('a listing cut off by a restart: one press lists again, accepting the interruption it named', async t => {
  const f = fixture(t, { initialized: true, rootID: 'root', scan: 'cut-off' });
  await f.load();
  assert.match(f.get('h2').textContent, /was cut off/);
  assert.equal(f.get('[data-folder-action]').textContent, 'Find songs');
  await f.get('[data-folder-action]').click();
  assert.deepEqual(f.posts(), ['/roots/root/scans/review', '/roots/root/scans/commit']);
  assert.equal(f.get('h2').textContent, '8 songs found');
});

test('connected but not listed: one press finds the songs, nothing is connected again', async t => {
  const f = fixture(t, { initialized: true, rootID: 'root' });
  await f.load();
  assert.equal(f.get('h2').textContent, 'Find the songs in Ori Music Demo');
  await f.get('[data-folder-action]').click();
  assert.deepEqual(f.posts(), ['/roots/root/scans/review', '/roots/root/scans/commit']);
});

test('a review that differs is asked in the card; Not now commits nothing more', async t => {
  for (const [name, options, asked] of [
    ['saved links', { linked: 2 }, /2 linked songs/],
    ['another folder', { initialized: true, picked: '/music/Other Songs' }, /Other Songs/],
    ['a wider listing', { initialized: true, rootID: 'root', changedScope: true }, /song details/]
  ]) {
    await t.test(name, async st => {
      const f = fixture(st, options);
      await f.load();
      const press = f.get('[data-folder-action]').click();
      await new Promise(setImmediate);
      await new Promise(setImmediate);
      const said = `${f.get('[data-folder-path]').textContent} ${f.get('[data-folder-copy]').textContent}`;
      assert.match(said, asked);
      assert.equal(f.get('[data-folder-later]').textContent, 'Not now');
      await f.get('[data-folder-later]').click();
      await press;
      assert.equal(
        f.posts().some(path => path.endsWith('/commit')),
        false,
        f.posts().join(' ')
      );
      assert.equal(f.base.open, true, 'Not now on a question is not a dismissal');
    });
  }
});

test('a cancelled picker connects nothing', async t => {
  const f = fixture(t, { initialized: true, cancel: true });
  await f.load();
  assert.equal(f.get('[data-folder-action]').textContent, 'Choose folder');
  await f.get('[data-folder-action]').click();
  assert.deepEqual(f.posts(), ['/roots/pick']);
  assert.match(f.get('[role="status"]').textContent, /No folder was chosen/);
});

test('a running listing is followed until its result, and nothing is posted', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { initialized: true, rootID: 'root', scan: 'running' });
  await f.load();
  assert.equal(f.get('h2').textContent, 'Finding songs in Ori Music Demo…');
  assert.equal(f.get('[data-folder-action]').hidden, true);
  f.base.scan = 'complete';
  t.mock.timers.tick(2000);
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.get('h2').textContent, '8 songs found');
  assert.deepEqual(f.posts(), []);
});

test('no open set-up (another way, dismissed, read-only) draws nothing and posts nothing', async t => {
  const f = fixture(t, { open: false });
  await f.load();
  assert.equal(f.mount.hidden, true);
  assert.deepEqual(f.posts(), []);
});

test('no word on the card names a shelf, and without a Songs dialog it offers no way to one', async t => {
  const f = fixture(t, { withSongs: false });
  await f.load();
  const said = [];
  for (const key of ['h2', '[data-folder-copy]', '[data-folder-action]', '[data-folder-later]'])
    said.push(String(f.get(key).textContent || ''));
  await f.get('[data-folder-action]').click();
  for (const key of ['h2', '[data-folder-copy]', '[data-folder-action]', '[data-folder-later]'])
    said.push(String(f.get(key).textContent || ''));
  assert.equal(f.get('h2').textContent, '8 songs found');
  assert.equal(f.get('[data-folder-songs]').hidden, true);
  assert.equal(
    said.some(text => /shelf/i.test(text)),
    false,
    said.join(' | ')
  );
});
