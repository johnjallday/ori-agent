import { downloadsAnswer } from './downloads-answer.js';

const labels = { later: 'Decide later', keep: 'Keep here', trash: 'Move to Trash…' };
const original = row => ({ path: row.meta.path, selection: row.meta.moveSelection });
export function destinationLabel(choice) {
  return typeof choice === 'string'
    ? labels[choice]
    : [choice.label, choice.folder, choice.new_folder].filter(Boolean).join(' / ');
}
export function batchItems(rows, choices, approved) {
  return rows.map(row => {
    const choice = choices.get(row) || 'later';
    if (typeof choice === 'string') return { ...original(row), decision: choice };
    if (choice.new_folder && !approved.has(choice)) return { ...original(row), decision: 'later' };
    return {
      ...original(row),
      decision: 'move',
      into: choice.into,
      folder: choice.folder,
      destination: choice.selection,
      ...(choice.new_folder ? { new_folder: choice.new_folder, create: true } : {})
    };
  });
}
export function receiptText(receipt) {
  const count = result =>
    receipt.outcomes.filter(o => o.result === result && o.undo !== 'back').length;
  return `${count('moved')} moved · ${count('kept')} kept · ${count('trashed')} trashed`;
}

export function inboxBatches({
  node,
  button,
  view,
  request,
  back,
  load,
  refresh,
  link,
  places,
  ticketButton
}) {
  const call = (action, body = {}) => request({ action, ...body });
  const links = [{ dir_id: link, name: 'Downloads' }, ...places];
  function controls(host, rows, visible, hidden) {
    if (rows.length === 2) host.append(button('Compare', () => compare(rows)));
    if (rows.length > 200) {
      host.append(node('span', 'Select up to 200 files per batch.'));
      return;
    }
    if (!rows.length) return;
    host.append(
      button('Move to…', () => edit(rows, hidden, 'later'), 'dm-primary'),
      button('Keep here', () => edit(rows, hidden, 'keep')),
      button('Decide later', () => back('Still pending. Nothing changed.')),
      button(labels.trash, () => edit(rows, hidden, 'trash'), 'dm-trash')
    );
  }
  async function compare(rows) {
    const { panel, status, current } = view('Compare locally');
    status.textContent = 'Comparing bytes on this Mac…';
    for (const row of rows) panel.append(node('strong', row.label, 'dm-path'));
    panel.append(
      node(
        'p',
        'Only these two files are read, up to 32 MiB each. Nothing is sent to the lead or discarded.',
        'dm-note'
      )
    );
    const result = await call('compare', { items: rows.map(original) }).catch(() => null);
    if (current())
      status.textContent =
        { identical: 'Identical contents', different: 'Different contents' }[result?.comparison] ||
        'Inconclusive. Check access, size and whether a file changed.';
  }
  function edit(rows, hidden, initial) {
    const choices = new Map(rows.map(row => [row, initial]));
    const approved = new Set();
    const destinations = [];
    const reasons = new Map();
    const scope = `${rows.length} file${rows.length === 1 ? '' : 's'}${hidden ? ` · ${hidden} hidden by filters` : ''}`;
    const title = 'Review batch';
    function draw() {
      const { panel, status, footer, current } = view(title);
      status.textContent =
        scope + ' · Keep here marks a file reviewed. Decide later leaves it pending.';
      const toolbar = node('div', '', 'dm-tools');
      const select = node('select');
      select.setAttribute('aria-label', 'Browse destinations');
      select.append(new Option('Choose a folder…', ''));
      for (const place of links) select.append(new Option(place.name, place.dir_id));
      const notice = node('p', '', 'dm-note');
      notice.setAttribute('role', 'status');
      const groups = node('div');
      const proceed = button(
        'Review changes',
        () => confirm(rows, batchItems(rows, choices, approved), scope, draw),
        'dm-primary'
      );
      footer.replaceChildren(button('Cancel', back), proceed);
      toolbar.append(select);
      panel.append(toolbar, notice, groups);
      select.onchange = async () => {
        if (!select.value) return;
        select.disabled = true;
        notice.textContent = 'Checking destinations…';
        try {
          const options = await call('destinations', { scope: [select.value] });
          if (!current()) return;
          for (const d of options) {
            if (d.into === link && !d.folder) continue;
            if (!destinations.some(o => o.into === d.into && o.folder === d.folder))
              destinations.push(d);
          }
          notice.textContent =
            select.value === link && options.length === 1
              ? 'No eligible subfolders in Downloads.'
              : 'Choose a destination for a group or a file below.';
          render();
        } catch {
          if (current())
            notice.textContent = 'Folder unavailable. Choose another or refresh the Inbox.';
        } finally {
          select.disabled = false;
        }
      };
      function picker(label, members, choice) {
        const el = node('select');
        el.setAttribute('aria-label', label);
        const options = [...Object.keys(labels), ...destinations];
        for (const [i, opt] of options.entries())
          el.append(new Option(destinationLabel(opt), String(i)));
        el.selectedIndex = options.indexOf(choice);
        el.onchange = () => {
          const next = options[el.selectedIndex];
          for (const row of members) choices.set(row, next);
          render();
          const target = [...groups.querySelectorAll('select')].find(
            s => s.getAttribute('aria-label') === 'Destination for ' + members[0].label
          );
          target?.focus();
        };
        return el;
      }
      function render() {
        const byChoice = new Map();
        for (const row of rows) {
          const c = choices.get(row);
          if (!byChoice.has(c)) byChoice.set(c, []);
          byChoice.get(c).push(row);
        }
        groups.replaceChildren();
        for (const [choice, members] of byChoice) {
          const section = node('section', '', 'dm-group');
          const name = destinationLabel(choice);
          const line = node('div', '', 'dm-choice');
          line.append(node('h3', `${name} · ${members.length}`));
          if (members.length > 1) line.append(picker('Change group ' + name, members, choice));
          section.append(line);
          if (reasons.has(choice)) section.append(node('p', reasons.get(choice)));
          if (choice.new_folder) {
            const tick = node('input');
            tick.type = 'checkbox';
            tick.checked = approved.has(choice);
            tick.onchange = () => {
              if (tick.checked) approved.add(choice);
              else approved.delete(choice);
              update();
            };
            const label = node('label', '', 'dm-line');
            label.append(tick, node('span', 'Create ' + name + ' · otherwise decide later'));
            section.append(label);
          }
          for (const row of members) {
            const line = node('div', '', 'dm-choice');
            line.append(
              node('span', row.label),
              picker('Destination for ' + row.label, [row], choice)
            );
            section.append(line);
          }
          groups.append(section);
        }
        update();
      }
      function update() {
        proceed.disabled = batchItems(rows, choices, approved).every(c => c.decision === 'later');
      }
      render();
    }
    draw();
  }
  async function confirm(rows, items, scope, cancel) {
    const { panel, status, current, footer, busy } = view('Confirm changes', cancel);
    const body = { id: crypto.randomUUID(), items };
    footer.replaceChildren(button('Cancel', cancel));
    status.textContent = 'Checking originals and destinations…';
    try {
      const { confirmation, review } = await call('preview', body);
      if (!current()) return;
      if (!confirmation || review.outcomes.length !== items.length)
        throw new Error('Invalid preview. Refresh Downloads.');
      const trash = items.filter(c => c.decision === 'trash').length;
      status.textContent =
        scope +
        ' · ' +
        (trash ? `${trash} to Trash. ` : '') +
        'Nothing has changed yet. Nothing will be overwritten.';
      items.forEach((c, i) => {
        const o = review.outcomes[i];
        if (o.name !== c.path) throw new Error('The selection changed.');
        const line = node('div', '', 'dm-choice');
        line.append(
          node('strong', c.path),
          node(
            'span',
            c.decision === 'move'
              ? (c.create ? 'Create and move to ' : 'Move to ') + o.destination
              : labels[c.decision],
            c.decision === 'trash' ? 'dm-trash' : ''
          )
        );
        panel.append(line);
      });
      const apply = button(
        trash ? 'Confirm including Trash' : 'Confirm batch',
        async () => {
          apply.disabled = true;
          busy(true);
          try {
            const receipt = await call('confirm', { ...body, confirmation });
            if (current()) await showResult(receipt, rows);
            else await refresh();
          } catch (error) {
            if (current())
              status.textContent = error.status
                ? error.message
                : 'Not confirmed. Check History before trying again.';
          } finally {
            busy(false);
          }
        },
        'dm-primary'
      );
      footer.append(apply);
    } catch (error) {
      if (current()) status.textContent = error.message;
    }
  }
  function showReceipt(receipt, host, screen) {
    const group = node('section', '', 'dm-group');
    group.append(
      node('h3', receiptText(receipt)),
      node('p', new Date(receipt.at).toLocaleString())
    );
    for (const o of receipt.outcomes) {
      const line = node('div', '', 'dm-choice');
      line.append(
        node('strong', o.name),
        node(
          'span',
          [
            o.result,
            o.destination,
            o.message,
            o.undo && (o.undo === 'back' ? 'Undone' : 'Undo: ' + o.undo)
          ]
            .filter(Boolean)
            .join(' · ')
        )
      );
      group.append(line);
    }
    if (receipt.can_undo) {
      const undo = button('Undo batch', async () => {
        undo.disabled = true;
        screen.busy(true);
        try {
          const result = await call('undo', { id: receipt.id });
          if (screen.current()) await showResult(result, [], true);
          else await refresh();
        } catch (error) {
          if (screen.current())
            screen.status.textContent = error.status
              ? error.message
              : 'Undo not confirmed. Check History.';
        } finally {
          screen.busy(false);
        }
      });
      group.prepend(undo);
    }
    host.append(group);
  }
  async function showResult(receipt, rows, undo = false) {
    const screen = view(undo ? 'Undo results' : 'Batch results', () => load());
    screen.footer.prepend(button('Back to inbox', () => load()));
    showReceipt(receipt, screen.panel, screen);
    if (rows.length === 1) ticketButton(rows[0], screen.panel);
    try {
      const answer = downloadsAnswer(await refresh());
      if (screen.current())
        screen.status.textContent = `${answer.count} remaining${answer.partial ? ' · partial listing' : ''}. Undo never changes tickets.`;
    } catch {
      if (screen.current())
        screen.status.textContent = 'Remaining count unavailable. Refresh Downloads.';
    }
  }
  async function history(screen) {
    const host = node('div');
    screen.panel.append(host);
    try {
      const receipts = await call('history');
      if (!screen.current()) return;
      if (receipts.length)
        host.append(node('p', 'Inbox · last 8 batches. Undo never changes tickets.'));
      for (const receipt of receipts) showReceipt(receipt, host, screen);
    } catch {
      if (screen.current()) host.textContent = 'Inbox history unavailable. Check access.';
    }
  }
  return { controls, history };
}
