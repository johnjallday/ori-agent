import test from 'node:test';
import assert from 'node:assert/strict';
import { HQOffice, officeIntro, officePlaces, settledReport } from './hq-office.js';
import { previewTeamReport } from './team-report.js';

const ws = { id: 'desk', folder_slug: 'my-desktop', name: 'Desktop', entry_agent_name: 'Lin' };
const report = {
  unread: true,
  rows: [{ workspace_id: 'desk', name: 'Desktop', found: 'Two receipts', does: 'Review them' }],
  more: [{ workspace_id: 'desk', name: 'Desktop', found: 'Additional details' }],
  places: [
    {
      workspace_id: 'desk',
      name: 'Desktop',
      manager: 'Lin',
      state: 'done',
      folder: '/private/Desktop'
    }
  ]
};

test('the desk reads a saved report for the visited HQ without asking for a first look or receipt', async () => {
  const requests = [];
  const read = async (url, options) => {
    requests.push([url, JSON.parse(options.body)]);
    return { ok: true, json: async () => ({ report }) };
  };
  assert.equal(await previewTeamReport('', read), null);
  assert.equal((await previewTeamReport('home', read)).report, report);
  assert.deepEqual(requests, [
    ['/api/personal-assistant/everyday-folders', { hq: 'home', action: 'report' }]
  ]);
  await assert.rejects(
    previewTeamReport('home', async () => ({ ok: false })),
    /unavailable/
  );
});

test('each workspace has one row, including namesakes and places with no offers', () => {
  const other = { ...ws, id: 'other', folder_slug: 'other' };
  const quiet = {
    workspace_id: 'd',
    name: 'Downloads',
    manager: 'Kai',
    state: 'done',
    text: 'Nothing new'
  };
  const leftOut = { workspace_id: 'excluded', state: 'left_out', text: 'hidden' };
  const rows = officePlaces({ ...report, places: [...report.places, quiet, leftOut] }, [ws, other]);
  assert.deepEqual(
    rows.map(r => [r.name, r.slug, r.text]),
    [
      ['Desktop', 'my-desktop', 'Two receipts'],
      ['Downloads', undefined, 'Nothing new'],
      ['Desktop', 'other', 'Linked folder']
    ]
  );
  assert.equal(rows[0].manager, 'Lin');
  assert.equal(rows[0].detail, 'Review them');
  assert.doesNotMatch(JSON.stringify(rows), /private|hidden|Additional details/);
  assert.deepEqual(
    officePlaces(null, [ws]).map(r => r.text),
    ['Linked folder']
  );
  assert.deepEqual(officePlaces(null, null), []);
});

test('pending and partial reads take precedence over a quiet or old brief', () => {
  const review = { rows: [] };
  const brief = {
    revision: { local_date: '2000-01-01', content_json: '{"opening_summary":"A quiet day."}' }
  };
  assert.match(officeIntro({ ...review, loading: true }, brief, report), /Checking/);
  assert.match(officeIntro({ ...review, partial: true }, brief, report), /unavailable/);
  assert.equal(
    officeIntro({ rows: [{ title: 'Call Rosa', reason: 'Due today' }] }, brief, report),
    'Due today · Call Rosa'
  );
  assert.match(officeIntro(review, brief, report), /Start with Desktop/);
  assert.doesNotMatch(officeIntro(review, brief, null), /quiet day/);
  brief.revision.local_date = new Date().toISOString().slice(0, 10);
  assert.equal(officeIntro(review, brief, null), 'A quiet day.');
});

function makeOffice(workspace = { shared_data: { hq_built_stations: [] } }) {
  const owner = {
    page: { workspace },
    active: true,
    viewMode: 'details',
    isPersonalHQ: () => true,
    watchtowerWorkspaceID: () => 'h',
    notesState: () => ({ secondBrain: { status: 'not_connected' } })
  };
  owner.hqOffice = new HQOffice(owner, 'h');
  return owner.hqOffice;
}

test('a new HQ starts without a notebook, an existing connection or older HQ keeps it', () => {
  const office = makeOffice();
  assert.equal(office.showNotes(), false);
  assert.equal(makeOffice({}).showNotes(), true);
  office.owner.notesState = () => ({ secondBrain: { status: 'connected' } });
  assert.equal(office.showNotes(), true);
  office.preference = false;
  assert.equal(office.showCapture(), false);
  office.captureRequested = true;
  assert.equal(office.showCapture(), true);
  assert.equal(office.showNotes(), false);
});

test('late reports cannot replace a newer read or cross an HQ change', async t => {
  const pending = [];
  t.mock.method(
    globalThis,
    'fetch',
    () =>
      new Promise(resolve =>
        pending.push(name => resolve({ ok: true, json: async () => ({ report: { name } }) }))
      )
  );
  const office = makeOffice();
  const old = office.refresh();
  const fresh = office.refresh();
  pending[1]('new');
  await fresh;
  pending[0]('old');
  await old;
  assert.equal(office.report.name, 'new');
  const next = office.refresh();
  office.owner.hqOffice = null;
  pending[2]('changed');
  await next;
  assert.equal(office.report.name, 'new');
});

test('manager copy stays text and cannot supply a route or action', t => {
  const office = makeOffice();
  t.mock.method(office, 'face', () => '<span></span>');
  const raw = '<img src=x onerror=attack()>';
  const html = office.placeCard({
    name: raw,
    manager: raw,
    text: raw,
    slug: 'a & b',
    detail: raw,
    route: 'https://example.com',
    linked: true
  });
  assert.doesNotMatch(html, /<img|example.com/);
  assert.match(html, /&lt;img/);
  assert.match(html, /href="\/workspaces\/a%20%26%20b"/);
});

test('the desk waits for a known follow-up count before saying you are caught up', t => {
  const office = makeOffice();
  office.status = 'ready';
  office.report = { rows: [], places: [{ state: 'done' }] };
  office.places = [];
  office.owner.commanderName = () => 'Atlas';
  office.owner.hqReview = { rows: [] };
  office.owner.dailyBriefStationData = () => ({ status: 'ready' });
  t.mock.method(office, 'face', () => '');
  t.mock.method(office, 'canReviewLooks', () => false);
  t.mock.method(office, 'teamAction', () => '');
  for (const count of [null, 1, 0]) {
    office.owner.hqFollowUpsCount = () => count;
    assert.equal(office.briefCard().includes('You’re caught up.'), count === 0);
  }
});

test('catching up requires a read, settled report and a complete brief check', () => {
  const settled = { rows: [{ done: 'Kept' }], places: [{ state: 'done' }] };
  assert.equal(settledReport(settled), true);
  for (const update of [
    { unread: true },
    { rows: [{ found: 'a' }] },
    { more: [{ busy: true }] },
    { pending: 1 },
    { running: true },
    { places: [{ state: 'failed' }] }
  ])
    assert.equal(settledReport({ ...settled, ...update }), false);
  assert.match(officeIntro({ rows: [] }, { generation: 'pending' }, settled), /being prepared/);
  assert.match(officeIntro({ rows: [] }, {}, null, 'error'), /couldn’t check/);
  assert.match(officeIntro({ rows: [] }, {}, null, 'ready', true), /permission/);
});
