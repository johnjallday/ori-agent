// The host owns all controls. A proposal supplies labels and typed data only.
const byId = id => document.getElementById(id);
const root = byId('app');
const workspace = decodeURIComponent(location.hash.slice(1));
let info,
  vault = '',
  state = {},
  epoch = 0,
  busy = false;
function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function row(...children) {
  const n = el('div', null, 'row');
  n.append(...children);
  return n;
}
function button(text, fn, primary = false) {
  const b = el('button', text, primary ? 'primary' : '');
  b.type = 'button';
  b.onclick = () => run(fn);
  return b;
}
function input(value = '', type = 'text') {
  const n = el('input');
  n.type = type;
  n.value = value;
  n.autocomplete = 'off';
  n.maxLength = 256;
  return n;
}
function select(items, value) {
  const n = el('select');
  for (const [id, label] of items) {
    const opt = el('option', label);
    opt.value = id;
    n.append(opt);
  }
  if (value != null) n.value = value;
  return n;
}
function field(name, control) {
  const n = el('label', name);
  n.append(control);
  return n;
}
function details(title) {
  const n = el('details');
  n.append(el('summary', title));
  return n;
}
function note(text) {
  return el('p', text, 'meta');
}
function clear() {
  epoch++;
  state = {};
  vault = '';
  root.replaceChildren();
  byId('close').hidden = true;
  byId('notice').textContent = '';
}
function warn(text) {
  byId('notice').textContent = text;
  byId('notice').scrollIntoView({ block: 'nearest' });
}
async function run(fn) {
  if (busy) return;
  busy = true;
  root.inert = true;
  byId('notice').textContent = '';
  try {
    await fn();
  } catch (e) {
    if (e.name !== 'AbortError') warn(e.message);
  } finally {
    busy = false;
    root.inert = false;
  }
}
async function request(action, params = {}) {
  const turn = epoch;
  const result = await fetch('/api/workspace-app', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({ workspace, vault, revision: state.revision || 0, action, ...params })
  });
  const text = await result.text();
  if (turn !== epoch) throw new DOMException('Closed', 'AbortError');
  if (!result.ok) {
    if ([403, 409, 423].includes(result.status)) choose();
    throw new Error(text.length < 220 ? text : 'The operation failed. Reopen the app.');
  }
  return JSON.parse(text);
}
async function change(action, params) {
  state = await request(action, params);
  draw();
}
function choose() {
  clear();
  const list = select(info.vaults.map(v => [v.id, v.name]));
  root.append(
    el('h2', 'Where should your records live?'),
    el(
      'p',
      'Choose a local Vault. Your records stay encrypted there, separate from workspace chat. Opening a Vault does not start a routine or connect a source.'
    )
  );
  if (info.vaults.length)
    root.append(
      row(
        field('Vault', list),
        button(
          'Open private app',
          async () => {
            vault = list.value;
            await change('open');
          },
          true
        )
      )
    );
  const a = el('a', 'Create or unlock a Vault');
  a.href = '/vault';
  a.target = '_blank';
  a.rel = 'noopener';
  root.append(row(a, button('Refresh Vaults', start)));
}
async function start() {
  info = await request('start');
  byId('title').textContent = info.name;
  byId('back').href = '/workspaces/' + encodeURIComponent(info.slug);
  choose();
}
function compose() {
  const pane = state.active ? details('Change with your assistant') : el('section');
  const goal = el('textarea');
  goal.maxLength = 1200;
  goal.value = state.active ? '' : info.goal || '';
  goal.placeholder = state.active ? 'Add field author' : 'Track borrowed books with due dates';
  const propose = async (destination = '') => {
    const review = await request('propose', { goal: goal.value, destination });
    showReview(review);
  };
  pane.append(
    el('h2', state.active ? 'What should change?' : 'What would you like to track?'),
    field('Describe the design, not your personal records', goal),
    row(button('Propose locally', () => propose(), true)),
    note('Local design understands “Track … with …” and “Add field …”. Nothing goes to a model.')
  );
  if (!state.active && info.destination) {
    const consent = details('Ask the configured model instead');
    consent.append(
      el(
        'p',
        `Send only the sentence above to ${info.destination} to design fields. No records or history. Provider charges may apply. Never include private values.`
      ),
      button('Send this sentence', () => propose(info.destination)),
      button('Keep local', () => {
        consent.open = false;
      })
    );
    pane.append(consent);
  }
  return pane;
}
function showReview(review) {
  const d = review.proposal;
  const pane = el('section');
  pane.append(
    note('PROPOSAL / Nothing applied'),
    el('h2', d.collection),
    el(
      'p',
      `Your assistant designs a collection. Ori provides a list, entry form and encrypted storage in ${info.vaults.find(v => v.id === vault).name}. No network access, purchases or schedules. Existing records stay in place.`
    )
  );
  const preview = el('aside');
  preview.append(el('strong', 'Fictional example'));
  for (const [k, v] of Object.entries(review.sample))
    preview.append(el('p', `${k} · ${v || 'Not set'}`));
  pane.append(preview);
  const editor = details('Edit fields or omit optional items');
  const name = input(d.collection);
  name.disabled = Boolean(state.active);
  editor.append(field('Collection', name));
  const controls = [];
  function add(f) {
    const label = input(f.name);
    const kind = select(
      ['text', 'date', 'number', 'check', 'link'].map(k => [k, k]),
      f.kind
    );
    const required = input('', 'checkbox');
    required.checked = f.required;
    const fixed = state.active?.fields.some(old => old.name === f.name);
    for (const c of [label, kind, required]) c.disabled = Boolean(fixed);
    const line = row(field('Field', label), field('Type', kind), field('Required', required));
    if (!fixed) line.append(button('Omit', () => line.remove()));
    controls.push({ line, label, kind, required });
    editor.append(line);
  }
  d.fields.forEach(add);
  editor.append(
    row(
      button('Add field', () => add({ name: '', kind: 'text' })),
      button(
        'Review edits',
        async () => {
          const fields = controls
            .filter(c => c.line.isConnected)
            .map(c => ({ name: c.label.value, kind: c.kind.value, required: c.required.checked }));
          showReview(
            await request('propose', { proposal: { ...d, collection: name.value, fields } })
          );
        },
        true
      )
    )
  );
  const apply = button(
    'Apply this version',
    () => change('apply', { proposal: d, review: review.review }),
    true
  );
  editor.ontoggle = () => {
    if (editor.open) apply.disabled = true;
  };
  pane.append(editor, row(apply, button('Cancel', draw)));
  root.replaceChildren(pane);
}
function recordEditor(record) {
  const pane = el('section');
  const grid = el('div', null, 'grid');
  const controls = [];
  for (const f of state.active.fields) {
    const value = record?.values[f.name] || '';
    let control;
    if (f.kind === 'check')
      control = select(
        [
          ['false', 'No'],
          ['true', 'Yes']
        ],
        value || 'false'
      );
    else if (f.kind === 'link')
      control = select(
        [
          ['', 'None'],
          ...(state.records || [])
            .filter(r => r.id !== record?.id)
            .map(r => [r.id, Object.values(r.values).join(' · ')])
        ],
        value
      );
    else control = input(value, f.kind === 'date' ? 'date' : 'text');
    grid.append(field(f.name + (f.required ? ' *' : ''), control));
    controls.push([f.name, control]);
  }
  pane.append(
    el('h2', record ? 'Correct record' : 'New record'),
    grid,
    note('* Required. Changes stay in this Vault.'),
    row(
      button(
        'Save record',
        () =>
          change('save', {
            id: record?.id,
            values: Object.fromEntries(controls.map(([k, c]) => [k, c.value]))
          }),
        true
      ),
      button('Cancel', draw)
    )
  );
  root.replaceChildren(pane);
}
function records() {
  const pane = el('section');
  const rows = state.records || [];
  pane.append(
    row(
      el('h2', state.active.collection),
      button('Add record', () => recordEditor(), true)
    )
  );
  if (!rows.length) pane.append(el('p', 'No records yet. Start with one entry.'));
  for (const record of rows) {
    const article = el('article');
    const grid = el('div', null, 'grid');
    for (const f of state.active.fields) {
      const col = el('div');
      let value = record.values[f.name];
      if (f.kind === 'link' && value)
        value = Object.values(rows.find(r => r.id === value)?.values || {}).join(' · ');
      col.append(el('small', f.name), el('div', value || 'Missing', 'value'));
      grid.append(col);
    }
    article.append(
      grid,
      note(
        `${record.source} · ${new Date(record.updated).toLocaleString()}${record.corrected ? ' · Corrected' : ''}`
      ),
      row(
        button('Correct', () => recordEditor(record)),
        button('Delete', () => {
          if (window.confirm('Delete this record permanently? Rollback cannot restore it.'))
            return change('delete', { id: record.id });
        })
      )
    );
    pane.append(article);
  }
  return pane;
}
function draw() {
  byId('close').hidden = false;
  root.replaceChildren(note(`LOCAL ONLY / Revision ${state.revision}`));
  if (state.active) root.append(records());
  root.append(compose());
}
byId('close').onclick = choose;
window.addEventListener('pagehide', clear);
window.addEventListener('pageshow', e => {
  if (e.persisted) location.reload();
});
window.addEventListener('hashchange', () => location.reload());
run(start);
