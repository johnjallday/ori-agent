import test from 'node:test';
import assert from 'node:assert/strict';
import { captureDays, desktopGroups, desktopOverview } from './desktop-workbench.js';

test('capture browser includes protected and new captures without widening cleanup', () => {
  const rows = [
    { name: 'old', capture: true, modified: '2025-02-01', group: 'Screenshots' },
    { name: 'today', capture: true, modified: '2026-02-01' },
    { name: 'kept', capture: true, kept: true, modified: '2026-02-01' },
    { name: 'image' }
  ];
  const days = [...captureDays(rows).values()];
  assert.deepEqual(
    days.flat().map(r => r.name),
    ['today', 'kept', 'old']
  );
  assert.deepEqual(desktopGroups({ rows })[0].rows, [rows[0]]);
});

test('Overview has disjoint workbench counts, never picks, previews, names or receipts', () => {
  const view = {
    status: 'Check incomplete',
    writable: false,
    preference: { minutes: 60, wait: '1 hour' },
    undo: { move_id: 'secret' },
    rows: [
      { group: 'Screenshots', preview: 'secret', name: 'secret', selection: 'secret' },
      { group: 'Temporary exports' },
      { group: 'Screenshots', kept: true },
      { group: 'Screenshots', folder: {} },
      { group: 'Folders', folder: {}, kept: true }
    ]
  };
  const summary = desktopOverview(view);
  assert.deepEqual(summary.rows, [
    ['Screenshots older than 1 hour', '1'],
    ['Temporary exports', '1'],
    ['Folders · review separately', '1'],
    ['Kept on Desktop', '2']
  ]);
  assert.match(summary.note, /Only part.*Read only.*Undo/);
  assert.doesNotMatch(JSON.stringify(summary), /secret/);
  assert.equal(desktopOverview({ ...view, status: 'Unavailable' }), null);
  assert.equal(desktopOverview({ status: 'Clear', rows: [], writable: true }).title, 'Clear');
});

test('review counts include each suggestion once and exclude kept files and folders', () => {
  const view = {
    rows: [
      { name: 'Export.pdf', group: 'Temporary exports' },
      { name: 'recent', group: '' },
      { name: 'kept', group: 'Screenshots', kept: true },
      { name: 'folder', group: 'Folders' },
      { name: 'doc', group: 'Loose documents' }
    ]
  };
  assert.deepEqual(
    desktopGroups(view).flatMap(g => g.rows.map(row => row.name)),
    ['doc', 'Export.pdf']
  );
});
