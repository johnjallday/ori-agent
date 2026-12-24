// What your team found: the card under the assistant's message once the line of
// looks has ended. The server reads it from the places' own reports each time;
// this module draws it, and every word from a report is only ever text.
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
  const hq = reportHQ();
  if (!hq) return null;
  const response = await fetchImpl(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hq, action, ...extra })
  });
  if (!response.ok) throw new Error('What your team found is unavailable');
  return (await response.json()).report || null;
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
    waiting: inState('waiting', 'looking', 'not_looked'),
    leftOut: inState('left_out')
  };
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
  const actions = node('div', '', 'team-report-actions');
  const link = node('a', 'Open report', 'modern-btn modern-btn-secondary modern-btn-sm');
  link.setAttribute('aria-label', `Open report: ${placeName(row)}`);
  link.href = row.route;
  actions.append(link);
  copy.append(actions);
  made.append(portrait(row.manager, row.character), copy);
  return made;
}

function placeLine(row) {
  const line = node('li');
  const { text } = rowWords(row);
  line.append(node('strong', `${placeName(row)} · ${row.manager}`), ` ${text}`);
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
  const { quiet, unfinished, waiting, leftOut } = otherPlaces(report);
  parts.push(
    ...section('Didn’t finish', unfinished, placeLine),
    ...section('Also looked', quiet, placeLine)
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
  const place = [...card.querySelectorAll('.team-report-row')].find(
    row => row.dataset.workspaceId === focused?.workspaceId && row.dataset.kind === focused?.kind
  );
  (place?.querySelector('a, button') || heading).focus({ preventScroll: true });
}

let latest = null;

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
  return card;
}

let reading = 0;
export async function refreshTeamReport() {
  const mine = ++reading;
  const report = await teamReport().catch(() => undefined);
  if (mine !== reading || report === undefined) return null;
  return placeTeamReport(report);
}

/** Marks the message read once its card is in view. The panel says when it is. */
export function exposeTeamReport(viewport) {
  const card = document.getElementById('teamReportCard');
  if (!card || !latest?.unread) return;
  const bounds = card.getBoundingClientRect();
  if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) return;
  latest.unread = false;
  void teamReport('report_seen', { message: latest.message_id })
    .then(() => window.dispatchEvent(new CustomEvent('ori:team-report-seen')))
    .catch(() => {
      if (latest) latest.unread = true;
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
