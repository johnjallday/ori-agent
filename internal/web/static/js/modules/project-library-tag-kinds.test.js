// Tests for tags by kind (tags-by-kind) in project-library-tags.js and the
// tagging round: the Base's list as the owner's read carries it, a kind's row,
// the bar's grouped Add choice, and words typed at a kind's "+".
//   node --test internal/web/static/js/modules/project-library-tag-kinds.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KIND_SHOWN,
  kindRow,
  listKindOf,
  tagAddChoices,
  tagAddOptions,
  tagList,
  underKindText
} from './project-library-tags.js';
import { TagRoundDraft, TagRoundView } from './project-library-tag-round.js';

const FIELD = { id: 'tags', label: 'Tags' };
const WORDS = {
  source: 'package',
  noun: 'Song',
  noun_plural: 'Songs',
  roster_title: 'Songs and assistants',
  facts: [],
  fields: [{ id: 'tags', label: 'Tags', kind: 'tags' }]
};
const words = (...values) => values.map(value => ({ value, count: 0, starter: true }));

// The music candidate's list on a Base where two songs hold #HipHop and one
// holds #for-sam.
const ANSWER = {
  tag_list: {
    revision: 0,
    kinds: [
      {
        id: 'genre',
        label: 'Genre',
        words: [
          { value: 'HipHop', count: 2, starter: true },
          ...words('r&b', 'pop', 'rock', 'electronic', 'house', 'ambient', 'jazz')
        ]
      },
      {
        id: 'type',
        label: 'Type',
        words: words('beat', 'song', 'instrumental', 'remix', 'cover', 'sketch')
      },
      { id: 'mood', label: 'Mood', words: words('dark', 'melodic', 'upbeat', 'chill', 'heavy') },
      { id: 'other', words: [{ value: 'for-sam', count: 1 }] }
    ]
  }
};

test('the list from a read: kinds in order, Other last and named by Ori, or none', () => {
  const list = tagList(ANSWER);
  assert.deepEqual(
    list.kinds.map(kind => [kind.id, kind.label, kind.other, kind.words.length]),
    [
      ['genre', 'Genre', false, 8],
      ['type', 'Type', false, 6],
      ['mood', 'Mood', false, 5],
      ['other', 'Other', true, 1]
    ]
  );
  assert.deepEqual(list.kinds[0].words[0], { value: 'HipHop', count: 2, starter: true });
  // No kinds declared: every place offers tags as before.
  assert.equal(tagList({ tags: [{ value: 'hiphop', count: 2 }] }), null);
  assert.equal(tagList({ tag_list: { kinds: 'no' } }), null);
  // A kind with no label (other than Ori's own) is not drawn.
  assert.deepEqual(tagList({ tag_list: { revision: 3, kinds: [{ id: 'x', words: [] }] } }), {
    revision: 3,
    kinds: []
  });
});

test("a kind's row: the words a song lacks, twelve before N more, typed ones after", () => {
  const many = { words: Array.from({ length: 15 }, (_, i) => ({ value: `w${i}` })) };
  assert.equal(KIND_SHOWN, 12);
  assert.deepEqual(kindRow(many), {
    words: Array.from({ length: 12 }, (_, i) => `w${i}`),
    more: 3
  });
  assert.equal(kindRow(many, { open: true }).words.length, 15);
  const genre = tagList(ANSWER).kinds[0];
  assert.deepEqual(kindRow(genre, { held: ['hiphop', 'POP'] }).words, [
    'r&b',
    'rock',
    'electronic',
    'house',
    'ambient',
    'jazz'
  ]);
  assert.deepEqual(kindRow(genre, { extra: ['drill', 'Jazz'] }).words.slice(-2), ['jazz', 'drill']);
});

test('where a word lives, and the line that says so', () => {
  const list = tagList(ANSWER);
  assert.equal(listKindOf(list, '#DARK').label, 'Mood');
  assert.equal(listKindOf(list, 'hiphop').id, 'genre');
  assert.equal(listKindOf(list, 'drill'), null);
  assert.equal(underKindText('dark', listKindOf(list, 'dark')), '#dark is under Mood.');
});

test("the bar's Add choice groups the words by kind, then New", () => {
  const list = tagList(ANSWER);
  const choices = tagAddChoices(FIELD, [], list);
  assert.deepEqual(choices[0], { value: '', text: 'Add to tags…' });
  assert.deepEqual(
    choices.slice(1, -1).map(group => [group.group, group.options.length]),
    [
      ['Genre', 8],
      ['Type', 6],
      ['Mood', 5],
      ['Other', 1]
    ]
  );
  assert.deepEqual(choices[1].options[0], { value: 'tag:HipHop', text: '#HipHop' });
  assert.deepEqual(choices.at(-1), { value: 'new', text: 'New…' });
  // Without kinds it is exactly the old choice.
  const uses = [{ value: 'hiphop', count: 2 }];
  assert.deepEqual(tagAddChoices(FIELD, uses, null), tagAddOptions(FIELD, uses));
});

const row = (id, extra = {}) => ({ id, name: id, fields_revision: 1, ...extra });

test("with kinds a song's row shows only its picks; More holds the rest", () => {
  const draft = new TagRoundDraft(
    { rows: [row('Trap Beat', { from_name: ['beat'] }), row('b'), row('c')] },
    [{ value: 'HipHop', count: 2 }],
    tagList(ANSWER)
  );
  assert.deepEqual(draft.offered().slice(0, 1), ['HipHop'], 'offered() is unchanged');
  assert.deepEqual(
    draft.chips('Trap Beat').map(chip => [chip.value, chip.on, chip.fromName]),
    [['beat', true, true]]
  );
  assert.deepEqual(draft.chips('b'), []);
  // A starter word is spelled as the list spells it.
  draft.setAll('hiphop', true);
  assert.ok(draft.allOn('HIPHOP'));
  assert.deepEqual(draft.tagsOf('b'), ['HipHop']);
  // Kinds keep their order, Other included.
  assert.deepEqual(
    draft.kinds().map(kind => kind.id),
    ['genre', 'type', 'mood', 'other']
  );
});

test("a word typed at a kind's '+' joins that row and Save records it only if a song gets it", () => {
  const draft = new TagRoundDraft({ rows: [row('a'), row('b')] }, [], tagList(ANSWER));
  assert.deepEqual(draft.addAtKind('Drill', 'genre'), { full: [], notes: [] });
  assert.ok(draft.allOn('drill'));
  assert.deepEqual(draft.kinds()[0].extra, ['Drill']);
  // At another kind's "+": turned on where it lives and said (R17).
  assert.deepEqual(draft.addAtKind('dark', 'genre', 'a'), {
    full: [],
    notes: ['#dark is under Mood.']
  });
  assert.deepEqual(draft.addAtKind('drill', 'type', 'b'), {
    full: [],
    notes: ['#Drill is under Genre.']
  });
  assert.deepEqual(draft.listAdds(), [{ value: 'Drill', kind: 'genre' }]);
  assert.deepEqual(draft.entries(FIELD)[0], {
    entry_id: 'a',
    if_fields_revision: 1,
    tags: { id: 'tags', add: ['Drill', 'dark'] }
  });
  // Turned off everywhere, it is not recorded.
  draft.setAll('drill', false);
  assert.deepEqual(draft.listAdds(), []);
  assert.deepEqual(draft.addAtKind('  '), { error: 'empty' });
});

test("Save sends the '+' words with the tags; Stop here writes nothing", async () => {
  const posts = [];
  const view = new TagRoundView({
    section: () => null,
    field: () => FIELD,
    words: () => WORDS,
    readOnly: () => false,
    timeZone: () => 'UTC',
    facts: () => [],
    closed: () => {},
    request: async () => ({
      sitting: '2026-12-01T00:00:00Z',
      left: 2,
      passed: 0,
      batch: { rows: [row('a'), row('b')] },
      ...ANSWER
    }),
    post: async (_path, body) => {
      posts.push(body);
      return { updated: [] };
    }
  });
  await view.begin();
  view.draft.addAtKind('drill', 'genre');
  view.close('');
  assert.equal(posts.length, 0, 'Stop here writes nothing, the list included');
  await view.begin();
  view.draft.addAtKind('drill', 'genre');
  await view.press(view.draft.entries(FIELD), false, view.draft.listAdds());
  assert.deepEqual(posts[0].list_add, [{ value: 'drill', kind: 'genre' }]);
  // A press with nothing typed at a "+" sends no list_add at all.
  await view.press(view.draft.skipEntries(), true, []);
  assert.equal('list_add' in posts[1], false);
});
