// Tests for project-library-tag-list.js (tags-by-kind 3.0): the Edit list
// lines, its Move to choices, one typed word, and the change it sends; and the
// round keeping its picks across a change.
//   node --test internal/web/static/js/modules/project-library-tag-list.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIST_CHANGED_TEXT,
  droppedPicksText,
  editTagList,
  listEditText,
  listFocusAfter,
  listFocusTarget,
  moveTargets,
  typedListWord
} from './project-library-tag-list.js';
import { tagList } from './project-library-tags.js';
import { TagRoundView } from './project-library-tag-round.js';

const words = (...values) => values.map(value => ({ value, count: 0, starter: true }));
const LIST = tagList({
  tag_list: {
    revision: 4,
    kinds: [
      { id: 'genre', label: 'Genre', words: words('hiphop', 'jazz', 'house') },
      { id: 'type', label: 'Type', words: words('beat') },
      { id: 'mood', label: 'Mood', words: words('dark') }
    ]
  }
});

test('the line after each change, and why nothing changed', () => {
  assert.equal(
    listEditText({ value: 'drill' }, { action: 'add', value: 'drill', kind: 'genre' }, LIST),
    'Added #drill under Genre.'
  );
  assert.equal(
    listEditText({ value: 'jazz', kind: 'genre' }, { action: 'remove', value: 'jazz' }, LIST),
    'Removed #jazz from your list.'
  );
  assert.equal(
    listEditText({ value: 'beat' }, { action: 'move', value: 'beat', kind: 'other' }, LIST),
    'Moved #beat to Other.'
  );
  assert.equal(
    listEditText({ value: 'jazz' }, { action: 'restore', value: 'jazz', kind: 'genre' }, LIST),
    '#jazz is back under Genre.'
  );
  // R25: how many songs hold it; R23: where it lives.
  assert.equal(
    listEditText(
      { refused: 'in_use', value: 'house', count: 3, kind: 'genre' },
      { action: 'remove', value: 'house' },
      LIST
    ),
    '3 songs have #house, so it stays on your list.'
  );
  assert.equal(
    listEditText({ refused: 'in_use', value: 'house', count: 1 }, { action: 'remove' }, LIST),
    '1 song has #house, so it stays on your list.'
  );
  assert.equal(
    listEditText(
      { refused: 'elsewhere', value: 'dark', kind: 'mood' },
      { action: 'add', value: 'Dark', kind: 'genre' },
      LIST
    ),
    '#dark is already under Mood. Use Move to.'
  );
  assert.match(LIST_CHANGED_TEXT, /changed somewhere else.*Refresh/);
  assert.equal(
    droppedPicksText('jazz', ['Harbor Lights', 'Low Tide']),
    '#jazz left your list, so it is off for Harbor Lights, Low Tide.'
  );
});

test('focus goes where the next press is, and only to a control in the document', () => {
  assert.equal(listFocusAfter({ action: 'remove', value: 'rock' }, { value: 'rock' }), 'undo');
  assert.equal(
    listFocusAfter({ action: 'add', value: 'drill', kind: 'genre' }, { value: 'drill' }),
    'add:genre'
  );
  assert.equal(
    listFocusAfter({ action: 'move', value: 'for-sam', kind: 'type' }, { value: 'for-sam' }),
    'move:for-sam'
  );
  assert.equal(
    listFocusAfter({ action: 'restore', value: 'Rock', kind: 'genre' }, { value: 'Rock' }),
    'remove:rock'
  );
  assert.equal(
    listFocusAfter({ action: 'remove', value: 'House' }, { refused: 'in_use', value: 'house' }),
    'remove:house'
  );
  assert.equal(
    listFocusAfter({ action: 'add', value: 'dark', kind: 'genre' }, { refused: 'elsewhere' }),
    'add:genre'
  );
  const undo = { dataset: { listFocus: 'undo' }, disabled: false };
  const off = { dataset: { listFocus: 'done' }, disabled: true };
  const root = { querySelectorAll: () => [off, undo] };
  assert.equal(listFocusTarget(root, 'undo'), undo);
  assert.equal(listFocusTarget(root, 'done'), null, 'a disabled control takes no focus');
  assert.equal(listFocusTarget(root, ''), null);
});

test('Move to offers every other kind, Other included', () => {
  assert.deepEqual(
    moveTargets(LIST, 'genre').map(kind => kind.label),
    ['Type', 'Mood', 'Other']
  );
  assert.deepEqual(
    moveTargets(LIST, 'other').map(kind => kind.label),
    ['Genre', 'Type', 'Mood']
  );
});

test('one word at a time into an Add field', () => {
  assert.deepEqual(typedListWord(' #Drill '), { value: 'Drill' });
  assert.deepEqual(typedListWord('a, b'), { error: 'one' });
  assert.deepEqual(typedListWord('  '), { error: 'empty' });
});

test("a change sends the list's revision; a stale page is told to refresh", async () => {
  const sent = [];
  const ok = await editTagList(
    { post: async (path, body) => (sent.push([path, body]), { value: 'drill', list: {} }) },
    LIST,
    { action: 'add', value: 'drill', kind: 'genre' }
  );
  assert.equal(sent[0][0], '/tags/list');
  assert.equal(sent[0][1].if_list_revision, 4);
  assert.equal(sent[0][1].kind, 'genre');
  assert.match(sent[0][1].idempotency_key, /^library-tag-list-/);
  assert.deepEqual(ok.outcome, { value: 'drill', list: {} });
  const stale = await editTagList(
    {
      post: async () => {
        throw Object.assign(new Error('changed'), { status: 409, reason: 'tag_list_changed' });
      }
    },
    LIST,
    { action: 'remove', value: 'jazz' }
  );
  assert.deepEqual(stale, { changed: true });
  const failed = await editTagList(
    { post: async () => Promise.reject(new Error('Project library cannot be updated')) },
    LIST,
    { action: 'remove', value: 'jazz' }
  );
  assert.deepEqual(failed, { error: 'Project library cannot be updated' });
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
      return answers.shift();
    }
  });
  return { view, posts };
}

test('a word removed mid-round is turned off for its songs and said; Undo puts it back', async () => {
  const { view, posts } = roundView([
    { value: 'jazz', kind: 'genre', list: { revision: 5, kinds: LIST.kinds.slice(1) } },
    { value: 'jazz', list: { revision: 6, kinds: LIST.kinds } }
  ]);
  await view.begin();
  view.draft.setAll('jazz', true);
  view.draft.set('a', 'beat', true);
  await view.listChange({ action: 'remove', value: 'jazz' });
  assert.deepEqual(posts[0][1].if_list_revision, 4);
  assert.equal(
    view.listMessage,
    'Removed #jazz from your list. #jazz left your list, so it is off for Harbor Lights, Low Tide.'
  );
  // The other picks stay (R27); the list is the server's.
  assert.deepEqual(view.draft.tagsOf('a'), ['beat']);
  assert.equal(view.draft.list.revision, 5);
  assert.deepEqual(view.listUndo, { action: 'restore', value: 'jazz', kind: 'genre' });
  await view.listChange(view.listUndo);
  assert.equal(posts[1][1].action, 'restore');
  assert.equal(view.listMessage, '#jazz is back under Genre.');
  assert.equal(view.listUndo, null, 'a new change ends the last Undo');
  view.close('');
});

test('× on a word songs hold asks, changes nothing and keeps every pick', async () => {
  const { view } = roundView([
    {
      refused: 'in_use',
      value: 'house',
      count: 3,
      kind: 'genre',
      list: { revision: 4, kinds: LIST.kinds }
    }
  ]);
  await view.begin();
  view.draft.setAll('house', true);
  await view.listChange({ action: 'remove', value: 'house' });
  // remove-used-tag: the line asks instead of "so it stays on your list".
  assert.equal(view.listMessage, '3 songs have #house. Take it off them too?');
  assert.deepEqual(view.listAsk, { value: 'house', kind: 'genre', count: 3, untagged: 0 });
  assert.ok(view.draft.allOn('house'));
  assert.equal(view.listUndo, null);
  view.close('');
});
