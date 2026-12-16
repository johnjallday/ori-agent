// A draft owns browser File objects or one opaque picker selection. Nothing
// is sent to the workspace by the selection controls.
import {
  createFolderPathEntry,
  FOLDER_PATH_ENDPOINT,
  folderDialogOffNote,
  selectTypedFolder
} from './folder-path-entry.js';

export function mountCreationMaterial(field, name, notify) {
  const details = field.querySelector('details');
  const copy = field.querySelector('[data-copy-files]');
  const fileInput = field.querySelector('[data-create-files]');
  const link = field.querySelector('[data-link-folder]');
  const folderChoice = field.querySelector('[data-folder-choice]');
  const list = field.querySelector('[data-pending-material]');
  let id,
    files = [],
    folder,
    picking,
    entry;

  function render() {
    list.replaceChildren();
    const items = folder ? [folder] : files;
    items.forEach((item, index) => {
      const row = document.createElement('li');
      row.className = 'd-flex align-items-center justify-content-between gap-2 mt-2';
      const label = document.createElement('span');
      label.className = 'text-break';
      label.textContent = `${folder?.expired ? 'Choose again' : folder ? 'Link read-only' : 'Copy'} · ${item.name}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'modern-btn modern-btn-secondary modern-btn-sm';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove ${item.name}`);
      remove.onclick = () => {
        if (folder) {
          folder = null;
          folderChoice.hidden = true;
          entry.reset();
        } else files.splice(index, 1);
        render();
        (
          list.querySelector('button') || (details.open ? copy : details.querySelector('summary'))
        ).focus();
      };
      row.append(label, remove);
      list.append(row);
    });
    copy.disabled = !!folder || picking;
    link.disabled = files.length > 0 || picking;
    notify();
  }
  copy.onclick = () => fileInput.click();
  fileInput.onchange = () => {
    files.push(...fileInput.files);
    fileInput.value = '';
    folderChoice.hidden = true;
    render();
  };

  function choose(selection) {
    if (!selection.selectionToken || !selection.path) throw Error('Choose the folder again.');
    const basename = selection.path.split(/[/\\]/).filter(Boolean).pop();
    folder = { name: basename || selection.path, token: selection.selectionToken };
    if (!name.value.trim()) name.value = folder.name.slice(0, name.maxLength);
    folderChoice.hidden = true;
    render();
    name.focus();
  }
  link.onclick = async () => {
    const owner = id;
    picking = true;
    folderChoice.hidden = false;
    entry.reset();
    entry.setDisabled(true);
    render();
    try {
      const response = await fetch(FOLDER_PATH_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ creation_id: owner, title: 'Link a folder read-only' })
      });
      const result = await response.json();
      if (id !== owner) return;
      const note = folderDialogOffNote(result);
      if (note) entry.setNote(note);
      else if (!response.ok || !result.success)
        throw Error(result.error || 'Could not open the folder dialog.');
      else if (result.selected)
        choose({ path: result.path, selectionToken: result.selection_token });
    } catch (error) {
      if (id === owner) entry.setError(error.message || 'Choose the folder again.');
    } finally {
      if (id === owner) {
        picking = false;
        entry.setDisabled(false);
        if (!folderChoice.hidden) entry.focus();
        render();
      }
    }
  };

  function reset() {
    const owner = (id = crypto.randomUUID());
    files = [];
    picking = false;
    folder = null;
    fileInput.value = '';
    folderChoice.hidden = true;
    details.open = false;
    entry = createFolderPathEntry({
      select: async path => {
        picking = true;
        render();
        try {
          return await selectTypedFolder(path, { creationId: owner });
        } finally {
          if (id === owner) {
            picking = false;
            render();
          }
        }
      },
      onSelect: selection => {
        if (id !== owner) return;
        choose(selection);
        if (selection.warningNote) {
          folderChoice.hidden = false;
          entry.setNote(selection.warningNote);
        }
      }
    });
    folderChoice.replaceChildren(entry.element);
    render();
  }
  return {
    reset,
    renew() {
      const savedFiles = files;
      const oldFolder = folder;
      reset();
      files = savedFiles;
      folder = oldFolder ? { name: oldFolder.name, expired: true } : null;
      details.open = !!folder || files.length > 0;
      render();
    },
    get id() {
      return id;
    },
    get files() {
      return files;
    },
    get folder() {
      return folder;
    },
    get picking() {
      return picking;
    },
    // What sits in the path field, typed but not yet accepted. Only while the
    // field is on screen: text the user can no longer see is never linked.
    get typedPath() {
      if (folder || field.hidden || !details.open || folderChoice.hidden) return '';
      return entry.input.value.trim();
    },
    // Accept the typed path exactly as "Use this path" does. Resolves 'linked',
    // 'warned' (linked, with a note the user has not read yet) or 'refused'
    // (nothing was linked and the field says why).
    async useTypedPath() {
      const owner = id;
      const selection = await entry.submit();
      if (id !== owner || !selection || !folder || folder.expired) return 'refused';
      return selection.warningNote ? 'warned' : 'linked';
    }
  };
}

// Use the workspace Files upload contract once per selected file. Never retry
// on transport failure: the server may already have saved the copy.
export async function copyCreationFiles(workspaceID, files, fetcher = fetch) {
  const results = [];
  for (const file of files) {
    let state = 'Unconfirmed';
    try {
      const body = new FormData();
      body.append('file', file);
      const response = await fetcher(`/api/workspaces/${encodeURIComponent(workspaceID)}/files`, {
        method: 'POST',
        body
      });
      if (response.status >= 400 && response.status < 500) state = 'Not copied';
      else if (response.ok) {
        const receipt = await response.json();
        if (
          receipt.workspace === workspaceID &&
          receipt.attachment?.id &&
          receipt.attachment.workspace_id === workspaceID
        )
          state = 'Copied';
      }
    } catch {
      /* No receipt is not proof of failure. */
    }
    results.push({ name: file.name, state });
  }
  return results;
}
