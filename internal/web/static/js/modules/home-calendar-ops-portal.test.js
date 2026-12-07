import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  setupStateLabel,
  computePortalView,
  nextMeetingTimeLabel,
  renderBodyHTML
} from './home-calendar-ops-portal.js';

test('computePortalView reports no_workspace when has_workspace is false', () => {
  assert.deepEqual(computePortalView({ has_workspace: false }), { kind: 'no_workspace' });
  assert.deepEqual(computePortalView(null), { kind: 'no_workspace' });
});

// The calendars on this Mac (FR37-FR39, FR48): Home's door opens the HQ's
// Calendar station, a Mac connection shows its meetings with no console link,
// and each state reads as it does on the station.
test('computePortalView sends every Mac door to the Calendar station', () => {
  const station = '/workspaces/my-hq?station=calendar-ops';
  assert.deepEqual(
    computePortalView({
      has_workspace: false,
      mac_offered: true,
      mac_access: 'not_asked',
      station_url: station
    }),
    { kind: 'mac_connect', stationUrl: station }
  );
  assert.deepEqual(
    computePortalView({
      has_workspace: false,
      mac_offered: true,
      mac_access: 'denied',
      station_url: station
    }),
    { kind: 'mac_problem', problem: 'denied', stationUrl: station }
  );
  // No Personal HQ yet: no station, so the door leads where it always did.
  assert.deepEqual(computePortalView({ has_workspace: false, mac_offered: true }), {
    kind: 'no_workspace'
  });
  // An address of any other shape is never followed.
  assert.deepEqual(
    computePortalView({ has_workspace: false, mac_offered: true, station_url: '//evil.example' }),
    { kind: 'no_workspace' }
  );

  const ready = computePortalView({
    source: 'mac',
    state: 'ready',
    station_url: station,
    event_count: 3,
    conflict_count: 1,
    next_meeting: { title: 'Standup' }
  });
  assert.equal(ready.kind, 'ready');
  assert.equal(ready.mac, true);
  assert.equal(ready.stationUrl, station);
  assert.equal(ready.workspaceSlug, undefined, 'no Calendar Ops console');

  const off = computePortalView({ source: 'mac', state: 'access_denied', station_url: station });
  assert.deepEqual(off, { kind: 'mac_problem', problem: 'denied', stationUrl: station });
  const html = renderBodyHTML(off);
  assert.match(html, /Calendar access is off for Ori\./);
  assert.match(html, /data-role="station">Open Calendar</);
  assert.doesNotMatch(html, /Calendar Ops/);
  assert.match(
    renderBodyHTML({ kind: 'mac_connect', stationUrl: station }),
    /data-role="station">Connect calendar</
  );
});

test('computePortalView reports needs_setup for any non-ready state', () => {
  const view = computePortalView({
    has_workspace: true,
    workspace_id: 'workspace-uuid',
    workspace_slug: 'marketing-site',
    state: 'auth_required'
  });
  assert.deepEqual(view, {
    kind: 'needs_setup',
    state: 'auth_required',
    workspaceId: 'workspace-uuid',
    workspaceSlug: 'marketing-site'
  });
});

test('computePortalView reports ready with events/conflicts/next meeting/data gap', () => {
  const view = computePortalView({
    has_workspace: true,
    workspace_id: 'workspace-uuid',
    workspace_slug: 'marketing-site',
    state: 'ready',
    next_meeting: { id: 'evt-1', title: 'Sync' },
    event_count: 3,
    conflict_count: 1,
    data_gap: true
  });
  assert.equal(view.kind, 'ready');
  assert.equal(view.workspaceId, 'workspace-uuid');
  assert.equal(view.workspaceSlug, 'marketing-site');
  assert.equal(view.eventCount, 3);
  assert.equal(view.conflictCount, 1);
  assert.equal(view.dataGap, true);
  assert.deepEqual(view.nextMeeting, { id: 'evt-1', title: 'Sync' });
});

test('setupStateLabel has a friendly label for every known setup state and a safe default', () => {
  assert.equal(setupStateLabel('connector_missing'), 'Calendar Ops needs a connector.');
  assert.equal(setupStateLabel('auth_required'), 'Calendar Ops needs to be reconnected.');
  assert.equal(setupStateLabel('unknown_future_state'), 'Calendar Ops needs attention.');
});

test('nextMeetingTimeLabel formats a valid start_time and degrades to empty for garbage', () => {
  assert.equal(nextMeetingTimeLabel({ start_time: 'not-a-date' }), '');
  assert.equal(nextMeetingTimeLabel(null), '');
  assert.equal(nextMeetingTimeLabel({}), '');
  // A valid ISO timestamp formats to a non-empty, locale time string.
  const label = nextMeetingTimeLabel({ start_time: '2026-07-20T14:30:00Z' });
  assert.ok(label.length > 0, `expected a formatted time label, got ${JSON.stringify(label)}`);
});

test('renderBodyHTML for no_workspace offers a setup CTA', () => {
  const html = renderBodyHTML({ kind: 'no_workspace' });
  assert.match(html, /data-role="setup"/);
  assert.match(html, /Set up Calendar Ops/);
});

test('renderBodyHTML for needs_setup shows the state label and a finish-setup CTA', () => {
  const html = renderBodyHTML({ kind: 'needs_setup', state: 'mapping_required' });
  assert.match(html, /Calendar Ops setup is unfinished\./);
  assert.match(html, /data-role="finish-setup"/);
});

test('renderBodyHTML for ready with no next meeting says so plainly', () => {
  const html = renderBodyHTML({
    kind: 'ready',
    eventCount: 0,
    conflictCount: 0,
    nextMeeting: null
  });
  assert.match(html, /No more meetings today/);
  assert.match(html, /0 events today/);
  assert.doesNotMatch(html, /conflict/);
});

test('renderBodyHTML for ready with a next meeting and conflicts renders both, HTML-escaped', () => {
  const html = renderBodyHTML({
    kind: 'ready',
    eventCount: 1,
    conflictCount: 2,
    nextMeeting: { title: '<script>alert(1)</script>', start_time: '2026-07-20T14:30:00Z' },
    dataGap: false
  });
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /1 event today/);
  assert.match(html, /2 conflicts/);
});

test('renderBodyHTML for ready with a data gap includes a partial-data banner', () => {
  const html = renderBodyHTML({
    kind: 'ready',
    eventCount: 1,
    conflictCount: 0,
    nextMeeting: null,
    dataGap: true
  });
  assert.match(html, /Some calendars could not be read\./);
});

test('escapeHtml neutralizes every HTML-significant character', () => {
  assert.equal(
    escapeHtml(`<a href="x">'&'</a>`),
    '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;'
  );
  assert.equal(escapeHtml(null), '');
});
