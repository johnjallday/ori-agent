import { openFolderPathDialog, FOLDER_PATH_ENDPOINT } from './folder-path-entry.js';

export const copyFolderLabel = 'Copy folder into workspace…';
export const supportsFolderCopy = workspace => workspace?.shape === 'managed';

async function post(url, payload) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || result.error || 'Could not copy the folder.');
  return result;
}

function reviewCopy(preview) {
  const dialog = document.createElement('dialog');
  dialog.className = 'folder-path-dialog';
  dialog.setAttribute('aria-label', 'Confirm folder copy');
  const title = document.createElement('h2');
  title.className = 'folder-path-dialog__title';
  title.textContent = 'Copy this folder?';
  const body = document.createElement('div');
  body.className = 'folder-path-dialog__body';
  for (const line of [
    `From: ${preview.source}`,
    `To: ${preview.destination}`,
    `${preview.files} files · ${Number(preview.bytes).toLocaleString()} bytes. The original stays where it is. Nothing will sync.`
  ]) {
    const row = document.createElement('p');
    row.textContent = line;
    body.append(row);
  }
  const actions = document.createElement('form');
  actions.method = 'dialog';
  actions.className = 'folder-path-dialog__actions';
  for (const [label, value, style] of [
    ['Cancel', 'cancel', 'secondary'],
    ['Copy folder', 'copy', 'primary']
  ]) {
    const button = document.createElement('button');
    button.type = 'submit';
    button.value = value;
    button.textContent = label;
    button.className = `modern-btn modern-btn-${style}`;
    actions.append(button);
  }
  dialog.append(title, body, actions);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener(
      'close',
      () => {
        const accepted = dialog.returnValue === 'copy';
        dialog.remove();
        resolve(accepted);
      },
      { once: true }
    );
    dialog.showModal();
  });
}

// Both entry points require a fresh, destination-bound preview. Neither a
// selection nor an attached folder is a confirmation. No path is posted here.
export async function copySelectedFolder(
  workspaceId,
  selection,
  { review = reviewCopy, active = () => true } = {}
) {
  const endpoint = `/api/workspaces/${encodeURIComponent(workspaceId)}/folder-copy/`;
  const preview = await post(endpoint + 'preview', selection);
  if (!active() || !(await review(preview)) || !active()) return false;
  await post(endpoint + 'confirm', { review_token: preview.review_token });
  return true;
}

export function openCopyFolder(workspaceId, onCopied) {
  const title = 'Choose a folder to copy';
  const copy = async token => {
    if (!token) throw new Error('Choose the folder again before copying.');
    const copied = await copySelectedFolder(
      workspaceId,
      { selection_token: token },
      { active: () => picker.dialog.isConnected }
    );
    if (copied) onCopied?.();
    return true;
  };
  const picker = openFolderPathDialog({
    heading: copyFolderLabel,
    title,
    workspaceId,
    copy: 'Make a one-time copy in Files, without linking the original. Up to 1,000 entries and 100 MiB. Hidden or linked items stop the whole copy.',
    onSelect: selection => copy(selection.selectionToken),
    onChoose: async () => {
      try {
        const selected = await post(FOLDER_PATH_ENDPOINT, { workspace_id: workspaceId, title });
        if (selected.reason === 'dialog_off') return selected;
        if (!selected.selected) return false;
        return await copy(selected.selection_token);
      } catch (error) {
        picker.entry.setNote(error.message);
        return false;
      }
    }
  });
  return picker;
}
