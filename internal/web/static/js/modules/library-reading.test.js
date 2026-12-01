// Tests for library-reading.js — the owner's one-list review of a suggested
// reading, and what is left out.
//   node --test internal/web/static/js/modules/library-reading.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  confirmLabel,
  confirmMessage,
  reasonLabel,
  renderReadings,
  rulingView
} from './library-reading.js';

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
      onConfirm: (...args) => calls.push(['confirm', ...args.slice(0, -1)]),
      onPutBack: (...args) => calls.push(['put-back', ...args.slice(0, -1)]),
      onClear: (...args) => calls.push(['clear', ...args.slice(0, -1)]),
      ...overrides
    });
  } finally {
    globalThis.document = previous;
  }
  return { section, title, body, calls, buttons: all(body, n => n.tagName === 'BUTTON') };
}

const ALBUMS = { id: 'o_a', name: 'Albums', verdict: 'kept', candidates: 187, groups: 5 };
const TEMPLATES = {
  id: 'o_t',
  name: 'Templates',
  verdict: 'left_out',
  reason: 'template',
  candidates: 9
};
const BACKUPS = {
  id: 'o_b',
  name: 'Old',
  inside: 'Albums / Blue',
  verdict: 'left_out',
  reason: 'backup_or_older_version',
  candidates: 3,
  stays: 1,
  note: '<b>dated</b>'
};

function suggestion(...rulings) {
  return {
    revision: 4,
    left_out_total: 0,
    folders: [
      {
        root_id: 'r',
        folder: 'Music',
        rulings: [],
        left_out: [],
        suggestion: { id: 's', suggested_by: 'Portfolio Manager', rulings }
      }
    ]
  };
}

test('a ruling reads with its counts, in the package’s own noun', () => {
  assert.equal(rulingView(ALBUMS, WORDS).detail, '187 songs in 5 groups');
  assert.equal(rulingView({ ...ALBUMS, candidates: 1, groups: 0 }, WORDS).detail, '1 song');
  assert.equal(rulingView({ ...ALBUMS, groups: 1 }, null).detail, '187 projects in 1 group');
  assert.equal(rulingView(TEMPLATES, WORDS).detail, '9 folders left out, templates');
  assert.equal(
    rulingView(BACKUPS, WORDS).detail,
    '3 folders left out, backups or older versions · 1 has its own workspace and stays'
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

test('the review is one list, ticked, and confirms only what is ticked', () => {
  const { section, title, body, calls, buttons } = draw(suggestion(ALBUMS, TEMPLATES, BACKUPS));
  assert.equal(section.hidden, false);
  assert.equal(title.textContent, 'Which folders are songs?');
  assert.equal(section.dataset.readingWaiting, '1');
  assert.match(body.textContent, /Suggested by Portfolio Manager\. Tick what you agree with\./);
  assert.match(body.textContent, /Albums \/ Blue \/ Old/);
  assert.match(body.textContent, /Portfolio Manager’s note: <b>dated<\/b>/);
  const ticks = all(body, n => n.tagName === 'INPUT');
  assert.deepEqual(
    ticks.map(t => t.checked),
    [true, true, true]
  );
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].textContent, 'Confirm');
  ticks[1].checked = false;
  ticks[1].fire('change');
  assert.equal(buttons[0].textContent, 'Confirm 2 of 3');
  buttons[0].fire('click');
  assert.deepEqual(calls, [['confirm', 'r', 's', ['o_a', 'o_b']]]);
});

test('a ruling whose folder changed cannot be ticked and is never sent', () => {
  const { body, calls, buttons } = draw(suggestion({ ...TEMPLATES, out_of_date: true }, ALBUMS));
  const ticks = all(body, n => n.tagName === 'INPUT');
  assert.equal(ticks[0].disabled, true);
  assert.equal(ticks[0].checked, false);
  assert.match(body.textContent, /changed since it was suggested/);
  buttons[0].fire('click');
  assert.deepEqual(calls, [['confirm', 'r', 's', ['o_a']]]);
  const stale = draw(suggestion({ ...TEMPLATES, out_of_date: true }));
  assert.equal(stale.buttons[0].textContent, 'Dismiss');
  stale.buttons[0].fire('click');
  assert.deepEqual(stale.calls, [['confirm', 'r', 's', []]]);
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
        rulings: [ALBUMS],
        left_out: [
          { ...TEMPLATES, candidates: 1, folders: [{ id: 'o_t', name: 'Templates' }], total: 1 },
          {
            ...BACKUPS,
            candidates: 51,
            stays: 0,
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

test('the answer says what happened', () => {
  assert.equal(
    confirmMessage({ applied: 2, declined: 1, out_of_date: 1 }),
    '2 confirmed · 1 kept as it was · 1 changed since it was suggested, so it was not applied.'
  );
  assert.equal(confirmMessage({ declined: 2 }), '2 kept as they were.');
  assert.equal(confirmMessage({}), 'Nothing changed.');
  assert.equal(confirmLabel(0, 3), 'Keep everything as it is');
  assert.equal(confirmLabel(0, 0), 'Dismiss');
});
