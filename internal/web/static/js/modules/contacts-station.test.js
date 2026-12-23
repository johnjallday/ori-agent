import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CONTACTS_STATION,
  ContactsStation,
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
      /people/i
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
      'POST /api/contacts/open-beeper': { status: 409, error: 'Ori could not open Beeper.' }
    },
    async () => {
      const { station } = makeStation();
      station.opened();
      await station.act('contacts-open-beeper');
      assert.match(station.panelHTML(), /role="alert">Ori could not open Beeper\./);
      assert.ok(station.timer, 'looks again while the panel is open');
      station.closed();
      assert.equal(station.timer, null);
      assert.doesNotMatch(station.panelHTML(), /role="alert"/);
    }
  );
});

test('an older HQ shows Contacts without being given it; a newer one once it is built', () => {
  const registry = [{ key: 'email' }, { key: CONTACTS_STATION }];
  const keys = built => visibleHQStations(registry, built).map(({ key }) => key);
  assert.deepEqual(keys(null), ['email', 'contacts']);
  assert.deepEqual(keys(['email']), ['email']);
  assert.deepEqual(keys(['email', 'contacts']), ['email', 'contacts']);
});
