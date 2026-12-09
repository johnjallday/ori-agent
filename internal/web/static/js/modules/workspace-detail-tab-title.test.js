// The browser tab reads "<Workspace name> - Ori Agent" and follows a rename
// (workspace-first-run-polish 3.0). The server draws the same words first.
//   node --test internal/web/static/js/modules/workspace-detail-tab-title.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';

global.window = { workspaceDetail: null };
global.document = { getElementById: () => null, title: 'Workspace - Ori Agent' };
// Drawing the header also asks for the workspace tree; nothing here needs it.
global.fetch = async () => ({ ok: true, json: async () => ({ workspaces: [] }) });

const { WorkspaceDetailPage, workspaceTabTitle } = await import('./workspace-detail.js');

test('the tab title is the workspace name, or the generic title without one', () => {
  assert.equal(workspaceTabTitle('Music Production'), 'Music Production - Ori Agent');
  assert.equal(
    workspaceTabTitle('  Tom & "Jerry\'s" <Mix>  '),
    'Tom & "Jerry\'s" <Mix> - Ori Agent'
  );
  assert.equal(workspaceTabTitle(''), 'Workspace - Ori Agent');
  assert.equal(workspaceTabTitle(undefined), 'Workspace - Ori Agent');
});

test('drawing the workspace, and drawing it again after a rename, sets the tab title', async () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.elements = {};
  page.renderWorkspaceTags = () => {};
  page.workspace = { id: 'workspace-1', name: 'Music Production', folder_slug: 'music-production' };
  await page.renderWorkspaceInfo();
  assert.equal(document.title, 'Music Production - Ori Agent');

  page.workspace.name = 'Album Five';
  await page.renderWorkspaceInfo();
  assert.equal(document.title, 'Album Five - Ori Agent');
});
