/**
 * The choice shown when a new workspace's name matches one in the Trash.
 *
 * The server decides: POST /api/workspaces refuses such a create with a
 * `trash_twin` conflict unless the request says `trash_twin: "start_fresh"`.
 * A create screen asks first, through GET /api/workspaces/trash-twin, so the
 * owner answers before anything is reviewed or made:
 *
 *   - Bring it back: the ordinary restore of the trashed workspace. Nothing is
 *     created. If it fails, the reason shows and the choice stays open.
 *   - Start fresh: the create goes on, with the decision in its request.
 *   - Closing (Escape or ×): back to the form with what was typed.
 *
 * The dialog is a native <dialog>, so focus stays inside it, Escape closes it,
 * and focus returns to the control that opened it.
 */

import { workspaceRootURL } from './workspace-routes.js';

export const TRASH_TWIN_START_FRESH = 'start_fresh';

function formatDeletedDate(iso, now) {
  const at = new Date(iso);
  if (!iso || Number.isNaN(at.getTime())) return '';
  const options = { day: 'numeric', month: 'short' };
  if (at.getFullYear() !== now.getFullYear()) options.year = 'numeric';
  return at.toLocaleDateString(undefined, options);
}

/**
 * The words on the choice. They are true for both kinds of deleted workspace:
 * an anchored workspace was removed from Ori and its folder never left the
 * Mac, so it is not "in Trash".
 *
 * @param {{name: string, kind?: string, deleted_at?: string, anchored?: boolean}} twin
 * @param {{now?: Date}} [options]
 */
export function trashTwinCopy(twin, { now = new Date() } = {}) {
  const name = String(twin?.name || 'This workspace');
  const noun = twin?.kind === 'group' ? 'group' : 'workspace';
  const date = formatDeletedDate(twin?.deleted_at, now);
  if (twin?.anchored) {
    return {
      title: `“${name}” was removed from Ori`,
      fact: `${date ? `You removed it on ${date}. ` : ''}Its folder is still on your Mac, and Ori kept its notes and conversations.`,
      consequence: `If you start fresh, the old ${name} stays removed and can’t be brought back while this ${noun} uses its name.`
    };
  }
  return {
    title: `“${name}” is in Trash`,
    fact: `${date ? `You deleted it on ${date}. ` : ''}It still has its notes, files and conversations.`,
    consequence: `If you start fresh, the old ${name} stays in Trash and can’t be brought back while this ${noun} uses its name.`
  };
}

/**
 * Asks the server whether a create would shadow a workspace in the Trash.
 * The usual creator delegates an unreadable check to the server. Discovery
 * requires a readable answer before any other selected setup can start.
 *
 * @param {{name: string, kind?: string, folderSlug?: string}} request
 * @param {typeof fetch} [fetcher]
 * @param {boolean} [required]
 * @returns {Promise<object|null>}
 */
export async function findTrashTwin(
  { name, kind = '', folderSlug = '' },
  fetcher = fetch,
  required = false
) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return null;
  const query = new URLSearchParams({ name: trimmed });
  if (kind) query.set('kind', kind);
  if (folderSlug) query.set('folder_slug', folderSlug);
  try {
    const response = await fetcher(`/api/workspaces/trash-twin?${query}`, { cache: 'no-store' });
    if (!response.ok) throw Error();
    const body = await response.json();
    if (body?.twin !== null && !body?.twin?.id) throw Error();
    return body?.twin?.id ? body.twin : null;
  } catch {
    if (required) throw Error('Couldn’t check Trash. Review the name again.');
    return null;
  }
}

/**
 * The twin carried by a create's 409, or null.
 *
 * @param {object} body
 */
export function trashTwinFromRefusal(body) {
  const conflict = body?.conflict;
  return conflict?.type === 'trash_twin' && conflict.twin?.id ? conflict.twin : null;
}

function canTakeFocus(element) {
  return Boolean(
    element &&
    element.isConnected &&
    typeof element.focus === 'function' &&
    !element.disabled &&
    !element.closest?.('[hidden]') &&
    (typeof element.getClientRects !== 'function' || element.getClientRects().length > 0)
  );
}

async function restoreTwin(twin, fetcher) {
  let response;
  try {
    response = await fetcher(`/api/workspaces/${encodeURIComponent(twin.id)}/restore`, {
      method: 'POST'
    });
  } catch {
    return { ok: false, reason: 'Ori could not reach the server. Nothing was changed.' };
  }
  let body = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  if (!response.ok) {
    const reason = String(body?.error || body?.message || '').trim();
    return { ok: false, reason: reason || `It could not be brought back (${response.status}).` };
  }
  return { ok: true, body };
}

/**
 * Shows the choice and settles with what the owner chose:
 * `{action: 'restored', workspaceId, body}`, `{action: 'fresh'}`, or `null`
 * when it was closed.
 *
 * @param {object} twin
 * @param {{opener?: HTMLElement|null, fetcher?: typeof fetch, doc?: Document}} [options]
 */
export function askTrashTwin(twin, { opener = null, fetcher = fetch, doc = document } = {}) {
  const copy = trashTwinCopy(twin);
  const returnFocus = opener || doc.activeElement;
  const dialog = doc.createElement('dialog');
  dialog.className = 'trash-twin-dialog';
  dialog.setAttribute('aria-labelledby', 'trashTwinTitle');
  dialog.setAttribute('aria-describedby', 'trashTwinFact trashTwinConsequence');
  dialog.innerHTML = `
    <div class="trash-twin-head">
      <h2 class="trash-twin-title" id="trashTwinTitle"></h2>
      <button type="button" class="btn-close trash-twin-close" data-trash-twin="close" aria-label="Close"></button>
    </div>
    <p class="trash-twin-fact" id="trashTwinFact"></p>
    <p class="trash-twin-error" role="alert" hidden></p>
    <div class="trash-twin-actions">
      <button type="button" class="btn btn-primary" data-trash-twin="restore">Bring it back</button>
      <button type="button" class="btn btn-outline-secondary" data-trash-twin="fresh">Start fresh</button>
    </div>
    <p class="trash-twin-consequence" id="trashTwinConsequence"></p>`;
  dialog.querySelector('.trash-twin-title').textContent = copy.title;
  dialog.querySelector('.trash-twin-fact').textContent = copy.fact;
  dialog.querySelector('.trash-twin-consequence').textContent = copy.consequence;
  const error = dialog.querySelector('.trash-twin-error');
  const restoreButton = dialog.querySelector('[data-trash-twin="restore"]');
  const freshButton = dialog.querySelector('[data-trash-twin="fresh"]');

  // Inside an open Bootstrap modal, its focus trap would pull focus back out
  // of a dialog mounted elsewhere; mounting inside keeps keyboard use working.
  const host = returnFocus?.closest?.('.modal.show') || doc.body;
  host.appendChild(dialog);

  return new Promise(resolve => {
    let outcome = null;
    let busy = false;
    const finish = result => {
      outcome = result;
      if (dialog.open) dialog.close();
    };
    dialog.addEventListener('close', () => {
      dialog.remove();
      // Back to the form: the control that opened the choice when it can
      // take focus (a field on another wizard step, or one disabled while the
      // create is pending, cannot), otherwise the form's own dialog.
      if (canTakeFocus(returnFocus)) returnFocus.focus();
      else if (host !== doc.body && typeof host.focus === 'function') host.focus();
      resolve(outcome);
    });
    dialog.addEventListener('cancel', event => {
      if (busy) event.preventDefault();
    });
    // Escape belongs to this choice. A create form behind it may refuse to
    // close while its create is pending and swallow the key; stopping it here
    // keeps Escape meaning "close the choice".
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy) finish(null);
    });
    dialog.querySelector('[data-trash-twin="close"]').addEventListener('click', () => {
      if (!busy) finish(null);
    });
    freshButton.addEventListener('click', () => {
      if (!busy) finish({ action: 'fresh' });
    });
    restoreButton.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      error.hidden = true;
      restoreButton.disabled = true;
      freshButton.disabled = true;
      restoreButton.textContent = 'Bringing it back…';
      const result = await restoreTwin(twin, fetcher);
      busy = false;
      restoreButton.disabled = false;
      freshButton.disabled = false;
      restoreButton.textContent = 'Bring it back';
      if (result.ok) {
        finish({
          action: 'restored',
          workspaceId: twin.id,
          folderSlug: String(twin.folder_slug || ''),
          body: result.body
        });
        return;
      }
      error.textContent = result.reason;
      error.hidden = false;
      freshButton.focus();
    });
    dialog.showModal();
    restoreButton.focus();
  });
}

/**
 * Checks for a twin and, when there is one, asks. Settles with
 * `{action: 'none'}` when there is nothing to ask about.
 *
 * @param {{name: string, kind?: string, folderSlug?: string}} request
 * @param {{opener?: HTMLElement|null, fetcher?: typeof fetch, doc?: Document}} [options]
 */
export async function resolveTrashTwin(request, options = {}) {
  const twin = await findTrashTwin(request, options.fetcher || fetch);
  if (!twin) return { action: 'none' };
  return askTrashTwin(twin, options);
}

/**
 * Where a restored workspace opens. Workspace pages are addressed by folder
 * name, which a restore keeps; without one, Home.
 *
 * @param {{folderSlug?: string}} choice - A `restored` result from the choice.
 */
export function restoredWorkspaceRoute(choice) {
  try {
    return workspaceRootURL(String(choice?.folderSlug || ''));
  } catch {
    return '/';
  }
}

if (typeof window !== 'undefined') {
  window.TrashTwinChoice = {
    START_FRESH: TRASH_TWIN_START_FRESH,
    resolve: resolveTrashTwin,
    ask: askTrashTwin,
    find: findTrashTwin,
    fromRefusal: trashTwinFromRefusal,
    copy: trashTwinCopy,
    restoredRoute: restoredWorkspaceRoute
  };
}
