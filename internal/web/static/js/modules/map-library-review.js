// map-library-review.js — the one review that puts songs on the Map.
//
// Every door (the song list's count line and rows, the Map's badge, a Files
// row, a scanned folder) opens the same review on the songs it takes: the ones
// ticked in the song list, or every song not on the map yet, or the one song.
// It draws the Map as the press will leave it and says what happens to the
// Base's assistant. One press puts them on the Map through library-setup.js's
// per-song review-then-commit loop; nothing here writes.
//
// Only the view model is here, and it is pure.

import { SETUP_KINDS, staffingDisclosure } from './library-setup.js';

// The most songs one press takes: the song list's limit for one action.
export const TAKE_LIMIT = 100;

const NEUTRAL_NOUN = Object.freeze({ one: 'project', many: 'projects' });

/** "7 songs", in the Base's words. */
export function countNoun(n, noun = NEUTRAL_NOUN) {
  return `${n} ${n === 1 ? noun.one : noun.many}`;
}

// Why a song the review cannot take stays in the list, in plain words.
function leftOutReason(row) {
  if (row.kind === SETUP_KINDS.FILE_CHOICE) return 'its project file has to be chosen between apps';
  const state = String(row.state || '');
  if (state === 'project_provider_unavailable' && row.integration?.display_name)
    return `it needs the ${row.integration.display_name} integration`;
  if (state === 'project_provider_unavailable' || state === 'unsupported_format')
    return 'no app on this Base opens it';
  const reason = String(row.reason || '').trim();
  return reason
    ? reason.replace(/[.]$/, '').replace(/^./, c => c.toLowerCase())
    : 'it cannot be put on the map here';
}

/**
 * What one review takes from the loaded rows. Pure.
 *
 * `only` (a Set of ids) keeps the rows ticked in the song list; without it
 * every row loaded is a candidate. `chosen` maps a file-choice row to the file
 * the person picked. Returns:
 *   take     rows to put on the Map, each with the file the press confirms
 *   leftOut  rows named as left out, each with its reason (a file to choose
 *            between apps, no app on the Base opens it, …)
 *   choosing file-choice rows the review can ask about (a review of one song)
 *   onMap    rows already on the Map
 *   over     rows past the one-press limit, never silently dropped
 */
export function reviewTake(rows, { only = null, chosen = {}, single = false } = {}) {
  const take = [];
  const leftOut = [];
  const choosing = [];
  const onMap = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || (only && !only.has(row.id))) continue;
    if (row.kind === SETUP_KINDS.CONNECTED) onMap.push(row);
    else if (row.kind === SETUP_KINDS.SETUP) take.push({ ...row, file: row.file || row.files[0] });
    else if (row.kind === SETUP_KINDS.FILE_CHOICE) {
      const file = row.files.includes(chosen[row.id]) ? chosen[row.id] : '';
      // One song from its row is asked for its file here; in a review of
      // several, the song is named with what it needs and its row asks.
      if (single) choosing.push({ ...row, file });
      if (file) take.push({ ...row, file });
      else if (!single) leftOut.push({ id: row.id, name: row.name, reason: leftOutReason(row) });
    } else leftOut.push({ id: row.id, name: row.name, reason: leftOutReason(row) });
  }
  return {
    take: take.slice(0, TAKE_LIMIT),
    over: Math.max(0, take.length - TAKE_LIMIT),
    leftOut,
    choosing,
    onMap
  };
}

/** The line naming what is left out, or ''. Pure. */
export function leftOutLine(leftOut) {
  const list = Array.isArray(leftOut) ? leftOut : [];
  if (!list.length) return '';
  const byReason = new Map();
  for (const item of list) {
    if (!byReason.has(item.reason)) byReason.set(item.reason, []);
    byReason.get(item.reason).push(item.name);
  }
  const parts = [...byReason].map(([reason, names]) => {
    const shown = names.slice(0, 5);
    const rest = names.length - shown.length;
    return `${shown.join(', ')}${rest ? ` and ${rest} more` : ''} (${reason})`;
  });
  return `Not included: ${parts.join('; ')}. ${list.length === 1 ? 'It stays' : 'They stay'} in your list.`;
}

/**
 * How many the press takes and how many are left for another press, when
 * that is not all of them. Never silently fewer. Pure.
 *   over     takeable rows past the one-press limit
 *   unread   rows the review did not read (the list is paged)
 */
export function takenLine({ taken = 0, over = 0, unread = 0, noun = NEUTRAL_NOUN } = {}) {
  if (!over && !unread) return '';
  const left = over + unread;
  return `This press takes ${countNoun(taken, noun)}. ${left} more ${left === 1 ? 'is' : 'are'} left in your list for another press.`;
}

/**
 * The assistant row: who joins or is hired, whether it can be switched on, and
 * why not. Pure. `plan` is loadStaffingPlan's answer; `on` is the switch.
 *
 *   join             the Base has its assistant: "<Assistant> joins these 7"
 *   create           approved, not made yet: hired once, with the first song
 *   first            never asked: the press records the Base's first approval
 *                    (first_approval), then the first song hires it; the row
 *                    says what that covers beyond these songs and where to
 *                    turn it off
 *   anything else    no switch; the reason, and its own way out
 */
export function assistantRow(plan, count, { on = true, noun = NEUTRAL_NOUN } = {}) {
  const role = plan?.roleLabel || 'assistant';
  const name = plan?.agentName || role;
  const these = count === 1 ? `this ${noun.one}` : `these ${count}`;
  const disclosure = staffingDisclosure(plan, count);
  const first = Boolean(plan?.canReviewSharing && plan.teamDigest && plan.roleLabel);
  const can = disclosure.canStaff || first;
  if (!can) {
    return {
      kind: 'blocked',
      can: false,
      on: false,
      name: '',
      title: `No ${role === 'assistant' ? 'assistant' : role} on ${these}`,
      detail: plan?.message || 'The shared assistant is not available here.',
      first: false
    };
  }
  const kind = first ? 'first' : plan.plan === 'join' ? 'join' : 'create';
  if (!on) {
    return {
      kind,
      can,
      on: false,
      name,
      title: `No ${role} on ${these}`,
      detail: first
        ? 'Nothing is approved and nobody is hired. You can add it later from the Base.'
        : 'You can add it later from the Base.',
      first
    };
  }
  const nothingStarts = 'Nothing starts: no ticket runs and no model is called.';
  // The name is said when it is not just the role (“Song Assistant 2”).
  const called = name !== role ? ` (“${name}”)` : '';
  if (kind === 'join') {
    return {
      kind,
      can,
      on: true,
      name,
      title: `${role} joins ${these}`,
      detail: `Your Base already has it${called}. No new agent is made. ${nothingStarts}`,
      first
    };
  }
  const made =
    count === 1
      ? `One ${role}${called} is made with this ${noun.one}.`
      : `One ${role}${called} is made with the first ${noun.one} and shared by all ${count}.`;
  return {
    kind,
    can,
    on: true,
    name,
    title: `Hire ${role} for ${these}`,
    detail: first
      ? `${made} It also joins ${noun.many} you put on the map from this Base later. Turn that off in Team and settings. ${nothingStarts}`
      : `${made} Uses the sharing you approved on this Base. ${nothingStarts}`,
    first
  };
}

/**
 * Which team's assistant each song of the take gets (plain-song-team R16). A
 * song's team is its activation read's `blueprintId`; `plan.others` are the
 * Base's other teams' plans. The press asks for `main` (its switch); a song of
 * another team joins that team's assistant only when the Base already has it
 * and it is switched on. A take of one other team's songs alone is that team's
 * own review, as for one song. Pure.
 *
 *   { main, mainCount, others: [{ plan, count }] }
 */
export function teamSplit(plan, take) {
  const items = Array.isArray(take) ? take : [];
  const others = (Array.isArray(plan?.others) ? plan.others : []).filter(
    other => other?.blueprintId
  );
  if (!others.length) return { main: plan, mainCount: items.length, others: [] };
  const counts = new Map(others.map(other => [other, 0]));
  let mainCount = 0;
  for (const item of items) {
    const other = item?.blueprintId && others.find(o => o.blueprintId === item.blueprintId);
    if (other) counts.set(other, counts.get(other) + 1);
    else mainCount += 1;
  }
  const counted = others
    .filter(other => counts.get(other) > 0)
    .map(other => ({ plan: other, count: counts.get(other) }));
  if (!mainCount && counted.length === 1) {
    return { main: counted[0].plan, mainCount: counted[0].count, others: [] };
  }
  return { main: plan, mainCount, others: counted };
}

/**
 * The line for another team's songs in a review whose press asks for the main
 * team's assistant: it joins them only when the Base already has it and the
 * press asks for an assistant at all (`on`). Pure.
 */
export function otherTeamLine(plan, count, { on = true, noun = NEUTRAL_NOUN } = {}) {
  const role = plan?.roleLabel || 'assistant';
  const name = plan?.agentName || role;
  const these = count === 1 ? `this ${noun.one}` : `these ${count}`;
  if (on && plan?.plan === 'join') {
    const called = name !== role ? ` (“${name}”)` : '';
    return {
      joins: true,
      name,
      title: `${role} joins ${these}`,
      detail: `Your Base already has it${called}. No new agent is made.`
    };
  }
  let detail = 'You can add it later from the Base.';
  if (on && plan?.plan === 'create') detail = 'It is not hired yet. Add it in Team and settings.';
  else if (on) detail = plan?.message || 'Add it in Team and settings.';
  return { joins: false, name: '', title: `No ${role} on ${these}`, detail };
}

/** The review's title and press label for n songs. Pure. */
export function reviewWords(take, noun = NEUTRAL_NOUN) {
  const n = Array.isArray(take) ? take.length : 0;
  if (n === 1) return { title: `Put ${take[0].name} on the map`, button: 'Put on the map' };
  return {
    title: n ? `Put ${countNoun(n, noun)} on the map` : 'Nothing to put on the map',
    button: `Put ${n} on the map`
  };
}
