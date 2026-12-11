import assert from 'node:assert/strict';
import { test } from 'node:test';
import { libraryRoom, openDocumentsLibrary } from './documents-library.js';
import { WorkspaceCommandView } from './workspace-command.js';

test('only the assigned librarian gets a library map action and keeps the saved report', () => {
  globalThis.document = { getElementById: () => null };
  const view = new WorkspaceCommandView(null);
  view.page = {
    workspace: {},
    tasks: [],
    documentsManager: { name: 'Mira', savedAction: 'First-look report' }
  };
  const menu = name => view.renderMapAgentCommandMenu({ name, encodedName: name }, null);
  assert.match(menu('Mira'), /data-map-library/);
  assert.match(menu('Mira'), /data-map-documents-review/);
  assert.match(menu('Mira'), /data-map-documents-manager/);
  assert.doesNotMatch(menu('Documents Manager'), /data-map-library/);
  view.page.documentsManager = null;
  assert.doesNotMatch(menu('Mira'), /data-map-library/);
  assert.equal(openDocumentsLibrary(view.page), undefined);
});

test('each place has a keyboard control with visible action text', () => {
  const room = libraryRoom();
  assert.equal((room.match(/<button type="button"/g) || []).length, 4);
  for (const label of ['Reading desk', 'Shelves', 'Filing cabinet', 'Notice board'])
    assert.ok(room.includes(label));
});
