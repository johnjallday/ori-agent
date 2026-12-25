import { loadLinkedPage } from './home-tree-sources.js';
import { askingRows } from './downloads-answer.js';
import { downloadRequest } from './downloads-inbox.js';
import { details, inboxGroups, sizeText } from './downloads-list.js';

const source = row => ({ path: row.meta.path, selection: row.meta.moveSelection });
const copySuffix = /(?:\s*\([1-9]\d{0,2}\)|[ _-]+copy(?:[ _-]*\d+)?)(?=\.[^.]+$|$)/i;
const nameOf = row => row.label.normalize('NFKC').toLowerCase();
const oldest = (a, b) =>
  Date.parse(a.meta.modified) - Date.parse(b.meta.modified) || a.label.localeCompare(b.label);
const count = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many);
const copies = n => count(n, 'copy', 'copies');

function el(tag, text = '') {
  const e = document.createElement(tag);
  e.textContent = text;
  return e;
}

// Only a conventional copy name earns a preselected suggestion. Two files
// with unrelated names may be intentionally distinct even with the same bytes.
export function copyProposal(rows) {
  const roots = new Set(
    rows
      .map(nameOf)
      .filter(name => copySuffix.test(name))
      .map(name => name.replace(copySuffix, ''))
  );
  const rank = name => (roots.has(name) ? 0 : copySuffix.test(name) ? 2 : 1);
  const ordered = [...rows].sort((a, b) => rank(nameOf(a)) - rank(nameOf(b)) || oldest(a, b));
  const keeper = ordered[0];
  const base = nameOf(keeper).replace(copySuffix, '');
  const selected = new Set(
    ordered
      .slice(1)
      .filter(r => copySuffix.test(nameOf(r)) && nameOf(r).replace(copySuffix, '') === base)
  );
  return { rows: ordered, keeper, selected };
}

// Compare across names, even when one has been renamed. Omit whole
// size buckets at the limit so a partial group can't look complete.
export function comparisonSet(rows) {
  const sizes = new Map();
  let skipped = 0;
  for (const row of rows) {
    const n = row.meta.size;
    if (!row.meta.moveSelection || n <= 0 || n > 32 * 1024 ** 2) {
      skipped++;
      continue;
    }
    if (!sizes.has(n)) sizes.set(n, []);
    sizes.get(n).push(row);
  }
  const candidates = [];
  let bytes = 0;
  for (const [size, group] of sizes) {
    if (group.length < 2) continue;
    const cost = size * group.length;
    if (candidates.length + group.length > 200 || bytes + cost > 128 * 1024 ** 2) {
      skipped += group.length;
      continue;
    }
    candidates.push(...group);
    bytes += cost;
  }
  return { candidates, skipped };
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

export async function reviewDownloads(id, ws, ui) {
  const { button, show, notice, mailroom, current } = ui;
  const link = ws.shared_data.anchor_directory_reference_id;
  const workspaceId = ws.id;
  const base =
    '/api/workspaces/' +
    encodeURIComponent(workspaceId) +
    '/directories/' +
    encodeURIComponent(link);
  const batch = (action, body) => downloadRequest(base + '/download-batch', { action, ...body });
  const cancel = button('Close review');
  notice.textContent = 'Checking Downloads…';
  const page = await loadLinkedPage(
    { workspaceId, meta: { dirId: link, path: '' } },
    { asking: true }
  );
  notice.textContent = '';
  if (!current()) return;
  const rows = askingRows(page.rows);
  const partial = page.partial ? ' The listing is incomplete.' : '';
  if (id === 'summarize') {
    const pdfs = rows
      .filter(r => /\.pdf$/i.test(r.label) && r.meta.chatVersion)
      .sort((a, b) => oldest(b, a));
    const choices = pdfs.slice(0, 6).map(row => {
      const review = button(row.label, (now, opener) => mailroom(now, opener, row));
      review.append(el('small', details(row)));
      return review;
    });
    show(
      el('h4', pdfs.length ? 'Which PDF should I summarize?' : 'No unreviewed PDFs here'),
      el(
        'p',
        (pdfs.length
          ? 'Most recent first. Choose a file to review the summary request.'
          : 'I checked the Downloads inbox. No file was opened.') + partial
      ),
      ...choices,
      cancel
    );
    return;
  }
  if (page.readOnly) {
    show(
      el('h4', 'Downloads is read only'),
      el('p', 'I can’t verify copies here. Check access on this Mac.'),
      cancel
    );
    return;
  }
  const { candidates, skipped } = comparisonSet(rows);
  notice.textContent = 'Comparing ' + count(candidates.length, 'file') + ' on this Mac…';
  const result =
    candidates.length > 1
      ? await batch('duplicates', { items: candidates.map(source) })
      : { groups: [], skipped: [] };
  notice.textContent = '';
  if (!current()) return;
  const groups = result.groups.map(set => copyProposal(set.map(i => candidates[i])));
  const extra = groups.reduce((n, g) => n + g.rows.length - 1, 0);
  const bytes = groups.reduce((n, g) => n + (g.rows.length - 1) * g.keeper.meta.size, 0);
  const omitted = skipped + result.skipped.length;
  const checked = el(
    'p',
    count(rows.length, 'unreviewed file') +
      ' listed. ' +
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
      el('h4', count(extra, 'exact copy', 'exact copies') + ' · ' + sizeText(bytes)),
      checked,
      el('p', 'I’d keep the original name, then favor the oldest file.'),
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
