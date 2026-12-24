// How a save is the person's: they made it, saved it or liked it. Every save says
// so in words, and these filters narrow Saved to one of the three. The choice is
// not remembered, and nothing but this page reads a mark.

import { button } from './saved-links-parts.js';

const NAMES = { made: 'You made', saved: 'You saved', liked: 'You liked' };

/** A save's mark in words, with the day of a like, as this browser has it. */
export function markName({ mark, liked_at: likedAt }, locale) {
  const name = NAMES[mark] || NAMES.saved;
  const day = mark === 'liked' && likedAt ? new Date(likedAt) : null;
  return day ? `${name} · ${day.toLocaleDateString(locale, { dateStyle: 'medium' })}` : name;
}

const FILTERS = [
  ['', 'All'],
  ['made', 'Made'],
  ['saved', 'Saved'],
  ['liked', 'Liked']
];

/** How many saves each filter would show. */
export function countMarks(items) {
  const count = { '': items.length, made: 0, saved: 0, liked: 0 };
  for (const { mark } of items) if (mark in count) count[mark]++;
  return count;
}

/**
 * The row of filters, for a shelf to narrow by. It shows once something in Saved
 * was made or liked: until then every save would be under both All and Saved.
 * Made and Liked are each there only when they would show something.
 */
export function createMarkFilter(node, changed) {
  let chosen = '';
  const buttons = FILTERS.map(([mark, name]) => {
    const press = button(name, () => {
      chosen = mark;
      draw();
      changed();
    });
    return { mark, name, press };
  });
  node.replaceChildren(...buttons.map(({ press }) => press));
  let count = countMarks([]);
  const without = mark => ['made', 'liked'].includes(mark) && count[mark] === 0;

  function draw() {
    for (const { mark, name, press } of buttons) {
      press.textContent = `${name} ${count[mark].toLocaleString('en')}`;
      press.setAttribute('aria-pressed', String(mark === chosen));
      press.hidden = without(mark);
    }
  }

  draw();
  return {
    on: () => chosen !== '',
    matches: item => !chosen || item.mark === chosen,
    clear() {
      chosen = '';
      draw();
    },
    /** What is loaded has changed. */
    fit(items) {
      count = countMarks(items);
      node.hidden = without('made') && without('liked');
      if (node.hidden || without(chosen)) chosen = '';
      draw();
    }
  };
}
