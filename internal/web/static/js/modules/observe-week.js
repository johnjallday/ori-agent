import { button, node, link } from './personal-vault.js';

const labels = {
  css: 'CSS',
  javascript: 'JavaScript',
  python: 'Python',
  library: 'Python’s standard library'
};
const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const date = value => dayFormat.format(new Date(value + 'T12:00:00'));
export const sections = ['Overview', 'Observations', 'Reflections', 'Saved'];

export function headline(item) {
  return `You came back to ${labels[item.topic]} on ${item.days.length} days.`;
}

export function weekDates(today) {
  const end = new Date(today + 'T12:00:00Z');
  return Array.from({ length: 7 }, (_, i) => {
    const day = new Date(end);
    day.setUTCDate(day.getUTCDate() - 6 + i);
    return day.toISOString().slice(0, 10);
  });
}

function rhythm(state, item) {
  const strip = node('ol', '', 'observe-week');
  strip.setAttribute('aria-label', 'Supporting days');
  const end = weekDates(state.today).at(-1);
  const last = new Date(end + 'T12:00:00Z');
  last.setUTCDate(last.getUTCDate() - 7 * item.week);
  for (const day of weekDates(last.toISOString().slice(0, 10))) {
    const mark = node('li', date(day));
    const seen = item.days.includes(day);
    mark.classList.toggle('seen', seen);
    mark.setAttribute('aria-label', `${day}: ${seen ? 'seen' : 'not seen'}`);
    strip.append(mark);
  }
  return strip;
}

function reflection(state, item, index, act) {
  const card = node('article', '', 'observe-reflection');
  const label = item.week ? `${date(item.days[0])} – ${date(item.days.at(-1))}` : 'Last seven days';
  card.append(
    node('small', `Weekly reflection · ${label}`),
    node('h3', headline(item)),
    rhythm(state, item),
    button('Remember this', () => act('review', { index }))
  );
  return card;
}

export function weeklyView(state, section, act) {
  const content = node('section', '', 'observe-weekly');
  if (section === 'Saved') {
    content.append(
      node('h3', 'Saved in Global memory'),
      node('p', 'These entries stay available when your Vault is locked.'),
      link('Review Global memory', '/profile#personalHQKnowledge')
    );
    return content;
  }
  if (section === 'Observations') {
    const days = Object.keys(state.days || {})
      .sort()
      .reverse();
    content.append(
      node('h3', 'Private observations'),
      node(
        'p',
        days.length
          ? 'One mark per topic per local day, kept for 90 days.'
          : 'No private observations yet. Only eligible, focused visits count.'
      )
    );
    const list = node('dl');
    for (const day of days)
      list.append(
        node('dt', day),
        node(
          'dd',
          Object.keys(state.days[day])
            .map(key => labels[key])
            .join(' · ')
        )
      );
    content.append(list);
    return content;
  }
  const items = state.reflections || [];
  if (!items.length || (section === 'Overview' && items[0].week !== 0)) {
    content.append(
      node('h3', 'Your week is still taking shape'),
      node(
        'p',
        'A weekly reflection needs the same topic on at least two different days in seven. Several visits on one day count once.'
      )
    );
  } else {
    items
      .slice(0, section === 'Overview' ? 1 : items.length)
      .forEach((item, i) => content.append(reflection(state, item, i, act)));
  }
  if (section === 'Reflections')
    content.append(
      node(
        'p',
        'Seven-day windows end today and each week before it. Sharing a date does not connect two topics.'
      )
    );
  return content;
}

// Match Global memory's single-space, 500-byte exact-write contract without
// silently rewriting any of the sentence the person is approving.
export function wordingError(text) {
  if (new TextEncoder().encode(text).length > 500)
    return 'Shorten the sentence to 500 UTF-8 bytes or fewer.';
  if (
    !text ||
    text !== text.trim().replace(/\s+/gu, ' ') ||
    /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text)
  )
    return 'Use one line, single spaces and no leading or trailing spaces.';
  return '';
}

export function editor(state, index, act) {
  const box = node('section', '', 'observe-review');
  const label = node('label', 'Review the exact sentence');
  const input = node('input');
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  const error = node('p');
  error.setAttribute('role', 'alert');
  input.value = `I’ve been exploring ${labels[state.reflections[index].topic]}.`;
  label.append(input);
  const save = button(
    'Save to Global memory',
    () => act('confirm', { text: input.value, review: state.review }),
    true
  );
  input.oninput = () => {
    error.textContent = wordingError(input.value);
    save.disabled = Boolean(error.textContent);
  };
  const cancel = button('Cancel', () => act('cancel-review', { review: state.review }));
  box.append(
    label,
    error,
    node(
      'p',
      'Only this sentence will leave the Vault. Global memory is available to your assistant even while locked. Supporting days stay private.'
    ),
    save,
    cancel
  );
  return box;
}
