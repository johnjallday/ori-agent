// Tests for project-library-tag-round.js: the Songs list's tags line and the
// tagging round's words, its draft of each song's tags, and the press it sends.
//   node --test internal/web/static/js/modules/project-library-tag-round.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSongInAppOutcome } from './library-open.js';
import {
  TagRoundDraft,
  TagRoundView,
  asksForTags,
  batchMonth,
  batchSentence,
  countWord,
  newTagsLineView,
  planText,
  roundEndView,
  roundProgress,
  roundSavedText,
  tagsLineView,
  typedError,
  undoEntries
} from './project-library-tag-round.js';

const WORDS = {
  source: 'package',
  noun: 'Song',
  noun_plural: 'Songs',
  roster_title: 'Songs and assistants',
  facts: [],
  fields: [{ id: 'tags', label: 'Tags', kind: 'tags' }]
};
const FIELD = { id: 'tags', label: 'Tags' };

const row = (id, saved, extra = {}) => ({
  id,
  name: id,
  fields_revision: 0,
  last_saved_at: saved,
  ...extra
});

test('the line says how many songs have no tags, with the button that opens a round', () => {
  assert.deepEqual(tagsLineView(20, { field: FIELD, words: WORDS }), {
    visible: true,
    text: '20 songs have no tags.',
    button: 'Add tags'
  });
  assert.equal(tagsLineView(1, { field: FIELD, words: WORDS }).text, '1 song has no tags.');
  // None left, no tags field, a read-only Home, or the round open: no line.
  for (const [n, options] of [
    [0, { field: FIELD }],
    [5, { field: null }],
    [5, { field: FIELD, readOnly: true }],
    [5, { field: FIELD, open: true }]
  ]) {
    assert.deepEqual(tagsLineView(n, { words: WORDS, ...options }), { visible: false });
  }
});

test('the lead’s line says how many new songs have no tags, in the Base’s words', () => {
  assert.deepEqual(newTagsLineView(3, { field: FIELD, words: WORDS }), {
    visible: true,
    text: '3 new songs have no tags. Tag them?',
    button: 'Add tags'
  });
  assert.equal(
    newTagsLineView(1, { field: FIELD, words: WORDS }).text,
    '1 new song has no tags. Tag it?'
  );
  const projects = { ...WORDS, noun: 'Project', noun_plural: 'Projects' };
  assert.equal(
    newTagsLineView(2, { field: { id: 'labels', label: 'Labels', kind: 'tags' }, words: projects })
      .text,
    '2 new projects have no labels. Tag them?'
  );
  // None left, no tags field, a read-only Base: no line.
  for (const [n, options] of [
    [0, { field: FIELD }],
    [undefined, { field: FIELD }],
    [3, { field: null }],
    [3, { field: FIELD, readOnly: true }]
  ]) {
    assert.deepEqual(newTagsLineView(n, { words: WORDS, ...options }), { visible: false });
  }
});

test('a round the lead’s line opened asks for the new songs first on every read', async () => {
  const asked = [];
  const view = new TagRoundView({
    request: async path => {
      asked.push(path);
      return { left: 0, passed: 0, tags: [], sitting: '2026-12-12T10:00:00Z' };
    },
    post: async () => ({}),
    field: () => FIELD,
    words: () => WORDS,
    readOnly: () => false,
    facts: () => [],
    section: () => null,
    timeZone: () => 'UTC',
    closed: () => {}
  });
  await view.begin({ first: 'new' });
  await view.load();
  assert.match(asked[0], /^\/tags\/round\?time_zone=UTC&sitting=new&first=new$/);
  assert.match(asked[1], /sitting=2026-12-12T10%3A00%3A00Z&first=new$/);
  // Go through them again starts an ordinary sitting.
  await view.begin();
  assert.doesNotMatch(asked[2], /first=/);
  await view.begin({ first: 'everything' });
  assert.doesNotMatch(asked[3], /first=/);
});

test('a batch says what its songs share: the folder and the month, or the year', () => {
  const november = ['2026-11-25T12:00:00Z', '2026-11-20T12:00:00Z'].map((at, i) =>
    row(`a${i}`, at)
  );
  assert.equal(batchMonth(november, 'en-US'), 'November 2026');
  assert.equal(
    batchSentence({ by: 'folder', label: 'Album One', left: 2, rows: november }, WORDS, 'en-US'),
    'These 2 songs sit together in Album One, all saved in November 2026.'
  );
  // Two months: no month; more of the folder after these.
  const mixed = [row('s1', '2026-11-02T12:00:00Z'), row('s2', '2026-10-01T12:00:00Z')];
  assert.equal(batchMonth(mixed), '');
  assert.equal(
    batchSentence({ by: 'folder', label: 'Sketches', left: 11, rows: mixed }, WORDS),
    'These 2 songs sit together in Sketches. 9 songs in Sketches come after these.'
  );
  // One name in two places names its linked folder.
  assert.equal(
    batchSentence(
      { by: 'folder', label: 'Album One', folder_label: 'Side', left: 1, rows: [mixed[0]] },
      WORDS,
      'en-US'
    ),
    'This song sits in Album One (in Side), saved in November 2026.'
  );
  const loose = [row('l1', '2025-03-01T12:00:00Z'), row('l2', '2025-06-01T12:00:00Z')];
  assert.equal(
    batchSentence({ by: 'year', label: '2025', left: 2, rows: loose }, WORDS),
    'These 2 songs are in no folder and were last saved in 2025.'
  );
  assert.equal(
    batchSentence({ by: 'undated', left: 1, rows: [row('u', '')] }, WORDS),
    'This song is in no folder and has no save date.'
  );
  // A name is only ever data: it comes back as the text it was.
  assert.match(
    batchSentence({ by: 'folder', label: '<b>x</b>', left: 1, rows: [row('x', '')] }, WORDS),
    /in <b>x<\/b>\./
  );
});

test('the round counts what is done since it opened, skips included', () => {
  assert.equal(roundProgress({ left: 20, passed: 0 }, { left: 14, passed: 0 }), '6 of 20 done.');
  assert.equal(
    roundProgress({ left: 20, passed: 0 }, { left: 6, passed: 8 }),
    '14 of 20 done, 8 skipped.'
  );
  assert.equal(roundProgress({ left: 0 }, { left: 0 }), '');
  assert.equal(countWord(8), 'eight');
  assert.equal(countWord(3), 'three');
});

test('a sitting echoes the server clock; a lost Skip response retries the same write', async () => {
  const clock = '2026-12-01T00:00:00.123456789Z';
  const queries = [],
    presses = [];
  const view = new TagRoundView({
    section: () => null,
    field: () => FIELD,
    words: () => WORDS,
    readOnly: () => false,
    timeZone: () => 'UTC',
    request: async path => {
      queries.push(new URL(path, 'http://localhost').searchParams.get('sitting'));
      return { sitting: clock, left: 1, passed: 0, batch: { rows: [row('a', '')] } };
    },
    post: async (_path, body) => {
      presses.push(body);
      if (presses.length === 1) throw new Error('response lost');
      return { replay: true, updated: [{ entry_id: 'a', fields: { revision: 0 } }] };
    }
  });
  await view.begin();
  await view.press(view.draft.skipEntries(), true);
  await view.press(view.draft.skipEntries(), true);
  assert.deepEqual(presses[0], presses[1]);
  await view.again();
  assert.deepEqual(queries, ['new', clock, 'new']);
  assert.equal(presses.length, 2, 'Again reads, it does not reset passes');
});

test('the last screen offers to go through passed songs again', () => {
  assert.deepEqual(roundEndView({ left: 0, passed: 11 }, { field: FIELD, words: WORDS }), {
    text: 'That was all. 11 songs still have no tags: you passed them.',
    again: 'Go through them again'
  });
  assert.deepEqual(roundEndView({ left: 0, passed: 0 }, { field: FIELD, words: WORDS }), {
    text: 'That was the last batch: every song has tags now.',
    again: ''
  });
});

test('a tag for all, one turned off and another typed for one song, then the press', () => {
  const rows = ['a', 'b', 'c'].map(id => row(id, '2026-11-01T00:00:00Z', { fields_revision: 2 }));
  const draft = new TagRoundDraft({ rows }, []);
  // No tag in use yet: nothing is offered but the typed field.
  assert.deepEqual(draft.offered(), []);
  assert.deepEqual(draft.addTyped('#ambient'), { full: [] });
  assert.ok(draft.allOn('Ambient'));
  assert.ok(draft.toggle('c', 'ambient'));
  assert.equal(draft.allOn('ambient'), false);
  assert.deepEqual(draft.addTyped('interlude', 'c'), { full: [] });
  assert.deepEqual(draft.offered(), ['ambient', 'interlude']);
  assert.deepEqual(
    draft.chips('c').map(chip => [chip.value, chip.on]),
    [
      ['ambient', false],
      ['interlude', true]
    ]
  );
  assert.deepEqual(draft.entries(FIELD), [
    { entry_id: 'a', if_fields_revision: 2, tags: { id: 'tags', add: ['ambient'] } },
    { entry_id: 'b', if_fields_revision: 2, tags: { id: 'tags', add: ['ambient'] } },
    { entry_id: 'c', if_fields_revision: 2, tags: { id: 'tags', add: ['interlude'] } }
  ]);
  assert.equal(
    planText(draft.plan(), { field: FIELD, words: WORDS }),
    'Save adds #ambient to 2 songs and #interlude to 1.'
  );
  // Turning the last one off leaves the song to be passed; Skip passes all.
  draft.toggle('c', 'interlude');
  assert.deepEqual(draft.entries(FIELD)[2], { entry_id: 'c', if_fields_revision: 2, pass: true });
  assert.equal(
    planText(draft.plan(), { field: FIELD, words: WORDS }),
    'Save adds #ambient to 2 songs, and passes 1 with no tags.'
  );
  assert.ok(draft.skipEntries().every(entry => entry.pass === true && !entry.tags));
  assert.deepEqual(typedError(FIELD, 'empty'), 'Type at least one.');
  assert.deepEqual(draft.addTyped('   '), { error: 'empty' });
});

test('a tag in use keeps its spelling, and one the name says starts on, marked', () => {
  const rows = [row('ambient sketch 4', '', { from_name: ['Ambient'] }), row('sketch 9', '')];
  const uses = [
    { value: 'Ambient', count: 5 },
    { value: 'interlude', count: 1 }
  ];
  const draft = new TagRoundDraft({ rows }, uses);
  assert.deepEqual(draft.chips('ambient sketch 4'), [
    { value: 'Ambient', key: 'ambient', on: true, fromName: true },
    { value: 'interlude', key: 'interlude', on: false, fromName: false }
  ]);
  assert.deepEqual(draft.tagsOf('sketch 9'), []);
  // Typed in other capitals, a tag in use keeps the Home's spelling.
  draft.addTyped('AMBIENT', 'sketch 9');
  assert.deepEqual(draft.tagsOf('sketch 9'), ['Ambient']);
  // The owner can turn the suggestion off; it stays shown as from the name.
  draft.toggle('ambient sketch 4', 'ambient');
  assert.deepEqual(draft.chips('ambient sketch 4')[0], {
    value: 'Ambient',
    key: 'ambient',
    on: false,
    fromName: true
  });
});

test('lead picks respect the list, the cap, name matches and all owner presses', () => {
  const uses = ['Pop', 'rock', 'jazz', 'beat'].map(value => ({ value, count: 1 }));
  const draft = new TagRoundDraft(
    { rows: [row('a', '', { from_name: ['Pop', 'jazz'] }), row('b', '')] },
    uses
  );
  draft.toggle('a', 'jazz');
  draft.setAll('rock', true);
  draft.setAll('rock', false);
  draft.set('b', 'beat', true);
  assert.equal(
    draft.applySuggestions({ a: ['#pop', 'jazz', 'rock', 'made up'], outside: ['beat'] }, 'Rowan'),
    1
  );
  assert.deepEqual(draft.tagsOf('a'), ['Pop']);
  assert.deepEqual(draft.tagsOf('b'), ['beat']);
  assert.deepEqual(draft.chips('a')[0], {
    value: 'Pop',
    key: 'pop',
    on: true,
    fromName: true,
    fromLead: 'Rowan'
  });
  draft.applySuggestions({ a: ['beat'], b: ['Pop'] }, 'Rowan');
  assert.deepEqual(draft.tagsOf('a'), ['Pop', 'beat']);
  assert.equal(draft.applySuggestions({ a: ['invented'] }, 'Rowan'), 0);
  assert.deepEqual(draft.tagsOf('a'), ['Pop', 'beat']);
  draft.toggle('b', 'Pop');
  draft.toggle('b', 'Pop');
  draft.applySuggestions({ a: ['jazz'] }, 'Rowan');
  assert.deepEqual(draft.tagsOf('a'), ['Pop']);
  assert.deepEqual(draft.tagsOf('b'), ['beat', 'Pop']);
  draft.addTyped('1,2,3,4,5,6,7', 'a');
  draft.applySuggestions({ a: ['beat'] }, 'Rowan');
  assert.equal(draft.tagsOf('a').length, 8);
});

test('only Ask starts a turn; a late answer stays with its draft and Save remains the bulk write', async () => {
  const posts = [];
  let reply;
  const view = new TagRoundView({
    section: () => null,
    field: () => FIELD,
    words: () => WORDS,
    readOnly: () => false,
    timeZone: () => 'UTC',
    request: async () => ({
      sitting: '2026-12-12T10:00:00Z',
      lead: 'Rowan',
      details: true,
      names: true,
      batch: { rows: [row('a', '', { entry_revision: 4 })] },
      tag_list: {
        kinds: [{ id: 'type', label: 'Type', words: [{ value: 'Song' }, { value: 'Beat' }] }]
      }
    }),
    post: async (path, body) => {
      posts.push({ path, body });
      if (path.startsWith('/tags/round/ask'))
        return new Promise(resolve => {
          reply = resolve;
        });
      return { updated: [] };
    }
  });
  await view.begin({ first: 'new' });
  assert.equal(posts.length, 0);
  const late = view.ask();
  assert.match(view.leadMessage, /Rowan is looking/);
  await view.ask();
  assert.equal(posts.length, 1);
  assert.match(posts[0].path, /^\/tags\/round\/ask\?.*first=new$/);
  assert.deepEqual(posts[0].body, {
    lead: 'Rowan',
    details: true,
    names: true,
    rows: [{ id: 'a', entry_revision: 4, fields_revision: 0 }]
  });
  await view.begin();
  reply({ suggestions: { a: ['Song'] } });
  await late;
  assert.deepEqual(view.draft.tagsOf('a'), []);
  const pending = view.ask();
  view.draft.toggle('a', 'Beat');
  view.draft.toggle('a', 'Beat');
  reply({ suggestions: { a: ['Song', 'Beat'] } });
  await pending;
  assert.deepEqual(view.draft.tagsOf('a'), ['Song']);
  assert.match(
    view.leadMessage,
    /Rowan suggested tags for 1 of 1 song\. Nothing is saved until you press Save/
  );
  view.setList({ kinds: [{ id: 'type', label: 'Type', words: [{ value: 'Beat' }] }] });
  assert.deepEqual(view.draft.tagsOf('a'), []);
  assert.equal(
    view.draft.chips('a').some(chip => chip.value === 'Song'),
    false
  );
  view.draft.toggle('a', 'Beat');
  await view.press(view.draft.entries(FIELD), false);
  assert.equal(posts[2].path, '/projects/fields/bulk');
  assert.deepEqual(posts[2].body.entries, [
    { entry_id: 'a', if_fields_revision: 0, tags: { id: 'tags', add: ['Beat'] } }
  ]);
});

test('a song holds at most eight tags', () => {
  const draft = new TagRoundDraft({ rows: [row('a', '')] }, []);
  assert.deepEqual(draft.addTyped('1,2,3,4,5,6,7,8'), { full: [] });
  assert.deepEqual(draft.addTyped('nine', 'a'), { full: ['a'] });
  assert.equal(draft.tagsOf('a').length, 8);
});

test('what a press did, each song not saved named with why, and its Undo', () => {
  const rows = [row('album 1', ''), row('album 3', ''), row('album 6', '')];
  const outcome = {
    updated: [
      {
        entry_id: 'album 1',
        fields: { revision: 3, extra: { tags: ['beat'] } },
        tags_passed: true
      },
      {
        entry_id: 'album 6',
        fields: { revision: 0 },
        tags_passed: true,
        undo_pass: { at: '2026-12-01T12:00:00Z', previous: '2026-11-30T12:00:00Z' }
      }
    ],
    skipped: [{ entry_id: 'album 3', reason: 'revision_changed' }]
  };
  assert.equal(
    roundSavedText(outcome, rows, { field: FIELD, words: WORDS }),
    'Saved: 1 song tagged, 1 passed with no tags. Not saved: album 3 (changed somewhere else). It stays to be tagged.'
  );
  assert.equal(
    roundSavedText({ updated: [outcome.updated[1]], skipped: [] }, rows, {
      field: FIELD,
      words: WORDS,
      skip: true
    }),
    'Skipped 1 song.'
  );
  assert.deepEqual(undoEntries(outcome, FIELD), [
    { entry_id: 'album 1', if_fields_revision: 3, tags: { id: 'tags', set: [] } },
    {
      entry_id: 'album 6',
      if_fields_revision: 0,
      pass: false,
      undo_pass: outcome.updated[1].undo_pass
    }
  ]);
});

test('the list asks for tags after an Open only for a song with none that was not passed', () => {
  const song = row('Voice Memo', '', { fields_revision: 1, tags: [] });
  assert.equal(asksForTags(song, { field: FIELD }), true);
  assert.equal(asksForTags({ ...song, tags: ['ambient'] }, { field: FIELD }), false);
  assert.equal(asksForTags({ ...song, tags_passed: true }, { field: FIELD }), false);
  assert.equal(asksForTags(song, { field: FIELD, readOnly: true }), false);
  assert.equal(asksForTags(song, { field: null }), false);
  assert.equal(asksForTags({ ...song, fields_revision: undefined }, { field: FIELD }), false);
});

test('an Open says whether it went through: a sandbox skip does, a refusal does not', async () => {
  const client = answer => ({
    post: async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    }
  });
  const args = { entryId: 'song-1', workspaceId: 'ws-1', app: 'REAPER' };
  assert.deepEqual(await openSongInAppOutcome(client({}), args), {
    opened: true,
    text: 'Open requested in REAPER.'
  });
  assert.equal((await openSongInAppOutcome(client({ suppressed: true }), args)).opened, true);
  const refused = await openSongInAppOutcome(client(new Error('REAPER is not installed.')), args);
  assert.deepEqual(refused, { opened: false, text: 'REAPER is not installed.' });
});

test('batch model permission lasts only for this review and the disclosed data and lead', async () => {
  const asks = [];
  let visible = true;
  const initial = { lead: 'Rowan', details: false, names: false };
  let scope = initial,
    fail = false;
  const view = new TagRoundView({
    section: () => null,
    visible: () => visible,
    field: () => FIELD,
    words: () => WORDS,
    readOnly: () => false,
    timeZone: () => 'UTC',
    request: async () => ({
      sitting: '2026-12-12T10:00:00Z',
      ...scope,
      batch: { rows: [row('a', '')] }
    }),
    post: async path => {
      if (path.startsWith('/tags/round/ask')) {
        asks.push(path);
        if (fail) throw Error('unavailable');
        return { suggestions: {} };
      }
      return { updated: [] };
    }
  });
  const skip = () => view.press(view.draft.skipEntries(), true);
  await view.begin({ first: 'listed' });
  await skip();
  assert.equal(asks.length, 0);
  await view.follow(true);
  await skip();
  assert.equal(asks.length, 2);
  assert.ok(asks.every(p => p.endsWith('first=listed')));
  for (const patch of [{ details: true }, { names: true }, { lead: 'Other' }]) {
    scope = initial;
    await view.begin({ first: 'listed' });
    await view.follow(true);
    const before = asks.length;
    scope = { ...scope, ...patch };
    await skip();
    assert.equal(asks.length, before);
    assert.equal(view.followLead, null);
  }
  await view.follow(true);
  await view.again();
  assert.equal(view.first, 'listed');
  assert.equal(view.followLead, null);
  await view.follow(true);
  visible = false;
  const asksBeforeClose = asks.length;
  await skip();
  assert.equal(asks.length, asksBeforeClose);
  assert.equal(view.followLead, null);
  visible = true;
  fail = true;
  await view.follow(true);
  assert.equal(view.followLead, null);
  await view.begin();
  const before = asks.length;
  await view.follow(true);
  assert.equal(asks.length, before);
  assert.equal(
    roundEndView({}, { field: FIELD, words: WORDS, listed: true }).text,
    'No more listed songs need tags.'
  );
});

test('leaving a batch before the answer or receiving an empty model response stops automatic asks', async () => {
  for (const mode of ['pending save', 'pending skip', 'pending undo', 'empty']) {
    let asks = 0,
      finish;
    const view = new TagRoundView({
      section: () => null,
      field: () => FIELD,
      words: () => WORDS,
      readOnly: () => false,
      timeZone: () => 'UTC',
      request: async () => ({
        sitting: '2026-12-12T10:00:00Z',
        lead: 'Rowan',
        batch: { rows: [row('a', '')] }
      }),
      post: async path => {
        if (!path.startsWith('/tags/round/ask')) return { updated: [] };
        asks++;
        if (mode === 'empty') return {};
        return new Promise((resolve, reject) => {
          finish = () => reject(Error('refused'));
        });
      }
    });
    await view.begin({ first: 'listed' });
    const pending = view.follow(true);
    if (mode === 'empty') {
      await pending;
      assert.match(view.leadMessage, /Automatic requests stopped/);
    }
    if (mode === 'pending undo') {
      view.undo = [{ entry_id: 'a', if_fields_revision: 1, pass: false }];
      await view.revert();
      assert.equal(view.followLead, null);
    }
    view.draft.toggle('a', 'Pop');
    const save = mode === 'pending save';
    await view.press(save ? view.draft.entries(FIELD) : view.draft.skipEntries(), !save);
    finish?.();
    await pending;
    assert.equal(asks, 1, mode);
    assert.equal(view.followLead, null, mode);
  }
});
