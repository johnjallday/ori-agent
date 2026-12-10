import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadsAnswers, downloadsAnswer } from './downloads-answer.js';
import { stationOpensLinkedReport, linkedLookSign } from './linked-folder-looks.js';

const report = {
  link: 'd',
  state: 'reported',
  agent_name: 'Lead',
  folder_name: 'Downloads',
  asks_where: true
};
const other = { ...report, link: 'b', folder_name: 'Books', asks_where: false };
const page = (n = 4) => ({
  sourceName: 'Downloads',
  rows: Array.from({ length: n }, (_, i) => ({ label: `f${i}`, meta: { asks: true } }))
});
const facts = downloadsAnswer(page());
const answers = new Map([['d', facts]]);
test('Map and Files signs take the report heading; only a waiting empty report is Report ready', () => {
  for (const state of ['reported', 'kept', 'set_up']) {
    const view = { ...report, state };
    for (const reviewed of [false, true]) {
      const answer = downloadsAnswer({ ...page(1), reviewed });
      const saved = new Map([['d', answer]]);
      assert.equal(linkedLookSign(view, saved), answer.heading);
      assert.equal(stationOpensLinkedReport(view, saved), true);
    }
    for (const saved of [new Map(), new Map([['d', downloadsAnswer(page(0))]])])
      assert.equal(stationOpensLinkedReport(view, saved), state === 'reported');
    assert.equal(linkedLookSign(view, new Map()), '');
    assert.equal(
      linkedLookSign(view, new Map([['d', downloadsAnswer(page(0))]])),
      state === 'reported' ? 'Report ready' : ''
    );
  }
  for (const state of ['looking', 'setting_up', 'failed'])
    assert.equal(
      linkedLookSign({ ...report, state }, answers),
      linkedLookSign({ ...report, state })
    );
  assert.equal(linkedLookSign(other, answers), 'Report ready');
});

test('finished reports read once, not on polls; the last explicit read wins and unlink forgets it', async () => {
  const pending = [];
  let changes = 0;
  const store = downloadsAnswers(
    'w',
    url =>
      new Promise(ok =>
        pending.push(names => {
          assert.equal(url, '/api/workspaces/w/directories/d/asking-files');
          ok(
            new Response(
              JSON.stringify({
                source_name: 'Downloads',
                entries: names.map(name => ({ kind: 'file', name, path: name, asks: true }))
              })
            )
          );
        })
      ),
    () => changes++
  );
  store.sync([other, { ...report, state: 'looking' }]);
  assert.equal(pending.length, 0);
  store.sync([other, report]);
  store.sync([other, report]);
  assert.equal(pending.length, 1);
  const fresh = store.refresh('d');
  pending[1](['B', 'A']);
  assert.deepEqual((await fresh).names, ['A', 'B']);
  pending[0](['stale']);
  await new Promise(r => setImmediate(r));
  assert.equal(changes, 1);
  store.sync([{ ...report, state: 'kept' }]);
  assert.deepEqual(store.get('d').names, ['A', 'B']);
  const removed = store.refresh('d');
  store.sync([]);
  pending[2](['gone']);
  assert.equal(await removed, null);
  assert.equal(store.get('d'), undefined);
});
