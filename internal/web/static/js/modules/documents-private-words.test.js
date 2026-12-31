import test from 'node:test';
import assert from 'node:assert/strict';
import { checkWords, typedWords } from './documents-private-words.js';

function check(words) {
  const seen = { saves: 0, buttons: [], text: '' };
  const status = {
    set textContent(value) {
      seen.text = value;
      seen.buttons = [];
    },
    ownerDocument: {
      createElement: () => ({ append: (...buttons) => (seen.buttons = buttons) })
    },
    append() {}
  };
  checkWords(words, {
    manager: 'Arthur',
    status,
    button: (label, fn) => ({ label, fn }),
    save: () => seen.saves++
  });
  return seen;
}

test('only what the owner typed is checked, and only if it is being saved', () => {
  const row = (fields, text = 'Use Prints.') => ({ checked: true, text, body: text, ...fields });
  assert.deepEqual(typedWords([row(), row({ kind: 'guess' })]), []);
  assert.deepEqual(typedWords([row({ typed: true, checked: false })]), []);
  assert.deepEqual(typedWords([row({ typed: true }), row({ body: 'Use  Exports. ' })]), [
    'Use Prints.',
    'Use  Exports.'
  ]);
});

test('words that may be private wait for the owner before anything is saved', () => {
  const asked = check(['Use Statements, I paid $43.00 from that account.']);
  assert.equal(asked.saves, 0);
  assert.match(asked.text, /private records\? Nothing saved yet\. Arthur’s model reads the guide/);
  assert.deepEqual(
    asked.buttons.map(b => b.label),
    ['Not private, save it', 'Go back']
  );
  const [fine, back] = asked.buttons;
  back.fn();
  assert.deepEqual([asked.saves, asked.text], [0, '']);
  // Going back settles nothing. Saying it is fine does, for that wording.
  assert.equal(check(['Use Statements, I paid $43.00 from that account.']).saves, 0);
  fine.fn();
  assert.equal(asked.saves, 1);
  assert.equal(check(['Use Statements, I paid $43.00 from that account.']).saves, 1);
  assert.equal(check(['Use Statements, I paid $44.00 from that account.']).saves, 0);
});

test('taps and suggestions save at once', () => {
  assert.equal(check([]).saves, 1);
});
