import { escapeHtml as esc } from './note-editor.js';
import { iconHTML, rowIconName } from './home-tree-icons.js';
import { movePlace } from './workspace-files-actions.js';
import {
  FOLDER_PROPOSAL_EVENT,
  cancelProposal,
  editProposal,
  getProposal,
  isLive,
  isWaiting,
  proposalCounts,
  publishProposal
} from './folder-proposal-store.js';

export const canSuggest = rows =>
  rows.length > 0 &&
  rows.every(r => r?.kind === 'linkedFile' && r.meta.moveSelection && r.meta.suggestFolders);

const newRequestID = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;

// The drawer's conversation with this workspace's lead, when it shows one:
// the proposal's turns go there. Otherwise the server picks the lead's latest.
function leadSession(workspaceId) {
  const recipients = globalThis.window?.PersonalAssistantRecipient;
  const current = recipients?.current?.();
  if (current?.kind !== 'workspace_entry' || current.workspaceId !== workspaceId) return '';
  return String(recipients.sessionId?.() || '');
}

// openCard shows the proposal's card in the lead's chat drawer beside Files,
// without moving focus out of Split view unless asked. It sends nothing.
function openCard(proposal, trigger, focus = false) {
  if (!proposal?.session_id || !proposal.message_id) return;
  void globalThis.window?.PersonalAssistantPanel?.openFolderProposal?.(
    proposal.workspace_id,
    proposal,
    trigger,
    { focus }
  );
}

// roomForBoth is whether the drawer can open beside Split view. On a narrow
// window it would cover Files entirely, so Files offers "Open in chat" instead.
const roomForBoth = () => (globalThis.window?.innerWidth || 0) >= 900;

// Unlike the two live browsers, these panes are a snapshot of the user's picks.
// Neither pane lists new sources or registers a drop target. The draft is the
// server's proposal: the chat card shows the same one. existing is a proposal
// Files asked for before (the card's "Review in Files"); then nothing is sent.
export function mountFolderProposal(view, root, rows, trigger, existing = null) {
  const panel = document.createElement('section');
  panel.className = 'wf-split wf-proposal';
  panel.setAttribute('aria-label', 'Split view');
  const source = existing?.source || root?.label || 'Downloads';
  panel.innerHTML = `<header class="wf-split-head"><div><span class="wf-kicker">Split view · ${esc(source)}</span><h2 tabindex="-1">Suggested folders</h2></div><div class="wf-actions"><button class="wf-action" type="button" data-open-chat hidden>Open in chat</button><button class="wf-action" type="button" data-cancel>Cancel</button></div></header>
    <p class="wf-split-guide" data-guide aria-live="polite">Only selected filenames, file types and available folder names are shared with your workspace lead. Nothing moves during review.</p>
    <div class="wf-split-pair"><section class="wf-split-pane" aria-label="Selected files"><header><strong data-picked-count></strong></header><div class="wf-split-list"><ul data-originals></ul></div><footer data-file-editor hidden></footer></section>
    <section class="wf-split-pane" aria-label="Suggested destinations"><header><span class="wf-kicker">Preview only</span><strong>Destinations</strong></header><div class="wf-split-list" data-groups></div></section></div>
    <footer class="wf-split-result"><span data-summary role="status">Asking your workspace lead…</span> <button type="button" class="wf-action" data-manual hidden>Move to…</button><button type="button" class="wf-action" data-apply hidden disabled></button></footer>`;
  view.article.after(panel);
  view.host.classList.add('wf-splitting');
  const q = s => panel.querySelector(s);
  let closed = false;
  let id = existing?.id || '';
  let active = -1;
  let editing = null;
  let saving = false;
  let note = '';
  const proposal = () => (id ? getProposal(id) : null);
  // Labels for each selected original, in the proposal's order.
  const labels = () => proposal()?.files || rows.map(r => r.label);
  const stay = () => `Leave in ${proposal()?.source || source}`;
  const lead = () => proposal()?.lead || 'Your workspace lead';

  function picker(label, current) {
    const p = proposal();
    return `<label>${esc(label)} <select data-choice>${['', ...p.folders.map(f => f.name)].map((name, i) => `<option value="${i}" ${name === current ? 'selected' : ''}>${esc(name || stay())}</option>`).join('')}</select></label>`;
  }

  function guideText(p) {
    if (note) return note;
    if (p.state === 'asking')
      return `Asking ${lead()}… Follow the request in ${lead()}’s chat. Nothing moves during review.`;
    if (p.state === 'revising')
      return `${lead()} is revising the proposal. Your changes here still count; a late answer never replaces them.`;
    if (p.state === 'unavailable') {
      const next = p.folders.length
        ? 'Choose destinations here or use Move to…'
        : 'Use Move to… to pick another destination.';
      return `${p.notice} Nothing moved. ${next}`;
    }
    if (p.state === 'completed') return 'Moved. The result is in Files and in the chat.';
    if (p.state === 'cancelled') return 'This proposal was cancelled. Nothing moved.';
    if (p.state === 'expired') return 'This proposal expired. Select the files again to ask again.';
    if (p.late)
      return `${lead()}’s revision came back after your changes here, so your changes were kept.`;
    if (p.notice) return p.notice;
    if (p.rejected)
      return `Files couldn’t use every destination ${lead()} suggested. Those files will stay unless you choose another folder.`;
    return p.advice === 'stay'
      ? `${lead()} suggested leaving these files in place. You can change each choice before moving anything.`
      : `${lead()} suggested these destinations. You can change each choice before moving anything, or reply in the chat.`;
  }

  function draw() {
    const p = proposal();
    q('[data-picked-count]').textContent = `${labels().length} selected`;
    if (!p) return;
    q('h2').textContent = p.state === 'unavailable' ? 'Choose folders' : 'Suggested folders';
    q('[data-guide]').textContent = guideText(p);
    const editable = isLive(p.state) && p.state !== 'asking' && p.state !== 'applying';
    const folders = new Map(p.folders.map(f => [f.name, f]));
    const groups = new Map();
    p.choices.forEach((name, i) => {
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(i);
    });
    q('[data-groups]').innerHTML =
      p.state === 'asking'
        ? `<p class="wf-split-wait">Asking ${esc(lead())}…</p>`
        : [...groups]
            .map(
              ([name, indices]) =>
                `<section class="wf-proposed-group" data-group="${indices[0]}" ${indices.includes(active) ? 'data-highlight' : ''}><div class="wf-group-heading">${iconHTML(name ? 'folder' : 'file')}<strong>${esc(name || stay())}</strong> ${name ? `<small>${folders.get(name)?.existing ? 'Existing' : 'New folder'}</small>` : ''}${editable ? `<button type="button" class="wf-action" data-change="${indices[0]}" aria-expanded="${editing === name}" aria-label="Change folder for ${esc(name || stay())}">Change folder…</button>` : ''}</div>${p.reasons?.[name] ? `<p class="wf-group-reason">${esc(p.reasons[name])}</p>` : ''}${editable && editing === name ? picker('Destination for group', name) : ''}<ul class="wf-split-branch">${indices.map(i => `<li ${active === i ? 'aria-current="true"' : ''}>${esc(labels()[i])}</li>`).join('')}</ul></section>`
            )
            .join('');
    const { moves, stays } = proposalCounts(p);
    const summary = q('[data-summary]');
    if (p.state === 'asking') summary.textContent = `Asking ${lead()}…`;
    else if (p.state === 'completed' && p.outcome)
      summary.textContent = `Moved ${p.outcome.moved} · ${p.outcome.stayed} stayed`;
    else summary.textContent = `${moves} will move · ${stays} will stay`;
    const apply = q('[data-apply]');
    apply.hidden = p.state === 'asking' || !isLive(p.state);
    apply.disabled = !moves || saving || !editable || isWaiting(p.state) || view.trashing;
    apply.textContent = `Move ${moves} ${moves === 1 ? 'file' : 'files'}`;
    q('[data-manual]').hidden = !(
      p.state === 'unavailable' ||
      (p.state === 'ready' && !p.folders.length)
    );
    q('[data-cancel]').textContent = isLive(p.state) ? 'Cancel' : 'Close';
    q('[data-open-chat]').hidden = !(p.session_id && p.message_id);
    const editor = q('[data-file-editor]');
    editor.hidden = active < 0 || !editable;
    if (active >= 0 && editable)
      editor.innerHTML = picker(`Destination for ${labels()[active]}`, p.choices[active]);
    panel
      .querySelectorAll('[data-file]')
      .forEach((el, i) => el.setAttribute('aria-pressed', String(i === active)));
  }

  // An edit in Files is the proposal's next revision: no model call. The view
  // shows it at once and takes the server's answer, or its current draft.
  async function choose(next) {
    const p = proposal();
    if (!p) return;
    note = '';
    saving = true;
    publishProposal({ ...p, choices: next });
    draw();
    try {
      await editProposal({ ...p, choices: p.choices }, next);
    } catch (err) {
      // A refusal carries the current draft (already published); anything
      // else puts the draft back as it was.
      if (!err.proposal) publishProposal(p);
      note = `${err.message} Your change was not saved.`;
    } finally {
      saving = false;
      if (!closed) draw();
    }
  }

  panel.onclick = e => {
    if (!proposal() || proposal().state === 'asking') return;
    const file = e.target.closest('[data-file]'),
      change = e.target.closest('[data-change]');
    if (file) {
      active = Number(file.dataset.file);
      editing = null;
      draw();
      q('[data-highlight]')?.scrollIntoView({ block: 'nearest' });
    }
    if (change) {
      const name = proposal().choices[Number(change.dataset.change)];
      editing = editing === name ? null : name;
      draw();
      (q('[data-groups] select') || q(`[data-change="${change.dataset.change}"]`))?.focus();
    }
  };
  panel.onchange = e => {
    const p = proposal();
    if (!p || !e.target.matches('[data-choice]')) return;
    const index = Number(e.target.value);
    const next = index === 0 ? '' : p.folders[index - 1].name;
    const group = e.target.closest('[data-group]');
    let choices = [...p.choices];
    if (group) {
      const from = p.choices[Number(group.dataset.group)];
      choices = choices.map(n => (n === from ? next : n));
      editing = null;
    } else choices[active] = next;
    void choose(choices).then(() => {
      if (closed) return;
      (group
        ? q(`[data-change="${proposal().choices.indexOf(next)}"]`)
        : q('[data-file-editor] select')
      )?.focus();
    });
  };

  q('[data-originals]').innerHTML = labels()
    .map(
      (label, i) =>
        `<li class="wf-split-row"><button type="button" data-file="${i}" aria-pressed="false">${iconHTML(rowIconName(rows[i] || { kind: 'linkedFile' }))}${esc(label)}</button></li>`
    )
    .join('');
  q('h2').focus();

  const onProposal = event => {
    if (!closed && event?.detail?.id === id) draw();
  };
  globalThis.window?.addEventListener?.(FOLDER_PROPOSAL_EVENT, onProposal);

  // Both views side by side: the pane gives up the width the open chat drawer
  // covers, unless that would leave it too narrow to use (then the drawer can
  // be closed or narrowed by hand).
  const makeRoom = () => {
    if (closed) return;
    panel.style.setProperty('--wf-chat-inset', '0px');
    const drawer = globalThis.document?.getElementById?.('personalAssistantPanel');
    const covered = drawer && !drawer.hidden ? drawer.getBoundingClientRect() : null;
    const own = panel.getBoundingClientRect();
    const inset = covered?.width ? Math.max(0, own.right - covered.left + 12) : 0;
    if (inset && own.width - inset >= 360) panel.style.setProperty('--wf-chat-inset', `${inset}px`);
  };
  const roomEvents = ['personal-assistant:opened', 'personal-assistant:closed'];
  roomEvents.forEach(type => globalThis.document?.addEventListener?.(type, makeRoom));
  globalThis.window?.addEventListener?.('resize', makeRoom);
  makeRoom();

  function close(restore = true) {
    closed = true;
    globalThis.window?.removeEventListener?.(FOLDER_PROPOSAL_EVENT, onProposal);
    roomEvents.forEach(type => globalThis.document?.removeEventListener?.(type, makeRoom));
    globalThis.window?.removeEventListener?.('resize', makeRoom);
    panel.remove();
    view.split = null;
    view.host.classList.remove('wf-splitting');
    if (restore) {
      view.paintPreview();
      if (trigger?.isConnected && trigger.offsetHeight) trigger.focus();
      else view.focusRow(view.focusKey);
    }
  }
  // Cancel ends the proposal for both views; leaving Files does not.
  async function cancel() {
    const p = proposal();
    if (p && isLive(p.state)) {
      try {
        await cancelProposal(p);
      } catch (_) {
        // The card reads the server's state; the pane still closes.
      }
    }
  }

  // The originals are proved again with the selections Files holds now for
  // the same paths; the proposal holds the reviewed destinations.
  function freshItems(p) {
    return p.paths.map(path => {
      const row = view.rows?.find(
        r =>
          r.kind === 'linkedFile' &&
          movePlace(r).workspaceId === p.workspace_id &&
          movePlace(r).dirId === p.dir_id &&
          movePlace(r).path === path
      );
      return { path, selection: row?.meta?.moveSelection || '' };
    });
  }

  q('[data-apply]').onclick = async () => {
    const p = proposal();
    if (closed || !p || view.trashing || saving || !proposalCounts(p).moves) return;
    const moving = p.paths.map(
      (path, i) =>
        rows[i] || {
          kind: 'linkedFile',
          label: p.files[i],
          workspaceId: p.workspace_id,
          meta: { path, dirId: p.dir_id }
        }
    );
    const items = freshItems(p);
    close();
    const answer = await view.sendMove(
      moving,
      `folder-proposals/${encodeURIComponent(p.id)}/apply`,
      {
        revision: p.revision,
        items
      }
    );
    if (answer?.proposal) publishProposal(answer.proposal);
  };
  let cancelled = false;
  const dismiss = () => {
    cancelled = true;
    void cancel();
    close();
  };
  q('[data-cancel]').onclick = dismiss;
  q('[data-open-chat]').onclick = e => {
    const p = proposal();
    if (p) openCard(p, e.currentTarget, true);
  };
  q('[data-manual]').onclick = () => {
    cancelled = true;
    void cancel();
    close(false);
    view.openSplit(null, rows, trigger);
  };
  panel.ondrop = panel.ondragover = e => e.preventDefault();

  if (existing) {
    publishProposal(existing);
    draw();
  } else {
    const items = rows.map(r => ({ path: r.meta.path, selection: r.meta.moveSelection }));
    void view
      .postMove(`${view.moveBase(rows[0])}/suggest-folders`, {
        request_id: newRequestID(),
        session_id: leadSession(rows[0].workspaceId),
        items
      })
      .then(created => {
        publishProposal(created);
        id = created.id;
        // Cancelled while Files was still asking: that proposal ends too.
        if (closed) {
          if (cancelled) void cancelProposal(created).catch(() => {});
          return;
        }
        draw();
        if (roomForBoth()) openCard(created, trigger);
      })
      .catch(err => {
        if (closed) return;
        q('[data-summary]').textContent =
          err.message || 'Could not verify the selection. Cancel and select the files again.';
      });
  }
  return {
    root,
    proposalId: () => id,
    close,
    dismiss,
    // New downloads arriving do not end a review: the draft is the server's
    // and Move proves each original again with Files' fresh listing.
    relist: () => {
      if (!closed) draw();
    },
    syncRoots: () => {}
  };
}
