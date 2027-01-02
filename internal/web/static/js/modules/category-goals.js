import { portraitFor } from './category-first-look.js';
import { button, icon, node } from './personal-vault.js';

function symbol(name) {
  if (/music|recording/i.test(name)) return 'music-note-beamed';
  if (/design|writing/i.test(name)) return 'pencil';
  if (/software|development/i.test(name)) return 'code-slash';
  if (/social/i.test(name)) return 'chat-dots';
  if (/tax|finance/i.test(name)) return 'receipt';
  if (/trading/i.test(name)) return 'graph-up-arrow';
  return 'bookmark';
}

function intro(hq, copy) {
  const lead = node('div', '', 'hc-speaker');
  lead.append(portraitFor(hq), node('p', copy));
  return lead;
}

function option(title, detail, glyph, open) {
  const row = button('', open);
  row.className = 'hc-option';
  row.setAttribute('aria-label', title);
  const art = node('i', '', 'bi bi-' + glyph);
  art.setAttribute('aria-hidden', 'true');
  const text = node('span');
  text.append(node('strong', title));
  if (detail) text.append(node('small', detail));
  row.append(art, text, icon('next'));
  return row;
}

export function interests({ screen, hq, body, actions, finish }, names, manage, select) {
  screen('What would you like help with first?', '', 'First steps · Categories');
  const grid = node('div', '', 'hc-options hc-interests');
  for (const name of names) grid.append(option(name, '', symbol(name), () => select(name)));
  const note = node('small', 'Choosing an interest won’t scan folders or change Assistant memory.');
  note.prepend(icon('locked'), ' ');
  const copy = names.length === 1 ? 'Your category is saved' : 'Your categories are saved';
  body.append(intro(hq, copy + ' on this device. Choose where to start.'), grid, note);
  const edit = button('Manage categories', manage);
  edit.className = 'hc-link';
  actions.append(edit, button('Skip for now', finish));
}
