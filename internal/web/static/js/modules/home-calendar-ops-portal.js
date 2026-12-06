// home-calendar-ops-portal.js — the Home Calendar Ops portal (PRD FR50/FR51,
// task 7.3). A second, independent Home orientation region: a single bounded
// read of today's calendar via the shared Calendar Ops workspace resolver
// (FR49), independent of Daily Brief in its lifecycle: the portal loads and
// fails on its own. (Daily Brief generation itself now performs one bounded,
// timed read of today's meetings through the same resolver — Issue #533
// reversed FR54's "never a live Calendar Ops call" — but this region neither
// waits for nor reuses it.) Purely additive: no-op on pages without
// #homeCalendarOpsPortal. A fetch failure hides the section rather than
// surfacing a broken widget (FR51) -- this portal degrading must never block
// Home rendering.
//
// Pure rendering/decision helpers are exported (loaded as type="module",
// mirroring home-daily-brief.js) so home-calendar-ops-portal.test.js can
// exercise them under plain Node with no DOM/network.

import { loadOnboardingStatus, onboardingGateDecision } from './onboarding-gate.js';
import { CALENDAR_STATION, MAC_PROBLEM_WORDS, macProblem } from './calendar-station.js';
import { isStationLink } from './workspace-station-link.js';

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SETUP_STATE_LABEL = {
  connector_missing: 'Calendar Ops needs a connector.',
  auth_required: 'Calendar Ops needs to be reconnected.',
  mapping_required: 'Calendar Ops setup is unfinished.',
  validation_failed: 'Calendar Ops setup needs attention.',
  degraded: 'Calendar Ops connector is temporarily unavailable.'
};

export function setupStateLabel(state) {
  return SETUP_STATE_LABEL[state] || 'Calendar Ops needs attention.';
}

// computePortalView turns the raw /api/calendar-ops/home-portal-summary
// payload into a small, render-ready view model. Kept separate from
// renderBodyHTML so tests can assert on the decision independent of markup.
export function computePortalView(payload) {
  // The HQ's Calendar station, where the calendars on this Mac are connected
  // and read; only an address of exactly that shape is followed.
  const stationUrl =
    payload && isStationLink(payload.station_url, CALENDAR_STATION) ? payload.station_url : '';
  if (payload && payload.source === 'mac') {
    const state = String(payload.state || '');
    if (state !== 'ready') {
      return {
        kind: 'mac_problem',
        problem: macProblem({ source: 'mac', state }) || 'unavailable',
        stationUrl
      };
    }
    return {
      kind: 'ready',
      mac: true,
      stationUrl,
      nextMeeting: payload.next_meeting || null,
      eventCount: Number(payload.event_count || 0),
      conflictCount: Number(payload.conflict_count || 0),
      dataGap: !!payload.data_gap
    };
  }
  if (!payload || !payload.has_workspace) {
    // Nothing connected where the calendars on this Mac can be connected:
    // the door is the station (FR48). With no Personal HQ yet there is no
    // station, and the door leads where it always did.
    if (payload && payload.mac_offered && stationUrl) {
      const problem = macProblem({
        source: '',
        macOffered: true,
        macAccess: String(payload.mac_access || '')
      });
      return problem
        ? { kind: 'mac_problem', problem, stationUrl }
        : { kind: 'mac_connect', stationUrl };
    }
    return { kind: 'no_workspace' };
  }
  const state = String(payload.state || '');
  const workspaceId = String(payload.workspace_id || '');
  const workspaceSlug = String(payload.workspace_slug || '');
  if (state !== 'ready') {
    return { kind: 'needs_setup', state, workspaceId, workspaceSlug };
  }
  return {
    kind: 'ready',
    workspaceId,
    workspaceSlug,
    nextMeeting: payload.next_meeting || null,
    eventCount: Number(payload.event_count || 0),
    conflictCount: Number(payload.conflict_count || 0),
    dataGap: !!payload.data_gap
  };
}

export function nextMeetingTimeLabel(evt) {
  const start = Date.parse(String((evt && evt.start_time) || ''));
  if (!Number.isFinite(start)) return '';
  try {
    return new Date(start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  } catch (_) {
    return '';
  }
}

export function renderBodyHTML(view) {
  if (!view) return '';
  if (view.kind === 'mac_connect') {
    return (
      '<div class="home-daily-brief-placeholder">See what’s coming up.</div>' +
      '<button type="button" class="modern-btn modern-btn-primary modern-btn-sm" data-role="station">Connect calendar</button>'
    );
  }
  if (view.kind === 'mac_problem') {
    const words = MAC_PROBLEM_WORDS[view.problem] || MAC_PROBLEM_WORDS.unavailable;
    return (
      '<div class="home-daily-brief-placeholder">' +
      escapeHtml(words.short) +
      '.</div>' +
      (view.stationUrl
        ? '<button type="button" class="modern-btn modern-btn-primary modern-btn-sm" data-role="station">Open Calendar</button>'
        : '')
    );
  }
  if (view.kind === 'no_workspace') {
    return (
      '<div class="home-daily-brief-placeholder">Connect a calendar to see your day at a glance.</div>' +
      '<button type="button" class="modern-btn modern-btn-primary modern-btn-sm" data-role="setup">Set up Calendar Ops</button>'
    );
  }
  if (view.kind === 'needs_setup') {
    return (
      '<div class="home-daily-brief-placeholder">' +
      escapeHtml(setupStateLabel(view.state)) +
      '</div><button type="button" class="modern-btn modern-btn-primary modern-btn-sm" data-role="finish-setup">Finish setup</button>'
    );
  }
  const meeting = view.nextMeeting;
  const meetingHTML =
    meeting && meeting.title
      ? '<div class="home-calendar-ops-next"><strong>' +
        escapeHtml(meeting.title) +
        '</strong>' +
        (nextMeetingTimeLabel(meeting)
          ? '<span>' + escapeHtml(nextMeetingTimeLabel(meeting)) + '</span>'
          : '') +
        '</div>'
      : '<div class="home-calendar-ops-next"><strong>No more meetings today</strong></div>';
  const statsHTML =
    '<div class="home-calendar-ops-stats"><span>' +
    view.eventCount +
    (view.eventCount === 1 ? ' event today' : ' events today') +
    '</span>' +
    (view.conflictCount
      ? '<span class="is-attention">' +
        view.conflictCount +
        (view.conflictCount === 1 ? ' conflict' : ' conflicts') +
        '</span>'
      : '') +
    '</div>';
  const gapHTML = view.dataGap
    ? '<div class="home-daily-brief-banner is-degraded" role="status">Some calendars could not be read.</div>'
    : '';
  return meetingHTML + statsHTML + gapHTML;
}

// ---- DOM wiring (no-op without #homeCalendarOpsPortal; genuinely no-op
// under plain Node, where window/document don't exist at all) ----
(function () {
  if (typeof document === 'undefined') return;
  const section = document.getElementById('homeCalendarOpsPortal');
  if (!section) return;

  const bodyEl = document.getElementById('homeCalendarOpsPortalBody');
  const openLink = document.getElementById('homeCalendarOpsPortalOpen');

  async function fetchJSON(url) {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`${url} -> ${res.status}`);
    return res.json();
  }

  function render(payload) {
    const view = computePortalView(payload);
    section.dataset.state = view.kind;
    section.dataset.workspaceId = view.workspaceId || '';
    section.dataset.workspaceSlug = view.workspaceSlug || '';
    section.dataset.stationUrl = view.stationUrl || '';
    if (openLink) {
      if (view.kind === 'ready' && view.mac && view.stationUrl) {
        // A Mac connection has no Calendar Ops console: Open goes to the
        // station.
        openLink.href = view.stationUrl;
        openLink.textContent = 'Open Calendar';
        openLink.hidden = false;
      } else if (view.kind === 'ready' && !view.mac && view.workspaceSlug) {
        openLink.href = `/workspaces/${encodeURIComponent(view.workspaceSlug)}?panel=calendar`;
        openLink.textContent = 'Open Calendar Ops';
        openLink.hidden = false;
      } else {
        openLink.hidden = true;
      }
    }
    if (bodyEl) bodyEl.innerHTML = renderBodyHTML(view);
  }

  function wireActions() {
    if (!bodyEl) return;
    bodyEl.addEventListener('click', event => {
      const btn = event.target.closest('[data-role]');
      if (!btn) return;
      const role = btn.getAttribute('data-role');
      if (role === 'station') {
        const stationUrl = section.dataset.stationUrl || '';
        if (isStationLink(stationUrl, CALENDAR_STATION)) window.location.href = stationUrl;
        return;
      }
      if (role === 'setup') {
        window.location.href = '/workspaces?create=1&blueprint=calendar-ops';
        return;
      }
      if (role === 'finish-setup') {
        const workspaceSlug = section.dataset.workspaceSlug || '';
        window.location.href = workspaceSlug
          ? `/workspaces/${encodeURIComponent(workspaceSlug)}?panel=calendar`
          : '/workspaces';
      }
    });
  }

  async function bootstrap() {
    const onboardingStatus = await loadOnboardingStatus();
    if (!onboardingGateDecision(onboardingStatus).allowWorkspaceHydration) return;

    let payload;
    try {
      payload = await fetchJSON('/api/calendar-ops/home-portal-summary');
    } catch (_) {
      // FR51: a broken/unreachable portal must never surface as broken UI --
      // it simply stays hidden, same as the rest of Home.
      section.hidden = true;
      return;
    }
    section.hidden = false;
    render(payload);
  }

  wireActions();
  bootstrap();
})();
