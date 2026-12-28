import { reviewBaseManagers } from './base-manager-review.js';
import { currentRoute } from './blank-workspace.js';
import { savedGroupedCreationReference } from './grouped-creation-operation.js';
import {
  confirmCreationOperation,
  releaseCreationReference,
  reviewCreationOperation,
  savedCreationReference
} from './workspace-creation-operation.js';

// Only a pressed preset selects an interest. Editing a name cannot opt in.
export function mountAddBase(opener, dialog) {
  if (!opener || !dialog) return;
  const form = dialog.querySelector('form');
  const input = form.elements.baseName;
  const status = form.querySelector('[role="status"]');
  const submit = form.querySelector('[type="submit"]');
  const cancel = form.querySelector('[data-cancel]');
  const presets = form.querySelectorAll('[data-preset]');
  let interest;
  function choose(key) {
    interest = key;
    for (const item of presets)
      item.setAttribute('aria-pressed', String(item.dataset.preset === key));
  }
  let busy = false;
  function paint() {
    submit.disabled = busy || !input.value.trim();
  }
  opener.addEventListener('click', () => {
    form.reset();
    choose();
    status.textContent = '';
    paint();
    dialog.showModal();
    input.focus();
  });
  dialog.addEventListener('close', () => opener.focus());
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  cancel.addEventListener('click', () => dialog.close());
  input.addEventListener('input', paint);
  for (const preset of presets) {
    preset.addEventListener('click', () => {
      choose(interest === preset.dataset.preset ? undefined : preset.dataset.preset);
      if (interest) input.value = preset.textContent;
      input.focus();
      paint();
    });
  }
  form.querySelector('[data-music-base]').addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    form.querySelector('fieldset').disabled = cancel.disabled = true;
    paint();
    status.textContent = 'Checking Music Production…';
    try {
      const { addMusicBase } = await import('./first-interview-discovery.js');
      if (dialog.open) addMusicBase(dialog);
    } catch (error) {
      status.textContent = error.message || 'Couldn’t start Music setup. Try again.';
    } finally {
      busy = false;
      form.querySelector('fieldset').disabled = cancel.disabled = false;
      paint();
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name || busy) return;
    busy = true;
    form.querySelector('fieldset').disabled = cancel.disabled = true;
    paint();
    status.textContent = '';
    try {
      if (savedCreationReference(localStorage) || savedGroupedCreationReference(localStorage)) {
        status.textContent = 'Check your previous request in New Workspace before adding a Base.';
        return;
      }
      const row = { idea: { name } };
      if (!(await reviewBaseManagers([row], () => dialog.open))) return;
      if (savedCreationReference(localStorage) || savedGroupedCreationReference(localStorage))
        throw Error('Check your previous request in New Workspace before adding a Base.');
      status.textContent = 'Creating Base…';
      const ref = await reviewCreationOperation(fetch, crypto.randomUUID(), {
        kind: 'group',
        name,
        interest_base: true,
        base_interest: interest,
        base_manager: row.manager
      });
      const outcome = await confirmCreationOperation(fetch, localStorage, ref);
      if (outcome.state === 'complete') {
        const route = await currentRoute(outcome.result.folder, ref);
        releaseCreationReference(localStorage, ref);
        window.location.assign(route + '?mode=details');
        return;
      }
      if (outcome.state === 'refused' || outcome.state === 'abandoned') {
        releaseCreationReference(localStorage, ref);
        status.textContent = outcome.refusal?.conflict
          ? 'That name is already in use. Choose a different Base name.'
          : outcome.message || 'Choose another name for your Base.';
      } else {
        status.textContent = 'Creation is unconfirmed. Check the request in New Workspace.';
      }
    } catch (error) {
      status.textContent = error.message || 'Could not verify this Base. Check your workspaces.';
    } finally {
      busy = false;
      form.querySelector('fieldset').disabled = cancel.disabled = false;
      paint();
      input.focus();
    }
  });
}
