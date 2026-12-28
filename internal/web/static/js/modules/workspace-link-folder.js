// Linking a folder agents can change: the two doors that ask for it (the Add
// dialog and the Files tab) and the words they are agreed to in.
//
// Every other caller links read-only, through the page's showAddDirectoryModal.
import {
  folderDialogOffNote,
  openFolderPathDialog,
  FOLDER_PATH_ENDPOINT
} from './folder-path-entry.js';

// What the workspace's file tools can do in a linked folder. The server's list
// is workspaceFilesWriteTools; nothing in it deletes, and write_file replaces a
// whole file, so "overwrite" has to be said.
const CAN_CHANGE = 'add, change, overwrite and move files there.';

/**
 * Who can use what is added. `commander` is the workspace's commander, if any.
 */
export function addedFilesSentence(commander) {
  return `${commander || 'Agents in this workspace'} can read and work with what you add.`;
}

/**
 * What linking a folder here lets agents do. `preview` is the server's answer
 * for this workspace (`link_access`): it may be read-only, and the commander
 * may not be among the agents with file tools.
 */
export function linkFolderSentence(commander, preview) {
  if (preview?.access === 'read')
    return ['Agents in this workspace can read the folder where it is.', preview.reason]
      .filter(Boolean)
      .join(' ');
  if (commander && preview?.commander)
    return `${commander} works in the folder where it is. It can ${CAN_CHANGE}`;
  return `Agents in this workspace work in the folder where it is. They can ${CAN_CHANGE}`;
}

/**
 * What happens once the folder is linked, said before it is chosen: the lead
 * looks around first (link-folder-look PRD 3). '' where no look will start
 * (`preview.look` is the server's answer for this workspace).
 */
export function linkFolderLookSentence(commander, preview) {
  if (!preview?.look) return '';
  return `${commander || 'The lead agent'} looks around the folder first and suggests what to set up. It reads names only. Nothing is opened, moved or installed.`;
}

/** The sign a linked folder carries, the same words everywhere it is shown. */
export function linkedFolderSign(access) {
  return access === 'read' ? 'Linked folder · read only' : 'Linked folder';
}

/**
 * Link the folder the picker selected. `look` asks for the lead's look at it
 * once linked; the server starts one only where it can. Resolves with
 * { directory, note, look }.
 */
export async function linkWritableFolder(
  workspaceId,
  selectionToken,
  fetchImpl,
  { look = false } = {}
) {
  if (!selectionToken) throw new Error('Choose the folder again before linking.');
  const response = await (fetchImpl || globalThis.fetch)(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/directories`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selection_token: selectionToken,
        access: 'write',
        ...(look ? { look: true } : {})
      })
    }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.directory?.id)
    throw new Error(payload.message || payload.error || 'That folder could not be linked.');
  return {
    directory: payload.directory,
    note: String(payload.note || ''),
    look: payload.look === true
  };
}

/** What Choose a folder… states before a folder is picked. */
export const CHOOSE_FOLDER_COPY =
  'The folder is linked read-only. Agents in this workspace can read it, not change it. Files moves only the files you approve.';

/**
 * Link a folder picked through Suggest folders… → Choose a folder…: the same
 * link request, read only, with the dialog's selection and the Downloads link
 * the files are in. The server checks the folder before linking it and uses
 * a folder already linked as it is. Resolves with { directory, reused };
 * rejects with the sentence to show, and nothing was linked.
 */
export async function linkChosenFolder(workspaceId, selectionToken, suggestFrom, fetchImpl) {
  if (!selectionToken) throw new Error('Choose the folder again. Nothing was linked.');
  const response = await (fetchImpl || globalThis.fetch)(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/directories`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selection_token: selectionToken,
        ...(suggestFrom === undefined ? { reuse_existing: true } : { suggest_from: suggestFrom })
      })
    }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.directory?.id)
    throw new Error(payload.message || payload.error || 'That folder could not be linked.');
  return { directory: payload.directory, reused: payload.reused === true };
}

/**
 * The folder dialog Files → Link a folder uses, headed "Choose a folder" and
 * saying the folder is linked read-only, for Suggest folders…. Its typed-path
 * form works where the system dialog is off. `onChosen` gets the link; a
 * refusal is shown in the dialog and links nothing; cancelling links nothing.
 */
export function openChooseFolder({
  workspaceId,
  suggestFrom,
  onChosen,
  fetchImpl,
  copy = CHOOSE_FOLDER_COPY
} = {}) {
  return openFolderSelection({
    workspaceId,
    title: 'Choose a folder',
    copy,
    fetchImpl,
    onSelected: async selection => {
      const chosen = await linkChosenFolder(workspaceId, selection, suggestFrom, fetchImpl);
      await onChosen?.(chosen);
      return true;
    }
  });
}

// Only the scoped picker token goes back to the API. The local path can
// distinguish two identically named selections during review.
export function openFolderSelection({ workspaceId, title, copy, fetchImpl, onSelected }) {
  const request = fetchImpl || globalThis.fetch;
  const link = (token, path) => picker.dialog.open && onSelected(token, path);
  const picker = openFolderPathDialog({
    heading: title,
    title,
    workspaceId,
    fetchImpl,
    copy: [copy],
    onSelect: selection => link(selection.selectionToken, selection.path),
    onChoose: async () => {
      try {
        const response = await request(FOLDER_PATH_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspace_id: workspaceId, title })
        });
        const result = await response.json().catch(() => ({}));
        if (folderDialogOffNote(result)) return result;
        if (!response.ok || !result.success)
          throw new Error(result.error || 'The folder dialog could not be opened.');
        if (!result.selected) return false;
        return await link(String(result.selection_token || ''), result.path);
      } catch (error) {
        picker.entry.setError(error.message);
        return false;
      }
    }
  });
  return picker;
}

/**
 * The "Link a folder" dialog with the sentence stated before a folder is
 * chosen. `onLinked` gets the server's answer; cancelling links nothing.
 */
export function openLinkFolder({ workspaceId, commander, preview, onLinked, fetchImpl } = {}) {
  const title = 'Link a folder';
  const request = fetchImpl || globalThis.fetch;
  const look = Boolean(preview?.look);
  const link = async selection => {
    const linked = await linkWritableFolder(workspaceId, selection, fetchImpl, { look });
    await onLinked?.(linked);
    return true;
  };
  const picker = openFolderPathDialog({
    heading: title,
    title,
    workspaceId,
    fetchImpl,
    copy: [linkFolderSentence(commander, preview), linkFolderLookSentence(commander, preview)],
    onSelect: selection => link(selection.selectionToken),
    onChoose: async () => {
      try {
        const response = await request(FOLDER_PATH_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspace_id: workspaceId, title })
        });
        const result = await response.json().catch(() => ({}));
        if (folderDialogOffNote(result)) return result;
        if (!response.ok || !result.success)
          throw new Error(result.error || 'The folder dialog could not be opened.');
        // Cancelled in the system dialog: nothing is linked, and this stays.
        if (!result.selected) return false;
        return await link(String(result.selection_token || ''));
      } catch (error) {
        picker.entry.setError(error.message);
        return false;
      }
    }
  });
  return picker;
}
