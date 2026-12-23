import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groundsLayout } from './hq-grounds-layout.js';

const stations = [
  'watchtower',
  'email',
  'calendar-ops',
  'daily-brief',
  'file-janitor',
  'memory',
  'second-brain'
].map(key => ({
  key,
  state() {
    throw Error('layout must not read status');
  }
}));

test('named lots surround HQ and do not depend on registry order or Filing being installed', () => {
  const { rows, positions } = groundsLayout(stations);
  assert.equal(rows, 3);
  const without = groundsLayout(stations.filter(s => s.key !== 'file-janitor').reverse());
  assert.equal(new Set([...positions.values()].map(p => `${p.x}:${p.y}`)).size, 7);
  assert.deepEqual(positions.get('watchtower'), { x: 0.5, y: 1 / 6 });
  for (const [key, point] of without.positions) assert.deepEqual(point, positions.get(key));
});

test('adding a building does not reclaim an older building’s open lot', () => {
  const saved = { 'second-brain': { x: 0.5, y: 1 / 6 } };
  const field = keys =>
    groundsLayout(
      keys.map(key => ({ key })),
      saved,
      keys.filter(key => key !== 'second-brain')
    ).positions;
  const before = field(['second-brain', 'watchtower']);
  const after = field(['second-brain', 'watchtower', 'memory']);
  for (const [key, point] of before) assert.deepEqual(after.get(key), point);
  assert.notDeepEqual(after.get('memory'), after.get('watchtower'));
});

test('a saved station wins its chosen lot; other buildings claim clear lots, not the lead court', () => {
  const additional = Array.from({ length: 10 }, (_, i) => ({ key: `plugin-${i}` }));
  const { rows, positions } = groundsLayout([...stations, ...additional], {
    memory: { x: 0.5, y: 0.12 },
    stale: { x: 1, y: 1 }
  });
  const memory = positions.get('memory');
  assert.deepEqual(memory, { x: 0.5, y: 0.12 });
  assert.equal(positions.size, 17);
  for (const [key, p] of positions) {
    if (key === 'memory') continue;
    assert.ok(Math.abs(memory.x - p.x) >= 0.31 || Math.abs(memory.y - p.y) >= 0.77 / rows);
    assert.ok(p.x !== 0.5 || ![1, 2].includes(Math.floor(p.y * rows)));
  }
});

test('no building moves when Contacts appears, on an older HQ or a built one', () => {
  const contacts = { key: 'contacts' };
  const folders = Array.from({ length: 5 }, (_, i) => ({ key: `folder:${i}` }));
  const saved = { memory: { x: 0.31, y: 0.44 }, 'folder:1': { x: 0.9, y: 0.95 } };
  for (const others of [
    stations,
    stations.slice(0, 3),
    [...stations, ...folders],
    [{ key: 'plugin' }, ...stations]
  ]) {
    for (const spots of [{}, saved]) {
      const before = groundsLayout(others, spots);
      // An older HQ has no built list, and shows Contacts by itself.
      const older = groundsLayout([...others, contacts], spots);
      assert.equal(older.rows, before.rows);
      for (const [key, point] of before.positions) {
        assert.deepEqual(older.positions.get(key), point, key);
      }
      const spot = older.positions.get('contacts');
      assert.equal(older.below, spot.y > 1);
      for (const [key, point] of before.positions) {
        assert.ok(
          Math.abs(point.x - spot.x) >= 0.31 || Math.abs(point.y - spot.y) >= 0.77 / before.rows,
          `Contacts stands on ${key}`
        );
      }

      const built = others.map(({ key }) => key).filter(key => !key.startsWith('folder:'));
      const wasBuilt = groundsLayout(others, spots, built);
      const nowBuilt = groundsLayout([...others, contacts], spots, [...built, 'contacts']);
      assert.equal(nowBuilt.rows, wasBuilt.rows);
      for (const [key, point] of wasBuilt.positions) {
        assert.deepEqual(nowBuilt.positions.get(key), point, key);
      }
    }
  }
});

test('Contacts keeps the lot it has when another station is built after it', () => {
  const field = keys =>
    groundsLayout(
      keys.map(key => ({ key })),
      {},
      keys
    ).positions;
  const before = field(['email', 'contacts']);
  const after = field(['email', 'contacts', 'watchtower', 'memory', 'calendar-ops', 'daily-brief']);
  for (const [key, point] of before) assert.deepEqual(after.get(key), point, key);
});

test('a spot the person chose for Contacts is kept', () => {
  const spot = { x: 0.2, y: 0.9 };
  const { positions, below } = groundsLayout([...stations, { key: 'contacts' }], {
    contacts: spot
  });
  assert.deepEqual(positions.get('contacts'), spot);
  assert.equal(below, false);
});
