export { creationTeamReviewRows } from './workspace-creation-review.js';

import {
  creationReviewHeaderHTML,
  creationReviewSlotsHTML,
  creationReviewNavigationHTML,
  workspaceCreationReviewHTML
} from './workspace-creation-review.js';

// Presentation only. The sessions controller supplies its canonical draft/review
// and handles intentions. This module never fetches, creates, grants or scans.
const escape = value =>
  String(value ?? '').replace(
    /[&<>"']/g,
    char =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      })[char]
  );

// Ephemeral card references are local to one editor generation. Drag data is
// only an opaque key, never a profile, path, folder token or executable plan.
// Resolving a key selects an existing setter; server review remains authority.
export function createPlacementCards(makeKey) {
  let version;
  let cards = new Map();
  return {
    update(nextVersion, choices) {
      if (version !== nextVersion) cards.clear();
      version = nextVersion;
      const previous = new Map([...cards.values()].map(card => [`${card.kind}:${card.id}`, card]));
      cards = new Map();
      for (const choice of choices.slice(0, 64)) {
        if (!['agent', 'folder'].includes(choice.kind) || !choice.id) continue;
        const key = previous.get(`${choice.kind}:${choice.id}`)?.key || makeKey();
        cards.set(key, { ...choice, key });
      }
      return [...cards.values()].map(card => ({
        key: card.key,
        kind: card.kind,
        label: card.label,
        detail: card.detail
      }));
    },
    resolve(key, slot, currentVersion) {
      const card = typeof key === 'string' && cards.get(key);
      if (version !== currentVersion || !card || card.kind !== slot) return null;
      return { kind: card.kind, id: card.id };
    }
  };
}

export function placementPanelHTML(view = {}) {
  if (view.ownerKind === 'ordinary' || view.ownerKind === 'setup')
    return workspaceCreationReviewHTML(view);
  const draft = view.draft || {};
  const hire = view.hireOnly || view.review?.inbox_hire_only || view.result?.outcome === 'hired';
  if (view.result)
    return `<section class="assisted-placement" aria-label="Workspace preparation result">
    <h2>${hire ? 'Manager hired' : 'Workspace prepared'}</h2>
    <p>${escape(view.resultName || draft.name)}</p>
    ${Array.isArray(view.members) && view.members.length ? `<p>Assigned: ${view.members.map(escape).join(', ')}</p>` : ''}
    <p>The workspace links to your folder. Source files were not moved.</p>
    <p role="status" aria-live="polite" tabindex="-1" data-placement-focus="status">${escape(view.message)}</p>
    ${view.sourceReceiptPending ? '<p>The assistant receipt is not yet saved. Read status again to reconcile this same setup; do not create another.</p>' : ''}
    <div class="assisted-placement__footer">
      ${view.sourceReceiptPending ? `<button type="button" data-placement-action="read-status"${view.busy ? ' disabled' : ''}>Read saved status</button>` : ''}
      ${view.positionFailed ? `<button type="button" data-placement-action="retry-position"${view.busy ? ' disabled' : ''}>Retry position only</button>` : ''}
      <button type="button" data-placement-action="open"${view.busy ? ' disabled' : ''}>Open workspace Map</button>
      ${view.canDefer ? `<button type="button" data-placement-action="defer"${view.busy ? ' disabled' : ''}>Defer preparation</button>` : ''}
      <button type="button" data-placement-action="back"${view.busy ? ' disabled' : ''}>Close</button>
    </div></section>`;
  if (!hire && ((view.accepted && view.review) || view.monitoring || view.review?.monitoring))
    return `<section class="assisted-placement" aria-label="Saved setup">
      <p role="status" tabindex="-1" data-placement-focus="status">This setup can no longer continue. Any existing workspace is unchanged.</p>
      ${view.accepted ? '<button type="button" data-placement-action="read-status">Read saved status</button>' : ''}
      <button type="button" data-placement-action="back">Close</button></section>`;
  if (view.accepted)
    return `<section class="assisted-placement" aria-label="Confirmed workspace setup">
      <h2>Check confirmed setup</h2>
      <p>Work may already exist. Closing is not undo, and this draft cannot create a second workspace.</p>
      <p role="status" aria-live="polite" tabindex="-1" data-placement-focus="status">${escape(view.message)}</p>
      <p>Reading status never continues setup. An explicit continuation uses only the original confirmed choices.</p>
      <div class="assisted-placement__footer">
        <button type="button" data-placement-action="read-status"${view.busy ? ' disabled' : ''}>Read saved status</button>
        <button type="button" data-placement-action="confirm"${view.busy || view.reconciliationRequired || !view.review ? ' disabled' : ''}>Continue accepted setup</button>
        ${view.canDefer ? `<button type="button" data-placement-action="defer"${view.busy ? ' disabled' : ''}>Defer preparation</button>` : ''}
        <button type="button" data-placement-action="back"${view.busy ? ' disabled' : ''}>${view.onMap ? 'Back to review' : 'Close'}</button>
      </div></section>`;
  const review = view.review;
  const busy = Boolean(view.busy);
  const locked = busy || view.accepted || view.conflict || view.closed;
  const disabled = locked ? ' disabled' : '';
  const team = review?.team || view.team || [];
  const teamText = team
    .map(member => `${member.name} · ${member.action === 'create' ? 'new agent' : 'saved agent'}`)
    .join(', ');
  const folder = review?.folder || view.folder || {};
  const workspace = review?.workspace || draft;
  // The reviewed map gesture is confirmation. No second panel competes with
  // that step; accepted/progress/results above remain available afterwards.
  if (view.onMap) return '';
  return `
    <section class="assisted-placement" aria-label="Review proposed workspace">
      ${creationReviewHeaderHTML({
        title: `Make room for ${draft.name || 'your folder'}`,
        note: 'Suggested by your assistant. Nothing is created until you confirm.',
        destination: 'Standalone workspace · Position does not join a district.',
        prototype: view.prototype,
        art: 'depot'
      })}
      <div class="assisted-placement__fields">
        <div><label for="assistedPlacementName">Workspace name</label><input id="assistedPlacementName" name="name" data-placement-field="name" maxlength="200" value="${escape(draft.name)}"${disabled}></div>
        <div><label for="assistedPlacementGoal">Goal</label><textarea id="assistedPlacementGoal" name="mission" data-placement-field="mission" rows="2" maxlength="2000"${disabled}>${escape(draft.mission)}</textarea></div>
      </div>
      ${view.cardsAvailable ? `<button type="button" data-placement-action="cards" aria-expanded="${Boolean(view.cardsOpen)}"${disabled}>${view.cardsOpen ? 'Hide setup cards' : 'Browse setup cards'}</button>` : ''}
      ${
        view.cardsOpen
          ? `<div class="assisted-placement__cards">
        <p class="assisted-placement__hint">Select a card, then use its slot button, or drag it to the slot. These are saved agents and folders already selected in this draft. The Choose controls show the full roster, new-agent form and folder picker.</p>
        <ul aria-label="Available setup cards">${(view.cards || []).map(card => `<li><button type="button" data-placement-action="card-select" data-placement-card="${escape(card.key)}" draggable="${!locked}" aria-pressed="${view.selectedCard?.key === card.key}"${disabled}><strong>${escape(card.label)}</strong><small>${escape(card.detail)}</small></button></li>`).join('')}</ul>
      </div>`
          : ''
      }
      ${creationReviewSlotsHTML(
        [
          {
            label: 'Manager',
            ariaLabel: 'Manager role',
            value: teamText || 'Choose an agent',
            slot: 'agent',
            action: 'agent',
            actionLabel: 'Choose agent'
          },
          {
            label: 'Anchored folder',
            value: folder.name || 'Choose a folder',
            detail: folder.path,
            slot: 'folder',
            action: 'folder',
            actionLabel: 'Choose folder'
          },
          {
            label: 'Link only',
            ariaLabel: 'First action',
            value: 'No file access, scan, monitoring or first ticket. You decide what to do next.'
          }
        ],
        { locked, selectedCard: view.selectedCard }
      )}
      <section class="assisted-placement__review" aria-label="Before you confirm">
        <h3>Before you confirm</h3>
        ${
          review
            ? `<dl>
          <dt>Workspace</dt><dd>${escape(workspace.name)} · standalone</dd>
          <dt>Goal</dt><dd class="assisted-placement__goal">${escape(workspace.mission)}</dd>
          <dt>Team</dt><dd>${escape(teamText)}</dd>
          <dt>Work folder</dt><dd>${escape(folder.path || folder.name)} — used where it is, not moved</dd>
          <dt>Ori’s notes and settings</dt><dd>${escape(review.sidecar_path || 'A separate workspace folder in Ori Workspaces')} — your work folder is not used for Ori’s state.</dd>
          <dt>Access</dt><dd>The workspace links to your folder where it is.</dd>
        </dl>`
            : '<p>Your current choices need a fresh server review before you can confirm.</p>'
        }
      </section>
      <p class="assisted-placement__status" role="status" aria-live="polite" tabindex="-1" data-placement-focus="status">${escape(view.message || '')}</p>
      ${view.conflict ? `<button type="button" data-placement-action="reload-draft"${busy ? ' disabled' : ''}>Discard local edits &amp; load saved draft</button>` : ''}
      ${view.canRefresh ? '<button type="button" data-placement-action="review">Refresh permission review</button>' : ''}
      ${creationReviewNavigationHTML({ ...view, reviewed: Boolean(review), mapHint: 'Click a valid position or press Enter to hire the manager and create the workspace there. Escape returns here.' })}
      <footer class="assisted-placement__footer">
        <button type="button" data-placement-action="back"${busy ? ' disabled' : ''}>Back</button>
        <button type="button" data-placement-action="cancel"${disabled}>Cancel draft</button>
        ${view.automatic ? `<button type="button" class="assisted-placement__primary" data-placement-action="confirm"${!view.canConfirm || !review || locked ? ' disabled' : ''}>${busy ? 'Working…' : 'Hire and create workspace'}</button>` : ''}
      </footer>
    </section>`;
}

// All values are rendered as text. Only host-owned building SVG is markup.
// The integration owner rechecks version/review on every intention, including
// a final click; disabled controls are feedback, never a security boundary.
export function mountPlacementPanel(host, onAction) {
  let current = {};
  let dragging = false;
  let pointing = false;
  let redraw = false;
  let redrawTimer;
  let controller;
  const click = event => {
    const control = event.target.closest?.('[data-placement-action]');
    if (!control || !host.contains(control) || control.disabled) return;
    const action = { action: control.dataset.placementAction };
    if (action.action.startsWith('card-')) {
      action.key = control.dataset.placementCard || current.selectedCard?.key;
      action.slot = control.dataset.placementSlotUse;
    }
    onAction(action);
  };
  const change = event => {
    const control = event.target;
    const field = control.dataset?.placementField;
    if (!field || control.disabled) return;
    onAction({
      action: 'edit',
      field,
      value: field === 'monitoring' ? control.checked : control.value
    });
  };
  const input = event => {
    if (!event.target.dataset?.placementField || event.target.disabled) return;
    // Block the old review immediately, without replacing an actively typed
    // field or losing its unsaved value before its change event.
    for (const action of ['confirm', 'place']) {
      const control = host.querySelector(`[data-placement-action="${action}"]`);
      if (control) control.disabled = true;
    }
    onAction({ action: 'dirty', field: event.target.dataset.placementField });
  };
  const pointerdown = event => {
    const card = event.target.closest?.('[data-placement-card]');
    if (card && !card.disabled) pointing = true;
  };
  const pointerup = () => {
    pointing = false;
    if (!dragging && redraw) {
      clearTimeout(redrawTimer);
      redrawTimer = setTimeout(() => {
        if (redraw) controller.update(current);
      }, 0);
    }
  };
  const cardType = 'application/x-ori-placement-card';
  const rejected =
    'Use a current setup card and its matching slot. Files, paths and cards from another draft cannot be used.';
  const clearTargets = () =>
    host
      .querySelectorAll('[data-placement-slot]')
      .forEach(slot => slot.classList.remove('is-drop-target'));
  const dragstart = event => {
    const card = event.target.closest?.('[data-placement-card]');
    if (!card || !host.contains(card) || card.disabled || current.busy || current.accepted) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.setData(cardType, card.dataset.placementCard);
    event.dataTransfer.effectAllowed = 'copy';
    dragging = true;
    pointing = false;
  };
  const dragover = event => {
    event.preventDefault(); // An OS file must never navigate this sheet.
    const slot = event.target.closest?.('[data-placement-slot]');
    const allowed =
      slot &&
      !current.busy &&
      !current.accepted &&
      Array.from(event.dataTransfer?.types || []).includes(cardType);
    clearTargets();
    if (allowed) slot.classList.add('is-drop-target');
    if (event.dataTransfer) event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
    if (!allowed) {
      const status = host.querySelector('[role="status"]');
      if (status && status.textContent !== rejected) status.textContent = rejected;
    }
  };
  const dragend = () => {
    clearTargets();
    if (!dragging) return;
    dragging = false;
    pointing = false;
    if (redraw) controller.update(current);
  };
  const dragleave = event => {
    if (!host.contains(event.relatedTarget)) clearTargets();
  };
  const drop = event => {
    event.preventDefault();
    clearTargets();
    const slot = event.target.closest?.('[data-placement-slot]')?.dataset.placementSlot;
    const key = event.dataTransfer?.getData(cardType);
    dragend();
    if (!slot || !key || event.dataTransfer?.files?.length || current.busy || current.accepted)
      onAction({ action: 'card-reject' });
    else onAction({ action: 'card-use', slot, key });
  };
  host.addEventListener('pointerdown', pointerdown);
  host.ownerDocument.addEventListener?.('pointerup', pointerup);
  host.ownerDocument.addEventListener?.('pointercancel', pointerup);
  host.addEventListener('dragstart', dragstart);
  host.addEventListener('dragover', dragover);
  host.addEventListener('drop', drop);
  host.addEventListener('dragend', dragend);
  host.addEventListener('dragleave', dragleave);
  host.addEventListener('click', click);
  host.addEventListener('input', input);
  host.addEventListener('change', change);
  controller = {
    update(view) {
      current = view;
      // Permission reads can settle during a drag. Keep the source DOM stable;
      // the latest version is still checked before applying the drop.
      if (dragging || pointing) {
        redraw = true;
        return;
      }
      redraw = false;
      const focused = host.contains(host.ownerDocument.activeElement)
        ? host.ownerDocument.activeElement
        : null;
      const field = focused?.dataset?.placementField;
      const action = focused?.dataset?.placementAction;
      const card = focused?.dataset?.placementCard;
      const marker = focused?.dataset?.placementFocus;
      host.innerHTML = placementPanelHTML(current);
      // Retain the same labelled control. When acceptance or a conflict
      // removes/disables it, keep focus with this editor's readable status,
      // never on the document body or another editor's arbitrary first button.
      let target;
      if (card || field || action || marker)
        target = host.querySelector(
          `[data-placement-${card ? 'card' : field ? 'field' : action ? 'action' : 'focus'}="${card || field || action || marker}"]`
        );
      if (focused && (!target || target.disabled))
        target = host.querySelector('[data-placement-focus="status"]');
      target?.focus();
    },
    destroy() {
      clearTimeout(redrawTimer);
      host.removeEventListener('pointerdown', pointerdown);
      host.ownerDocument.removeEventListener?.('pointerup', pointerup);
      host.ownerDocument.removeEventListener?.('pointercancel', pointerup);
      host.removeEventListener('dragstart', dragstart);
      host.removeEventListener('dragover', dragover);
      host.removeEventListener('drop', drop);
      host.removeEventListener('dragend', dragend);
      host.removeEventListener('dragleave', dragleave);
      host.removeEventListener('click', click);
      host.removeEventListener('input', input);
      host.removeEventListener('change', change);
      host.replaceChildren();
    }
  };
  return controller;
}
