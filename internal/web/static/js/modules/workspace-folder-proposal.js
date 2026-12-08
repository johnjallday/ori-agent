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
    <p class="wf-split-guide" data-guide aria-live="polite">Only selected filenames, file types and available folder names are shared with your workspace lead. Nothing moves during review.</p>
    <div class="wf-split-pair"><section class="wf-split-pane" aria-label="Selected files"><header><strong>${rows.length} selected</strong></header><div class="wf-split-list"><ul data-originals></ul></div><footer data-file-editor hidden></footer></section>
    <section class="wf-split-pane" aria-label="Suggested destinations"><header><span class="wf-kicker">Preview only</span><strong>Destinations</strong></header><div class="wf-split-list" data-groups></div></section></div>
    <footer class="wf-split-result"><span data-summary role="status">Asking your workspace lead…</span> <button type="button" class="wf-action" data-manual hidden>Move to…</button><button type="button" class="wf-action" data-apply hidden disabled></button></footer>`;
  view.article.after(panel);
  view.host.classList.add('wf-splitting');
  const q = s => panel.querySelector(s);
  let closed = false;
  let proposal;
  let active = -1;
  let editing = null;
  const items = rows.map(r => ({ path: r.meta.path, selection: r.meta.moveSelection }));
  const base = view.moveBase(rows[0]);
  const stay = 'Leave in Downloads';
  function picker(label, current) {
    return `<label>${esc(label)} <select data-choice>${['', ...proposal.folders.map(f => f.name)].map((name, i) => `<option value="${i}" ${name === current ? 'selected' : ''}>${esc(name || stay)}</option>`).join('')}</select></label>`;
  }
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
          `<section class="wf-proposed-group" data-group="${indices[0]}" ${indices.includes(active) ? 'data-highlight' : ''}><div class="wf-group-heading">${iconHTML(name ? 'folder' : 'file')}<strong>${esc(name || stay)}</strong> ${name ? `<small>${folders.get(name)?.selection ? 'Existing' : 'New folder'}</small>` : ''}<button type="button" class="wf-action" data-change="${indices[0]}" aria-expanded="${editing === name}" aria-label="Change folder for ${esc(name || stay)}">Change folder…</button></div>${editing === name ? picker('Destination for group', name) : ''}<ul class="wf-split-branch">${indices.map(i => `<li ${active === i ? 'aria-current="true"' : ''}>${esc(rows[i].label)}</li>`).join('')}</ul></section>`
      )
      .join('');
    const moves = proposal.choices.filter(Boolean).length;
    q('[data-summary]').textContent = `${moves} will move · ${rows.length - moves} will stay`;
    const apply = q('[data-apply]');
    apply.hidden = false;
    apply.disabled = !moves;
    apply.textContent = `Move ${moves} ${moves === 1 ? 'file' : 'files'}`;
    q('[data-file-editor]').hidden = active < 0;
    if (active >= 0)
      q('[data-file-editor]').innerHTML = picker(
        `Destination for ${rows[active].label}`,
        proposal.choices[active]
      );
    panel
      .querySelectorAll('[data-file]')
      .forEach((el, i) => el.setAttribute('aria-pressed', String(i === active)));
  }
  panel.onclick = e => {
    if (!proposal) return;
    const file = e.target.closest('[data-file]'),
      change = e.target.closest('[data-change]');
    if (file) {
      active = Number(file.dataset.file);
      editing = null;
      draw();
      q('[data-highlight]')?.scrollIntoView({ block: 'nearest' });
    }
    if (change) {
      const name = proposal.choices[Number(change.dataset.change)];
      editing = editing === name ? null : name;
      draw();
      (q('[data-groups] select') || q(`[data-change="${change.dataset.change}"]`))?.focus();
    }
  };
  panel.onchange = e => {
    if (!proposal || !e.target.matches('[data-choice]')) return;
    const index = Number(e.target.value);
    const next = index === 0 ? '' : proposal.folders[index - 1].name;
    const group = e.target.closest('[data-group]');
    if (group) {
      const from = proposal.choices[Number(group.dataset.group)];
      proposal.choices = proposal.choices.map(n => (n === from ? next : n));
      editing = null;
    } else proposal.choices[active] = next;
    draw();
    (group
      ? q(`[data-change="${proposal.choices.indexOf(next)}"]`)
      : q('[data-file-editor] select')
    ).focus();
  };
  q('[data-originals]').innerHTML = rows
    .map(
      (r, i) =>
        `<li class="wf-split-row"><button type="button" data-file="${i}" aria-pressed="false">${iconHTML(rowIconName(r))}${esc(r.label)}</button></li>`
    )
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
  q('[data-apply]').onclick = () => {
    if (closed || !proposal || view.trashing || !proposal.choices.some(Boolean)) return;
    const moving = rows.filter((_, i) => proposal.choices[i]);
    const reviewed = items.map((item, i) => ({
      ...item,
      folder: proposal.folders.find(f => f.name === proposal.choices[i]) || { name: '' }
    }));
    close();
    void view.sendMove(moving, 'apply-folder-proposal', {
      items: reviewed,
      parent_selection: proposal.parent_selection
    });
  };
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
      if (result.notice) q('h2').textContent = 'Choose folders';
      const lead = result.lead || 'Your workspace lead';
      const guide = q('[data-guide]');
      if (result.notice) {
        const next = result.folders.length
          ? 'Choose destinations here or use Move to…'
          : 'Use Move to… to pick another destination.';
        guide.textContent = `${result.notice} Nothing moved. ${next}`;
      } else if (result.rejected) {
        guide.textContent = `Files couldn’t use every destination ${lead} suggested. Those files will stay unless you choose another folder.`;
      } else {
        const advice = result.choices.some(Boolean)
          ? 'suggested these destinations'
          : 'suggested leaving these files in place';
        guide.textContent = `${lead} ${advice}. You can change each choice before moving anything.`;
      }
      q('[data-manual]').hidden = !result.notice && result.folders.length > 0;
      draw();
    })
    .catch(err => {
      if (closed) return;
      q('[data-summary]').textContent =
        err.message || 'Could not verify the selection. Cancel and select the files again.';
    });
  return { root, close, relist: () => close(), syncRoots: () => {} };
}
