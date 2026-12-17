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
  assert.equal((room.match(/<button type="button"/g) || []).length, 3);
  assert.doesNotMatch(room, /Filing|cabinet/);
  for (const label of ['Reading desk', 'Shelves', 'Notice board']) assert.ok(room.includes(label));
});

import { passageLabel, libraryScope } from './documents-library-desk.js';
import { relatedCopies } from './documents-library-shelves.js';

test('citations retain the source version and original PDF page', () => {
  const doc = { id: 'object', path: 'private/title', version: 'digest' };
  assert.deepEqual(libraryScope({ id: 'source', epoch: 'grant' }, doc), {
    document: 'object',
    version: 'digest',
    source: 'source',
    epoch: 'grant'
  });
  assert.match(passageLabel({ page: 7, passage: 2, ocr: true }), /Page 7 · Passage 2 · OCR/);
  assert.equal(passageLabel({ passage: 3 }), 'Passage 3');
});
test('related copies stay suggestions and unrelated names stay separate', () => {
  assert.deepEqual(
    relatedCopies([
      { id: '1', related: 'Night Drive' },
      { id: '2', related: 'night drive' },
      { id: '3', related: 'Other booking' },
      { id: '4' }
    ]),
    [{ title: 'Night Drive', members: ['1', '2'] }]
  );
});

import { libraryProtection } from './documents-library-board.js';
test('backup claims require a recorded completion date, never a projection date', () => {
  const coverage = { state: 'covered', sentence: 'Folder covered.', as_of: '2026-12-11' };
  assert.match(libraryProtection(coverage), /unknown/);
  assert.match(libraryProtection({ ...coverage, last_completed_at: 'invalid' }), /unknown/);
  assert.match(
    libraryProtection({ ...coverage, last_completed_at: '2026-12-10T12:00:00Z' }),
    /Folder covered.*Last completed/
  );
});
