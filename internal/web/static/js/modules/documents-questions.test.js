import test from 'node:test';
import assert from 'node:assert/strict';
import {
  askFirst,
  explain,
  guideChanges,
  guideOf,
  guideRows,
  interview,
  openTopic,
  openTopics,
  plainTitle,
  reviewRows,
  sameMatter,
  settledTopics,
  skippedTopic
} from './documents-questions.js';

const question = (section, about, followUps = {}) => ({
  section,
  about,
  question: `Which of ${about.join(' or ')}?`,
  context: 'Both hold versions.',
  choices: about.map(name => ({
    label: name,
    guidance: `Use ${name} for approved work.`,
    ...(followUps[name] && { follow_up: { ...followUps[name], section, about } })
  })),
  example: 'Which one is approved?'
});
const mixes = (followUps = {}) => question('Client mixes', ['Prints', 'Exports'], followUps);
const cuts = question('Cuts', ['Assembly', 'Versions']);
const papers = question('Papers', ['Reading', 'Library']);
const which = {
  question: 'Which format?',
  choices: [
    { label: 'WAV', guidance: 'Send the WAV from Prints.' },
    { label: 'MP3', guidance: 'Send the MP3 from Prints.' }
  ]
};
const guess = {
  title: 'Records',
  names: ['Receipts'],
  observation: 'One folder for each year.',
  guidance: 'Look in the newest year first.'
};
const answered = (q, pick, words) => {
  const talk = interview([q]);
  talk.choose(q, pick, words);
  return talk;
};

test('no question means no interview', () => {
  assert.deepEqual(interview().plan(), []);
  assert.deepEqual(reviewRows({}), []);
});

test('a follow-up counts toward the three questions and displaces the last one', () => {
  const first = mixes({ Prints: which });
  const talk = interview([first, cuts, papers]);
  assert.deepEqual(talk.plan(), [first, cuts, papers]);
  talk.show(first);
  talk.choose(first, 0);
  const follow = first.choices[0].follow_up;
  assert.deepEqual(talk.plan(), [first, follow, cuts]);
  // The other answer has no follow-up, so the last question returns.
  talk.choose(first, 1);
  assert.deepEqual(talk.plan(), [first, cuts, papers]);
  talk.skip(first);
  assert.deepEqual(talk.plan(), [first, cuts, papers]);
});

test('never asks a fourth question, and never withdraws one already asked', () => {
  const first = mixes({ Prints: which });
  const talk = interview([first, cuts, papers, question('More', ['A', 'B'])]);
  for (const q of talk.plan()) talk.show(q);
  talk.choose(papers, 0);
  talk.choose(first, 0);
  assert.deepEqual(talk.plan(), [first, cuts, papers]);
  // A follow-up that was shown still counts after its answer changes.
  const other = interview([first, cuts, papers]);
  other.show(first);
  other.choose(first, 0);
  other.show(first.choices[0].follow_up);
  other.choose(first, 1);
  assert.deepEqual(other.plan(), [first, cuts]);
});

test('an answer is kept in the words of the choice, or the owner’s with the question', () => {
  const q = mixes();
  const talk = interview([q]);
  const body = () => reviewRows({ talk })[0].body;
  talk.choose(q, 0);
  assert.equal(body(), 'Prints, Exports — Use Prints for approved work.');
  talk.choose(q, askFirst);
  assert.match(body(), /Ask me each time: Which of Prints or Exports\?$/);
  // "The newest one" means nothing without what was asked.
  talk.choose(q, explain, ' The newest\none ');
  assert.equal(talk.text(q), 'The newest one');
  assert.match(body(), /Which of Prints or Exports\? The newest one$/);
  // The names lead only where they fit.
  talk.choose(q, explain, 'x'.repeat(240));
  assert.equal(body(), 'x'.repeat(240));
  talk.choose(q, explain, '🌱'.repeat(241));
  assert.equal(talk.answered(q), false);
  talk.choose(q, explain, ' ');
  assert.equal(talk.answered(q), false);
});

test('a question without choices is answered in the owner’s own words', () => {
  const open = { section: 'Mara', about: ['Mara'], question: 'What is Mara for?' };
  const talk = answered(open, explain, 'A client');
  assert.equal(talk.followUp(open), null);
  assert.equal(reviewRows({ talk })[0].body, 'Mara — What is Mara for? A client');
});

test('a guess is never chosen for the owner, and says it is one', () => {
  const rows = reviewRows({ guesses: [guess], talk: answered(mixes(), 0) });
  assert.deepEqual(
    rows.map(r => [r.kind, r.title, r.checked]),
    [
      ['told', 'Client mixes', true],
      ['guess', 'Records', false]
    ]
  );
  assert.equal(rows[1].body, 'Receipts — Look in the newest year first.');
  const kept = new Map([['Records', { checked: true }]]);
  assert.equal(reviewRows({ guesses: [guess], kept })[0].checked, true);
});

test('a skipped question adds nothing', () => {
  const q = mixes();
  const talk = answered(q, 0);
  talk.skip(q);
  assert.deepEqual(reviewRows({ talk }), []);
});

test('edits and exclusions survive a changed answer, and an edit stays with its wording', () => {
  const q = mixes();
  const talk = answered(q, 0);
  const kept = new Map();
  const row = () => reviewRows({ talk, kept })[0];
  kept.set('Client mixes', { edits: { [row().text]: 'Prints only.' } });
  assert.equal(row().body, 'Prints only.');
  talk.choose(q, 1);
  assert.match(row().body, /Use Exports/);
  talk.choose(q, 0);
  assert.equal(row().body, 'Prints only.');
});

test('saved guidance stays unless the owner changed it', () => {
  const saved = [
    { title: 'Client mixes', description: 'Use Prints for approved work.' },
    { title: 'Mine', description: 'Call me before a deadline.' }
  ];
  const rows = reviewRows({ saved, guesses: [guess], talk: answered(mixes(), 1) });
  assert.deepEqual(
    rows.map(r => [r.kind, r.title, r.saved]),
    [
      ['told', 'Client mixes', saved[0].description],
      ['saved', 'Mine', saved[1].description],
      ['guess', 'Records', undefined]
    ]
  );
  // Leaving out the new answer leaves what was saved before it.
  rows[0].checked = false;
  assert.deepEqual(
    guideOf(rows)
      .filter(r => r.checked)
      .map(r => r.body),
    saved.map(p => p.description)
  );
});

test('a new answer joins saved guidance, and an earlier answer is replaced in place', () => {
  const body = (description, q) =>
    reviewRows({ saved: [{ title: 'Client mixes', description }], talk: answered(q, 1) })[0].body;
  assert.equal(
    body('Prints, Exports — Label each mix by date.', mixes()),
    'Prints, Exports — Label each mix by date. Use Exports for approved work.'
  );
  const again = { ...mixes(), again: 'answered' };
  assert.equal(
    body('Label by date. Use Prints for approved work. Ask about stems.', again),
    'Label by date. Use Exports for approved work. Ask about stems.'
  );
  assert.equal(body('Prints, always.', again), 'Prints, Exports — Use Exports for approved work.');
});

test('an answer the owner put in their own words is replaced whole', () => {
  const q = { ...mixes(), again: 'answered' };
  const saved = [
    {
      title: 'Client mixes',
      description: 'Label by date. Which of Prints or Exports? The newest one. Unless I say so.'
    }
  ];
  assert.equal(
    reviewRows({ saved, talk: answered(q, 0) })[0].body,
    'Label by date. Use Prints for approved work.'
  );
});

test('what the owner tells joins the section it is about', () => {
  const own = [
    { title: 'Client mixes', text: 'Never send stems' },
    { title: 'How I work', text: 'Fridays are for admin.' }
  ];
  const saved = [{ title: 'Client mixes', description: 'Use Prints' }];
  const rows = reviewRows({ saved, own });
  assert.deepEqual(
    rows.map(r => [r.kind, r.title, r.body]),
    [
      ['told', 'Client mixes', 'Use Prints. Never send stems'],
      ['told', 'How I work', 'Fridays are for admin.']
    ]
  );
  assert.equal(rows[1].own, own[1]);
});

test('the changes name what is added, reworded and removed', () => {
  assert.deepEqual(
    guideChanges(
      [
        { title: 'A', description: 'one' },
        { title: 'B', description: 'two' },
        { title: 'C', description: 'three' }
      ],
      [
        { title: 'A', description: 'one' },
        { title: 'B', description: 'new' },
        { title: 'D', description: 'four' }
      ]
    ),
    [
      { title: 'B', before: 'two', after: 'new' },
      { title: 'D', before: undefined, after: 'four' },
      { title: 'C', before: 'three' }
    ]
  );
});

test('a save settles only what was answered or dismissed', () => {
  const first = mixes({ Prints: which });
  const talk = interview([first, cuts, papers]);
  const settle = kept => settledTopics(talk, reviewRows({ talk, kept }));
  assert.deepEqual(settle(), []);
  talk.show(first);
  talk.choose(first, 0);
  talk.skip(first.choices[0].follow_up);
  talk.skip(cuts);
  assert.deepEqual(
    settle().map(t => [t.question.section, t.state, t.choice, t.follow_up]),
    [
      ['Client mixes', 'answered', 1, 'skipped'],
      ['Cuts', 'skipped', undefined, undefined]
    ]
  );
  // An answer left out of the guide is not an answer.
  assert.equal(settle(new Map([['Client mixes', { checked: false }]]))[0].state, 'skipped');
  // A saved section with another title is where the answer lives.
  const saved = [{ title: 'Mixes', description: 'Prints, Exports — Label by date.' }];
  assert.equal(settledTopics(talk, reviewRows({ saved, talk }))[0].question.section, 'Mixes');
});

test('a save says which answer it was, even without a follow-up', () => {
  const q = mixes();
  const talk = answered(q, 1);
  const settle = () => settledTopics(talk, reviewRows({ talk }))[0];
  assert.deepEqual([settle().choice, settle().follow_up], [2, undefined]);
  talk.choose(q, askFirst);
  assert.equal(settle().choice, undefined);
});

test('a skip of a follow-up keeps the answer before it', () => {
  const first = mixes({ Prints: which });
  const talk = interview([first]);
  assert.equal(skippedTopic(talk, first).state, 'skipped');
  talk.choose(first, 0);
  const topic = skippedTopic(talk, talk.followUp(first));
  assert.deepEqual([topic.state, topic.choice, topic.follow_up], ['open', 1, 'skipped']);
  assert.equal(topic.question.question, first.question);
});

test('a follow-up revisited later adds to the first answer and settles its part', () => {
  const first = mixes({ Prints: which });
  const topic = { question: first, state: 'answered', choice: 1, follow_up: 'skipped' };
  const talk = interview();
  const q = talk.add(openTopic(topic, 'Mixes'));
  assert.deepEqual([q.question, q.section, q.parent], ['Which format?', 'Mixes', first]);
  talk.choose(q, 0);
  const saved = [{ title: 'Mixes', description: 'Prints — Use Prints for approved work.' }];
  const rows = reviewRows({ saved, talk });
  assert.equal(rows[0].body, 'Prints — Use Prints for approved work. Send the WAV from Prints.');
  const [settled] = settledTopics(talk, rows);
  assert.deepEqual(
    [settled.question.question, settled.state, settled.choice, settled.follow_up],
    [first.question, 'answered', 1, 'answered']
  );
});

test('a changed answer takes out what followed from the earlier one', () => {
  const talk = interview();
  const first = mixes({ Prints: which });
  const q = talk.add(openTopic({ question: first, state: 'answered' }, 'Mixes'));
  talk.choose(q, 1);
  const description = 'Use Prints for approved work. Send the WAV from Prints. Label by date.';
  assert.equal(
    reviewRows({ saved: [{ title: 'Mixes', description }], talk })[0].body,
    'Use Exports for approved work. Label by date.'
  );
});

test('an answer the owner comes back to and leaves alone stays settled', () => {
  const talk = interview();
  const q = talk.add(openTopic({ question: mixes(), state: 'answered' }));
  talk.skip(q);
  assert.deepEqual(settledTopics(talk, []), []);
});

test('a question asked again replaces the words saved the first time', () => {
  const q = {
    ...mixes(),
    changed: '“Exports” holds a different kind of file since you answered this.',
    earlier: mixes(),
    choices: mixes().choices.map(c => ({ ...c, guidance: `Send ${c.label}.` }))
  };
  const talk = answered(q, 1);
  const saved = [
    { title: 'Client mixes', description: 'Use Prints for approved work. Label by date.' }
  ];
  const rows = reviewRows({ saved, talk });
  assert.equal(rows[0].body, 'Send Exports. Label by date.');
  // None of the page's own notes travel back to the host.
  const [{ question: sent }] = settledTopics(talk, rows);
  assert.deepEqual(Object.keys(sent).sort(), [
    'about',
    'choices',
    'context',
    'example',
    'question',
    'section'
  ]);
});

test('questions the owner reopens stay outside the limit', () => {
  const talk = interview([mixes(), cuts, papers]);
  for (const q of talk.plan()) talk.show(q);
  const q = talk.add(openTopic({ question: question('Old', ['C', 'D']), state: 'skipped' }));
  talk.show(q);
  assert.equal(talk.plan().length, 4);
  talk.choose(q, 0);
  talk.clear(q);
  assert.equal(talk.answered(q), false);
});

test('a question is open until it is answered, and so is a skipped follow-up', () => {
  const topics = [
    { state: 'waiting' },
    { state: 'skipped' },
    { state: 'open', follow_up: 'skipped' },
    { state: 'answered' },
    { state: 'answered', follow_up: 'skipped' },
    { state: 'answered', follow_up: 'answered' }
  ];
  assert.deepEqual(openTopics(topics), [topics[0], topics[1], topics[2], topics[4]]);
  assert.deepEqual(openTopics(), []);
});

test('a matter is the same by two shared names, or by the one name both are about', () => {
  assert.equal(sameMatter(['Prints', 'Exports'], ['exports', 'PRINTS', 'Finals']), true);
  assert.equal(sameMatter(['Prints', 'Exports'], ['Prints', 'Finals']), false);
  assert.equal(sameMatter(['Mara'], ['mara']), true);
  assert.equal(sameMatter(['Mara'], ['Mara', 'Prints']), false);
});

test('a settled answer keeps its section when a new question titles it otherwise', () => {
  const saved = [{ title: 'Client mixes', description: 'Use Exports for client-ready mixes.' }];
  const talk = answered({ ...mixes(), section: 'Audio work', changed: 'New.' }, 0);
  const rows = reviewRows({ saved, talk, settled: [mixes()] });
  assert.deepEqual(
    rows.map(r => [r.title, r.body]),
    [['Client mixes', 'Prints, Exports — Use Prints for approved work.']]
  );
});

test('a new answer never stands beside the opposite one', () => {
  const body = (description, q, pick = 1) =>
    reviewRows({ saved: [{ title: 'Client mixes', description }], talk: answered(q, pick) })[0]
      .body;
  // Answered, then skipped when it came back, then answered from Teach.
  assert.equal(
    body('Prints, Exports — Use Prints for approved work.', { ...mixes(), again: 'skipped' }),
    'Prints, Exports — Use Exports for approved work.'
  );
  // Answered before, and put in other words since. The rest of it stays.
  assert.equal(
    body(
      'Use Exports for client-ready mixes, always. Never send stems.',
      { ...mixes(), earlier: mixes() },
      0
    ),
    'Use Prints for approved work. Never send stems.'
  );
  // A name inside a longer word is another matter.
  assert.equal(
    body('Label Blueprints by date', mixes()),
    'Label Blueprints by date. Use Exports for approved work.'
  );
});

test('an answer never takes out what the owner taught without being asked', () => {
  const row = (description, pick = 0) =>
    reviewRows({
      saved: [{ title: 'Client mixes', description }],
      talk: answered(mixes(), pick)
    })[0];
  const rule = 'Never send anything in Prints without a signed contract.';
  const kept = row(rule);
  assert.equal(kept.body, `${rule} Use Prints for approved work.`);
  assert.equal(kept.overlap, 'Prints');
  const first = 'Ask me before sending Prints.';
  assert.equal(row(first).body, `${first} Use Prints for approved work.`);
  // A line that only put the choice off has its answer now.
  const open = row('Confirm whether Prints or Exports is approved.');
  assert.equal(open.body, 'Prints, Exports — Use Prints for approved work.');
  assert.equal(open.overlap, undefined);
});

test('a heading made from a file name is one the host accepts', () => {
  assert.equal(plainTitle('Notes.md'), 'Notes');
  assert.equal(plainTitle('studio.example.com: old'), 'studio example com old');
  const talk = answered(question('Records', ['Receipts', 'Statements']), 0);
  const notes = { title: 'Records', names: ['Notes.md'], guidance: 'Skip it.' };
  assert.equal(reviewRows({ talk, guesses: [notes] })[1].title, 'Records (Notes)');
});

test('two answers in one section keep each other', () => {
  const first = mixes({ Prints: which });
  const second = question('Client mixes', ['Exports', 'Finals']);
  const talk = interview([first, second]);
  talk.choose(first, 0);
  talk.choose(first.choices[0].follow_up, 1);
  talk.choose(second, 1);
  const saved = [{ title: 'Client mixes', description: 'Use Exports for everything.' }];
  assert.equal(
    reviewRows({ saved, talk })[0].body,
    'Use Exports for everything. Use Prints for approved work. Send the MP3 from Prints. Use Finals for approved work.'
  );
});

test('an answer in a full guide asks for room instead of being left out', () => {
  const saved = Array.from({ length: 6 }, (_, i) => ({ title: `S${i}`, description: 'Keep.' }));
  const talk = answered(mixes(), 0);
  const rows = reviewRows({ saved, talk });
  assert.equal(rows.filter(r => r.checked).length, 7);
  assert.equal(settledTopics(talk, rows)[0].state, 'answered');
});

test('another section about the same folder is pointed out, never changed', () => {
  const saved = [
    { title: 'Delivery', description: 'Use Exports for clients.' },
    { title: 'Mine', description: 'Call me before a deadline.' }
  ];
  const rows = reviewRows({ saved, talk: answered(mixes(), 0) });
  assert.deepEqual(
    rows.map(r => [r.title, r.overlap]),
    [
      ['Delivery', 'Exports'],
      ['Mine', undefined],
      ['Client mixes', undefined]
    ]
  );
  assert.equal(rows[0].body, saved[0].description);
});

test('two matters that share a heading get a section each', () => {
  const other = question('Client mixes', ['Demos', 'Drafts']);
  const talk = interview([mixes(), other]);
  for (const q of talk.plan()) talk.choose(q, 0);
  assert.equal(new Set(reviewRows({ talk }).map(r => r.title)).size, 2);
});

test('an edit made over text that changed is offered, never applied', () => {
  const kept = new Map([['Mixes', { edits: { 'Old text.': 'My edit.' } }]]);
  const own = [{ title: 'Deadlines', text: 'Tell me two days before.' }];
  const saved = [{ title: 'Mixes', description: 'New text.' }];
  const rows = guideRows({ saved, own, kept });
  assert.deepEqual([rows[0].body, rows[0].earlierEdit], ['New text.', 'My edit.']);
  assert.deepEqual([rows[1].body, rows[1].checked], ['Tell me two days before.', true]);
});
