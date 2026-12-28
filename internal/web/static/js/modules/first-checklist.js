import { button, icon, node } from './personal-vault.js';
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

export function building(idea) {
  const art = window.OriWorkspaceBuildingArt;
  const holder = node('span', '', 'first-building');
  holder.setAttribute('aria-hidden', 'true');
  if (art)
    holder.innerHTML = art.svgForVariant(
      idea.folder || art.variantForInterest(idea.id) || art.journeyVariant(idea.name),
      { context: 'catalog' }
    );
  else holder.append(interestIcon(idea.id));
  return holder;
}

export function recommended(options) {
  return options.filter(idea => !idea.unavailable && (idea.review || idea.evidence));
}

// A second scan can return different locations and suggestions. Preserve
// explicit choices, but drop any selection whose evidence went away.
export function applySuggestions(chosen, options, custom, omitted) {
  const current = new Set(recommended(options).map(idea => idea.name));
  for (const key of chosen.keys()) {
    if (!options.some(item => item.name === key) && !custom.some(item => item.name === key))
      chosen.delete(key);
  }
  for (const idea of options) {
    const last = chosen.get(idea.name);
    if (idea.id === 'code' && last && !last.id) continue;
    if (
      idea.unavailable ||
      (idea.folder && last && idea.review !== last.review) ||
      (last?.evidence && !idea.evidence)
    )
      chosen.delete(idea.name);
    else if (last || (!omitted.has(idea.name) && current.has(idea.name)))
      chosen.set(idea.name, idea);
  }
}

// Naming a Base never checks the Software Development preset. When it
// is visible, let the person select it themselves. Otherwise the same text
// is an ordinary custom title.
export function customActivity(value, options) {
  const typed = namedInterest(value);
  if (!typed) return null;
  const same = value => value?.toLowerCase() === typed.name.toLowerCase();
  const option = options.find(item => same(item.label) || same(item.name));
  if (option?.id === 'code') return { preset: option };
  if (option) return { option };
  return { custom: typed.id === 'code' ? { name: typed.name } : typed };
}

export function checklist(body, options, custom, chosen, changed, scanned) {
  const inputs = new Map();
  const grid = node('div', '', 'first-grid');
  const folderList = node('div', '', 'first-found');
  const found = node('div', '', 'first-found');
  const others = node('div', '', 'first-more');
  const picks = recommended(options);
  const toggle = button('Clear all', () => {
    const clear = chosen.size > 0;
    chosen.clear();
    if (!clear) for (const idea of picks) chosen.set(idea.name, idea);
    for (const [idea, input] of inputs) input.checked = chosen.has(idea.name);
    update();
  });
  function update() {
    toggle.textContent = chosen.size ? 'Clear all' : 'Select all';
    changed();
  }
  function section(title, subtitle, symbol, list) {
    const section = node('section');
    const label = node('h3', title);
    label.prepend(icon(symbol));
    section.append(label, node('p', subtitle), list);
    grid.append(section);
    return section;
  }
  function line(idea) {
    const row = node('label', '', 'first-option');
    const input = node('input');
    input.type = 'checkbox';
    input.disabled = !!idea.unavailable;
    input.checked = chosen.has(idea.name);
    inputs.set(idea, input);
    input.onchange = () => {
      if (input.checked) chosen.set(idea.name, idea);
      else chosen.delete(idea.name);
      update();
    };
    const copy = node('span');
    const large = idea.evidence || idea.folder;
    copy.append(node('b', large ? idea.name : idea.label || idea.name));
    if (!large && idea.unavailable) copy.append(node('span', idea.unavailable));
    if (large) {
      copy.append(node('span', idea.unavailable || idea.evidence || idea.purpose));
      row.append(building(idea), copy, input);
      (idea.folder ? folderList : found).append(row);
    } else {
      row.append(input, copy);
      others.append(row);
    }
  }
  [...options, ...custom].forEach(line);
  if (scanned && picks.length) {
    const bar = node('div', '', 'first-between first-selection');
    bar.append(node('strong', 'Your choices'), toggle);
    body.append(bar);
  }
  body.append(grid);
  section(
    'Your everyday folders',
    'Link a folder to your map. Files stay in place.',
    'link',
    folderList
  );
  const suggested = found.childElementCount > 0;
  const target = section(
    suggested ? 'Suggested Bases' : 'Bases for your interests',
    'Choose a manager for each new Base. Add projects and folders when you’re ready.',
    'box',
    suggested ? found : others
  );
  const details = node('details', '', 'first-additional');
  if (suggested) {
    details.open = [...options, ...custom].some(
      item => !item.folder && !item.evidence && chosen.has(item.name)
    );
    details.append(node('summary', 'More interests'), others);
    body.append(details);
  }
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
  (suggested ? details : target).append(form);
  update();
  field.oninput = () => field.setCustomValidity('');
  form.onsubmit = e => {
    e.preventDefault();
    const match = customActivity(field.value, [...options, ...custom]);
    if (!match) return field.focus();
    if (match.preset) {
      field.setCustomValidity(
        'Select Building software to use Software Development, or give your custom Base another name.'
      );
      field.reportValidity();
      return;
    }
    if (match.option?.folder) {
      field.setCustomValidity('Choose that folder above, or use another Base name.');
      field.reportValidity();
      return;
    }
    const idea = match.option || match.custom;
    if (match.custom) {
      custom.push(idea);
      line(idea);
      others.append(more);
    }
    const input = inputs.get(idea);
    if (input.disabled) {
      field.setCustomValidity('That workspace is already on your map.');
      field.reportValidity();
      return;
    }
    if (!input.checked) input.click();
    field.value = '';
    form.hidden = true;
    input.focus();
  };
}
