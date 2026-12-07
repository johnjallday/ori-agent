// A second disclosure path, never a second source selection. Each child comes
// from its parent's entries response in this link (including its move token).
import { loadLinkedPage } from './home-tree-sources.js';
import { iconHTML } from './home-tree-icons.js';
import { escapeHtml as esc } from './note-editor.js';
import { movePlace } from './workspace-files-actions.js';

export class MoveFolders {
  constructor(root, read, change) {
    this.root = root;
    this.read = read;
    this.change = change;
    this.turn = 0;
  }

  async refresh(path = this.chosen?.meta.path) {
    const turn = ++this.turn;
    this.trail = [];
    this.chosen = null;
    this.error = '';
    let row = this.root;
    while (row) {
      const level = { row };
      this.trail.push(level);
      this.change();
      if (!(await this.list(level, turn))) return;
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
    const turn = ++this.turn;
    this.error = '';
    this.chosen = null;
    this.trail.length = index >= 0 ? index : parent + 1;
    const level = { row: this.trail.length ? row : this.root };
    this.trail.push(level);
    this.change();
    if (await this.list(level, turn)) {
      this.chosen = level.row;
      this.change();
    }
  }
}

export function mountMovePane(view, root, rows) {
  const pane = document.createElement('section');
  pane.className = 'wf-move-pane';
  pane.setAttribute('aria-label', 'Move destination');
  pane.innerHTML = `<span class="wf-kicker">Organize originals</span><h2 tabindex="-1">Choose a destination</h2><dl class="wf-move-paths"><dt>From</dt><dd data-from></dd><dt>To</dt><dd data-to></dd></dl><div class="wf-destinations" role="group" aria-label="Destination folders"></div><p data-list-status role="status"></p><div data-review></div><div class="wf-actions"><button type="button" class="wf-action" data-end>Cancel</button></div>`;
  view.article.after(pane);
  const q = s => pane.querySelector(s);
  const tree = q('.wf-destinations');
  let rendered = [];
  const browser = new MoveFolders(
    root,
    row => loadLinkedPage(row, { fetchImpl: view.scopedFetch() }),
    draw
  );
  const state = { pane, browser, rows, updateSource, close };
  const pathLabel = path => [root.label, path].filter(Boolean).join('/');
  function updateSource() {
    q('[data-from]').textContent =
      state.rows.map(r => pathLabel(movePlace(r).path)).join('\n') || 'Select items in Contents.';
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
      return `<li><button type="button" data-dest="${index}" aria-expanded="${open}" aria-pressed="${browser.chosen?.id === row.id}">${iconHTML(open ? 'caretDown' : 'caretRight', { size: 12 })}${iconHTML('folder')}<span>${esc(row.label)}</span></button>${children}</li>`;
    };
    tree.innerHTML = `<ul>${branch(root, 0)}</ul>`;
    if (focus)
      q(`[data-dest="${rendered.findIndex(r => r.id === focus.id)}"]`)?.focus({
        preventScroll: true
      });
    const last = browser.trail.at(-1);
    q('[data-to]').textContent = browser.chosen
      ? pathLabel(browser.chosen.meta.path)
      : 'Choose a folder below.';
    q('[data-list-status]').textContent =
      browser.error ||
      (!last?.folders
        ? 'Loading folders…'
        : `${last.folders.length} folders · ${last.files} files${last.partial ? ' · Partial listing' : ''}`);
    state.onChange?.();
  }
  function close() {
    browser.turn++;
    pane.remove();
    view.movePane = null;
    view.host.classList.remove('wf-moving');
    view.showPreview = !window.matchMedia('(max-width: 700px)').matches && !!view.selected;
    view.paintPreview();
    view.focusRow(view.focusKey);
  }
  tree.onclick = event => {
    const button = event.target.closest('[data-dest]');
    if (button) void browser.choose(rendered[button.dataset.dest]);
  };
  q('[data-end]').onclick = close;
  view.host.classList.add('wf-moving', 'wf-reading');
  updateSource();
  void browser.refresh();
  q('h2').focus();
  return state;
}
