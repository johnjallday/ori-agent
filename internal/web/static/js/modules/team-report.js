// What your team found: the card under the assistant's message once the line of
// looks has ended. The server reads it from the places' own reports each time;
// this module draws it, and every word from a report is only ever text.
import { readEverydayReport } from './project-discovery.js';
import { portrait } from './everyday-team.js';
import { rowWords } from './everyday-looks.js';

const ENDPOINT = '/api/personal-assistant/everyday-folders';
export const TEAM_REPORT_ROUTE = '/?panel=team-report';
export const TEAM_REPORT_KIND = 'team_report';

const KINDS = { map: 'Changes the Map', job: 'First job', question: 'A question' };

function node(tag, text = '', className = '') {
  return Object.assign(document.createElement(tag), { textContent: text, className });
}

const placeName = row => (row.folder ? `${row.name} (${row.folder})` : row.name);
const placeAndManager = row => `${placeName(row)} (${row.manager})`;
const listed = names => [names.slice(0, -1).join(', '), names.at(-1)].filter(Boolean).join(' and ');

/** The Personal HQ whose report this page shows, or '' while there is none. */
export function reportHQ() {
  const pa = window.PersonalAssistantPanel?._state?.personalAssistant;
  return pa?.state === 'active' ? pa.hq_workspace_id || '' : '';
}

/** Sends one action about the report. Answers it, or null when there is none. */
export async function teamReport(action = 'report', extra = {}, fetchImpl = globalThis.fetch) {
  return requestReport(reportHQ(), action, extra, fetchImpl);
}

// The workspace knows its HQ before the assistant drawer finishes loading.
// A preview must never create the report, acknowledge it or press an offer.
export function previewTeamReport(hq, fetchImpl = globalThis.fetch) {
  return requestReport(hq, 'report', {}, fetchImpl);
}

async function requestReport(hq, action, extra, fetchImpl) {
  if (!hq) return null;
  const response = await fetchImpl(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hq, action, ...extra })
  });
  if (!response.ok) throw new Error('What your team found is unavailable');
  const answer = await response.json();
  // A press answers with a notice too; every other action is only the report.
  return action === 'report_press' ? answer : answer.report || null;
}

/** The places without a row, sorted into what the card says of them. */
export function otherPlaces(report) {
  const shown = new Set(
    [...(report.rows || []), ...(report.more || [])].map(row => row.workspace_id)
  );
  const places = report.places || [];
  const inState = (...states) => places.filter(row => states.includes(row.state));
  return {
    // Looked, and offered nothing to press.
    quiet: inState('done').filter(row => !shown.has(row.workspace_id)),
    unfinished: inState('failed', 'changed', 'no_model', 'model_changed'),
    waiting: inState('not_looked'),
    looking: inState('waiting', 'looking'),
    leftOut: inState('left_out')
  };
}

// What this window knows of a press the server's report does not say: which one
// is under way, and what the last one answered.
const pressing = new Set();
const notices = new Map();
const pressKey = row => `${row.workspace_id} ${row.kind || 'look'}`;

/** What a press will do, in the order the card lists it. */
export function pressWords(press) {
  return [
    { title: 'This press', items: press?.steps },
    { title: 'Installs', items: press?.installs },
    { title: 'Hires', items: press?.hires }
  ].filter(({ items }) => items?.length);
}

function pressButton(row, press, look) {
  const busy = pressing.has(pressKey(row));
  const button = node(
    'button',
    busy ? 'Working on it…' : press.label,
    `modern-btn modern-btn-${look} modern-btn-sm`
  );
  button.type = 'button';
  button.setAttribute('aria-label', `${button.textContent}: ${placeName(row)}`);
  // Not disabled: that would drop the keyboard's place on the card.
  if (busy) button.setAttribute('aria-disabled', 'true');
  button.addEventListener('click', () => void pressOffer(row, press));
  return button;
}

function noticeLine(row) {
  const line = node('p', notices.get(pressKey(row)) || '', 'team-report-notice');
  line.setAttribute('role', 'status');
  return line;
}

function planLines(press) {
  const made = [];
  for (const { title, items } of pressWords(press)) {
    const list = node('ul');
    list.append(...items.map(item => node('li', item)));
    made.push(node('small', title, 'team-report-plan'), list);
  }
  const notes = (press.notes || []).filter(Boolean);
  return [...made, ...notes.map(note => node('p', note, 'team-report-does'))];
}

function offerRow(row) {
  const made = node('article', '', 'team-report-row');
  made.dataset.workspaceId = row.workspace_id;
  made.dataset.kind = row.kind;
  const copy = node('div');
  copy.append(
    node('small', KINDS[row.kind] || '', 'team-report-kind'),
    node('strong', `${placeName(row)} · ${row.manager}`)
  );
  if (row.found) copy.append(node('p', row.found));
  copy.append(node('p', row.done || row.does, row.done ? 'team-report-done' : 'team-report-does'));
  if (row.planning) copy.append(node('p', 'Reading what this would do…', 'team-report-does'));
  if (row.why) copy.append(node('p', row.why, 'team-report-does'));
  if (row.press) copy.append(...planLines(row.press));
  const actions = node('div', '', 'team-report-actions');
  if (row.press) actions.append(pressButton(row, row.press, 'primary'));
  const words = row.open || 'Open report';
  const look = row.open ? 'primary' : 'secondary';
  const link = node('a', words, `modern-btn modern-btn-${look} modern-btn-sm`);
  link.setAttribute('aria-label', `${words}: ${placeName(row)}`);
  link.href = row.route;
  actions.append(link);
  copy.append(actions, noticeLine(row));
  made.append(portrait(row.manager, row.character), copy);
  return made;
}

function placeLine(row, press) {
  const line = node('li');
  line.dataset.workspaceId = row.workspace_id;
  const { text } = rowWords(row);
  line.append(node('strong', `${placeName(row)} · ${row.manager}`), ` ${text}`);
  if (press) line.append(' ', pressButton(row, press, 'secondary'));
  // Its report says the rest: what the look did find, and what it asks.
  if (row.state === 'failed') {
    const link = node('a', 'Open report', 'modern-btn modern-btn-secondary modern-btn-sm');
    link.setAttribute('aria-label', `Open report: ${placeName(row)}`);
    link.href = `/workspaces/${encodeURIComponent(row.workspace_id)}`;
    line.append(' ', link);
  }
  if (press || notices.has(pressKey(row))) line.append(noticeLine(row));
  return line;
}

function section(title, rows, draw) {
  if (!rows.length) return [];
  const list = node('ul');
  list.append(...rows.map(draw));
  return [node('h4', title), list];
}

/** Draws the report into card, keeping what was folded open and focused. */
export function drawTeamReport(card, report) {
  const open = card.querySelector('details')?.open === true;
  const focused = card.contains(document.activeElement)
    ? document.activeElement.closest('[data-workspace-id]')?.dataset
    : null;
  const onLink = document.activeElement?.tagName === 'A';
  const heading = node('h3', report.heading);
  heading.id = 'teamReportHeading';
  heading.tabIndex = -1;
  const parts = [node('small', 'From your assistant', 'team-report-from'), heading];
  if (report.running) parts.push(node('p', 'Your team is still looking around.'));
  if (report.note) parts.push(node('p', report.note, 'team-report-note'));
  parts.push(...report.rows.map(offerRow));
  if (report.more?.length) {
    const fold = node('details');
    fold.open = open;
    fold.append(node('summary', `${report.more.length} more from your team`));
    fold.append(...report.more.map(offerRow));
    parts.push(fold);
  }
  const { quiet, unfinished, waiting, looking, leftOut } = otherPlaces(report);
  parts.push(
    ...section('Didn’t finish', unfinished, row =>
      placeLine(row, report.looks?.[row.workspace_id])
    ),
    ...(report.running ? [] : section('Looking around', looking, row => placeLine(row))),
    ...section('Also looked', quiet, row => placeLine(row))
  );
  if (waiting.length && !report.running)
    parts.push(
      node(
        'p',
        `Not looked at: ${listed(waiting.map(placeAndManager))}. Look at the rest is in Quick setup.`
      )
    );
  if (leftOut.length) parts.push(node('p', `Left out: ${listed(leftOut.map(placeAndManager))}.`));
  parts.push(node('small', 'Nothing was changed by looking.', 'team-report-foot'));
  const had = card.contains(document.activeElement);
  card.replaceChildren(...parts);
  if (!had) return;
  const place = [...card.querySelectorAll('[data-workspace-id]')].find(
    row => row.dataset.workspaceId === focused?.workspaceId && row.dataset.kind === focused?.kind
  );
  const next =
    (onLink && place?.querySelector('a')) ||
    place?.querySelector('button') ||
    place?.querySelector('a');
  (next || heading).focus({ preventScroll: true });
}

let latest = null;
let later = 0;

const everyRow = report => [...(report?.rows || []), ...(report?.more || [])];

function redraw() {
  const card = document.getElementById('teamReportCard');
  if (card && latest) drawTeamReport(card, latest);
}

/** Runs one row's press, and says beside the row what came of it. */
export async function pressOffer(row, press) {
  const key = pressKey(row);
  if (pressing.has(key)) return;
  pressing.add(key);
  notices.delete(key);
  redraw();
  let report;
  try {
    const answer = await teamReport('report_press', {
      workspace: row.workspace_id,
      press: press.ref
    });
    if (answer?.notice) notices.set(key, answer.notice);
    report = answer?.report;
  } catch {
    notices.set(key, 'Ori couldn’t confirm that. Open its report to see how it stands.');
  }
  pressing.delete(key);
  reading++; // a read begun before the press must not draw over its answer
  if (report) latest = report;
  redraw();
  if (report) placeTeamReport(report);
  const detail = { workspaceID: row.workspace_id, reason: 'team-report' };
  window.dispatchEvent(new CustomEvent('ori:folder-agent-changed', { detail }));
  if (row.kind === 'map')
    window.dispatchEvent(new CustomEvent('ori:workspaces-changed', { detail }));
}

// A plan still to be read is read at once. A set-up or look under way is read
// again until it ends, while the card is on the page.
function readOn(report) {
  clearTimeout(later);
  const rows = everyRow(report);
  const planning = rows.some(row => row.planning);
  const busy = report.running || rows.some(row => row.busy) || otherPlaces(report).looking.length;
  if (!planning && !busy) return;
  later = setTimeout(
    () => {
      if (document.getElementById('teamReportCard')) void refreshTeamReport();
    },
    planning ? 0 : 2500
  );
}

/** The one card on this page, under the message it belongs to. */
export function placeTeamReport(report) {
  latest = report;
  const old = document.getElementById('teamReportCard');
  const row = report
    ? [...document.querySelectorAll('#homeAssistantConversation [data-message-id]')].find(
        item => item.dataset.messageId === report.message_id
      )
    : null;
  if (!row) {
    old?.remove();
    return null;
  }
  const card = old || node('section', '', 'team-report');
  card.id = 'teamReportCard';
  card.setAttribute('aria-labelledby', 'teamReportHeading');
  // A refresh that brings nothing new leaves the card, and its focus, alone.
  const { unread: _, ...shown } = report;
  const drawn = JSON.stringify(shown);
  if (card.dataset.drawn !== drawn) drawTeamReport(card, report);
  card.dataset.drawn = drawn;
  if (row.nextElementSibling !== card) row.after(card);
  document.dispatchEvent(new CustomEvent('personal-assistant:exposure'));
  readOn(report);
  return card;
}

let reading = 0;
export async function refreshTeamReport() {
  const mine = ++reading;
  const report = await teamReport().catch(() => undefined);
  if (mine !== reading || report === undefined || pressing.size) return null;
  return placeTeamReport(report);
}

/** Marks the message read once its card is in view. The panel says when it is. */
export function exposeTeamReport(viewport) {
  const card = document.getElementById('teamReportCard');
  if (!card || !latest?.unread) return;
  const bounds = card.getBoundingClientRect();
  if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) return;
  const hq = reportHQ();
  const visible = latest;
  visible.unread = false;
  void teamReport('report_seen', { message: visible.message_id })
    .then(() => {
      if (!hq || hq !== reportHQ()) return;
      readEverydayReport(hq, visible.places);
      window.dispatchEvent(new CustomEvent('ori:team-report-seen'));
    })
    .catch(() => {
      visible.unread = true;
    });
}

if (typeof document !== 'undefined') {
  const again = () => {
    if (document.getElementById('teamReportCard')) void refreshTeamReport();
  };
  window.addEventListener('focus', again);
  window.addEventListener('ori:folder-agent-changed', again);
  document.addEventListener('personal-assistant:conversation-loading', () => {
    // A conversation was opened: the card belongs under its message, or nowhere.
    if (
      window.PersonalAssistantConversation?.isLoading?.() !== true &&
      [...document.querySelectorAll('#homeAssistantConversation [data-message-id]')].some(row =>
        row.textContent.includes('Your team’s looks have ended.')
      )
    )
      void refreshTeamReport();
  });
}
