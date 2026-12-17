import { escapeHtml as esc } from './note-editor.js';
import { iconHTML, rowIconName } from './home-tree-icons.js';
import { movePlace } from './workspace-files-actions.js';
import { folderLabel } from './folder-proposal-chat.js';
import { linkedFolderSign } from './workspace-link-folder.js';
import { openLearnedDialog } from './downloads-learned.js';
import {
  FOLDER_PROPOSAL_EVENT,
  cancelProposal,
  countsText,
  editNewFolder,
  editProposal,
  getProposal,
  isLive,
  isWaiting,
  proposalCounts,
  publishProposal,
  refreshProposal,
  waitsForTick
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
export function mountFolderProposal(view, root, rows, trigger, existing = null, placeDirId = '') {
  const panel = document.createElement('section');
  panel.className = 'wf-split wf-proposal';
  panel.setAttribute('aria-label', 'Split view');
  const source = existing?.source || root?.label || 'Downloads';
  panel.innerHTML = `<header class="wf-split-head"><div><span class="wf-kicker">Split view · ${esc(source)}</span><h2 tabindex="-1">Suggested folders</h2></div><div class="wf-actions"><button class="wf-action" type="button" data-open-chat hidden>Open in chat</button><button class="wf-action" type="button" data-cancel>Cancel</button></div></header>
    <p class="wf-split-guide" data-guide aria-live="polite">Only selected filenames, file types and available folder names are shared with your workspace lead, with earlier decisions and rules from this folder when there are any. Nothing moves during review.</p><button type="button" class="wf-action wf-learned-open" data-learned hidden>Learned in Downloads</button>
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
  // A typed folder name being taken, and the refusal of the last one that was
  // not: { name, message, at }. See takeName.
  let pendingName = null;
  let nameError = null;
  // While a press that left a name field is still landing, the panel is not
  // redrawn under it; dirty says a redraw is owed.
  let holding = false;
  let dirty = false;
  let holdTimer = 0;
  const proposal = () => (id ? getProposal(id) : null);
  // Labels for each selected original, in the proposal's order.
  const labels = () => proposal()?.files || rows.map(r => r.label);
  const stay = () => `Leave in ${proposal()?.source || source}`;
  const lead = () => proposal()?.lead || 'Your workspace lead';
  const place = () => proposal()?.place || proposal()?.source || source;
  const short = name => String(name).split('/').join(' › ');
  const full = name => (name ? folderLabel(proposal(), name) : stay());

  // Every picker offers staying and the place's folders by their full names,
  // so a closed picker still says where "Contracts" is.
  function picker(label, current, key) {
    const p = proposal();
    const options = ['', ...p.folders.map(f => f.name)].map((name, i) => {
      const folder = p.folders[i - 1];
      const words = name ? `${full(name)}${folder?.existing ? '' : ' (new folder)'}` : stay();
      return `<option value="${i}" ${name === current ? 'selected' : ''}>${esc(words)}</option>`;
    });
    return `<label>${esc(label)} <select data-choice data-k="${key}">${options.join('')}</select></label>`;
  }

  // What the latest ask sent besides the files and folders, in the server's
  // words: "Also sent: 12 earlier decisions from this folder and 3 rules."
  const also = p => (p.shared?.text ? ` ${p.shared.text}` : '');

  function guideText(p) {
    if (note) return note;
    if (p.state === 'asking')
      return `Asking ${lead()}…${also(p)} Follow the request in ${lead()}’s chat. Nothing moves during review.`;
    if (p.state === 'revising')
      return `${lead()} is revising the proposal.${also(p)} Your changes here still count; a late answer never replaces them.`;
    if (p.state === 'unavailable') {
      const next = p.folders.length
        ? 'Choose destinations here or use Move to…'
        : 'Use Move to… to pick another destination.';
      return `${p.notice} Nothing moved. ${next}`;
    }
    if (p.state === 'completed') return 'Moved. The result is in Files and in the chat.';
    if (p.state === 'cancelled') return p.notice || 'This proposal was cancelled. Nothing moved.';
    if (p.state === 'expired') return 'This proposal expired. Select the files again to ask again.';
    if (p.late)
      return `${lead()}’s revision came back after your changes here, so your changes were kept.`;
    if (p.notice) return p.notice;
    if (p.rejected)
      return `Files couldn’t use every destination ${lead()} suggested. Those files will stay unless you choose another folder.`;
    return p.advice === 'stay'
      ? `${lead()} suggested leaving these files in place.${also(p)} You can change each choice before moving anything.`
      : `${lead()} suggested these folders in ${place()}.${also(p)} You can change each choice before moving anything, or reply in the chat.`;
  }

  // One destination: its heading, the lead's reason, and for a suggested new
  // folder its name as a field and the one tick that has it made.
  function groupHTML(p, name, indices, editable) {
    const folder = p.folders.find(f => f.name === name);
    const fresh = !!name && !folder?.existing;
    const owed = fresh && waitsForTick(p, name);
    const first = indices[0];
    const n = indices.length;
    let title = `<strong>${esc(name ? short(name) : stay())}</strong>`;
    let refusal = '';
    let ask = '';
    if (fresh && editable) {
      // The name is a field: retyped in place, taken on Enter or on leaving.
      title = `<span class="wf-name-edit"><input type="text" class="wf-folder-name" data-name="${esc(name)}" data-k="name-${first}" aria-label="Folder name" value="${esc(name)}" maxlength="255" size="${Math.max(6, name.length)}" autocomplete="off" spellcheck="false">${iconHTML('pencil')}</span>`;
      refusal = `<p class="wf-name-error" role="alert" data-name-error>${esc(nameError?.name === name ? nameError.message : '')}</p>`;
      // One tick is the yes; leaving it unticked is the no.
      const stays = n === 1 ? 'this file stays' : `these ${n} files stay`;
      ask = `<label class="wf-tick"><input type="checkbox" data-tick="${esc(name)}" data-k="tick-${first}" ${owed ? '' : 'checked'}> Create this folder in ${esc(place())} when I move ${n === 1 ? 'this file' : 'these files'}</label>${owed ? `<p class="wf-tick-note">Not ticked: ${esc(stays)} in ${esc(p.source || source)}.</p>` : ''}`;
    }
    let tag = '';
    if (fresh) tag = `<small class="wf-folder-tag${owed ? ' is-owed' : ''}">New folder</small>`;
    else if (name) tag = '<small class="wf-folder-tag">Existing</small>';
    const change = editable
      ? `<button type="button" class="wf-action" data-change="${first}" data-k="change-${first}" aria-expanded="${editing === name}" aria-label="Change folder for ${esc(full(name))}">Change folder…</button>`
      : '';
    const reason = p.reasons?.[name]
      ? `<p class="wf-group-reason">${esc(p.reasons[name])}</p>`
      : '';
    const choose =
      editable && editing === name ? picker('Destination for group', name, 'group') : '';
    const files = indices
      .map(i => `<li ${active === i ? 'aria-current="true"' : ''}>${esc(labels()[i])}</li>`)
      .join('');
    return `<section class="wf-proposed-group" data-group="${first}" ${indices.includes(active) ? 'data-highlight' : ''}><div class="wf-group-heading">${iconHTML(name ? 'folder' : 'file')}${title} ${tag}${change}</div>${refusal}${reason}${ask}${choose}<ul class="wf-split-branch">${files}</ul></section>`;
  }

  // The place's folders under one heading, then what stays.
  function groupsHTML(p, editable) {
    const groups = new Map();
    p.choices.forEach((name, i) => {
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(i);
    });
    const going = [...groups].filter(([name]) => name);
    const sign = p.place_dir_id
      ? esc(linkedFolderSign(p.place_access).toLowerCase())
      : 'beside the files';
    const there = going.length
      ? `<div class="wf-place"><span class="wf-kicker">In ${esc(place())}</span><small>${sign}</small></div>${going.map(([name, indices]) => groupHTML(p, name, indices, editable)).join('')}`
      : '';
    const staying = groups.has('')
      ? `<div class="wf-place"><span class="wf-kicker">Staying</span></div>${groupHTML(p, '', groups.get(''), editable)}`
      : '';
    return there + staying;
  }

  // A redraw keeps the keyboard where it was, and what is being typed in a
  // name field that has not been taken yet.
  function keepFocus(paint) {
    const focused = panel.contains(globalThis.document?.activeElement)
      ? globalThis.document.activeElement
      : null;
    const key = focused?.dataset?.k;
    const typing =
      key && focused.matches?.('[data-name]')
        ? { value: focused.value, from: focused.selectionStart, to: focused.selectionEnd }
        : null;
    paint();
    if (!key) return;
    const again = q(`[data-k="${key}"]`);
    if (!again || again === focused) return;
    if (typing && again.dataset.name === focused.dataset.name) {
      again.value = typing.value;
      again.setSelectionRange?.(typing.from, typing.to);
    }
    again.focus();
  }

  function draw() {
    if (holding) {
      dirty = true;
      return;
    }
    dirty = false;
    const p = proposal();
    q('[data-picked-count]').textContent = `${labels().length} selected`;
    if (!p) return;
    q('h2').textContent =
      p.state === 'unavailable' ? 'Choose folders' : `Suggested folders in ${place()}`;
    q('[data-guide]').textContent = guideText(p);
    // The full list of what an ask can send is in Learned in Downloads.
    q('[data-learned]').hidden = !p.shared;
    const editable = isLive(p.state) && p.state !== 'asking' && p.state !== 'applying';
    keepFocus(() => {
      q('[data-groups]').innerHTML =
        p.state === 'asking'
          ? `<p class="wf-split-wait">Asking ${esc(lead())}…</p>`
          : groupsHTML(p, editable);
    });
    const { moves } = proposalCounts(p);
    const summary = q('[data-summary]');
    if (p.state === 'asking') summary.textContent = `Asking ${lead()}…`;
    else if (p.state === 'completed' && p.outcome)
      summary.textContent = `Moved ${p.outcome.moved} · ${p.outcome.stayed} stayed`;
    else summary.textContent = countsText(p);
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
      keepFocus(() => {
        editor.innerHTML = picker(`Destination for ${labels()[active]}`, p.choices[active], 'file');
      });
    panel
      .querySelectorAll('[data-file]')
      .forEach((el, i) => el.setAttribute('aria-pressed', String(i === active)));
  }

  // Edits go to the server one at a time, each on the revision the one before
  // left: a name taken as a field is left, then the tick pressed to leave it,
  // must both stand. renamed maps a folder's old name to its new one, for an
  // edit made before the rename's answer came back.
  let queue = Promise.resolve();
  const renamed = new Map();
  const current = name => renamed.get(name) || name;
  function inTurn(edit) {
    const run = queue.then(edit);
    queue = run.then(
      () => {},
      () => {}
    );
    return run;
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
      await inTurn(() => editProposal(proposal(), next.map(current)));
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

  // The tick is the draft's too: ticking makes nothing, it says yes to the
  // folder being made at Move.
  async function setTick(name, ticked) {
    const p = proposal();
    if (!p) return;
    note = '';
    saving = true;
    publishProposal({
      ...p,
      folders: p.folders.map(f => (f.name === name ? { ...f, ticked } : f))
    });
    draw();
    try {
      await inTurn(() => editNewFolder(proposal(), current(name), { ticked }));
    } catch (err) {
      if (!err.proposal) publishProposal(p);
      note = `${err.message} Your change was not saved.`;
    } finally {
      saving = false;
      if (!closed) draw();
    }
  }

  // takeName takes the name typed in a new folder's field and settles true
  // when it stands. A press is never lost to the field: leaving it by pressing
  // something (Move, a picker) takes the name, but the panel is not redrawn,
  // and no refusal appears or goes, until that press has landed, so nothing
  // moves under it. Enter and Escape have no press to protect.
  function takeName(field, now) {
    const from = field.dataset.name;
    const typed = field.value.trim();
    const p = proposal();
    if (!p || typed === from) {
      field.value = from;
      return Promise.resolve(true);
    }
    if (!now) hold();
    const taking = inTurn(() =>
      editNewFolder(proposal(), current(from), { rename: typed }).then(next => {
        const after = next?.folders?.find(
          f => !f.existing && f.name.toLowerCase() === typed.toLowerCase()
        );
        if (after) renamed.set(from, after.name);
        return next;
      })
    ).then(
      () => {
        if (nameError?.name === from) nameError = null;
        return true;
      },
      err => {
        if (err.code === 'name_refused') {
          nameError = { name: from, message: err.message, at: Date.now() };
          field.value = from;
        } else note = `${err.message} The folder kept its name.`;
        return false;
      }
    );
    pendingName = taking;
    return taking.finally(() => {
      if (pendingName === taking) pendingName = null;
      if (now) draw();
    });
  }

  // hold keeps the panel still while the press that left a name field lands;
  // release redraws once it has (or shortly, when nothing was pressed). A
  // picker that is open is waited for: redrawing would close it.
  let waitingOn = null;
  function hold() {
    holding = true;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(release, 400);
  }
  function release() {
    clearTimeout(holdTimer);
    if (!holding || waitingOn) return;
    const focused = globalThis.document?.activeElement;
    if (focused?.tagName === 'SELECT' && panel.contains(focused)) {
      waitingOn = focused;
      const later = () => {
        focused.removeEventListener('change', later);
        focused.removeEventListener('blur', later);
        waitingOn = null;
        setTimeout(release, 0);
      };
      focused.addEventListener('change', later);
      focused.addEventListener('blur', later);
      return;
    }
    holding = false;
    if (dirty && !closed) draw();
  }

  // A refusal stays through the press that caused it, and goes with the next.
  function settleRefusal() {
    if (nameError && Date.now() - nameError.at > 500) nameError = null;
  }

  panel.onclick = e => {
    // After this press's own change (a tick's comes after its click).
    setTimeout(release, 0);
    if (!proposal() || proposal().state === 'asking') return;
    const file = e.target.closest('[data-file]'),
      change = e.target.closest('[data-change]');
    if (file || change) settleRefusal();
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
    if (!p) return;
    // Enter and Escape send their own change (detail: 'now'); a real one means
    // the field was left.
    if (e.target.matches('[data-name]')) {
      void takeName(e.target, e.detail === 'now');
      return;
    }
    settleRefusal();
    if (e.target.matches('[data-tick]')) {
      void setTick(e.target.dataset.tick, e.target.checked);
      return;
    }
    if (!e.target.matches('[data-choice]')) return;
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

  // In a name field Enter takes the name and Escape puts the previous one
  // back; neither reaches Split view's own Escape (Cancel).
  panel.addEventListener('keydown', e => {
    const field = e.target;
    if (!field.matches?.('[data-name]') || (e.key !== 'Enter' && e.key !== 'Escape')) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      field.value = field.dataset.name;
      if (nameError?.name === field.dataset.name) nameError = null;
    }
    field.dispatchEvent(new CustomEvent('change', { bubbles: true, detail: 'now' }));
    field.select();
  });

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
    clearTimeout(holdTimer);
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
    // Every edit made before this press lands first: a name typed and not
    // taken yet is taken; refused, nothing moves and the sentence shows under
    // that folder's heading.
    const naming = pendingName;
    if (saving || naming) {
      await queue;
      if (naming && !(await naming)) {
        release();
        draw();
        q(`[data-name="${globalThis.CSS?.escape?.(nameError?.name || '') ?? ''}"]`)?.focus();
        return;
      }
    }
    release();
    const p = proposal();
    if (closed || !p || view.trashing || !proposalCounts(p).moves) return;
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
    if (answer?.learned) view.showLearned?.(answer.learned, p);
  };
  q('[data-learned]').onclick = () => {
    const p = proposal();
    if (p) openLearnedDialog({ workspaceId: p.workspace_id, link: p.dir_id });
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
        items,
        ...(placeDirId ? { place_dir_id: placeDirId } : {})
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
      if (closed) return;
      // A link changed (one may have been unlinked): read the draft again, so
      // a proposal its unlinking ended shows that here and on the card.
      const p = proposal();
      if (p && isLive(p.state) && !isWaiting(p.state)) void refreshProposal(p).catch(() => {});
      draw();
    },
    syncRoots: () => {}
  };
}
