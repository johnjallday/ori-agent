import assert from 'node:assert/strict';
import test from 'node:test';
import { workspaceIdeas, namedInterest } from './workspace-discovery.js';

test('suggest one broad workspace per interest, favoring local evidence', () => {
  const hints = [
    { interest: 'audio', evidence: 'I found 2 REAPER projects.' },
    { interest: 'code', evidence: 'I found 6 software projects.' }
  ];
  const rows = [
    { suggested: true, interest: 'audio', why: 'Another project', label: 'Album' },
    { suggested: true, interest: 'learning', why: 'Course folders', label: 'Biology' },
    { suggested: true, interest: 'travel', why: 'A trip', problem: 'unavailable' },
    { suggested: true, interest: '__proto__', why: 'Untrusted' },
    { interest: 'finance', why: 'Missing suggestion' }
  ];
  assert.deepEqual(workspaceIdeas(hints, rows), [
    { id: 'audio', name: 'Music Production', evidence: 'I found 2 REAPER projects.' },
    { id: 'code', name: 'Software Development', evidence: 'I found 6 software projects.' },
    { id: 'learning', name: 'Learning', evidence: 'Assistant suggestion · Course folders' }
  ]);
  assert.deepEqual(workspaceIdeas(), []);
});

test('manual interests collapse known names and reject blank or overlong choices', () => {
  assert.deepEqual(namedInterest(' music   production '), {
    id: 'audio',
    name: 'Music Production'
  });
  assert.deepEqual(namedInterest(' My Garden '), { name: 'My Garden' });
  assert.equal(namedInterest('  '), null);
  assert.equal(namedInterest('x'.repeat(61)), null);
});
