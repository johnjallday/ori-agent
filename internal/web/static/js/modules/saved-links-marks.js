// How a save is the person's: they made it, or saved it. Every save says so in
// words, and these filters narrow Saved to one of the two. The choice is not
// remembered, and nothing but this page reads a mark.

import { button } from './saved-links-parts.js';

const NAMES = { made: 'You made', saved: 'You saved', liked: 'You liked' };

export const markName = mark => NAMES[mark] || NAMES.saved;

const FILTERS = [
  ['', 'All'],
  ['made', 'Made'],
  ['saved', 'Saved']
];

/** How many saves each filter would show. */
export function countMarks(items) {
  const count = { '': items.length, made: 0, saved: 0 };
  for (const { mark } of items) if (mark in count) count[mark]++;
  return count;
}

/**
 * The row of filters, for a shelf to narrow by. It shows once something in Saved
 * was made: until then every save would be under both All and Saved.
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

  function draw() {
    for (const { mark, name, press } of buttons) {
      press.textContent = `${name} ${count[mark].toLocaleString('en')}`;
      press.setAttribute('aria-pressed', String(mark === chosen));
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
      node.hidden = count.made === 0;
      if (node.hidden) chosen = '';
      draw();
    }
  };
}
