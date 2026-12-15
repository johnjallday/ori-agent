import test from 'node:test';
import assert from 'node:assert/strict';
import { deskSections } from './desktop-board.js';

test('only live identities enter a group and a visit is not inferred from current files', () => {
  const view = {
    work: [
      { id: 'a', missing: ['note'] },
      { id: 'b', finished: true }
    ],
    rows: [
      { name: 'note', modified: '2026-02-01' },
      { name: 'draft', work_id: 'a' },
      { name: 'pinned', kept: true },
      { name: 'folder', folder: {} }
    ]
  };
  const desk = deskSections(view);
  assert.equal(desk.changed, 0);
  assert.deepEqual(
    desk.active[0].rows.map(r => r.name),
    ['draft']
  );
  assert.equal(desk.finished.length, 1);
  assert.deepEqual(
    desk.loose.map(r => r.name),
    ['note']
  );
  assert.equal(desk.kept.length, 1);
  assert.equal(deskSections({ ...view, last_visit: '2026-01-01' }).changed, 1);
});
