import { loadLinkedPage } from './home-tree-sources.js';
import { iconHTML, rowIconName } from './home-tree-icons.js';
import { escapeHtml as esc } from './note-editor.js';
import { canDrop, countItems, holdsAlready, isFolder, movable } from './workspace-files-actions.js';
import { parentOf, SplitDirectory } from './workspace-split-directory.js';

const DRAG = 'application/x-ori-split-selection';
const sideNames = ['Left', 'Right'];

function refusal(rows, dest, newFolder) {
  if (!rows.length) return 'Select items to move.';
  if (!rows.every(movable)) return 'This selection cannot be moved.';
  if (!dest?.destinationSelection) return 'This folder is not available for moves.';
  if (holdsAlready(rows, dest)) {
    if (newFolder === null) return 'Already in this folder.';
  } else if (!canDrop(rows, dest)) return 'A folder cannot move into itself or a subfolder.';
  return newFolder === '' ? 'Enter a new folder name.' : '';
}

function paneHTML(side) {
  const label = sideNames[side];
  return `<section class="wf-split-pane" data-side="${side}" aria-label="${label} pane">
    <header><span class="wf-kicker">${label} pane</span><button type="button" class="wf-action" data-up aria-label="Up one folder">${iconHTML('back')} Up</button><strong data-path></strong></header>
    <div class="wf-split-list" tabindex="-1" aria-label="Folder contents"></div>
    <footer><div class="wf-split-selection"><span data-summary></span><label><input type="checkbox" data-multiple> Select multiple</label></div><div class="wf-actions"><button type="button" class="wf-action" data-move></button><button type="button" class="wf-action" data-new-folder aria-expanded="false">New folder…</button></div>
    <label hidden>New folder name <input type="text" maxlength="255" autocomplete="off"></label></footer></section>`;
}

// The Contents tree stays mounted behind two peer browsers. They share a
// verified link, not navigation state, selection, or displayed path authority.
export function mountSplitView(view, root, path, seeds, trigger) {
  const panel = document.createElement('section');
  panel.className = 'wf-split';
  panel.setAttribute('aria-label', 'Split view');
  panel.innerHTML = `<header class="wf-split-head"><div><span class="wf-kicker">Workspace files</span><h2 tabindex="-1">Split view</h2></div><div class="wf-actions"><label hidden>Linked folder <select></select></label><button class="wf-action" type="button" data-refresh>Refresh</button><button class="wf-action" type="button" data-done>Done</button></div></header>
    <p class="wf-split-guide">Drag files or folders to the other pane to move them. Drop on a folder to move inside it.</p>
    <div class="wf-split-pair">${paneHTML(0)}${paneHTML(1)}</div><div class="wf-split-result"></div>`;
  view.article.after(panel);
  const q = s => panel.querySelector(s);
  const status = view.host.querySelector('.wf-trash-status');
  const undo = view.host.querySelector('.wf-undo-line');
  const marker = document.createComment('Files status');
  status.before(marker);
  q('.wf-split-result').append(status, undo);
  status.textContent = '';
  const scroll = view.tree.offsetHeight ? view.tree.scrollTop : view.previewScroll || 0;
  const pathLabel = path => [root.label, path].filter(Boolean).join('/');
  const elements = [...panel.querySelectorAll('[data-side]')];
  const panes = elements.map(
    (_, side) =>
      new SplitDirectory(
        root,
        r => loadLinkedPage(r, { fetchImpl: view.scopedFetch() }),
        () => draw(side)
      )
  );
  let intent,
    drag,
    highlight,
    closed = false;
  const nameInput = side => elements[side].querySelector('input[type="text"]');
  const folderName = side =>
    nameInput(side).parentElement.hidden ? null : nameInput(side).value.trim();
  function syncActions() {
    for (const [i, el] of elements.entries()) {
      const p = panes[i],
        rows = [...p.picked],
        dest = panes[1 - i].page?.folder;
      const name = folderName(i);
      const move = el.querySelector('[data-move]');
      const reason = refusal(rows, dest, name);
      el.querySelector('[data-summary]').textContent =
        p.error ||
        (!p.page
          ? 'Loading…'
          : rows.length
            ? `${rows.length} selected${rows.some(r => r.song) ? ' · Includes a song on the map' : ''}${reason ? ` · ${reason}` : ''}`
            : `${p.page.entries.length} items${p.page.partial ? ' · Partial listing' : ''}`);
      move.textContent = `Move${rows.length ? ` ${countItems(rows)}` : ''} ${i ? '←' : '→'}`;
      move.disabled = !!(reason || intent || view.trashing);
      move.title =
        reason || `Move to ${pathLabel([dest?.meta.path, name].filter(Boolean).join('/'))}`;
      el.querySelector('[data-new-folder]').disabled =
        !rows.length || !dest?.destinationSelection || !!view.trashing;
    }
  }
  function cancelReview() {
    if (intent && !q('.wf-split-pair').inert)
      status.textContent = 'Selection or destination changed. Move again when ready.';
    intent = null;
  }
  function draw(side) {
    if (closed) return;
    cancelReview();
    drag = null;
    clearHighlight();
    const p = panes[side],
      el = elements[side],
      list = el.querySelector('.wf-split-list');
    const focused = list.contains(document.activeElement);
    el.querySelector('[data-path]').textContent = pathLabel(p.path);
    el.querySelector('[data-up]').disabled = !p.path;
    list.innerHTML = p.page
      ? p.page.entries
          .map(
            (
              r,
              i
            ) => `<div class="wf-split-row" data-index="${i}" ${movable(r) ? 'draggable="true"' : ''}>
      <button type="button" data-pick aria-pressed="${p.picked.has(r)}">${iconHTML(rowIconName(r))}<span>${esc(r.label)}</span></button>
      ${isFolder(r) ? `<button type="button" data-open aria-label="Open ${esc(r.label)}" title="Open folder">${iconHTML('caretRight')}</button>` : ''}</div>`
          )
          .join('') || '<p>Empty folder</p>'
      : `<p>${esc(p.error || 'Loading…')}</p>`;
    list.scrollTop = 0;
    if (focused) list.focus({ preventScroll: true });
    syncActions();
  }
  function clearHighlight() {
    highlight?.classList.remove('wf-receiving');
    highlight = null;
  }
  function pick(i, row, event = {}) {
    cancelReview();
    panes[i].pick(row, {
      toggle:
        event.metaKey || event.ctrlKey || elements[i].querySelector('[data-multiple]').checked,
      range: event.shiftKey
    });
    const p = panes[i];
    elements[i]
      .querySelectorAll('[data-index]')
      .forEach(el =>
        el
          .querySelector('[data-pick]')
          .setAttribute('aria-pressed', String(p.picked.has(p.page.entries[el.dataset.index])))
      );
    syncActions();
  }
  function resetName(i) {
    const input = nameInput(i);
    input.value = '';
    input.parentElement.hidden = true;
    elements[i].querySelector('[data-new-folder]').setAttribute('aria-expanded', 'false');
  }
  async function move(i, rows, dest, name) {
    if (closed || intent || view.trashing) return;
    const from = panes[i].page,
      to = panes[1 - i].page;
    if (
      !from ||
      !to ||
      !rows.every(r => from.entries.includes(r)) ||
      !(dest === to.folder || to.entries.includes(dest))
    )
      return;
    const reason = refusal(rows, dest, name);
    if (!view.splitRoots().some(r => r.id === root.id) || rows.some(r => view.opening.has(r.id))) {
      status.textContent = 'Selection unavailable. Refresh Files and select the items again.';
      return;
    }
    if (reason) {
      status.textContent = reason;
      return;
    }
    const mine = (intent = {});
    let writing = false;
    const current = () =>
      !closed &&
      !view.trashing &&
      intent === mine &&
      panes[i].page === from &&
      panes[1 - i].page === to;
    const items = rows.map(r => ({ path: r.meta.path, selection: r.meta.moveSelection }));
    const target = pathLabel([dest.meta.path, name].filter(Boolean).join('/'));
    syncActions();
    status.textContent = `Checking move to ${target}…`;
    try {
      const review = await view.describeMove(view.moveBase(rows[0]), items, dest, name);
      if (!current()) return;
      if (review.refusal) {
        status.textContent = review.refusal;
        return;
      }
      // A drop authorizes an ordinary move. Never silently accept an
      // exceptional server warning (e.g. close a set-up song before moving).
      if (
        review.lines.length &&
        !window.confirm(`${review.lines.join('\n\n')}\n\nMove ${countItems(rows)} to ${target}?`)
      ) {
        status.textContent = 'Move cancelled.';
        return;
      }
      if (!current()) return;
      writing = true;
      q('.wf-split-pair').inert = true;
      q('.wf-split-head').inert = true;
      resetName(i);
      await view.commitMove(rows, items, dest, name);
    } catch (err) {
      if (current()) status.textContent = err.message || 'Could not check this move.';
    } finally {
      if (intent === mine) intent = null;
      if (!closed) {
        if (writing) q('.wf-split-pair').inert = q('.wf-split-head').inert = false;
        syncActions();
      }
    }
  }
  for (const [i, el] of elements.entries()) {
    const p = panes[i];
    const rowAt = node => p.page?.entries[node.closest('[data-index]')?.dataset.index];
    el.onclick = e => {
      const row = rowAt(e.target);
      if (e.target.closest('[data-pick]')) pick(i, row, e);
      else if (e.target.closest('[data-open]')) void p.open(row);
      else if (e.target.closest('[data-up]')) void p.refresh(parentOf(p.path));
      else if (e.target.closest('[data-move]'))
        void move(i, [...p.picked], panes[1 - i].page?.folder, folderName(i));
      else if (e.target.closest('[data-new-folder]')) {
        cancelReview();
        const input = nameInput(i);
        input.parentElement.hidden = !input.parentElement.hidden;
        el.querySelector('[data-new-folder]').setAttribute(
          'aria-expanded',
          String(!input.parentElement.hidden)
        );
        if (!input.parentElement.hidden) input.focus();
        syncActions();
      }
    };
    el.ondblclick = e => {
      if (e.target.closest('[data-pick]')) void p.open(rowAt(e.target));
    };
    nameInput(i).oninput = () => {
      cancelReview();
      syncActions();
    };
    el.ondragstart = e => {
      const row = rowAt(e.target);
      if (!movable(row) || view.trashing || closed) {
        e.preventDefault();
        return;
      }
      if (!p.picked.has(row)) {
        p.picked.clear();
        pick(i, row);
      }
      cancelReview();
      const rows = [...p.picked];
      if (!rows.every(movable)) {
        e.preventDefault();
        return;
      }
      drag = { side: i, page: p.page, rows };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(DRAG, 'move');
    };
    // Only the in-memory selection from the OTHER live pane can be dropped.
    // No external file, DOM path, or transfer payload is an item identity.
    function target(e) {
      if (
        !drag ||
        i === drag.side ||
        panes[drag.side].page !== drag.page ||
        !p.page ||
        !e.dataTransfer.types.includes(DRAG)
      )
        return null;
      const row = rowAt(e.target);
      return isFolder(row) ? row : p.page.folder;
    }
    el.ondragover = e => {
      const dest = target(e);
      if (!dest) return;
      e.preventDefault();
      clearHighlight();
      const why = refusal(drag.rows, dest, null);
      e.dataTransfer.dropEffect = why ? 'none' : 'move';
      if (!why) {
        highlight = dest === p.page.folder ? el : e.target.closest('[data-index]');
        highlight.classList.add('wf-receiving');
      }
      status.textContent = why || `Drop to move to ${pathLabel(dest.meta.path)}`;
    };
    el.ondragleave = e => {
      if (!el.contains(e.relatedTarget)) clearHighlight();
    };
    el.ondrop = e => {
      const dest = target(e);
      if (!dest) return;
      e.preventDefault();
      const { side, rows } = drag;
      drag = null;
      clearHighlight();
      void move(side, rows, dest, null);
    };
    el.ondragend = () => {
      if (drag) status.textContent = '';
      drag = null;
      clearHighlight();
    };
  }
  function relist() {
    for (const p of panes) void p.refresh();
  }
  function close(restoreFocus = true) {
    closed = true;
    intent = drag = null;
    for (const p of panes) p.turn++;
    marker.replaceWith(status, undo);
    panel.remove();
    view.split = null;
    view.host.classList.remove('wf-splitting');
    if (restoreFocus) {
      view.paintPreview();
      if (trigger?.isConnected && trigger.offsetHeight) trigger.focus({ preventScroll: true });
      else view.focusRow(view.focusKey);
      view.tree.scrollTop = scroll;
    }
  }
  function syncRoots() {
    const select = q('select'),
      roots = view.splitRoots();
    select.parentElement.hidden = roots.length < 2;
    select.innerHTML = roots
      .map(
        r =>
          `<option value="${esc(r.id)}" ${r.id === root.id ? 'selected' : ''}>${esc(r.label)}</option>`
      )
      .join('');
  }
  syncRoots();
  q('select').onchange = e => {
    const next = view.splitRoots().find(r => r.id === e.target.value);
    if (next && !view.trashing) {
      close(false);
      view.openSplit(next);
    }
  };
  q('[data-refresh]').onclick = () => view.refreshLinks(root.workspaceId);
  q('[data-done]').onclick = () => close();
  view.host.classList.add('wf-splitting');
  void panes[0].refresh(path, seeds);
  void panes[1].refresh(path);
  q('h2').focus();
  return { root, close, relist, syncRoots };
}
