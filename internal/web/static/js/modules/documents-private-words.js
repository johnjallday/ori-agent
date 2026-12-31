import { oneLine } from './documents-questions.js';
import { mayBePrivate } from './workspace-app-conversation.js';

const cleared = new Set(); // wording the owner said is not private, this visit

// What the owner typed themselves, in rows about to be saved. Their taps and
// the manager's own suggestions are the manager's words.
export const typedWords = rows =>
  rows
    .filter(row => row.checked && (row.typed || oneLine(row.body) !== oneLine(row.text)))
    .map(row => oneLine(row.body));

// A saved guide goes to the manager's model with every chat here. So words the
// owner typed get the check their messages get, before anything is saved.
// `save` runs once they are clear. `status` asks when only the owner can tell.
export function checkWords(words, { manager, status, button, save, back }) {
  const unsure = words.map(oneLine).filter(text => !cleared.has(text) && mayBePrivate(text));
  if (!unsure.length) return save();
  status.textContent = `Is anything you wrote about private records? Nothing saved yet. ${manager}’s model reads the guide in every chat here. `;
  const fine = button('Not private, save it', () => {
    for (const text of unsure) cleared.add(text);
    status.textContent = '';
    return save();
  });
  const choices = status.ownerDocument.createElement('span');
  choices.className = 'documents-words-check';
  choices.append(
    fine,
    button('Go back', () => {
      status.textContent = '';
      back?.();
    })
  );
  status.append(choices);
  fine.focus?.();
}
