import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CALENDAR_CREATOR_URL,
  CALENDAR_PRIVACY_SENTENCE,
  calendarStationLink,
  calendarStationTitle,
  groupCalendars,
  isMacStation,
  macCalendarCardHTML,
  macConnectHTML,
  macConnectedHTML,
  macStationTile,
  macWaitingHTML,
  tickedIDs
} from './calendar-station.js';
import { stationStateWord } from './hq-stations-grid.js';
import { HQ_LABELS } from './hq-labels.js';

const calendars = [
  {
    id: 'bdays',
    name: 'Birthdays',
    account_name: 'iCloud',
    color: '#8E8E93',
    birthdays: true,
    ticked: false
  },
  { id: 'home', name: 'Home', account_name: 'iCloud', color: '#3478F6', ticked: true },
  {
    id: 'holidays',
    name: 'Holidays',
    account_name: 'iCloud',
    color: '#FF2D55',
    subscribed: true,
    ticked: false
  },
  { id: 'untitled', name: '', account_name: 'Work', color: '#A2845E', ticked: true },
  {
    id: 'meetings',
    name: 'Meetings',
    account_name: 'Work',
    color: 'red;background:url(x)',
    ticked: true
  }
];

test('the Mac path is a Mac connection, or nothing connected where it can work', () => {
  assert.equal(isMacStation({ source: 'mac' }), true);
  assert.equal(isMacStation({ source: '', macOffered: true }), true);
  assert.equal(isMacStation({ source: '', macOffered: false }), false);
  assert.equal(isMacStation({ source: 'calendar_ops', macOffered: true }), false);
  assert.equal(calendarStationTitle({ source: 'mac' }), 'Calendar');
  assert.equal(calendarStationTitle({ source: 'calendar_ops' }), 'Calendar Ops');
  assert.equal(calendarStationTitle({}), 'Calendar Ops');
  assert.equal(calendarStationLink('my-hq'), '/workspaces/my-hq?station=calendar-ops');
  assert.equal(calendarStationLink('../x'), '');
  assert.equal(CALENDAR_CREATOR_URL, '/?create=1&blueprint=calendar-ops');
});

test('the card is one list under account headings, each calendar with its colour and tick', () => {
  const groups = groupCalendars(calendars);
  assert.deepEqual(
    groups.map(g => [g.account, g.calendars.map(c => c.id)]),
    [
      ['iCloud', ['bdays', 'home', 'holidays']],
      ['Work', ['untitled', 'meetings']]
    ]
  );

  const ticked = new Set(calendars.filter(c => c.ticked).map(c => c.id));
  const html = macCalendarCardHTML({ calendars, ticked });
  assert.match(html, /Ori found these calendars on this Mac\./);
  assert.equal(
    (html.match(/class="ws-cmd-calendar-list"/g) || []).length,
    1,
    'one list, not a card per account'
  );
  assert.equal((html.match(/<h4>/g) || []).length, 2);
  assert.match(html, /data-cmd-id="home" checked/);
  assert.doesNotMatch(html, /data-cmd-id="bdays" checked/);
  assert.doesNotMatch(html, /data-cmd-id="holidays" checked/);
  assert.match(html, /Untitled calendar/);
  assert.match(html, /--calendar-color:#3478F6/);
  assert.doesNotMatch(html, /url\(x\)/, 'a colour that is not #RRGGBB never reaches the style');
  assert.ok(html.includes(CALENDAR_PRIVACY_SENTENCE.replace('’', '’')));
  assert.match(html, /data-cmd-modal-action="calendar-use-these">Use these</);
  assert.doesNotMatch(html, /Calendar Ops/);
  assert.match(html, /ws-cmd-calendar-hint is-hidden" data-calendar-hint aria-hidden="true"/);
});

test('at least one calendar stays ticked', () => {
  const html = macCalendarCardHTML({ calendars, ticked: new Set() });
  assert.match(html, /data-cmd-modal-action="calendar-use-these" disabled/);
  assert.match(html, /"ws-cmd-calendar-hint" data-calendar-hint>Tick at least one calendar\./);
  assert.deepEqual(tickedIDs(calendars, new Set(['meetings', 'home', 'gone'])), [
    'home',
    'meetings'
  ]);
});

test('a very long or hostile calendar name is escaped, never markup', () => {
  const html = macCalendarCardHTML({
    calendars: [
      {
        id: 'x"><img src=y>',
        name: '<script>alert(1)</script>' + 'A'.repeat(300),
        account_name: '<b>me</b>'
      }
    ],
    ticked: new Set(['x"><img src=y>'])
  });
  assert.doesNotMatch(html, /<script>|<img|<b>me/);
  assert.match(html, /&lt;script&gt;/);
});

test('the card reopened from Calendars says so and can be cancelled; saving disables Use these', () => {
  const html = macCalendarCardHTML({
    calendars,
    ticked: new Set(['home']),
    mode: 'change',
    saving: true,
    error: 'Ori could not save.'
  });
  assert.match(html, /Choose the calendars Ori reads\./);
  assert.match(html, /calendar-card-cancel/);
  assert.match(html, /disabled>Saving…</);
  assert.match(html, /role="alert">Ori could not save\./);
});

test('the not-connected, waiting and connected stations say what the PRD says', () => {
  const connect = macConnectHTML();
  assert.match(connect, /See what’s coming up\./);
  assert.match(connect, /calendar-connect">Connect calendar</);
  assert.match(connect, /calendar-other-service">Use another calendar service</);
  assert.doesNotMatch(connect, /Finish Calendar Ops setup/);
  assert.match(
    macConnectHTML({ unfinished: true }),
    /calendar-ops-open">Finish Calendar Ops setup</
  );
  assert.match(
    macConnectHTML({ disconnected: true }),
    /Privacy &amp; Security › Calendars; only you can switch that off/
  );

  assert.match(macWaitingHTML(), /Waiting for your answer in the macOS dialog\./);

  const connected = macConnectedHTML({
    nextMeeting: { title: 'Standup' },
    timeLabel: '9:00 AM',
    eventCount: 1,
    conflictCount: 2
  });
  assert.match(connected, /Standup/);
  assert.match(connected, /1 event today/);
  assert.match(connected, /2 conflicts/);
  assert.match(connected, /calendar-choose">Calendars</);
  assert.match(connected, /calendar-disconnect">Disconnect</);
  assert.doesNotMatch(connected, /Calendar Ops/);
  assert.match(macConnectedHTML({}), /No more meetings today/);
});

test('the tile follows the flow', () => {
  assert.equal(macStationTile({ source: '', macOffered: true }).value, 'Connect calendar');
  assert.equal(
    stationStateWord(macStationTile({ source: '', macOffered: true })),
    HQ_LABELS.notSetUp,
    'nothing connected stays "Not set up" on the stations grid, as before'
  );
  assert.equal(
    macStationTile({ source: '', macOffered: true, macFlow: { step: 'asking' } }).value,
    'Waiting for macOS'
  );
  assert.equal(
    macStationTile({ source: '', macOffered: true, macFlow: { step: 'card' } }).value,
    'Choose calendars'
  );
  assert.equal(macStationTile({ source: 'mac', state: 'degraded' }).value, 'Unavailable');
  assert.equal(
    macStationTile({ source: 'mac', state: 'ready', macFlow: { step: 'card' } }),
    null,
    'changing ticks keeps the meeting on the tile'
  );
  assert.equal(macStationTile({ source: 'mac', state: 'ready' }), null);
});
