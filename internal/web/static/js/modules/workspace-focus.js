import { chromeText as text } from './workspace-command-chrome.js';
import { welcomeSheet, reviewManager, confirmHire } from './workspace-welcome.js';

// A pause affects only the automatic introduction in this tab. The Meet
// button in Overview is always available, including after a pause.
const pauseKey = review => 'ori.firstSteps.pause.' + review.operation;
export function focusPaused(review) {
  try {
    return sessionStorage.getItem(pauseKey(review)) === '1';
  } catch {
    return false;
  }
}

function editFocus(ws, review, role, focus) {
  const { dialog, content, confirm, back, form, error, lock } = welcomeSheet(role.greeting);
  const selected = new Set(focus);
  const image = window.CharacterCatalog?.get(role.character)?.assets.static;
  const intro =
    '<div class="journey-intro">' +
    (image ? '<img alt="" src="' + text(image) + '">' : '') +
    '<div><strong>' +
    text(review.manager) +
    ' · ' +
    text(role.role) +
    '</strong><p>' +
    text(ws.name) +
    '</p></div></div>';
  function pick() {
    content.innerHTML =
      intro +
      '<fieldset class="journey-focus"><legend>' +
      text(role.question) +
      '</legend></fieldset><p>Choose all that apply. You can change these later.</p>';
    const field = content.querySelector('fieldset');
    for (const choice of role.choices) {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = selected.has(choice);
      box.onchange = () => {
        if (box.checked) selected.add(choice);
        else selected.delete(choice);
        confirm.disabled = !selected.size;
      };
      label.append(box, choice);
      field.append(label);
    }
    back.textContent = focus.length ? 'Cancel' : 'Skip for now';
    back.onclick = () => {
      if (!focus.length) {
        try {
          sessionStorage.setItem(pauseKey(review), '1');
        } catch {
          /* The sheet can still close. */
        }
      }
      dialog.close();
    };
    confirm.textContent = 'Review focus';
    confirm.disabled = !selected.size;
    form.onsubmit = e => {
      e.preventDefault();
      if (selected.size) reviewSelection();
    };
  }
  function reviewSelection() {
    content.innerHTML =
      intro +
      '<strong>Your focus</strong><ul>' +
      [...selected].map(label => '<li>' + text(label) + '</li>').join('') +
      '</ul><p>Only this workspace’s team will use these preferences. Saving won’t connect folders, create tickets or hire anyone.</p>';
    back.textContent = 'Back';
    back.onclick = () => {
      error.textContent = '';
      pick();
    };
    confirm.textContent = 'Save focus';
    confirm.focus();
    form.onsubmit = async event => {
      event.preventDefault();
      if (confirm.disabled) return;
      lock(true);
      try {
        await confirmHire(
          '/api/workspaces/' + encodeURIComponent(ws.id),
          'focus',
          { ...review, focus: [...selected] },
          fetch
        );
        dialog.close();
        location.reload();
      } catch (e) {
        error.textContent = e.message || 'Check this workspace before saving again.';
        lock(false);
      }
    };
  }
  pick();
}

// Use the same operation-checked snapshot as the first checklist. Overview
// repaints often, so keep edits in their own sheet and consume Meet only once.
export function bindFocus(root, ws, reference, data) {
  const host = root.querySelector('[data-workspace-focus]');
  const { manager, discovery_role: role, focus_offer: offer } = data;
  if (
    !host ||
    !role ||
    !manager ||
    manager !== (ws.entry_agent_name || ws.shared_data.entry_agent_name)
  )
    return;
  const focus = data.focus || [];
  const review = {
    ...reference,
    manager,
    interest: ws.shared_data.discovery_interest,
    revision: data.focus_receipt || ''
  };
  host.innerHTML =
    '<p class="journey-brief">' +
    text(focus.length ? 'Your focus · ' + focus.join(' · ') : role.greeting) +
    '</p><button class="modern-btn modern-btn-primary" data-edit-focus>' +
    text(focus.length ? 'Edit focus' : 'Meet ' + manager) +
    '</button>';
  const edit = host.querySelector('[data-edit-focus]');
  edit.onclick = () => editFocus(ws, review, role, focus);
  if (offer && focus.length) {
    host.insertAdjacentHTML(
      'beforeend',
      '<div class="journey-suggestion"><strong>' +
        text(offer.name) +
        ' · ' +
        text(offer.role) +
        '</strong><p>' +
        text(offer.pitch) +
        '</p><button class="modern-btn modern-btn-secondary" data-focus-invite>Review specialist</button></div>'
    );
    host.querySelector('[data-focus-invite]').onclick = () =>
      reviewManager({
        name: ws.name,
        specialist: {
          ...offer,
          pitch:
            offer.pitch +
            ' Only this workspace gains a specialist. ' +
            manager +
            ' stays your manager. No ticket will be created or assigned.'
        },
        standalone: true,
        onConfirm: async draft => {
          await confirmHire(
            '/api/workspaces/' + encodeURIComponent(ws.id),
            'focus-specialist',
            { ...review, ...draft, offer },
            fetch
          );
          location.reload();
        }
      });
  }
  if (location.hash === '#meet-manager' && !document.querySelector('dialog[open],.modal.show')) {
    history.replaceState(history.state, '', location.pathname + location.search);
    if (!focus.length && !focusPaused(review)) edit.click();
  }
}
