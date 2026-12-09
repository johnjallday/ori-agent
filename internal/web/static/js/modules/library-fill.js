// What a Home says about filling in its sheet: the newest request as it is now,
// how many rows are not filled in yet, and the one thing to do. Names come from
// the installed plugins and the Home's declared words; they are set as text.
import { lowerNoun } from './library-open.js';

const text = value => (typeof value === 'string' ? value.trim() : '');
const count = value => (Number.isInteger(value) && value > 0 ? value : 0);

const FILL = { id: 'fill', label: 'Try again' };

/** A request is being worked on now. */
export function fillRunning(status) {
  const state = status?.request?.state;
  return state === 'submitted' || state === 'working';
}

// The rows a request got something from, and the ones it read with nothing in them.
function fillSplit(request) {
  const read = count(request?.counts?.filled);
  const empty = Math.min(read, count(request?.counts?.empty));
  return { filled: read - empty, empty };
}

/** Who asked and who fills, as one short clause; '' when nothing is known. */
export function fillCredit(request) {
  const filler = text(request?.filler_name);
  const asked =
    request?.started_by === 'manager' && text(request?.starter_name)
      ? `Asked by ${text(request.starter_name)}`
      : '';
  const { filled, empty } = fillSplit(request);
  const did = empty && !filled ? 'read by' : 'filled in by';
  return [asked, filler ? `${did} ${filler}` : ''].filter(Boolean).join(' · ');
}

/**
 * What a finished request did: "198 of 200 songs filled in · 2 could not be read".
 * A file that was read and held nothing is never called filled in.
 */
export function fillResult(request, words) {
  const rows = count(request?.rows);
  const counts = request?.counts || {};
  const { filled, empty } = fillSplit(request);
  const noun = lowerNoun(words, { plural: rows !== 1 });
  const parts = [];
  if (empty && !filled) {
    const read = empty === rows ? `${rows}` : `${empty} of ${rows}`;
    parts.push(`Nothing to fill in was found in ${read} ${noun}`);
  } else {
    parts.push(
      filled === rows ? `${rows} ${noun} filled in` : `${filled} of ${rows} ${noun} filled in`
    );
    if (empty) parts.push(`${empty} had nothing to fill in`);
  }
  const large = count(counts.too_large);
  const unreadable = count(counts.unreadable) + count(counts.failed);
  const changed = count(counts.changed);
  if (large) parts.push(`${large} too large to read`);
  if (unreadable) parts.push(`${unreadable} could not be read`);
  if (changed) parts.push(`${changed} changed while being read`);
  return parts.join(' · ');
}

// Why nothing can be filled in until the owner acts, with the one action.
function needsOwner(reason, { who, role, songs, update }) {
  switch (reason) {
    case 'no_model':
      return {
        text: `${who} has no model, so the ${songs} are not filled in.`,
        action: { id: 'link', label: 'Choose a model', href: '/settings' }
      };
    case 'no_assistant':
      return {
        text: `This Base has no ${role} to fill in the ${songs} yet.`,
        action: { id: 'assistant', label: `Add your ${role}` }
      };
    case 'assistant_missing':
      return {
        text: `Your ${role} is gone, so the ${songs} are not filled in.`,
        action: { id: 'assistant', label: 'Add the assistant again' }
      };
    case 'plugin_update':
      return {
        text: `Update ${update || 'the plugin'} to read ${songs}.`,
        action: { id: 'link', label: 'Update', href: '/plugins' }
      };
    case 'package_update':
      return {
        text: `This Base needs its ${update ? `${update} ` : ''}update to keep reading ${songs}. Nothing saved is lost.`,
        action: { id: 'link', label: 'Review the update', href: '?upgrade=review' }
      };
    default:
      return null;
  }
}

// Why the newest request ended without doing its work.
function endedText(request, { who, words }) {
  const rows = count(request.rows);
  const done = Math.max(0, rows - count(request.counts?.left));
  const noun = lowerNoun(words, { plural: rows !== 1 });
  switch (request.reason) {
    case 'plugin_failed':
    case 'time_limit':
      return `Filling in stopped after ${done} of ${rows} ${noun}.`;
    case 'restarted':
      return 'Filling in stopped when Ori restarted.';
    case 'details_off':
      return 'Filling in stopped when the details were switched off.';
    case 'no_call':
    case 'model_error':
      return `${who} did not start filling in the ${lowerNoun(words, { plural: true })}.`;
    default:
      return '';
  }
}

// What to do about what a finished fill left: nothing, list the files that moved
// on again, try the failed ones again, or fill what a later scan added.
function completedAction(unfilled, failed, changed) {
  if (!unfilled) return null;
  if (changed && unfilled === changed) return { id: 'rescan', label: 'Rescan' };
  return unfilled === failed ? FILL : { id: 'fill', label: 'Learn them' };
}

/**
 * libraryFillOfferView is the same line for a Home that was never asked: how many
 * rows are not filled in, and the button that asks. Pressing it reads nothing.
 */
export function libraryFillOfferView(offer, { words = null } = {}) {
  const rows = count(offer?.rows);
  if (!rows) return null;
  const noun = lowerNoun(words, { plural: rows !== 1 });
  return {
    status: 'offer',
    text: `${rows} ${noun} ${rows === 1 ? 'is' : 'are'} not filled in yet.`,
    action: { id: 'ask', label: 'Learn them' }
  };
}

/**
 * libraryFillQuestionView is the Base's lead asking to learn its rows
 * (lead-asks-to-learn), from the summary's fill_question: the question in the
 * Base's words, the rows nothing installed reads ("1 Logic Pro song can't be
 * read this way."), and the lead's name. Null when nothing is asked.
 */
export function libraryFillQuestionView(question, { words = null } = {}) {
  const rows = count(question?.rows);
  if (!rows) return null;
  const noun = n => lowerNoun(words, { plural: n !== 1 });
  const parts = (Array.isArray(question.not_read) ? question.not_read : [])
    .filter(item => count(item?.count))
    .map(item => `${item.count} ${text(item.name) || 'other'} ${noun(item.count)}`);
  const last = parts.pop();
  const notRead = last
    ? `${parts.length ? `${parts.join(', ')} and ` : ''}${last} can't be read this way.`
    : '';
  return {
    rows,
    ask: `Want me to learn the ${rows} ${noun(rows)}?`,
    notRead,
    lead: text(question.lead?.name)
  };
}

/**
 * libraryFillView words a Home's fill status, or null when there is nothing to
 * say. It has one sentence and at most one action, never a fallback reader.
 */
export function libraryFillView(status, { words = null, role = 'assistant' } = {}) {
  if (!status || typeof status !== 'object') return null;
  const request = status.request && typeof status.request === 'object' ? status.request : null;
  const unfilled = count(status.unfilled);
  const songs = lowerNoun(words, { plural: true });
  const who = text(request?.filler_name) || `Your ${role}`;
  if (fillRunning(status)) {
    const rows = count(request.rows);
    const credit =
      request.started_by === 'manager' && text(request.starter_name)
        ? ` Asked by ${text(request.starter_name)}.`
        : '';
    return {
      status: 'running',
      text: `${who} is filling in ${rows} ${lowerNoun(words, { plural: rows !== 1 })}…${credit}`,
      action: null
    };
  }
  const owner = needsOwner(text(status.reason), { who, role, songs, update: text(status.update) });
  if (owner) return { status: 'needs_owner', ...owner };
  const waiting = `${unfilled} ${lowerNoun(words, { plural: unfilled !== 1 })} ${
    unfilled === 1 ? 'is' : 'are'
  } not filled in yet.`;
  if (request?.state === 'completed') {
    const credit = fillCredit(request);
    const changed = count(request.counts?.changed);
    const failed = count(request.counts?.failed) + changed;
    const lines = [`${fillResult(request, words)}${credit ? ` · ${credit}` : ''}.`];
    if (unfilled && unfilled !== failed) lines.push(waiting);
    return {
      status: 'completed',
      text: lines.join(' '),
      action: completedAction(unfilled, failed, changed)
    };
  }
  if (!unfilled) return null;
  // The owner has acted on what a request needed, or it stopped: try again.
  const ended = request ? endedText(request, { who, words }) : '';
  if (ended) return { status: 'stopped', text: ended, action: FILL };
  return {
    status: 'waiting',
    text: waiting,
    action: request ? FILL : { id: 'fill', label: 'Learn them' }
  };
}
