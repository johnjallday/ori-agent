import { savedGroupedCreationReference } from './grouped-creation-operation.js';
import {
  confirmCreationOperation,
  creationRecoveryTitle,
  observeCreationOperation,
  releaseCreationReference,
  reviewCreationOperation,
  savedCreationReference
} from './workspace-creation-operation.js';
import { workspaceRootURL } from './workspace-routes.js';

async function reviewName(name) {
  const response = await fetch('/api/workspaces/template-agent-plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ blank: true, workspace_name: name })
  });
  const plan = response.ok && (await response.json());
  if (!plan?.revision) throw new Error('Could not verify the empty team. Nothing was created.');
  return reviewCreationOperation(fetch, crypto.randomUUID(), {
    name,
    entry_point: 'new_workspace',
    blank: true,
    create_template_agents: false,
    team_intent: { version: 1, mode: 'agentless', plan_revision: plan.revision },
    role_staffing: []
  });
}

// A receipt proves creation, not that its old slug is still this workspace's route.
async function currentRoute(folder, reference) {
  const response = await fetch(`/api/workspaces/${encodeURIComponent(folder.id)}`, {
    cache: 'no-store'
  });
  const current = response.ok && (await response.json());
  if (
    current?.id !== folder.id ||
    !current.folder_slug ||
    ['missing', 'trashed'].includes(current.status) ||
    current.shared_data?.workspace_creation_operation_id !== reference.id ||
    current.shared_data?.workspace_creation_operation_digest !== reference.digest
  )
    throw new Error('Could not verify the created workspace. Check its status again.');
  return workspaceRootURL(current.folder_slug);
}

function mount(dialog) {
  const form = dialog.querySelector('form');
  const name = form.querySelector('input');
  const status = form.querySelector('[role="status"]');
  const submit = form.querySelector('[type="submit"]');
  const cancel = form.querySelector('[data-bs-dismiss]');
  const previous = form.querySelector('[data-previous-workspace]');
  const review = form.querySelector('[data-review-request]');
  let busy, reference, blocked, fromThisPress;

  function paint() {
    name.disabled = busy || blocked || !!reference;
    cancel.disabled = review.disabled = busy;
    review.hidden = !blocked && !reference;
    cancel.textContent = reference || blocked ? 'Close' : 'Cancel';
    submit.textContent = reference ? 'Check status' : 'Create';
    submit.disabled = busy || blocked || (!reference && !name.value.trim());
  }
  function checkOtherOwner() {
    if (savedGroupedCreationReference(localStorage)) {
      blocked = true;
      throw new Error('Review the previous group request before creating a workspace.');
    }
  }
  function readReference() {
    try {
      checkOtherOwner();
      return savedCreationReference(localStorage);
    } catch (error) {
      blocked = true;
      status.textContent = error.message;
      return null;
    }
  }
  dialog.addEventListener('show.bs.modal', () => {
    busy = blocked = fromThisPress = false;
    previous.hidden = true;
    name.value = status.textContent = '';
    reference = readReference();
    if (reference)
      status.textContent = 'Check the previous request before creating another workspace.';
    paint();
  });
  dialog.addEventListener('shown.bs.modal', () =>
    (blocked ? cancel : reference ? submit : name).focus()
  );
  dialog.addEventListener('hide.bs.modal', e => {
    if (busy) e.preventDefault();
  });
  review.addEventListener('click', () => {
    dialog.addEventListener(
      'hidden.bs.modal',
      () => {
        window.sessionManager.showAddWorkspaceModal({
          entryPoint: 'home_creation_status',
          invoker: document.getElementById('cockpitNewWorkspaceBtn')
        });
      },
      { once: true }
    );
    window.bootstrap.Modal.getInstance(dialog).hide();
  });
  name.addEventListener('input', paint);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled || busy) return;
    busy = true;
    previous.hidden = true;
    status.textContent = reference ? 'Checking the original request…' : 'Creating workspace…';
    paint();
    try {
      let outcome;
      if (!reference) {
        // A different tab may have confirmed since the form opened. Never
        // submit over it or treat its result as the one requested here.
        reference = readReference();
        if (blocked) return;
        if (!reference) {
          const reviewed = await reviewName(name.value.trim());
          checkOtherOwner();
          outcome = await confirmCreationOperation(fetch, localStorage, reviewed);
          reference = reviewed;
          fromThisPress = true;
        }
      }
      outcome ||= await observeCreationOperation(fetch, reference);
      if (outcome.state === 'complete') {
        const route = await currentRoute(outcome.result.folder, reference);
        releaseCreationReference(localStorage, reference);
        reference = null;
        if (fromThisPress) {
          window.location.assign(route);
          return;
        }
        previous.textContent = `Open ${outcome.result.folder.name}`;
        previous.href = route;
        previous.hidden = false;
        status.textContent = 'The previous workspace was created.';
      } else if (outcome.state === 'missing') {
        // Only a separate status read can return the journal's scoped 404;
        // confirm normalizes a missing reply to uncertain. Never retry here.
        releaseCreationReference(localStorage, reference);
        reference = null;
        fromThisPress = false;
        status.textContent = outcome.message;
      } else if (['refused', 'abandoned'].includes(outcome.state)) {
        releaseCreationReference(localStorage, reference);
        reference = null;
        fromThisPress = false;
        status.textContent =
          outcome.refusal?.conflict?.type === 'folder_slug'
            ? 'That workspace name is already in use. Choose another name.'
            : outcome.message || 'Nothing was created. Check the name and try again.';
      } else {
        status.textContent = `${creationRecoveryTitle(outcome.state)}. ${outcome.message || 'Check status again or review the original request.'}`;
      }
    } catch (error) {
      status.textContent = error.message || 'Could not verify workspace creation.';
    } finally {
      busy = false;
      paint();
      (blocked ? cancel : reference ? submit : name).focus();
    }
  });
}

const dialog = document.getElementById('nameWorkspaceModal');
if (dialog) mount(dialog);
