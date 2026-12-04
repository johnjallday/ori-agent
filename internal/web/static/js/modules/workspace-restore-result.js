/**
 * What a workspace restore said about its manager.
 *
 * POST /api/workspaces/{id}/restore brings a workspace's own manager back with
 * it. When the manager could not come back, the workspace is still restored
 * and the answer carries `manager_returned: false` with a plain sentence. Each
 * screen that restores shows that sentence; nothing else changes.
 */

/**
 * Reads a successful restore response. Never throws: an unreadable body means
 * there is nothing extra to say.
 *
 * @param {Response} response
 * @returns {Promise<{managerMessage: string}>}
 */
export async function readRestoreResult(response) {
  try {
    const body = await response.json();
    if (body && body.manager_returned === false) {
      return { managerMessage: String(body.manager_message || '').trim() };
    }
  } catch (_) {
    // An empty or non-JSON body has no manager note.
  }
  return { managerMessage: '' };
}

/**
 * Shows the manager note, if any, as a warning toast.
 *
 * @param {string} name - The restored workspace's name.
 * @param {{managerMessage: string}} result
 */
export function showRestoreManagerNote(name, result) {
  if (!result?.managerMessage || typeof window === 'undefined') return;
  window.Toast?.warning?.(`${result.managerMessage}`, { title: `Restored "${name}"` });
}
