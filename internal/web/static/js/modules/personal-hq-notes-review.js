// The first-action record (assistant-hq-onboarding 4.1): set when this browser
// builds a Personal HQ, cleared when the user leaves the first action. It is
// presentation only; HQ and notes records stay the truth. An HQ built before
// this existed never has one, so returning users never see the result card.
export const FIRST_ACTION_KEY = 'ori.hq.firstAction.v1';

export function readFirstAction(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(FIRST_ACTION_KEY) || 'null');
    const workspaceId = String(parsed?.workspaceId || '');
    return workspaceId ? { workspaceId } : null;
  } catch (_) {
    return null;
  }
}

// Missing identifiers must never match each other and manufacture a first
// action for a returning HQ (including older, top-level-ID projections).
export function hqFirstActionMatches(workspaceId, record, intentWorkspaceId) {
  const id = String(workspaceId || '').trim();
  return Boolean(id && (record?.workspaceId === id || intentWorkspaceId === id));
}

export function rememberFirstAction(storage, workspaceId) {
  const id = String(workspaceId || '').trim();
  if (!storage || !id) return false;
  try {
    storage.setItem(FIRST_ACTION_KEY, JSON.stringify({ workspaceId: id }));
    return true;
  } catch (_) {
    return false;
  }
}

export function forgetFirstAction(storage) {
  try {
    storage?.removeItem(FIRST_ACTION_KEY);
  } catch (_) {
    // Storage is optional; the card simply ends for this page.
  }
}

/** What a build's notes result means for the receipt and the retry. */
export function hqNotesOutcome(result) {
  const status = String(result?.status || '');
  const path = String(result?.path || '');
  switch (status) {
    case 'ready':
      return {
        status,
        path,
        canRetry: false,
        writable: result.writable === true,
        line: result.writable === true ? `Notes ready · ${path}` : `Notes connected · ${path}`
      };
    case 'pending':
      return { status, path, canRetry: true, line: 'Notes are still being set up.' };
    case 'failed':
      return {
        status,
        path,
        canRetry: true,
        line: String(result.message || 'Notes could not be set up. Your HQ is ready.')
      };
    case 'stopped':
      return {
        status,
        path,
        canRetry: false,
        line: String(result.message || 'Notes were not set up because another folder is connected.')
      };
    default:
      return { status: 'none', path: '', canRetry: false, line: '' };
  }
}
