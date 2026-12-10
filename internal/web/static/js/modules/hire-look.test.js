import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyRosterWords,
  hireLookFolders,
  hireLookSentence,
  lookAroundFolders,
  lookAroundPending,
  showHireLookSentence
} from './hire-look.js';

const one = { hire_look: [{ id: 'a', name: 'Ori Music Demo' }] };
const two = {
  hire_look: [
    { id: 'a', name: 'Ori Music Demo' },
    { id: 'b', name: 'Stems' }
  ]
};

test('the empty state adds a supporting line only for a linked folder', () => {
  assert.deepEqual(emptyRosterWords(one), {
    heading: 'Ori Music Demo is linked.',
    line: 'Hire a manager to look around it.'
  });
  assert.deepEqual(emptyRosterWords(two), {
    heading: '2 folders are linked.',
    line: 'Hire a manager to look around them.'
  });
  for (const workspace of [{}, null, { hire_look: [] }, { look_around: one.hire_look }])
    assert.deepEqual(emptyRosterWords(workspace), {
      heading: 'No one works here yet.',
      line: ''
    });
});

// PRD 8: the dialog's one sentence, only where a look will start.
test('the hire dialog says what the manager does first, only where a look starts', () => {
  assert.equal(
    hireLookSentence(one),
    'The manager looks around Ori Music Demo first and suggests what to set up. It reads names only. Nothing is opened, moved or installed.'
  );
  assert.equal(
    hireLookSentence(two),
    'The manager looks around 2 linked folders first, one at a time, and suggests what to set up. It reads names only. Nothing is opened, moved or installed.'
  );
  assert.equal(hireLookSentence({}), '');
  assert.equal(hireLookSentence({ look_around: one.hire_look }), '');
});

test('the sentence shows in its own paragraph and says whether the hire asks', () => {
  const element = { textContent: 'stale', hidden: false };
  assert.equal(showHireLookSentence(element, one), true);
  assert.equal(element.hidden, false);
  assert.match(element.textContent, /^The manager looks around Ori Music Demo first/);
  assert.equal(showHireLookSentence(element, null), false);
  assert.equal(element.hidden, true);
  assert.equal(element.textContent, '');
  // No paragraph to say it in: the hire does not ask.
  assert.equal(showHireLookSentence(null, one), false);
});

test('Look around skips folders whose look already started', () => {
  const workspace = {
    look_around: [
      { id: 'a', name: 'Ori Music Demo' },
      { id: 'b', name: 'Stems' },
      { id: 'c', name: 'Mixes' }
    ]
  };
  assert.deepEqual(
    lookAroundPending(workspace, [{ link: 'a', state: 'looking' }]).map(f => f.id),
    ['b', 'c']
  );
  assert.deepEqual(lookAroundPending({ hire_look: workspace.look_around }, []), []);
});

test('only well-formed folders from the server count', () => {
  assert.deepEqual(
    hireLookFolders({ hire_look: [null, { id: '' }, { id: 'x' }, { id: 'y', name: 'Y' }] }),
    [{ id: 'y', name: 'Y' }]
  );
  assert.deepEqual(lookAroundFolders({ look_around: [{ id: 'z', name: 'Z' }] }), [
    { id: 'z', name: 'Z' }
  ]);
  assert.deepEqual(lookAroundFolders(one), []);
});
