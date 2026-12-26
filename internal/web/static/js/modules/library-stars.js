// A star marks one of the Base's songs, by the song's own ID, for its
// shortlist. The press says what the star should be, so a repeated or late one
// never reverses it. Nothing is opened, read, linked or created.

export const STAR_FAILED = 'The star was not saved. Try again.';

/** Beside a starred song that no linked folder holds any more. */
export const STAR_HELD =
  'Starred, but not on the shortlist: no linked folder lists it now. Link its folder or list songs again to bring it back.';

/** saveStar stores it, or throws words the owner can act on. */
export async function saveStar(workspaceId, entryId, starred, fetchImpl = globalThis.fetch) {
  let response;
  try {
    response = await fetchImpl(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/assistant-program/library/projects/${encodeURIComponent(entryId)}/star`,
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ starred })
      }
    );
  } catch (_) {
    throw new Error(STAR_FAILED);
  }
  if (response.ok) return;
  const body = await response.json().catch(() => ({}));
  const said = body.reason === 'not_current' && typeof body.error === 'string';
  throw new Error(said ? body.error : STAR_FAILED);
}

/** starLabel names the press for a screen reader: what it will do, to what. */
export function starLabel(name, starred) {
  const song = String(name || '').trim() || 'Unnamed project';
  return starred ? `Remove ${song} from the shortlist` : `Add ${song} to the shortlist`;
}
