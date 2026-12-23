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

const BRIEF_MAX = 300;

// A place Quick setup added beside the three. Only its role takes a brief, or
// one of the person's own agents.
const isPlace = row => !row.role && !roles[row.key];

// A workspace's own open role brings its own words; the three everyday
// folders have theirs here. A place's are made from its folder's name, and are
// text only.
export function roleOf(row) {
  if (row.role || roles[row.key]) return row.role || roles[row.key];
  const name = row.name || 'this folder';
  return {
    name: row.manager_name || '',
    title: `${name} manager`,
    purpose: `Look after what is in ${name}.`,
    intro: `I’ll look after what is in ${name}.`
  };
}

export function openRoles(rows) {
  return rows.filter(row => row.workspace_id && row.hire_review && !row.manager && !row.problem);
}

// `previous` are the hires of a press that needs another; `drafted` is the last
// draft, so a role left out of the press keeps what was typed for it.
export function teamDraft(rows, previous, drafted = []) {
  return openRoles(rows).map(row => {
    const saved = previous?.[row.key];
    const same = choice =>
      choice?.workspace_id === row.workspace_id && choice.review === row.hire_review;
    const keep = same(saved);
    const typed = drafted.find(draft => draft.row.key === row.key && same(draft.choice));
    const model = row.models?.find(m => m.default);
    const choice = {
      workspace_id: row.workspace_id,
      review: row.hire_review,
      name: roleOf(row).name,
      character: row.character,
      provider: model?.provider || '',
      model: model?.model || ''
    };
    if (isPlace(row)) {
      choice.brief = row.brief || '';
      choice.existing = keep ? '' : row.existing || '';
    }
    if (typed) Object.assign(choice, typed.choice);
    if (keep) Object.assign(choice, saved);
    // An agent that has gone is never shown as another one.
    if (choice.existing && !row.agents?.some(agent => agent.name === choice.existing))
      choice.existing = '';
    return { row, selected: previous ? keep : (typed?.selected ?? true), choice };
  });
}

export function selectedHires(drafts) {
  const hires = {};
  const errors = {};
  const names = new Map();
  for (const { row, choice, selected } of drafts) {
    if (!selected) continue;
    if (choice.existing) {
      const { workspace_id, review, existing } = choice;
      hires[row.key] = { workspace_id, review, existing };
      continue;
    }
    const name = choice.name.trim().replace(/\s+/g, ' ');
    const key = name.toLowerCase();
    const hire = { ...choice, name };
    if (isPlace(row)) {
      delete hire.existing;
      hire.brief = choice.brief.trim().replace(/\s+/g, ' ');
      if (!hire.brief || [...hire.brief].length > BRIEF_MAX)
        errors[row.key] = `Write a brief of up to ${BRIEF_MAX} characters.`;
    }
    if (!name || name === '.' || name === '..' || /[/:\\]/.test(name) || [...name].length > 60)
      errors[row.key] = 'Enter a name of up to 60 characters without slashes or colons.';
    else if (names.has(key)) {
      errors[names.get(key)] = errors[row.key] = 'Choose a different name for each manager.';
    }
    names.set(key, row.key);
    hires[row.key] = hire;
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
    const edited = () => {
      row.hire_problem = '';
      update();
    };
    name.addEventListener('input', () => {
      choice.name = name.value;
      edited();
    });
    box.addEventListener('change', () => {
      draft.selected = box.checked;
      update();
    });
    const face = (who, character) =>
      item.querySelector('.everyday-face').replaceWith(portrait(who, character));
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
          face(choice.name, choice.character);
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
    if (isPlace(row))
      placeRole({ row, choice, role, item, copy, name, note, details, face, edited });
    container.append(item);
  }
  update();
  submit.addEventListener('click', () => {
    const { hires, errors } = selectedHires(drafts);
    if (!Object.keys(errors).length && Object.keys(hires).length) send(hires);
  });
}

// What only a place's role has: which folder it is, the brief, and the choice
// of an agent the person already has, who keeps everything they came with.
function placeRole({ row, choice, role, item, copy, name, note, details, face, edited }) {
  item.classList.add('everyday-place');
  // Two places can share a name, so every control also says which folder it is.
  let described = note.id;
  if (row.path) {
    const where = node('small', row.path);
    where.id = `everyday-${row.key}-path`;
    note.before(where);
    described = `${where.id} ${note.id}`;
    item.querySelector('input[type="checkbox"]')?.setAttribute('aria-describedby', where.id);
    name.setAttribute('aria-describedby', described);
  }
  const brief = node('small');
  const shown = () => (brief.textContent = `Brief: ${choice.brief}`);
  shown();
  note.before(brief);
  const label = node('label', 'Brief');
  const text = node('textarea');
  text.rows = 3;
  text.maxLength = BRIEF_MAX;
  text.value = choice.brief;
  text.setAttribute('aria-label', `${role.title} brief`);
  text.setAttribute('aria-describedby', described);
  // Only the server can refuse some briefs; the field has to be in sight then.
  if (/\bbrief\b/.test(row.hire_problem || '')) details.open = true;
  text.addEventListener('input', () => {
    choice.brief = text.value;
    shown();
    edited();
  });
  label.append(text);
  details.append(label);

  const agents = row.agents || [];
  if (!agents.length) return;
  const keeps = node('small');
  const show = () => {
    const agent = agents.find(a => a.name === choice.existing);
    for (const el of [name, brief, details]) el.hidden = Boolean(agent);
    keeps.hidden = !agent;
    if (!agent) return face(choice.name, choice.character);
    keeps.textContent = [
      agent.model,
      agent.runs && `Runs ${agent.runs}`,
      'Keeps their own name, model and brief.'
    ]
      .filter(Boolean)
      .join(' · ');
    face(agent.name, agent.character);
  };
  const who = picker(
    role.title,
    'Who',
    ['A new manager', ...agents.map(agent => agent.name)],
    agents.findIndex(agent => agent.name === choice.existing) + 1,
    index => {
      choice.existing = agents[index - 1]?.name || '';
      show();
      edited();
    }
  );
  who.className = 'everyday-who';
  who.querySelector('select').setAttribute('aria-describedby', described);
  copy.prepend(who);
  note.before(keeps);
  show();
}
