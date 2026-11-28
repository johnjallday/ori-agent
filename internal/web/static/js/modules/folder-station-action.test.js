import test from 'node:test';
import assert from 'node:assert/strict';
import { readStationAction, watchStationAction } from './folder-station-action.js';

const review = { workspace_id: 'Documents', state: 'review', build_station: true };
test('only a clean plot plus this workspace’s current Build review offers a build', async () => {
  for (const [progress, reply, want, count] of [
    [{ part: 'plot' }, review, 'build', 2],
    [{ part: 'plot' }, { ...review, workspace_id: 'Downloads' }, 'unavailable', 2],
    [{ part: 'plot' }, { ...review, state: 'revoked' }, 'unavailable', 2],
    [{ part: 'plot' }, null, 'unavailable', 2],
    [{ part: 'open' }, null, 'open', 1],
    [{ part: 'plot', running: true, operation_id: 'op' }, null, 'building', 1],
    [{ part: 'walls', repair: true, operation_id: 'op' }, null, 'unavailable', 1],
    [{ part: 'plot', repair: true }, null, 'unavailable', 2],
    [{ part: 'plot', repair: true }, review, 'build', 2],
    [{ part: 'plot', repair: true, operation_id: 'op' }, review, 'unavailable', 1],
    [{ part: 'plot', operation_id: 'op' }, review, 'unavailable', 1],
    [{ part: 'unknown' }, review, 'unavailable', 1],
    [null, review, 'unavailable', 1]
  ]) {
    const reads = [];
    const result = await readStationAction('Documents', async (url, options) => {
      assert.equal(options.method, undefined);
      reads.push(url);
      return {
        ok: true,
        json: async () => (url.endsWith('progress') ? { build: progress } : { review: reply })
      };
    });
    assert.equal(result, want);
    assert.equal(reads.length, count);
    assert.ok(
      reads.every(url =>
        url.startsWith('/api/workspaces/Documents/file-janitor/setup-review?station=')
      )
    );
  }
});

test('a delayed eligibility read cannot replace admission, another folder, or a closed report', async () => {
  const doc = new EventTarget();
  let building = false;
  doc.defaultView = { FileJanitorConsole: { preparingStation: id => id === 'docs' && building } };
  const changed = id =>
    doc.dispatchEvent(
      new CustomEvent('ori:station-action-changed', { detail: { workspaceId: id } })
    );
  const states = [],
    pending = [];
  const stop = watchStationAction(
    'docs',
    state => states.push(state),
    doc,
    () => new Promise(resolve => pending.push(resolve))
  );
  changed('downloads');
  assert.equal(pending.length, 1);
  building = true;
  changed('docs');
  pending.shift()('build');
  await Promise.resolve();
  assert.deepEqual(states, ['building']);
  building = false;
  changed('docs');
  pending.shift()('open');
  await Promise.resolve();
  assert.deepEqual(states, ['building', 'open']);
  changed('docs');
  stop();
  pending.shift()('build');
  await Promise.resolve();
  assert.deepEqual(states, ['building', 'open']);
});
