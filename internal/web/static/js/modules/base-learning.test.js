// Tests for base-learning.js: the Base's lead asks to learn the songs from its
// chip once the set-up card is closed (lead-asks-to-learn).
//   node --test internal/web/static/js/modules/base-learning.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_ANSWERED_EVENT,
  BASE_LEARNING_EVENT,
  baseLearning,
  baseLearningCue,
  watchBaseLearning
} from './base-learning.js';

const words = { noun: 'Song', noun_plural: 'Songs', roster_title: 'Songs' };
const question = {
  rows: 7,
  reader_name: 'REAPER',
  not_read: [{ name: 'Logic Pro', count: 1 }],
  lead: { name: 'Demo Manager', role: 'orchestrator' }
};
const asking = {
  workspaceSlug: 'home',
  setupOpen: false,
  summary: { words, fill_question: question }
};
const running = {
  unfilled: 7,
  request: {
    id: 'f1',
    state: 'working',
    rows: 7,
    started_by: 'owner',
    filler_name: 'REAPER Assistant'
  }
};
const completed = {
  unfilled: 0,
  request: {
    id: 'f1',
    state: 'completed',
    rows: 7,
    started_by: 'owner',
    filler_name: 'REAPER Assistant',
    counts: { filled: 7 }
  }
};

// A document just big enough for the balloon bodies.
function fakeDoc() {
  const make = tag => {
    const node = {
      tag,
      className: '',
      textContent: '',
      dataset: {},
      children: [],
      attributes: {},
      listeners: {},
      append(...kids) {
        for (const kid of kids) {
          if (typeof kid === 'object') {
            kid.parent = node;
            node.children.push(kid);
          }
        }
      },
      setAttribute(name, value) {
        node.attributes[name] = value;
      },
      addEventListener(type, listener) {
        node.listeners[type] = listener;
      },
      querySelectorAll(selector) {
        const found = [];
        const walk = each => {
          for (const kid of each.children) {
            if (selector === 'button' && kid.tag === 'button') found.push(kid);
            walk(kid);
          }
        };
        walk(node);
        return found;
      },
      closest: () => null,
      focus() {}
    };
    return node;
  };
  return { createElement: make };
}

const texts = node => [node.textContent, ...node.children.flatMap(texts)].filter(Boolean);
const find = (node, test) =>
  test(node) ? node : node.children.map(kid => find(kid, test)).find(Boolean) || null;

test('the card open, no question, or no lead: the chip asks nothing', () => {
  assert.equal(baseLearningCue(null), null);
  assert.equal(baseLearningCue({ ...asking, setupOpen: true }), null, 'the card asks');
  // music-base-active-songs: the Overview asks, and shows the reading there.
  assert.equal(baseLearningCue({ ...asking, overview: true }), null, 'the Overview asks');
  assert.equal(baseLearningCue({ ...asking, summary: { words } }), null);
  const leaderless = { ...asking, summary: { words, fill_question: { ...question, lead: null } } };
  assert.equal(baseLearningCue(leaderless), null, 'a missing or paused lead asks nothing');
});

test('the lead asks once, in the Base words, with the same two answers as the card', async () => {
  const answers = [];
  const cue = baseLearningCue(asking, { answer: async learn => answers.push(learn), doc: null });
  assert.equal(cue.kind, 'report');
  assert.equal(cue.agent, 'Demo Manager');
  assert.equal(cue.line, 'Demo Manager asks to learn the songs · Answer');
  assert.equal(cue.announce, 'Demo Manager asks to learn the songs');
  assert.equal(cue.activate, undefined, 'Answer opens the balloon with the question');
  const body = cue.body(fakeDoc());
  assert.deepEqual(texts(body), [
    'Want me to learn the 7 songs?',
    'REAPER reads tempo, length, track count, track names, markers and regions from each project file, and Ori keeps only those. Nothing is changed, and audio is not opened. Turning this off clears everything it read.',
    'Learn them',
    'Not now',
    "1 Logic Pro song can't be read this way."
  ]);
  const learn = find(body, node => node.dataset.baseLearning === 'learn');
  const later = find(body, node => node.dataset.baseLearning === 'not-now');
  await learn.listeners.click();
  assert.equal(learn.disabled, true, 'one press');
  await later.listeners.click();
  assert.deepEqual(answers, [true, false]);
});

test('while a fill runs the chip says so, and the announcement does not change with it', () => {
  const state = {
    ...asking,
    summary: { words, fill: running, fill_lead: { name: 'Demo Manager' } }
  };
  const cue = baseLearningCue(state);
  assert.equal(cue.kind, 'live');
  assert.equal(cue.line, 'REAPER Assistant is reading details for 7 songs…');
  assert.equal(cue.announce, 'Learning the songs');
  const later = baseLearningCue({
    ...state,
    summary: { ...state.summary, fill: { ...running, request: { ...running.request, rows: 6 } } }
  });
  assert.equal(later.announce, cue.announce);
  assert.equal(baseLearningCue({ ...state, summary: { words, fill: running } }), null, 'no lead');
});

test('this page answer ends on the same result as the card; a fill that needs the owner links its action', () => {
  const ended = {
    ...asking,
    answered: true,
    lead: { name: 'Demo Manager' },
    summary: { words, fill: completed, fill_ranges: '6–24 tracks, 84–128 BPM' }
  };
  const cue = baseLearningCue(ended);
  assert.equal(cue.kind, 'report', 'what the owner follows stays in front');
  assert.equal(cue.line, 'Details read for 7 songs · read by REAPER Assistant.');
  assert.deepEqual(texts(cue.body(fakeDoc())), [
    'Details read for 7 songs · read by REAPER Assistant.',
    '6–24 tracks, 84–128 BPM.'
  ]);
  // Not this page's answer: nothing is said about an old fill.
  assert.equal(baseLearningCue({ ...ended, answered: false }), null);
  const needs = baseLearningCue({
    ...ended,
    summary: {
      words,
      fill_role: 'REAPER Assistant',
      fill: {
        unfilled: 7,
        reason: 'no_assistant',
        request: { id: 'f2', state: 'needs_owner', reason: 'no_assistant', rows: 7 }
      }
    }
  });
  assert.equal(needs.line, 'This Base has no REAPER Assistant to read the songs’ details yet.');
  const link = find(needs.body(fakeDoc()), node => node.tag === 'a');
  assert.equal(link.textContent, 'Add your REAPER Assistant');
  assert.equal(link.href, '/workspaces/home/assistant#projectLibrarySharing');
});

// A fake Base for the watcher: its set-up card and summary, and the answers.
function base(t, { open = false } = {}) {
  const lib = { open, consent: false, dismissed: false, fill: null, polls: 0 };
  const posts = [];
  const fetchImpl = async (url, options = {}) => {
    const path = url.split('/library')[1];
    const body = JSON.parse(options.body || '{}');
    if (options.method === 'POST') posts.push(path);
    const json = (value, status = 200) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { 'Content-Type': 'application/json' }
      });
    switch (path) {
      case '/base-setup':
        return json({ open: lib.open });
      case '/summary':
        if (lib.consent) {
          if (lib.fill?.request?.state === 'working' && ++lib.polls > 1) lib.fill = completed;
          return json({
            words,
            fill: lib.fill || { unfilled: 7 },
            fill_lead: { name: 'Demo Manager' }
          });
        }
        return json(
          lib.dismissed
            ? { words, fill_offer: { rows: 7 } }
            : { words, fill_offer: { rows: 7 }, fill_question: question }
        );
      case '/song-details':
        assert.equal(body.learn, true);
        lib.consent = true;
        return json({ song_details: { state: 'on' } });
      case '/song-details/offer':
        lib.dismissed = true;
        return json({ fill_question: null });
      case '/fill':
        lib.fill = running;
        return json({ fill: running });
      default:
        return json({ error: 'nope' }, 404);
    }
  };
  const events = new EventTarget();
  const seen = [];
  events.addEventListener(BASE_LEARNING_EVENT, event => seen.push(event.detail.workspaceId));
  const watcher = watchBaseLearning('home', {
    workspaceSlug: 'home',
    fetchImpl,
    doc: events,
    pollMs: 2500
  });
  t.after(() => watcher.stop());
  return { lib, posts, watcher, events, seen };
}

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));
};

test('the watcher reads the Base, and Learn them is one grant and one fill', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = base(t);
  await settle();
  assert.equal(baseLearning('home'), f.watcher);
  assert.ok(f.seen.includes('home'), 'the chip is told');
  assert.equal(
    baseLearningCue(f.watcher.state()).line,
    'Demo Manager asks to learn the songs · Answer'
  );
  await f.watcher.answer(true);
  assert.deepEqual(f.posts, ['/song-details', '/fill']);
  assert.equal(baseLearningCue(f.watcher.state()).kind, 'live');
  t.mock.timers.tick(2500);
  await settle();
  t.mock.timers.tick(2500);
  await settle();
  const cue = baseLearningCue(f.watcher.state());
  assert.equal(cue.kind, 'report', 'what the owner follows stays in front');
  assert.equal(cue.agent, 'Demo Manager');
});

test('Not now records only the answer; the chip then asks nothing', async t => {
  const f = base(t);
  await settle();
  await f.watcher.answer(false);
  assert.deepEqual(f.posts, ['/song-details/offer']);
  assert.equal(f.lib.consent, false);
  assert.equal(baseLearningCue(f.watcher.state()), null);
});

test('answered on the card, or the card still open: the chip does not answer twice', async t => {
  const f = base(t, { open: true });
  await settle();
  assert.equal(baseLearningCue(f.watcher.state()), null, 'the card asks');
  await f.watcher.answer(true);
  assert.deepEqual(f.posts, []);
  // The card is dismissed: told, the chip reads the Base again and asks.
  f.lib.open = false;
  f.events.dispatchEvent(new CustomEvent(BASE_ANSWERED_EVENT, { detail: { workspaceId: 'home' } }));
  await settle();
  assert.equal(baseLearningCue(f.watcher.state()).kind, 'report');
  // Not now on the card meanwhile: the chip's Learn them changes nothing.
  f.lib.dismissed = true;
  await f.watcher.answer(true);
  assert.deepEqual(f.posts, []);
  assert.match(f.watcher.state().note, /answered somewhere else/);
});
