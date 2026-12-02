import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FILING_ACTION_LABELS,
  FILING_PLOT_STATION,
  deferPlot,
  filingActionFor,
  filingFolders,
  filingPlotPanelHTML,
  filingPlotState,
  filingPlotVisible,
  filingRemoved,
  plotDeferred
} from './workspace-filing-plot.js';

const dir = (id, extra = {}) => ({
  id,
  name: id,
  path: `/Users/me/${id}`,
  source: 'reference',
  access: 'write',
  ...extra
});

test('Filing can sort a folder linked here that is present and not a workspace of its own', () => {
  assert.deepEqual(
    filingFolders([
      dir('Documents'),
      dir('own', { internal: true }),
      dir('away', { missing: true }),
      dir('fed', { on_map: true }),
      dir('legacy', { source: 'attachment' }),
      null
    ]).map(d => d.id),
    ['Documents']
  );
  assert.deepEqual(filingFolders(undefined), []);
});

test('the plot stands only while Filing can be added and was not removed or put off', () => {
  const base = {
    workspace: {},
    catalogItem: { installed: false },
    folders: [dir('Documents')],
    deferred: false
  };
  assert.equal(FILING_PLOT_STATION, 'filing-plot');
  assert.equal(filingPlotVisible(base), true);
  assert.equal(filingPlotVisible({ ...base, catalogItem: null }), false, 'catalog not read');
  assert.equal(filingPlotVisible({ ...base, catalogItem: { available: false } }), false);
  assert.equal(filingPlotVisible({ ...base, catalogItem: { installed: true } }), false);
  assert.equal(filingPlotVisible({ ...base, folders: [] }), false, 'no folder to sort');
  assert.equal(filingPlotVisible({ ...base, deferred: true }), false);
  const removed = {
    installed_capabilities: [{ id: 'file-janitor', removed_at: '2026-12-01T00:00:00Z' }]
  };
  assert.equal(filingRemoved(removed), true);
  assert.equal(filingPlotVisible({ ...base, workspace: removed }), false);
  assert.equal(filingRemoved({ installed_capabilities: [{ id: 'file-janitor' }] }), false);
});

test('Not now is remembered per workspace, and a storage failure is not fatal', () => {
  const store = new Map();
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(plotDeferred('ws-1', storage), false);
  deferPlot('ws-1', storage);
  assert.equal(plotDeferred('ws-1', storage), true);
  assert.equal(plotDeferred('ws-2', storage), false);
  const broken = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    }
  };
  assert.doesNotThrow(() => deferPlot('ws-1', broken));
  assert.equal(plotDeferred('ws-1', broken), false);
});

test('a linked folder’s row offers build, set up, open, or nothing', () => {
  const action = (catalogItem, managedReferenceId = '') =>
    filingActionFor({ catalogItem, managedReferenceId, dirId: 'Documents' });
  assert.equal(action(null), '');
  assert.equal(action({ available: false }), '');
  assert.equal(action({ installed: false }), 'build');
  assert.equal(action({ installed: true }), 'setup');
  assert.equal(action({ installed: true }, 'Documents'), 'open');
  assert.equal(action({ installed: true }, 'Inbox'), '', 'Filing sorts another folder');
  assert.equal(FILING_ACTION_LABELS.build, 'Build a Filing station');
});

test('the plot is an unbuilt depot that says so', () => {
  assert.deepEqual(filingPlotState(), {
    buildPart: 'foundation',
    sign: 'Not built',
    value: 'Not built',
    description: 'build it to sort the loose files in a linked folder'
  });
});

test('the panel names the folders, what happens next, and keeps the choice', () => {
  const folders = [dir('Documents'), dir('Inbox <2>')];
  const html = filingPlotPanelHTML({ folders, choice: 'Inbox <2>' });
  assert.match(html, /Build a Filing station/);
  assert.match(html, /Nothing moves until you press File/);
  assert.match(html, /agents can read it but not change it/);
  assert.match(html, /value="Inbox &lt;2&gt;"[^>]*checked/);
  assert.doesNotMatch(html, /value="Documents"[^>]*checked/);
  assert.match(html, /data-cmd-modal-action="filing-plot-build">Review station build/);
  assert.match(html, /data-cmd-modal-action="filing-plot-later">Not now/);
  assert.doesNotMatch(html, /role="alert"/);

  // With several folders none is chosen for the person; with one, it is.
  assert.doesNotMatch(filingPlotPanelHTML({ folders, choice: 'gone' }), /checked/);
  assert.match(
    filingPlotPanelHTML({ folders: [dir('Documents')], choice: '' }),
    /value="Documents"[^>]*checked/
  );
  // Busy disables both choices and says what is happening.
  const busy = filingPlotPanelHTML({ folders, choice: 'Documents', busy: true, error: 'No.' });
  assert.match(busy, /filing-plot-build" disabled>Adding Filing…/);
  assert.match(busy, /filing-plot-later" disabled>/);
  assert.match(busy, /role="alert">No\.</);
});
