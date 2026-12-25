import assert from 'node:assert/strict';
import test from 'node:test';
import { copyGroups, copyChoices } from './assistant-downloads.js';

const file = (label, size = 120, year = 2025) => ({
  label,
  meta: { path: label, size, modified: year + '-01-01', moveSelection: 'version-of-' + label }
});

test('keep the manager’s proposed selection editable and always protect the chosen keeper', () => {
  const original = file('bill.pdf');
  const renamed = file('paid.pdf', 120, 2020);
  const olderCopy = file('bill (2).pdf', 120, 2022);
  const [group] = copyGroups(
    [renamed, olderCopy, original, file('bill copy.pdf')],
    [{ rows: [2, 0, 1, 3], selected: [1, 3] }]
  );
  assert.equal(group.keeper, original);
  assert.deepEqual(
    [...group.selected].map(r => r.label),
    ['bill (2).pdf', 'bill copy.pdf']
  );
  assert.equal(copyChoices([group])[0].copy_of.selection, original.meta.moveSelection);
  group.keeper = olderCopy;
  assert.deepEqual(
    copyChoices([group]).map(x => x.path),
    ['bill copy.pdf']
  );
  group.selected.clear();
  assert.deepEqual(copyChoices([group]), []);
});
test('unselected files stay unchecked even with conventional names', () => {
  const [group] = copyGroups([file('a.pdf'), file('a (1).pdf')], [{ rows: [0, 1], selected: [] }]);
  assert.deepEqual(copyChoices([group]), []);
});
