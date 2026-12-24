import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CONTACTS_STATION,
  ContactsStation,
  cannotConnectFrom,
  contactsPanelHTML,
  contactsTile
} from './contacts-station.js';
import { stationStateWord } from './hq-stations-grid.js';
import { visibleHQStations } from './hq-station-catalog.js';

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

// withServer answers fetch from a table of "METHOD path" and records calls.
async function withServer(answers, run) {
  const original = { fetch: globalThis.fetch, document: globalThis.document };
  const calls = [];
  globalThis.document = { activeElement: null };
  globalThis.fetch = (path, options = {}) => {
    const key = `${options.method || 'GET'} ${path}`;
    calls.push(options.body ? `${key} ${options.body}` : key);
    const answer = typeof answers[key] === 'function' ? answers[key]() : answers[key];
    if (answer instanceof Promise) return answer;
    if (answer === undefined) return Promise.reject(new Error('offline'));
    const { status = 200, ...body } = answer;
    return Promise.resolve({ ok: status < 400, status, json: async () => body });
  };
  try {
    await run(calls);
  } finally {
    Object.assign(globalThis, original);
  }
}

function makeStation() {
  const drawn = [];
  const station = new ContactsStation({
    isShown: () => true,
    redraw: () => drawn.push(station.status?.state),
    panel: () => null
  });
  return { station, drawn };
}

test('the building and the panel say the same thing about Beeper', () => {
  for (const [state, words, word] of [
    ['connect', 'Connect Beeper', 'Not set up'],
    ['closed', 'Beeper isn’t open.', 'Not set up'],
    ['slow', 'Beeper isn’t answering.', 'Not set up'],
    ['unexpected', 'Beeper answered in a way Ori doesn’t understand.', 'Not set up'],
    ['unknown', 'Ori could not check Beeper', 'Error']
  ]) {
    const tile = contactsTile({ state });
    assert.ok(`${tile.value} ${tile.description}`.includes(words), state);
    assert.ok(contactsPanelHTML({ state }).includes(words), state);
    assert.equal(stationStateWord(tile), word, state);
    assert.doesNotMatch(
      JSON.stringify(tile) + contactsPanelHTML({ state }).replace(/<[^>]*>/g, ' '),
      /People/
    );
  }
  assert.equal(contactsTile({ state: 'connect' }).sign, 'Connect Beeper');
  assert.equal(contactsTile({ state: 'closed' }).sign, 'Beeper isn’t open.');
});

test('only a closed Beeper offers Open Beeper', () => {
  for (const state of ['connect', 'slow', 'unexpected', 'unknown']) {
    assert.doesNotMatch(contactsPanelHTML({ state }), /contacts-open-beeper/, state);
  }
  assert.match(contactsPanelHTML({ state: 'closed' }), /contacts-open-beeper/);
});

test('drawing the map starts one read and does not wait for it', async () => {
  let answer;
  const slow = new Promise(resolve => {
    answer = resolve;
  });
  await withServer({ 'GET /api/contacts/status': () => slow }, async calls => {
    const { station, drawn } = makeStation();
    assert.equal(station.tile().tone, 'loading');
    station.tile();
    assert.deepEqual(calls, ['GET /api/contacts/status']);
    answer({ ok: true, json: async () => ({ state: 'closed' }) });
    await flush();
    assert.deepEqual(drawn, ['closed']);
    assert.equal(station.tile().sign, 'Beeper isn’t open.');
  });
});

test('a status that cannot be read breaks nothing and can be asked again', async () => {
  const answers = {};
  await withServer(answers, async () => {
    const { station } = makeStation();
    await station.read();
    assert.match(station.panelHTML(), /Ori could not check Beeper\./);
    answers['GET /api/contacts/status'] = { state: 'connect' };
    await station.act('contacts-refresh');
    assert.equal(station.tile().sign, 'Connect Beeper');
  });
});

test('Beeper that cannot be opened says why, and closing the panel clears it', async () => {
  await withServer(
    {
      'GET /api/contacts/status': { state: 'closed' },
      'POST /api/contacts/open-beeper': { status: 409, message: 'Ori could not open Beeper.' }
    },
    async () => {
      const { station } = makeStation();
      station.opened();
      await station.act('contacts-open-beeper');
      assert.match(station.panelHTML(), /role="alert">Ori could not open Beeper\./);
      assert.ok(station.timer, 'looks again while the panel is open');
      station.closed();
      assert.doesNotMatch(station.panelHTML(), /role="alert"/);
    }
  );
});

const FOUND = [
  { key: 'a', name: 'WhatsApp', chosen: false },
  { key: 'b', name: 'Telegram (Robin Vale)', chosen: false },
  { key: 'c', name: 'Instagram', problem: 'Needs attention in Beeper', chosen: false }
];
const chosen = (...keys) => FOUND.map(item => ({ ...item, chosen: keys.includes(item.key) }));

// withBrowser is a page whose window opens tabs that only remember addresses.
async function withBrowser(address, run) {
  const original = globalThis.window;
  const tabs = [];
  globalThis.window = {
    location: new URL(address),
    open: () => {
      const tab = { opener: 'ori', at: '', closed: false, close: () => (tab.closed = true) };
      tab.location = { replace: to => (tab.at = to) };
      tabs.push(tab);
      return tab;
    }
  };
  try {
    await run(tabs);
  } finally {
    globalThis.window = original;
  }
}

test('Connect opens Beeper’s page once, and only a press does', async () => {
  const page = 'http://127.0.0.1:18373/oauth/authorize?state=made-up';
  await withServer(
    {
      'GET /api/contacts/status': { state: 'connect' },
      'POST /api/contacts/connect': { approval_url: page },
      'DELETE /api/contacts/connect': { state: 'connect' }
    },
    async calls => {
      await withBrowser('http://localhost:8765/', async tabs => {
        const { station } = makeStation();
        await station.read();
        assert.equal(tabs.length, 0);
        await Promise.all([station.act('contacts-connect'), station.act('contacts-connect')]);
        assert.equal(tabs.length, 1);
        assert.deepEqual([tabs[0].at, tabs[0].opener], [page, null]);
        assert.equal(calls.filter(call => call.startsWith('POST')).length, 1);
        assert.match(station.panelHTML(), /Waiting for Beeper/);
        assert.equal(station.tile().sign, 'Waiting…');
        assert.ok(station.timer, 'moves on by itself');
        await station.act('contacts-cancel');
        assert.equal(station.tile().sign, 'Connect Beeper');
        assert.equal(tabs.length, 1);
      });
    }
  );
});

test('a Connect that fails closes the empty tab and says why', async () => {
  await withServer(
    { 'POST /api/contacts/connect': { status: 409, message: 'Beeper isn’t open.' } },
    async () => {
      await withBrowser('http://localhost:8765/', async tabs => {
        const { station } = makeStation();
        station.status = { state: 'connect' };
        await station.act('contacts-connect');
        assert.equal(tabs[0].closed, true);
        assert.match(station.panelHTML(), /role="alert">Beeper isn’t open\./);
      });
    }
  );
});

test('an Ori opened under another name says so before Beeper’s page opens', async () => {
  for (const address of ['http://localhost:1/', 'http://127.0.0.1:1/', 'http://[::1]:1/']) {
    assert.equal(cannotConnectFrom(new URL(address)), '', address);
  }
  await withServer({}, async calls => {
    await withBrowser('http://studio.local:8765/', async tabs => {
      const { station } = makeStation();
      station.status = { state: 'connect' };
      await station.act('contacts-connect');
      assert.equal(tabs.length + calls.length, 0);
      assert.match(station.panelHTML(), /Open http:\/\/localhost:8765 on this Mac/);
    });
  });
});

test('every way a request ended has its own words', () => {
  const seen = new Set();
  for (const notice of ['refused', 'timed_out', 'too_much', 'not_kept', 'incomplete']) {
    const html = contactsPanelHTML({ state: 'connect', notice });
    const words = html.match(/role="status">([^<]+)</)?.[1];
    assert.ok(words, notice);
    seen.add(words);
    assert.match(html, /contacts-connect/);
  }
  assert.equal(seen.size, 5);
});

test('the station says that Ori can send once the connection may', () => {
  for (const state of ['choose', 'connected']) {
    const html = contactsPanelHTML({ state, can_send: true, accounts: FOUND });
    assert.doesNotMatch(html, /cannot send/);
    assert.match(html, /sends only a message you press Send on/);
  }
});

test('found accounts come ticked unless their link is broken; the choice is sent as keys', async () => {
  const status = { state: 'choose', accounts: FOUND };
  const html = contactsPanelHTML(status);
  assert.match(html, /Ori found these accounts in Beeper\./);
  assert.match(html, /cannot send/);
  assert.equal(html.match(/ checked/g).length, 2);
  assert.match(html, /Instagram<\/span><span[^>]*>Needs attention in Beeper/);
  await withServer(
    { 'PUT /api/contacts/accounts': { state: 'connected', accounts: chosen('b') } },
    async calls => {
      const { station } = makeStation();
      station.status = status;
      station.act('contacts-tick', 'a');
      await station.act('contacts-use-these');
      assert.deepEqual(calls, ['PUT /api/contacts/accounts {"accounts":["b"]}']);
      assert.equal(station.tile().sign, 'Telegram (Robin Vale)');
      assert.match(station.panelHTML(), /Telegram \(Robin Vale\)/);
      assert.doesNotMatch(station.panelHTML(), /WhatsApp/);
      station.act('contacts-change');
      assert.equal(station.panelHTML().match(/ checked/g).length, 1);
      station.act('contacts-tick', 'b');
      assert.match(station.panelHTML(), /contacts-use-these" disabled/);
      station.act('contacts-keep');
      assert.doesNotMatch(station.panelHTML(), /type="checkbox"/);
    }
  );
});

test('a refused press shows the state as it is by now, and why', async () => {
  await withServer(
    {
      'GET /api/contacts/status': {
        state: 'reconnect',
        connected: true,
        accounts: chosen('a').slice(0, 1)
      },
      'PUT /api/contacts/accounts': { status: 409, message: 'Beeper no longer lets Ori read.' }
    },
    async () => {
      const { station } = makeStation();
      station.open = true;
      station.status = { state: 'choose', connected: true, accounts: FOUND };
      await station.act('contacts-use-these');
      assert.match(station.panelHTML(), /contacts-connect/);
      assert.match(station.panelHTML(), /role="alert">Beeper no longer lets Ori read\./);
    }
  );
});

test('the building looks again by itself, but not on a page nobody sees', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answers = { 'GET /api/contacts/status': { state: 'connected', accounts: chosen('a') } };
  await withServer(answers, async calls => {
    const { station } = makeStation();
    await station.read();
    answers['GET /api/contacts/status'] = { state: 'reconnect', connected: true };
    globalThis.document.hidden = true;
    t.mock.timers.tick(30000);
    await flush();
    assert.equal(calls.length, 1);
    globalThis.document.hidden = false;
    t.mock.timers.tick(30000);
    await flush();
    assert.equal(station.tile().sign, 'Reconnect Beeper');
  });
});

test('closed, run out and locked are told apart while connected', () => {
  const accounts = chosen('a').filter(item => item.chosen);
  const words = {};
  for (const state of ['closed', 'reconnect', 'locked', 'connected']) {
    const status = { state, connected: true, accounts };
    words[state] = contactsTile(status).sign;
    assert.match(contactsPanelHTML(status), /contacts-disconnect/, state);
    assert.notEqual(stationStateWord(contactsTile(status)), 'Not set up', state);
  }
  assert.deepEqual(words, {
    closed: 'Beeper isn’t open.',
    reconnect: 'Reconnect Beeper',
    locked: 'Vault locked',
    connected: 'WhatsApp'
  });
  assert.match(
    contactsPanelHTML({ state: 'closed', connected: true, accounts }),
    /WhatsApp stay chosen/
  );
  assert.match(
    contactsPanelHTML({ state: 'reconnect', connected: true, accounts }),
    /WhatsApp stay chosen/
  );
  const locked = contactsPanelHTML({ state: 'locked', connected: true });
  assert.doesNotMatch(locked, /contacts-connect/);
  assert.match(locked, /contacts-unlock/);
  for (const state of ['connect', 'closed']) {
    assert.doesNotMatch(contactsPanelHTML({ state, connected: false }), /contacts-disconnect/);
  }
});

test('Disconnect says what Beeper may still list, and a reconnect says what is gone', async () => {
  await withServer(
    {
      'DELETE /api/contacts/connection': {
        state: 'closed',
        connected: false,
        unrevoked: true
      }
    },
    async () => {
      const { station } = makeStation();
      station.status = { state: 'connected', connected: true, accounts: chosen('a') };
      await station.act('contacts-disconnect');
      assert.match(station.panelHTML(), /It may still list Ori/);
      assert.equal(stationStateWord(station.tile()), 'Not set up');
    }
  );
  for (const state of ['connected', 'choose']) {
    const status = { state, connected: true, accounts: chosen('a'), dropped: ['Signal'] };
    assert.match(contactsPanelHTML(status), /no longer chosen: Signal\./, state);
  }
});

const LISTED = {
  state: 'connected',
  connected: true,
  accounts: chosen(FOUND[0].key),
  list: { close: 1, quiet: 1, revision: 1 }
};
const sayHiStation = (t, busy = false) => {
  const went = [];
  const { station } = makeStation();
  station.leave = () => went.push('left');
  station.converse = async id => went.push(id);
  station.status = LISTED;
  station.open = true;
  const before = globalThis.window;
  globalThis.window = { OriAskRouting: { getState: () => ({ busy }) } };
  t.after(() => {
    globalThis.window = before;
    clearTimeout(station.timer);
  });
  return { station, went };
};

test('Say hi names the row by its key alone and opens the conversation once', async t => {
  const { station, went } = sayHiStation(t);
  const post = 'POST /api/contacts/people/row%2F1/say-hi';
  await withServer(
    { [post]: { conversation_id: 'c1' }, 'GET /api/contacts/status': LISTED },
    async calls => {
      await Promise.all([station.sayHi('row/1'), station.sayHi('row/1')]);
      assert.deepEqual(
        calls.filter(call => call.startsWith('POST') && call.includes('say-hi')),
        [post]
      );
      assert.deepEqual(went, ['left', 'c1']);
    }
  );
});

test('a Say hi without a card says why and reads the list again', async t => {
  const { station, went } = sayHiStation(t);
  const post = 'POST /api/contacts/people/row/say-hi';
  await withServer(
    {
      [post]: { status: 409, message: 'This chat is no longer in Beeper.' },
      'GET /api/contacts/status': LISTED,
      'POST /api/contacts/people/read': { close: [], others: [], revision: 2 }
    },
    async calls => {
      await station.sayHi('row');
      await flush();
      assert.ok(calls.includes('POST /api/contacts/people/read'));
      assert.equal(station.view.error, 'This chat is no longer in Beeper.');
      assert.deepEqual(went, []);
    }
  );
});

test('accounts ticked during a read are read before anyone is suggested', async t => {
  const { station } = sayHiStation(t);
  let answer;
  const list = { read_at: '2026-01-10T12:00:00Z', close: [], others: [{ key: 'a', name: 'A' }] };
  let reads = 0;
  await withServer(
    {
      'GET /api/contacts/status': LISTED,
      'GET /api/contacts/people': list,
      'POST /api/contacts/people/read': () =>
        reads++ ? list : new Promise(resolve => (answer = resolve)),
      'POST /api/contacts/people/suggest': { ...list, picks: 'suggested' }
    },
    async calls => {
      const first = station.readPeople();
      station.stale = true; // Use these
      await station.read();
      answer({ ok: true, status: 200, json: async () => list });
      await first;
      for (let i = 0; i < 5; i++) await flush();
      const posts = calls.filter(call => call.startsWith('POST'));
      assert.deepEqual(posts, [
        'POST /api/contacts/people/read',
        'POST /api/contacts/people/read',
        'POST /api/contacts/people/suggest',
        'POST /api/contacts/changes/look'
      ]);
    }
  );
});

test('without a list the panel does not speak of one', () => {
  const view = { people: { close: [], others: [] }, problem: 'slow' };
  const html = contactsPanelHTML(LISTED, view);
  assert.match(html, /Beeper isn’t answering/);
  assert.doesNotMatch(html, /last read it/);
  view.people.read_at = '2026-01-10T12:00:00Z';
  assert.match(contactsPanelHTML(LISTED, view), /last read it/);
});

test('Say hi waits while the assistant writes a reply', async t => {
  const { station, went } = sayHiStation(t, true);
  await withServer({}, async calls => {
    await station.sayHi('row');
    assert.deepEqual([calls, went], [[], []]);
    assert.match(station.view.error, /writing a reply/);
  });
});

test('no linked app is a line, not an empty list', () => {
  const html = contactsPanelHTML({ state: 'choose', accounts: [] });
  assert.match(html, /Link an app in Beeper/);
  assert.doesNotMatch(html, /contacts-use-these/);
});

test('Beeper’s names are shown as text', () => {
  const accounts = [{ key: 'a', name: '<img src=x>', chosen: true }];
  for (const state of ['choose', 'connected', 'closed']) {
    assert.doesNotMatch(contactsPanelHTML({ state, accounts }), /<img/, state);
  }
});

test('an older HQ shows Contacts without being given it; a newer one once it is built', () => {
  const registry = [{ key: 'email' }, { key: CONTACTS_STATION }];
  const keys = built => visibleHQStations(registry, built).map(({ key }) => key);
  assert.deepEqual(keys(null), ['email', 'contacts']);
  assert.deepEqual(keys(['email']), ['email']);
  assert.deepEqual(keys(['email', 'contacts']), ['email', 'contacts']);
});
