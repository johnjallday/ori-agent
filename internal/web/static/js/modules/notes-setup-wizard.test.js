import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { notebookLayout } from './notes-setup-wizard.js';

// Compare both sides of the spread with the creator's actual folders and the
// ownership promises in their READMEs (not a second hand-written folder list).
test('the setup spread matches the creator, including which folders Ori maintains', () => {
  const go = file =>
    readFileSync(new URL(`../../../../secondbrain/${file}.go`, import.meta.url), 'utf8');
  const creator = go('creator');
  const constants = go('writer');
  const constant = key => constants.match(new RegExp(`\\b${key}\\s*=\\s*"([^"]+)"`))[1];
  const layout = creator.split('var createdLayout = ')[1].split('\n}')[0];
  const owned = [constant('FactsNoteRel')],
    personal = ['Anything else'];
  for (const line of layout.split('\n').slice(1)) {
    const [, literal, identifier, readme] = line.trim().match(/^\{(?:"([^"]+)"|(\w+)), "(.+)"\},$/);
    assert.match(readme, /Ori (?:writes|does not write) here/);
    (readme.includes('Ori writes here') ? owned : personal).push(
      `${literal || constant(identifier)}/`
    );
  }
  for (const [heading, expected] of [
    ['I write here', owned],
    ['Yours. I never write here', personal]
  ]) {
    assert.deepEqual(notebookLayout[heading].map(([name]) => name).sort(), expected.sort());
  }
});
