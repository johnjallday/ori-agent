import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BriefWeatherSetup,
  choicePayload,
  describeWeather,
  formatClock,
  formatWindow,
  initialWeatherState,
  routineProblem,
  weatherSetupHTML
} from './brief-weather-setup.js';

const NYC = {
  label: 'New York, New York, United States',
  latitude: 40.71,
  longitude: -74.01,
  timezone: 'America/New_York',
  country_code: 'US'
};

function fakeHost() {
  return {
    innerHTML: '',
    firstChild: null,
    addEventListener() {},
    querySelector: () => null,
    contains: () => false
  };
}

// A recorded server. responses maps "METHOD url" to a value or a function.
function server(responses) {
  const calls = [];
  const request = async (method, url, body) => {
    calls.push({ method, url, body });
    const reply = responses[`${method} ${url}`];
    const value = typeof reply === 'function' ? reply(body, calls) : reply;
    if (value instanceof Error) throw value;
    if (value === undefined) throw Object.assign(new Error('unexpected'), { status: 500 });
    return value;
  };
  return { request, calls };
}

const httpError = (status, message = 'failed') => Object.assign(new Error(message), { status });

test('clock and window wording matches the brief', () => {
  assert.equal(formatClock('07:00'), '7:00 AM');
  assert.equal(formatClock('00:30'), '12:30 AM');
  assert.equal(formatClock('18:05'), '6:05 PM');
  assert.equal(formatWindow('07:00', '08:00'), '7:00–8:00 AM');
  assert.equal(formatWindow('11:30', '12:30'), '11:30 AM–12:30 PM');
});

test('describeWeather names what the brief will say, and nothing when off', () => {
  assert.equal(describeWeather({ enabled: false }), '');
  assert.equal(describeWeather(null), '');
  assert.equal(
    describeWeather({ enabled: true, mode: 'daily', place: NYC }),
    'Daily forecast for New York, New York, United States'
  );
  assert.equal(
    describeWeather({
      enabled: true,
      mode: 'routine',
      place: NYC,
      routine_days: ['tue'],
      window_start: '07:00',
      window_end: '08:00',
      routine_label: 'ride'
    }),
    'Rain heads-up for your ride: Tuesdays, 7:00–8:00 AM, in New York'
  );
  assert.match(
    describeWeather({
      enabled: true,
      mode: 'routine',
      place: NYC,
      routine_days: ['mon', 'tue', 'wed', 'thu', 'fri'],
      window_start: '17:30',
      window_end: '18:00'
    }),
    /your time outside: weekdays, 5:30–6:00 PM/
  );
});

test('each step asks only for what it needs and escapes what the user typed', () => {
  const state = initialWeatherState();
  const choose = weatherSetupHTML(state);
  assert.match(choose, /Daily forecast/);
  assert.match(choose, /Rain during a time I’m outside/);
  assert.doesNotMatch(choose, /<input/);

  const town = weatherSetupHTML({ ...state, step: 'town', town: '<b>"x"' });
  assert.equal((town.match(/<input/g) || []).length, 1, 'a daily forecast asks only for a town');
  assert.match(town, /value="&lt;b&gt;&quot;x&quot;"/);
  assert.match(town, /never your device’s location/);

  const confirm = weatherSetupHTML({
    ...state,
    step: 'confirm',
    place: { label: 'Paris <script>' }
  });
  assert.match(confirm, /Paris &lt;script&gt;/);
  assert.match(confirm, /sends this town’s location to its weather provider/);
  assert.match(confirm, /not as your home/);
  assert.match(confirm, /data-weather-action="confirm-place"/);

  const routine = weatherSetupHTML({
    ...state,
    step: 'routine',
    place: NYC,
    days: ['tue'],
    timezone: 'America/New_York'
  });
  assert.match(routine, /When are you outside in New York\?/);
  assert.match(routine, /data-weather-day="tue" aria-label="Tuesday" checked/);
  assert.match(routine, /Times are in America\/New_York/);
});

test('the preview explains a schedule mismatch and offers the change separately', () => {
  const preview = {
    summary:
      'On Tuesdays, your Daily Brief will tell you if rain is forecast in New York during your ride (7:00–8:00 AM).',
    notes: ['Times are in America/New_York, your Daily Brief’s time zone.'],
    mismatches: [
      {
        kind: 'too_late',
        text: 'Your brief arrives at 8:00 AM, after your ride starts at 7:00 AM.'
      }
    ],
    proposal: { schedule_time: '06:30', config_revision: 3, text: 'Move the brief to 6:30 AM.' },
    keep: 'Your brief stays at 8:00 AM.'
  };
  const state = { ...initialWeatherState(), step: 'preview', preview };
  const html = weatherSetupHTML(state);
  assert.match(html, /On Tuesdays/);
  assert.match(html, /Times are in America\/New_York/);
  assert.match(html, /arrives at 8:00 AM, after your ride starts/);
  assert.match(html, /data-weather-action="apply-schedule"/);
  assert.match(html, /data-weather-action="keep-schedule"/);
  assert.match(html, /data-weather-action="add"[^>]*>Add to my brief/);

  const kept = weatherSetupHTML({ ...state, kept: true });
  assert.doesNotMatch(kept, /apply-schedule/);
  assert.match(kept, /Your brief stays at 8:00 AM\./);
  assert.match(
    kept,
    /arrives at 8:00 AM/,
    'the mismatch stays explained after keeping the schedule'
  );
  assert.match(kept, /Add to my brief/);
});

test('routine fields are checked before a preview is asked for', () => {
  const base = { ...initialWeatherState(), mode: 'routine', place: NYC };
  assert.equal(
    routineProblem({ ...base, start: '07:00', end: '08:00' }),
    'Choose at least one day.'
  );
  assert.match(routineProblem({ ...base, days: ['tue'], start: '07:00' }), /start and finish/);
  assert.match(
    routineProblem({ ...base, days: ['tue'], start: '08:00', end: '07:00' }),
    /must end after/
  );
  assert.equal(routineProblem({ ...base, days: ['tue'], start: '07:00', end: '08:00' }), '');
  assert.deepEqual(
    choicePayload({ ...base, days: ['thu', 'tue'], start: '07:00', end: '08:00', label: ' ride ' }),
    {
      mode: 'routine',
      place: NYC,
      routine_days: ['tue', 'thu'],
      window_start: '07:00',
      window_end: '08:00',
      routine_label: 'ride'
    }
  );
});

test('daily forecast: town, confirm, preview, then Add — nothing is saved before Add', async () => {
  const { request, calls } = server({
    'POST /api/personal-hq/brief/weather/lookup': { place: NYC },
    'POST /api/personal-hq/brief/weather/preview': {
      preview: {
        summary: 'Each brief will include that day’s forecast for New York.',
        mismatches: []
      }
    },
    'PUT /api/personal-hq/brief/weather': body => ({ weather: { enabled: true, ...body } })
  });
  let done = null;
  const setup = new BriefWeatherSetup({ request, onDone: weather => (done = weather) });
  const host = fakeHost();
  setup.attach(host);
  await setup.act('mode-daily');
  assert.equal(setup.state.step, 'town');
  setup.state.town = '  New York ';
  await setup.act('find-town');
  assert.equal(setup.state.step, 'confirm');
  assert.deepEqual(calls[0], {
    method: 'POST',
    url: '/api/personal-hq/brief/weather/lookup',
    body: { town: 'New York' }
  });
  await setup.act('confirm-place');
  assert.equal(setup.state.step, 'preview');
  assert.match(host.innerHTML, /Each brief will include/);
  assert.ok(!calls.some(c => c.method === 'PUT'), 'a preview saves nothing');
  await setup.act('add');
  assert.equal(setup.state.step, 'done');
  assert.deepEqual(calls.at(-1).body, { mode: 'daily', place: NYC });
  assert.equal(done.mode, 'daily');
  assert.match(host.innerHTML, /Weather is in your Daily Brief\./);
  assert.ok(
    !calls.some(c => c.url.includes('schedule')),
    'adding weather never touches the schedule'
  );
});

test('an unknown town and an unavailable provider each say so, and stay on the town step', async () => {
  let reply = httpError(404, 'No matching town');
  const { request } = server({ 'POST /api/personal-hq/brief/weather/lookup': () => reply });
  const setup = new BriefWeatherSetup({ request });
  setup.attach(fakeHost());
  await setup.act('mode-daily');
  await setup.act('find-town');
  assert.equal(setup.state.message, 'Enter a town or city.');
  setup.state.town = 'Nowhereville';
  await setup.act('find-town');
  assert.equal(setup.state.step, 'town');
  assert.match(setup.state.message, /No town matched “Nowhereville”/);
  reply = httpError(503, 'Weather is unavailable');
  await setup.act('find-town');
  assert.match(setup.state.message, /Weather isn’t available right now/);
});

test('rain window: the schedule change is its own request and the preview is redone after it', async () => {
  let previews = 0;
  const tooLate = {
    summary: 'On Tuesdays…',
    mismatches: [{ kind: 'too_late', text: 'Too late.' }],
    proposal: { schedule_time: '06:30', config_revision: 3, text: 'Move the brief to 6:30 AM.' },
    keep: 'Your brief stays at 8:00 AM.'
  };
  const { request, calls } = server({
    'GET /api/personal-hq/brief/config': { config: { timezone: 'America/New_York' } },
    'POST /api/personal-hq/brief/weather/lookup': { place: NYC },
    'POST /api/personal-hq/brief/weather/preview': () => ({
      preview: previews++ === 0 ? tooLate : { summary: 'On Tuesdays…', mismatches: [] }
    }),
    'POST /api/personal-hq/brief/schedule-change': {
      config: { schedule_time: '06:30', schedule_days: ['mon', 'tue', 'wed', 'thu', 'fri'] }
    }
  });
  const setup = new BriefWeatherSetup({ request });
  setup.attach(fakeHost());
  await setup.act('mode-routine');
  setup.state.town = 'New York';
  await setup.act('find-town');
  await setup.act('confirm-place');
  assert.equal(setup.state.step, 'routine');
  assert.equal(setup.state.timezone, 'America/New_York');
  setup.state.start = '07:00';
  setup.state.end = '08:00';
  await setup.act('preview');
  assert.equal(setup.state.message, 'Choose at least one day.');
  assert.equal(setup.state.step, 'routine');
  setup.state.days = ['tue'];
  setup.state.label = 'ride';
  await setup.act('preview');
  assert.equal(setup.state.step, 'preview');
  assert.equal(setup.state.preview.proposal.schedule_time, '06:30');

  await setup.act('keep-schedule');
  assert.equal(setup.state.kept, true);
  assert.ok(
    !calls.some(c => c.url.endsWith('/schedule-change')),
    'keeping the schedule changes nothing'
  );

  setup.state.kept = false;
  await setup.act('apply-schedule');
  const change = calls.find(c => c.url.endsWith('/schedule-change'));
  assert.deepEqual(change.body, tooLate.proposal);
  assert.equal(
    setup.state.preview.mismatches.length,
    0,
    'the preview is redone against the new schedule'
  );
  assert.match(setup.state.scheduleNote, /weekdays at 6:30 AM/);
  assert.ok(!calls.some(c => c.method === 'PUT'), 'changing the schedule does not add weather');
});

test('focus stays in the flow when the pressed button is redrawn away or disabled', async () => {
  const focused = [];
  const element = name => ({ name, disabled: false, focus: () => focused.push(name) });
  const lead = element('lead');
  const keep = element('keep');
  let present = { keep };
  const host = {
    innerHTML: '',
    firstChild: null,
    addEventListener() {},
    contains: node => node === keep || node === lead,
    querySelector: selector =>
      selector === '[data-weather-autofocus]'
        ? lead
        : selector === '[data-weather-action="keep-schedule"]'
          ? present.keep || null
          : null
  };
  const previous = globalThis.document;
  keep.getAttribute = attr => (attr === 'data-weather-action' ? 'keep-schedule' : null);
  lead.getAttribute = () => null;
  try {
    const setup = new BriefWeatherSetup({ request: async () => ({}) });
    Object.assign(setup.state, {
      step: 'preview',
      preview: { summary: 's', mismatches: [{ text: 'm' }], proposal: { text: 'p' }, keep: 'k' }
    });
    setup.attach(host);
    globalThis.document = { activeElement: keep };
    present = {};
    await setup.act('keep-schedule');
    assert.deepEqual(
      focused,
      ['lead'],
      'Keep my schedule is gone; focus moves to the preview lead'
    );

    focused.length = 0;
    present = { keep: { ...keep, disabled: true } };
    setup.render();
    assert.deepEqual(focused, ['lead'], 'a disabled control is not a focus target');
  } finally {
    globalThis.document = previous;
  }
});

test('a schedule change against older settings is refused and the preview is redone', async () => {
  const { request, calls } = server({
    'POST /api/personal-hq/brief/weather/preview': {
      preview: { summary: 'Again', mismatches: [] }
    },
    'POST /api/personal-hq/brief/schedule-change': httpError(409)
  });
  const setup = new BriefWeatherSetup({ request });
  setup.attach(fakeHost());
  Object.assign(setup.state, {
    mode: 'daily',
    place: NYC,
    step: 'preview',
    preview: { summary: 'x', mismatches: [{ text: 'y' }], proposal: { schedule_time: '06:30' } }
  });
  await setup.act('apply-schedule');
  assert.equal(calls.at(-1).url, '/api/personal-hq/brief/weather/preview');
  assert.match(setup.state.scheduleNote, /changed since this preview/);
});
