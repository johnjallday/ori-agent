import { test } from 'node:test';
import assert from 'node:assert/strict';

import { contactsPeopleHTML, lastWords } from './contacts-people.js';
import { ContactsStation, contactsPanelHTML, contactsTile } from './contacts-station.js';

const noon = (year, month, day) => new Date(year, month - 1, day, 12);
const person = (key, name, more = {}) => ({ key, name, app: 'Signal', ...more });
const LIST = {
  read_at: '2026-01-10T12:00:00Z',
  picks: 'suggested',
  revision: 3,
  close: [
    person('jun', 'Jun Park', { quiet: true, last_talked: noon(2025, 9, 14).toISOString() }),
    person('mina', 'Mina Cho', { last_talked: new Date().toISOString() })
  ],
  others: [person('omar', 'Omar Reyes')]
};
const HELD = {
  state: 'connected',
  connected: true,
  accounts: [{ key: 'a', name: 'Signal', chosen: true }]
};
const text = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

test('a date reads as the page’s day, and as a year when it is another one', () => {
  const now = noon(2026, 1, 20);
  const at = (date, quiet) => lastWords({ last_talked: date.toISOString(), quiet }, now);
  const short = (date, more = {}) =>
    date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...more });
  assert.equal(at(now), 'Today');
  assert.equal(at(new Date(2026, 0, 19, 23, 59)), 'Yesterday');
  assert.equal(at(noon(2026, 1, 15)), '5 days ago');
  assert.equal(at(noon(2026, 1, 12)), '1 week ago');
  assert.equal(at(noon(2025, 12, 30)), '3 weeks ago');
  const september = noon(2025, 9, 14);
  assert.equal(at(september), short(september, { year: 'numeric' }));
  assert.equal(at(september, true), `Nothing since ${short(september, { year: 'numeric' })}`);
  const spring = noon(2026, 3, 2);
  assert.equal(
    lastWords({ last_talked: spring.toISOString(), quiet: true }, noon(2026, 6, 1)),
    `Nothing since ${short(spring)}`
  );
  assert.equal(lastWords({}, now), 'Beeper names no date');
});

test('Keep close is on top and Everyone else is folded with its count', () => {
  const html = contactsPeopleHTML(LIST);
  assert.match(text(html), /Keep close 2 · quietest first · Ori’s suggestion, from who you write/);
  assert.match(text(html), /Everyone else 1 Show ▾/);
  assert.doesNotMatch(html, /Omar/);
  assert.match(html, /Nothing since/);
  assert.doesNotMatch(html, /Say hi/);
  const open = contactsPeopleHTML({ ...LIST, picks: 'own' }, { everyone: true });
  assert.match(open, /Omar Reyes/);
  assert.doesNotMatch(open, /suggest/);
  assert.equal(open.match(/ checked/g).length, 2);
});

test('an empty Keep close says why', () => {
  const list = { ...LIST, close: [], picks: undefined };
  assert.match(contactsPeopleHTML(list, { counting: true }), /Looking for the people/);
  const failed = contactsPeopleHTML(list, { notCounted: true });
  assert.match(failed, /could not count/);
  assert.doesNotMatch(failed, /suggestion/);
  assert.match(contactsPeopleHTML(list), /Tick the people you want to keep close/);
  assert.match(contactsPeopleHTML({ ...list, others: [] }), /Nobody to show yet/);
  assert.match(contactsPeopleHTML(null, { reading: true }), /Reading who you talk to/);
  assert.match(contactsPeopleHTML({ ...LIST, partial: true }), /oldest ones are missing/);
});

test('names are drawn as text', () => {
  const bad = '<img src=x onerror=alert(1)>"';
  const html = contactsPeopleHTML(
    { ...LIST, close: [person('x"', bad, { quiet: true, app: bad })], say_hi: { ready: true } },
    {}
  );
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /data-cmd-id="x""/);
});

test('Say hi stands beside someone who has gone quiet, and only with an assistant', () => {
  const ready = contactsPeopleHTML({ ...LIST, say_hi: { ready: true } });
  assert.equal(ready.match(/contacts-say-hi/g).length, 1);
  assert.match(ready, /aria-label="Say hi to Jun Park"/);
  const none = contactsPeopleHTML({
    ...LIST,
    say_hi: { line: 'Hire an assistant to say hi from here.', label: 'Hire', href: '/hire' }
  });
  assert.doesNotMatch(none, /contacts-say-hi/);
  assert.match(none, /href="\/hire"/);
});

test('the building counts who has gone quiet, once a list was read', () => {
  const sign = list => contactsTile({ ...HELD, list }).sign;
  assert.equal(sign(undefined), 'Signal');
  assert.equal(sign({ close: 6, quiet: 1 }), '1 gone quiet');
  assert.equal(sign({ close: 6, quiet: 0 }), 'All caught up');
  assert.equal(sign({ close: 0, quiet: 0 }), 'Nobody in Keep close');
  const words = state => contactsTile({ ...HELD, state, list: { close: 6, quiet: 1 } }).sign;
  assert.equal(words('closed'), 'Beeper isn’t open.');
  assert.equal(words('reconnect'), 'Reconnect Beeper');
  assert.equal(words('locked'), 'Vault locked');
});

test('a Beeper that cannot be read leaves the list, with one line and a way on', () => {
  const view = { people: LIST };
  const closed = contactsPanelHTML({ ...HELD, state: 'closed' }, view);
  assert.match(text(closed), /Beeper isn’t open\. This is the list as Ori last read it\./);
  assert.match(closed, /contacts-open-beeper/);
  assert.match(closed, /Jun Park/);
  assert.match(closed, /Signal stay chosen/);
  assert.match(contactsPanelHTML({ ...HELD, state: 'slow' }, view), /Jun Park/);
  const over = contactsPanelHTML({ ...HELD, state: 'reconnect' }, view);
  assert.match(over, /Jun Park/);
  assert.match(over, /contacts-connect"[^>]*>Reconnect Beeper/);
  assert.match(
    text(contactsPanelHTML(HELD, { ...view, problem: 'slow' })),
    /Beeper isn’t answering\. This is the list/
  );
  assert.doesNotMatch(contactsPanelHTML({ ...HELD, state: 'locked' }, view), /Jun Park/);
});

const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

async function withStation(answers, run) {
  const original = { fetch: globalThis.fetch, document: globalThis.document };
  const calls = [];
  globalThis.document = { activeElement: null };
  globalThis.fetch = async (path, options = {}) => {
    const key = `${options.method || 'GET'} ${path}`;
    calls.push(options.body ? `${key} ${options.body}` : key);
    const { status = 200, ...body } = answers[key] || { status: 500 };
    return { ok: status < 400, status, json: async () => body };
  };
  const station = new ContactsStation({ isShown: () => true, redraw() {}, panel: () => null });
  try {
    await run(station, calls);
  } finally {
    clearTimeout(station.timer);
    Object.assign(globalThis, original);
  }
}

test('Beeper is read when the panel opens and on Refresh, never by the regular look', async () => {
  const plain = { ...LIST, close: [], others: [...LIST.close, ...LIST.others], picks: undefined };
  await withStation(
    {
      'GET /api/contacts/status': { ...HELD, list: { close: 2, quiet: 1, revision: 3 } },
      'POST /api/contacts/people/read': { ...plain, revision: 2 },
      'POST /api/contacts/people/suggest': LIST
    },
    async (station, calls) => {
      await station.read();
      await station.read();
      assert.deepEqual(new Set(calls), new Set(['GET /api/contacts/status']));
      station.opened();
      await settle();
      const posts = () => calls.filter(call => call.startsWith('POST'));
      assert.deepEqual(posts(), [
        'POST /api/contacts/people/read',
        'POST /api/contacts/people/suggest',
        'POST /api/contacts/changes/look'
      ]);
      assert.match(station.panelHTML(), /Jun Park/);
      await station.read();
      await settle();
      assert.equal(posts().length, 3);
      assert.ok(!calls.includes('GET /api/contacts/people'));
      await station.act('contacts-read');
      await settle();
      assert.equal(posts().filter(call => call.endsWith('/read')).length, 2);
      station.closed();
    }
  );
});

test('a closed Beeper shows the kept list; a changed one is fetched again', async () => {
  const answers = {
    'GET /api/contacts/status': {
      ...HELD,
      state: 'closed',
      list: { close: 2, quiet: 1, revision: 3 }
    },
    'GET /api/contacts/people': LIST
  };
  await withStation(answers, async (station, calls) => {
    station.opened();
    await settle();
    assert.match(station.panelHTML(), /Jun Park/);
    assert.ok(!calls.some(call => call.startsWith('POST')));
    await station.read();
    await settle();
    const gets = () => calls.filter(call => call === 'GET /api/contacts/people').length;
    assert.equal(gets(), 1);
    answers['GET /api/contacts/status'].list.revision = 4;
    answers['GET /api/contacts/people'] = { ...LIST, revision: 4 };
    await station.read();
    await settle();
    assert.equal(gets(), 2);
    // A connection that is gone takes the list off the page.
    answers['GET /api/contacts/status'] = { state: 'connect' };
    await station.read();
    assert.doesNotMatch(station.panelHTML(), /Jun Park/);
    station.closed();
  });
});

test('a pick is sent as a key and yes or no; a refusal puts the tick back and says why', async () => {
  const answers = {
    'GET /api/contacts/status': { ...HELD, list: { close: 2, quiet: 1, revision: 3 } },
    'GET /api/contacts/people': LIST,
    'PUT /api/contacts/people/omar': {
      ...LIST,
      close: [...LIST.close, ...LIST.others],
      others: [],
      picks: 'own'
    },
    'PUT /api/contacts/people/jun': {
      status: 404,
      message: 'That person is no longer on the list.'
    }
  };
  await withStation(answers, async (station, calls) => {
    station.open = true;
    station.status = HELD;
    station.view.people = LIST;
    await station.act('contacts-keep-close', 'omar');
    assert.ok(calls.includes('PUT /api/contacts/people/omar {"close":true}'));
    assert.match(text(station.panelHTML()), /Keep close 3 · quietest first .*Omar Reyes/);
    await station.act('contacts-keep-close', 'jun');
    assert.ok(calls.includes('PUT /api/contacts/people/jun {"close":false}'));
    assert.match(station.panelHTML(), /role="alert">That person is no longer on the list\./);
    station.closed();
  });
});
