import test from 'node:test';
import assert from 'node:assert/strict';
import { activities, recapLines, privateRoute } from './first-activity.js';

test('seven starting points offer handoffs, not an implicit import or a specialist', () => {
  assert.deepEqual(
    activities.map(([, name]) => name),
    [
      'Organize my day',
      'Organize my files',
      'Manage my finances',
      'Organize my thoughts',
      'Stay on top of email',
      'Manage my projects',
      'Something else'
    ]
  );
  assert.doesNotMatch(JSON.stringify(activities), /music|reaper|songs/i);
  assert.equal(privateRoute('HQ 1', 'chosen'), '/workspace-app#HQ%201::chosen:first');
});
test('recap reports verified changes and never infers scheduled work or exposes answers', () => {
  assert.deepEqual(recapLines({ state: {} }), []);
  const state = { id: 'stale' },
    info = { status: 'partial', saved_rows: ['secret'] };
  const pa = {
    state: 'active',
    display_name: 'Sam',
    daily_brief: { schedule_enabled: false, next_generation_at: '2098-01-01' }
  };
  const lines = recapLines({ pa, state, info, access: 'missing' }).join(' ');
  assert.doesNotMatch(lines, /secret|check-in|saved|unlocked/);
  assert.match(lines, /unavailable/);
  info.status = 'completed';
  pa.daily_brief.schedule_enabled = true;
  const ready = recapLines({ pa, state, info, access: 'locked' }).join(' ');
  assert.match(ready, /1 saved/);
  assert.match(ready, /Next check-in/);
  assert.doesNotMatch(ready, /secret/);
});
