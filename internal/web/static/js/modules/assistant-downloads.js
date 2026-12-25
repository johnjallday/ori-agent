import { downloadRequest } from './downloads-inbox.js';
import { details, inboxGroups, sizeText } from './downloads-list.js';

const source = row => ({ path: row.meta.path, selection: row.meta.moveSelection });
const count = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many);
const copies = n => count(n, 'copy', 'copies');

function el(tag, text = '') {
  const e = document.createElement(tag);
  e.textContent = text;
  return e;
}

// Keep the manager’s recommendation editable within this one chat row.
export function copyGroups(rows, suggestions = []) {
  return suggestions.map(group => ({
    rows: group.rows.map(i => rows[i]),
    keeper: rows[group.rows[0]],
    selected: new Set(group.selected.map(i => rows[i]))
  }));
}

export function copyChoices(groups) {
  return groups.flatMap(({ rows, keeper, selected }) =>
    rows
      .filter(r => r !== keeper && selected.has(r))
      .map(row => ({
        ...source(row),
        decision: 'trash',
        copy_of: source(keeper)
      }))
  );
}

export function reviewDownloads(id, base, ui) {
  const { button, show, notice, mailroom, current, manager, result: page } = ui;
  const batch = (action, body) =>
    downloadRequest(base + '/download-batch', { action, manager, ...body });
  const cancel = button('Close review');
  const rows = page.entries.map(f => ({
    label: f.name,
    meta: {
      asks: true,
      path: f.name,
      size: f.size,
      modified: f.modified,
      chatVersion: f.chat_version,
      moveSelection: f.move_selection
    }
  }));
  const partial = page.partial ? ' The listing is incomplete.' : '';
  if (id === 'summarize') {
    const choices = rows.map(row => {
      const review = button(row.label, (now, opener) => mailroom(now, opener, row));
      review.append(el('small', details(row)));
      return review;
    });
    show(
      el('h4', rows.length ? 'Which PDF should I summarize?' : 'No unreviewed PDFs here'),
      el(
        'p',
        (rows.length
          ? 'Most recent first. Choose a file to review the summary request.'
          : 'I checked the Downloads inbox. No file was opened.') + partial
      ),
      ...choices,
      cancel
    );
    return;
  }
  if (page.read_only) {
    show(
      el('h4', 'Downloads is read only'),
      el('p', 'I can’t verify copies here. Check access on this Mac.'),
      cancel
    );
    return;
  }
  const groups = copyGroups(rows, page.groups);
  const extra = groups.reduce((n, g) => n + g.rows.length - 1, 0);
  const bytes = groups.reduce((n, g) => n + (g.rows.length - 1) * g.keeper.meta.size, 0);
  const omitted = page.skipped;
  const checked = el(
    'p',
    count(rows.length, 'unreviewed file') +
      ' listed. ' +
      (extra ? 'I favored original names, then older files. ' : '') +
      (omitted ? count(omitted, 'file') + ' skipped because of limits, access or changes. ' : '') +
      partial
  );
  const similar = otherVersions(rows, groups);
  if (!extra) {
    show(
      el(
        'h4',
        rows.length === 0
          ? 'No files awaiting review'
          : omitted === rows.length
            ? 'No files verified'
            : 'No exact copies found in this check'
      ),
      checked,
      ...similar,
      cancel
    );
    return;
  }
  function edit() {
    const review = button('Review cleanup', preview, true);
    const total = el('strong');
    total.setAttribute('aria-live', 'polite');
    const update = () => {
      const n = copyChoices(groups).length;
      total.textContent = copies(n) + ' selected for Trash';
      review.disabled = n === 0;
    };
    const cards = groups.map(group => copyCard(group, update));
    const leave = button('Keep everything', () =>
      show(el('h4', 'Everything stayed in Downloads.'), cancel)
    );
    show(
      el('h4', 'I found ' + count(extra, 'exact copy', 'exact copies') + ' · ' + sizeText(bytes)),
      checked,
      total,
      ...cards,
      ...similar,
      review,
      leave
    );
    update();
  }
  async function preview() {
    const items = copyChoices(groups);
    if (!items.length) return;
    const body = { id: crypto.randomUUID(), items };
    notice.textContent = 'Rechecking the copies and the files to keep…';
    let approval;
    try {
      approval = await batch('preview', body);
    } catch {
      return changed();
    } finally {
      notice.textContent = '';
    }
    if (!current()) return;
    if (!approval.confirmation || approval.review?.outcomes?.length !== items.length)
      return changed();
    const list = el('ul');
    for (const item of items) {
      const li = el('li', 'Trash · ' + item.path);
      li.append(el('small', 'Keep · ' + item.copy_of.path));
      list.append(li);
    }
    const move = button(
      'Move ' + copies(items.length) + ' to Trash',
      async () => {
        notice.textContent = 'Moving selected copies…';
        try {
          const answer = await batch('confirm', { ...body, confirmation: approval.confirmation });
          receipt(answer);
        } catch (error) {
          if (error.status === 409) changed();
          else unknown();
        } finally {
          notice.textContent = '';
        }
      },
      true
    );
    show(
      el('h4', 'Review before moving'),
      list,
      el(
        'p',
        'Mailroom keeps the last 8 batches. Undo works while the receipt is there, the copy is unchanged in Trash and its old name is free.'
      ),
      move,
      button('Edit selection', edit),
      cancel
    );
  }
  function changed() {
    show(
      el('h4', 'Check Downloads again'),
      el(
        'p',
        'I couldn’t verify every file. A file may have changed or the review expired. Start a new check.'
      ),
      cancel
    );
  }
  function unknown() {
    show(
      el('h4', 'I couldn’t confirm the result'),
      el('p', 'Check Mailroom history and Trash before trying again.'),
      cancel
    );
  }
  function receipt(answer, undo = false) {
    const countMoved = answer.outcomes.filter(
      o => o.result === 'trashed' && o.undo !== 'back'
    ).length;
    const restored = answer.outcomes.filter(o => o.undo === 'back').length;
    const heading = undo ? copies(restored) + ' restored' : copies(countMoved) + ' moved to Trash';
    const lines = answer.outcomes.map(o => {
      const line = el(
        'li',
        o.name + ' · ' + (o.undo === 'back' ? 'restored' : o.undo || o.message || o.result)
      );
      if (o.result === 'trashed' && o.undo !== 'back' && o.destination)
        line.append(el('small', o.destination));
      return line;
    });
    const list = el('ul');
    list.append(...lines);
    const actions = [];
    if (answer.can_undo)
      actions.push(
        button(
          'Undo',
          async () => {
            notice.textContent = 'Restoring copies…';
            try {
              const result = await batch('undo', { id: answer.id });
              receipt(result, true);
            } catch {
              unknown();
            } finally {
              notice.textContent = '';
            }
          },
          true
        )
      );
    show(el('h4', heading), list, ...actions, button('Done'));
  }
  edit();
}

function copyCard(group, update) {
  const block = el('section');
  const { rows, selected } = group;
  const label = el('label', 'Keep in Downloads');
  const select = el('select');
  rows.forEach((r, i) => select.append(new Option(r.label, String(i))));
  select.selectedIndex = rows.indexOf(group.keeper);
  label.append(select);
  const choices = el('div');
  function draw() {
    choices.replaceChildren();
    const suggestedFirst = [...rows].sort(
      (a, b) => Number(selected.has(b)) - Number(selected.has(a))
    );
    for (const row of suggestedFirst) {
      if (row === group.keeper) continue;
      const line = el('label');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = selected.has(row);
      box.onchange = () => {
        if (box.checked) selected.add(row);
        else selected.delete(row);
        update();
      };
      const text = el('div', 'Move to Trash · ' + row.label);
      text.append(el('small', details(row)));
      line.append(box, text);
      choices.append(line);
    }
    update();
  }
  select.onchange = () => {
    group.keeper = rows[select.selectedIndex];
    selected.delete(group.keeper);
    draw();
  };
  block.append(label, choices);
  draw();
  return block;
}

function otherVersions(rows, groups) {
  const exact = new Set(groups.flatMap(g => g.rows));
  const rest = inboxGroups(rows).filter(g => g.rows.length > 1 && g.rows.some(r => !exact.has(r)));
  if (!rest.length) return [];
  const section = el('details');
  section.append(
    el('summary', 'Similar names left alone · ' + rest.length),
    el(
      'p',
      'These sets may include different versions or files I couldn’t check. I made no suggestions based on names alone.'
    )
  );
  for (const group of rest) section.append(el('p', group.rows.map(r => r.label).join(' · ')));
  return [section];
}
