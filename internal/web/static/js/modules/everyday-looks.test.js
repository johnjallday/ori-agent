import test from 'node:test';
import assert from 'node:assert/strict';
import {
  entryWords,
  lineWords,
  lookChoices,
  lookFacts,
  rowWords,
  startable,
  unfinished
} from './everyday-looks.js';

const ready = (id, more = {}) => ({
  workspace_id: id,
  name: id,
  manager: `${id} manager`,
  state: 'ready',
  model: 'gpt-5 (OpenAI)',
  review: `everyday:${id}`,
  model_review: `model:${id}`,
  ticked: true,
  ...more
});
const desktop = ready('Desktop', { model: '', model_review: '', no_ai: true });

test('the button shows only when a press has something to do', () => {
  const none = { running: false, places: [] };
  assert.equal(entryWords(undefined), '');
  assert.equal(entryWords({ line: none, offer: null }), '');
  assert.equal(
    entryWords({
      line: none,
      offer: [{ state: 'done' }, { state: 'no_model' }, { state: 'left_out' }]
    }),
    ''
  );
  assert.equal(entryWords({ line: none, offer: [ready('Music')] }), 'Have everyone look around');
  assert.equal(entryWords({ line: { running: true, places: [] } }), 'See how it’s going');
  // Places left stand before a new question.
  assert.equal(entryWords({ line: { pending: 1 }, offer: [ready('Music')] }), 'See who has looked');
  // So does a place that was passed over, with or without anything left to ask.
  for (const state of ['changed', 'no_model', 'model_changed']) {
    const line = { places: [{ state: 'done' }, { state }] };
    assert.equal(entryWords({ line, offer: [{ state: 'no_model' }] }), 'See who has looked');
    assert.equal(entryWords({ line, offer: [ready('Music')] }), 'See who has looked');
    assert.equal(unfinished(line), false);
  }
  assert.equal(entryWords({ line: { places: [{ state: 'done' }, { state: 'left_out' }] } }), '');
  assert.equal(unfinished({ running: true }), true);
  assert.equal(unfinished({ pending: 0 }), false);
  assert.equal(unfinished(undefined), false);
});

test('the question names every model, and which place goes to which when they differ', () => {
  const one = lookFacts([ready('Music'), ready('Code'), desktop]).does[1];
  assert.match(one, /^Sends those details to gpt-5 \(OpenAI\), one manager at a time/);
  const two = lookFacts([
    ready('Music'),
    ready('Code', { model: 'llama3 (Ollama)' }),
    ready('Notes'),
    desktop
  ]).does[1];
  assert.match(
    two,
    /to gpt-5 \(OpenAI\) for Music and Notes, and to llama3 \(Ollama\) for Code, one/
  );
  assert.doesNotMatch(two, /Desktop/);
  assert.equal(lookFacts([desktop]).does[1], 'Sends nothing to an AI.');
  // The assistant's turn is named with its own model, beside the managers'.
  const told = lookFacts([ready('Music')], { model: 'opus (Claude)' }).does;
  assert.match(told[1], /gpt-5 \(OpenAI\)/);
  assert.match(told.at(-1), /their reports, and nothing else, to opus \(Claude\)/);
  assert.match(lookFacts([desktop], { model: 'opus (Claude)' }).does[1], /^The looks send nothing/);
  assert.equal(lookFacts([desktop]).does.at(-1), 'Then your assistant tells you what they found.');
});

test('the question says no less than each look’s own, and tells folders of one name apart', () => {
  const said = rows => Object.values(lookFacts(rows)).flat().join(' ');
  const all = said([ready('Documents', { documents: true }), ready('Music')]);
  for (const words of [
    /listing tools/,
    /first-look ticket/,
    /not index/,
    /500 top-level/,
    /96 fold/
  ])
    assert.match(all, words);
  assert.doesNotMatch(said([ready('Music')]), /Documents|500/);
  const twins = said([
    ready('Music', { folder: '/h/Music', model: 'A' }),
    ready('Music', { folder: '/h/Work/Music', model: 'B' })
  ]);
  assert.match(twins, /to A for Music \(\/h\/Music\), and to B for Music \(\/h\/Work\/Music\)/);
});

test('Allow sends the server’s own reviews back, and which were ticked', () => {
  const offer = [ready('Music'), desktop, ready('Code'), { workspace_id: 'Old', state: 'done' }];
  assert.equal(startable(offer).length, 3);
  assert.deepEqual(lookChoices(offer, new Set(['Music', 'Desktop', 'Old'])), {
    Music: { review: 'everyday:Music', model: 'model:Music', allow: true },
    Desktop: { review: 'everyday:Desktop', allow: true },
    Code: { review: 'everyday:Code', model: 'model:Code' }
  });
});

test('every row says what became of it, and a skip is never a look', () => {
  const said = (state, text) => rowWords({ state, text, manager: 'Finn', name: 'Music' });
  assert.deepEqual(said('waiting'), { mark: '', text: 'Waiting' });
  assert.deepEqual(said('done', '41 projects.'), { mark: '✓', text: '41 projects.' });
  assert.deepEqual(said('failed', 'Ran out of time.'), { mark: '!', text: 'Ran out of time.' });
  assert.deepEqual(said('left_out'), { mark: '–', text: 'Left out' });
  assert.deepEqual(said('not_looked'), { mark: '–', text: 'Not looked at' });
  for (const state of ['changed', 'no_model', 'model_changed']) {
    assert.equal(said(state).mark, '–');
    assert.match(said(state).text, /^Skipped\. /);
  }
});

test('the line’s heading counts looks, not skips or what was left out', () => {
  const row = (state, model = 'gpt-5') => ({ state, model });
  const words = (states, more = {}) => lineWords({ places: states.map(s => row(s)), ...more });
  const running = words(['done', 'changed', 'looking', 'waiting', 'left_out'], { running: true });
  assert.deepEqual([running.past, running.total], [2, 4]);
  assert.equal(running.title, 'Your team is looking around');
  const reading = words(['done'], {
    running: true,
    assistant: { state: 'reading', manager: 'Atlas' }
  });
  assert.match(reading.text, /^Atlas is reading what they found/);
  assert.match(running.text, /one request at a time\. You can leave/);
  assert.equal(words(['done', 'done']).title, 'Everyone has looked');
  assert.equal(words(['done', 'left_out']).title, 'Everyone you chose has looked');
  assert.equal(words(['done', 'failed', 'not_looked']).title, '1 of 3 looked');
  assert.match(words(['done']).text, /one message/);
  assert.equal(words(['done']).found, true);
  assert.equal(words(['not_looked']).found, false);
  assert.equal(words(['changed']).text, 'Nothing was changed.');
  // Desktop alone sends nothing, so nothing is said of a model.
  assert.doesNotMatch(lineWords({ running: true, places: [row('looking', '')] }).text, /model/);
});
