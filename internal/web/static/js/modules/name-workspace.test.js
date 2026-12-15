// The New Workspace dialog keeps a typed name for the page visit
// (workspace-first-run-polish 3.0).
//   node --test internal/web/static/js/modules/name-workspace.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { designStarters, suggestedDesignGoal } from './workspace-app-starters.js';

globalThis.window ??= {};
globalThis.document ??= { getElementById: () => null };

const { nameOnReopen } = await import('./name-workspace.js');

test('design suggestions reuse the chooser only for recognizable workspace names', () => {
  for (const { label, goal } of designStarters) assert.equal(suggestedDesignGoal(label), goal);
  assert.equal(
    suggestedDesignGoal('  Personal FINANCE  '),
    'I want to manage my personal finances.'
  );
  assert.equal(suggestedDesignGoal('Music-production'), suggestedDesignGoal('Music projects'));
  assert.equal(suggestedDesignGoal('Borrowed books'), suggestedDesignGoal('Library loans'));
  for (const name of [
    '',
    'My workspace',
    'Projects',
    'Jess’s finances',
    'Finance 1234',
    '<Music projects>'
  ])
    assert.equal(suggestedDesignGoal(name), '', name);
});

test('closing and opening the dialog again keeps the typed name', () => {
  assert.equal(nameOnReopen('Music Production', false), 'Music Production');
  // Characters that need escaping are a value, kept exactly.
  assert.equal(nameOnReopen('Tom & "Jerry\'s" <Mix>', false), 'Tom & "Jerry\'s" <Mix>');
  assert.equal(nameOnReopen(undefined, false), '');
});

test('nothing is kept once a workspace was created', () => {
  assert.equal(nameOnReopen('Music Production', true), '');
});

test('the dialog keeps only the name: picked files and a folder are cleared on every open', () => {
  const source = readFileSync(new URL('./name-workspace.js', import.meta.url), 'utf8');
  const show = source.slice(source.indexOf("'show.bs.modal'"), source.indexOf("'shown.bs.modal'"));
  // The name is decided before `finished` is reset for the new visit.
  assert.ok(
    show.indexOf('nameOnReopen(name.value, finished)') < show.indexOf('finished = false'),
    'the name is read before the open resets finished'
  );
  assert.match(show, /material\.reset\(\)/);
  assert.doesNotMatch(show, /name\.value = status\.textContent = ''/);
  assert.match(source, /'hidden\.bs\.modal', \(\) => material\.reset\(\)/);
});
