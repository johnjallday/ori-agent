// A draft only exists while the owner is looking at the review. Do not infer
// a vacancy from an absent manager, or transfer edits to a replacement anchor.
export const roles = {
  documents: {
    name: 'Arthur',
    title: 'Documents librarian',
    purpose: 'Find projects and records.',
    intro: 'I’ll help you find your important documents.'
  },
  downloads: {
    name: 'Finn',
    title: 'Downloads mail clerk',
    purpose: 'Sort new arrivals for review.',
    intro: 'I’ll help you decide what to keep in Downloads.'
  },
  desktop: {
    name: 'Luna',
    title: 'Desktop organizer',
    purpose: 'Group screenshots and loose files.',
    intro: 'I’ll help you keep your Desktop clear.'
  }
};

// A workspace's own open role brings its own words; the three everyday
// folders have theirs here.
const roleOf = row => row.role || roles[row.key];

export function openRoles(rows) {
  return rows.filter(row => row.workspace_id && row.hire_review && !row.manager && !row.problem);
}

export function teamDraft(rows, previous) {
  return openRoles(rows).map(row => {
    const saved = previous?.[row.key];
    const keep = saved?.workspace_id === row.workspace_id && saved.review === row.hire_review;
    const model = row.models?.find(m => m.default);
    return {
      row,
      selected: previous ? keep : true,
      choice: keep
        ? { ...saved }
        : {
            workspace_id: row.workspace_id,
            review: row.hire_review,
            name: roleOf(row).name,
            character: row.character,
            provider: model?.provider || '',
            model: model?.model || ''
          }
    };
  });
}

export function selectedHires(drafts) {
  const hires = {};
  const errors = {};
  const names = new Map();
  for (const { row, choice, selected } of drafts) {
    if (!selected) continue;
    const name = choice.name.trim().replace(/\s+/g, ' ');
    const key = name.toLowerCase();
    if (!name || name === '.' || name === '..' || /[/:\\]/.test(name) || [...name].length > 60)
      errors[row.key] = 'Enter a name of up to 60 characters without slashes or colons.';
    else if (names.has(key)) {
      errors[names.get(key)] = errors[row.key] = 'Choose a different name for each manager.';
    }
    names.set(key, row.key);
    hires[row.key] = { ...choice, name };
  }
  return { hires, errors };
}

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}

export function portrait(name, character) {
  const face = node('span', '', 'everyday-face');
  const image = window.CharacterCatalog?.get(character)?.assets.static;
  if (image) {
    const img = node('img');
    img.alt = '';
    img.src = image;
    face.append(img);
  } else face.textContent = name.slice(0, 2).toUpperCase();
  face.setAttribute('aria-hidden', 'true');
  return face;
}

function picker(title, label, values, index, onChange) {
  const wrapper = node('label', label);
  const select = node('select');
  select.setAttribute('aria-label', `${title} ${label.toLowerCase()}`);
  for (const value of values) select.append(node('option', value));
  select.selectedIndex = index;
  select.disabled = values.length < 2;
  select.addEventListener('change', () => onChange(select.selectedIndex));
  wrapper.append(select);
  return wrapper;
}

// With single, one role is offered on its own: there is nothing to tick, and
// the button names who is hired.
export function renderTeam(container, submit, drafts, send, { single = false } = {}) {
  const errors = new Map();
  function update() {
    const selection = selectedHires(drafts);
    const count = Object.keys(selection.hires).length;
    const [only] = single ? Object.values(selection.hires) : [];
    submit.textContent = single
      ? `Hire ${only?.name || 'an agent'}`
      : `Hire ${count} manager${count === 1 ? '' : 's'}`;
    submit.disabled = !count || Object.keys(selection.errors).length > 0;
    for (const { row, selected } of drafts) {
      const note = errors.get(row.key);
      note.textContent = selected ? selection.errors[row.key] || row.hire_problem || '' : '';
      note.hidden = !note.textContent;
    }
  }
  for (const draft of drafts) {
    const { row, choice } = draft;
    const role = roleOf(row);
    const item = node('div', '', 'everyday-role');
    const box = node('input');
    box.type = 'checkbox';
    box.checked = draft.selected;
    box.setAttribute('aria-label', `Hire ${role.title}`);
    const copy = node('div');
    const name = node('input');
    name.type = 'text';
    name.autocomplete = 'off';
    name.maxLength = 60;
    name.value = choice.name;
    name.setAttribute('aria-label', `${role.title} name`);
    const note = node('small', '', 'everyday-error');
    note.id = `everyday-${row.key}-error`;
    name.setAttribute('aria-describedby', note.id);
    errors.set(row.key, note);
    name.addEventListener('input', () => {
      choice.name = name.value;
      row.hire_problem = '';
      update();
    });
    box.addEventListener('change', () => {
      draft.selected = box.checked;
      update();
    });
    const details = node('details');
    const chars = window.CharacterCatalog?.working() || [];
    if (!chars.some(ch => ch.id === choice.character))
      chars.unshift({ id: choice.character, name: 'Suggested' });
    const models = [{ provider: '', model: '', label: 'No model yet' }, ...row.models];
    details.append(
      node('summary', 'Customize'),
      picker(
        role.title,
        'Appearance',
        chars.map(ch => ch.name),
        chars.findIndex(ch => ch.id === choice.character),
        index => {
          choice.character = chars[index].id;
          item.querySelector('.everyday-face').replaceWith(portrait(choice.name, choice.character));
        }
      ),
      picker(
        role.title,
        'Model',
        models.map(model => model.label),
        models.findIndex(m => m.model === choice.model && m.provider === choice.provider),
        index => {
          choice.provider = models[index].provider;
          choice.model = models[index].model;
        }
      )
    );
    copy.append(name, node('strong', role.title), node('small', role.purpose), note, details);
    if (!single) item.append(box);
    item.append(portrait(choice.name, choice.character), copy);
    container.append(item);
  }
  update();
  submit.addEventListener('click', () => {
    const { hires, errors } = selectedHires(drafts);
    if (!Object.keys(errors).length && Object.keys(hires).length) send(hires);
  });
}
