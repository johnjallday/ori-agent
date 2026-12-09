// A hire shows the chosen face at once (workspace-first-run-polish 2.0). The
// face is drawn from the saved agent's profile (the workspace's own copy wins,
// else the agent catalog), and both are read once as the page loads. These
// tests pin when they are read again.
//   node --test internal/web/static/js/modules/workspace-detail-agent-faces.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';

global.window = { workspaceDetail: null };
global.document = { getElementById: () => null, hidden: false };

const { WorkspaceDetailPage } = await import('./workspace-detail.js');

// A page whose two profile reads are counted and filled from `saved`.
function pageWith({ agents = [], saved = {}, workspaceCopies = {} } = {}) {
  const page = new WorkspaceDetailPage('workspace-1');
  const reads = { catalog: 0, snapshots: 0, repaints: 0 };
  page.workspace = { id: 'workspace-1', agents };
  page.agentCatalogLoaded = true;
  page.renderAgentGroups = () => {};
  page.repaintCommanderFaces = () => {
    reads.repaints += 1;
  };
  page.loadAgentCatalog = async () => {
    reads.catalog += 1;
    await Promise.resolve();
    page.agentIndex = new Map(
      Object.entries(saved).map(([name, appearance]) => [name.toLowerCase(), { name, appearance }])
    );
  };
  page.loadWorkspaceAgentSnapshots = async () => {
    reads.snapshots += 1;
    page.workspaceAgentProfiles = new Map(
      Object.entries(workspaceCopies).map(([name, appearance]) => [
        name.toLowerCase(),
        { name, appearance }
      ])
    );
  };
  return { page, reads };
}

const character = { mode: 'character', character: { catalog_id: 'project-coordinator' } };

test('an agent the page has no profile for is read once, then drawn from its saved face', async () => {
  const { page, reads } = pageWith({
    agents: ['Music Production Manager'],
    saved: { 'Music Production Manager': character }
  });
  assert.equal(page.getAgentProfile('Music Production Manager'), null);

  assert.equal(await page.loadMissingAgentProfiles(), true);
  assert.deepEqual(reads, { catalog: 1, snapshots: 1, repaints: 1 });
  assert.equal(page.getAgentProfile('Music Production Manager').appearance, character);

  // Known now: a later workspace read costs nothing.
  assert.equal(await page.loadMissingAgentProfiles(), false);
  assert.equal(reads.catalog, 1);
});

test('an agent that really has no profile is tried once, never in a loop', async () => {
  const { page, reads } = pageWith({ agents: ['Ghost'] });
  assert.equal(await page.loadMissingAgentProfiles(), true);
  assert.equal(await page.loadMissingAgentProfiles(), false);
  assert.equal(await page.loadMissingAgentProfiles(), false);
  assert.equal(reads.catalog, 1);
});

test('nothing is read before the first catalog read settles, or after it failed', async () => {
  const { page, reads } = pageWith({ agents: ['Atlas'] });
  page.agentCatalogLoaded = false;
  assert.equal(await page.loadMissingAgentProfiles(), false);
  page.agentCatalogLoaded = true;
  page.agentCatalogLoadFailed = true;
  assert.equal(await page.loadMissingAgentProfiles(), false);
  assert.equal(reads.catalog, 0);
});

test("the workspace's own copy still wins over a same-named saved agent", async () => {
  const own = { mode: 'uploaded', image_url: '/own.png' };
  const { page } = pageWith({
    agents: ['Atlas'],
    saved: { Atlas: character },
    workspaceCopies: { Atlas: own }
  });
  await page.refreshAgentProfiles();
  assert.equal(page.getAgentProfile('Atlas').appearance, own);
});

test('a hire and the workspace read it causes share one profile read', async () => {
  const { page, reads } = pageWith({ agents: ['Atlas'], saved: { Atlas: character } });
  await Promise.all([page.refreshAgentProfiles(), page.loadMissingAgentProfiles()]);
  assert.deepEqual([reads.catalog, reads.snapshots], [1, 1]);
  // Once settled, the next refresh reads again.
  await page.refreshAgentProfiles();
  assert.equal(reads.catalog, 2);
});

test('a tab shown again re-reads its team and faces only when the roster holders changed', async () => {
  const { page, reads } = pageWith({ agents: [] });
  let workspaceReads = 0;
  page.loadWorkspace = async () => {
    workspaceReads += 1;
  };
  const roster = name => ({
    roles: [{ role_id: 'manager', agent: name ? { name } : null }]
  });
  let next = roster('');
  window.workspaceCommand = {
    roleRoster: roster(''),
    mountRoleRoster() {},
    refresh() {},
    async loadRoleRoster() {
      this.roleRoster = next;
      return next;
    }
  };
  try {
    await page.rereadTeamOnReturn();
    assert.deepEqual([workspaceReads, reads.catalog], [0, 0], 'nothing changed');

    // Hired in another tab.
    next = roster('Music Production Manager');
    await page.rereadTeamOnReturn();
    assert.deepEqual([workspaceReads, reads.catalog], [1, 1]);
  } finally {
    delete window.workspaceCommand;
  }
});
