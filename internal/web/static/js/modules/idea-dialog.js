import { button, icon, node, sheet } from './personal-vault.js';
import { starterBrowser } from './idea-starters.js';

// Category shortcuts browse local choices without opening or retargeting chat.
// The drawer still owns the conversation and any approved project review.
export function ideaDialog({ category, tab, current, ...browser }) {
  if (document.querySelector('dialog[open]')) return;
  const { dialog, heading, body, actions } = sheet(
    'Ideas',
    'Explore with ' + browser.assistant.display_name
  );
  // The previous category sheet is removed on its asynchronous close event.
  heading.id = 'category-ideas-title';
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.classList.add('idea-dialog');
  const close = dialog.querySelector('.pv-close');
  close.setAttribute('aria-label', 'Close');
  close.replaceChildren(icon('x'));
  const controls = node('div', '', 'idea-dialog-controls');
  const tabs = node('div', '', 'pa-ideas-tabs');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'Choose ideas');
  const filter = node('div', '', 'idea-dialog-filter');
  controls.append(tabs, filter);
  body.before(controls);
  body.classList.add('pa-ideas');
  const hide = () => dialog.close();
  actions.append(button('Done', hide, true));

  function show(selected) {
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.value === selected));
    const host = node('div', '', 'pa-starters');
    filter.replaceChildren();
    body.replaceChildren(host);
    body.scrollTop = 0;
    starterBrowser({
      ...browser,
      host,
      category,
      onCategoryChange: name => {
        category = name;
      },
      filterSlot: filter,
      current: () => dialog.open && current(),
      saved: selected === 'saved',
      hide,
      reveal: el => {
        if (el === host || el === host.firstElementChild) body.scrollTop = 0;
        else {
          // Reveal the new disclosure and its choices together, even when
          // the heading itself was just inside the bottom of the viewport.
          const section = el.closest('.pa-ideas-notice, .pa-starter-result') || el;
          section.scrollIntoView({ block: 'start' });
        }
      }
    });
  }
  for (const [value, text] of [
    ['for', 'For you'],
    ['saved', 'Saved']
  ]) {
    const b = button(text, () => show(value));
    b.value = value;
    tabs.append(b);
  }
  show(tab);
  tabs.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
  return dialog;
}
