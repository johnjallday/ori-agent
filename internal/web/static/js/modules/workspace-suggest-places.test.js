import test from 'node:test';
import assert from 'node:assert/strict';

import { entriesOf } from './workspace-suggest-places.js';

test('the list offers beside the files, the linked folders, then Choose a folder…', () => {
  const places = [
    { dir_id: 'docs', name: 'Documents', access: 'read' },
    { dir_id: 'work', name: 'Work', access: 'write' }
  ];
  assert.deepEqual(
    entriesOf('Downloads', places, true).map(e => [e.kind, e.dirId, e.name, e.detail]),
    [
      ['here', '', 'Downloads', 'Beside these files, as today'],
      ['place', 'docs', 'Documents', 'Linked folder · read only'],
      ['place', 'work', 'Work', 'Linked folder'],
      [
        'browse',
        '',
        'Choose a folder…',
        'Opens the system folder dialog. The folder is linked read-only.'
      ]
    ]
  );
  // Without the folder dialog, and before the server answers, the list is
  // the folder the files are in.
  assert.deepEqual(
    entriesOf('Downloads › Taxes', undefined, false).map(e => e.name),
    ['Downloads › Taxes']
  );
});
