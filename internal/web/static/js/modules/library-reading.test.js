// Tests for library-reading.js and library-reading-review.js — the owner's
// review of a suggested reading as pictures, and what is left out.
//   node --test internal/web/static/js/modules/library-reading.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  confirmMessage,
  reasonLabel,
  renderReadings,
  rulesMessage,
  rulingView
} from './library-reading.js';
import {
  afterWords,
  barParts,
  looseYears,
  MAX_SQUARES,
  MAX_TILES,
  pairLeaving,
  pairOptions,
  pairWhy,
  pictureSentence,
  pictureTitle,
  RULE_MAX,
  ruleSentences,
  rulesWords,
  pictureWords,
  savePayload,
  shownAfter,
  tickable
} from './library-reading-review.js';

const WORDS = {
  source: 'package',
  noun: 'Song',
  noun_plural: 'Songs',
  roster_title: 'Songs and assistants',
  facts: [],
  fields: []
};

function makeNode(tag) {
  const listeners = {};
  return {
    tagName: tag.toUpperCase(),
    children: [],
    className: '',
    dataset: {},
    attributes: {},
    style: {},
    hidden: false,
    disabled: false,
    checked: false,
    _text: '',
    get textContent() {
      return this.children.length ? this.children.map(c => c.textContent).join('') : this._text;
    },
    set textContent(value) {
      this.children = [];
      this._text = String(value);
    },
    set innerHTML(_value) {
      throw new Error('innerHTML must not be used');
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    addEventListener(type, fn) {
      listeners[type] = fn;
    },
    fire(type) {
      return listeners[type]?.();
    }
  };
}

function all(root, predicate, out = []) {
  if (predicate(root)) out.push(root);
  for (const child of root.children || []) all(child, predicate, out);
  return out;
}

function draw(view, overrides = {}) {
  const previous = globalThis.document;
  globalThis.document = { createElement: makeNode };
  const section = makeNode('section');
  const title = makeNode('h3');
  const body = makeNode('div');
  const calls = [];
  try {
    renderReadings(section, title, body, view, {
      words: WORDS,
      readOnly: false,
      onSave: (...args) => calls.push(['save', ...args.slice(0, -1)]),
      onPutBack: (...args) => calls.push(['put-back', ...args.slice(0, -1)]),
      onClear: (...args) => calls.push(['clear', ...args.slice(0, -1)]),
      ...overrides
    });
  } finally {
    globalThis.document = previous;
  }
  const buttons = all(body, n => n.tagName === 'BUTTON');
  const ticks = all(body, n => n.tagName === 'INPUT');
  return { section, title, body, calls, buttons, ticks };
}

// As the server draws it: three albums, two clients, templates left out and
// thirteen loose songs over three years; one set-up song stays.
const ALBUMS = {
  id: 'kept:o_a',
  kind: 'groups',
  name: 'Albums',
  level: 1,
  count: 15,
  rulings: ['o_a'],
  sentence: 'One folder per album; each folder in it is a song.',
  tiles: [
    { name: 'Blue', count: 6 },
    { name: 'Red', count: 5 },
    { name: 'Green', count: 4 }
  ]
};
const CLIENTS = {
  id: 'kept:o_c',
  kind: 'groups',
  name: 'Clients',
  level: 1,
  count: 6,
  rulings: ['o_c'],
  tiles: [
    { name: 'Acme', count: 4 },
    { name: 'Nova', count: 2 }
  ]
};
const TEMPLATES = {
  id: 'left_out:template',
  kind: 'left_out',
  reason: 'template',
  count: 3,
  stays: 1,
  rulings: ['o_t'],
  leaves: ['e1', 'e2'],
  kept_back: ['e9'],
  folders: [{ id: 'o_t', name: 'Templates', count: 3, stays: 1 }]
};
const LOOSE = {
  id: 'loose',
  kind: 'loose',
  count: 4,
  saved: ['2024-03-01T12:00:00Z', '2025-06-01T12:00:00Z', '2025-07-01T12:00:00Z', '']
};

function reviewView(pictures, extra = {}) {
  return {
    revision: 4,
    left_out_total: 1,
    folders: [
      {
        root_id: 'r',
        folder: 'Music',
        rulings: [],
        left_out: [],
        suggestion: { id: 's', suggested_by: 'Portfolio Manager', rulings: [] },
        review: {
          suggestion_id: 's',
          suggested_by: 'Portfolio Manager',
          shown: 40,
          count: pictures.reduce((sum, p) => sum + p.count, 0),
          loose_digest: 'd'.repeat(64),
          pictures,
          ...extra
        }
      }
    ]
  };
}

test('a ruling reads with its counts, in the package’s own noun', () => {
  const albums = { id: 'o_a', name: 'Albums', verdict: 'kept', candidates: 187, groups: 5 };
  assert.equal(rulingView(albums, WORDS).detail, '187 songs in 5 groups');
  assert.equal(rulingView({ ...albums, candidates: 1, groups: 0 }, WORDS).detail, '1 song');
  assert.equal(rulingView({ ...albums, groups: 1 }, null).detail, '187 projects in 1 group');
  assert.equal(
    rulingView({ verdict: 'left_out', reason: 'template', candidates: 9 }, WORDS).detail,
    '9 folders left out, templates'
  );
  assert.equal(rulingView({}, WORDS).name, 'Unnamed folder');
  assert.equal(reasonLabel('a path'), 'other');
});

test('nothing waiting, left out or confirmed draws nothing', () => {
  for (const view of [
    null,
    {},
    { folders: [] },
    { folders: [{ root_id: 'r', rulings: [], left_out: [] }] }
  ])
    assert.equal(draw(view).section.hidden, true);
});

test('each picture says its facts in words: groups, folders left out and years', () => {
  assert.deepEqual(pictureTitle(ALBUMS, WORDS), {
    title: 'Albums',
    detail: '15 songs in 3 groups'
  });
  assert.equal(pictureWords(ALBUMS, WORDS), 'Blue: 6 songs · Red: 5 songs · Green: 4 songs');
  assert.deepEqual(pictureTitle(TEMPLATES, WORDS), {
    title: 'Left out: templates',
    detail: '3 songs in 1 folder · 1 has its own workspace and stays'
  });
  assert.equal(pictureWords(TEMPLATES, WORDS), 'Templates: 3 songs');
  assert.equal(
    pictureTitle({ ...ALBUMS, inside: 'Music / Work', tiles: [{ name: '', count: 2 }] }, WORDS)
      .detail,
    '15 songs'
  );
  assert.equal(pictureTitle(LOOSE, WORDS).title, 'Loose songs by the year they were last saved');
  assert.equal(pictureWords(LOOSE, WORDS), '2024: 1 song · 2025: 2 songs · No save date: 1 song');
  assert.deepEqual(looseYears(['', 'bad', '2026-01-01T12:00:00Z']), [
    { year: '2026', count: 1 },
    { year: '', count: 2 }
  ]);
});

test('the bar has one part a picture, with words that add up', () => {
  const { parts, total } = barParts(
    reviewView([ALBUMS, CLIENTS, TEMPLATES, LOOSE]).folders[0].review,
    WORDS
  );
  assert.equal(total, 28);
  assert.deepEqual(
    parts.map(p => p.label),
    ['15 in Albums', '6 in Clients', '3 left out, templates', '4 loose']
  );
});

test('the list after saving counts what ticked pictures leave out and unticked ones keep', () => {
  const review = reviewView([ALBUMS, TEMPLATES, LOOSE]).folders[0].review;
  const every = new Set(review.pictures.map(p => p.id));
  assert.equal(shownAfter(review, every), 38);
  assert.equal(
    afterWords(review, every, WORDS),
    'Afterwards the list will show 38 songs (now 40).'
  );
  // Unticked templates keep a song another reading left out: it comes back.
  const without = new Set(['kept:o_a', 'loose']);
  assert.equal(shownAfter(review, without), 41);
  assert.equal(shownAfter({ ...review, pictures: [ALBUMS] }, new Set()), 40);
  assert.equal(
    afterWords({ ...review, pictures: [ALBUMS] }, new Set(), WORDS),
    'Afterwards the list still shows 40 songs.'
  );
});

test('the review is pictures, all ticked, and saves only the ticked rulings with the loose songs drawn', () => {
  const { section, title, body, calls, buttons, ticks } = draw(
    reviewView([ALBUMS, CLIENTS, TEMPLATES, LOOSE])
  );
  assert.equal(section.hidden, false);
  assert.equal(title.textContent, 'How your songs are organised');
  assert.equal(section.dataset.readingWaiting, '1');
  assert.match(
    body.textContent,
    /Suggested by Portfolio Manager\. Tick each picture that is right\./
  );
  assert.match(body.textContent, /Nothing on disk is moved, renamed or deleted/);
  const fields = all(body, n => n.tagName === 'TEXTAREA');
  assert.equal(fields[0].value, 'One folder per album; each folder in it is a song.');
  assert.equal(fields[1].value, ''); // Clients: the read wrote none
  assert.match(fields[3].value, /^Songs that are not in a group folder stay loose/);
  assert.equal(fields[4].dataset.readingOwn, '');
  assert.match(body.textContent, /Afterwards the list will show 38 songs \(now 40\)\./);
  assert.match(body.textContent, /later suggestions don’t ask about those folders again/);
  assert.deepEqual(
    ticks.map(t => [t.dataset.readingPicture, t.checked]),
    [
      ['kept:o_a', true],
      ['kept:o_c', true],
      ['left_out:template', true],
      ['loose', true]
    ]
  );
  // Every song of the tiles is a square, and the squares are hidden from a
  // screen reader that reads the words instead.
  const squares = all(body, n => n.tagName === 'I');
  assert.equal(squares.length, 21);
  const tiles = all(body, n => n.className === 'reading-review-tiles');
  assert.equal(tiles[0].attributes['aria-hidden'], 'true');
  assert.deepEqual(
    buttons.map(b => b.textContent),
    ['Save these as rules', 'Not now']
  );
  ticks[2].checked = false;
  ticks[2].fire('change');
  assert.match(body.textContent, /Afterwards the list will show 41 songs/);
  buttons[0].fire('click');
  assert.deepEqual(calls[0].slice(0, 2), ['save', 'r']);
  const sent = calls[0][2];
  assert.deepEqual(sent.ruling_ids, ['o_a', 'o_c']);
  assert.equal(sent.loose_digest, 'd'.repeat(64));
  assert.equal(sent.rules.sentences.length, 2);
  assert.equal(sent.rules.sentences[0], 'One folder per album; each folder in it is a song.');
});

test('each ticked picture’s sentence is saved as written, with the owner’s own, and an unticked one is not', () => {
  const view = reviewView([ALBUMS, CLIENTS, LOOSE]);
  view.rules = { approved: 18, max: 20, revision: 'rev-1' };
  const { body, calls, ticks } = draw(view);
  const fields = all(body, n => n.tagName === 'TEXTAREA');
  assert.match(
    body.textContent,
    /This Base has 18 of its 20 rules\. Saving adds 2 sentences as rules/
  );
  // The owner edits Clients' empty sentence and types one of their own.
  fields[1].value = '  Each client  has a folder. ';
  fields[1].fire('input');
  fields[3].value = 'Never treat Voice Memos as songs.';
  fields[3].fire('input');
  assert.match(body.textContent, /These 4 sentences would make 22, more than it holds/);
  // Unticking the loose picture leaves its sentence out.
  ticks[2].checked = false;
  ticks[2].fire('change');
  assert.match(body.textContent, /would make 21/);
  const long = 'x'.repeat(RULE_MAX + 1);
  fields[0].value = long;
  fields[0].fire('input');
  assert.match(body.textContent, /301 of 300 characters: too long to be a rule/);
  all(body, n => n.tagName === 'BUTTON' && n.textContent === 'Save these as rules')[0].fire(
    'click'
  );
  assert.deepEqual(calls[0][2].rules, {
    revision: 'rev-1',
    sentences: [long, 'Each client has a folder.', 'Never treat Voice Memos as songs.']
  });
});

test('with no sentence ticked Save says so, and a read-only Base shows each sentence as text', () => {
  const quiet = draw(reviewView([CLIENTS]));
  assert.equal(quiet.buttons.map(b => b.textContent)[0], 'Save');
  assert.match(quiet.body.textContent, /No sentence is ticked, so saving adds none/);
  assert.equal(ruleSentences({ pictures: [CLIENTS] }, new Set(['kept:o_c'])).length, 0);
  const shown = draw(reviewView([ALBUMS]), { readOnly: true });
  assert.equal(all(shown.body, n => n.tagName === 'TEXTAREA').length, 0);
  assert.match(shown.body.textContent, /One folder per album; each folder in it is a song\./);
  assert.equal(pictureSentence(PAIRS, WORDS).startsWith('A folder named like another song'), true);
  assert.equal(
    rulesWords({ approved: 3, max: 20 }, 1),
    'This Base has 3 of its 20 rules. Saving adds 1 sentence as a rule, each exactly as written above.'
  );
});

test('what a save did to the rules is said, and sentences it could not save wait with Save these again', () => {
  assert.equal(
    rulesMessage({ saved: ['a', 'b'], already: ['c'], approved: 9, max: 20 }),
    'Saved 2 sentences as rules. 1 sentence was already in Memory, so not added twice. This Base now has 9 of its 20 rules.'
  );
  assert.match(
    rulesMessage({ error: 'This Base has 20 of its 20 rules.', approved: 20 }),
    /^The reading is saved\. This Base has 20/
  );
  const pendingRules = new Map([
    [
      'r',
      {
        confirmKey: 'k1',
        sentences: ['Too long one', 'Fine one'],
        refused: [{ text: 'Too long one', reason: 'It is longer than 300 characters.' }],
        message: 'The reading is saved. One was not.'
      }
    ]
  ]);
  const { section, body, calls } = draw(
    { folders: [] },
    {
      pendingRules,
      onSaveRules: (...args) => calls.push(['rules', ...args.slice(0, -1)]),
      onDropRules: (...args) => calls.push(['drop', ...args.slice(0, -1)])
    }
  );
  assert.equal(section.hidden, false);
  assert.match(body.textContent, /The reading is saved\. One was not\./);
  assert.match(body.textContent, /It is longer than 300 characters\./);
  const fields = all(body, n => n.tagName === 'TEXTAREA');
  fields[0].value = 'Short now';
  const buttons = all(body, n => n.tagName === 'BUTTON');
  buttons[0].fire('click');
  buttons[1].fire('click');
  assert.deepEqual(calls, [
    ['rules', 'r', 'k1', ['Short now', 'Fine one']],
    ['drop', 'r']
  ]);
  assert.match(draw({ folders: [] }, { notice: 'Saved.' }).body.textContent, /Saved\./);
});

test('a picture that changed since it was suggested cannot be ticked and is never sent', () => {
  const stale = { ...TEMPLATES, out_of_date: true, rulings: [] };
  assert.equal(tickable(stale), false);
  const { body, calls, buttons, ticks } = draw(reviewView([stale, ALBUMS]));
  assert.equal(ticks[0].disabled, true);
  assert.equal(ticks[0].checked, false);
  assert.match(body.textContent, /changed since it was suggested/);
  buttons[0].fire('click');
  assert.deepEqual(calls[0][2].ruling_ids, ['o_a']);
  assert.deepEqual(savePayload({ pictures: [stale] }, new Set([stale.id])), {
    suggestion_id: '',
    ruling_ids: []
  });
});

test('twelve or more groups show as eleven tiles and the rest as a number', () => {
  const many = {
    ...ALBUMS,
    count: 14 * 40,
    tiles: Array.from({ length: 14 }, (_, i) => ({ name: `Album ${i + 1}`, count: 40 }))
  };
  const { body } = draw(reviewView([many]));
  const tiles = all(body, n => n.className === 'reading-review-tile');
  assert.equal(tiles.length, MAX_TILES);
  assert.match(body.textContent, /and 3 more groups/);
  assert.match(body.textContent, new RegExp(`\\+${40 - MAX_SQUARES}`));
  assert.match(pictureWords(many, WORDS), /Album 14: 40 songs/);
});

test('a read-only Home sees the pictures with no tick and no Save', () => {
  const { body, buttons, ticks } = draw(reviewView([ALBUMS, LOOSE]), { readOnly: true });
  assert.equal(ticks.length, 0);
  assert.equal(buttons.length, 0);
  assert.match(body.textContent, /nothing can be saved/);
  assert.match(body.textContent, /Blue: 6 songs/);
});

test('Not now sends nothing and keeps the review waiting, ready to open again', () => {
  const later = new Set();
  const { body, calls, buttons } = draw(reviewView([ALBUMS]), { later });
  const previous = globalThis.document;
  globalThis.document = { createElement: makeNode };
  test.after?.(() => {
    globalThis.document = previous;
  });
  buttons[1].fire('click');
  assert.deepEqual(calls, []);
  assert.ok(later.has('r'));
  assert.match(body.textContent, /Nothing was saved\. The review waits here\./);
  const reopen = all(body, n => n.tagName === 'BUTTON');
  assert.deepEqual(
    reopen.map(b => b.textContent),
    ['Open the review']
  );
  reopen[0].fire('click');
  assert.equal(later.has('r'), false);
  assert.match(body.textContent, /Tick each picture/);
  // A redraw keeps a put-off review put off.
  later.add('r');
  assert.match(draw(reviewView([ALBUMS]), { later }).body.textContent, /waits here/);
});

test('left out is listed with its reason, and a branch or one folder goes back', () => {
  const view = {
    revision: 5,
    left_out_total: 52,
    folders: [
      {
        root_id: 'r',
        folder: 'Music',
        can_clear: true,
        rulings: [{ id: 'o_a', name: 'Albums', verdict: 'kept', candidates: 187, groups: 5 }],
        left_out: [
          {
            id: 'o_t',
            name: 'Templates',
            verdict: 'left_out',
            reason: 'template',
            candidates: 1,
            folders: [{ id: 'o_t', name: 'Templates' }],
            total: 1
          },
          {
            id: 'o_b',
            name: 'Old',
            inside: 'Albums / Blue',
            verdict: 'left_out',
            reason: 'backup_or_older_version',
            candidates: 51,
            folders: [
              { id: 'o_1', name: 'One old' },
              { id: 'o_2', name: 'Two old' }
            ],
            total: 51
          }
        ]
      }
    ]
  };
  const { section, title, body, calls, buttons } = draw(view);
  assert.equal(title.textContent, 'What counts as songs');
  assert.equal(section.dataset.readingWaiting, '0');
  assert.match(body.textContent, /Left out: 52 folders/);
  assert.match(body.textContent, /and 49 more/);
  assert.match(body.textContent, /Albums: 187 songs in 5 groups/);
  assert.deepEqual(
    buttons.map(b => b.attributes['aria-label'] || b.textContent),
    [
      'Put back Templates',
      'Put back Old',
      'Put back One old',
      'Put back Two old',
      'Clear this reading'
    ]
  );
  buttons[0].fire('click');
  buttons[2].fire('click');
  buttons[4].fire('click');
  assert.deepEqual(calls, [
    ['put-back', 'r', 'o_t', 'Templates'],
    ['put-back', 'r', 'o_1', 'One old'],
    ['clear', 'r', 'Music']
  ]);
  assert.equal(draw(view, { readOnly: true }).buttons.length, 0);
});

test('a cleared reading with nothing else is not shown', () => {
  const view = {
    folders: [{ root_id: 'r', folder: 'Music', rulings: [], left_out: [], cleared: true }]
  };
  assert.equal(draw(view).section.hidden, true);
});

// Six older versions, as the acceptance demo's: each pair's older folder
// leaves its own song.
const pair = (n, extra = {}) => ({
  id: `p_${n}`,
  keep: `o_new${n}`,
  members: [
    { id: `o_new${n}`, name: `Song ${n}`, saved: '2026-10-01T12:00:00Z', leaves: `n${n}` },
    { id: `o_old${n}`, name: `Song ${n} v1`, saved: '2026-09-01T12:00:00Z', leaves: `e${n}` }
  ],
  ...extra
});
const PAIRS = {
  id: 'pairs',
  kind: 'pairs',
  count: 6,
  pairs: [1, 2, 3, 4, 5, 6].map(n => pair(n))
};

test('a pair offers the other way round and keep both, and never leaves out a set-up folder', () => {
  const p = pair(1);
  assert.deepEqual(pairOptions(p, 'o_new1'), [
    { label: 'The other way round', keep: 'o_old1' },
    { label: 'Keep both', keep: '' }
  ]);
  assert.deepEqual(pairOptions(p, 'o_old1')[0], { label: 'The other way round', keep: 'o_new1' });
  assert.deepEqual(
    pairOptions(p, '').map(o => o.label),
    ['Leave out Song 1 v1', 'Leave out Song 1']
  );
  assert.deepEqual(
    pairLeaving(p, 'o_new1').map(m => m.id),
    ['o_old1']
  );
  const setUp = pair(2, {
    keep: '',
    why: 'set_up',
    members: [pair(2).members[0], { ...pair(2).members[1], set_up: true }]
  });
  assert.equal(pairWhy(setUp), 'Song 2 v1 has its own workspace, so it stays.');
  assert.deepEqual(
    pairOptions(setUp, '').map(o => o.label),
    ['Leave out Song 2']
  );
  assert.deepEqual(pairLeaving(setUp, 'o_new2'), []);
  const three = {
    id: 'p_3',
    why: 'several',
    members: [
      { id: 'a', name: 'Tri v3' },
      { id: 'b', name: 'Tri v2' },
      { id: 'c', name: 'Tri v1' }
    ]
  };
  assert.equal(
    pairWhy(three),
    '3 folders share one name. Choose the one to keep, or keep them all.'
  );
  assert.deepEqual(
    pairOptions(three, '').map(o => o.label),
    ['Keep only Tri v3', 'Keep only Tri v2', 'Keep only Tri v1']
  );
  assert.equal(pairOptions(three, 'a').at(-1).label, 'Keep them all');
  assert.match(pairWhy({ why: 'same_time', members: [] }), /saved at the same time/);
});

test('the list after saving follows each pair’s choice and the pairs tick', () => {
  const review = reviewView([PAIRS]).folders[0].review;
  const ticked = new Set(['pairs']);
  assert.equal(shownAfter(review, ticked), 34);
  const choices = new Map([['p_1', 'o_old1']]);
  assert.equal(shownAfter(review, ticked, choices), 34); // the other way round
  choices.set('p_2', '');
  assert.equal(shownAfter(review, ticked, choices), 35); // keep both
  assert.equal(shownAfter(review, new Set(), choices), 40); // unticked: every pair stays
  assert.deepEqual(savePayload(review, ticked, choices).pairs.slice(0, 3), [
    { id: 'p_1', keep: 'o_old1' },
    { id: 'p_2', keep: '' },
    { id: 'p_3', keep: 'o_new3' }
  ]);
  assert.equal(savePayload(review, new Set(), choices).pairs_ticked, false);
});

test('pairs are drawn as words: the one that leaves beside the one that stays, and a press changes which', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: makeNode };
  try {
    const { body, calls, buttons } = draw(reviewView([PAIRS]));
    assert.match(
      body.textContent,
      /Older versions6 folders look like an older version of another song · 6 pairs/
    );
    assert.match(body.textContent, /Song 1 v1saved .*2026 · leaves the list/);
    assert.match(body.textContent, /Afterwards the list will show 34 songs \(now 40\)\./);
    const round = buttons.find(b => b.textContent === 'The other way round');
    round.fire('click');
    const row = all(body, n => n.dataset?.pair === 'p_1')[0];
    assert.match(row.textContent, /Song 1saved .* · leaves the list/);
    assert.match(row.textContent, /Song 1 v1saved .* · stays/);
    const keepBoth = all(body, n => n.tagName === 'BUTTON' && n.textContent === 'Keep both')[1];
    keepBoth.fire('click');
    assert.match(body.textContent, /Afterwards the list will show 35 songs \(now 40\)\./);
    all(body, n => n.tagName === 'BUTTON' && n.textContent.startsWith('Save'))[0].fire('click');
    assert.equal(calls[0][2].pairs_ticked, true);
    assert.deepEqual(calls[0][2].pairs.slice(0, 2), [
      { id: 'p_1', keep: 'o_old1' },
      { id: 'p_2', keep: '' }
    ]);
  } finally {
    globalThis.document = previous;
  }
});

test('the answer says what happened, with the songs counted as read', () => {
  assert.equal(
    confirmMessage({ pairs_left: 5, pairs_kept: 1 }, WORDS),
    '5 older versions left out · 1 pair kept whole.'
  );
  assert.equal(
    confirmMessage({ applied: 2, declined: 1, out_of_date: 1, seen: 13 }, WORDS),
    '2 confirmed · 1 kept as it was · 1 changed since it was suggested, so it was not applied · 13 songs counted as read.'
  );
  assert.equal(confirmMessage({ declined: 2 }), '2 kept as they were.');
  assert.match(confirmMessage({ loose_out_of_date: true }), /changed since you opened this/);
  assert.match(
    confirmMessage({ seen: 1, unread: 4 }, WORDS),
    /1 song counted as read\. 4 could not/
  );
  assert.equal(confirmMessage({}), 'Nothing changed.');
});
