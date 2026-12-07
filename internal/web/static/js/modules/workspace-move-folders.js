// A second disclosure path, never a second source selection. Each child comes
// from its parent's entries response in this link (including its move token).
import { loadLinkedPage } from './home-tree-sources.js';
import { iconHTML } from './home-tree-icons.js';
import { escapeHtml as esc } from './note-editor.js';
import {
  canDrop,
  countItems,
  holdsAlready,
  movePlace,
  movesAsFolder
} from './workspace-files-actions.js';

export class MoveFolders {
  constructor(root, read, change) {
    this.root = root;
    this.read = read;
    this.change = change;
    this.turn = 0;
  }

  async refresh(path = this.requestedPath) {
    this.requestedPath = path;
    const turn = ++this.turn;
    this.trail = [];
    this.chosen = null;
    this.error = '';
    let row = this.root;
    while (row) {
      const level = { row };
      this.trail.push(level);
      this.change();
      if (!(await this.list(level, turn)) || turn !== this.turn) return;
      if (path == null || path === row.meta.path) {
        if (path != null) this.chosen = level.row;
        break;
      }
      row = level.folders.find(f => path === f.meta.path || path.startsWith(`${f.meta.path}/`));
      if (!row) this.error = 'That destination is no longer listed. Choose a folder again.';
    }
    this.change();
  }

  async list(level, turn) {
    try {
      const { rows, destinationSelection } = await this.read(level.row);
      if (turn !== this.turn) return false;
      if (level.row === this.root) level.row = { ...this.root, destinationSelection };
      level.folders = rows
        .filter(r => r.kind === 'linkedFolder')
        .map(r => ({ ...r, destinationSelection: r.meta.destinationSelection }));
      level.files = rows.filter(r => r.kind === 'linkedFile').length;
      level.names = new Set(rows.filter(r => r.meta).map(r => r.label));
      level.partial = rows.some(r => r.kind === 'status');
      return true;
    } catch (err) {
      if (turn === this.turn) {
        this.error = err.message || 'Could not list this folder.';
        this.change();
      }
      return false;
    }
  }

  async choose(row) {
    // Resolve the rendered row against this browser, not a path from the DOM,
    // a drag payload, a different link, or the tree on the left.
    const index = this.trail.findIndex(l => l.row === row);
    const parent = this.trail.findIndex(l => l.folders?.includes(row));
    if (index < 0 && parent < 0) return;
    this.requestedPath = row.meta.path;
    const turn = ++this.turn;
    this.error = '';
    this.chosen = null;
    this.trail.length = index >= 0 ? index : parent + 1;
    const level = { row: this.trail.length ? row : this.root };
    this.trail.push(level);
    this.change();
    if ((await this.list(level, turn)) && turn === this.turn) {
      this.chosen = level.row;
      this.change();
    }
  }
}

function reviewBlock(batch, dest, newFolder, live, busy) {
  if (busy) return 'Working…';
  if (!batch.length) return '';
  if (!live) return 'Selection changed or outside this linked folder. Select the items again.';
  if (!dest) return '';
  if (!dest.destinationSelection) return 'This folder is not available for moves.';
  if (holdsAlready(batch, dest)) {
    if (newFolder == null) return 'Already in this folder. Choose New folder… to make one here.';
  } else if (!canDrop(batch, dest))
    return 'A folder cannot move into itself or one of its subfolders.';
  if (newFolder != null && !newFolder.trim()) return 'Enter a new folder name.';
  return null;
}

export function mountMovePane(view, root, rows) {
  const pane = document.createElement('section');
  pane.className = 'wf-move-pane';
  pane.setAttribute('aria-label', 'Move destination');
  pane.innerHTML = `
    <button type="button" class="wf-back" data-back>${iconHTML('back')}Back to files</button>
    <span class="wf-kicker">Organize originals</span><h2 tabindex="-1">Choose a destination</h2>
    <dl class="wf-move-paths"><dt>From</dt><dd data-from></dd><dt>To</dt><dd data-to></dd></dl>
    <div class="wf-destinations" role="group" aria-label="Destination folders"></div>
    <p data-list-status role="status"></p><button type="button" class="wf-action" data-refresh-move hidden>Refresh folders</button>
    <div class="wf-actions"><button type="button" class="wf-action" data-new-folder>New folder…</button><label hidden>New folder name <input type="text" maxlength="255" autocomplete="off"></label></div>
    <p data-warning></p><p data-review role="status"></p>
    <div class="wf-actions"><button type="button" class="wf-action" data-confirm disabled>Move</button><button type="button" class="wf-action" data-end>Cancel</button><button type="button" class="wf-action" data-pick-more hidden>Choose files</button></div>`;
  view.article.after(pane);
  const q = s => pane.querySelector(s);
  const tree = q('.wf-destinations');
  let sourceScroll = view.tree.offsetHeight ? view.tree.scrollTop : view.previewScroll || 0;
  let rendered = [];
  const browser = new MoveFolders(
    root,
    row => loadLinkedPage(row, { fetchImpl: view.scopedFetch() }),
    draw
  );
  const name = q('input');
  const confirm = q('[data-confirm]');
  const notes = q('[data-review]');
  const liveStatus = view.host.querySelector('.wf-trash-status');
  const undo = view.host.querySelector('.wf-undo-line');
  const marker = document.createComment('Move status');
  liveStatus.before(marker);
  pane.append(liveStatus, undo);
  liveStatus.textContent = '';
  let review;
  const link = movePlace(rows[0]);
  const state = {
    browser,
    rows,
    setRows,
    check,
    close,
    finished,
    showDestination,
    relist: () => void browser.refresh()
  };
  const pathLabel = path => [root.label, path].filter(Boolean).join('/');
  function setRows(next) {
    state.rows = next;
    q('[data-from]').textContent =
      next
        .map(r => {
          const place = movePlace(r);
          const label =
            place.dirId === link.dirId && place.workspaceId === link.workspaceId
              ? root.label
              : r.meta?.dirName;
          return [label, place.path || r.label].filter(Boolean).join('/');
        })
        .join('\n') || 'Select the next batch in Contents.';
    confirm.textContent = next.length ? `Move ${countItems(next)}` : 'Move';
    q('[data-warning]').textContent = next.length
      ? [
          'These originals will move. Nothing will be overwritten.',
          next.some(movesAsFolder) ? 'Folders move with all their contents.' : '',
          next.some(r => r.song) ? 'This selection includes a song on the map.' : ''
        ]
          .filter(Boolean)
          .join(' ')
      : '';
    q('[data-end]').textContent = next.length ? 'Cancel' : 'Done';
    check();
  }

  // Review identity is the exact source snapshot, the destination listing
  // object, and the optional name. Invalidate synchronously on every edit;
  // even an older successful response cannot arm a different move.
  function check() {
    const dest = browser.chosen;
    const batch = state.rows;
    const newFolder = name.parentElement.hidden ? null : name.value.trim();
    const live =
      view.moveRowsLive(batch, link) &&
      batch.length === view.picked.size &&
      batch.every(r => view.picked.get(r.id)?.meta.moveSelection === r.meta.moveSelection);
    const reason = reviewBlock(batch, dest, newFolder, live, view.trashing);
    const add = q('[data-new-folder]');
    add.disabled = !dest?.destinationSelection || view.trashing;
    name.disabled = !!view.trashing;
    q('[data-back]').disabled = q('[data-end]').disabled = !!view.trashing;
    q('[data-to]').textContent = dest
      ? pathLabel([dest.meta.path, newFolder].filter(Boolean).join('/'))
      : 'Choose a folder below.';
    if (
      review &&
      review.batch === batch &&
      review.dest === dest &&
      review.newFolder === newFolder &&
      review.reason === reason
    )
      return;
    const current = (review = { batch, dest, newFolder, reason });
    confirm.disabled = true;
    q('[data-refresh-move]').hidden = !(browser.error || (batch.length && !live));
    notes.textContent = reason || '';
    if (reason !== null) return;
    notes.textContent = 'Checking move…';
    current.items = batch.map(r => ({ path: movePlace(r).path, selection: r.meta.moveSelection }));
    view
      .describeMove(view.moveBase(batch[0]), current.items, dest, newFolder)
      .then(result => {
        if (review !== current || !pane.isConnected) return;
        const conflicts =
          newFolder == null &&
          batch.some(r => browser.trail.at(-1)?.names?.has(movePlace(r).path.split('/').at(-1)));
        notes.textContent =
          result.refusal ||
          [
            ...result.lines,
            conflicts
              ? 'This folder already contains a selected name. Conflicting items stay in place.'
              : ''
          ]
            .filter(Boolean)
            .join(' ');
        current.ready = !result.refusal;
        confirm.disabled = !current.ready;
      })
      .catch(err => {
        if (review === current && pane.isConnected) {
          notes.textContent = err.message || 'Could not check this move.';
          q('[data-refresh-move]').hidden = false;
        }
      });
  }

  function finished(dest, newFolder) {
    browser.requestedPath = [dest.meta.path, newFolder].filter(Boolean).join('/');
    name.parentElement.hidden = true;
    name.value = '';
    q('[data-new-folder]').textContent = 'New folder…';
    q('[data-pick-more]').hidden = false;
    setRows([]);
    q('h2').focus({ preventScroll: true });
  }

  function showDestination() {
    if (view.tree.offsetHeight) sourceScroll = view.tree.scrollTop;
    state.selectingSource = false;
    view.host.classList.remove('wf-picking-sources');
    view.host.classList.add('wf-reading');
    q('h2').focus();
  }
  function draw() {
    if (!pane.isConnected) return;
    const focus = rendered[document.activeElement?.dataset.dest];
    rendered = [];
    const branch = (row, i) => {
      const level = browser.trail[i];
      const open = level?.row.id === row.id;
      const index = rendered.push(open ? level.row : row) - 1;
      const children =
        open && level.folders?.length
          ? `<ul>${level.folders.map(r => branch(r, i + 1)).join('')}</ul>`
          : '';
      return `<li><button type="button" data-dest="${index}" title="${esc(pathLabel(row.meta.path))}" aria-expanded="${open}" aria-pressed="${browser.chosen?.id === row.id}">${iconHTML(open ? 'caretDown' : 'caretRight', { size: 12 })}${iconHTML('folder')}<span>${esc(row.label)}</span></button>${children}</li>`;
    };
    tree.innerHTML = `<ul>${branch(root, 0)}</ul>`;
    if (focus)
      q(`[data-dest="${rendered.findIndex(r => r.id === focus.id)}"]`)?.focus({
        preventScroll: true
      });
    const last = browser.trail.at(-1);
    q('[data-list-status]').textContent =
      browser.error ||
      (!last?.folders
        ? 'Loading folders…'
        : `${last.folders.length} folder${last.folders.length === 1 ? '' : 's'} · ${last.files} file${last.files === 1 ? '' : 's'}${last.partial ? ' · Partial listing' : ''}`);
    check();
    if (browser.error) q('[data-refresh-move]').hidden = false;
  }
  function close() {
    browser.turn++;
    if (view.tree.offsetHeight) sourceScroll = view.tree.scrollTop;
    marker.replaceWith(liveStatus, undo);
    pane.remove();
    view.movePane = null;
    view.host.classList.remove('wf-moving', 'wf-picking-sources');
    view.showPreview = !window.matchMedia('(max-width: 700px)').matches && !!view.selected;
    view.paintPreview();
    view.focusRow(view.focusKey);
    view.tree.scrollTop = sourceScroll;
  }
  tree.onclick = event => {
    const button = event.target.closest('[data-dest]');
    if (button && !view.trashing) void browser.choose(rendered[button.dataset.dest]);
  };
  for (const type of ['dragover', 'drop'])
    tree.addEventListener(type, event => {
      const button = event.target.closest('[data-dest]');
      if (
        !button ||
        view.trashing ||
        !view.dragRows ||
        !view.moveRowsLive(view.dragRows, link) ||
        !event.dataTransfer?.types.includes('application/x-ori-tree-selection')
      )
        return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (type === 'drop') {
        const dragged = view.dragRows;
        view.dragRows = null;
        if (dragged.length === 1 && !view.picked.has(dragged[0].id)) view.pick(dragged[0], 'only');
        setRows(dragged);
        void browser.choose(rendered[button.dataset.dest]);
      }
    });
  q('[data-new-folder]').onclick = () => {
    name.parentElement.hidden = !name.parentElement.hidden;
    q('[data-new-folder]').textContent = name.parentElement.hidden
      ? 'New folder…'
      : 'Use existing folder';
    check();
    if (!name.parentElement.hidden) name.focus();
  };
  name.oninput = check;
  confirm.onclick = async () => {
    check();
    if (!review?.ready || view.trashing || !pane.isConnected) return;
    const { batch, items, dest, newFolder } = review;
    review = null;
    const source = view.tree;
    source.inert = true;
    try {
      const sending = view.commitMove(batch, items, dest, newFolder);
      check();
      await sending;
    } finally {
      source.inert = false;
      if (pane.isConnected) check();
    }
  };
  q('[data-pick-more]').onclick = () => {
    state.selectingSource = true;
    view.host.classList.add('wf-picking-sources');
    view.paintPreview();
    view.paintTree();
    view.focusRow(view.focusKey);
  };
  q('[data-refresh-move]').onclick = () => view.refreshLinks(link.workspaceId);
  q('[data-back]').onclick = q('[data-end]').onclick = close;
  view.host.classList.add('wf-moving', 'wf-reading');
  setRows(rows);
  void browser.refresh();
  q('h2').focus();
  return state;
}
