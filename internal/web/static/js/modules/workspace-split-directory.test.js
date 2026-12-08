import test from 'node:test';
import assert from 'node:assert/strict';
import { SplitDirectory } from './workspace-split-directory.js';

const entry = (path, kind = 'linkedFolder') => ({
  id: path,
  kind,
  meta: { path, destinationSelection: `dest:${path}`, moveSelection: `move:${path}` }
});
const root = entry('', 'linked');
const nothing = () => {};

test('two directories have independent paths, listings and picks; only actual listed destinations can open', async () => {
  const calls = [];
  const read = async row => {
    calls.push(row.id);
    return {
      destinationSelection: 'signed root',
      rows:
        row.id === ''
          ? [entry('Filed'), entry('sample', 'linkedFile')]
          : [entry('Filed/report', 'linkedFile')]
    };
  };
  const a = new SplitDirectory(root, read, nothing),
    b = new SplitDirectory(root, read, nothing);
  await a.refresh();
  await b.refresh();
  a.pick(a.page.entries[1]);
  assert.equal(b.page.folder.destinationSelection, 'signed root');
  await b.open(entry('unlisted'));
  await b.open(b.page.entries[0]);
  await b.refresh();
  assert.deepEqual(calls, ['', '', 'Filed', '', 'Filed']);
  assert.equal(b.page.folder.destinationSelection, 'dest:Filed');
  assert.equal(b.page.entries[0].kind, 'linkedFile');
  assert.equal(a.page.folder.id, '');
  assert.deepEqual(
    [...a.picked].map(r => r.id),
    ['sample']
  );
  assert.equal(b.picked.size, 0);
});

test('a late listing cannot replace a newer navigation, including on error', async () => {
  let reject;
  const read = row =>
    row.id === 'old'
      ? new Promise((_, no) => (reject = no))
      : Promise.resolve({ rows: row.id ? [] : [entry('old'), entry('new')] });
  const b = new SplitDirectory(root, read, nothing);
  await b.refresh();
  const old = b.open(b.page.entries[0]);
  await b.refresh('new');
  reject(new Error('unavailable'));
  await old;
  assert.equal(b.page.folder.id, 'new');
  assert.equal(b.error, '');
});

test('selection shortcut carries original tokens without upgrading or silently shrinking a batch', async () => {
  const b = new SplitDirectory(root, async () => ({ rows: [entry('one', 'linkedFile')] }), nothing);
  const seed = { meta: { path: 'one', moveSelection: 'original' } };
  await b.refresh('', [seed]);
  assert.equal([...b.picked][0].meta.moveSelection, 'original');
  await b.refresh('', [seed, entry('missing')]);
  assert.equal(b.picked.size, 0);
  assert.match(b.error, /selection changed/i);
});
