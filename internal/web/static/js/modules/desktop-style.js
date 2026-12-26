// How the person keeps their Desktop: the line under the workbench title and
// the panel behind its Change button. The server owns the rule; this only says
// what is saved and offers the choices.
const STYLES = [
  ['empty', 'Keep it empty', 'Nothing lives here', 'Keeping it empty'],
  [
    'now',
    'Only what I’m on now',
    'Changed in the past two weeks stays',
    'Keeping only what you’re on now'
  ],
  ['pile', 'It’s my pile', 'Leave it, just clear the junk', 'Keeping your pile']
];
const WAITS = [
  [30, '30 minutes'],
  [60, '1 hour'],
  [1440, '1 day'],
  [10080, '7 days'],
  [43200, '30 days']
];

// "Screenshots older than 30 minutes", or no age at all when it is not known.
export function olderThan(noun, preference) {
  return preference?.wait ? `${noun} older than ${preference.wait}` : `older ${noun}`;
}

export function styleLine(preference) {
  if (preference.unreadable)
    return 'Can’t read this workspace’s Memory, so only empty folders are suggested';
  const style = preference.style_unavailable
    ? 'Can’t verify how you keep your Desktop in Memory, so only screenshots and empty folders are suggested'
    : STYLES.find(([id]) => id === preference.style)?.[3];
  const wait = preference.unavailable
    ? 'can’t verify your screenshot wait in Memory, so no screenshots are suggested'
    : `done with a screenshot after ${preference.wait}`;
  if (preference.style_unavailable && preference.unavailable)
    return 'Can’t verify your choices in Memory, so only empty folders are suggested';
  return `${style} · ${wait}`;
}

// Only what is picked, and only when it differs from a confirmed line. A
// damaged choice the person has not picked again is left alone.
export function styleChanges(preference, { style, minutes }) {
  const changes = {};
  if (style && !(preference.style_saved && style === preference.style)) changes.style = style;
  if (minutes && !(preference.saved && minutes === preference.minutes)) changes.minutes = minutes;
  return changes;
}

function radios({ panel, add, legend, name, options, current }) {
  const set = add(panel, 'fieldset', null, 'desk-choice');
  add(set, 'legend', legend);
  const inputs = options.map(([value, label, hint]) => {
    const line = add(set, 'label', null, 'desk-option');
    const input = add(line, 'input');
    input.type = 'radio';
    input.name = name;
    input.value = String(value);
    input.checked = value === current;
    const words = add(line, 'span', label);
    if (hint) add(words, 'span', hint, 'desktop-note');
    return input;
  });
  return { set, value: () => inputs.find(input => input.checked)?.value };
}

export function paintStylePanel({ preference, panel, actions, add, button, save, cancel, notice }) {
  if (notice) add(panel, 'p', notice, 'desktop-message').setAttribute('role', 'status');
  if (preference.unavailable || preference.style_unavailable)
    add(
      panel,
      'p',
      preference.unreadable
        ? 'I couldn’t read this workspace’s Memory. Check it, then open this again.'
        : 'A saved line in Memory was edited or appears twice, so I’m not guessing. Pick the empty answer again and Save to put it right.',
      'desktop-message'
    );
  const style = radios({
    panel,
    add,
    legend: 'How do you like your Desktop?',
    name: 'desk-style',
    options: STYLES,
    current: preference.style
  });
  const wait = radios({
    panel,
    add,
    legend: 'I’m done with a screenshot after',
    name: 'desk-wait',
    options: WAITS,
    current: preference.minutes
  });
  wait.set.classList.add('desk-waits');
  add(
    panel,
    'p',
    'Things you kept and working sets always stay. Your answers are saved as confirmed lines in this workspace’s Memory. A suggestion is only an offer. Nothing moves until you approve it.',
    'desktop-note'
  );
  const changes = () =>
    styleChanges(preference, { style: style.value(), minutes: Number(wait.value()) });
  const submit = button(actions, 'Save in Memory', () => save(changes()), 'desktop-primary');
  button(actions, 'Cancel', cancel);
  const update = () => {
    submit.disabled = !!preference.unreadable || !Object.keys(changes()).length;
  };
  panel.onchange = update;
  update();
}
