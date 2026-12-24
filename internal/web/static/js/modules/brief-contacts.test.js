import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BriefContacts, birthdayWords, briefContactsHTML } from './brief-contacts.js';
import { isQuietDay, renderContent } from './home-daily-brief.js';

const rows = [
  { key: 'k1', kind: 'birthday', name: 'Mina <b>Cho</b>', app: 'Signal', day: '2026-12-25' },
  {
    key: 'k2',
    kind: 'quiet',
    name: 'Jun Park',
    app: 'WhatsApp',
    last_talked: '2026-09-14T12:00:00'
  }
];
const kept = [
  { key: 'k1', kind: 'birthday', day: '2026-12-25' },
  { key: 'k2', kind: 'quiet' }
];

async function withServer(answers, run) {
  const original = { fetch: globalThis.fetch, document: globalThis.document };
  const calls = [];
  const listeners = {};
  globalThis.document = {
    addEventListener: (name, listener) => (listeners[name] = listener)
  };
  globalThis.fetch = async (path, options = {}) => {
    const key = `${options.method || 'GET'} ${path}`;
    calls.push(options.body ? `${key} ${options.body}` : key);
    const answer = typeof answers[key] === 'function' ? await answers[key]() : answers[key];
    if (answer === undefined) throw new Error('offline');
    const { status = 200, ...body } = answer;
    return { ok: status < 400, status, json: async () => body };
  };
  try {
    await run(calls, listeners);
  } finally {
    Object.assign(globalThis, original);
  }
}

test('a birthday is said from the brief’s own day', () => {
  const today = '2026-12-28';
  for (const [day, words] of [
    ['2026-12-28', 'Birthday today'],
    ['2026-12-29', 'Birthday tomorrow'],
    ['2027-01-01', 'Birthday Friday'],
    ['2027-01-03', 'Birthday Sunday'],
    ['2027-01-04', 'Birthday Jan 4'], // a Monday, as today is
    ['', 'Birthday soon']
  ]) {
    assert.equal(birthdayWords(day, today), words);
  }
});

test('a row names the person and the app as text, with why they are there', () => {
  const html = briefContactsHTML({ today: '2026-12-22', rows });
  assert.match(html, />Contacts<\/h3>/);
  assert.match(html, /Mina &lt;b&gt;Cho&lt;\/b&gt;/);
  assert.match(html, /Signal/);
  assert.match(html, /Birthday Friday/);
  assert.match(html, /Nothing since Sep 14/);
  assert.match(briefContactsHTML({ rows: [{ ...rows[1], wrote_today: true }] }), /You wrote today/);
  for (const nobody of [null, {}, { rows: [] }, { rows: 'x' }]) {
    assert.equal(briefContactsHTML(nobody), '');
  }
});

test('only today’s brief has a place for the section, a quiet day’s too', () => {
  const quiet = { opening_summary: 'A quiet day.', contacts: kept };
  assert.equal(isQuietDay(quiet), true);
  const slot = /<div data-brief-contacts><\/div>/;
  assert.match(renderContent(quiet, { contacts: true }), slot);
  const busy = {
    ...quiet,
    resume: [{ ref: { entity_type: 'session' }, title: 'Song', workspace_name: 'W' }]
  };
  assert.match(renderContent(busy, { contacts: true }), slot);
  // Earlier briefs, and a workspace's own old ones, are drawn without it.
  for (const content of [quiet, busy]) {
    const { contacts: _kept, ...without } = content;
    assert.equal(renderContent(content), renderContent(without));
    assert.equal(
      renderContent(without, { contacts: true }),
      renderContent(without),
      'a brief without rows is unchanged'
    );
  }
});

test('the section is what the server says now, and is gone without an answer', async () => {
  let answer = { today: '2026-12-22', rows };
  await withServer({ 'GET /api/contacts/brief': () => answer }, async (calls, listeners) => {
    const section = new BriefContacts();
    await section.show(null);
    assert.deepEqual(calls, [], 'a brief without rows asks nothing');
    const slot = { innerHTML: '' };
    await section.show(slot);
    assert.match(slot.innerHTML, /Jun Park/);

    answer = { today: '2026-12-22', rows: [{ ...rows[1], wrote_today: true }] };
    listeners['ori:message-sent']();
    await new Promise(resolve => setTimeout(resolve));
    assert.match(slot.innerHTML, /You wrote today/);
    assert.doesNotMatch(slot.innerHTML, /Mina/);

    for (const gone of [{ rows: [] }, { status: 500 }, undefined]) {
      answer = gone;
      await section.read();
      assert.equal(slot.innerHTML, '');
    }
  });
});

const drafting = async (answers, busy, run) => {
  const went = [];
  const before = globalThis.window;
  globalThis.window = { OriAskRouting: { getState: () => ({ busy }) } };
  const server = {
    'GET /api/contacts/brief': { today: '2026-12-22', rows, say_hi: { ready: true } },
    ...answers
  };
  try {
    await withServer(server, async calls => {
      const section = new BriefContacts({
        leave: () => went.push('left'),
        converse: async id => went.push(id)
      });
      const slot = { innerHTML: '' };
      await section.show(slot);
      await run(section, { slot, calls, went });
    });
  } finally {
    globalThis.window = before;
  }
};

test('a press says which row and which kind, once, and opens the conversation', async () => {
  const post = 'POST /api/contacts/brief/k1/draft';
  await drafting({ [post]: { conversation_id: 'c1' } }, false, async (section, page) => {
    assert.match(page.slot.innerHTML, />Draft a note<\/button>/);
    assert.match(page.slot.innerHTML, />Say hi<\/button>/);
    await Promise.all([section.draft('k1', 'birthday'), section.draft('k1', 'birthday')]);
    assert.deepEqual(
      page.calls.filter(call => call.startsWith('POST')),
      [`${post} {"kind":"birthday"}`]
    );
    assert.deepEqual(page.went, ['left', 'c1']);
  });
});

test('a press without a card says why on its own row, which stays', async () => {
  const post = 'POST /api/contacts/brief/k2/draft';
  const refused = { [post]: { status: 409, message: 'Beeper isn’t open.' } };
  await drafting(refused, false, async (section, page) => {
    await section.draft('k2', 'quiet');
    const [first, second] = page.slot.innerHTML.split('<li').slice(1);
    assert.doesNotMatch(first, /role="alert"/);
    assert.match(second, /role="alert">Beeper isn’t open\.<.*Say hi<\/button>/);
    assert.deepEqual(page.went, []);
  });
  await drafting({}, true, async (section, page) => {
    await section.draft('k2', 'quiet');
    assert.match(page.slot.innerHTML, /is writing a reply/);
    assert.ok(!page.calls.some(call => call.startsWith('POST')));
  });
});

test('opening the brief again starts without the rows of last time', async () => {
  await drafting({}, false, async (section, page) => {
    assert.match(page.slot.innerHTML, /Mina/);
    section.clear();
    assert.equal(page.slot.innerHTML, '');
    await section.read(); // a message was sent meanwhile
    assert.equal(page.slot.innerHTML, '');
    const slot = { innerHTML: '' };
    await section.show(slot);
    assert.match(slot.innerHTML, /Mina/);
  });
});

test('no button without an assistant, nor for someone written to today', () => {
  const hire = {
    ready: false,
    line: 'Say hi needs an assistant.',
    label: 'Hire <one>',
    href: '/?hire=1'
  };
  const without = briefContactsHTML({ today: '2026-12-22', rows, say_hi: hire });
  assert.doesNotMatch(without, /<button/);
  assert.equal(without.split('needs an assistant').length, 2, 'one line, not one a row');
  assert.match(without, /<a href="\/\?hire=1">Hire &lt;one&gt;<\/a>/);
  const wrote = briefContactsHTML({
    rows: [{ ...rows[1], wrote_today: true }],
    say_hi: { ready: true }
  });
  assert.doesNotMatch(wrote, /<button/);
});

test('a slow answer for one brief never lands in another', async () => {
  let release;
  const slow = new Promise(resolve => (release = resolve));
  let first = true;
  const server = {
    'GET /api/contacts/brief': () => {
      if (!first) return { today: '2026-12-22', rows: [rows[1]] };
      first = false;
      return slow;
    }
  };
  await withServer(server, async () => {
    const section = new BriefContacts();
    const [old, now] = [{ innerHTML: '' }, { innerHTML: '' }];
    const waiting = section.show(old);
    await section.show(now);
    release({ today: '2026-12-22', rows });
    await waiting;
    assert.equal(old.innerHTML, '');
    assert.doesNotMatch(now.innerHTML, /Mina/);
    assert.match(now.innerHTML, /Jun Park/);
  });
});
