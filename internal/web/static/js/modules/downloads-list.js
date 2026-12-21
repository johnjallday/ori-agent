import { askingRows } from './downloads-answer.js';

const types = {
  Photos: /\.(png|jpe?g|webp|gif|heic|tiff?|avif)$/i,
  Documents: /\.(pdf|txt|md|docx?|pptx?|xlsx?|csv|rtf|pages|numbers)$/i,
  Audio: /\.(wav|mp3|flac|aiff?|m4a|ogg)$/i,
  Video: /\.(m4v|mp4|mov|mkv|webm)$/i,
  Installers: /\.(dmg|pkg|exe|msi)$/i,
  Archives: /\.(zip|tar|gz|7z|rar)$/i
};
const kind = name => Object.keys(types).find(t => types[t].test(name)) || 'Other';
const version =
  /(?:[ _.-]+(?:v\d{1,4}|version[ _.-]*\d{1,4}|final|copy(?:[ _.-]*\d{1,4})?)| ?\(\d{1,4}\))$/i;
function family(name) {
  const base = name.replace(/\.[^.]+$/, '');
  const stem = base.replace(version, '');
  const series = kind(name) === 'Photos' && stem.match(/^(.+?)[ _.-]*\d+$/);
  const title = series ? series[1] + ' · Photo set' : stem + name.slice(base.length);
  return { key: title.normalize('NFKC').toLowerCase(), title };
}

// Partition first, then render one row per family in the order of its first
// visible member. No group membership (or checkbox) extends to a later read.
export function inboxGroups(rows, { search = '', type = '', sort = 'Newest' } = {}) {
  const query = search.trim().toLowerCase();
  const visible = askingRows(rows).filter(
    row => (!type || kind(row.label) === type) && row.label.toLowerCase().includes(query)
  );
  visible.sort(
    (a, b) =>
      (sort === 'Largest' && b.meta.size - a.meta.size) ||
      (sort === 'Newest' && Date.parse(b.meta.modified) - Date.parse(a.meta.modified)) ||
      a.label.localeCompare(b.label, undefined, { numeric: true })
  );
  const groups = new Map();
  for (const row of visible) {
    const { key, title } = family(row.label);
    if (!groups.has(key)) groups.set(key, { key, title, rows: [] });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()];
}

export function sizeText(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 ** 2) return Math.ceil(n / 1024) + ' KiB';
  return (n / 1024 ** 2).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' MiB';
}

export function details({ label, meta }) {
  const date = new Date(meta.modified);
  return [kind(label), sizeText(meta.size), Number.isFinite(+date) && date.toLocaleDateString()]
    .filter(Boolean)
    .join(' · ');
}

export function addReader({ base, request, row, host, node, button, current }) {
  const { path, selection, openLabel } = row.meta;
  if (!selection || !openLabel) return;
  const notice = node('span', '', 'dm-note');
  notice.setAttribute('role', 'status');
  const open = button(openLabel, async () => {
    open.disabled = true;
    try {
      const result = await request(base + '/open', { path, selection });
      if (current())
        notice.textContent = `${result.message} Mac readers can change file metadata. Refresh the Inbox before selecting this file again.`;
    } catch (error) {
      if (current()) notice.textContent = error.status ? error.message : 'Cannot open this file.';
    } finally {
      open.disabled = false;
    }
  });
  host.append(open, notice);
}

export async function showPreview({ base, request, row, panel, node, current, facts = true }) {
  if (facts) panel.append(node('p', details(row)));
  const host = node('div', 'Loading preview…', 'dm-preview');
  panel.append(host);
  const unavailable = () => {
    host.textContent =
      'Preview unavailable. This format is unsupported or has no readable text or image.';
  };
  try {
    if (!row.meta.previewSelection) return unavailable();
    const preview = await request(base + '/preview', {
      path: row.meta.path,
      selection: row.meta.previewSelection
    });
    if (!current()) return;
    if (preview.kind === 'image') {
      const image = node('img');
      image.alt = row.label;
      image.onerror = unavailable;
      image.src = preview.url;
      host.replaceChildren(image);
    } else if (preview.tooLarge) host.textContent = 'Too large to preview.';
    else if (preview.kind === 'none') unavailable();
    else {
      host.replaceChildren(node('pre', preview.text || 'Empty file'));
      if (preview.pdf)
        host.prepend(node('small', preview.truncated ? 'PDF · partial text' : 'PDF · text'));
    }
  } catch (error) {
    if (current())
      host.textContent = error.status
        ? error.message
        : 'Preview unavailable. Check access and refresh the Inbox.';
  }
}

export function renderInboxList({
  node,
  button,
  panel,
  footer,
  page,
  state,
  preview,
  compare,
  selectionActions
}) {
  const { selected, expanded } = state;
  const tools = node('div', '', 'dm-tools');
  const search = node('input');
  search.type = 'search';
  search.placeholder = 'Search filenames';
  search.setAttribute('aria-label', search.placeholder);
  search.value = state.search || '';
  search.oninput = () => {
    state.search = search.value;
    draw();
  };
  tools.append(search);
  function filter(field, label, choices) {
    const select = node('select');
    select.setAttribute('aria-label', label);
    for (const [value, text] of choices) select.append(new Option(text, value));
    select.value = state[field] || choices[0][0];
    select.onchange = () => {
      state[field] = select.value;
      draw();
    };
    tools.append(select);
  }
  filter('type', 'File type', [
    ['', 'All types'],
    ...[...Object.keys(types), 'Other'].map(t => [t, t])
  ]);
  filter(
    'sort',
    'Sort by',
    ['Newest', 'Name', 'Largest'].map(t => [t, t])
  );
  const results = node('div');
  const count = node('strong');
  count.setAttribute('role', 'status');
  const summary = node('div', '', 'dm-count');
  const clear = button('×', () => {
    selected.clear();
    sync();
    search.focus();
  });
  clear.setAttribute('aria-label', 'Clear selection');
  summary.append(count, clear);
  const bar = node('div', '', 'dm-selection');
  footer.prepend(bar);
  panel.append(tools, results);
  let checks, visible;
  function sync() {
    for (const [input, rows] of checks) {
      const n = rows.filter(r => selected.has(r)).length;
      input.checked = n > 0 && n === rows.length;
      input.indeterminate = n > 0 && !input.checked;
    }
    const hidden = selected.size - visible.filter(r => selected.has(r)).length;
    count.textContent =
      `${selected.size} selected` + (hidden ? ` · ${hidden} hidden by filters` : '');
    clear.hidden = !selected.size;
    bar.replaceChildren(summary);
    selectionActions?.(bar, [...selected], visible, hidden);
  }
  function checkbox(rows, label) {
    const input = node('input');
    input.type = 'checkbox';
    input.disabled = !rows.length;
    input.setAttribute('aria-label', label);
    checks.push([input, rows]);
    input.onchange = () => {
      for (const row of rows) {
        if (input.checked) selected.add(row);
        else selected.delete(row);
      }
      sync();
      // The selection bar can gain two rows on a phone. Keep the active
      // checkbox above it when it grows, without jumping back to the top.
      if (input.getBoundingClientRect().bottom > footer.getBoundingClientRect().top)
        input.scrollIntoView({ block: 'center' });
    };
    return input;
  }
  function file(row) {
    const line = node('div', '', 'dm-line');
    const open = button('', () => preview(row, visible), 'dm-item');
    open.append(node('strong', row.label), node('span', details(row)));
    line.append(checkbox([row], 'Select ' + row.label), open);
    return line;
  }
  function draw() {
    checks = [];
    const groups = inboxGroups(page.rows, state);
    visible = groups.flatMap(g => g.rows);
    const n = groups.filter(g => g.rows.length > 1).length;
    const all = node('label', '', 'dm-line dm-all');
    all.append(
      checkbox(visible, 'Select all visible'),
      node(
        'span',
        `All visible · ${visible.length} file${visible.length === 1 ? '' : 's'} · ${n} group${n === 1 ? '' : 's'}`
      )
    );
    results.replaceChildren(all);
    if (!visible.length) results.append(node('p', 'No matches. Try another search or type.'));
    for (const { key, title, rows } of groups) {
      if (rows.length === 1) {
        results.append(file(rows[0]));
        continue;
      }
      const group = node('div', '', 'dm-line');
      const members = node('div', '', 'dm-members');
      const toggle = button(
        '',
        () => {
          if (expanded.has(key)) expanded.delete(key);
          else expanded.add(key);
          disclose();
        },
        'dm-item'
      );
      function disclose() {
        members.hidden = !expanded.has(key);
        toggle.setAttribute('aria-expanded', String(!members.hidden));
        toggle.replaceChildren(
          node('strong', `${members.hidden ? '▸' : '▾'} ${title} · ${rows.length}`),
          node('span', 'Similar names only. No duplicates verified.')
        );
        if (!members.hidden && !members.childElementCount) {
          if (compare) {
            members.append(
              rows.length === 2
                ? button('Compare contents', () => compare(rows), 'dm-compare')
                : node('p', 'Select two files, then choose More → Compare contents.', 'dm-note')
            );
          }
          members.append(...rows.map(file));
          sync();
        }
      }
      group.append(checkbox(rows, 'Select group ' + title), toggle);
      results.append(group, members);
      disclose();
    }
    sync();
  }
  draw();
}
