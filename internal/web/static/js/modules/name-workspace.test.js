// The New Workspace dialog keeps a typed name for the page visit
// (workspace-first-run-polish 3.0).
//   node --test internal/web/static/js/modules/name-workspace.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.window ??= {};
globalThis.document ??= { getElementById: () => null };

const { nameOnReopen } = await import('./name-workspace.js');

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
