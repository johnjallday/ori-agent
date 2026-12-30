import test from 'node:test';
import assert from 'node:assert/strict';
import { requestProblem } from './documents-request.js';

test('clues cannot replace top-level folders, but a later batch can have only loose files', () => {
  assert.match(requestProblem([], [], true, 0), /Nothing selected/);
  assert.match(requestProblem(['Notes'], ['Trips', 'Plans'], true, 1), /one more folder/);
  assert.match(requestProblem(['Trip.txt'], [], true, 0), /at least two folders/);
  assert.equal(requestProblem(['Trip.txt'], [], false, 0), '');
});

test('names inside folders count towards the same total and UTF-8 limits', () => {
  const roots = ['Notes', 'Photos'];
  const names = Array(94).fill('Meeting');
  assert.equal(requestProblem(roots, names, true, 2), '');
  assert.match(requestProblem(roots, [...names, 'one more'], true, 2), /96/);
  const long = Array(60).fill('é'.repeat(105));
  assert.match(requestProblem(roots, long, true, 2), /12 KiB/);
});
