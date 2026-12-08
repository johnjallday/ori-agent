import { escapeHtml as esc } from './note-editor.js';
import { iconHTML, rowIconName } from './home-tree-icons.js';

export const canSuggest = rows =>
  rows.length > 0 &&
  rows.every(r => r?.kind === 'linkedFile' && r.meta.moveSelection && r.meta.suggestFolders);

// Unlike the two live browsers, these panes are a snapshot of the user's picks.
// Neither pane lists new sources or registers a drop target.
export function mountFolderProposal(view, root, rows, trigger) {
  const panel = document.createElement('section');
  panel.className = 'wf-split wf-proposal';
  panel.setAttribute('aria-label', 'Split view');
  panel.innerHTML = `<header class="wf-split-head"><div><span class="wf-kicker">Split view · Downloads</span><h2 tabindex="-1">Suggested folders</h2></div><button class="wf-action" type="button" data-cancel>Cancel</button></header>
    <p class="wf-split-guide">Review destinations before moving any originals.</p>
    <div class="wf-split-pair"><section class="wf-split-pane" aria-label="Selected files"><header><strong>${rows.length} selected</strong></header><div class="wf-split-list"><ul data-originals></ul></div></section>
    <section class="wf-split-pane" aria-label="Suggested destinations"><header><span class="wf-kicker">Preview only</span><strong>Destinations</strong></header><div class="wf-split-list" data-groups></div></section></div>
    <footer class="wf-split-result"><span data-summary role="status">Asking your agent…</span> <button type="button" class="wf-action" data-manual hidden>Move to…</button></footer>`;
  view.article.after(panel);
  view.host.classList.add('wf-splitting');
  const q = s => panel.querySelector(s);
  let closed = false;
  let proposal;
  const items = rows.map(r => ({ path: r.meta.path, selection: r.meta.moveSelection }));
  const base = view.moveBase(rows[0]);
  function draw() {
    const folders = new Map(proposal.folders.map(f => [f.name, f]));
    const groups = new Map();
    proposal.choices.forEach((name, i) => {
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(i);
    });
    q('[data-groups]').innerHTML = [...groups]
      .map(
        ([name, indices]) =>
          `<section class="wf-proposed-group"><strong>${esc(name || 'Leave in Downloads')}</strong> ${name ? `<small>${folders.get(name)?.selection ? 'Existing' : 'New folder'}</small>` : ''}<ul class="wf-split-branch">${indices.map(i => `<li>${esc(rows[i].label)}</li>`).join('')}</ul></section>`
      )
      .join('');
    const moves = proposal.choices.filter(Boolean).length;
    q('[data-summary]').textContent = `${moves} will move · ${rows.length - moves} will stay`;
  }
  q('[data-originals]').innerHTML = rows
    .map(r => `<li class="wf-split-row">${iconHTML(rowIconName(r))}${esc(r.label)}</li>`)
    .join('');
  q('h2').focus();
  function close(restore = true) {
    closed = true;
    panel.remove();
    view.split = null;
    view.host.classList.remove('wf-splitting');
    if (restore) {
      view.paintPreview();
      if (trigger?.isConnected && trigger.offsetHeight) trigger.focus();
      else view.focusRow(view.focusKey);
    }
  }
  q('[data-cancel]').onclick = () => close();
  q('[data-manual]').onclick = () => {
    close(false);
    view.openSplit(null, rows, trigger);
  };
  panel.ondrop = panel.ondragover = e => e.preventDefault();
  void view
    .postMove(`${base}/suggest-folders`, { items })
    .then(result => {
      if (closed) return;
      proposal = result;
      draw();
    })
    .catch(err => {
      if (closed) return;
      q('[data-summary]').textContent = err.message || 'Suggestions are unavailable.';
      q('[data-manual]').hidden = false;
    });
  return { root, close, relist: () => close(), syncRoots: () => {} };
}
