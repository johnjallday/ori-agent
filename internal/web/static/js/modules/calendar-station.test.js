import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CALENDAR_CREATOR_URL,
  CALENDAR_PRIVACY_SENTENCE,
  MAC_PRIVACY_CALENDARS_URL,
  MAC_PROBLEM_WORDS,
  calendarStationLink,
  calendarStationTitle,
  groupCalendars,
  isMacStation,
  macCalendarCardHTML,
  macConnectHTML,
  macConnectedHTML,
  macProblem,
  macProblemHTML,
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

// FR31-FR36: one problem name per state, from the permission while nothing is
// connected and from the connection's state once connected.
test('each state is one problem, the same from the permission and the connection', () => {
  const none = access => ({ source: '', macOffered: true, macAccess: access });
  const mac = state => ({ source: 'mac', state });
  const cases = [
    [none('not_asked'), ''],
    [none('allowed'), ''],
    [none('denied'), 'denied'],
    [none('restricted'), 'restricted'],
    [none('add_only'), 'add_only'],
    [none('unavailable'), 'unavailable'],
    [mac('ready'), ''],
    [mac('access_denied'), 'denied'],
    [mac('access_restricted'), 'restricted'],
    [mac('access_add_only'), 'add_only'],
    [mac('access_not_asked'), 'not_asked_again'],
    [mac('no_calendars'), 'no_calendars'],
    [mac('calendars_gone'), 'calendars_gone'],
    [mac('degraded'), 'unavailable'],
    [{ source: 'calendar_ops', state: 'auth_required', macAccess: 'denied' }, ''],
    [{ source: '', macOffered: false, macAccess: 'denied' }, '']
  ];
  for (const [state, want] of cases) {
    assert.equal(macProblem(state), want, JSON.stringify(state));
  }
});

test('access off says so and links to Privacy settings, never a button that pretends to ask', () => {
  for (const connected of [false, true]) {
    const html = macProblemHTML('denied', { connected });
    assert.match(html, /Calendar access is off for Ori\./);
    assert.ok(
      html.includes(`href="${MAC_PRIVACY_CALENDARS_URL}"`),
      'a plain link to System Settings'
    );
    assert.equal(
      MAC_PRIVACY_CALENDARS_URL,
      'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Calendars'
    );
    assert.match(html, />Open Privacy settings</);
    assert.doesNotMatch(html, /action="calendar-(connect|reallow)"/);
    assert.equal(/calendar-disconnect/.test(html), connected);
  }
  const restricted = macProblemHTML('restricted');
  assert.match(restricted, /Calendar access is not allowed on this Mac\./);
  assert.match(restricted, /calendar-other-service">Use another calendar service</);
  assert.doesNotMatch(restricted, /action="calendar-(connect|reallow)"|Privacy settings/);
});

test('add-only asks for full access once, then keeps only the settings link', () => {
  let html = macProblemHTML('add_only');
  assert.match(html, /calendar-connect">Allow full access</);
  assert.match(
    html,
    /ws-cmd-calendar-settings is-quiet[^>]*>Open Privacy settings/,
    'the second way is the smaller one'
  );
  assert.doesNotMatch(
    macProblemHTML('denied'),
    /is-quiet/,
    'the only way forward stays the main one'
  );
  html = macProblemHTML('add_only', { connected: true });
  assert.match(html, /calendar-reallow">Allow full access</);
  html = macProblemHTML('add_only', { addOnlyAsked: true });
  assert.doesNotMatch(html, /Allow full access/);
  assert.match(html, /macOS left it as it was/);
  assert.match(html, /Open Privacy settings/);
});

test('a saved connection that needs access again keeps its ticks; no calendars offers another service', () => {
  const again = macProblemHTML('not_asked_again', { connected: true });
  assert.match(again, /Ori needs calendar access again\./);
  assert.match(again, /Your calendars stay chosen\./);
  assert.match(again, /calendar-reallow">Allow access</);
  assert.match(again, /calendar-disconnect/);

  const none = macProblemHTML('no_calendars');
  assert.match(none, /No calendars were found on this Mac\./);
  assert.match(none, /calendar-other-service/);
  assert.doesNotMatch(none, /action="calendar-connect"/);
  assert.match(macProblemHTML('unavailable'), /temporarily unavailable[\s\S]*Retry/);
});

test('the tile says each state in a word that fits, and nothing connected stays not set up', () => {
  const tile = macStationTile({ source: '', macOffered: true, macAccess: 'denied' });
  assert.equal(tile.sign, 'Access off');
  assert.equal(stationStateWord(tile), HQ_LABELS.notSetUp);
  const broken = macStationTile({ source: 'mac', state: 'access_denied' });
  assert.equal(broken.sign, 'Access off');
  assert.notEqual(
    stationStateWord(broken),
    HQ_LABELS.notSetUp,
    'a connection that stopped working needs you'
  );
  for (const words of Object.values(MAC_PROBLEM_WORDS)) {
    assert.ok(words.sign.length <= 12, `${words.sign} fits under the building`);
  }
  assert.equal(macStationTile({ source: 'mac', state: 'degraded' }).tone, 'degraded');
});
