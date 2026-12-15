// Deliberately no record input, network calls or messages to the records frame.
// The guide supplies a definition and a brief. Examples exist only on this sheet.
export function fictionalRows(design, brief) {
  const count =
    design.statements && brief?.scope?.find(item => item.name === 'Credit cards')?.count;
  const loans = design.fields.some(f => f.name === 'Returned');
  const music = /music|song|track|mix/i.test(design.collection);
  const names = loans
    ? ['The Glass Orchard', 'Notes on Rain', 'Distant Shores']
    : music
      ? ['Northbound', 'Slow Signal', 'Daybreak']
      : ['Example A', 'Example B', 'Example C'];
  const key = design.fields.find(f => f.kind === 'check')?.name;
  const rows = Array.from({ length: count || 3 }, (_, i) => {
    const sample = {
      text: 'Example',
      date: `2030-06-${String((i % 24) + 1).padStart(2, '0')}`,
      check: i % 3 === 0 ? 'Yes' : 'No',
      number: String(12 + i),
      link: 'Not set'
    };
    const labels = {
      Account: `Card ${i + 1}`,
      Period: '2030-06',
      Balance: `${120 + i * 35}.00`,
      'Lent out': i === 1 ? 'Lent' : 'Borrowed',
      Status: music ? ['Mixing', 'Writing', 'Recording'][i] : 'In progress'
    };
    return Object.fromEntries(
      design.fields.map(({ name, kind }, index) => [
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
    for (const { name } of design.fields) {
      const cell = el('span');
      cell.append(el('small', name === 'Lent out' ? 'Direction' : name), row[name]);
      line.append(cell);
    }
    list.append(line);
  }
  if (rows.length > 5) list.append(el('small', `Showing 5 of ${rows.length} examples`));
  return list;
}

function sheet(design, brief) {
  const rows = fictionalRows(design, brief);
  const key = design.fields.find(f => f.kind === 'check')?.name;
  const content = el('div', null, 'design-sheet');
  const count = rows.filter(row => row[key] === 'Yes').length;
  const summary = el('div', null, 'design-totals');
  for (const [value, label] of [
    [rows.length, design.collection],
    ...(key
      ? [
          [rows.length - count, design.statements ? 'To review' : 'Unfinished'],
          [count, key]
        ]
      : [])
  ]) {
    const cell = el('div');
    cell.append(el('strong', value), label);
    summary.append(cell);
  }
  content.append(summary);
  if (design.dashboard) content.append(el('p', '⌕   Filter records', 'design-search'));
  content.append(
    el('h3', design.statements ? 'Card list' : `${design.collection} list`),
    examples(design, rows),
    el(
      'p',
      `＋ ${design.statements ? 'Add statement' : 'New entry'} · ${design.fields
        .filter(f => f.name !== 'Reviewed' || !design.statements)
        .map(f => f.name)
        .join(' / ')}`
    )
  );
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
    top = 0;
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
  view.onclose = fit;
  return {
    dispose,
    update(design, brief, body) {
      body.append(open);
      scroll.replaceChildren(sheet(design, brief));
      fit();
      if (!narrow) view.scrollIntoView({ block: 'nearest' });
    }
  };
}
