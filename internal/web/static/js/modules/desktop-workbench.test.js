import test from 'node:test';
import assert from 'node:assert/strict';
import { captureDays, desktopGroups, desktopOverview } from './desktop-workbench.js';

test('capture browser includes protected and new captures without widening cleanup', () => {
  const rows = [
    { name: 'old', capture: true, modified: '2025-02-01', group: 'Screenshots', suggest: true },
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

test('Overview never calls a Desktop sorted when a choice could not be verified', () => {
  const clear = { status: 'Clear', writable: true, rows: [] };
  assert.match(desktopOverview({ ...clear, preference: {} }).note, /Nothing needs sorting/);
  for (const preference of [{ unavailable: true }, { style_unavailable: true }])
    assert.match(desktopOverview({ ...clear, preference }).note, /not checked/);
});

test('Overview has disjoint workbench counts, never picks, previews, names or receipts', () => {
  const view = {
    status: 'Check incomplete',
    writable: false,
    preference: { minutes: 60, wait: '1 hour' },
    undo: { move_id: 'secret' },
    rows: [
      {
        group: 'Screenshots',
        suggest: true,
        preview: 'secret',
        name: 'secret',
        selection: 'secret',
        reason: 'secret'
      },
      { group: 'Untouched for two weeks', suggest: true },
      { group: 'Untouched for two weeks', suggest: true, folder: {} },
      { group: '', kept: true },
      { group: 'Folders', folder: {} },
      { group: 'Folders', folder: {}, kept: true }
    ]
  };
  const summary = desktopOverview(view);
  assert.deepEqual(summary.rows, [
    ['Screenshots older than 1 hour', '1'],
    ['Untouched for two weeks', '2'],
    ['Folders · review separately', '1'],
    ['Kept on Desktop', '2']
  ]);
  assert.match(summary.note, /Only part.*Read only.*Undo/);
  assert.doesNotMatch(JSON.stringify(summary), /secret/);
  assert.equal(desktopOverview({ ...view, status: 'Unavailable' }), null);
  assert.equal(desktopOverview({ status: 'Clear', rows: [], writable: true }).title, 'Clear');
});

test('only what the server suggests is reviewed, folders included, in a fixed order', () => {
  const view = {
    rows: [
      { name: 'New Folder', group: 'Empty folders', suggest: true, folder: { empty: true } },
      { name: 'clip.mov', group: 'Everything else', suggest: true },
      { name: 'site', group: 'Everything else', suggest: true, folder: {} },
      { name: 'recent', group: '' },
      { name: 'export-plan.pdf', group: '' },
      { name: 'folder', group: 'Folders', folder: {} },
      { name: 'shot', group: 'Screenshots', suggest: true, capture: true }
    ]
  };
  assert.deepEqual(
    desktopGroups(view).map(g => [g.group, g.rows.map(row => row.name)]),
    [
      ['Screenshots', ['shot']],
      ['Everything else', ['clip.mov', 'site']],
      ['Empty folders', ['New Folder']]
    ]
  );
});
