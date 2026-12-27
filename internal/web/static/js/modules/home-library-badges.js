// home-library-badges.js — the Home map's project-library badge.
//
// PRD: tasks/prd-library-manager-notifications.md FR 11-12. A Music (or other
// program) Home whose last completed scan found projects ready for setup, or
// whose Manager left suggestions ready for review, shows one small badge on
// its district header. The badge only navigates to the Home's suggestions
// shelf; it never scans, confirms or changes anything.
//
// Reads are event-driven, never a timer: the cockpit asks on its refresh, when
// the tab becomes visible again, and on a back/forward return. Repeated asks
// inside LIBRARY_BADGE_MIN_REFRESH_MS reuse the last answer.

import { libraryFreshness, scanAgeText } from './library-freshness.js';

export const LIBRARY_BADGE_MIN_REFRESH_MS = 30_000;
const MAX_HOMES = 20;
const SHELF_ROUTE = /^\/workspaces\/[^/?#\s]+\/assistant#projectLibraryProposals$/;

/** The route if it is exactly a same-origin suggestions-shelf route, else ''. */
export function libraryShelfRoute(value) {
  const route = typeof value === 'string' ? value : '';
  return SHELF_ROUTE.test(route) ? route : '';
}

/** Program Homes on the map: groups whose server-derived template is a managed Home. */
export function libraryHomeIds(workspaces) {
  const ids = [];
  for (const ws of Array.isArray(workspaces) ? workspaces : []) {
    if (ids.length >= MAX_HOMES) break;
    const id = String(ws?.id || '');
    if (id && ws?.group_template?.kind === 'managed_home' && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function count(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

/**
 * How many projects a Home's library summary says can be set up now. The
 * server's `to_set_up` counts the whole shelf with the tools installed today,
 * which is what the projects sheet offers; an older server without it falls
 * back to the last scan's digest (zero while that digest carries a setup
 * note). The outer map's badge and the Home's own "N to set up" chip both read
 * this, so they never disagree.
 */
export function libraryToSetUp(summary) {
  if (!summary || typeof summary !== 'object') return 0;
  if (Number.isInteger(summary.to_set_up)) return count(summary.to_set_up);
  const digest = summary.digest && typeof summary.digest === 'object' ? summary.digest : null;
  return digest && !digest.setup_note ? count(digest.activatable) : 0;
}

/**
 * The badge for one Home summary, or null when there is nothing to act on.
 *
 * Shown only when entries are ready for a setup review or suggestions are
 * ready for review (FR 11); "new" alone is not a reason to interrupt, so the
 * badge never mentions it. The text says what each count asks for ("to set
 * up", "to review"), never "ready": the workspace tile a few pixels below
 * says "1 ready" about tickets, and one word for two things reads as a
 * contradiction.
 *
 * A library whose newest complete scan is older than STALE_SCAN_MS also says
 * how old it is ("Scanned 3 days ago", library-upkeep FR3), with or without
 * the counts. The badge still only opens the shelf; the Rescan is there.
 *
 * The songs the last scan found that still have no tags (`new_untagged`,
 * lead-brings-up-tags) join the same badge ("3 to tag"): the shelf's line
 * about them opens the round.
 */
export function libraryBadgeView(summary, homeName = 'Base', now = Date.now()) {
  if (!summary || typeof summary !== 'object') return null;
  // A Base whose Overview asks which songs the owner works on does not count
  // songs to put on the map: they go there when the owner chooses
  // (music-base-active-songs).
  const ready = summary.overview === true ? 0 : libraryToSetUp(summary);
  const review = count(summary.ready_proposals);
  const untagged = count(summary.new_untagged);
  const route = libraryShelfRoute(summary.route);
  const freshness = libraryFreshness(summary, now);
  const age = freshness.stale ? scanAgeText(freshness.age_ms, summary.last_complete_scan_at) : '';
  if ((ready === 0 && review === 0 && untagged === 0 && !age) || !route) return null;
  const text = [];
  const spoken = [];
  if (age) {
    text.push(`Scanned ${age}`);
    spoken.push(`last scanned ${age}`);
  }
  if (ready) {
    text.push(`${ready} to put on the map`);
    spoken.push(`${ready} ${ready === 1 ? 'project' : 'projects'} to put on the map`);
  }
  if (review) {
    text.push(`${review} to review`);
    spoken.push(`${review} ${review === 1 ? 'suggestion' : 'suggestions'} to review`);
  }
  if (untagged) {
    // The Base's own noun for one of its songs, as its summary's words say it.
    const words = summary.words && typeof summary.words === 'object' ? summary.words : {};
    const one = String(words.noun || '').trim() || 'song';
    const many = String(words.noun_plural || '').trim() || `${one}s`;
    text.push(`${untagged} to tag`);
    spoken.push(`${untagged} new ${(untagged === 1 ? one : many).toLowerCase()} to tag`);
  }
  const name = String(homeName || 'Base').trim() || 'Base';
  return {
    text: text.join(' · '),
    label: `${name} library: ${spoken.join(', ')}. Open the suggestions shelf.`,
    route,
    // How many projects the map's setup sheet could set up: the district menu
    // offers "Set up N projects…" from this (map-library-setup FR-2).
    count: ready
  };
}

// A song can remain in the full library after its folder is disconnected.
// Setup eligibility, stars and scan digests are never membership counts.
export function songCountLabel(summary) {
  const { initialized, listed, kept } = summary || {};
  if (
    initialized !== true ||
    !Number.isSafeInteger(listed) ||
    !Number.isSafeInteger(kept) ||
    listed < 0 ||
    kept < listed
  )
    return '';
  const label = listed + (listed === 1 ? ' song listed' : ' songs listed');
  return listed === kept ? label : label + ' · ' + kept + ' total';
}

/**
 * One loader per page. load() fetches each Home's summary in parallel and
 * resolves to { [homeID]: view }. A call inside the minimum interval returns
 * the previous snapshot unless forced; concurrent calls share one request.
 */
export function createLibraryBadgeLoader({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  minRefreshMs = LIBRARY_BADGE_MIN_REFRESH_MS
} = {}) {
  let snapshot = {};
  let songs = {};
  let loadedAt = null;
  let loadedKey = '';
  let inFlight = null;

  async function summaryFor(id) {
    try {
      const response = await fetchImpl(
        `/api/workspaces/${encodeURIComponent(id)}/assistant-program/library/summary`,
        { headers: { Accept: 'application/json' } }
      );
      if (!response.ok) return null; // Not a library Home, or not yours: no badge.
      return await response.json();
    } catch (_) {
      return null;
    }
  }

  async function load(workspaces, { force = false } = {}) {
    const ids = libraryHomeIds(workspaces);
    const key = ids.join('\n');
    const fresh = loadedAt !== null && now() - loadedAt < minRefreshMs && key === loadedKey;
    if (!force && fresh) return snapshot;
    if (inFlight) return inFlight;
    const names = new Map(
      (Array.isArray(workspaces) ? workspaces : []).map(ws => [String(ws?.id || ''), ws?.name])
    );
    inFlight = (async () => {
      const next = {};
      const counts = {};
      const summaries = await Promise.all(ids.map(summaryFor));
      ids.forEach((id, index) => {
        const view = libraryBadgeView(summaries[index], names.get(id));
        if (view) next[id] = view;
        const label = songCountLabel(summaries[index]);
        if (label) counts[id] = label;
      });
      snapshot = next;
      songs = counts;
      loadedAt = now();
      loadedKey = key;
      return snapshot;
    })();
    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  return { load, current: () => snapshot, songs: () => songs };
}
