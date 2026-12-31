import test from 'node:test';
import assert from 'node:assert/strict';
import { titleFor } from './documents-chat-interview.js';

// The host accepts a plain title only. Anything else would refuse the save.
test('what the owner tells is filed under the section or the name it is about', () => {
  const sections = ['Client mixes', 'Records'];
  const names = ['Prints', 'Prints 2026', 'Lease.pdf', 'a/b #1'];
  assert.equal(titleFor('Records are for my accountant.', sections, names), 'Records');
  assert.equal(titleFor('Use Prints 2026 for this year.', sections, names), 'Prints 2026');
  assert.equal(titleFor('Lease.pdf is the signed one.', sections, names), 'Lease');
  assert.equal(titleFor('Leave a/b #1 out.', sections, names), 'a b 1');
  assert.equal(titleFor('Fridays are for admin.', sections, names), 'How I work');
  const long = 'x'.repeat(100);
  assert.equal(titleFor(`${long} is old.`, [], [long]).length, 80);
});
