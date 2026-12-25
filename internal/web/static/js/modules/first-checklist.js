import { button, node } from './personal-vault.js';
import { interestIcon, namedInterest } from './workspace-discovery.js';

const labels = new Map([
  ['audio', 'Making music'],
  ['code', 'Building software'],
  ['notes', 'Collecting notes'],
  ['manuscript', 'Writing'],
  ['corpus', 'Doing research'],
  ['learning', 'Learning a skill'],
  ['travel', 'Planning travel'],
  ['finance', 'Managing money']
]);

// Keep the activity list available without a scan. Preserve the host's
// distinction between an installed app and actual projects.
export function activityOptions(hints, saved) {
  const visible = new Map(
    saved.filter(item => !item.disposition).map(item => [item.id, item.name])
  );
  const evidence = new Map(hints.map(item => [item.id, item.evidence]));
  return [...labels]
    .filter(([id]) => visible.has(id))
    .map(([id, label]) => ({ id, label, name: visible.get(id), evidence: evidence.get(id) }));
}

export function checklist(body, options, custom, chosen, changed) {
  const inputs = new Map();
  const found = node('div', '', 'first-found');
  const others = node('div', '', 'first-more');
  function line(idea) {
    const row = node('label', '', 'first-option');
    const input = node('input');
    inputs.set(idea, input);
    input.type = 'checkbox';
    input.checked = chosen.has(idea.name);
    input.onchange = () => {
      if (input.checked) chosen.set(idea.name, { id: idea.id, name: idea.name });
      else chosen.delete(idea.name);
      changed();
    };
    const copy = node('span');
    copy.append(node('b', idea.label || idea.name));
    if (idea.evidence) {
      copy.append(node('span', idea.evidence));
      row.append(interestIcon(idea.id), copy, input);
      found.append(row);
    } else {
      row.append(input, copy);
      others.append(row);
    }
  }
  [...options, ...custom].forEach(line);
  if (found.childElementCount)
    body.append(node('h3', 'Found on your computer', 'first-label'), found);
  body.append(
    node('h3', found.childElementCount ? 'Anything else?' : 'Activities', 'first-label'),
    others
  );
  const form = node('form', '', 'first-custom');
  form.hidden = true;
  const field = node('input');
  field.placeholder = 'e.g. Photography';
  field.maxLength = 60;
  field.required = true;
  field.setAttribute('aria-label', 'Another activity');
  const submit = node('button', 'Add', 'pv-primary');
  const more = button('+ Add your own', () => {
    form.hidden = false;
    field.focus();
  });
  others.append(more);
  form.append(
    field,
    submit,
    button('Cancel', () => {
      form.hidden = true;
      more.focus();
    })
  );
  body.append(form);
  form.onsubmit = e => {
    e.preventDefault();
    const typed = namedInterest(field.value);
    if (!typed) return field.focus();
    const same = value => value?.toLowerCase() === typed.name.toLowerCase();
    let idea = [...options, ...custom].find(item => same(item.label) || same(item.name));
    if (!idea) {
      idea = typed;
      custom.push(idea);
      line(idea);
      others.append(more);
    }
    const input = inputs.get(idea);
    if (!input.checked) input.click();
    field.value = '';
    form.hidden = true;
    input.focus();
  };
}
