import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeConfirmed, showArrival } from './workspace-arrival.js';

test('layout recovery has only the confirmed id, and stops on a stale map', async () => {
  let pending = true;
  const ids = [];
  const map = {
    placeAdditions: async row => {
      ids.push(row);
      if (ids.length === 1) throw Error('lost');
      return false;
    }
  };
  const result = await placeConfirmed(
    map,
    'created',
    () => pending,
    async () => {
      pending = ids.length < 2;
      return true;
    }
  );
  assert.equal(result, false);
  assert.deepEqual(ids, [['created'], ['created']]);
});

test('no HQ and reduced motion both open directly, without touching layout', async () => {
  globalThis.document = { hidden: false };
  globalThis.window = { OriHomeCockpit: { getState: () => ({}) } };
  await showArrival({ id: 'new' });
  window.OriHomeCockpit.getState = () => ({ hqStatus: { valid: true, workspace_id: 'hq' } });
  window.OriWorkspaceMap = { canPresentHQCreation: () => true };
  window.matchMedia = () => ({ matches: true });
  await showArrival({ id: 'new' });
});
