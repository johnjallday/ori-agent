import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewBaseManagers } from './base-manager-review.js';

const rows = () => [
  { idea: { name: 'Garden' } },
  { idea: { name: 'Music Production' }, plan: { name: 'Music Production' } }
];
const active = () => true;
const model = { provider: 'local', model: 'demo' };
const hire = { choice: { mode: 'create', name: 'Kim', ...model } };
const assign = { choice: { mode: 'assign', name: 'Alex' }, revision: 'current' };
const latest = async () => ({ models: [model], saved: [{ name: 'Alex', revision: 'current' }] });
test('cancelling the last manager keeps the whole batch unconfirmed', async () => {
  const batch = rows();
  const ok = await reviewBaseManagers(
    batch,
    active,
    'Create both',
    async ({ base, onConfirm }) => {
      if (base.action === 'Next manager') onConfirm(hire);
    },
    latest
  );
  assert.equal(ok, false);
  assert.ok(batch.every(r => !r.manager));
});
test('only a fully reviewed batch carries the exact saved revision and new model', async () => {
  const batch = rows();
  const ok = await reviewBaseManagers(
    batch,
    active,
    'Download & set up my map',
    async ({ base, onConfirm }) => {
      if (base.action === 'Next manager') {
        assert.equal(base.proposal.name, 'Garden Manager');
        onConfirm(hire);
      } else {
        assert.equal(base.action, 'Download & set up my map');
        assert.equal(base.proposal.role, 'Music Portfolio Manager');
        assert.deepEqual(base.reserved, ['Kim']);
        onConfirm(assign);
      }
    },
    latest
  );
  assert.equal(ok, true);
  assert.deepEqual(
    batch.map(r => r.manager),
    [hire.choice, { ...assign.choice, revision: 'current' }]
  );
});
test('recheck saved agents and the active owner before dispatch', async () => {
  const batch = rows();
  let same = true;
  const choose = async ({ onConfirm }) => onConfirm(assign);
  await assert.rejects(
    reviewBaseManagers(batch, active, 'Create both', choose, async () => ({ saved: [] })),
    /changed/
  );
  assert.equal(
    await reviewBaseManagers(
      batch,
      () => same,
      'Create both',
      choose,
      async () => {
        same = false;
        return latest();
      }
    ),
    false
  );
  assert.ok(batch.every(r => !r.manager));
});
test('folder-only and existing destination reviews do not ask for an agent', async () => {
  assert.equal(
    await reviewBaseManagers(
      [],
      active,
      undefined,
      () => assert.fail(),
      () => assert.fail()
    ),
    true
  );
});
