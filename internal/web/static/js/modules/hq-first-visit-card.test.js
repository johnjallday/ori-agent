import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceCommandView } from './workspace-command.js';
import { FIRST_VISIT_MISSIONS } from './hq-first-visit.js';
import { readNoteDraft, writeNoteDraft } from './hq-first-note.js';
import { offerOnEntry } from './hq-guided-entry.js';
import { HQQuickCapture } from './hq-quick-capture.js';
import { hqQuestListHTML, hqQuestRowHTML } from './hq-first-visit-card.js';

// --- This week on Personal HQ (quests-this-week FR31, FR35) ------------------

const weeklyRow = overrides => ({
  id: 'w1',
  title: 'Read three Daily Briefs',
  status: 'available',
  section: 'this_week',
  reward_craft: 5,
  progress: 1,
  target: 3,
  action_url: '/workspaces/hq?station=daily-brief',
  ...overrides
});

test('an open weekly quest on HQ shows "1 of 3", a bar and its reward, and links to it', () => {
  const html = hqQuestRowHTML(weeklyRow());
  assert.match(html, /<a class="ws-hq-quest"[^>]*href="\/workspaces\/hq\?station=daily-brief"/);
  assert.match(html, /<small>1 of 3<\/small>/);
  assert.match(html, /class="ws-hq-quest-progress" aria-hidden="true"><i style="width: 33%">/);
  assert.match(html, /ws-hq-quest-reward">\+5 Craft</);
});

test('a weekly quest earned this week on HQ keeps its count and says "Earned +5"', () => {
  const html = hqQuestRowHTML(
    weeklyRow({
      id: 'w2',
      title: 'Finish two tickets',
      status: 'completed',
      progress: 2,
      target: 2
    })
  );
  assert.match(html, /<div class="ws-hq-quest is-done"/, 'nothing to press once earned');
  assert.match(html, /visually-hidden">Done: <\/span>Finish two tickets/);
  assert.match(html, /<small>2 of 2<\/small>/);
  assert.match(html, /ws-hq-quest-earned">Earned \+5</);
  assert.doesNotMatch(html, /ws-hq-quest-progress|ws-hq-quest-reward/);
});

test('the HQ panel shows "This week · resets Monday" after the firsts, earned rows in place', () => {
  const html = hqQuestListHTML([
    { id: 'a', title: 'Meet your assistant', status: 'completed', section: 'firsts' },
    { id: 'b', title: 'Show your assistant a folder', status: 'available', section: 'firsts' },
    weeklyRow(),
    weeklyRow({
      id: 'w2',
      title: 'Finish two tickets',
      status: 'completed',
      progress: 2,
      target: 2
    })
  ]);
  const firsts = html.indexOf('data-section="firsts"');
  const week = html.indexOf('data-section="this_week"');
  assert.ok(firsts >= 0 && week > firsts, 'This week follows Things to try');
  const weekHTML = html.slice(week);
  assert.match(weekHTML, />This week<\/h3><span>resets Monday<\/span>/);
  assert.match(weekHTML, /Earned \+5/, 'the earned row is not folded under "N done"');
  assert.doesNotMatch(weekHTML, /toggle-done/);
});

// --- Milestones (quests-milestones FR42) ---------------------------------------

const milestoneRows = () => [
  { id: 'a', title: 'Meet your assistant', status: 'completed', section: 'firsts' },
  { id: 'b', title: 'Show your assistant a folder', status: 'available', section: 'firsts' },
  weeklyRow(),
  {
    id: 'm1',
    title: 'Finish 10 tickets',
    status: 'available',
    section: 'milestones',
    reward_craft: 10,
    progress: 4,
    target: 10
  },
  {
    id: 'm2',
    title: 'Add a second agent',
    status: 'available',
    section: 'milestones',
    reward_craft: 5
  },
  {
    id: 'm3',
    title: 'Enable a skill',
    status: 'completed',
    section: 'milestones',
    reward_craft: 5,
    earned_craft: 5
  }
];

test('the HQ panel shows "Milestones · N reached" last, the counted row with its bar', () => {
  const html = hqQuestListHTML(milestoneRows());
  const week = html.indexOf('data-section="this_week"');
  const milestones = html.indexOf('data-section="milestones"');
  assert.ok(week >= 0 && milestones > week, 'Milestones follow This week');
  const section = html.slice(milestones);
  assert.match(section, />Milestones<\/h3><span>1 reached<\/span>/);
  assert.match(section, /Finish 10 tickets<\/strong><small>4 of 10<\/small>/);
  assert.match(section, /ws-hq-quest-progress" aria-hidden="true"><i style="width: 40%">/);
  assert.match(section, /ws-hq-quest-reward">\+10 Craft</);
  assert.match(
    section,
    /Add a second agent<\/strong><\/span><span class="ws-hq-quest-reward">\+5 Craft/
  );
  // The reached one is folded, as finished firsts are.
  assert.match(
    section,
    /1 reached<\/span><button type="button" data-hq-firstvisit-action="toggle-done" data-hq-section="milestones" aria-expanded="false">Show/
  );
  assert.doesNotMatch(section, /Enable a skill/);
});

test('Show opens one section: the reached milestones, not the finished firsts', () => {
  const html = hqQuestListHTML(milestoneRows(), { showDone: new Set(['milestones']) });
  const milestones = html.slice(html.indexOf('data-section="milestones"'));
  assert.match(milestones, /visually-hidden">Reached: <\/span>Enable a skill/);
  assert.match(milestones, /ws-hq-quest-earned">Earned \+5</);
  const firsts = html.slice(0, html.indexOf('data-section="this_week"'));
  assert.match(firsts, /data-hq-section="firsts" aria-expanded="false">Show/);
  assert.doesNotMatch(firsts, /Meet your assistant/);
});

test('with no weekly quest the HQ panel has no "This week" heading (FR17)', () => {
  const html = hqQuestListHTML([
    { id: 'a', title: 'Meet', status: 'available', section: 'firsts' }
  ]);
  assert.doesNotMatch(html, /This week/);
});

const missionRows = (note = 'open') =>
  Object.entries(FIRST_VISIT_MISSIONS).map(([key, id]) => ({
    id,
    status: key === 'note' ? note : 'open'
  }));
const notes = { status: 'connected', source: { id: 'notes', origin: 'created_by_ori' } };
function fixture() {
  globalThis.document = {
    getElementById: () => null,
    body: { dataset: { hqFirstVisit: 'pending', guidedHq: 'hq' } }
  };
  const owner = new WorkspaceCommandView({ workspaceId: 'hq', workspace: { id: 'hq' }, tasks: [] });
  owner.isPersonalHQ = () => true;
  owner.notesState = () => ({ secondBrain: notes, status: 'ready' });
  owner.requestNotesData = () => {};
  owner.render = () => {};
  owner.container = { querySelector: () => null };
  owner.active = true;
  owner.viewMode = 'details';
  return { owner, card: owner.firstVisit };
}

test('the header offers one closed door named Quests; no list occupies the main column', () => {
  const { owner, card } = fixture();
  assert.match(card.headerHTML(), />Quests<\/button>/);
  assert.match(card.headerHTML(), /aria-expanded="false"/);
  assert.doesNotMatch(card.headerHTML(), /badge|\d of|role="dialog"|Things to try/);
  owner.hqNeedsYouHTML = () => '';
  owner.renderHQGitHubHost = () => '';
  owner.renderFollowUpsHost = () => '';
  owner.hqCards = () => [];
  owner.renderHQRail = () => '';
  assert.doesNotMatch(owner.renderHQDetails(), /Things to try|data-hq-firstvisit/);
  assert.match(owner.renderHQDetails(), /data-cmd-hq-host="notes"/);
  card.state = 'done';
  assert.match(card.headerHTML(), />Quests<\/button>/);
  owner.isPersonalHQ = () => false;
  assert.equal(card.headerHTML(), '');
});

// The quests as the server lists them for a person with an HQ: the same rows,
// ticks, locks and rewards Home shows.
const questBoard = () => [
  {
    id: 'pa-meet-assistant',
    title: 'Meet your assistant',
    status: 'completed',
    reward_craft: 7,
    section: 'firsts'
  },
  {
    id: FIRST_VISIT_MISSIONS.folder,
    title: 'Show your assistant a folder',
    status: 'available',
    action_url: '/?quest=show-folder',
    reward_craft: 7,
    section: 'firsts'
  },
  {
    id: 'pa-folder-first-look',
    title: 'See what your assistant found',
    status: 'available',
    locked: true,
    locked_reason: 'After you show a folder',
    reward_craft: 7,
    section: 'firsts'
  },
  {
    id: 'pa-connect-source',
    title: 'Set up email',
    status: 'skipped',
    action_url: '/?setup=email',
    reward_craft: 7,
    section: 'firsts'
  },
  {
    id: FIRST_VISIT_MISSIONS.brief,
    title: 'Read your first Daily Brief',
    status: 'available',
    action_url: '/workspaces/my-hq?station=daily-brief',
    reward_craft: 7,
    section: 'firsts'
  },
  {
    id: 'pa-save-first-journal',
    title: 'Save your first Journal',
    status: 'available',
    action_url: '/?panel=today',
    reward_craft: 3,
    section: 'firsts'
  }
];

test('the panel lists the same quests as Home, with no explain-first page (FR20, D8)', async () => {
  const { owner, card } = fixture();
  owner.stationJSON = async path => {
    assert.equal(path, '/api/progression');
    return { missions: questBoard() };
  };
  assert.match(card.html(), /Loading quests…/, 'a list not loaded yet says so');
  await card.load();
  writeNoteDraft({ text: 'Home draft survives', requestId: 'existing', sourceId: 'notes' });
  const before = readNoteDraft();
  const html = card.html();
  assert.match(html, /role="dialog"/);
  assert.match(html, /Your assistant · Quests/);
  assert.match(html, /<h2 id="hq-suggestions-title">What would you like to do next\?<\/h2>/);
  assert.match(html, /Pick one whenever it feels useful\./);
  assert.match(
    html,
    /Come back anytime: open <strong>Quests<\/strong> at the top of Personal HQ\./
  );
  assert.match(html, />Maybe later</);
  assert.doesNotMatch(html, /Nothing starts here|Create a workspace from Documents|Next up/);
  assert.match(html, /<h3 id="hq-quests-firsts">Things to try<\/h3><span>1 of 6 done<\/span>/);
  // Open rows in list order, each with its reward; the done one folded.
  const order = [...html.matchAll(/data-hq-quest="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(order, [
    FIRST_VISIT_MISSIONS.folder,
    'pa-folder-first-look',
    'pa-connect-source',
    FIRST_VISIT_MISSIONS.brief,
    'pa-save-first-journal'
  ]);
  assert.match(
    html,
    /Show your assistant a folder<\/strong><small>On Home, choose Add folder\.<\/small>/
  );
  assert.match(
    html,
    /Locked: <\/span>See what your assistant found<\/strong><small>After you show a folder/
  );
  assert.match(html, /ws-hq-quest-reward is-locked">\+7 Craft/);
  assert.match(
    html,
    /Set up email<\/strong><\/span><span class="ws-hq-quest-reward">\+7 Craft/,
    'put off is an open row'
  );
  assert.match(html, /href="\/\?panel=today"[^>]*>[\s\S]*Opens on Home\./);
  assert.match(
    html,
    /1 done<\/span><button type="button" data-hq-firstvisit-action="toggle-done" data-hq-section="firsts" aria-expanded="false">Show/
  );
  assert.doesNotMatch(html, /Meet your assistant/);
  await card.act('toggle-done', {
    getAttribute: name => (name === 'data-hq-section' ? 'firsts' : null)
  });
  assert.match(card.html(), /Done: <\/span>Meet your assistant/);
  assert.doesNotMatch(html, /textarea|<input|avatar|Tickets|aria-modal/);
  assert.match(html, /aria-describedby="hq-suggestions-hint"/);
  card.sheet = true;
  assert.match(card.html(), /aria-modal="true"/);
  assert.deepEqual(readNoteDraft(), before, 'presentation never consumes a Home draft');
});

test('pressing a quest goes straight to it: the folder to Home with a guided return', async () => {
  const { owner, card } = fixture();
  card.missions = questBoard();
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.sessionStorage;
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key)
  };
  const assigned = [];
  globalThis.window = { location: { assign: url => assigned.push(url) } };
  const opened = [];
  owner.openDailyBriefPanel = trigger => opened.push(['brief', trigger]);
  card.door = () => 'door';
  card.close = () => opened.push(['close']);
  try {
    const press = id => card.act('quest', { getAttribute: () => id });
    await press(FIRST_VISIT_MISSIONS.folder);
    assert.equal(assigned.length, 1);
    assert.match(assigned[0], /^\/\?hq=hq&guided=workspace&attempt=[\w-]+$/);
    await press(FIRST_VISIT_MISSIONS.brief);
    assert.deepEqual(opened.slice(-2), [['close'], ['brief', 'door']]);
    // A locked quest has nothing to press.
    await press('pa-folder-first-look');
    assert.equal(assigned.length, 1);
    assert.equal(opened.length, 3);
  } finally {
    globalThis.window = previousWindow;
    globalThis.sessionStorage = previousStorage;
  }
});

test('a missing Email building offers a choice before any setup or readiness request', async () => {
  const { owner, card } = fixture();
  owner.page.workspace.shared_data = { hq_built_stations: [] };
  owner.stationJSON = () => assert.fail('must not check a mailbox before deciding');
  await card.act('email');
  assert.equal(card.path, 'offer-email');
  assert.match(card.html(), /Add Email to HQ\?/);
  assert.match(card.html(), /Not now/);
  assert.equal(card.attempt, undefined);
  await card.act('close');
  assert.deepEqual(owner.page.workspace.shared_data.hq_built_stations, []);
});

test('an existing dialog retains focus; closing it later does not spring a delayed invitation', () => {
  const { card } = fixture();
  const oldWindow = globalThis.window;
  globalThis.window = { location: { search: '', hash: '' } };
  try {
    card.door = () => ({});
    card.open = () => assert.fail('stole the active surface');
    document.querySelector = () => ({});
    card.bind();
    document.querySelector = () => null;
    card.bind();
    assert.equal(card.entryChecked, true);
  } finally {
    globalThis.window = oldWindow;
  }
});

test('a brief returns focus to the current suggestion door after an HQ repaint', () => {
  const { owner, card } = fixture();
  const fresh = { focus() {} };
  card.door = () => fresh;
  const stale = {
    isConnected: false,
    hasAttribute: name => name === 'data-hq-firstvisit-action',
    getAttribute: () => 'open'
  };
  assert.equal(owner.resolveStatModalTrigger(stale), fresh);
});

test('ordinary brief completion refreshes missions without reopening suggestions or stealing focus', async () => {
  const { owner, card } = fixture();
  owner.stationJSON = async () => ({
    missions: missionRows().map(m =>
      m.id === FIRST_VISIT_MISSIONS.brief ? { ...m, status: 'completed' } : m
    )
  });
  await card.briefClosed();
  assert.equal(card.view().steps[1].resolved, true);
  assert.equal(card.node, null);
});

test('all resolved on arrival finishes silently; failure leaves a closed usable door', async () => {
  const previous = globalThis.fetch;
  let ok = false;
  globalThis.fetch = async () => ({ ok });
  try {
    const { owner, card } = fixture();
    owner.stationJSON = async () => ({
      missions: missionRows().map(m => ({ ...m, status: 'skipped' }))
    });
    await card.load();
    assert.equal(card.state, 'pending');
    assert.match(card.headerHTML(), /aria-expanded="false"/);
    assert.match(card.html(), /Maybe later/);
    ok = true;
    await card.finish();
    assert.equal(card.state, 'done');
    assert.match(card.headerHTML(), />Quests<\/button>/);
  } finally {
    globalThis.fetch = previous;
  }
});

test('finishing the existing visit never writes mission progress', async () => {
  const { card } = fixture();
  card.missions = missionRows();
  const before = structuredClone(card.missions);
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (path, options) => {
    calls.push([path, JSON.parse(options.body)]);
    return { ok: true };
  };
  try {
    await card.finish();
    assert.equal(card.state, 'done');
    assert.deepEqual(card.missions, before);
    assert.deepEqual(calls, [['/api/personal-hq/first-visit-state', { state: 'done' }]]);
  } finally {
    globalThis.fetch = previous;
  }
});

// Scan recent apps and Add weather are quests in the list now (FR11-FR13): the
// server says whether each applies and whether it is done, and pressing one
// runs it inside the panel. No row of the panel's own invents either of them.
test('the scan and the weather are quests that run inside the panel', async () => {
  const { card } = fixture();
  const scan = {
    id: 'pa-scan-recent-apps',
    title: 'Scan recent apps',
    status: 'available',
    action_url: '/workspaces/hq?mode=details&quests=apps',
    reward_craft: 3,
    section: 'firsts'
  };
  const weather = {
    id: 'pa-add-weather',
    title: 'Add weather to your Daily Brief',
    status: 'skipped',
    action_url: '/workspaces/hq?mode=details&quests=weather',
    reward_craft: 3,
    section: 'firsts'
  };
  card.missions = [...questBoard(), scan, weather];
  const html = card.html();
  assert.match(html, /data-hq-firstvisit-action="quest" data-hq-quest="pa-scan-recent-apps"/);
  assert.match(
    html,
    /Scan recent apps<\/strong><\/span><span class="ws-hq-quest-reward">\+3 Craft/
  );
  assert.match(
    html,
    /data-hq-quest="pa-add-weather">[\s\S]*Add weather to your Daily Brief<\/strong><\/span><span class="ws-hq-quest-reward">\+3 Craft/,
    'Not now puts it off: still an open row'
  );
  assert.doesNotMatch(html, /Make my morning brief useful|Completed · |ws-hq-quest-extras/);
  const press = id => card.act('quest', { getAttribute: () => id });
  await press('pa-add-weather');
  assert.equal(card.path, 'weather');
  assert.match(card.html(), /<h2 id="hq-suggestions-title">Make my morning brief useful<\/h2>/);
  card.path = '';
  await press('pa-scan-recent-apps');
  assert.equal(card.path, 'apps');
  assert.match(card.html(), /<h2 id="hq-suggestions-title">Scan recent apps<\/h2>/);
  // Without the server listing them, neither is offered.
  card.path = '';
  card.missions = questBoard();
  assert.doesNotMatch(card.html(), /Scan recent apps|weather/i);
});

test('a link from Home opens the panel on its quest once, and drops the parameter', () => {
  const { card } = fixture();
  const previousWindow = globalThis.window;
  const replaced = [];
  globalThis.window = {
    location: {
      search: '?mode=details&quests=apps',
      href: 'https://ori.test/workspaces/hq?mode=details&quests=apps'
    },
    history: { state: null, replaceState: (_s, _t, url) => replaced.push(url) }
  };
  try {
    const calls = [];
    card.door = () => ({});
    card.available = () => true;
    card.open = () => calls.push('open');
    card.act = path => calls.push(path);
    assert.equal(card.openLinkedQuest(), true);
    assert.deepEqual(calls, ['open', 'apps']);
    assert.deepEqual(replaced, ['/workspaces/hq?mode=details']);
    assert.equal(card.openLinkedQuest(), false, 'only once');
    const other = fixture().card;
    other.door = () => ({});
    other.available = () => true;
    globalThis.window.location = {
      search: '?quests=elsewhere',
      href: 'https://ori.test/x?quests=elsewhere'
    };
    assert.equal(other.openLinkedQuest(), false, 'an unknown path opens nothing');
  } finally {
    globalThis.window = previousWindow;
  }
});

test('Not now on the weather invitation dismisses it with no lookup and closes', async () => {
  const { card } = fixture();
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (path, options) => {
    calls.push([path, options.method]);
    return {
      ok: true,
      json: async () => ({ weather: { enabled: false, invitation_dismissed: true } })
    };
  };
  try {
    await card.act('weather');
    const html = card.html();
    assert.match(html, /<h2 id="hq-suggestions-title">Make my morning brief useful<\/h2>/);
    assert.match(html, /data-weather-host/);
    assert.match(html, /data-hq-firstvisit-action="weather-not-now"[^>]*>Not now</);
    assert.match(html, /Daily Brief settings, under <strong>Weather<\/strong>/);
    assert.equal(calls.length, 0, 'opening the invitation asks nothing');
    let closed = 0;
    card.close = () => closed++;
    await card.act('weather-not-now');
    // The server records it and puts the weather quest off (FR12).
    assert.deepEqual(calls, [['/api/personal-hq/brief/weather/invitation', 'POST']]);
    assert.equal(closed, 1);
  } finally {
    globalThis.fetch = previous;
  }
});

test('a failed list read invents no progress and offers to try again', async () => {
  const { owner, card } = fixture();
  let fail = true;
  owner.stationJSON = async () => {
    if (fail) throw Error('offline');
    return { missions: questBoard() };
  };
  await card.load();
  assert.equal(card.missions, null);
  assert.equal(card.node, null);
  assert.equal(card.view().count, 0);
  const html = card.html();
  assert.match(html, /Your progress could not be loaded\. Try again\./);
  assert.match(html, /data-hq-firstvisit-action="retry">Try again</);
  assert.doesNotMatch(html, /data-hq-quest=|\d of \d done/);
  fail = false;
  card.state = 'done';
  await card.act('retry');
  assert.match(card.html(), /1 of 6 done/, 'a retry reads the list even after the first visit');
});

test('page departure and BFCache return keep suggestions closed without losing canonical refresh', () => {
  const { card } = fixture();
  const previous = globalThis.window;
  const events = new Map();
  globalThis.window = { addEventListener: (name, callback) => events.set(name, callback) };
  try {
    const calls = [];
    card.close = restore => calls.push(['close', restore]);
    card.load = async () => calls.push(['load']);
    card.ensure();
    events.get('pagehide')();
    events.get('pageshow')({ persisted: true });
    assert.deepEqual(calls, [['load'], ['close', false], ['close', false], ['load']]);
  } finally {
    globalThis.window = previous;
  }
});

test('ticket, station and fragment deep links never auto-offer', () => {
  for (const suffix of ['?mode=tickets', '?mode=details&station=notes', '?setup=email', '#notes'])
    assert.equal(offerOnEntry(new URL(suffix, 'https://ori.test')), false);
});

test('switching away from HQ closes any open suggestions without stealing focus', () => {
  const { owner, card } = fixture();
  card.started = true;
  card.node = {};
  card.id = 'hq';
  owner.viewMode = 'tickets';
  let closed;
  card.close = restore => {
    closed = restore;
  };
  card.ensure();
  assert.equal(closed, false);
});

test('note handoff focuses HQ capture without replacing its draft', () => {
  const { owner } = fixture();
  const calls = [];
  const capture = new HQQuickCapture();
  capture.draft.edit('Existing draft', 'same-connection');
  capture.host = {
    querySelector: selector => {
      assert.equal(selector, 'input:not([readonly])');
      return { focus: () => calls.push('focus') };
    }
  };
  owner.hqQuickCapture = capture;
  owner.focusHQNoteCapture();
  assert.equal(capture.draft.text, 'Existing draft');
  assert.deepEqual(calls, ['focus']);
  capture.mount(null);
  owner.openNotesStation = trigger => calls.push(trigger);
  owner.focusHQNoteCapture('connection');
  assert.equal(calls.at(-1), 'connection');
});
