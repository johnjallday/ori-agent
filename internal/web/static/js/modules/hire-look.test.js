import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_ROSTER_HEADING,
  EMPTY_ROSTER_LINE,
  emptyRosterWords,
  hireLookFolders,
  hireLookSentence,
  lookAroundFolders,
  lookAroundNextAction,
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

// PRD 1 to 3: the empty state names the folder a hire would look around, or
// is today's, word for word.
test('the empty state names one folder, counts several, or is today', () => {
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
      line: 'Hire someone for this workspace.'
    });
  assert.equal(EMPTY_ROSTER_HEADING, 'No one works here yet.');
  assert.equal(EMPTY_ROSTER_LINE, 'Hire someone for this workspace.');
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

// PRD 19 to 21: Look around is offered for the server's folders until their
// look has started; the bar offers the oldest and counts the rest.
test('Look around offers the oldest unlooked folder and counts the rest', () => {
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
  const offer = lookAroundNextAction(workspace, [], 'ws-1', 'Studio Manager');
  assert.equal(offer.kind, 'look_around');
  assert.equal(offer.title, 'Ori Music Demo hasn’t been looked at.');
  assert.equal(
    offer.description,
    'Studio Manager can look around it and suggest what to set up. It reads names only. 2 more folders haven’t been looked at.'
  );
  assert.deepEqual(offer.action, {
    owner: 'linked_look',
    kind: 'look_around',
    id: 'a',
    key: 'linked-look:look-around:ws-1:a',
    label: 'Look around'
  });
  const last = lookAroundNextAction(workspace, [{ link: 'a' }, { link: 'b' }], 'ws-1', 'M');
  assert.equal(
    last.description,
    'M can look around it and suggest what to set up. It reads names only.'
  );
  assert.equal(
    lookAroundNextAction(workspace, [{ link: 'b' }, { link: 'c' }], 'ws-1', 'M').description,
    'M can look around it and suggest what to set up. It reads names only.'
  );
  assert.match(
    lookAroundNextAction({ look_around: workspace.look_around.slice(0, 2) }, [], 'w', 'M')
      .description,
    /1 more folder hasn’t been looked at\.$/
  );
  // No lead: the server sends hire_look instead, and nothing is offered.
  assert.equal(lookAroundNextAction({ hire_look: workspace.look_around }, [], 'w', 'M'), null);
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
