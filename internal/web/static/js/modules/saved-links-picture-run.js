// Pictures for the saves on screen, asked for with one press on the board. This
// page drives it: one save at a time through the same route as Fill in details,
// each once. Nothing goes on after Stop or after the board is left, and nothing
// found is kept until the person says so.

import { linkPath } from './saved-links-details.js';
import {
  hasPicture,
  keepFailure,
  keepPicture,
  pictureData,
  pictureIn,
  pictureNode,
  showAgain
} from './saved-links-pictures.js';
import { button, el, say, statusLine, steadyButton } from './saved-links-parts.js';

const NAMED = 8; // sites named in one line, before the rest go under a press

const saves = n => (n === 1 ? '1 save' : `${n} saves`);
const pictures = n => (n === 1 ? '1 picture' : `${n} pictures`);

/** Which of the saves on screen would be read, and why the others would not. */
export function planRun(items, { inUse = () => false } = {}) {
  const plan = { items: [], pictured: 0, unreadable: 0, inUse: 0 };
  for (const item of items) {
    if (hasPicture(item)) plan.pictured++;
    else if (!item.readable) plan.unreadable++;
    else if (inUse(item)) plan.inUse++;
    else plan.items.push(item);
  }
  plan.sites = [...new Set(plan.items.map(item => item.host))];
  return plan;
}

/** What the press would do, said before anything is requested. */
export function planText({ items, pictured, unreadable, inUse }) {
  const left = [
    pictured && `${saves(pictured)} already ${pictured === 1 ? 'has' : 'have'} a picture.`,
    unreadable && `Ori won’t read the address of ${saves(unreadable)}.`,
    inUse && `${saves(inUse)} you have open ${inUse === 1 ? 'is' : 'are'} left out.`
  ].filter(Boolean);
  if (!items.length) {
    const all = pictured && !unreadable && !inUse;
    if (all) return 'Every save on screen has a picture already. Nothing was requested.';
    return `There is nothing on screen to read. ${left.join(' ')} Nothing was requested.`;
  }
  return [
    `Ori will read ${saves(items.length)}, one at a time, each once.`,
    'A picture may come from another address that a page names. Nothing is kept until you say so.',
    ...left
  ].join(' ');
}

const REASONS = {
  none: n => `${n} named no picture`,
  no_title: n => `${n} named no picture`,
  blocked: n => `${n} led to an address Ori won’t contact`,
  too_large: n => `${n} had one that is too large`,
  unusable: n => `${n} had one Ori can’t use`,
  timeout: n => `${n} took too long`,
  refused: n => `${n} didn’t give Ori the page or its picture`,
  unreachable: n => `${n} couldn’t be reached`,
  sign_in: n => `${n} wanted a sign-in first`,
  too_far: n => `${n} passed the link on too many times`,
  same: n => `${n} had its picture already`,
  not_found: n => `${n} ${n === 1 ? 'is' : 'are'} no longer in Saved`,
  changed: n => `${n} changed meanwhile`,
  unfinished: n => `${n} couldn’t be finished`
};

/** Why a read gave no picture, as one of the reasons above. */
export function reasonOf(reply) {
  if (!reply.ok) return reply.code === 'not_found' ? 'not_found' : 'unfinished';
  if (reply.picture?.same) return 'same';
  const reason = reply.picture ? reply.picture.problem : reply.problem;
  return REASONS[reason] ? reason : 'unfinished';
}

/** One line for the whole run: how many gave a picture, and why the rest did not. */
export function runText({ total, found, reasons, stopped }) {
  const missed = [...reasons.values()].reduce((sum, n) => sum + n, 0);
  const read = found + missed;
  const start = stopped ? `Stopped after ${read} of ${saves(total)}. ` : '';
  const gave = read
    ? `${found === 0 ? 'None' : found} of ${saves(read)} gave a picture.`
    : 'Nothing was found.';
  const why = [...reasons].map(([reason, n]) => REASONS[reason](n)).join(', ');
  return start + gave + (why ? ` ${why}.` : '');
}

/**
 * The bar above the board. `drawn` gives the saves on screen, `row` the row of
 * one, `current` a save as it is loaded now, and `redraw` puts a tile's cover
 * and its own line in place again.
 */
export function createPictureRun(node, { reader, drawn, row, current, inUse, put, redraw }) {
  const found = new Map(); // by save: { item, data, host, keep }
  let going = null; // the run under way: { control, reading, claimed }
  let stage = 'idle'; // idle, asking, reading, keeping or done
  let keep = null;
  let hidden = null;
  let asked = '';
  let visit = 0; // goes up when the board is left
  const onScreen = () =>
    drawn()
      .map(item => `${item.id} ${item.picture}`)
      .join();

  const about = el('span', 'saved-links-hint');
  const message = statusLine();
  message.tabIndex = -1;
  const body = el('div', 'saved-links-run-body');
  const actions = el('div', 'saved-links-actions');
  node.replaceChildren(message, body, actions);

  const find = steadyButton('Find pictures', ask, 'secondary');
  about.textContent = 'For the saves on screen. Says which sites first.';

  /** Draws one stage. Focus stays in the bar when the press that led here did. */
  function draw(name, text, controls, extra = [], focus = message) {
    const held = node.contains(document.activeElement);
    stage = name;
    keep = null;
    hidden = null;
    node.toggleAttribute('data-active', name !== 'idle');
    say(message, text);
    body.replaceChildren(...extra);
    actions.replaceChildren(...controls);
    if (held) focus.focus({ preventScroll: true });
  }

  const idle = (text = '') => draw('idle', text, [find, about], [], find);

  // ---- asking first ----

  function sitesNode(sites) {
    const line = names => el('p', 'saved-links-hint', names.join(', '));
    if (sites.length <= NAMED + 1) return [line(sites)];
    const more = el('details', 'saved-links-hint');
    const rest = sites.slice(NAMED);
    more.append(el('summary', '', `and ${rest.length} more sites`), line(rest));
    return [line(sites.slice(0, NAMED)), more];
  }

  function ask() {
    const plan = planRun(drawn(), { inUse });
    asked = onScreen();
    if (!plan.items.length) {
      idle(planText(plan));
      return;
    }
    draw(
      'asking',
      planText(plan),
      [
        steadyButton(`Read ${saves(plan.items.length)}`, () => void run(plan.items), 'primary'),
        button('Cancel', () => idle())
      ],
      sitesNode(plan.sites)
    );
  }

  // ---- reading ----

  async function run(items) {
    const mine = (going = { control: new AbortController(), reading: '', claimed: new Set() });
    const reasons = new Map();
    let gave = 0;
    const stop = steadyButton('Stop', () => mine.control.abort(), 'secondary');
    draw('reading', '', [stop], [], stop);
    for (const [at, { id }] of items.entries()) {
      const miss = reason => reasons.set(reason, (reasons.get(reason) || 0) + 1);
      const item = current(id);
      if (!item) {
        miss('not_found');
        continue;
      }
      if (hasPicture(item) || mine.claimed.has(id) || inUse(item)) {
        miss('changed');
        continue;
      }
      say(message, `Reading ${at + 1} of ${items.length}: ${item.host}…`);
      mine.reading = id;
      const reply = await reader.read(linkPath(item, '/details'), { picture: true }, mine.control);
      mine.reading = '';
      if (going !== mine) return; // the board was left
      if (!reply) break;
      const { data, host } = pictureIn(reply);
      // It may have been removed, or given a picture, while its site answered.
      const now = current(id);
      if (!data) {
        miss(reasonOf(reply));
        // Only its image had failed to load here. It is shown again.
        if (reasonOf(reply) === 'same' && now && showAgain(now)) redraw(id);
      } else if (!now) miss('not_found');
      else if (now.picture !== item.picture) miss('changed');
      else {
        gave++;
        found.set(id, { item, data, host, keep: true });
        redraw(id);
      }
    }
    going = null;
    const stopped = mine.control.signal.aborted;
    offer(runText({ total: items.length, found: gave, reasons, stopped }));
  }

  // ---- keeping ----

  // Only what is in sight, and was not left out, is kept by the press.
  const inSight = () => {
    const ids = new Set(drawn().map(item => item.id));
    return [...found].filter(([id]) => ids.has(id) && row(id)?.cover?.isConnected);
  };
  const chosen = () => inSight().filter(([, entry]) => entry.keep);

  // Removed, or given a picture some other way: there is nothing left to keep.
  function prune() {
    for (const [id, { item }] of found) {
      if (current(id)?.picture !== item.picture) found.delete(id);
    }
  }

  function offer(text) {
    prune();
    if (!found.size) {
      idle(text);
      return;
    }
    const press = steadyButton('', keepAll, 'primary');
    const line = el('p', 'saved-links-hint');
    draw('done', text, [press, button('Keep none', () => leave())], [line]);
    keep = press;
    hidden = line;
    count();
  }

  function count() {
    if (!keep) return;
    prune();
    if (!found.size) {
      idle(message.textContent);
      return;
    }
    const n = chosen().length;
    const away = found.size - inSight().length;
    keep.textContent = `Keep ${pictures(n)}`;
    keep.disabled = n === 0;
    hidden.textContent = away
      ? `${pictures(away)} found for saves that aren’t on screen now. Only what you see is kept.`
      : '';
  }

  // Once pressed it goes through, also when the board is left meanwhile. Then the
  // bar is no longer its own, and may be showing another run.
  async function keepAll() {
    const list = chosen();
    const mine = visit;
    let kept = 0;
    let missed = 0;
    let problem = '';
    draw('keeping', `Keeping ${pictures(list.length)}…`, []);
    for (const [id, { item, data }] of list) {
      const reply = await keepPicture(item, data);
      if (visit !== mine) {
        if (reply.item) put(reply);
        continue;
      }
      if (reply.ok || ['changed', 'not_found', 'invalid'].includes(reply.code)) found.delete(id);
      if (reply.ok) kept++;
      else if (found.has(id)) problem = keepFailure(reply.code);
      else missed++;
      if (reply.item) put(reply);
      redraw(id);
    }
    if (visit !== mine) return;
    const text = [
      `${pictures(kept)} kept.`,
      missed &&
        `${saves(missed)} changed or went in another window, and ${missed === 1 ? 'was' : 'were'} left as ${missed === 1 ? 'it is' : 'they are'}.`,
      problem
    ];
    // What was left out goes with this press, and what failed can be tried again.
    if (!problem) drop();
    offer(text.filter(Boolean).join(' '));
    if (problem) message.dataset.kind = 'error';
  }

  function drop() {
    const ids = [...found.keys()];
    found.clear();
    ids.forEach(redraw);
  }

  function leave() {
    visit++;
    going?.control.abort();
    going = null;
    drop();
    if (stage !== 'idle' || message.textContent) idle();
  }

  idle();
  return {
    /** Ends a run and forgets what it found. */
    leave,
    /** Ends a run and keeps offering what it found. */
    stop() {
      going?.control.abort();
    },
    /** The board was drawn again: other saves may be on screen. */
    drew() {
      // The number and the sites that were said are of other saves now.
      if (stage === 'asking' && asked !== onScreen()) idle();
      count();
    },
    /** A single Fill in details takes a save. False while the run is reading it. */
    claim(id) {
      if (going?.reading === id) return false;
      going?.claimed.add(id);
      return true;
    },
    /** A found picture for a tile, with its own way out, or null. */
    foundFor(item) {
      const entry = found.get(item.id);
      if (!entry) return null;
      if (entry.item.picture !== item.picture) {
        found.delete(item.id); // another one was kept meanwhile
        return null;
      }
      const cover = el('div', 'saved-links-cover');
      cover.dataset.picture = '';
      cover.append(pictureNode(pictureData(entry.data)));
      const line = el('label', 'saved-links-check saved-links-found');
      const input = el('input');
      input.type = 'checkbox';
      input.checked = entry.keep;
      input.addEventListener('change', () => {
        entry.keep = input.checked;
        count();
      });
      const text = el('span', '', `Keep this picture from ${entry.host}`);
      text.append(' ', el('span', 'saved-links-hint', 'Not kept yet'));
      line.append(input, text);
      return { cover, line };
    }
  };
}
