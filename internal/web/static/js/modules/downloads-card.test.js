import test from 'node:test';
import assert from 'node:assert/strict';
import { findAgain, renewSelection, sinceThen } from './downloads-card.js';
import { openDownloadsRole, roleFill } from './downloads-hire.js';

const file = (path, key, extra = {}) => ({
  label: path,
  meta: {
    path,
    asks: true,
    size: 10,
    modified: 't1',
    chatVersion: `${key}-v1`,
    ticket: { key },
    ...extra
  }
});

test('a card finds the very file again and says what became of it', () => {
  const asked = file('Invoice.pdf', 'a');
  const say = rows => sinceThen(findAgain(asked, rows), 'Invoice.pdf');
  const still = file('Invoice.pdf', 'a', { selection: 'fresh' });
  assert.equal(findAgain(asked, [still]).row, still);
  assert.equal(say([still]), '');
  // Opening it in Preview moves its version without changing the document.
  assert.equal(say([file('Invoice.pdf', 'a', { chatVersion: 'a-v2' })]), '');
  assert.match(say([file('Invoice.pdf', 'a', { size: 11 })]), /changed/);
  assert.match(say([]), /no longer in Downloads/);
  // Renamed inside Downloads, with another file under the old name.
  const renamed = file('Paid.pdf', 'a');
  const impostor = file('Invoice.pdf', 'b');
  assert.equal(findAgain(asked, [impostor, renamed]).row, renamed);
  assert.match(say([impostor, renamed]), /was “Invoice.pdf” before/);
  assert.match(say([impostor]), /Another file took this name/);
  // Kept in another tab: it is still there, and no longer asks.
  const kept = file('Invoice.pdf', 'a', { asks: false, ticket: undefined });
  assert.equal(findAgain(asked, [kept]).row, undefined);
  assert.match(say([kept]), /already reviewed/);
});

test('a partial listing never says that a file is gone', () => {
  const asked = file('Invoice.pdf', 'a');
  const found = findAgain(asked, [file('Other.pdf', 'b')], true);
  assert.equal(found.row, asked); // its own actions check the file again
  assert.match(sinceThen(found, 'Invoice.pdf'), /more files than Ori lists/);
  // What a partial listing does show is still believed.
  const kept = file('Invoice.pdf', 'a', { asks: false, ticket: undefined });
  assert.equal(findAgain(asked, [kept], true).decided, true);
});

test('a fresh listing keeps only ticks for the exact versions that were ticked', () => {
  const ticked = [file('A', 'a'), file('B', 'b'), file('C', 'c')];
  const a = file('A', 'a', { moveSelection: 'renewed' });
  const rows = [
    a,
    file('B', 'b', { chatVersion: 'b-v2' }),
    file('C', 'other'),
    { kind: 'status', label: 'Partial listing' }
  ];
  assert.deepEqual([...renewSelection(new Set(ticked), rows)], [a]);
});

test('hiring for Downloads never asks for a look and leaves filled roles alone', () => {
  const body = roleFill({
    workspace_id: 'w',
    review: 'manager',
    name: 'Finn',
    character: 'operations-keeper',
    provider: '',
    model: ''
  });
  assert.deepEqual(body, {
    mode: 'create',
    name: 'Finn',
    appearance: { mode: 'character', character: { catalog_id: 'operations-keeper' } }
  });
  assert.equal('look' in body, false);
  const role = { role_id: 'manager', primary: true, state: 'empty' };
  assert.equal(openDownloadsRole({ roles: [{ role_id: 'x' }, role] }), role);
  assert.equal(openDownloadsRole({ roles: [{ ...role, state: 'filled' }] }), null);
  const gone = { ...role, state: 'filled', needs_clear: true };
  assert.equal(openDownloadsRole({ roles: [gone] }), gone);
  assert.equal(openDownloadsRole({ roles: [{ ...role, read_only: true }] }), null);
  assert.equal(openDownloadsRole(undefined), null);
});
