import test from 'node:test';
import assert from 'node:assert/strict';
import { matchPlace } from './downloads-inbox.js';
import { inboxGroups } from './downloads-list.js';
import { downloadsAnswer } from './downloads-answer.js';

const row = (label, size = 10, asks = true) => ({ label, meta: { size, asks } });
const night = { name: 'Night Drive', dir_id: 'n' };

test('a whole-word match is explicit and ambiguity never silently picks a destination', () => {
  const name = 'Night Drive - Vocals.zip';
  assert.equal(matchPlace(name, [night]), night);
  assert.equal(matchPlace('Midnight Drive - Vocals.zip', [night]), null);
  assert.equal(matchPlace(name, [night, { name: 'Night' }]), null);
  assert.equal(matchPlace(name, [night, { ...night, dir_id: 'other' }]), null);
  assert.equal(matchPlace('night_drive.wav', [night]), night);
});

test('each unresolved original belongs to one set or stands alone', () => {
  const rows = [
    row('mix (1).wav', 120000000),
    row('mix.wav'),
    row('Plan v2.pdf'),
    row('Plan v3.pdf'),
    row('Plan.txt'),
    row('IMG_4001.jpg'),
    row('IMG_4002.png'),
    row('kept.txt', 1, false),
    { kind: 'status' }
  ];
  const groups = inboxGroups(rows, { sort: 'Largest' });
  assert.deepEqual(
    groups.map(g => g.rows.length),
    [2, 2, 2, 1]
  );
  const all = groups.flatMap(g => g.rows);
  assert.equal(all.length, downloadsAnswer({ rows }).count);
  assert.equal(new Set(all).size, 7);
  assert.deepEqual(
    inboxGroups(rows, { search: 'PLAN', type: 'Documents', sort: 'Name' }).flatMap(g =>
      g.rows.map(r => r.label)
    ),
    ['Plan v2.pdf', 'Plan v3.pdf', 'Plan.txt']
  );
  assert.deepEqual(inboxGroups(rows, { search: 'v3' })[0].rows, [rows[3]]);
  assert.deepEqual(inboxGroups(rows, { type: 'Archives' }), []);
});
