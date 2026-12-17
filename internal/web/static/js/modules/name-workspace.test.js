// The New Workspace dialog keeps a typed name for the page visit
// (workspace-first-run-polish 3.0).
//   node --test internal/web/static/js/modules/name-workspace.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { designStarters, suggestedDesignGoal } from './workspace-app-starters.js';

globalThis.window ??= {};
globalThis.document ??= { getElementById: () => null };

const { nameOnReopen, settleTypedFolder } = await import('./name-workspace.js');

// The material draft as the Create handler sees it, with a path typed into the
// folder field and "Use this path" never pressed.
function typedMaterial(outcome) {
  const material = {
    typedPath: '~/Desktop/Ori Music Demo',
    folder: null,
    accepted: 0,
    async useTypedPath() {
      material.accepted++;
      if (outcome !== 'refused') {
        material.folder = { name: 'Ori Music Demo', token: 'tok' };
        material.typedPath = '';
      }
      return outcome;
    }
  };
  return material;
}

test('Create accepts a typed folder path instead of creating without it', async () => {
  const material = typedMaterial('linked');
  assert.equal(await settleTypedFolder(material, false), null);
  assert.equal(material.accepted, 1);
  assert.deepEqual(material.folder, { name: 'Ori Music Demo', token: 'tok' });
});

test('with nothing typed there is nothing to accept and the create goes on', async () => {
  const material = typedMaterial('linked');
  material.typedPath = '';
  assert.equal(await settleTypedFolder(material, false), null);
  assert.equal(await settleTypedFolder(material, true), null);
  assert.equal(material.accepted, 0);
});

test('a refused path stops the create and leaves the reason to the field', async () => {
  for (const withManager of [false, true]) {
    const material = typedMaterial('refused');
    assert.equal(await settleTypedFolder(material, withManager), '');
    assert.equal(material.folder, null);
  }
});

test('Create with manager links the typed folder, then stops and says why', async () => {
  for (const outcome of ['linked', 'warned']) {
    const material = typedMaterial(outcome);
    const stop = await settleTypedFolder(material, true);
    assert.match(stop, /^Ori Music Demo is linked and nothing was created yet\./);
    assert.match(stop, /starts without a manager\./);
    assert.match(stop, /Choose Create, or remove the folder to create with a manager\.$/);
    assert.deepEqual(material.folder, { name: 'Ori Music Demo', token: 'tok' });
  }
});

test('a folder that came back with a warning waits for a second press', async () => {
  const material = typedMaterial('warned');
  assert.equal(
    await settleTypedFolder(material, false),
    'Nothing was created yet. Check the folder, then choose Create.'
  );
  assert.deepEqual(material.folder, { name: 'Ori Music Demo', token: 'tok' });
});

test('the create handler settles a typed folder before it reviews anything', () => {
  const source = readFileSync(new URL('./name-workspace.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf("form.addEventListener('submit'"));
  assert.match(
    handler,
    /if \(material\.typedPath\) \{[\s\S]*settleTypedFolder\(material, designing\)[\s\S]*busy = true;[\s\S]*reviewName\(/
  );
  // A stop reports its sentence and creates nothing.
  assert.match(handler, /if \(stop !== null\) \{\s*status\.textContent = stop;[\s\S]*?return;/);
});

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
  assert.match(show, /nameOnReopen\(typedName, finished\)[\s\S]*finished = false/);
  assert.match(show, /material\.reset\(\)/);
  assert.doesNotMatch(show, /name\.value = status\.textContent = ''/);
  assert.match(source, /'hidden\.bs\.modal', \(\) => material\.reset\(\)/);
});
