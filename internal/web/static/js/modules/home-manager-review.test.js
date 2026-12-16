import test from 'node:test';
import assert from 'node:assert/strict';
import { timedSteps, fieldChanges } from './home-manager-review.js';

test('time boxes always add up to the time the owner chose', () => {
  const steps = ['Settle in', 'Focus', 'Note what changed'];
  for (let minutes = 1; minutes <= 480; minutes++) {
    const plan = timedSteps(minutes, steps);
    assert.equal(
      plan.reduce((t, s) => t + s.minutes, 0),
      minutes
    );
    assert.ok(plan.every(s => s.minutes > 0));
    assert.deepEqual(
      plan.map(s => s.line),
      minutes < 3 ? [steps[1]] : steps
    );
  }
  assert.deepEqual(
    timedSteps(30, steps).map(s => s.minutes),
    [5, 20, 5]
  );
  for (const invalid of [0, -1, 481, 0.5, NaN]) assert.deepEqual(timedSteps(invalid, steps), []);
});

test('only explicit edits become field patches, preserving clear and priority zero', () => {
  const unknown = { status: 'unknown', stage: 'unknown' };
  const values = { active: false, stage: '', priority: '', next: '' };
  for (const status of ['unknown', 'archived', 'on_hold', 'complete', 'planning']) {
    assert.deepEqual(fieldChanges({ ...unknown, status }, values), {});
  }
  assert.deepEqual(fieldChanges(unknown, { ...values, active: true, priority: '0' }), {
    status: 'active',
    priority: 0
  });
  const active = { status: 'active', stage: 'editing', priority: 0, next_action: 'Revise' };
  assert.deepEqual(fieldChanges(active, values), {
    status: 'on_hold',
    stage: '',
    clear_priority: true,
    next_action: ''
  });
  assert.deepEqual(
    fieldChanges(active, {
      ...values,
      active: true,
      stage: 'editing',
      next: ' Revise ',
      priority: '0'
    }),
    {}
  );
});
