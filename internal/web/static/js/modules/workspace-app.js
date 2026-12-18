// The host owns all controls. A proposal supplies labels and typed data only.
import { browserPanel } from './workspace-app-browser.js';
import { connectionPanel } from './workspace-app-connections.js';
import { fileControls } from './workspace-app-files.js';
import {
  describeRule,
  classifiedRows,
  preferenceControls,
  findingControls,
  revealPrivate
} from './workspace-app-private.js';
import { setupPanel } from './workspace-app-setup.js';
import { operations } from './workspace-app-operations.js';
import { evidenceControls } from './workspace-app-evidence.js';
import { reportControls } from './workspace-app-reports.js';
import { exampleWindow, windowView } from './workspace-app-window.js';
const byId = id => document.getElementById(id);
const preferences = () =>
  preferenceControls(
    { el, field, row, note, button, details, input, select, change, request },
    state
  );
const evidenceUI = () =>
  evidenceControls(
    { el, field, row, note, button, details, input, select, change, request },
    info,
    state
  );
const root = byId('app');
const proof = document.documentElement.dataset.surface;
const [workspace, target, preferredVault, arrival] = decodeURIComponent(
  location.hash.slice(1)
).split(':');
const guided = !proof && arrival === 'first' && Boolean(preferredVault);
const decision = proof ? '' : target;
let questions, inbox, reading;
let selection = {};
function report(event, transfer = []) {
  if (!proof) return;
  // No records, labels, values, grants, tokens or DOM references cross this boundary.
  parent.postMessage(
    {
      type: 'ori:workspace-view',
      event,
      design: state.applied || '',
      height: Math.ceil(document.body.getBoundingClientRect().height)
    },
    new URL(location.href).origin,
    transfer
  );
}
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
  reading?.abort();
  inbox?.close();
  inbox = null;
  questions = null;
  selection = {};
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
  const command = {
    workspace,
    vault,
    scope: state.scope,
    revision: state.revision || 0,
    action,
    ...params
  };
  const browser = action === 'browser' ? new AbortController() : null;
  if (browser) reading = browser;
  const result = await fetch(proof ? '/api/workspace-surface' : '/api/workspace-app', {
    method: 'POST',
    credentials: proof ? 'omit' : 'same-origin',
    signal: browser?.signal,
    headers: {
      'Content-Type':
        (proof ? 'text/plain' : 'application/json') + (params.file ? ';profile=local-file' : '')
    },
    cache: 'no-store',
    body: JSON.stringify(proof ? { proof, command } : command)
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
  if (action === 'confirm-record') questions?.saved();
  if (guided && action === 'save' && state.active?.statements) {
    const receipt = el('aside');
    const recap = el('a', 'Review my setup');
    recap.href = '/#private-recap';
    receipt.append(el('strong', 'Statement saved in this Vault. '), recap);
    root.prepend(receipt);
    window.scrollTo(0, 0);
  }
  if (action === 'connection') {
    warn('Saved the reviewed changes in this Vault.');
    revealPrivate(root.querySelector('#source-controls'), report);
  }
  // Long ledgers scroll inside the private frame as well as on Overview.
  // Return to the updated next step, not the old plan editor's scroll offset.
  if (action === 'setup') {
    window.scrollTo(0, 0);
    report('reveal');
    const heading = root.querySelector('.setup h3');
    if (heading) {
      heading.tabIndex = -1;
      requestAnimationFrame(() => heading.focus({ preventScroll: true }));
    }
  }
}
function choose() {
  clear();
  if (proof) {
    root.append(note('Records closed. Reopen from Overview.'));
    report('closed');
    return;
  }
  const list = select(info.vaults.map(v => [v.id, v.name]));
  list.value =
    (preferredVault
      ? info.vaults.find(v => v.id === preferredVault)
      : info.vaults.find(v => !v.automatic)
    )?.id || '';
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
            if (!list.value) return list.focus();
            vault = list.value;
            await change('open');
          },
          true
        )
      )
    );
  if (guided) {
    root.append(
      note(
        'Review a local statement form in Personal HQ. No account will be connected. If you already have a collection here, it will open unchanged.'
      )
    );
    const recap = el('a', 'Review my setup');
    recap.href = '/#private-recap';
    root.append(recap);
  }
  const a = el('a', 'Create or unlock a Vault');
  a.href = '/vaults#vault=' + encodeURIComponent(list.value);
  list.addEventListener('change', () => {
    a.href = '/vaults#vault=' + encodeURIComponent(list.value);
  });
  a.target = '_blank';
  a.rel = 'noopener';
  const tools = row(a, button('Refresh Vaults', start));
  if (!info.vaults.length || !list.value) {
    tools.prepend(
      button('Set up my Vault', async () => {
        const { home, setup } = await import('./personal-vault.js');
        const hq = await home();
        if (!hq) {
          a.focus();
          return warn('Use Create or unlock a Vault, then refresh here.');
        }
        if (!document.getElementById('privateStyle')) {
          const style = el('link');
          style.id = 'privateStyle';
          style.rel = 'stylesheet';
          style.href = '/css/private-home.css';
          document.head.append(style);
        }
        setup(
          hq,
          id =>
            void run(async () => {
              vault = id;
              info = await request('start');
              await change('open');
            }),
          preferredVault
        );
      })
    );
  }
  root.append(tools);
}
async function start() {
  if (proof) vault = target;
  info = await request('start');
  if (proof) {
    state = await request('open');
    if (!state.active) {
      root.replaceChildren(blueprintPanel());
      root.querySelector('details').open = true;
      report('blueprint');
      return;
    }
    draw();
    return;
  }
  byId('title').textContent = info.name;
  byId('back').href = '/workspaces/' + encodeURIComponent(info.slug);
  choose();
}
function compose() {
  const pane = state.active ? details('Change with your assistant') : el('section');
  const goal = el('textarea');
  goal.maxLength = 1200;
  goal.value = state.active
    ? ''
    : guided
      ? 'Track credit card statements manually'
      : info.goal || '';
  goal.placeholder = state.active
    ? 'Add a dashboard, return form and calculate days remaining'
    : 'Track borrowed books with due dates';
  const propose = async (destination = '') => {
    const review = await request('propose', { goal: goal.value, destination });
    showReview(review, goal.value);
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
function layoutDescription(d) {
  const labels = {
    entry: !d.hide_entry && 'Entry form',
    summary: !d.hide_summary && 'Summary',
    dashboard: d.dashboard && 'Dashboard',
    list: 'List'
  };
  const order = (d.order || Object.keys(labels)).map(id => labels[id]).filter(Boolean);
  return `${order.join(' → ')}.${d.compact ? ' Compact rows.' : ''}${d.pending_first ? ' Unfinished entries first.' : ''}`;
}
function showReview(review, requestText = '') {
  const d = review.proposal;
  const pane = el('section');
  pane.append(
    note('PROPOSAL / Nothing applied'),
    ...(requestText ? [el('p', `You asked: ${requestText}`)] : []),
    el('h2', d.collection),
    el(
      'p',
      `Your assistant designs a collection. Ori provides a list, entry form and encrypted storage in ${info.vaults.find(v => v.id === vault).name}. No network access, purchases or schedules. Existing records stay in place.`
    )
  );
  const preview = el('aside');
  if (state.active)
    preview.append(el('p', `Active on Overview: ${layoutDescription(state.active)}`));
  preview.append(el('p', `Proposed on Overview: ${layoutDescription(d)}`));
  if (state.active)
    preview.append(
      note(
        `Changes: ${review.changes?.join(' · ') || 'No view changes'}. Existing fields and linked collections stay in place.`
      )
    );
  if (d.requires?.frequency)
    preview.append(
      el(
        'p',
        `${d.requires.frequency} reminder template · off until you set a local time and grant access.`
      )
    );
  if (d.requires?.statement_columns)
    preview.append(
      el(
        'p',
        `Unbound statement source: ${d.requires.statement_columns.join(', ')}. Teach and test again here.`
      )
    );
  if (d.statements)
    preview.append(
      el(
        'p',
        d.manual_only
          ? 'Reuse local statement reconciliation. Manual entry and local file review. Browser access off.'
          : 'Reuse local statement reconciliation. Manual entry available; optional fictional issuer reads require separate approval. No live accounts or payments.'
      )
    );
  for (const col of d.related || [])
    preview.append(
      note(`${col.name} → ${d.collection} by record ID · ${col.fields.map(f => f.name).join(', ')}`)
    );
  if (d.transactions)
    preview.append(
      note(
        'Accounts → Statements → Transactions · enter manual spending or link posted charges and categorize locally. No automatic imports.'
      )
    );
  preview.append(el('strong', 'Fictional example'));
  if (d.component) preview.append(exampleWindow(d.component));
  for (const [k, v] of Object.entries(review.sample))
    preview.append(el('p', `${k} · ${v || 'Not set'}`));
  if (d.dashboard) preview.append(el('p', 'Dashboard · filter and completion chart'));
  if (d.analysis)
    preview.append(
      note('Grouped charts · local totals with period comparison and source details.')
    );
  if (d.pending_first) preview.append(el('p', 'Show unfinished entries first.'));
  if (d.form) preview.append(el('p', `Form · set ${d.form} to Yes on one selected record`));
  if (d.program)
    preview.append(
      el(
        'p',
        `New calculation · the list cannot compute lead time. Read ${d.program.inputs.join(', ')} only. Output on May 25, 2030: ${review.example}. Normal, missing and invalid input tests passed. No other access. Starts off.`
      ),
      el('pre', d.program.code.join(' → '))
    );
  if (state.active)
    preview.append(
      note(
        `Replaces the current view. Keeps ${state.records?.length || 0} records and corrections, plus ${Object.values(state.children || {}).reduce((n, rows) => n + rows.length, 0)} linked entries. Reminders, calculations and source replay reset to off. Pending source previews are discarded. No access restored.`
      )
    );
  pane.append(preview);
  const editor = details('Edit fields or omit optional items');
  const name = input(d.collection);
  if (d.statements)
    editor.append(
      note(
        'Statement reconciliation requires the listed fields. Edit the collection name or optional views.'
      )
    );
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
    const fixed = d.statements || state.active?.fields.some(old => old.name === f.name);
    for (const c of [label, kind, required]) c.disabled = Boolean(fixed);
    const line = row(field('Field', label), field('Type', kind), field('Required', required));
    if (!fixed) line.append(button('Omit', () => line.remove()));
    controls.push({ line, label, kind, required });
    editor.append(line);
  }
  d.fields.forEach(add);
  const options = {};
  for (const key of ['program', 'dashboard', 'form', 'pending_first'])
    if (d[key]) {
      const box = input('', 'checkbox');
      box.checked = true;
      options[key] = box;
      editor.append(field(`Include ${key.replace('_', ' ')}`, box));
    }
  editor.append(
    row(
      ...(d.statements ? [] : [button('Add field', () => add({ name: '', kind: 'text' }))]),
      button(
        'Review edits',
        async () => {
          const fields = controls
            .filter(c => c.line.isConnected)
            .map(c => ({ name: c.label.value, kind: c.kind.value, required: c.required.checked }));
          showReview(
            await request('propose', {
              proposal: {
                ...d,
                collection: name.value,
                fields,
                ...Object.fromEntries(
                  Object.entries(options)
                    .filter(([, v]) => !v.checked)
                    .map(([k]) => [k, undefined])
                )
              }
            })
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
  const followup = el('textarea');
  followup.placeholder = 'Add a dashboard or change the order';
  followup.maxLength = 1200;
  const refine = button('Update proposal', async () =>
    showReview(await request('propose', { goal: followup.value, proposal: d }), followup.value)
  );
  const changed = () => {
    apply.disabled = true;
    refine.disabled = true;
  };
  editor.addEventListener('input', changed);
  editor.addEventListener('click', event => {
    if (event.target.tagName === 'BUTTON') changed();
  });
  pane.append(
    editor,
    row(apply, button('Cancel', draw)),
    field('Refine this proposal locally', followup),
    refine
  );
  root.replaceChildren(pane);
}
function parentChoices() {
  const parents = state.records || [];
  const name = r => r.values[state.active.fields[0].name] || 'Unnamed';
  const counts = new Map();
  for (const r of parents) counts.set(name(r), (counts.get(name(r)) || 0) + 1);
  return parents.map(r => [
    r.id,
    `${name(r)} · ${r.id.slice(0, 8)}${counts.get(name(r)) > 1 ? ' · Same name — verify ID' : ''}`
  ]);
}
function recordEditor(record, col) {
  const pane = el('section');
  const grid = el('div', null, 'grid');
  const controls = [];
  let parent;
  if (col) {
    parent = select([['', 'Choose one record'], ...parentChoices()], record?.parent || '');
    grid.append(field(`Link to ${state.active.collection} *`, parent));
  }
  for (const f of (col || state.active).fields) {
    if (state.active.statements && f.name === 'Reviewed') continue;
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
    if (
      state.active.statements &&
      f.name === 'Account' &&
      state.setup?.accounts?.length &&
      (!record || record.parent)
    ) {
      const accounts = state.setup.accounts;
      parent = select(
        [['', 'Choose an account'], ...accounts.map(a => [a.id, `${a.name} · ${a.kind}`])],
        record?.parent || ''
      );
      control = parent;
      parent.onchange = () => {
        const account = accounts.find(a => a.id === parent.value);
        for (const [name, item] of controls) {
          if (['Minimum', 'Due date'].includes(name))
            item.closest('label').hidden = account?.kind !== 'Credit cards';
        }
      };
    }
    if (state.active.statements && f.name === 'Period') control.type = 'month';
    if (state.active.statements && record && ['Account', 'Period'].includes(f.name))
      control.disabled = true;
    if (proof && f.name === 'Lent out')
      control = select(
        [
          ['false', 'Borrowed'],
          ['true', 'Lent']
        ],
        value || 'false'
      );
    grid.append(
      field(
        (proof && f.name === 'Lent out' ? 'Direction' : f.name) + (f.required ? ' *' : ''),
        control
      )
    );
    controls.push([f.name, control]);
  }
  if (state.active.statements && parent) parent.onchange();
  pane.append(
    el(
      'h2',
      record ? 'Correct record' : col ? `Add to ${col.name}` : proof ? entryAction() : 'New record'
    ),
    grid,
    note('* Required. Changes stay in this Vault.'),
    row(
      button(
        'Save record',
        () =>
          change('save', {
            id: record?.id,
            collection: col?.name,
            parent: parent?.value,
            values: Object.fromEntries(
              controls.filter(([, c]) => !c.closest('label').hidden).map(([k, c]) => [k, c.value])
            )
          }),
        true
      ),
      button('Cancel', draw)
    )
  );
  root.replaceChildren(pane);
  if (proof) {
    const focus = !record && !col && controls.find(([key]) => key === state.setup?.focus);
    window.requestAnimationFrame(() =>
      (focus?.[1] || grid.querySelector('input:not(:disabled),select:not(:disabled)'))?.focus()
    );
  }
}
function entryAction() {
  const d = state.active;
  if (d.statements) return 'Add statement';
  const noun = d.collection.toLowerCase().replace(/^(borrowed |lent )/, '');
  if (/ies$/.test(noun)) return `Add ${noun.slice(0, -3)}y`;
  return noun.endsWith('s') && !noun.endsWith('ss') ? `Add ${noun.slice(0, -1)}` : 'Add record';
}
function loanSummary(pane, rows, list) {
  const d = state.active;
  const open = rows.filter(r => r.values.Returned !== 'true');
  const twoWays = d.fields.some(f => f.name === 'Lent out');
  const today = new Date();
  const date = offset => {
    const dt = new Date(today);
    dt.setDate(dt.getDate() + offset);
    return [
      dt.getFullYear(),
      String(dt.getMonth() + 1).padStart(2, '0'),
      String(dt.getDate()).padStart(2, '0')
    ].join('-');
  };
  const from = date(0),
    to = date(7);
  const available = open.filter(r => r.values['Due date']);
  const counters = [['Borrowed', open.filter(r => r.values['Lent out'] !== 'true').length]];
  if (twoWays) counters.push(['Lent', open.filter(r => r.values['Lent out'] === 'true').length]);
  if (d.fields.some(f => f.name === 'Due date'))
    counters.push(
      [
        'Due this week',
        available.filter(r => r.values['Due date'] >= from && r.values['Due date'] <= to).length
      ],
      ['Overdue', available.filter(r => r.values['Due date'] < from).length]
    );
  const stats = el('div', null, 'tally');
  for (const [title, n] of counters) {
    const cell = el('div');
    cell.append(el('strong', n), el('span', title));
    stats.append(cell);
  }
  pane.append(stats);
  if (twoWays) {
    const bar = row();
    for (const label of ['All', 'Borrowed', 'Lent']) {
      const tab = button(label, () => {
        for (const b of bar.children) b.setAttribute('aria-pressed', String(b === tab));
        for (const a of list.querySelectorAll('article'))
          a.classList.toggle('other-direction', label !== 'All' && a.dataset.direction !== label);
      });
      tab.setAttribute('aria-pressed', String(label === 'All'));
      bar.append(tab);
    }
    pane.append(bar);
  }
}
function sourceInfo(d) {
  const pane = details('Sources & privacy');
  const targetVault = info.vaults.find(v => v.id === vault);
  const fields = d.fields.filter(f => !d.statements || f.name !== 'Reviewed').map(f => f.name);
  pane.append(
    el('strong', `${info.name} → ${d.collection} · ${targetVault.name}`),
    el('p', `Manual entry · ${fields.join(', ')}`),
    note(
      'Only this unlocked Vault. Saved records are encrypted locally. No files or values go to chat, memory or a model. Lock the Vault to close private views.'
    )
  );
  if (!d.name) {
    pane.id = 'source-controls';
    pane.append(
      connectionPanel(
        { el, field, row, note, button, input, select, request, change, report },
        state,
        proof
      )
    );
    if (
      proof &&
      (state.browser ||
        (!d.manual_only && (d.statements || d.fields.some(f => f.name === 'Returned'))))
    ) {
      pane.append(
        browserPanel(
          { el, field, row, note, button, select, request, change, report },
          state,
          info.browser_available && !d.manual_only
        )
      );
    }
    if (d.statements && !d.manual_only)
      pane.append(note('Fictional portal · Statements only. No live sign-in or payments.'));
  }
  pane.append(
    fileControls(
      { el, field, row, note, button, input, select, request, change },
      state,
      d,
      d.name ? parentChoices() : []
    )
  );
  return pane;
}
function records(col) {
  const pane = el('section');
  const d = col ? { ...col, collection: col.name } : state.active;
  const parents = new Map(col ? parentChoices() : []);
  const rows = [...((col ? state.children?.[col.name] : state.records) || [])];
  if (d.pending_first) {
    const key = d.fields.find(f => f.kind === 'check')?.name;
    rows.sort((a, b) => Number(a.values[key] === 'true') - Number(b.values[key] === 'true'));
  }
  const entry = row(
    button(
      col ? `Add to ${col.name}` : proof ? entryAction() : 'Add record',
      () => recordEditor(null, col),
      true
    )
  );
  const summary = el('div');
  const dashboard = el('div');
  const list = el('div');
  pane.append(el('h2', d.collection), sourceInfo(d));
  if (col && !parents.size)
    pane.append(note(`Add a record in ${state.active.collection} first. Links need a record ID.`));
  if (!proof) pane.append(entry);
  if (proof && d.statements) {
    const stats = el('div', null, 'tally');
    const known = rows.filter(r => r.values.Balance && (r.deposit || r.values['Due date']));
    for (const [label, value] of [
      ['Statements', rows.length],
      ['To review', rows.filter(r => r.values.Reviewed !== 'true').length],
      ['Missing fields', rows.length - known.length],
      ...(!d.deposits_only
        ? [
            [
              'Transactions incomplete',
              rows.filter(r => !r.deposit && !state.facts[r.id].coverage.basis).length
            ]
          ]
        : [])
    ]) {
      const cell = el('div');
      cell.append(el('strong', value), el('span', label));
      stats.append(cell);
    }
    summary.append(note('All statement months'), stats);
    // Safety information isn't a customizable section.
    if (!d.deposits_only)
      pane.append(
        note('Payment and review are separate. Only issuer-confirmed postings reduce what is owed.')
      );
  } else if (proof && !col && d.fields.some(f => f.name === 'Returned'))
    loanSummary(summary, rows, list);
  else if (proof) {
    const stats = el('div', null, 'tally');
    const cell = el('div');
    cell.append(el('strong', rows.length), el('span', d.collection));
    stats.append(cell);
    summary.append(stats);
  }
  const reports = reportControls({ el, field, row, note, button, details, input, select }, state);
  if (d.component) {
    const inputs = rows
      .filter(r => !r.deposit)
      .map(r => ({
        date: r.values[d.component.date],
        label: d.statements
          ? `${r.values.Account} · ${r.values.Period} · ${r.source}`
          : r.values[d.fields[0].name] || 'Unnamed',
        value: d.statements ? state.facts[r.id].remaining : 1
      }));
    summary.append(windowView(d.component, inputs));
  }
  if (d.statements)
    summary.append(
      reports.statements(selection, next => {
        selection = next;
      })
    );
  else if (state.active.analysis)
    summary.append(reports.grouped(d, classifiedRows(state, rows), parents));
  if (d.dashboard) {
    const filter = input('', 'search');
    const key = d.fields.find(f => f.kind === 'check')?.name;
    filter.oninput = () => {
      for (const a of pane.querySelectorAll('article'))
        a.hidden = !a.textContent.toLowerCase().includes(filter.value.toLowerCase());
    };
    dashboard.append(field('Filter records', filter));
    if (key && rows.length) {
      const meter = el('meter');
      meter.max = rows.length;
      meter.value = rows.filter(r => r.values[key] === 'true').length;
      dashboard.append(
        row(
          el(
            'span',
            `${d.statements ? 'All statement months · ' : ''}${key}: ${meter.value} of ${rows.length}`
          ),
          meter
        )
      );
    }
  }
  const sections = {
    entry: proof && !d.hide_entry && entry,
    summary:
      (proof ? !d.hide_summary : d.component || d.statements || state.active.analysis) && summary,
    dashboard: d.dashboard && dashboard,
    list
  };
  for (const name of d.order || Object.keys(sections)) {
    if (!sections[name]) continue;
    sections[name].dataset.section = name;
    pane.append(sections[name]);
  }
  if (proof && d.pending_first) list.append(note('Unfinished entries first'));
  if (!rows.length)
    list.append(
      el(
        'p',
        proof
          ? d.hide_entry
            ? 'No entries. Use Customize layout to show the entry form.'
            : d.statements && d.transactions
              ? 'Add a statement first, then add a manual transaction under it.'
              : 'Add your first entry here. Nothing from the preview was saved.'
          : 'No records yet. Start with one entry.'
      )
    );
  for (const record of rows) {
    const article = el('article');
    article.dataset.decision = record.id;
    article.dataset.direction = record.values['Lent out'] === 'true' ? 'Lent' : 'Borrowed';
    const grid = el('div', null, 'grid');
    if (col)
      article.append(
        el(
          'strong',
          `↳ ${state.active.collection} · ${parents.get(record.parent) || 'Missing link — correct this record'}`
        )
      );
    else if (d.related?.length) {
      article.append(
        note(
          `Record ${record.id.slice(0, 8)} · ` +
            d.related
              .map(
                child =>
                  `${child.name}: ${(state.children?.[child.name] || []).filter(r => r.parent === record.id).length}`
              )
              .join(' · ')
        )
      );
    }
    for (const f of d.fields) {
      if (record.deposit && ['Minimum', 'Due date'].includes(f.name)) continue;
      const cell = el('div');
      let value = record.values[f.name];
      if (f.kind === 'link' && value)
        value = Object.values(rows.find(r => r.id === value)?.values || {}).join(' · ');
      if (proof && f.kind === 'check')
        value = f.name === 'Lent out' ? article.dataset.direction : value === 'true' ? 'Yes' : 'No';
      cell.append(
        el('small', proof && f.name === 'Lent out' ? 'Direction' : f.name),
        el('div', value || 'Missing', 'value')
      );
      grid.append(cell);
    }
    let fields = grid;
    if (proof && d.compact) {
      const key = d.fields.find(f => f.kind === 'check');
      const label = record.values[d.fields[0].name] || 'View entry';
      fields = details(
        key ? `${label} · ${key.name}: ${record.values[key.name] === 'true' ? 'Yes' : 'No'}` : label
      );
      fields.append(grid);
    }
    article.append(
      fields,
      note(
        `${record.source} · ${new Date(record.updated).toLocaleString()}${record.corrected ? ' · Corrected' : ''}`
      ),
      row(
        ...(['Manual', 'PDF', 'CSV', 'Browser'].includes(record.source) || !d.statements
          ? [button('Correct', () => recordEditor(record, col))]
          : []),
        button('Delete', () => {
          if (proof) {
            if (article.querySelector('[data-delete-confirm]')) return;
            const confirmation = row(
              note('Permanently delete this entry? Rollback cannot restore it.'),
              button('Delete permanently', () =>
                change('delete', { id: record.id, collection: col?.name })
              ),
              button('Keep entry', () => confirmation.remove())
            );
            confirmation.dataset.deleteConfirm = '';
            article.append(confirmation);
            return;
          }
          if (window.confirm('Delete this record permanently? Rollback cannot restore it.'))
            return change('delete', { id: record.id, collection: col?.name });
        })
      )
    );
    if (record.history?.length) {
      const latest = record.history[0];
      const history = details(
        `Source history · ${latest.source} · last accepted ${new Date(latest.when).toLocaleString()}`
      );
      history.append(
        note(
          'Last eight imports · acceptance time is not proof of freshness. No background refresh.'
        )
      );
      for (const event of record.history)
        history.append(
          note(
            `${new Date(event.when).toLocaleString()} · ${event.source} · ${event.coverage}${event.partial ? ' · Incomplete coverage' : ''}${event.conflict ? ' · Check conflicts or duplicates' : ''}`
          )
        );
      if (latest.partial || latest.conflict)
        article.append(
          el(
            'strong',
            [
              latest.partial ? 'Partial import' : '',
              latest.conflict ? 'Conflicts or duplicates at import' : ''
            ]
              .filter(Boolean)
              .join(' · ')
          )
        );
      article.append(history);
    }
    if (record.evidence) evidenceUI().evidence(article, record);
    else {
      if (state.labels?.[record.id])
        article.append(el('strong', describeRule(state, state.labels[record.id])));
      article.append(preferences().teach(record, null, col?.name));
    }
    const result = (state.results || state.calculated)?.[record.id];
    if (result) article.append(el('strong', result));
    const key = d.form;
    if (key && record.values[key] !== 'true') {
      const form = details(key === 'Returned' ? 'Return form' : `Complete ${key}`);
      form.append(
        el('p', `Set ${key} to Yes for this entry only.`),
        button(`Mark ${key.toLowerCase()}`, () => change('complete', { id: record.id }), true)
      );
      article.append(form);
    }
    list.append(article);
  }
  return pane;
}
function routine() {
  const r = state.routine;
  const pane = details(
    'Reminder routine · ' +
      (r?.paused ? 'paused' : r?.waiting ? 'waiting for approval' : r?.mode || 'off')
  );
  if (r?.id && r.id === decision) {
    pane.open = true;
    pane.dataset.decision = decision;
  }
  const mode = select(
    [
      ['off', 'Off'],
      ['ask', 'Ask each time'],
      ['automatic', 'Automatic within approved limits']
    ],
    r?.mode || 'off'
  );
  const findings = input('', 'checkbox');
  findings.checked = !!r?.findings;
  const at = input(r?.at || '09:00', 'time');
  const zone = input(r?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const frequency = select(
    [
      ['day', 'Daily'],
      ['month', 'First of each month']
    ],
    (r?.monthly ?? state.active.requires?.frequency === 'monthly') ? 'month' : 'day'
  );
  pane.append(
    el(
      'p',
      'Check due or unreviewed entries and post private decision links to Personal HQ. Only automatic calculations can run. Sources always require a separate supervised read. A locked Vault or paused workspace blocks the run.'
    ),
    row(
      field('Routine access', mode),
      field('Trigger', frequency),
      field('Time', at),
      field('Time zone', zone)
    ),
    field('Include open activity findings in private reminders', findings),
    button('Save routine', () =>
      change('schedule', {
        values: { findings: findings.checked ? 'include' : 'off' },
        mode: mode.value,
        at: at.value,
        zone: zone.value,
        monthly: frequency.value === 'month'
      })
    )
  );
  for (const [i, issuer] of info.issuers.entries()) {
    const p = state.sources?.[issuer.account];
    if (p) pane.append(note(`Source ${i + 1} · ${p.account} · ${p.mode}`));
  }
  if (r) {
    pane.append(
      note(
        r.paused
          ? 'Paused · no scheduled runs'
          : `Next: ${new Date(r.next).toLocaleString(undefined, { timeZone: r.zone })} · ${r.zone}`
      ),
      row(
        button(r.paused ? 'Resume' : 'Pause', () => change(r.paused ? 'resume' : 'pause')),
        button('Cancel pending run', () => change('cancel'))
      )
    );
    if (!r.paused)
      pane.append(button(r.waiting ? 'Approve this run' : 'Run now', () => change('run'), true));
  }
  if (state.pending)
    pane.append(note('Follow-up sync pending. Check Personal HQ and Vault access.'));
  for (const run of state.runs || [])
    pane.append(note(`${new Date(run.when).toLocaleString()} · ${run.summary.join(' / ')}`));
  return pane;
}
function blueprintPanel() {
  const panel = details(state.active ? 'Private blueprint' : 'Try a private blueprint');
  const data = el('textarea');
  data.autocomplete = 'off';
  data.maxLength = 16384;
  data.spellcheck = false;
  if (state.active) {
    data.readOnly = true;
    panel.append(
      el(
        'p',
        'Only standard labels, reviewed calculations, views and unbound requirements can be copied. No records, access, schedules or account details.'
      ),
      button('Inspect reusable design', async () => {
        const out = await request('package');
        data.value = out.package;
        data.select();
      }),
      field('Blueprint · copy to another blank workspace', data)
    );
  } else {
    panel.append(
      el(
        'p',
        'Paste a version 1 design. Ori tests it with fictional data before review. Sources must be taught again and automation starts off.'
      ),
      field('Private blueprint', data),
      button('Test and review design', async () =>
        showReview(await request('unpack', { package: data.value }))
      )
    );
  }
  return panel;
}
async function verify() {
  try {
    if ((await request('access')).revision === state.revision) return true;
  } catch {
    // No cached answers after a failed access check.
  }
  if (vault) choose();
  return false;
}
function draw() {
  byId('close').hidden = false;
  root.replaceChildren();
  if (proof && state.active) {
    questions = operations(
      {
        el,
        row,
        input,
        field,
        select,
        button,
        details,
        note,
        run,
        verify,
        selection: () => selection,
        change,
        report,
        request,
        choose
      },
      state
    );
    root.append(questions.area);
  }
  if (!proof) root.append(note(`LOCAL ONLY / Revision ${state.revision}`));
  if (state.setup && state.active) {
    root.append(
      setupPanel(
        {
          el,
          field,
          row,
          note,
          button,
          details,
          input,
          select,
          change,
          entry: entryAction(),
          edit: recordEditor
        },
        state
      )
    );
  }
  if (state.active)
    root.append(
      preferences().panel(),
      findingControls(
        { el, note, button, row, details, change, request, report: proof ? report : undefined },
        state
      )
    );
  if (proof && state.active) root.append(records());
  if (state.active?.program) {
    const program = state.active.program;
    const panel = details('Calculation · ' + state.tool_mode);
    panel.append(
      el('p', `Days remaining · uses ${program.inputs.join(', ')}. Missing data is not zero.`),
      el('pre', program.code.join(' → '))
    );
    const mode = select(
      [
        ['off', 'Off'],
        ['ask', 'Ask each time'],
        ['automatic', 'Automatic within this app']
      ],
      state.tool_mode
    );
    panel.append(
      row(
        field('Calculation access', mode),
        button('Save access', () => change('tool', { mode: mode.value }))
      )
    );
    if (state.tool_mode !== 'off')
      panel.append(button('Calculate now', () => change('calculate'), true));
    root.append(panel);
  }
  if (state.active) {
    root.append(routine());
    if (!proof) root.append(records());
    for (const col of state.active.related || []) root.append(records(col));
  }
  if (state.active?.statements && !state.active.manual_only) root.append(evidenceUI().sources());
  if (decision) {
    const target = Array.from(root.querySelectorAll('[data-decision]')).find(
      n => n.dataset.decision === decision
    );
    if (!state.wanted?.[decision])
      root.prepend(
        note('No pending decision here. Check the selected Vault or return to Personal HQ.')
      );
    else if (target) {
      const heading = el('strong', 'Needs your review');
      if (target.matches('details')) target.querySelector('summary').after(heading);
      else target.prepend(heading);
      revealPrivate(target);
    }
  }
  if (!proof) root.append(compose());
  root.append(blueprintPanel());
  if (state.previous)
    root.append(button('Review rollback', async () => showReview(await request('rollback'))));
  if (proof) {
    root.append(
      note(`Encrypted locally · version ${state.revision}`),
      button('Close records', choose)
    );
    if (state.active && !inbox) {
      // Transfer the port to a specific origin. No private text is broadcast
      // to a WindowProxy (which could navigate away from the trusted page).
      const { port1, port2 } = new MessageChannel();
      inbox = port1;
      inbox.onmessage = ({ data }) => {
        if (inbox !== port1) return;
        if (data?.reset) {
          questions?.reset();
          return;
        }
        if (busy || !questions?.area.isConnected) {
          warn('Finish the open form or operation, then ask again. Nothing sent to chat.');
          return;
        }
        if (typeof data?.text === 'string') void run(() => questions.ask(data.text));
      };
      report('active', [port2]);
    } else report(state.active ? 'active' : 'blueprint');
  }
}
byId('close').onclick = choose;
async function checkAccess() {
  if (!vault || busy) return;
  const version = epoch;
  try {
    const current = await request('access');
    if (!busy && current.revision !== state.revision) {
      questions?.reset();
      root.querySelector('.browser-reader')?.remove();
      warn('Updated elsewhere. Close and reopen to see changes.');
    }
  } catch {
    if (version === epoch) choose();
  }
}
if (proof) new ResizeObserver(() => report('resize')).observe(document.body);
if (!proof && window.BroadcastChannel) {
  const locks = new BroadcastChannel('ori-vault-lock');
  locks.onmessage = event => {
    if (vault && event.data === vault) choose();
  };
} else if (!proof) {
  window.addEventListener('storage', event => {
    if (vault && event.key === 'ori.vault.lock' && event.newValue === vault) choose();
  });
}
window.setInterval(checkAccess, 3000);
window.addEventListener('focus', checkAccess);
window.addEventListener('pagehide', clear);
window.addEventListener('pageshow', e => {
  if (e.persisted) location.reload();
});
window.addEventListener('hashchange', () => location.reload());
run(start);
