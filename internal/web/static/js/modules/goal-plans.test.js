import test from 'node:test';
import assert from 'node:assert/strict';
import { goalsFor } from './category-goals.js';

test('only production offers recording outcomes and two need no folder', () => {
  const goals = goalsFor(' MUSIC  production ');
  assert.deepEqual(
    goals.map(g => g.key),
    ['track', 'revisit', 'session', 'release', 'surprise']
  );
  assert.deepEqual(
    goals.filter(g => !g.files).map(g => g.key),
    ['session', 'release']
  );
  assert.ok(goals.every(g => g.files || g.steps.length === 3));
  const music = goalsFor('Music');
  assert.ok(music.some(g => g.title === 'Make a mixtape'));
  assert.ok(!music.some(g => g.key === 'track'));
});

test('custom interests get Ideas exercises, a local search and Surprise me', () => {
  const goals = goalsFor('Printmaking');
  assert.ok(goals.some(g => g.detail.includes('Printmaking')));
  assert.deepEqual(
    goals.filter(g => g.files).map(g => g.key),
    ['find', 'surprise']
  );
  assert.ok(goals.every(g => g.files || g.steps.every(Boolean)));
});
