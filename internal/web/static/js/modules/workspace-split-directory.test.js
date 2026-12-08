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

function nestedListing() {
  const read = async row => ({
    rows:
      {
        '': [entry('a'), entry('b')],
        a: [entry('a/sub'), entry('a/1', 'linkedFile'), entry('a/2', 'linkedFile')],
        'a/sub': [entry('a/sub/report', 'linkedFile')],
        b: [entry('b/3', 'linkedFile')]
      }[row.meta.path] || []
  });
  return new SplitDirectory(root, read, nothing);
}

test('disclosure keeps the pane location; a checked batch and Shift range stay within one actual parent', async () => {
  const p = nestedListing();
  await p.refresh();
  const [a, b] = p.page.entries;
  await p.expand(a);
  await p.expand(b);
  const [sub, one, two] = p.branches.get('a').entries;
  p.pick(one);
  p.pick(two, { range: true });
  p.pick(p.branches.get('b').entries[0], { toggle: true });
  assert.match(p.error, /one folder/);
  assert.deepEqual([...p.picked], [one, two]);
  p.pick(one, { toggle: true });
  assert.deepEqual([...p.picked], [two]);
  await p.expand(sub);
  p.collapse(b);
  assert.deepEqual([...p.picked], [two]);
  p.collapse(a);
  assert.equal(p.path, '');
  assert.equal(p.picked.size, 0);
  assert.equal(p.listed(two), false);
  assert.equal(p.branches.size, 0);
});

test('refresh restores nested disclosures using fresh listings but never transfers their selection tokens', async () => {
  const p = nestedListing();
  await p.refresh();
  await p.expand(p.page.entries[0]);
  await p.expand(p.branches.get('a').entries[0]);
  const old = p.branches.get('a/sub').entries[0];
  p.pick(old);
  await p.refresh();
  assert.equal(p.path, '');
  assert.equal(p.picked.size, 0);
  assert.equal(p.listed(old), false);
  assert.equal(p.branches.get('a/sub').entries[0].id, old.id);
  await p.open(p.branches.get('a').entries[0]);
  assert.equal(p.path, 'a/sub');
  assert.equal(p.expanded.size, 0);
});

test('a collapsed branch cannot be reopened by an earlier in-flight listing', async () => {
  let finish;
  const p = new SplitDirectory(
    root,
    row =>
      row === root
        ? { rows: [entry('a')] }
        : new Promise(ok => {
            finish = ok;
          }),
    nothing
  );
  await p.refresh();
  const a = p.page.entries[0];
  const pending = p.expand(a);
  p.collapse(a);
  finish({ rows: [entry('a/not-visible', 'linkedFile')] });
  await pending;
  assert.equal(p.branches.size, 0);
  assert.equal(p.expanded.size, 0);
});
