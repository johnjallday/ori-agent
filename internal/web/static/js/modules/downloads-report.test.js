import test from 'node:test';
import assert from 'node:assert/strict';
import { askingRows } from './downloads-answer.js';
import { downloadResultText } from './downloads-report.js';
import { loadLinkedPage } from './home-tree-sources.js';
import { WorkspaceFilesView } from './workspace-files-view.js';

test('the report count and the press use Files order; only the first 200 current selections ask', async () => {
  const root = { id: 'w/l/d', workspaceId: 'w', kind: 'linked', meta: { dirId: 'd', path: '' } };
  const entry = n => ({
    path: `File ${n}.pdf`,
    name: `File ${n}.pdf`,
    kind: 'file',
    asks: true,
    move_selection: `signed-${n}`,
    suggest_folders: true
  });
  let entries = Array.from({ length: 204 }, (_, i) => entry(204 - i));
  const fetchImpl = async url => {
    assert.equal(url, '/api/workspaces/w/directories/d/asking-files');
    return new Response(JSON.stringify({ entries, source_name: 'Downloads' }));
  };
  const report = askingRows((await loadLinkedPage(root, { asking: true, fetchImpl })).rows);
  assert.equal(report.length, 204);
  assert.deepEqual(
    report.slice(0, 6).map(r => r.label),
    [1, 2, 3, 4, 5, 6].map(i => entry(i).name)
  );
  entries = [entry(0), ...entries.filter(e => e.name !== 'File 1.pdf')];
  const status = {};
  const view = new WorkspaceFilesView({ querySelector: () => status }, { id: 'w' });
  view.controller = new AbortController();
  view.readLayout = async () => {};
  view.splitRoots = () => [root];
  view.scopedFetch = () => fetchImpl;
  view.paintTree = () => {
    view.rows = (view.sections.get(root.id)?.rows || []).map(r => ({ ...r, parent: root.id }));
  };
  view.paintPreview = () => {};
  let sent = 0;
  view.suggestFolders = (rows, trigger, place) => {
    sent++;
    assert.equal(place, 'chosen');
    assert.equal(rows.length, 200);
    assert.deepEqual(
      rows.map(r => r.meta.moveSelection),
      [0, ...Array.from({ length: 199 }, (_, i) => i + 2)].map(i => `signed-${i}`)
    );
  };
  await view.suggestAskingDownloads('d', 'chosen');
  assert.equal(sent, 1);
  assert.equal(view.picked.size, 200);
  entries = [];
  await view.suggestAskingDownloads('d', 'chosen');
  assert.equal(sent, 1);
  assert.equal(view.picked.size, 0);
  assert.equal(status.textContent, 'No loose files in Downloads now.');
});

test('a review result names the place, actual moves and leftovers', () => {
  for (const [moved, left, into, expected] of [
    [0, 11, 'Documents', 'No files moved · 11 left as they are'],
    [1, 1, 'Documents', '1 file moved to Documents · 1 left as it is'],
    [2, 0, '', '2 files moved into folders in Downloads'],
    [3, 0, 'Documents', '3 files moved to Documents']
  ])
    assert.equal(downloadResultText({ moved, left, into }, 'Downloads'), expected);
});
