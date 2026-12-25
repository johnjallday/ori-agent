import assert from 'node:assert/strict';
import test from 'node:test';
import { comparisonSet, copyChoices, copyProposal } from './assistant-downloads.js';

const file = (label, size = 120, year = 2025) => ({
  label,
  meta: { path: label, size, modified: year + '-01-01', moveSelection: 'version-of-' + label }
});

test('suggest only verified copies with conventional suffixes and always protect the keeper', () => {
  const original = file('bill.pdf');
  const renamed = file('paid.pdf', 120, 2020);
  const olderCopy = file('bill (2).pdf', 120, 2022);
  const group = copyProposal([renamed, olderCopy, original, file('bill copy.pdf')]);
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
test('equally sized downloads can have unrelated names and must start unchecked', () => {
  const group = copyProposal([file('a.pdf'), file('renamed.pdf', 120, 2023)]);
  assert.equal(group.keeper.label, 'renamed.pdf');
  assert.equal(copyChoices([group]).length, 0);
});
test('a year in parentheses alone is not a reason to suggest Trash', () => {
  const group = copyProposal([file('budget.pdf'), file('budget (2026).pdf')]);
  assert.equal(copyChoices([group]).length, 0);
});
test('group sizes before reading contents and disclose skipped files', () => {
  const choices = comparisonSet([
    file('big', 33 * 1024 ** 2),
    file('empty', 0),
    file('solo', 10),
    file('example'),
    file('other')
  ]);
  assert.deepEqual(
    choices.candidates.map(r => r.label),
    ['example', 'other']
  );
  assert.equal(choices.skipped, 2);
  assert.equal(comparisonSet(Array.from({ length: 201 }, (_, i) => file(String(i)))).skipped, 201);
  assert.equal(
    comparisonSet(Array.from({ length: 5 }, (_, i) => file(String(i), 32 * 1024 ** 2))).skipped,
    5
  );
});
