import { workspacePageURL } from './workspace-routes.js';
import {
  TRASH_TWIN_START_FRESH,
  resolveTrashTwin,
  restoredWorkspaceRoute
} from './trash-twin-choice.js';

// Placement can succeed for only part of the selection. Keep the receipt
// readable until dismissed, and never offer another create from that receipt.
export function placementSummary(selection, result) {
  const names = new Map(selection.ids.map((id, index) => [id, selection.names[index]]));
  return [
    ['Moved', result.placed],
    ['Could not move', result.failed],
    ['Could not verify', result.uncertain]
  ]
    .filter(([, ids]) => ids.length)
    .map(([label, ids]) => `${label}: ${ids.map(id => names.get(id) || id).join(', ')}.`)
    .join(' ');
}

export function openSelectedGroupDialog({ selection, parentId, parentName, onCreated, invoker }) {
  const dialog = document.getElementById('selectedGroupDialog');
  if (dialog.open || !selection.ids.length || typeof onCreated !== 'function') return;
  const form = dialog.querySelector('form');
  const input = form.elements.groupName;
  const create = form.querySelector('[type="submit"]');
  const close = form.querySelector('[data-group-close]');
  const open = form.querySelector('[data-open-group]');
  const status = form.querySelector('[data-group-status]');
  const names = selection.names;
  form.querySelector('[data-selection-summary]').textContent =
    `Selected: ${names.join(', ')}.` +
    (parentId ? ` The new group stays inside ${parentName}.` : '');
  let busy = false;
  let finished = false;
  input.value = '';
  input.setCustomValidity('');
  input.disabled = create.disabled = create.hidden = close.disabled = false;
  open.hidden = true;
  open.removeAttribute('href');
  close.textContent = 'Cancel';
  status.textContent = '';
  const listeners = new AbortController();
  const opts = { signal: listeners.signal };
  dialog.addEventListener(
    'close',
    () => {
      listeners.abort();
      if (invoker?.isConnected) invoker.focus();
    },
    { once: true }
  );
  input.addEventListener('input', () => input.setCustomValidity(''), opts);
  close.addEventListener('click', () => dialog.close(), opts);
  dialog.addEventListener(
    'cancel',
    event => {
      if (busy) event.preventDefault();
    },
    opts
  );
  form.addEventListener(
    'submit',
    async event => {
      event.preventDefault();
      if (busy || finished) return;
      const name = input.value.trim();
      if (!name) {
        input.setCustomValidity('Enter a group name.');
        input.reportValidity();
        return;
      }
      busy = input.disabled = create.disabled = close.disabled = true;
      status.textContent = 'Creating group…';
      try {
        // A restorable group with this name in the Trash: ask first.
        const twin = await resolveTrashTwin({ name, kind: 'group' }, { opener: input });
        if (twin?.action === 'restored') {
          finished = true;
          status.textContent = 'Opening the group you brought back…';
          window.location.assign(restoredWorkspaceRoute(twin.workspaceId));
          return;
        }
        if (!twin) {
          status.textContent = '';
          return;
        }
        const response = await fetch('/api/workspaces', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name,
            kind: 'group',
            unstaffed_group: true,
            ...(parentId ? { parent_id: parentId } : {}),
            ...(twin.action === 'fresh' ? { trash_twin: TRASH_TWIN_START_FRESH } : {})
          })
        });
        if ([400, 403, 409, 422].includes(response.status)) {
          const error = await response.json().catch(() => ({}));
          status.textContent = error.message || error.error || 'The group could not be created.';
          return;
        }
        if (!response.ok) throw new Error();
        const { folder } = await response.json();
        if (!folder?.id) throw new Error();
        finished = true;
        const groupURL = workspacePageURL(folder.folder_slug || folder.id);
        open.href = groupURL;
        status.textContent = 'Moving the selection…';
        const result = await onCreated({ folder, groupId: folder.id });
        const message = `Group “${folder.name}” created. ${placementSummary(selection, result)}`;
        if (result.partial || !window.Toast?.success) status.textContent = message;
        else {
          dialog.close();
          window.Toast.success(message, {
            duration: 12000,
            action: { label: 'Open group', onClick: () => window.location.assign(groupURL) }
          });
        }
      } catch {
        status.textContent = finished
          ? `Group “${name}” was created. Open it to check which workspaces moved.`
          : 'Creation could not be confirmed. Refresh and check for the group before trying again.';
        finished = true;
      } finally {
        if (finished && open.hasAttribute('href')) open.hidden = false;
        busy = close.disabled = false;
        input.disabled = create.hidden = create.disabled = finished;
        close.textContent = finished ? 'Close' : 'Cancel';
        if (dialog.open) (finished ? close : input).focus();
      }
    },
    opts
  );
  dialog.showModal();
  input.focus();
}
