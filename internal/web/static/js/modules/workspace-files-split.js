import { loadLinkedPage } from './home-tree-sources.js';
import { iconHTML, rowIconName } from './home-tree-icons.js';
import { escapeHtml as esc } from './note-editor.js';
import { canDrop, countItems, holdsAlready, isFolder, movable } from './workspace-files-actions.js';
import { parentOf, SplitDirectory } from './workspace-split-directory.js';
import { canSuggest } from './workspace-folder-proposal.js';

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
    <header><span class="wf-kicker">${label} pane</span><button type="button" class="wf-action" data-up aria-label="Up one folder" title="Up one folder">${iconHTML('folderUp', { size: 20 })}</button><strong data-path></strong></header>
    <div class="wf-split-list" role="group" tabindex="-1" aria-label="Folder contents"></div>
    <footer><span data-summary role="status"></span><div class="wf-actions"><button type="button" class="wf-action" data-move></button><button type="button" class="wf-action" data-new-folder aria-expanded="false">New folder…</button><button type="button" class="wf-action" data-suggest hidden title="Ask your agent using only selected filenames, types and available folder names, with earlier decisions and rules from this folder">Suggest folders…</button></div>
    <label hidden>New folder name <input type="text" maxlength="255" autocomplete="off"></label></footer></section>`;
}

// Nested lists with disclosure buttons: expanding shows children in place;
// opening a folder changes the pane location (and its background drop target).
function treeHTML(pane, branch, rows) {
  if (!branch.entries) return `<p>${esc(branch.error || 'Loading…')}</p>`;
  if (!branch.entries.length && !branch.partial) return '<p>Empty folder</p>';
  const items = branch.entries.map(r => {
    const n = rows.push(r) - 1,
      label = esc(r.label),
      picked = pane.picked.has(r);
    const folder = isFolder(r),
      nested = folder && pane.branches.get(r.meta.path);
    const toggle = nested ? 'Collapse' : 'Expand';
    const disclosure = folder
      ? `<button type="button" data-disclose aria-expanded="${!!nested}" aria-label="${toggle} ${label}" title="${toggle} folder">${iconHTML(nested ? 'caretDown' : 'caretRight', { size: 12 })}</button>`
      : '<span class="wf-disclosure-space"></span>';
    const open = folder
      ? `<button type="button" data-open aria-label="Open ${label}" title="Open in this pane">${iconHTML('arrowRight')}</button>`
      : '';
    return `<li><div class="wf-split-row" data-index="${n}" ${movable(r) ? 'draggable="true"' : ''}>${disclosure}
      <button type="button" data-pick aria-pressed="${picked}">${iconHTML(rowIconName(r))}<span>${label}</span></button>${open}
      <label class="wf-row-check"><input type="checkbox" data-check aria-label="Select ${label}" ${picked ? 'checked' : ''}></label></div>
      ${nested ? `<div class="wf-split-branch" data-owner="${n}">${treeHTML(pane, nested, rows)}</div>` : ''}</li>`;
  });
  return `<ul>${items.join('')}</ul>${branch.partial ? '<p>Partial listing — this folder has more entries.</p>' : ''}`;
}

// The Contents tree stays mounted behind two peer browsers. They share a
// verified link, not navigation state, selection, or displayed path authority.
export function mountSplitView(view, root, path, seeds, trigger) {
  const panel = document.createElement('section');
  panel.className = 'wf-split';
  panel.setAttribute('aria-label', 'Split view');
  panel.innerHTML = `<header class="wf-split-head"><div><span class="wf-kicker">Workspace files</span><h2 tabindex="-1">Split view</h2></div><div class="wf-actions"><label hidden>Linked folder <select></select></label><button class="wf-action" type="button" data-refresh>Refresh</button><button class="wf-action" type="button" data-done>Done</button></div></header>
    <p class="wf-split-guide">Expand folders with the disclosure arrow. Check items from one folder, then drag them to the other pane to move them.</p>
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
  const visible = [[], []];
  const renderedPath = [null, null];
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
      const shown = visible[i].length;
      const summary = rows.length
        ? `${rows.length} selected`
        : `${shown} ${shown === 1 ? 'item' : 'items'} shown`;
      el.querySelector('[data-summary]').textContent = p.page
        ? [
            summary,
            rows.some(r => r.song) && 'Includes a song on the map',
            p.error || (rows.length > 0 && reason)
          ]
            .filter(Boolean)
            .join(' · ')
        : p.error || 'Loading…';
      move.textContent = `Move${rows.length ? ` ${countItems(rows)}` : ''} ${i ? '←' : '→'}`;
      move.disabled = !!(reason || intent || view.trashing);
      move.title =
        reason || `Move to ${pathLabel([dest?.meta.path, name].filter(Boolean).join('/'))}`;
      el.querySelector('[data-new-folder]').disabled =
        !rows.length || !dest?.destinationSelection || !!view.trashing;
      // Downloads files checked here can go to the workspace lead for a
      // proposal, as they can from Contents.
      const suggest = el.querySelector('[data-suggest]');
      suggest.hidden = !canSuggest(rows);
      suggest.disabled = !!(intent || view.trashing);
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
    const active = document.activeElement;
    const focused = list.contains(active);
    const focusedRow = visible[side][active?.closest('[data-index]')?.dataset.index];
    const control = ['disclose', 'open', 'pick', 'check'].find(key =>
      active?.hasAttribute(`data-${key}`)
    );
    const scroll = renderedPath[side] === p.path ? list.scrollTop : 0;
    renderedPath[side] = p.path;
    const rows = (visible[side] = []);
    el.querySelector('[data-path]').textContent = pathLabel(p.path);
    el.querySelector('[data-up]').disabled = !p.path;
    list.innerHTML = p.page ? treeHTML(p, p.page, rows) : `<p>${esc(p.error || 'Loading…')}</p>`;
    list.scrollTop = scroll;
    if (focused) {
      const index = rows.indexOf(focusedRow);
      const next =
        index >= 0 && control && list.querySelector(`[data-index="${index}"] [data-${control}]`);
      (next || list).focus({ preventScroll: true });
    }
    syncActions();
  }
  function clearHighlight() {
    highlight?.classList.remove('wf-receiving');
    highlight = null;
  }
  function pick(i, row, event = {}) {
    cancelReview();
    panes[i].pick(row, {
      toggle: event.metaKey || event.ctrlKey || !!event.target?.closest('[data-check]'),
      range: event.shiftKey
    });
    const p = panes[i];
    elements[i].querySelectorAll('[data-index]').forEach(el => {
      const picked = p.picked.has(visible[i][el.dataset.index]);
      el.querySelector('[data-pick]').setAttribute('aria-pressed', String(picked));
      el.querySelector('[data-check]').checked = picked;
    });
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
      !rows.every(r => panes[i].listed(r) && r.parent === rows[0].parent) ||
      !(dest === to.folder || panes[1 - i].listed(dest))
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
    const rowAt = node => visible[i][node.closest('[data-index]')?.dataset.index];
    el.onclick = e => {
      const row = rowAt(e.target);
      if (e.target.closest('[data-pick], [data-check]')) pick(i, row, e);
      else if (e.target.closest('[data-disclose]')) {
        if (p.branches.has(row.meta.path)) p.collapse(row);
        else void p.expand(row);
      } else if (e.target.closest('[data-open]')) void p.open(row);
      else if (e.target.closest('[data-up]')) void p.refresh(parentOf(p.path));
      else if (e.target.closest('[data-move]'))
        void move(i, [...p.picked], panes[1 - i].page?.folder, folderName(i));
      else if (e.target.closest('[data-suggest]')) {
        if (closed || intent || view.trashing) return;
        const rows = [...p.picked];
        const unavailable = () => {
          status.textContent = 'Selection unavailable. Refresh Files and select the items again.';
        };
        if (!rows.every(r => p.listed(r))) unavailable();
        // The same list as in Contents: where to file them, then the request.
        else
          view.askWhere(rows, e.target.closest('[data-suggest]'), dirId => {
            if (!closed && !view.suggestFromSplit(rows, dirId)) unavailable();
          });
      } else if (e.target.closest('[data-new-folder]')) {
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
    // The disclosure, checkbox and open-in-pane action are also native Tab
    // stops. Arrow keys on names let a keyboard user walk the outline.
    el.onkeydown = e => {
      if (!e.target.closest('[data-pick]')) return;
      const row = rowAt(e.target),
        rows = visible[i],
        index = rows.indexOf(row);
      const branch = p.branches.get(row.meta.path);
      let next;
      switch (e.key) {
        case 'ArrowDown':
          next = rows[index + 1];
          break;
        case 'ArrowUp':
          next = rows[index - 1];
          break;
        case 'ArrowRight':
          if (!branch) void p.expand(row);
          else next = branch.entries?.[0];
          break;
        case 'ArrowLeft':
          if (branch) p.collapse(row);
          else next = p.containing(row)?.folder;
          break;
        default:
          return;
      }
      e.preventDefault();
      if (next) el.querySelector(`[data-index="${rows.indexOf(next)}"] [data-pick]`)?.focus();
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
      if (isFolder(row)) return row;
      // Indented files and empty-branch space belong to the containing folder,
      // not to the top-level folder in the pane header.
      return visible[i][e.target.closest('[data-owner]')?.dataset.owner] || p.page.folder;
    }
    el.ondragover = e => {
      const dest = target(e);
      if (!dest) return;
      e.preventDefault();
      clearHighlight();
      const why = refusal(drag.rows, dest, null);
      e.dataTransfer.dropEffect = why ? 'none' : 'move';
      if (!why) {
        highlight =
          dest === p.page.folder
            ? el
            : el.querySelector(`[data-index="${visible[i].indexOf(dest)}"]`);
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
