// Tests for library-fill.js: what a Home says about filling in its sheet, with
// one sentence and at most one action for every state.
//   node --test internal/web/static/js/modules/library-fill.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  fillCredit,
  fillResult,
  fillRunning,
  libraryFillOfferView,
  libraryFillQuestionView,
  libraryFillView
} from './library-fill.js';
import { ProjectLibraryPanel } from './project-library.js';

const words = { noun: 'Song', noun_plural: 'Songs', roster_title: 'Songs and assistants' };
const options = { words, role: 'App Assistant' };

// lead-asks-to-learn: the lead's question in the Base's words, the rows nothing
// installed reads by application, and the lead's name.
test('libraryFillQuestionView asks in the Base words and names what is not read', () => {
  assert.equal(libraryFillQuestionView(null), null);
  assert.equal(libraryFillQuestionView({ rows: 0 }, { words }), null);
  assert.deepEqual(libraryFillQuestionView({ rows: 1 }, { words }), {
    rows: 1,
    ask: 'Want me to learn the 1 song?',
    notRead: '',
    lead: ''
  });
  const view = libraryFillQuestionView(
    {
      rows: 7,
      lead: { name: ' Music Production Manager ' },
      not_read: [
        { name: 'Logic Pro', count: 1 },
        { name: 'Ableton Live', count: 2 },
        { count: 3 },
        { name: 'Nothing', count: 0 }
      ]
    },
    { words }
  );
  assert.equal(view.ask, 'Want me to learn the 7 songs?');
  assert.equal(view.lead, 'Music Production Manager');
  assert.equal(
    view.notRead,
    "1 Logic Pro song, 2 Ableton Live songs and 3 other songs can't be read this way."
  );
});
const request = (overrides = {}) => ({
  id: 'f1',
  state: 'completed',
  started_by: 'owner',
  filler_name: 'App Assistant',
  rows: 200,
  counts: { filled: 200 },
  ...overrides
});
const view = (status, extra = options) => libraryFillView(status, extra);
const TRY = { id: 'fill', label: 'Try again' };
const LEARN = { id: 'fill', label: 'Read song details' };

test('nothing to say: no status, or nothing asked and nothing waiting', () => {
  assert.equal(view(null), null);
  assert.equal(view({ unfilled: 0 }), null);
  assert.equal(
    view({ unfilled: 0, request: request({ state: 'stopped', reason: 'restarted' }) }),
    null
  );
});

test('a running fill says who fills, how many and who asked', () => {
  const running = request({ state: 'working', started_by: 'manager', starter_name: 'Manager' });
  assert.deepEqual(view({ unfilled: 200, request: running }), {
    status: 'running',
    text: 'App Assistant is reading details for 200 songs… Asked by Manager.',
    action: null
  });
  // A reason never replaces a run that is working.
  assert.equal(view({ unfilled: 200, reason: 'no_model', request: running }).status, 'running');
  assert.equal(
    view({ unfilled: 1, request: request({ state: 'submitted', rows: 1 }) }).text,
    'App Assistant is reading details for 1 song…'
  );
  assert.equal(fillRunning({ request: running }), true);
  assert.equal(fillRunning({ request: request() }), false);
  assert.equal(fillRunning(null), false);
});

test('a finished fill says what it did, who asked and who filled', () => {
  assert.deepEqual(view({ unfilled: 0, request: request() }), {
    status: 'completed',
    text: 'Details read for 200 songs · read by App Assistant.',
    action: null
  });
  const partial = request({
    started_by: 'manager',
    starter_name: 'Manager',
    counts: { filled: 197, too_large: 1, unreadable: 1, failed: 1 }
  });
  assert.deepEqual(view({ unfilled: 1, request: partial }), {
    status: 'completed',
    text: 'Details read for 197 of 200 songs · 1 too large to read · 2 could not be read · Asked by Manager · read by App Assistant.',
    action: TRY
  });
  // A later scan left more: the owner's control is offered, by its own name.
  assert.deepEqual(view({ unfilled: 12, request: request() }), {
    status: 'completed',
    text: 'Details read for 200 songs · read by App Assistant. Details aren’t read for 12 songs yet.',
    action: LEARN
  });
  // What changed since it was listed needs a rescan, not another try.
  assert.deepEqual(
    view({ unfilled: 2, request: request({ counts: { filled: 198, changed: 2 } }) }).action,
    { id: 'rescan', label: 'Rescan' }
  );
  assert.deepEqual(
    view({ unfilled: 3, request: request({ counts: { filled: 197, changed: 2, failed: 1 } }) })
      .action,
    TRY
  );
  assert.equal(
    fillResult({ rows: 1, counts: { changed: 1 } }, words),
    'Details read for 0 of 1 song · 1 changed while being read'
  );
  assert.equal(fillCredit({ started_by: 'manager', starter_name: 'Manager' }), 'Asked by Manager');
  assert.equal(fillCredit(null), '');
});

test('a file that held nothing is never counted as read for its details', () => {
  const read = (counts, rows = 7) => view({ unfilled: 0, request: request({ rows, counts }) }).text;
  assert.equal(
    read({ filled: 7, empty: 7 }),
    'No details were found in 7 songs · read by App Assistant.'
  );
  assert.equal(
    read({ filled: 1, empty: 1 }, 1),
    'No details were found in 1 song · read by App Assistant.'
  );
  assert.equal(
    read({ filled: 6, empty: 6, unreadable: 1 }),
    'No details were found in 6 of 7 songs · 1 could not be read · read by App Assistant.'
  );
  assert.equal(
    read({ filled: 7, empty: 3 }),
    'Details read for 4 of 7 songs · 3 had no details · read by App Assistant.'
  );
  assert.equal(
    read({ filled: 6, empty: 2, unreadable: 1 }),
    'Details read for 4 of 7 songs · 2 had no details · 1 could not be read · read by App Assistant.'
  );
  // Never more empty than read, whatever is sent.
  assert.equal(
    read({ filled: 2, empty: 9, failed: 5 }),
    'No details were found in 2 of 7 songs · 5 could not be read · read by App Assistant.'
  );
});

test('a Home that was never asked says how many, and its button asks', () => {
  assert.deepEqual(libraryFillOfferView({ rows: 7 }, { words }), {
    status: 'offer',
    text: 'Details aren’t read for 7 songs yet.',
    action: { id: 'ask', label: 'Read song details' }
  });
  assert.equal(
    libraryFillOfferView({ rows: 1 }, { words }).text,
    'Details aren’t read for 1 song yet.'
  );
  assert.equal(libraryFillOfferView({ rows: 2 }).text, 'Details aren’t read for 2 projects yet.');
  for (const none of [null, undefined, {}, { rows: 0 }, { rows: -1 }, { rows: '7' }])
    assert.equal(libraryFillOfferView(none, { words }), null);
});

test('when nobody asked, the Home says how many and offers the control', () => {
  assert.deepEqual(view({ unfilled: 12 }), {
    status: 'waiting',
    text: 'Details aren’t read for 12 songs yet.',
    action: LEARN
  });
  assert.equal(view({ unfilled: 1 }).text, 'Details aren’t read for 1 song yet.');
  // Without declared words the neutral noun is used.
  assert.equal(libraryFillView({ unfilled: 2 }).text, 'Details aren’t read for 2 projects yet.');
  assert.equal(libraryFillView({ unfilled: 2 }).action.label, 'Read project details');
});

test('each reason that needs the owner has one sentence and one action', () => {
  const link = (label, href) => ({ id: 'link', label, href });
  for (const [reason, text, action, update] of [
    [
      'no_model',
      'App Assistant has no model, so the songs’ details are not read.',
      link('Choose a model', '/settings')
    ],
    [
      'no_assistant',
      'This Base has no App Assistant to read the songs’ details yet.',
      { id: 'assistant', label: 'Add your App Assistant' }
    ],
    [
      'assistant_missing',
      'Your App Assistant is gone, so the songs’ details are not read.',
      { id: 'assistant', label: 'Add the assistant again' }
    ],
    ['plugin_update', 'Update Some App to read songs.', link('Update', '/plugins'), 'Some App'],
    ['plugin_update', 'Update the plugin to read songs.', link('Update', '/plugins')],
    [
      'package_update',
      'This Base needs its Some Package update to keep reading songs. Nothing saved is lost.',
      link('Review the update', '?upgrade=review'),
      'Some Package'
    ]
  ]) {
    const stopped = request({ state: 'needs_owner', reason });
    const got = view({ unfilled: 3, reason, update, request: stopped });
    assert.deepEqual([got.status, got.text, got.action], ['needs_owner', text, action], reason);
    // Once the owner has acted the reason is gone, and Try again is the action.
    const fixed = view({ unfilled: 3, request: stopped });
    assert.deepEqual([fixed.status, fixed.action], ['waiting', TRY], reason);
  }
  // A reason this page has no words for falls back to what is waiting.
  assert.equal(view({ unfilled: 3, reason: 'something_new' }).status, 'waiting');
});

test('each way a fill stopped has one sentence and Try again', () => {
  for (const [reason, text] of [
    ['plugin_failed', 'Reading stopped after 64 of 200 songs.'],
    ['time_limit', 'Reading stopped after 64 of 200 songs.'],
    ['restarted', 'Reading stopped when Ori restarted.'],
    ['details_off', 'Reading stopped when the details were switched off.'],
    ['no_call', 'App Assistant did not start reading the songs.'],
    ['model_error', 'App Assistant did not start reading the songs.']
  ]) {
    const stopped = request({ state: 'stopped', reason, counts: { filled: 64, left: 136 } });
    const got = view({ unfilled: 136, request: stopped });
    assert.deepEqual([got.status, got.text, got.action], ['stopped', text, TRY], reason);
  }
});

test('the page starts a fill, keeps its key until answered, and shows nothing without one', async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id))
      elements.set(id, {
        id,
        hidden: true,
        textContent: '',
        dataset: {},
        setAttribute() {},
        disabled: false,
        href: ''
      });
    return elements.get(id);
  };
  const previous = globalThis.document;
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  const timers = [];
  const previousTimer = globalThis.setTimeout;
  globalThis.setTimeout = work => timers.push(work);
  try {
    const panel = new ProjectLibraryPanel({ workspaceId: 'home' });
    panel.status = () => {};
    panel.renderQueueControls = () => {};
    panel.state = {
      sharing: { role_label: 'App Assistant' },
      roots: [],
      provider_read_only: false
    };
    panel.summary = {
      words,
      fill: { unfilled: 3 },
      facts_read: { status: 'stopped', reason: 'restarted' }
    };
    panel.renderFactsRead();
    const retry = element('projectLibraryFactsReadRetry');
    assert.equal(
      element('projectLibraryFactsReadText').textContent,
      'Details aren’t read for 3 songs yet.'
    );
    assert.deepEqual(
      [retry.hidden, retry.textContent, retry.dataset.fillAction],
      [false, 'Read song details', 'fill']
    );

    const posts = [];
    let fail = true;
    panel.post = async (path, body) => {
      posts.push({ path, body });
      if (fail) throw new Error('lost');
      return { fill: { unfilled: 3, request: request({ state: 'submitted', rows: 3 }) } };
    };
    let scans = 0;
    panel.rescanAll = async () => {
      scans += 1;
    };
    await panel.runFactsReadAction(retry);
    fail = false;
    await panel.runFactsReadAction(retry);
    assert.deepEqual(
      posts.map(item => item.path),
      ['/fill', '/fill']
    );
    assert.equal(posts[0].body.request_id, posts[1].body.request_id, 'a lost reply is replayed');
    assert.equal(scans, 0, 'a fill scans nothing');
    assert.match(
      element('projectLibraryFactsReadText').textContent,
      /is reading details for 3 songs/
    );
    assert.equal(retry.hidden, true);

    // It looks again while it runs, and reads the shelf once when it has ended.
    assert.equal(timers.length, 1);
    let refreshes = 0;
    panel.refresh = async () => {
      refreshes += 1;
    };
    panel.loadSummary = async () => {
      panel.summary = {
        words,
        fill: { unfilled: 0, request: request({ rows: 3, counts: { filled: 3 } }) }
      };
    };
    await timers[0]();
    assert.deepEqual([refreshes, timers.length], [1, 1]);

    // A Home the hand-off does not reach says nothing, whatever an earlier Ori left.
    panel.summary = { words, facts_read: { status: 'stopped', reason: 'restarted' } };
    panel.renderFactsRead();
    assert.equal(element('projectLibraryFactsRead').hidden, true);
    // Rescan is the Home's own scan.
    retry.dataset.fillAction = 'rescan';
    await panel.runFactsReadAction(retry);
    assert.equal(scans, 1);
  } finally {
    globalThis.document = previous;
    globalThis.setTimeout = previousTimer;
  }
});

test('the module names no application, format or column, and no noun for a project', () => {
  const source = readFileSync(new URL('./library-fill.js', import.meta.url), 'utf8').toLowerCase();
  for (const word of ['reaper', '.rpp', 'ableton', 'tempo', 'bpm', 'marker', 'album', 'music'])
    assert.equal(source.includes(word), false, word);
});
