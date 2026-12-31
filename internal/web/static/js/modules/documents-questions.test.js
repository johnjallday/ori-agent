import test from 'node:test';
import assert from 'node:assert/strict';
import {
  askFirst,
  explain,
  guideChanges,
  guideRows,
  interview,
  openTopic,
  sameMatter,
  settledTopics,
  skippedTopic
} from './documents-questions.js';

const question = (section, names, followUps = {}) => ({
  section,
  question: `Which of ${names.join(' or ')}?`,
  context: 'Both hold versions.',
  choices: names.map(name => ({
    name,
    guidance: `Use ${name} for approved work.`,
    ...(followUps[name] && { follow_up: { ...followUps[name], section } })
  }))
});
const mixes = (followUps = {}) => question('Client mixes', ['Prints', 'Exports'], followUps);
const cuts = question('Cuts', ['Assembly', 'Versions']);
const papers = question('Papers', ['Reading', 'Library']);
const section = (title, names) => ({
  title,
  names,
  guidance: `Ask me before choosing between ${names.join(' and ')}.`
});
const sections = [
  section('Client mixes', ['Prints', 'Exports']),
  { title: 'Records', names: ['Receipts'], guidance: 'Ask which year is needed.' }
];

test('no question means no interview', () => {
  assert.deepEqual(interview().plan(), []);
  assert.deepEqual(
    guideRows({ sections }).map(r => [r.checked, r.answered]),
    [
      [true, false],
      [true, false]
    ]
  );
});

test('a follow-up counts toward the three questions and displaces the last one', () => {
  const next = question('', ['Prints', 'Exports']);
  const first = mixes({ Prints: next });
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
  const first = mixes({ Prints: question('', ['Prints', 'Exports']) });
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

test('an answer changes only its own section, and each choice keeps its own words', () => {
  const q = mixes();
  const talk = interview([q]);
  const body = () => guideRows({ sections, talk }).map(r => r.body);
  assert.equal(body()[0], 'Prints, Exports — Ask me before choosing between Prints and Exports.');
  talk.choose(q, 0);
  assert.equal(body()[0], 'Prints, Exports — Use Prints for approved work.');
  assert.equal(body()[1], 'Receipts — Ask which year is needed.');
  talk.edit(q, 'Use Prints, but ask about Harbor.');
  talk.choose(q, askFirst);
  assert.match(body()[0], /Ask me each time: Which of Prints or Exports\?$/);
  talk.choose(q, explain);
  assert.equal(talk.answered(q), false);
  talk.edit(q, 'Only names ending in “approved”.');
  assert.match(body()[0], /ending in “approved”\.$/);
  talk.choose(q, 0);
  assert.match(body()[0], /but ask about Harbor\.$/);
  talk.edit(q, '🌱'.repeat(241));
  assert.equal(talk.answered(q), false);
});

test('a skipped question leaves its section out and assumes nothing', () => {
  const q = mixes();
  const talk = interview([q]);
  talk.choose(q, 0);
  talk.skip(q);
  const [row] = guideRows({ sections, talk });
  assert.deepEqual([row.checked, row.answered, row.skipped], [false, false, [q]]);
  assert.doesNotMatch(row.body, /Use Prints/);
});

test('edits and exclusions survive going back, and an edit stays with its answer', () => {
  const q = mixes();
  const talk = interview([q]);
  talk.choose(q, 0);
  const kept = new Map();
  const rows = () => guideRows({ sections, talk, kept });
  kept.set('Client mixes', { edits: { [rows()[0].text]: 'Prints only.' } });
  kept.set('Records', { checked: false });
  assert.deepEqual(
    rows().map(r => [r.body, r.checked]),
    [
      ['Prints only.', true],
      ['Receipts — Ask which year is needed.', false]
    ]
  );
  talk.choose(q, 1);
  assert.match(rows()[0].body, /Use Exports/);
  talk.choose(q, 0);
  assert.equal(rows()[0].body, 'Prints only.');
});

test('an update keeps saved guidance and only offers new sections', () => {
  const saved = [
    { title: 'Mixes', description: 'Prints, Exports — Use Prints for approved work.' },
    { title: 'Mine', description: 'Call me before a deadline.' }
  ];
  const rows = guideRows({ saved, sections });
  assert.deepEqual(
    rows.map(r => [r.title, r.body, r.checked]),
    [
      ['Mixes', saved[0].description, true],
      ['Mine', saved[1].description, true],
      ['Records', 'Receipts — Ask which year is needed.', true]
    ]
  );
  assert.match(rows[0].suggestion, /Ask me before choosing/);
  const full = Array.from({ length: 6 }, (_, i) => ({ title: `S${i}`, description: 'Keep.' }));
  assert.equal(guideRows({ saved: full, sections }).filter(r => r.checked).length, 6);
});

test('a new answer joins saved guidance, and an earlier answer is replaced in place', () => {
  const q = mixes();
  const talk = interview([q]);
  talk.choose(q, 1);
  const body = description =>
    guideRows({ saved: [{ title: 'Client mixes', description }], sections, talk })[0].body;
  assert.equal(
    body('Prints, Exports — Label each mix by date.'),
    'Prints, Exports — Label each mix by date. Use Exports for approved work.'
  );
  // The neutral line is not guidance worth keeping beside an answer.
  assert.equal(
    body('Prints, Exports — Ask me before choosing between Prints and Exports.'),
    'Prints, Exports — Use Exports for approved work.'
  );
  q.again = 'answered';
  assert.equal(
    body('Label by date. Use Prints for approved work. Ask about stems.'),
    'Label by date. Use Exports for approved work. Ask about stems.'
  );
  assert.equal(body('Prints, always.'), 'Prints, Exports — Use Exports for approved work.');
});

test('reopening an earlier question without answering adds nothing', () => {
  const q = { ...mixes(), again: 'skipped' };
  const talk = interview([q], Infinity);
  assert.deepEqual(guideRows({ sections: sections.slice(0, 1), talk }), []);
  talk.choose(q, 0);
  assert.equal(guideRows({ sections: sections.slice(0, 1), talk }).length, 1);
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
  const follow = question('', ['Prints', 'Exports']);
  const first = mixes({ Prints: follow });
  const talk = interview([first, cuts, papers]);
  const all = [...sections, section('Cuts', ['Assembly', 'Versions'])];
  const settle = kept => settledTopics(talk, guideRows({ sections: all, talk, kept }));
  assert.deepEqual(settle(), []);
  talk.show(first);
  talk.choose(first, 0);
  talk.skip(first.choices[0].follow_up);
  talk.skip(cuts);
  const topics = settle();
  assert.deepEqual(
    topics.map(t => [t.question.section, t.state, t.choice, t.follow_up]),
    [
      ['Client mixes', 'answered', 1, 'skipped'],
      ['Cuts', 'skipped', undefined, undefined]
    ]
  );
  // An answer left out of the guide is not an answer.
  assert.equal(settle(new Map([['Client mixes', { checked: false }]]))[0].state, 'skipped');
  // A saved section with another title is where the answer lives.
  const saved = [{ title: 'Mixes', description: 'Prints, Exports — Label by date.' }];
  assert.equal(
    settledTopics(talk, guideRows({ saved, sections: all, talk }))[0].question.section,
    'Mixes'
  );
});

const which = {
  question: 'Which format?',
  choices: [
    { name: 'Prints', label: 'WAV', guidance: 'Send the WAV from Prints.' },
    { name: 'Prints', label: 'MP3', guidance: 'Send the MP3 from Prints.' }
  ]
};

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
  const rows = guideRows({ saved, sections: [section('Mixes', ['Prints', 'Exports'])], talk });
  assert.equal(rows[0].body, 'Prints — Use Prints for approved work. Send the WAV from Prints.');
  const [settled] = settledTopics(talk, rows);
  assert.deepEqual(
    [settled.question.question, settled.state, settled.choice, settled.follow_up],
    [first.question, 'answered', 1, 'answered']
  );
});

test('a changed answer takes out what followed from the earlier one', () => {
  const first = mixes({ Prints: which });
  const talk = interview();
  const q = talk.add(openTopic({ question: first, state: 'answered' }, 'Mixes'));
  talk.choose(q, 1);
  const body = description =>
    guideRows({
      saved: [{ title: 'Mixes', description }],
      sections: [section('Mixes', ['Prints', 'Exports'])],
      talk
    })[0].body;
  assert.equal(
    body('Use Prints for approved work. Send the WAV from Prints. Label by date.'),
    'Use Exports for approved work. Label by date.'
  );
});

test('a question asked again replaces the words saved the first time', () => {
  const earlier = mixes();
  const q = {
    ...mixes(),
    changed: '“Exports” holds a different kind of file since you answered this.',
    earlier,
    choices: mixes().choices.map(c => ({ ...c, guidance: `Send ${c.name}.` }))
  };
  const talk = interview([q]);
  talk.choose(q, 1);
  const saved = [
    { title: 'Client mixes', description: 'Use Prints for approved work. Label by date.' }
  ];
  const rows = guideRows({ saved, sections, talk });
  assert.equal(rows[0].body, 'Send Exports. Label by date.');
  // None of the page's own notes travel back to the host.
  const [{ question: sent }] = settledTopics(talk, rows);
  assert.deepEqual(Object.keys(sent), ['section', 'question', 'context', 'choices']);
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

test('a section skipped in an earlier review is left out until it is answered', () => {
  const dismissed = [mixes()];
  const [row] = guideRows({ sections, dismissed });
  assert.deepEqual([row.checked, row.dismissed], [false, dismissed[0]]);
  const saved = [{ title: 'Client mixes', description: 'Prints, Exports — Label by date.' }];
  assert.equal(guideRows({ saved, sections, dismissed })[0].checked, true);
  assert.equal(sameMatter(['Prints', 'Exports'], ['exports', 'PRINTS', 'Finals']), true);
  assert.equal(sameMatter(['Prints', 'Exports'], ['Prints', 'Finals']), false);
});

test('a settled answer gets no other suggestion', () => {
  const saved = [{ title: 'Client mixes', description: 'Prints, Exports — Use Prints.' }];
  assert.ok(guideRows({ saved, sections })[0].suggestion);
  assert.equal(guideRows({ saved, sections, settled: [mixes()] })[0].suggestion, undefined);
});

test('a settled answer keeps its section when a draft titles or groups it otherwise', () => {
  const sections = [
    {
      title: 'Audio work',
      names: ['Stems', 'Exports', 'Prints'],
      guidance: 'Ask me before choosing between Exports and Prints.'
    }
  ];
  for (const description of [
    'Prints, Exports — Use Prints for client-ready mixes.',
    // Corrected in chat, so it no longer names every folder.
    'Use Exports for client-ready mixes.'
  ]) {
    const saved = [{ title: 'Client mixes', description }];
    const rows = guideRows({ saved, sections, settled: [mixes()] });
    assert.deepEqual(
      rows.map(r => [r.title, r.body, r.checked, r.suggestion]),
      [['Client mixes', description, true, undefined]]
    );
  }
});

test('a new answer never stands beside the opposite one', () => {
  const body = (description, q, pick = 1) => {
    const talk = interview([q]);
    talk.choose(q, pick);
    const saved = [{ title: 'Client mixes', description }];
    return guideRows({ saved, sections, talk })[0].body;
  };
  // Answered, then skipped when it came back, then answered from Teach.
  assert.equal(
    body('Prints, Exports — Use Prints for approved work.', { ...mixes(), again: 'skipped' }),
    'Prints, Exports — Use Exports for approved work.'
  );
  // Taught in chat before First look asked. The rest of it stays.
  assert.equal(
    body('Use Exports for client-ready mixes, always. Never send stems.', mixes(), 0),
    'Use Prints for approved work. Never send stems.'
  );
  // Saved while undecided, with the names in the other order.
  assert.equal(
    body('Exports, Prints — Ask me before choosing between Exports and Prints.', mixes()),
    'Exports, Prints — Use Exports for approved work.'
  );
  // A name inside a longer word is another matter.
  assert.equal(
    body('Label Blueprints by date', mixes()),
    'Label Blueprints by date. Use Exports for approved work.'
  );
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
    guideRows({ saved, sections, talk })[0].body,
    'Prints, Exports — Use Prints for approved work. Send the MP3 from Prints. Use Finals for approved work.'
  );
});

test('an answer in a full guide asks for room instead of being left out', () => {
  const saved = Array.from({ length: 6 }, (_, i) => ({ title: `S${i}`, description: 'Keep.' }));
  const q = mixes();
  const talk = interview([q]);
  talk.choose(q, 0);
  const rows = guideRows({ saved, sections, talk });
  assert.equal(rows.filter(r => r.checked).length, 7);
  assert.equal(settledTopics(talk, rows)[0].state, 'answered');
});

test('another section about the same folder is pointed out, never changed', () => {
  const saved = [
    { title: 'Delivery', description: 'Use Exports for clients.' },
    { title: 'Mine', description: 'Call me before a deadline.' }
  ];
  const q = mixes();
  const talk = interview([q]);
  assert.equal(guideRows({ saved, sections, talk })[0].overlap, undefined);
  talk.choose(q, 0);
  const rows = guideRows({ saved, sections, talk });
  assert.deepEqual(
    rows.map(r => [r.title, r.overlap]),
    [
      ['Delivery', 'Exports'],
      ['Mine', undefined],
      ['Client mixes', undefined],
      ['Records', undefined]
    ]
  );
  assert.equal(rows[0].body, 'Use Exports for clients.');
});

test('a save says which answer it was, even without a follow-up', () => {
  const q = mixes();
  const talk = interview([q]);
  const settle = () => settledTopics(talk, guideRows({ sections, talk }))[0];
  talk.choose(q, 1);
  assert.deepEqual([settle().choice, settle().follow_up], [2, undefined]);
  talk.choose(q, askFirst);
  assert.equal(settle().choice, undefined);
});

test('guidance the owner adds is a full section of the draft', () => {
  const own = [{ title: 'Deadlines', text: 'Tell me two days before.' }];
  const rows = guideRows({ sections, own });
  assert.deepEqual(
    rows.map(r => [r.title, r.checked]),
    [...sections.map(s => [s.title, true]), ['Deadlines', true]]
  );
  // The page reads the same fields of every section.
  for (const row of rows) assert.ok(Array.isArray(row.skipped), row.title);
  assert.equal(rows.at(-1).body, 'Tell me two days before.');
});

test('an edit made over text that changed is offered, never applied', () => {
  const kept = new Map([['Mixes', { edits: { 'Old text.': 'My edit.' } }]]);
  const [row] = guideRows({ saved: [{ title: 'Mixes', description: 'New text.' }], kept });
  assert.deepEqual([row.body, row.earlierEdit], ['New text.', 'My edit.']);
});
