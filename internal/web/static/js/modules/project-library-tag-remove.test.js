// Tests for removing a word songs hold (remove-used-tag) in
// project-library-tag-list.js and the tagging round: the question in Edit
// list's own line, its two buttons and Escape, the lines after the yes and
// after Undo, the Undo each removal offers and what each press sends.
//   node --test internal/web/static/js/modules/project-library-tag-remove.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  askText,
  editTagList,
  keptText,
  listChangeView,
  listEditText,
  listNouns,
  listUndoFor,
  renderTagListEditor,
  takeOffLabel
} from './project-library-tag-list.js';
import { tagList } from './project-library-tags.js';
import { TagRoundView } from './project-library-tag-round.js';

const words = (...values) => values.map(value => ({ value, count: 0, starter: true }));
const LIST = tagList({
  tag_list: {
    revision: 4,
    kinds: [
      { id: 'genre', label: 'Genre', words: words('hiphop', 'jazz', 'house') },
      { id: 'mood', label: 'Mood', words: words('dark') }
    ]
  }
});
const SONGS = { one: 'song', many: 'songs', tags: 'tags' };
const TAKEN = [
  { entry_id: 'a', if_fields_revision: 3, at: 0 },
  { entry_id: 'b', if_fields_revision: 5, at: 1 },
  { entry_id: 'c', if_fields_revision: 2, at: 0, value: 'House' }
];

test('the question reads naturally for one song, for many, and says who is left bare', () => {
  assert.equal(
    askText({ value: 'house', count: 3, untagged: 1 }, SONGS),
    '3 songs have #house. Take it off them too? 1 of them will have no tags left.'
  );
  assert.equal(askText({ value: 'house', count: 3 }), '3 songs have #house. Take it off them too?');
  assert.equal(
    askText({ value: 'house', count: 1, untagged: 1 }, SONGS),
    '1 song has #house. Take it off that song too? It will have no tags left.'
  );
  assert.equal(
    askText({ value: 'house', count: 1 }, SONGS),
    '1 song has #house. Take it off that song too?'
  );
  assert.equal(
    askText({ value: 'house', count: 2, untagged: 2 }, SONGS),
    '2 songs have #house. Take it off them too? Both will have no tags left.'
  );
  assert.equal(
    askText({ value: 'house', count: 140, untagged: 140 }, SONGS),
    '140 songs have #house. Take it off them too? All 140 will have no tags left.'
  );
  assert.equal(takeOffLabel(3, SONGS), 'Take it off 3 songs');
  assert.equal(takeOffLabel(1, SONGS), 'Take it off 1 song');
  assert.equal(keptText('house'), '#house stays on your list and on its songs.');
});

test("the Base's own words name the songs and the tags", () => {
  const nouns = listNouns(
    {
      source: 'package',
      noun: 'Track',
      noun_plural: 'Tracks',
      roster_title: 'Tracks and assistants',
      facts: [],
      fields: []
    },
    { id: 'tags', label: 'Labels' }
  );
  assert.deepEqual(nouns, { one: 'track', many: 'tracks', tags: 'labels' });
  assert.equal(
    askText({ value: 'lofi', count: 2, untagged: 1 }, nouns),
    '2 tracks have #lofi. Take it off them too? 1 of them will have no labels left.'
  );
  assert.equal(takeOffLabel(2, nouns), 'Take it off 2 tracks');
});

test('the line after the yes, and after Undo, says how many songs', () => {
  const remove = { action: 'remove', value: 'house', if_count: 3 };
  assert.equal(
    listEditText(
      { value: 'house', kind: 'genre', count: 3, taken_from: TAKEN },
      remove,
      LIST,
      SONGS
    ),
    'Took #house off 3 songs and off your list.'
  );
  assert.equal(
    listEditText(
      { value: 'house', kind: 'genre', count: 1, taken_from: TAKEN.slice(0, 1) },
      remove,
      LIST,
      SONGS
    ),
    'Took #house off 1 song and off your list.'
  );
  // Fewer by the press, down to none: a plain removal.
  assert.equal(
    listEditText({ value: 'house', kind: 'genre' }, remove, LIST, SONGS),
    'Removed #house from your list.'
  );
  const back = { action: 'put_back', value: 'house', kind: 'genre', took: 3 };
  assert.equal(
    listEditText({ value: 'house', kind: 'genre', count: 3 }, back, LIST, SONGS),
    '#house is back on 3 songs and on your list.'
  );
  assert.equal(
    listEditText({ value: 'house', kind: 'genre', count: 2 }, back, LIST, SONGS),
    '#house is back on 2 of 3 songs and on your list. 1 song changed since and keeps what it has.'
  );
  assert.equal(
    listEditText({ value: 'house', kind: 'genre', count: 1 }, back, LIST, SONGS),
    '#house is back on 1 of 3 songs and on your list. 2 songs changed since and keep what they have.'
  );
  assert.equal(
    listEditText({ value: 'house', kind: 'genre' }, back, LIST, SONGS),
    '#house is back on your list. The 3 songs changed since and keep what they have.'
  );
  assert.equal(
    listEditText({ value: 'house', kind: 'genre' }, { ...back, took: 1 }, LIST, SONGS),
    '#house is back on your list. The song changed since and keeps what it has.'
  );
  // Only songs a reading leaves out held it: said as a restore.
  assert.equal(
    listEditText({ value: 'house', kind: 'genre' }, { ...back, took: 0 }, LIST, SONGS),
    '#house is back under Genre.'
  );
});

test('each removal offers its own Undo; a refusal or a replay offers none', () => {
  assert.deepEqual(
    listUndoFor({ value: 'jazz', kind: 'genre' }, { action: 'remove', value: 'jazz' }),
    { action: 'restore', value: 'jazz', kind: 'genre' }
  );
  assert.deepEqual(
    listUndoFor(
      { value: 'house', kind: 'genre', count: 3, taken_from: TAKEN },
      { action: 'remove', value: 'House', if_count: 3 }
    ),
    { action: 'put_back', value: 'house', kind: 'genre', taken_from: TAKEN, took: 3 }
  );
  assert.equal(listUndoFor({ refused: 'in_use', count: 3 }, { action: 'remove' }), null);
  assert.equal(listUndoFor({ value: 'house', replay: true }, { action: 'remove' }), null);
  assert.equal(listUndoFor({ value: 'drill' }, { action: 'add' }), null);
});

test('a change becomes the editor: the question, the songs to read again, Refresh', () => {
  const asked = listChangeView(
    {
      outcome: { refused: 'in_use', value: 'house', kind: 'genre', count: 3, untagged: 1, list: {} }
    },
    { action: 'remove', value: 'house' },
    LIST,
    SONGS
  );
  assert.deepEqual(asked.ask, { value: 'house', kind: 'genre', count: 3, untagged: 1 });
  assert.equal(asked.focus, 'take-off');
  assert.equal(asked.undo, undefined);
  // The question comes back with the new number when more songs hold it.
  const again = listChangeView(
    { outcome: { refused: 'in_use', value: 'house', count: 4, list: {} } },
    { action: 'remove', value: 'house', if_count: 3 },
    LIST,
    SONGS
  );
  assert.equal(again.message, '4 songs have #house. Take it off them too?');
  const took = listChangeView(
    { outcome: { value: 'house', kind: 'genre', count: 3, taken_from: TAKEN, list: {} } },
    { action: 'remove', value: 'house', if_count: 3 },
    LIST,
    SONGS
  );
  assert.equal(took.songs, true);
  assert.equal(took.focus, 'undo');
  assert.equal(took.undo.action, 'put_back');
  const plain = listChangeView(
    { outcome: { value: 'jazz', kind: 'genre', list: {} } },
    { action: 'remove', value: 'jazz' },
    LIST,
    SONGS
  );
  assert.equal(plain.songs, false, 'a word no song holds reads no songs again');
  const undone = listChangeView(
    { outcome: { value: 'house', kind: 'genre', count: 3, list: {} } },
    { action: 'put_back', value: 'house', kind: 'genre', took: 3, taken_from: TAKEN },
    LIST,
    SONGS
  );
  assert.equal(undone.songs, true);
  assert.equal(undone.focus, 'remove:house', 'focus after Undo returns to the word’s ×');
  const stale = listChangeView({ changed: true }, { action: 'put_back' }, LIST, SONGS);
  assert.equal(stale.refresh, true);
  assert.equal(stale.focus, 'refresh');
});

test('the yes sends the number it showed; Undo sends the songs back, nothing more', async () => {
  const sent = [];
  const host = { post: async (path, body) => (sent.push(body), { value: 'house', list: {} }) };
  await editTagList(host, LIST, { action: 'remove', value: 'house', if_count: 3 });
  assert.equal(sent[0].if_count, 3);
  assert.equal(sent[0].taken_from, undefined);
  await editTagList(host, LIST, { action: 'remove', value: 'jazz' });
  assert.equal('if_count' in sent[1], false, '× alone carries no number');
  await editTagList(host, LIST, {
    action: 'put_back',
    value: 'house',
    kind: 'genre',
    took: 3,
    taken_from: TAKEN
  });
  assert.deepEqual(Object.keys(sent[2]).sort(), [
    'action',
    'idempotency_key',
    'if_list_revision',
    'kind',
    'taken_from',
    'value'
  ]);
  assert.deepEqual(sent[2].taken_from, TAKEN);
});

// A small DOM for the editor's line: elements with text, children and
// listeners; nothing is parsed as HTML.
function stubDocument() {
  const make = tag => {
    const element = {
      tagName: tag.toUpperCase(),
      children: [],
      dataset: {},
      attributes: {},
      listeners: {},
      className: '',
      textContent: '',
      disabled: false,
      classList: { add() {} },
      append(...nodes) {
        for (const item of nodes) if (typeof item === 'object') this.children.push(item);
      },
      replaceChildren() {
        this.children = [];
      },
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
      addEventListener(type, listener) {
        (this.listeners[type] ||= []).push(listener);
      },
      dispatch(type, event = {}) {
        for (const listener of this.listeners[type] || []) listener(event);
      }
    };
    return element;
  };
  return { createElement: make };
}

const all = element => [element, ...element.children.flatMap(all)];

test("the question is the editor's own line, announced, with Take it off and Keep it; Escape keeps it", () => {
  const previous = globalThis.document;
  globalThis.document = stubDocument();
  try {
    const box = globalThis.document.createElement('div');
    const pressed = [];
    const on = {
      takeOff: () => pressed.push('take-off'),
      keep: () => pressed.push('keep'),
      remove: () => {},
      move: () => {},
      add: () => '',
      more: () => {},
      done: () => {},
      undo: () => {},
      refresh: () => {}
    };
    const view = {
      list: LIST,
      openKinds: new Set(),
      message: askText({ value: '<b>house</b>', count: 3, untagged: 1 }, SONGS),
      ask: { value: '<b>house</b>', count: 3 },
      noun: SONGS
    };
    renderTagListEditor(box, view, on);
    const line = box.children[0];
    const status = line.children[0];
    assert.equal(status.attributes.role, 'status');
    assert.equal(status.attributes['aria-live'], 'polite');
    assert.match(status.textContent, /^3 songs have #<b>house<\/b>\. Take it off them too\?/);
    const buttons = line.children.filter(child => child.tagName === 'BUTTON');
    assert.deepEqual(
      buttons.map(button => [button.textContent, button.dataset.listFocus]),
      [
        ['Take it off 3 songs', 'take-off'],
        ['Keep it', 'keep']
      ]
    );
    buttons[0].dispatch('click');
    buttons[1].dispatch('click');
    let stopped = 0;
    const escape = {
      key: 'Escape',
      preventDefault() {},
      stopPropagation() {
        stopped++;
      }
    };
    box.dispatch('keydown', escape);
    assert.deepEqual(pressed, ['take-off', 'keep', 'keep']);
    assert.equal(stopped, 1, 'Escape goes no further than the question');
    // No question: Escape is left to the dialog, and the line has no buttons.
    renderTagListEditor(box, { ...view, ask: null, message: '' }, on);
    box.dispatch('keydown', escape);
    assert.equal(stopped, 1);
    assert.equal(pressed.length, 3);
    assert.equal(box.listeners.keydown.length, 1, 'one listener however often it is drawn');
    assert.equal(
      all(box.children[0]).some(child => child.dataset.listFocus === 'take-off'),
      false
    );
  } finally {
    globalThis.document = previous;
  }
});

const WORDS = {
  source: 'package',
  noun: 'Song',
  noun_plural: 'Songs',
  roster_title: 'Songs and assistants',
  facts: [],
  fields: [{ id: 'tags', label: 'Tags', kind: 'tags' }]
};
const row = (id, name) => ({ id, name, fields_revision: 1 });

function roundView(answers) {
  const posts = [];
  const view = new TagRoundView({
    section: () => null,
    field: () => ({ id: 'tags', label: 'Tags' }),
    words: () => WORDS,
    readOnly: () => false,
    timeZone: () => 'UTC',
    facts: () => [],
    closed: () => {},
    request: async () => ({
      sitting: '2026-12-01T00:00:00Z',
      left: 2,
      passed: 0,
      batch: { rows: [row('a', 'Harbor Lights'), row('b', 'Low Tide')] },
      tag_list: { revision: 4, kinds: LIST.kinds }
    }),
    post: async (path, body) => {
      posts.push([path, body]);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    }
  });
  return { view, posts };
}

test('in the round: ask, take it off with the picks kept and said, then Undo puts it back', async () => {
  const without = {
    revision: 5,
    kinds: [{ ...LIST.kinds[0], words: words('hiphop', 'jazz') }, LIST.kinds[1]]
  };
  const { view, posts } = roundView([
    {
      refused: 'in_use',
      value: 'house',
      kind: 'genre',
      count: 3,
      untagged: 1,
      list: { revision: 4, kinds: LIST.kinds }
    },
    { value: 'house', kind: 'genre', count: 3, taken_from: TAKEN, list: without },
    { value: 'house', kind: 'genre', count: 2, list: { revision: 6, kinds: LIST.kinds } }
  ]);
  await view.begin();
  view.draft.setAll('house', true);
  view.draft.set('a', 'jazz', true);
  await view.listChange({ action: 'remove', value: 'house' });
  assert.equal(
    view.listMessage,
    '3 songs have #house. Take it off them too? 1 of them will have no tags left.'
  );
  assert.ok(view.draft.allOn('house'), 'nothing is turned off by the question');
  // The question wrote nothing; its yes carries the number it showed.
  assert.equal(posts.length, 1);
  const ask = view.listAsk;
  await view.listChange({ action: 'remove', value: ask.value, if_count: ask.count });
  assert.equal(posts[1][1].if_count, 3);
  assert.equal(view.listAsk, null);
  assert.equal(
    view.listMessage,
    'Took #house off 3 songs and off your list. #house left your list, so it is off for Harbor Lights, Low Tide.'
  );
  assert.deepEqual(view.draft.tagsOf('a'), ['jazz'], 'the other picks stay');
  assert.equal(view.listUndo.action, 'put_back');
  await view.listChange(view.listUndo);
  assert.equal(posts[2][1].action, 'put_back');
  assert.deepEqual(posts[2][1].taken_from, TAKEN);
  assert.equal(posts[2][1].if_list_revision, 5);
  assert.equal(
    view.listMessage,
    '#house is back on 2 of 3 songs and on your list. 1 song changed since and keeps what it has.'
  );
  assert.equal(view.listUndo, null);
  view.close('');
});

test('in the round: another change closes the question; a stale press writes nothing and offers Refresh', async () => {
  const { view } = roundView([
    {
      refused: 'in_use',
      value: 'house',
      kind: 'genre',
      count: 3,
      list: { revision: 4, kinds: LIST.kinds }
    },
    { value: 'drill', list: { revision: 5, kinds: LIST.kinds } },
    {
      refused: 'in_use',
      value: 'house',
      kind: 'genre',
      count: 3,
      list: { revision: 5, kinds: LIST.kinds }
    },
    Object.assign(new Error('changed'), { status: 409, reason: 'tag_list_changed' })
  ]);
  await view.begin();
  await view.listChange({ action: 'remove', value: 'house' });
  assert.ok(view.listAsk);
  await view.listChange({ action: 'add', value: 'drill', kind: 'genre' });
  assert.equal(view.listAsk, null, 'any other list change closes the question');
  await view.listChange({ action: 'remove', value: 'house' });
  await view.listChange({ action: 'remove', value: 'house', if_count: 3 });
  assert.equal(view.listAsk, null);
  assert.equal(view.listRefresh, true);
  assert.equal(view.listUndo, null);
  assert.match(view.listMessage, /changed somewhere else/);
  view.close('');
});
