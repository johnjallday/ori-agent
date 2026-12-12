import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopGroups } from './desktop-workbench.js';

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
