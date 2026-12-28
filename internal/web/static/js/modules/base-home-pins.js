// The map selection is a hint. A fresh tree supplies the only pair a review
// can replace, and the server checks that exact version in its transaction.
import { flattenWorkspaceTree, isBase, isGroupWorkspace } from './workspace-map-snapshot.js';

export function pinChoice(panel, baseId, selectedId) {
  const group = panel?.group;
  const pins = group?.home_pins;
  if (
    panel?.readFailed ||
    group?.home_pins_unavailable ||
    !isBase(group) ||
    group.id !== baseId ||
    !pins?.version ||
    !Array.isArray(pins.ids) ||
    pins.ids.length !== 2 ||
    pins.ids[0] === pins.ids[1]
  )
    return null;
  const members = flattenWorkspaceTree(group.children).filter(
    row => !isGroupWorkspace(row) && row.owner_user_id === group.owner_user_id
  );
  const member = id => members.find(row => row.id === id);
  const pair = pins.ids.map(member);
  if (members.length < 4 || !pair.every(Boolean)) return null;
  const selected = member(selectedId);
  return { baseId, version: pins.version, selected, pair, pinned: pair.includes(selected) };
}

function currentChoice(cmd) {
  const map = globalThis.window?.OriWorkspaceMap;
  if (cmd.viewMode !== 'map' || map?.getScopeGroupId?.() !== cmd.workspaceId()) return null;
  return pinChoice(cmd.page.membersPanel, cmd.workspaceId(), map.getSelectedId());
}

export function paintHomePin(cmd) {
  const button = cmd.container?.querySelector?.('[data-pin-home]');
  if (!button) return;
  const choice = currentChoice(cmd);
  button.hidden = !choice;
  if (!choice) return;
  const { selected, pinned } = choice;
  const writable = window.OriWorkspaceMap.getLayoutState().status === 'ready';
  button.disabled = !selected || pinned || !writable;
  button.textContent = pinned ? 'Pinned to Home' : 'Pin to Home';
  button.title = !writable
    ? 'The map is read-only'
    : selected
      ? selected.name
      : 'Select a workspace to pin it to Home';
}

export function openHomePin(cmd) {
  const choice = currentChoice(cmd);
  if (!choice?.selected || choice.pinned || window.OriWorkspaceMap.getLayoutState().readOnly)
    return;
  const { selected, pair, baseId, version } = choice;
  const dialog = document.createElement('dialog');
  dialog.className = 'home-review base-pin-review';
  dialog.setAttribute('aria-labelledby', 'base-pin-title');
  dialog.innerHTML = `<section><h2 id="base-pin-title"></h2>
    <p>Choose a Home shortcut to replace. Both workspaces keep their places on this Base map.</p>
    <div class="base-pin-choices"></div><p role="alert"></p></section>
    <footer><button type="button" data-cancel>Cancel</button></footer>`;
  dialog.querySelector('h2').textContent = 'Pin ' + selected.name + ' to Home?';
  const alert = dialog.querySelector('[role="alert"]');
  const cancel = dialog.querySelector('[data-cancel]');
  let saving = false;
  function fail(message) {
    saving = false;
    alert.textContent = message;
    cancel.disabled = false;
    cancel.textContent = 'Close';
    cancel.focus();
  }
  async function save(replace) {
    if (saving) return;
    saving = true;
    for (const button of dialog.querySelectorAll('button')) button.disabled = true;
    const current = currentChoice(cmd);
    if (
      current?.version !== version ||
      current.baseId !== baseId ||
      current.selected?.id !== selected.id ||
      window.OriWorkspaceMap.getLayoutState().status !== 'ready'
    ) {
      fail('The map changed. Close this window and review the current shortcuts.');
      return;
    }
    alert.textContent = 'Saving shortcut…';
    // A lost reply may already have committed. Let the person leave even
    // if the subsequent tree refresh stalls. Never retry an uncertain write.
    const controller = new AbortController();
    const uncertain = 'Could not confirm this shortcut. Refresh the Base map before trying again.';
    const deadline = setTimeout(() => {
      controller.abort();
      fail(uncertain);
    }, 10000);
    try {
      const response = await fetch('/api/workspaces/' + encodeURIComponent(baseId) + '/home-pins', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ version, replace_id: replace.id, workspace_id: selected.id })
      });
      if (response.status === 409) {
        await cmd.handleWorkspacesChanged();
        if (!saving) return;
        fail('This Base changed. Review the current shortcuts and try again.');
        return;
      }
      if (!response.ok || (await response.json()).saved !== true) throw new Error();
      await cmd.handleWorkspacesChanged();
      if (!saving) return;
      if (!currentChoice(cmd)?.pair.some(row => row.id === selected.id)) {
        fail('Saved, but the current shortcuts could not be verified. Refresh the Base map.');
        return;
      }
      dialog.close();
      cmd.announceDetachment(selected.name + ' pinned to Home.');
    } catch {
      if (saving) fail(uncertain);
    } finally {
      clearTimeout(deadline);
    }
  }
  for (const row of pair) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Replace ' + row.name;
    button.addEventListener('click', () => void save(row));
    dialog.querySelector('.base-pin-choices').append(button);
  }
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (saving) event.preventDefault();
  });
  dialog.addEventListener(
    'close',
    () => {
      dialog.remove();
      const button = cmd.container?.querySelector('[data-pin-home]');
      if (button && !button.disabled && !button.hidden) button.focus();
      else cmd.container?.querySelector('[data-find-on-map]')?.focus();
    },
    { once: true }
  );
  document.body.append(dialog);
  dialog.showModal();
}
