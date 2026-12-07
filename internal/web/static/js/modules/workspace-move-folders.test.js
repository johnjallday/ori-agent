import test from 'node:test';
import assert from 'node:assert/strict';
import { MoveFolders } from './workspace-move-folders.js';

const folder = path => ({
  id: path,
  kind: 'linkedFolder',
  meta: { path, destinationSelection: `listed:${path}` }
});
const root = folder('');

test('only folders from this independent listing can be chosen; restore walks listed ancestors', async () => {
  const calls = [];
  const read = async row => {
    calls.push(row.id);
    return {
      destinationSelection: 'root token',
      rows:
        row.id === ''
          ? [folder('Filed'), { kind: 'linkedFile' }]
          : row.id === 'Filed'
            ? [folder('Filed/Documents')]
            : []
    };
  };
  const b = new MoveFolders(root, read, () => {});
  await b.refresh();
  assert.equal(b.chosen, null);
  assert.equal(b.trail[0].folders.length, 1);
  await b.choose(folder('not listed'));
  assert.deepEqual(calls, ['']);
  await b.choose(b.trail[0].folders[0]);
  await b.choose(b.trail[1].folders[0]);
  await b.refresh();
  assert.deepEqual(calls, ['', 'Filed', 'Filed/Documents', '', 'Filed', 'Filed/Documents']);
  assert.equal(b.chosen.destinationSelection, 'listed:Filed/Documents');
  await b.choose(b.trail[0].row);
  assert.equal(b.chosen.destinationSelection, 'root token');
});

test('a late listing cannot replace a newer choice, including on error', async () => {
  let reject;
  const read = row =>
    row.id === 'old'
      ? new Promise((_, no) => (reject = no))
      : Promise.resolve({ rows: row.id ? [] : [folder('old'), folder('new')] });
  const b = new MoveFolders(root, read, () => {});
  await b.refresh();
  const old = b.choose(b.trail[0].folders[0]);
  await b.choose(b.trail[0].folders[1]);
  reject(new Error('unavailable'));
  await old;
  assert.equal(b.chosen.id, 'new');
  assert.equal(b.error, '');
});
