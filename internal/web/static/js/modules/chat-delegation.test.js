import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLabels } from './chat-delegation.js';

test('map keeps attention and progress ahead of an earlier result', () => {
  const rows = ['Finished', 'Running', 'Needs input', 'Scheduled'].map(status => ({
    workspace: 'a',
    status
  }));
  assert.equal(mapLabels(rows).a, 'Needs input');
  assert.equal(mapLabels(rows.slice(0, 2)).a, 'Running');
  assert.equal(mapLabels([{ workspace: 'b', status: 'Failed' }, ...rows]).b, 'Failed');
  assert.equal(mapLabels([]).a, undefined);
});
