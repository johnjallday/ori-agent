import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadsAnswers, downloadsAnswer, downloadNames } from './downloads-answer.js';
import {
  linkedLookNextAction,
  quietDownloadsNextAction,
  linkedLookStatus,
  linkedLookSign
} from './linked-folder-looks.js';
import { resolveWorkspaceNextAction } from './workspace-next-action.js';

const report = {
  link: 'd',
  state: 'reported',
  agent_name: 'Lead',
  folder_name: 'Downloads',
  asks_where: true
};
const other = { ...report, link: 'b', folder_name: 'Books', asks_where: false };
const page = (n = 4) => ({
  sourceName: 'Downloads',
  rows: Array.from({ length: n }, (_, i) => ({ label: `f${i}`, meta: { asks: true } }))
});
const facts = downloadsAnswer(page());
const answers = new Map([['d', facts]]);
const words = (views, data = answers) => linkedLookNextAction(views, 'w', data);

test('Downloads uses one ordered count with a different name limit; waiting report priority stays intact', () => {
  assert.equal(downloadNames(facts, 3), 'f0 · f1 · f2 · and 1 more');
  const entry = words([report, other]);
  assert.equal(entry.title, '4 loose files in Downloads');
  assert.equal(entry.description, 'f0 · f1 · f2 · and 1 more 1 more report wait.');
  assert.equal(entry.action.kind, 'suggest');
  assert.equal(entry.reportAction.label, 'Read the report');
  assert.equal(entry.tone, 'neutral');
  assert.equal(words([other, report]).title, 'Lead looked around Books');
  assert.equal(linkedLookStatus([report], 'Lead').detail, 'Lead looked around Downloads');
  for (const value of [null, downloadsAnswer(page(0))])
    assert.equal(words([report], new Map([['d', value]])).tone, 'attention');
  assert.equal(words([report], new Map()).pending, true);
  for (const state of ['looking', 'setting_up', 'failed'])
    assert.notEqual(words([{ ...report, state }]).action?.owner, 'downloads');
});

test('Map and Files signs take the report heading; only a waiting empty report is Report ready', () => {
  for (const state of ['reported', 'kept', 'set_up']) {
    const view = { ...report, state };
    for (const reviewed of [false, true]) {
      const answer = downloadsAnswer({ ...page(1), reviewed });
      const saved = new Map([['d', answer]]);
      assert.equal(linkedLookSign(view, saved), answer.heading);
      assert.equal(
        (words([view], saved) || quietDownloadsNextAction([view], 'w', saved)).title,
        `${answer.heading} in Downloads`
      );
    }
    assert.equal(linkedLookSign(view, new Map()), '');
    assert.equal(
      linkedLookSign(view, new Map([['d', downloadsAnswer(page(0))]])),
      state === 'reported' ? 'Report ready' : ''
    );
  }
  for (const state of ['looking', 'setting_up', 'failed'])
    assert.equal(
      linkedLookSign({ ...report, state }, answers),
      linkedLookSign({ ...report, state })
    );
  assert.equal(linkedLookSign(other, answers), 'Report ready');
});

test('closed reports name the first Downloads link with asking files, only instead of idle', () => {
  const kept = { ...report, state: 'kept' };
  const quietDownloads = quietDownloadsNextAction(
    [{ ...kept, link: 'empty' }, kept],
    'w',
    new Map([['empty', downloadsAnswer(page(0))], ...answers])
  );
  assert.equal(quietDownloads.action.id, 'd');
  assert.equal(quietDownloads.reportAction, null);
  const input = {
    workspaceId: 'w',
    tasks: { state: 'ready', items: [] },
    console: { workspaceId: 'w', status: { state: 'not_applicable' } },
    quietDownloads
  };
  const run = extra => resolveWorkspaceNextAction({ ...input, ...extra });
  assert.equal(run({}).action.owner, 'downloads');
  assert.equal(run({ lookAround: { kind: 'look_around' } }).kind, 'look_around');
  for (const status of ['pending', 'blocked', 'in_progress', 'completed'])
    assert.equal(
      run({ tasks: { state: 'ready', items: [{ id: 't', status, result: 'ok' }] } }).kind,
      'task'
    );
  assert.equal(run({ linkedLook: words([other]) }).action.kind, 'review');
});

test('only the last undoable review read less than a day later can be the result action', () => {
  const at = '2026-12-09T12:00:00.000Z';
  const now = Date.parse(at);
  const make = (changes = {}, age = 0, count = 0) =>
    downloadsAnswer(
      {
        ...page(count),
        reviewed: true,
        lastReview: { moved: 1, left: 1, into: 'Documents', undo: { at }, ...changes }
      },
      now + age
    );
  const saved = answer => new Map([['d', answer]]);
  const result = words([report], saved(make({}, 86400000 - 1)));
  assert.equal(result.title, '1 file moved to Documents');
  assert.equal(result.description, '1 left in Downloads as you reviewed it.');
  assert.equal(result.action.kind, 'undo_in_files');
  assert.equal(result.action.secondary, true);
  assert.equal(result.reportAction.kind, 'read');
  const same = words([report], saved(make({ into: '', left: 0, moved: 2 })));
  assert.equal(same.title, '2 files moved into folders in Downloads');
  assert.equal(same.description, '');
  assert.equal(
    words([report, { ...report, link: 'another' }], new Map([...saved(make()), ['another', facts]]))
      .action.id,
    'another'
  );
  assert.equal(
    words([report], saved(make({ left: 2 }))).description,
    '2 left in Downloads as you reviewed them.'
  );
  for (const answer of [
    make({}, 86400000),
    make({ undo: null }),
    make({ undo: { at, blocked: 'unlinked' } }),
    make({ moved: 0 }),
    downloadsAnswer(page(0))
  ])
    assert.equal(words([report], saved(answer)).action.owner, 'linked_look');
  assert.equal(words([report], saved(make({}, 0, 3))).title, '3 new files in Downloads');
  const kept = { ...report, state: 'kept' };
  assert.equal(quietDownloadsNextAction([kept], 'w', saved(make())).reportAction, null);
  assert.equal(
    quietDownloadsNextAction(
      [kept, { ...kept, link: 'd2' }],
      'w',
      new Map([...saved(make()), ['d2', facts]])
    ).action.id,
    'd2'
  );
});

test('finished reports read once, not on polls; the last explicit read wins and unlink forgets it', async () => {
  const pending = [];
  let changes = 0;
  const store = downloadsAnswers(
    'w',
    url =>
      new Promise(ok =>
        pending.push(names => {
          assert.equal(url, '/api/workspaces/w/directories/d/asking-files');
          ok(
            new Response(
              JSON.stringify({
                source_name: 'Downloads',
                entries: names.map(name => ({ kind: 'file', name, path: name, asks: true }))
              })
            )
          );
        })
      ),
    () => changes++
  );
  store.sync([other, { ...report, state: 'looking' }]);
  assert.equal(pending.length, 0);
  store.sync([other, report]);
  store.sync([other, report]);
  assert.equal(pending.length, 1);
  const fresh = store.refresh('d');
  pending[1](['B', 'A']);
  assert.deepEqual((await fresh).names, ['A', 'B']);
  pending[0](['stale']);
  await new Promise(r => setImmediate(r));
  assert.equal(changes, 1);
  store.sync([{ ...report, state: 'kept' }]);
  assert.deepEqual(store.get('d').names, ['A', 'B']);
  const removed = store.refresh('d');
  store.sync([]);
  pending[2](['gone']);
  assert.equal(await removed, null);
  assert.equal(store.get('d'), undefined);
});
