import test from 'node:test';
import assert from 'node:assert/strict';
import { firstSuggestion } from './first-suggestion.js';
import { desktopIdentity, takeTransition } from './first-desktop.js';
import { screenshotReceipt, screenshotTabs } from './desktop-workbench.js';
import { scanWorkspaceHints } from './everyday-folders.js';

const desktop = {
  id: 'desk',
  shape: 'anchored',
  folder_slug: 'my-desktop',
  shared_data: { anchor_directory_reference_id: 'link' },
  root: { key: 'desktop' }
};
const downloads = { id: 'inbox', root: { key: 'downloads' } };
const docs = { id: 'docs', root: { key: 'documents' } };
const rows = [downloads, docs, desktop];

test('fresh, verified evidence drives the suggestion, with an explicit goal first', () => {
  const signals = new Map([
    ['desk', { key: 'desktop', shots: 47, files: 70 }],
    ['inbox', { key: 'downloads', files: 14 }],
    ['docs', { key: 'documents', projects: 3 }]
  ]);
  const pick = firstSuggestion({}, rows, signals);
  assert.equal(pick.ws, desktop);
  assert.match(pick.reason, /47 of the 70/);
  assert.equal(firstSuggestion({ mandate: 'Help with tomorrow.' }, rows, signals).kind, 'goal');
  assert.equal(firstSuggestion({}, [downloads, docs], signals).ws, docs);
  signals.set('inbox', { key: 'downloads', files: 86 });
  assert.equal(firstSuggestion({}, rows.toReversed(), signals).ws, downloads);
  assert.equal(firstSuggestion({}, [desktop], new Map()).ws, desktop);
  assert.equal(firstSuggestion({}, rows, new Map()).kind, 'day');
  const quiet = new Map([['desk', { key: 'desktop', files: 8, shots: 0 }]]);
  assert.equal(firstSuggestion({}, [desktop], quiet).kind, 'day');
  assert.equal(firstSuggestion({}, [downloads, desktop, { id: 'writing' }], quiet).kind, 'day');
  assert.equal(firstSuggestion({}, [], new Map()).kind, 'day');
  assert.equal(firstSuggestion({ mandate: 'Make a plan' }, [], new Map()).kind, 'goal');
  assert.equal(
    firstSuggestion({ focus_areas: ['help_with_email'] }, rows, new Map()).kind,
    'email'
  );
  assert.equal(
    firstSuggestion({}, rows, new Map([['desk', { key: 'downloads', shots: 47, files: 70 }]])).kind,
    'day'
  );
});

test('first steps keeps counts only for an available root in a completed scan', async t => {
  const row = {
    key: 'desktop',
    review: 'ok',
    path: 'private',
    screenshots: 17,
    loose_files: 23,
    files: ['secret']
  };
  let end = '';
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(JSON.stringify({ scan: { end }, folders: [row] }) + '\n')
  );
  const scan = async () => (await scanWorkspaceHints('hq', undefined, () => {})).roots[0];
  const known = await scan();
  assert.deepEqual(known.observation, { key: 'desktop', files: 23, shots: 17, projects: 0 });
  assert.doesNotMatch(JSON.stringify(known), /private|secret/);
  for (end of ['limit', 'stopped']) assert.equal((await scan()).observation, undefined);
  end = '';
  row.workspace_id = 'pre-existing';
  assert.equal((await scan()).observation, undefined);
});

test('only a live Desktop anchor can be targeted and a transition is one shot', t => {
  assert.deepEqual(desktopIdentity(desktop), { id: 'desk', link: 'link', manager: '' });
  assert.equal(desktopIdentity({ ...desktop, root: { key: 'documents' } }), null);
  assert.equal(desktopIdentity({ ...desktop, shared_data: {} }), null);
  let value;
  const old = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: () => value,
      removeItem: () => {
        value = null;
      }
    }
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'sessionStorage', old);
    else delete globalThis.sessionStorage;
  });
  value = JSON.stringify({ hq: 'hq', expires: Date.now() - 500 });
  assert.equal(takeTransition('open'), null);
  value = JSON.stringify({ hq: 'hq', expires: Date.now() + 5000 });
  assert.equal(takeTransition('open').hq, 'hq');
  assert.equal(takeTransition('open'), null);
});

test('older, recent and kept reviews do not include projects or unrelated entries', () => {
  const old = { capture: true, group: 'Screenshots' },
    recent = { capture: true, group: '' },
    pinned = { ...old, kept: true };
  assert.deepEqual(
    screenshotTabs([old, recent, pinned, { ...old, work_id: 'active' }, { folder: {} }, {}]),
    {
      Older: [old],
      Recent: [recent],
      Kept: [pinned]
    }
  );
});
test('summary counts successful outcomes and only reverses confirmed returns', () => {
  const ledger = screenshotReceipt();
  const view = { status: 'Clear', rows: [{ capture: true, kept: true }, { capture: true }] };
  assert.equal(ledger.totals({ ...view, rows: [], grouped_captures: 1 }).left, 1);
  const items = [{ path: 'one' }];
  ledger.record({ action: 'keep', items }, { message: 'Choice saved.' });
  ledger.record(
    { action: 'move' },
    {
      undo: { move_id: 'same' },
      outcomes: [{ result: 'moved' }, { result: 'moved' }, { result: 'stayed' }]
    }
  );
  assert.deepEqual(ledger.totals(view), { moved: 2, kept: 1, trashed: 0, left: 2 });
  ledger.record({ move_id: 'same' }, { outcomes: [{ result: 'back' }, { result: 'refused' }] });
  assert.equal(ledger.undo, null);
  ledger.record({ action: 'trash' }, { outcomes: [{ result: 'moved' }, { result: 'stayed' }] });
  ledger.record({ action: 'unkeep', items }, { message: 'Choice saved.' });
  assert.deepEqual(ledger.totals(view), { moved: 1, kept: 0, trashed: 1, left: 2 });
  for (const status of ['Unavailable', 'Check incomplete'])
    assert.equal(ledger.totals({ ...view, status }).left, null);
});
