// How the person keeps their Desktop: the line under the workbench title and
// the panel behind its Change button. The server owns the rule; this only says
// what is saved and offers the choices.
export const WAITS = [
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
    return 'Can’t read this workspace’s Memory, so nothing that depends on your choice is suggested';
  return preference.unavailable
    ? 'Can’t verify your screenshot wait in Memory, so no screenshots are suggested'
    : `Done with a screenshot after ${preference.wait}`;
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
  if (preference.unavailable)
    add(
      panel,
      'p',
      preference.unreadable
        ? 'I couldn’t read this workspace’s Memory. Check it, then open this again.'
        : 'A saved line in Memory was edited or appears twice, so I’m not guessing. Choose again and Save to put it right.',
      'desktop-message'
    );
  const wait = radios({
    panel,
    add,
    legend: 'I’m done with a screenshot after',
    name: 'desk-wait',
    options: WAITS,
    current: preference.unavailable ? null : preference.minutes
  });
  wait.set.classList.add('desk-waits');
  add(
    panel,
    'p',
    'Saved as a confirmed line in this workspace’s Memory. A suggestion is only an offer. Nothing moves until you approve it.',
    'desktop-note'
  );
  const submit = button(
    actions,
    'Save in Memory',
    () => save({ minutes: Number(wait.value()) }),
    'desktop-primary'
  );
  button(actions, 'Cancel', cancel);
  const update = () => {
    const minutes = Number(wait.value());
    submit.disabled =
      preference.unreadable || !minutes || (preference.saved && minutes === preference.minutes);
  };
  panel.onchange = update;
  update();
}
