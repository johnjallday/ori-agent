import { openAwayFiles, post as reviewRequest } from './away-file.js';
import { itemsOf, paintBoard } from './desktop-board.js';

// A modal over the current view: no navigation, no second map or saved camera.
const base = (workspace, link) =>
  `/api/workspaces/${encodeURIComponent(workspace)}/directories/${encodeURIComponent(link)}`;

export async function desktopDraft(workspace, link, signal) {
  const response = await fetch(
    `/api/workspaces/${encodeURIComponent(workspace)}/folder-manager-draft`,
    { cache: 'no-store', signal }
  );
  if (response.status !== 200) return null;
  const draft = await response.json();
  return draft.workspace_id === workspace && draft.desktop_link === link ? draft : null;
}

export async function readDesktop(workspace, link, signal, capturesOnly = false) {
  try {
    const res = await fetch(
      `${base(workspace, link)}/desktop${capturesOnly ? '?view=screenshots' : ''}`,
      { cache: 'no-store', signal }
    );
    if (res.ok) return await res.json();
  } catch {
    // Failed and cancelled checks must never look like an empty Desktop.
  }
  return { status: 'Unavailable', rows: [] };
}

export function desktopGroups(view) {
  return ['Screenshots', 'Loose documents', 'Temporary exports']
    .map(group => ({
      group,
      rows: view.rows.filter(row => !row.kept && !row.folder && row.group === group)
    }))
    .filter(({ rows }) => rows.length);
}

// Display only counts. Neither preview nor selection tokens belong on the
// page; the dialog reopens the source and builds its own fresh selection.
export function desktopOverview(view) {
  if (!view || view.status === 'Unavailable' || !Array.isArray(view.rows)) return null;
  const rows = desktopGroups(view).map(({ group, rows }) => [
    group === 'Screenshots' ? `Screenshots older than ${view.preference?.days || 7} days` : group,
    String(rows.length)
  ]);
  const folders = view.rows.filter(row => row.folder && !row.kept).length;
  const kept = view.rows.filter(row => row.kept).length;
  if (folders) rows.push(['Folders · review separately', String(folders)]);
  if (kept) rows.push(['Kept on Desktop', String(kept)]);
  const incomplete = view.status === 'Check incomplete';
  const note = [];
  if (incomplete) note.push('Only part of Desktop could be checked.');
  if (!view.writable) note.push('Read only. Moving and Trash are unavailable.');
  if (view.undo) note.push('Undo is available at the workbench.');
  return {
    title: view.status,
    rows,
    note:
      note.join(' ') ||
      (view.suggestions
        ? 'Choose what to keep, move or send to Trash.'
        : 'Nothing needs sorting right now.')
  };
}

function add(parent, tag, text, cls) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  parent.append(node);
  return node;
}

function button(parent, text, click, cls) {
  const node = add(parent, 'button', text, cls);
  node.type = 'button';
  node.onclick = click;
  return node;
}

async function post(path, body, signal) {
  const result = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  });
  const json = await result.json();
  if (!result.ok) throw new Error(json.message || 'Check Desktop and try again.');
  return json;
}

// The Desktop manager uses the same one-file, signed Keep choice as the board.
export function keepDesktopFile(workspace, link, row, manager) {
  return post(base(workspace, link) + '/desktop', {
    action: 'keep',
    manager,
    items: itemsOf([row])
  });
}

// Desktop's current cleanup preference and project membership are
// checked on the server. Don't infer age from a screenshot's name.
export function olderCaptures(rows) {
  return rows.filter(r => r.capture && r.group === 'Screenshots' && !r.kept && !r.work_id);
}

export function screenshotTabs(rows) {
  const loose = rows.filter(row => row.capture && !row.work_id);
  return {
    Older: olderCaptures(loose),
    Recent: loose.filter(row => !row.kept && row.group !== 'Screenshots'),
    Kept: loose.filter(row => row.kept)
  };
}

// Count actual outcomes only. A refused move, cancel or preview contributes
// nothing. A successful Undo can be partial.
export function screenshotReceipt() {
  const kept = new Set();
  let moved = 0,
    trashed = 0,
    undo;
  return {
    record(body, receipt) {
      if (body.action === 'keep' || body.action === 'unkeep') {
        for (const item of body.items) {
          if (body.action === 'keep') kept.add(item.path);
          else kept.delete(item.path);
        }
        return;
      }
      const successes = receipt.outcomes?.filter(row => row.result === 'moved').length || 0;
      if (body.action === 'trash') trashed += successes;
      if (body.action === 'move') moved += successes;
      if (body.move_id && body.move_id === undo?.move_id) {
        moved = Math.max(
          0,
          moved - (receipt.outcomes?.filter(row => row.result === 'back').length || 0)
        );
      }
      undo = body.action === 'move' ? receipt.undo : null;
    },
    get undo() {
      return undo;
    },
    totals(view) {
      const complete = !['Unavailable', 'Check incomplete', 'Checking…'].includes(view.status);
      return {
        kept: kept.size,
        moved,
        trashed,
        left: complete
          ? view.rows.filter(row => row.capture).length + (view.grouped_captures || 0)
          : null
      };
    }
  };
}

export function captureDays(rows) {
  const days = new Map();
  for (const row of rows
    .filter(r => r.capture)
    .sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified))) {
    const date = new Date(row.modified).toLocaleDateString(undefined, { dateStyle: 'long' });
    if (!days.has(date)) days.set(date, []);
    days.get(date).push(row);
  }
  return days;
}

// Keep native checkbox clicks, keyboard activation and touch scrolling. A mouse
// drag paints a range in display order, even across dates or skipped rows.
function captureSelection({ panel, tools, list, checks, update }) {
  let anchor = -1;
  let drag;
  let moved = false;
  let frame;
  const indexOf = el => checks.indexOf(el.closest('.desktop-row')?.querySelector('input'));
  function range(from, to, checked, before) {
    const low = Math.min(from, to);
    const high = Math.max(from, to);
    checks.forEach((input, i) => {
      // Restore the original selection outside the range when dragging back.
      const next = i >= low && i <= high ? checked : before?.[i];
      if (next !== undefined && next !== input.checked) input.checked = next;
    });
  }
  list.onchange = update;
  list.onclick = event => {
    // A captured mouse release can click the original label or checkbox.
    if (moved && event.detail) {
      event.preventDefault();
      return;
    }
    if (event.target.type !== 'checkbox') return;
    const index = checks.indexOf(event.target);
    if (event.shiftKey && anchor >= 0) range(anchor, index, checks[anchor].checked);
    else anchor = index;
  };
  list.onpointerdown = event => {
    moved = false;
    if (event.pointerType !== 'mouse' || event.button !== 0 || event.ctrlKey) return;
    const start = indexOf(event.target);
    if (start < 0) return;
    event.target.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, start, end: start, before: checks.map(input => input.checked) };
  };
  function extend(y) {
    if (!drag || !list.isConnected) return;
    const { bottom, left, width } = panel.getBoundingClientRect();
    const top = tools.getBoundingClientRect().bottom;
    const scroll = y < top + 24 ? -10 : y > bottom - 24 ? 10 : 0;
    if (scroll) {
      const previous = panel.scrollTop;
      panel.scrollTop += scroll;
      if (panel.scrollTop !== previous) frame = requestAnimationFrame(() => extend(y));
    }
    // Clamp to the visible rows when the mouse leaves the scrollable area.
    const first = Math.max(top + 1, checks[0].getBoundingClientRect().top);
    const last = Math.min(bottom - 1, checks.at(-1).getBoundingClientRect().bottom);
    const hit = document.elementFromPoint(left + width / 2, Math.max(first, Math.min(y, last)));
    const end = hit && list.contains(hit) ? indexOf(hit) : -1;
    if (end < 0 || end === drag.end) return;
    moved = true;
    anchor = drag.start;
    drag.end = end;
    range(anchor, end, !drag.before[anchor], drag.before);
    update();
  }
  list.onpointermove = event => {
    if (event.pointerId !== drag?.id) return;
    cancelAnimationFrame(frame);
    extend(event.clientY);
  };
  list.onlostpointercapture = () => {
    cancelAnimationFrame(frame);
    drag = null;
  };
  return checked => {
    anchor = -1;
    for (const input of checks) input.checked = checked;
    update();
  };
}

export function openDesktopWorkbench({
  away,
  workspace,
  dir,
  face,
  files,
  report,
  back,
  screenshots,
  guided,
  initial,
  overview
}) {
  const endpoint = base(workspace, dir.id);
  const surface = endpoint + '/desktop' + (guided ? '?view=screenshots' : '');
  const reviewLog = guided ? screenshotReceipt() : null;
  let tab = 'Older';
  const selectedNames = new Set();
  const dialog = document.createElement('dialog');
  dialog.className = 'desktop-bench';
  dialog.setAttribute('aria-labelledby', 'desktop-bench-title');
  dialog.innerHTML = `<header><div class="desktop-desk" aria-hidden="true">${face || '<img class="desktop-manager" alt="" src="/characters/operations-keeper/static.svg">'}<i></i></div>
    <div><small>Desktop Manager</small><h2 id="desktop-bench-title">Desktop workbench</h2>
    <strong role="status">Checking…</strong></div></header>
    <section tabindex="-1"></section><div class="desktop-actions"></div><footer></footer>`;
  const manager = guided ? guided.manager : dir.overview_room?.manager;
  if (manager) dialog.querySelector('small').textContent = `${manager} · Desktop Manager`;
  if (guided) {
    dialog.classList.add('desktop-guided');
    dialog.querySelector('h2').textContent = 'Screenshot cleanup';
    dialog.querySelector('small').textContent = manager
      ? manager + ' · Desktop organizer'
      : 'Desktop · Local review';
    if (!manager) dialog.querySelector('.desktop-desk').remove();
  }
  const panel = dialog.querySelector('section');
  const actions = dialog.querySelector('.desktop-actions');
  const footer = dialog.querySelector('footer');
  const controller = new AbortController();
  const { signal } = controller;
  let previewController;
  let view = { status: guided ? 'Checking…' : dir.desktopStatus || 'Checking…', rows: [] };
  let previousVisit;
  let leave;
  let busy = false;
  const exit = action => {
    if (busy) return;
    leave = action;
    dialog.close();
  };
  dialog.addEventListener('cancel', e => {
    if (busy) e.preventDefault();
  });
  dialog.addEventListener('close', () => {
    controller.abort();
    previewController?.abort();
    dialog.remove();
    back(view.status, leave);
  });
  const findings = ref => openAwayFiles('desktop', workspace, ref, null, { keep: reviewKeep });
  if (guided) {
    button(footer, 'Stay in Desktop', () => exit());
    button(footer, 'Back to ' + guided.name, () =>
      exit(() => {
        const totals = reviewLog.totals(view);
        if (totals.left != null && !view.preference?.unavailable)
          totals.remaining = olderCaptures(view.rows).length;
        guided.returnToHQ(totals);
      })
    );
  } else if (!screenshots) button(footer, 'Away findings', () => findings());
  if (files) button(footer, 'Open Files', () => exit(files));
  if (report) button(footer, 'Folder report', () => exit(report));
  if (!guided)
    button(
      footer,
      initial
        ? 'Back to chat'
        : screenshots
          ? 'Return to review'
          : overview
            ? 'Back to Overview'
            : 'Back to map',
      () => exit(),
      'desktop-back'
    ).autofocus = true;
  document.body.append(dialog);
  dialog.showModal();

  function reset() {
    previewController?.abort();
    panel.replaceChildren();
    actions.replaceChildren();
    panel.scrollTop = 0;
    panel.focus({ preventScroll: true });
  }

  function summary(message) {
    reset();
    // A successful move already has a receipt next to Undo. Keep any extra
    // detail (especially which items stayed) visible and announced.
    const receipt = view.undo && message === `${view.undo.text}.`;
    if (message && !receipt)
      add(panel, 'p', message, 'desktop-message').setAttribute('role', 'status');
    const groups = desktopGroups(view);
    const note = {
      'Check incomplete': 'Only part of Desktop could be checked. Open Files to see more.',
      Unavailable: 'Check the link and folder permissions in Files.',
      'In use': 'Recent work can stay right where it is.',
      Clear: 'Nothing needs sorting. Kept items can stay here.'
    }[view.status];
    if (note) add(panel, 'p', note);
    if (view.status !== 'Unavailable' && !view.writable)
      add(
        panel,
        'p',
        'Read only. You can review items, but cannot move them or send them to Trash.'
      );
    if (view.undo) {
      const line = add(panel, 'div', view.undo.text, 'desktop-count');
      if (receipt) line.setAttribute('role', 'status');
      button(line, 'Undo', () => apply({ move_id: view.undo.move_id }, 'undo-move'));
    }
    if (!screenshots && view.revision) {
      const openTarget = paintBoard({
        view,
        panel,
        actions,
        add,
        button,
        reset,
        summary,
        apply,
        confirm,
        choosePlace,
        captures: () => captures(),
        linkTo
      });
      if (initial) {
        const target = initial;
        initial = null;
        if (target.older && olderCaptures(view.rows).length) return captures(true);
        if (openTarget(target)) return;
        add(panel, 'p', 'That selection changed. Check the refreshed workbench.').setAttribute(
          'role',
          'status'
        );
      }
    }
    for (const { group, rows } of groups) {
      const line = add(
        panel,
        'div',
        group === 'Screenshots'
          ? `Screenshots older than ${view.preference?.days || 7} days`
          : group,
        'desktop-count'
      );
      add(line, 'b', String(rows.length));
    }
    const folders = view.rows.filter(row => row.folder && !row.kept);
    if (groups.length || folders.length) {
      if (view.suggestions) add(panel, 'p', 'Nothing moves without your approval.');
      if (groups.length) button(actions, 'Review cleanup', review, 'desktop-primary');
      if (folders.length)
        button(actions, `Review folders (${folders.length})`, () => folderList(folders));
      if (view.suggestions) button(actions, 'Later', () => exit());
    }
    const kept = view.rows.filter(row => row.kept);
    if (kept.length)
      button(actions, `Kept (${kept.length})`, () => {
        reset();
        add(panel, 'h3', 'Kept on Desktop');
        for (const row of kept) {
          const line = add(panel, 'div', row.name, 'desktop-count');
          if (row.selection)
            button(line, 'Stop keeping', () => confirm('unkeep', [row], () => summary()));
        }
        button(actions, 'Back', () => summary());
      });
  }

  // Reading bytes is always a separate choice, even in HQ cleanup. Never
  // request all thumbnails just because a row entered the viewport.
  function inspectImages(rows, back) {
    reset();
    previewController = new AbortController();
    const pair = rows.length === 2;
    add(panel, 'h3', pair ? 'Compare screenshots' : 'Local preview');
    add(panel, 'p', 'Originals stay in place unless you review and confirm a separate action.');
    const grid = add(panel, 'div', null, 'desk-compare');
    for (const row of rows) {
      const frame = add(grid, 'figure');
      add(frame, 'figcaption', row.name);
      const fallback = add(
        frame,
        'p',
        'Preview unavailable. Use the filename instead.',
        'desktop-note'
      );
      if (!row.preview) continue;
      fallback.textContent = 'Loading locally…';
      void post(
        `${endpoint}/preview`,
        { path: row.name, selection: row.preview },
        previewController.signal
      )
        .then(image => {
          if (!frame.isConnected) return;
          if (image.kind !== 'image') throw Error();
          const img = add(frame, 'img');
          img.alt = row.name;
          img.onload = () => fallback.remove();
          img.onerror = () => {
            img.remove();
            fallback.textContent = 'Could not display this image.';
          };
          img.src = image.url;
        })
        .catch(() => {
          fallback.textContent = 'Preview unavailable or file changed. Use the filename instead.';
        });
    }
    button(
      actions,
      guided ? 'Back to review' : pair ? 'Keep both' : 'Back',
      back,
      'desktop-primary'
    ).focus();
  }

  function captures(older = false) {
    // Keep the same scope for Select all, previews and returning to the list.
    const back = () => captures(older);
    reset();
    const tabs = guided && screenshotTabs(view.rows);
    if (guided) {
      const nav = add(panel, 'div', null, 'desk-tabs');
      for (const [name, items] of Object.entries(tabs)) {
        const option = button(nav, `${name} · ${items.length}`, () => {
          if (name === tab) return;
          selectedNames.clear();
          tab = name;
          captures();
          panel.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
        });
        option.setAttribute('aria-pressed', String(tab === name));
      }
      add(
        panel,
        'h3',
        tab === 'Older'
          ? `Unchanged for more than ${view.preference.days} days`
          : tab === 'Recent'
            ? 'Recent screenshots'
            : 'Kept on Desktop'
      );
      if (view.status === 'Check incomplete')
        add(
          panel,
          'p',
          'Only part of Desktop could be checked. Counts here cover that part only.',
          'desktop-message'
        );
      if (view.grouped_captures)
        add(
          panel,
          'p',
          `In work groups · ${view.grouped_captures}. These screenshots stay out of cleanup.`,
          'desktop-note'
        );
      if (!view.writable) add(panel, 'p', 'Read only. Moving and Trash are unavailable.');
      if (!tabs[tab].length) {
        add(
          panel,
          'p',
          tab === 'Older'
            ? 'No older screenshots to review here. You can leave recent work in place.'
            : tab === 'Kept'
              ? 'Nothing kept yet.'
              : 'No recent screenshots here.'
        );
        return;
      }
    } else
      add(
        panel,
        'h3',
        older ? 'Older screenshots · by last change' : 'Screenshots · by last change'
      );
    add(
      panel,
      'p',
      guided
        ? 'Grouped by last change. Preview one or compare two. Kept screenshots stay on Desktop and skip future suggestions.'
        : 'Select one for a local preview or two to compare. No images are opened automatically.'
    );
    const tools = add(panel, 'div', null, 'desktop-count desk-capture-tools');
    const all = button(tools, 'Select all', () => selectAll(true));
    const clear = button(tools, 'Clear selection', () => selectAll(false));
    const hint = add(
      tools,
      'span',
      'Drag across rows or Shift-click to select a range.',
      'desktop-note'
    );
    const count = add(tools, 'span', null, 'desk-selection-count');
    count.setAttribute('role', 'status');
    const list = add(panel, 'div', null, 'desk-captures');
    const checks = [];
    const files = [];
    const rows = () => files.filter((_, i) => checks[i].checked);
    const show = button(actions, 'Preview locally', () => inspectImages(rows(), back));
    const link = !guided && button(actions, 'Link to…', () => linkTo(rows(), back));
    const kept = guided && tab === 'Kept';
    const choices = kept
      ? [button(actions, 'Stop keeping', () => confirm('unkeep', rows(), back))]
      : controls(rows, back);
    if (!guided) button(actions, 'Back', () => summary());
    const daily = [];
    function update() {
      const selected = rows();
      const n = selected.length;
      all.disabled = n === files.length;
      clear.disabled = !n;
      hint.hidden = n > 200;
      count.textContent = `${n} selected${n > 200 ? ' · Select up to 200 at a time' : ''}`;
      show.textContent = n === 2 ? 'Compare two' : 'Preview locally';
      show.disabled = n !== 1 && n !== 2;
      const unavailable = !n || n > 200 || selected.some(r => !r.selection);
      if (link) link.disabled = unavailable;
      const protectedItems = selected.some(r => (!kept && r.kept) || r.work_id);
      for (const choice of choices) choice.disabled = unavailable || protectedItems;
      if (guided) {
        selectedNames.clear();
        selected.forEach(row => selectedNames.add(row.name));
        daily.forEach(({ input, group }) => {
          const n = group.filter(box => box.checked).length;
          input.checked = n === group.length;
          input.indeterminate = n > 0 && n < group.length;
        });
      }
    }
    const visible = guided ? tabs[tab] : older ? olderCaptures(view.rows) : view.rows;
    for (const [date, day] of captureDays(visible)) {
      if (guided) {
        const label = add(list, 'label', null, 'desk-day');
        const input = add(label, 'input');
        input.type = 'checkbox';
        add(label, 'b', date);
        add(label, 'span', String(day.length));
        const group = [];
        input.onclick = e => e.stopPropagation();
        input.onchange = () => {
          for (const box of group) box.checked = input.checked;
        };
        daily.push({ input, group });
      } else add(list, 'h4', date, 'desktop-note');
      for (const row of day) {
        const line = add(list, 'label', null, 'desktop-row');
        const input = add(line, 'input');
        input.type = 'checkbox';
        input.setAttribute('aria-label', row.name);
        if (guided) input.checked = selectedNames.has(row.name);
        checks.push(input);
        if (guided) daily.at(-1).group.push(input);
        files.push(row);
        add(line, 'bdi', row.name);
        add(
          line,
          'span',
          row.kept
            ? 'Kept'
            : row.work_id
              ? 'Grouped'
              : row.group === 'Screenshots'
                ? 'Older'
                : 'Recent',
          'desktop-note'
        );
      }
    }
    const selectAll = captureSelection({ panel, tools, list, checks, update });
    update();
  }

  async function linkTo(rows, cancel) {
    reset();
    add(panel, 'h3', 'Link to a ticket or workspace');
    const status = add(panel, 'p', 'Checking destinations…');
    button(actions, 'Cancel', cancel);
    try {
      const res = await fetch(`${endpoint}/desktop-destinations`, { cache: 'no-store', signal });
      if (!res.ok) throw Error();
      const { targets } = await res.json();
      if (!status.isConnected) return;
      status.textContent = targets?.length
        ? 'Open tickets here and other active workspaces you own.'
        : 'No eligible destinations. Create a ticket or workspace first.';
      for (const link of targets || []) {
        const line = add(panel, 'div', null, 'desktop-count');
        button(line, link.label, () => preview('link', rows, cancel, null, null, link));
        add(line, 'span', link.ticket ? 'Ticket' : 'Workspace', 'desktop-note');
      }
    } catch {
      status.textContent = 'Destinations unavailable. Nothing was linked.';
    }
  }

  function review() {
    reset();
    const chosen = new Set();
    const choices = controls(() => [...chosen], review);
    const show = button(actions, 'Preview locally', () => inspectImages([...chosen], review));
    const count = add(actions, 'span');
    function update() {
      count.textContent = chosen.size > 200 ? 'Select up to 200 files' : `${chosen.size} selected`;
      for (const choice of choices) choice.disabled = !chosen.size || chosen.size > 200;
      show.disabled = ![1, 2].includes(chosen.size) || [...chosen].some(row => !row.capture);
      show.textContent = chosen.size === 2 ? 'Compare two' : 'Preview locally';
    }
    for (const { group, rows } of desktopGroups(view)) {
      const title = add(panel, 'div', null, 'desktop-count');
      add(title, 'h3', `${group} (${rows.length})`);
      const reason = {
        Screenshots: `Timestamped capture names, unchanged for more than ${view.preference?.days || 7} days (${view.preference?.saved ? 'your Memory preference' : 'default'}).`,
        'Loose documents': 'Loose document extensions at the top of Desktop, outside saved groups.',
        'Temporary exports': 'Names starting with “Export” may be temporary. Check before removing.'
      }[group];
      add(panel, 'p', reason, 'desktop-note');
      const checks = [];
      const all = button(title, 'Select all', () => {
        const select = checks.some(input => !input.checked);
        for (const input of checks) {
          input.checked = select;
          input.onchange();
        }
      });
      all.setAttribute('aria-label', `Select all ${group}`);
      for (const row of rows) {
        const line = add(panel, 'label', null, 'desktop-row');
        const input = add(line, 'input');
        input.type = 'checkbox';
        input.disabled = !row.selection;
        input.onchange = () => {
          if (input.checked) chosen.add(row);
          else chosen.delete(row);
          const allChecked = checks.every(check => check.checked);
          all.textContent = allChecked ? 'Clear selection' : 'Select all';
          all.setAttribute(
            'aria-label',
            allChecked ? `Clear ${group} selection` : `Select all ${group}`
          );
          update();
        };
        if (row.selection) checks.push(input);
        add(line, 'bdi', row.name);
        if (!row.selection) add(line, 'span', 'Read only');
      }
      all.disabled = !checks.length;
    }
    button(actions, 'Back', () => summary());
    update();
  }

  function folderList(folders) {
    reset();
    add(panel, 'h3', 'Folders on Desktop');
    add(panel, 'p', 'Review one folder at a time. Files inside move together.');
    for (const row of folders) {
      const line = add(panel, 'div', null, 'desktop-count');
      const label = add(line, 'div');
      add(label, 'bdi', row.name);
      add(label, 'div', row.folder.note, 'desktop-note');
      if (row.selection)
        button(line, 'Review', () => inspect(row, folders)).setAttribute(
          'aria-label',
          `Review ${row.name}`
        );
    }
    button(actions, 'Back', () => summary());
  }

  function inspect(row, folders) {
    reset();
    const folder = row.folder;
    const again = () => inspect(row, folders);
    add(panel, 'h3', row.name);
    add(panel, 'p', folder.note);
    add(
      panel,
      'p',
      folder.empty
        ? 'Checked all entries: this folder contains no files or folders.'
        : `${folder.count} entries at the top level`
    );
    const list = add(panel, 'ul');
    for (const name of folder.contents || []) add(list, 'li', name);
    if (folder.count > (folder.contents?.length || 0))
      add(panel, 'p', 'Some entries are not shown. Open Files for more.');
    if (folder.project && view.setup) {
      button(
        actions,
        'Create workspace',
        () => preview('project', [row], again),
        'desktop-primary'
      );
      if (view.targets?.length)
        button(actions, 'Connect to workspace…', () => {
          reset();
          add(panel, 'h3', `Connect ${row.name}`);
          for (const target of view.targets)
            button(add(panel, 'div', null, 'desktop-count'), target.name, () =>
              preview('project', [row], again, null, target)
            );
          button(actions, 'Cancel', again);
        });
    }
    controls(() => [row], again, folder);
    button(actions, 'Back', () => folderList(folders));
  }

  function controls(selected, cancel, folder) {
    const choices = [
      button(
        actions,
        'Keep on Desktop',
        () => confirm('keep', selected(), cancel),
        'desktop-primary'
      )
    ];
    if (view.writable) {
      choices.push(button(actions, 'Move to…', () => choosePlace(selected(), cancel)));
      if (!folder || folder.empty)
        choices.push(button(actions, 'Send to Trash', () => preview('trash', selected(), cancel)));
    }
    return choices;
  }

  function choosePlace(rows, cancel) {
    reset();
    add(panel, 'h3', 'Move to a linked folder');
    if (!view.places?.length)
      add(
        panel,
        'p',
        'In Desktop → Files, link a writable folder on the same disk, then review again. Folders in separate workspaces stay separate.'
      );
    for (const place of view.places || []) {
      const line = add(panel, 'div', null, 'desktop-count');
      button(line, place.name, () => preview('move', rows, cancel, place));
      add(line, 'bdi', place.location);
    }
    button(actions, 'Cancel', cancel);
  }

  async function preview(action, rows, cancel, place, target, link) {
    if (busy) return;
    busy = true;
    reset();
    const progress = add(panel, 'p', 'Checking your selection…');
    progress.setAttribute('role', 'status');
    const items = itemsOf(rows);
    const body = { action, items, place, target, link, revision: link ? view.revision : undefined };
    try {
      const { approval } = await post(surface, body, signal);
      if (!approval) throw new Error('Check the selection again.');
      progress.remove();
      if (link) {
        add(panel, 'h3', `Link to ${link.label}`);
        add(
          panel,
          'p',
          `Save a shortcut in this Workbench to ${link.ticket ? 'the ticket' : 'the workspace'} in ${link.slug}. No files move, no attachments are copied and no access is granted.`
        );
        const list = add(panel, 'ul');
        for (const row of rows) add(list, 'li', row.name);
        button(actions, 'Confirm link', () => apply({ ...body, approval }), 'desktop-primary');
        button(actions, 'Cancel', cancel);
        return;
      }
      if (action === 'project') {
        const label = target ? `Connect to ${target.name}` : 'Create workspace';
        add(panel, 'h3', label);
        add(panel, 'p', `${rows[0].name} stays on Desktop.`);
        add(
          panel,
          'p',
          target
            ? `Add a read-only Files link in ${target.name}. Its anchor, agents and tools stay unchanged.`
            : `Create a blank workspace named ${rows[0].name} with this folder as its read-only work folder. Choose a Manager when you open it.`
        );
        add(panel, 'p', 'No plugin is installed and no app opens.');
        button(actions, `Confirm: ${label}`, () => apply({ ...body, approval }), 'desktop-primary');
        button(actions, 'Cancel', cancel);
        return;
      }
      const label = place ? `Move to ${place.name}` : 'Send to Trash';
      add(panel, 'h3', `${label} · ${rows.length}`);
      add(
        panel,
        'p',
        place
          ? `Desktop → ${place.location}. Nothing will be replaced.`
          : 'Desktop → system Trash. To recover an item, open Trash in Finder and drag it back to Desktop.'
      );
      if (rows[0].folder)
        add(
          panel,
          'p',
          place
            ? 'The whole folder moves, including all contents.'
            : 'Only this verified empty folder goes to Trash.'
        );
      const list = add(panel, 'ul');
      for (const row of rows) add(list, 'li', row.name);
      button(
        actions,
        `Confirm: ${label}`,
        () => apply({ ...body, approval }),
        place ? 'desktop-primary' : 'desktop-trash'
      );
      button(actions, 'Cancel', cancel);
    } catch (err) {
      await refresh(err.message);
    } finally {
      busy = false;
    }
  }

  // Obtain an ordinary signed Workbench selection, then recheck the Away
  // version before showing and accepting the existing Keep confirmation.
  async function reviewKeep(finding) {
    if (busy || !dialog.open) return;
    busy = true;
    reset();
    const current = async () => {
      const result = await reviewRequest({
        action: 'file',
        file: { key: 'desktop', workspace, ref: finding.ref }
      });
      const d = result.folders[0].findings[0];
      return (
        dialog.open &&
        d.path === finding.path &&
        d.decisions?.some(item => item.state === 'pending') &&
        !['waiting', 'running'].includes(result.state)
      );
    };
    try {
      view = await readDesktop(workspace, dir.id, signal);
      const row = view.rows.find(
        r => r.name === finding.path && r.selection && !r.folder && !r.kept && !r.work_id
      );
      if (!row || !(await current())) throw new Error();
      confirm(
        'keep',
        [row],
        () => {
          summary();
          findings(finding.ref);
        },
        current
      );
    } catch {
      if (dialog.open) summary('This finding changed or Keep is unavailable. Check Desktop again.');
    } finally {
      busy = false;
    }
  }

  function confirm(action, rows, cancel, current) {
    reset();
    const label = action === 'keep' ? 'Keep on Desktop' : 'Stop keeping';
    add(panel, 'h3', `${label} · ${rows.length}`);
    add(panel, 'p', 'This only changes cleanup suggestions. The originals stay on Desktop.');
    const list = add(panel, 'ul');
    for (const row of rows) add(list, 'li', row.name);
    const items = rows.map(({ name, selection }) => ({ path: name, selection }));
    button(
      actions,
      `Confirm: ${label}`,
      () => apply({ action, items }, 'desktop', current),
      'desktop-primary'
    );
    button(actions, 'Cancel', cancel);
  }

  async function apply(body, route = 'desktop', current) {
    if (busy) return;
    busy = true;
    reset();
    add(panel, 'p', 'Checking your selection…').setAttribute('role', 'status');
    let message, receipt;
    try {
      if (current && !(await current().catch(() => false)))
        throw new Error('The finding changed. Check Desktop again.');
      receipt = await post(route === 'desktop' ? surface : `${endpoint}/${route}`, body, signal);
      message = receipt.message;
      reviewLog?.record(body, receipt);
    } catch (err) {
      message = err.message;
    }
    await refresh(message, receipt);
    if (dialog.open && receipt?.outcomes?.length) {
      const details = document.createElement('details');
      add(details, 'summary', `Receipt · ${receipt.outcomes.length} items`);
      const list = add(details, 'ul');
      for (const row of receipt.outcomes)
        add(list, 'li', `${row.name} · ${row.result}${row.message ? ` · ${row.message}` : ''}`);
      panel.prepend(details);
    }
    busy = false;
  }

  async function refresh(message, receipt) {
    view = await readDesktop(workspace, dir.id, signal, !!guided);
    if (!dialog.open) return;
    if (guided) {
      selectedNames.clear();
      const unavailable = view.status === 'Unavailable' || view.preference?.unavailable;
      const totals = reviewLog.totals(view);
      dialog.querySelector('strong').textContent =
        totals.left == null ? view.status : `${totals.left} screenshots on Desktop`;
      if (unavailable || receipt) {
        reset();
        if (receipt) {
          add(panel, 'h3', 'Cleanup summary');
          for (const [n, label] of [
            [totals.kept, 'Marked to keep'],
            [totals.moved, 'Moved to linked folders'],
            [totals.trashed, 'Sent to Trash'],
            [totals.left, 'Still on Desktop']
          ]) {
            if (n != null) add(add(panel, 'div', label, 'desktop-count'), 'b', String(n));
          }
          if (reviewLog.undo) {
            const undo = reviewLog.undo;
            const notice = add(panel, 'div', undo.text, 'desktop-count');
            button(notice, 'Undo last move', () => apply({ move_id: undo.move_id }, 'undo-move'));
          }
        }
        if (unavailable) {
          add(
            panel,
            'p',
            view.preference?.unavailable
              ? 'Your screenshot preference couldn’t be verified. Check Desktop again before continuing.'
              : 'Desktop is unavailable. Check the link and permissions in Files.'
          );
          button(actions, 'Try again', event => {
            event.currentTarget.disabled = true;
            void refresh();
          });
        } else {
          if (view.status === 'Check incomplete')
            add(panel, 'p', 'Only part of Desktop could be checked.');
          const remaining = olderCaptures(view.rows).length;
          button(
            actions,
            remaining
              ? `Review ${remaining} more older screenshot${remaining === 1 ? '' : 's'}`
              : 'Review screenshots',
            () => {
              tab = 'Older';
              captures();
            },
            'desktop-primary'
          );
        }
      } else captures();
      if (message) {
        const note = add(panel, 'p', message, 'desktop-message');
        note.setAttribute('role', 'status');
        panel.prepend(note);
      }
      return;
    }
    if (!screenshots && view.visit) {
      if (previousVisit === undefined) {
        previousVisit = view.last_visit || '';
        // Only an actual open counts, never a station, HQ poll or reload of a choice.
        void post(`${endpoint}/desktop`, { action: 'visit', revision: view.visit }, signal).catch(
          () => {}
        );
      }
      view.last_visit = previousVisit;
    }
    if (screenshots) {
      // This entry point offers only the exact unkept screenshot group. No
      // folder, unkeep or unrelated undo controls from the full workbench.
      const current = view.screenshot_revision === screenshots && view.writable;
      view.rows = current
        ? view.rows.filter(row => row.group === 'Screenshots' && !row.folder && !row.kept)
        : [];
      view.undo = null;
      view.suggestions = view.rows.length;
      if (!current) {
        view.status = 'Unavailable';
        message ||= 'Desktop is read only, changed or unavailable. Request a new review.';
      }
    }
    dialog.querySelector('strong').textContent = view.status;
    if (screenshots && view.rows.length && !message) review();
    else summary(message);
  }
  async function enter() {
    if (guided || !dir.desktopManual || screenshots) return refresh();
    const draft = await desktopDraft(workspace, dir.id, signal).catch(() => null);
    if (!dialog.open) return;
    if (draft?.look_state && !['looking', 'failed'].includes(draft.look_state)) return refresh();
    reset();
    const offer = draft?.look_link && draft.name === manager;
    dialog.querySelector('strong').textContent = 'Open to check';
    if (offer) {
      add(panel, 'h3', `Want ${manager} to take a first look?`);
      add(
        panel,
        'p',
        'This optional ticket gives your manager listing tools. A configured model may receive names, structure and metadata. No file contents, thumbnails, indexing, rules or moves.'
      );
      button(
        actions,
        'Allow and start first look',
        async () => {
          if (busy) return;
          busy = true;
          reset();
          try {
            await post(
              `/api/workspaces/${encodeURIComponent(workspace)}/folder-manager-look`,
              { agent: manager, link: draft.look_link },
              signal
            );
            location.reload();
          } catch {
            busy = false;
            add(panel, 'p', 'Could not verify the ticket. Reopen to check its status.');
          }
        },
        'desktop-primary'
      );
    } else {
      add(
        panel,
        'p',
        draft?.look_state === 'looking'
          ? draft.look_waiting
            ? 'Waiting to look. Your manager starts once the other looks end.'
            : 'Your manager is checking names. Reopen to see the result.'
          : draft?.look_failure || 'First look is unavailable. Check the folder and manager.'
      );
    }
    add(
      panel,
      'p',
      'Or list files locally without starting a ticket or giving your manager access.'
    );
    button(actions, 'Browse locally', () => refresh());
    button(actions, 'Not now', () => exit());
  }
  if (away && !screenshots) {
    add(panel, 'p', 'Saved Away findings. No files moved.');
    button(actions, 'Open workbench', () => enter());
    findings(away.ref);
  } else void enter();
}
