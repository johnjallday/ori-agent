// Deliberately no record input, network calls or messages to the records frame.
// The guide supplies a definition and a brief. Examples exist only on this sheet.
import { exampleWindow } from './workspace-app-window.js';

export function fictionalRows(design, brief) {
  const labelsByKind = new Map([
    ['Credit cards', 'Card'],
    ['Checking accounts', 'Checking'],
    ['Savings accounts', 'Savings'],
    ['Bank accounts', 'Bank account']
  ]);
  const accounts = ((design.statements && brief?.scope) || []).flatMap(({ name, count }) => {
    const label = labelsByKind.get(name);
    if (!label || (design.deposits_only && name === 'Credit cards')) return [];
    return Array.from({ length: count || 1 }, (_, i) => `${label} ${i + 1}`);
  });
  const loans = design.fields.some(f => f.name === 'Returned');
  const music = /music|song|track|mix/i.test(design.collection);
  const names = loans
    ? ['The Glass Orchard', 'Notes on Rain', 'Distant Shores']
    : music
      ? ['Northbound', 'Slow Signal', 'Daybreak']
      : ['Example A', 'Example B', 'Example C'];
  const key = design.fields.find(f => f.kind === 'check')?.name;
  const rows = Array.from({ length: accounts.length || 3 }, (_, i) => {
    const sample = {
      text: 'Example',
      date: `2030-06-${String((i % 24) + 1).padStart(2, '0')}`,
      check: i % 3 === 0 ? 'Yes' : 'No',
      number: String(12 + i),
      link: 'Not set'
    };
    const labels = {
      Account: accounts[i] || `Account ${i + 1}`,
      Period: '2030-06',
      Balance: `${120 + i * 35}.00`,
      'Lent out': i === 1 ? 'Lent' : 'Borrowed',
      Status: music ? ['Mixing', 'Writing', 'Recording'][i] : 'In progress'
    };
    return Object.fromEntries(
      design.fields
        .filter(
          f =>
            !design.statements ||
            !accounts.length ||
            accounts[i].startsWith('Card ') ||
            !['Due date', 'Minimum'].includes(f.name)
        )
        .map(({ name, kind }, index) => [
          name,
          Object.hasOwn(labels, name)
            ? labels[name]
            : index === 0 && kind === 'text'
              ? names[i]
              : sample[kind]
        ])
    );
  });
  if (design.pending_first && key)
    rows.sort((a, b) => Number(a[key] === 'Yes') - Number(b[key] === 'Yes'));
  return rows;
}

function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

function examples(design, rows) {
  const list = el('div', null, 'design-examples');
  for (const row of rows.slice(0, 5)) {
    const line = el('div');
    for (const [i, { name, kind }] of design.fields.entries()) {
      if (!Object.hasOwn(row, name) || (design.compact && i && kind !== 'check')) continue;
      const cell = el('span');
      cell.append(el('small', name === 'Lent out' ? 'Direction' : name), row[name]);
      line.append(cell);
    }
    list.append(line);
  }
  if (rows.length > 5) list.append(el('small', `Showing 5 of ${rows.length} examples`));
  return list;
}

export function sectionNames(d) {
  return {
    entry: 'Entry form',
    summary: 'Summary',
    dashboard: 'Dashboard',
    list: d.statements && !d.deposits_only ? 'Card list' : `${d.collection} list`
  };
}

export function visibleSections(d) {
  return (d.order || Object.keys(sectionNames(d))).filter(
    id => id === 'list' || (id === 'dashboard' ? d.dashboard : !d[`hide_${id}`])
  );
}

function button(title, run) {
  const b = el('button', title);
  b.type = 'button';
  b.onclick = run;
  return b;
}

function samples(design, brief) {
  const rows = fictionalRows(design, brief);
  const key = design.fields.find(f => f.kind === 'check')?.name;
  const count = rows.filter(row => row[key] === 'Yes').length;
  const summary = el('div', null, 'design-totals');
  const counts = [[rows.length, design.collection]];
  if (design.statements) counts.push([rows.length - count, 'To review'], [0, 'Incomplete']);
  if (key === 'Returned') {
    counts.length = 0;
    const lent = rows.filter(row => row['Lent out'] === 'Lent' && row.Returned === 'No').length;
    counts.push([rows.length - count - lent, 'Borrowed']);
    if (lent) counts.push([lent, 'Lent']);
    if (design.fields.some(f => f.name === 'Due date'))
      counts.push([1, 'Due this week'], [0, 'Overdue']);
  }
  for (const [value, label] of counts) {
    const cell = el('div');
    cell.append(el('strong', value), label);
    summary.append(cell);
  }
  if (design.analysis) {
    summary.append(
      el(
        'strong',
        design.statements
          ? 'Spending by category · manual entries and linked postings'
          : 'Grouped chart · recorded entries'
      )
    );
    for (const [name, value] of [
      ['Example A', 12],
      ['Example B', 6]
    ]) {
      const bar = el('meter');
      bar.max = 12;
      bar.value = value;
      summary.append(el('span', `${name} · ${value}`), bar);
    }
  }
  if (design.component) summary.append(exampleWindow(design.component));
  const dashboard = el('div');
  dashboard.append(el('div', '⌕   Filter records', 'design-search'));
  if (key) {
    const meter = el('meter');
    meter.max = rows.length;
    meter.value = count;
    dashboard.append(`${key}: ${count} of ${rows.length} `, meter);
  }
  const entry = el(
    'div',
    `＋ ${design.statements ? 'Add statement' : 'New entry'} · ${design.fields
      .filter(f => f.name !== 'Reviewed' || !design.statements)
      .map(f => (f.name === 'Lent out' ? 'Direction' : f.name))
      .join(' / ')}`
  );
  const list = examples(design, rows);
  for (const col of design.related || []) {
    list.append(
      el('h4', `${design.collection} → ${col.name}`),
      el('p', `Example A · linked by record ID · ${col.fields.map(f => f.name).join(' / ')}`)
    );
  }
  if (design.transactions)
    list.append(
      el('h4', 'Accounts → Statements → Transactions'),
      el(
        'p',
        `${rows[0].Account} · June → Example shop · 12.00 · Manual · Uncategorized. No new source or import.`
      )
    );
  if (design.pending_first) list.prepend(el('small', 'Unfinished entries first'));
  return { entry, summary, dashboard, list };
}

function sheet(d, brief, selected, select, edit) {
  const content = el('div', null, 'design-sheet');
  const names = sectionNames(d);
  const order = visibleSections(d);
  const sample = samples(d, brief);
  let dragging;
  for (const [index, id] of order.entries()) {
    const section = el('div', null, 'design-block');
    section.dataset.section = id;
    const title = button(names[id], () => select(id));
    title.className = 'design-handle';
    title.setAttribute('aria-pressed', String(selected === id));
    title.draggable = Boolean(edit);
    title.ondragstart = event => {
      dragging = id;
      event.dataTransfer.setData('text/plain', id);
      event.dataTransfer.effectAllowed = 'move';
    };
    title.ondragend = () => {
      dragging = null;
    };
    section.ondragover = event => {
      if (!dragging || dragging === id) return;
      event.preventDefault();
      section.dataset.drop = order.indexOf(dragging) < index ? 'after' : 'before';
    };
    section.ondragleave = event => {
      if (!section.contains(event.relatedTarget)) delete section.dataset.drop;
    };
    section.ondrop = event => {
      event.preventDefault();
      if (dragging && dragging !== id)
        edit({ section: dragging, op: section.dataset.drop, target: id });
      delete section.dataset.drop;
    };
    section.append(title);
    if (selected === id && edit) {
      const tools = el('div', null, 'design-tools');
      const option = (label, op, target) => {
        const choice = button(label, () => edit({ section: id, op, target }));
        if (op === 'compact' || op === 'detailed') choice.dataset.sample = op;
        tools.append(choice);
      };
      if (index) option('Move up', 'before', order[index - 1]);
      if (index < order.length - 1) option('Move down', 'after', order[index + 1]);
      if (id !== 'list') option(`Hide ${names[id].toLowerCase()}`, 'hide');
      else {
        option(d.compact ? 'Show all fields' : 'Compact rows', d.compact ? 'detailed' : 'compact');
        if (d.fields.some(f => f.kind === 'check'))
          option(
            d.pending_first ? 'Original order' : 'Unfinished first',
            d.pending_first ? 'original' : 'pending'
          );
      }
      section.append(tools);
    }
    section.append(sample[id]);
    content.append(section);
  }
  if (edit) {
    const hidden = el('div', null, 'design-tools');
    for (const id of Object.keys(names)) {
      if (order.includes(id)) continue;
      const choice = button(`Show ${names[id].toLowerCase()}`, () =>
        edit({ section: id, op: 'show' })
      );
      choice.dataset.sample = id;
      hidden.append(choice);
    }
    if (hidden.childNodes.length) content.prepend(hidden);
  }
  return content;
}

// Keep the same scroller when moving between the conversation and the sheet.
// The drawer is resizable, so a viewport breakpoint alone isn't enough.
export function createPreview(id, card) {
  const panel = card.closest('#personalAssistantPanel');
  const host = [...document.querySelectorAll('.workspace-design-slot')].find(
    slot => slot.dataset.workspace === id
  );
  if (!host || !panel) return;
  const view = el('dialog', null, 'design-preview');
  view.setAttribute('aria-label', 'Fictional workspace preview');
  const header = el('div', null, 'design-preview-bar');
  const back = el('button', 'Back to chat');
  const open = el('button', 'Open preview', 'modern-btn modern-btn-secondary');
  const scroll = el('div', null, 'design-preview-scroll');
  header.append(el('strong', 'Fictional preview'), back);
  view.append(header, scroll);
  host.prepend(view);
  let narrow,
    top = 0,
    chatTop = 0;
  const transcript = document.getElementById('personalAssistantScroll');
  function fit() {
    if (!card.isConnected || !host.isConnected) return dispose();
    if (view.matches(':modal')) return;
    const width = panel.hidden
      ? host.clientWidth
      : panel.getBoundingClientRect().left - host.getBoundingClientRect().left - 20;
    narrow = width < 390;
    view.style.setProperty('--sheet-width', `${Math.max(0, width)}px`);
    view.open = !narrow;
    back.hidden = !narrow;
    open.textContent = narrow ? 'Open preview' : 'Go to preview';
  }
  const resize = new ResizeObserver(fit);
  resize.observe(host);
  resize.observe(panel);
  const removed = new MutationObserver(() => {
    if (!card.isConnected || !view.isConnected) dispose();
  });
  removed.observe(document.body, { childList: true, subtree: true });
  function dispose() {
    resize.disconnect();
    removed.disconnect();
    if (view.matches(':modal')) view.close();
    view.remove();
    open.remove();
  }
  open.onclick = () => {
    if (narrow) {
      chatTop = transcript?.scrollTop || 0;
      view.showModal();
      scroll.scrollTop = top;
    } else {
      view.scrollIntoView({ block: 'nearest' });
      view.focus({ preventScroll: true });
    }
  };
  scroll.onscroll = () => {
    top = scroll.scrollTop;
  };
  back.onclick = () => view.close();
  view.onclose = () => {
    if (!view.isConnected) return;
    fit();
    open.focus({ preventScroll: true });
    if (transcript) transcript.scrollTop = chatTop;
  };
  let selected;
  const message = el('div', '', 'design-caption');
  message.setAttribute('role', 'status');
  const history = el('div', null, 'design-tools');
  header.insertBefore(history, back);
  const context = el('span', '', 'design-referent');
  header.after(message);
  return {
    dispose,
    get selection() {
      return selected;
    },
    warn(text) {
      message.textContent = text;
    },
    update(draft, body, change, travel, visual) {
      const design = draft.proposal || draft.preview;
      const names = sectionNames(design);
      const edit = draft.proposal ? change : null;
      body.append(open, context);
      history.replaceChildren();
      if (edit) {
        for (const [mode, label] of [
          ['undo', 'Undo'],
          ['redo', 'Redo']
        ]) {
          const b = button(label, () => travel(mode));
          b.disabled = !draft[`can_${mode}`];
          history.append(b);
        }
      }
      function render(id, focus) {
        selected = visibleSections(design).includes(id) ? id : null;
        context.textContent = selected && edit ? `Selected: ${names[selected]}` : '';
        message.textContent = !edit
          ? 'Answer in chat to start editing.'
          : selected
            ? `Selected: ${names[selected]}`
            : 'Select a section to edit, or drag its heading to move it.';
        const y = scroll.scrollTop;
        scroll.replaceChildren(
          sheet(design, draft.brief, selected, next => render(next, true), edit)
        );
        scroll.scrollTop = y;
        if (focus) {
          const target =
            scroll.querySelector('[aria-pressed="true"]') || scroll.querySelector('button');
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: 'nearest' });
          if (selected && target.offsetTop > scroll.scrollTop + scroll.clientHeight / 2) {
            target.scrollIntoView({ block: 'center', container: 'nearest' });
          }
        }
      }
      fit();
      render(draft.affected || selected, visual);
      if (draft.affected) {
        const label = names[draft.affected];
        message.textContent = selected ? `Updated: ${label} · selected` : `Hidden: ${label}`;
        if (!visual && !narrow)
          scroll.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
      } else if (!narrow) view.scrollIntoView({ block: 'nearest' });
    }
  };
}
