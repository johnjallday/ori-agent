import { openWorkspaceAction } from './helpers/workspace-action';
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { confirmReviewedCreation } from './helpers/confirm-reviewed-creation';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { choiceInventory, arrivalState } from './helpers/workspace-choice-state';
import { installLocalCdn } from './helpers/offline-cdn';
let base: string;
test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ request }) => {
  test.skip(!process.env.ORI_HQ_FIRST_VISIT_SANDBOX, 'requires isolated HOME');
  const home = await realpath(process.env.ORI_HQ_FIRST_VISIT_SANDBOX!);
  expect(home).toMatch(/\/ori-(?:demo|e2e)\.[^/]+$/);
  // A busy port can answer from a different installation. Prove the server's
  // HOME matches the fixture before freshGuidedHQ makes its first write.
  const root = (await (await request.get('/api/settings/workspace-root')).json())
    .default_workspace_root;
  expect(basename(root)).toBe('Ori Workspaces');
  expect(await realpath(dirname(root))).toBe(home);
  base = await freshGuidedHQ(request);
});

// These cases cover the reviewed manual fallback regardless of local model availability.
test.beforeEach(async ({ page }) => {
  await page.route('**/build-sessions/availability', route =>
    route.fulfill({ json: { available: false } })
  );
});

test('Documents workspace wizard reviews only on activation and resets on cancel', async ({
  page,
  request
}, info) => {
  test.setTimeout(60_000);
  const sandbox = process.env.ORI_HQ_FIRST_VISIT_SANDBOX;
  test.skip(!sandbox, 'requires an isolated home');
  const home = await realpath(sandbox!);
  expect(home).toMatch(/\/ori-(?:demo|e2e)\.[^/]+$/);
  const docs = join(home, 'Documents');
  await installLocalCdn(page);
  const button = page.locator('#cockpitCreateWorkspaceBtn');
  const modal = page.locator('#addFolderModal');
  const path = modal.locator('#workspaceAnchorPath');
  const checks: string[] = [];
  page.on('request', r => {
    if (r.url().includes('/anchor/check?known=')) checks.push(r.url());
  });
  async function start(repeatActivation = false) {
    await page.goto(base + '?mode=details');
    const card = page.locator('[data-hq-firstvisit]');
    if (checks.length) await page.getByRole('button', { name: 'Quests', exact: true }).click();
    // The Quests panel's folder quest goes straight to Home's Add folder (D8).
    const suggestion = card.getByRole('button', { name: /Show your assistant a folder/ });
    await expect(suggestion).toContainText('On Home, choose Add folder.');
    const count = checks.length;
    await suggestion.click();
    await expect(button).toBeFocused();
    expect(checks).toHaveLength(count);
    if (repeatActivation) {
      await button.evaluate(el => {
        el.click();
        el.click();
      });
    } else await button.click();
    await expect(page.locator('#hqWorkspaceHint')).toBeHidden();
    await expect(button).toHaveCSS('animation-name', 'none');
    await expect(page.locator('.modal-backdrop')).toHaveCount(1);
    await expect(modal.locator('#workspaceFolderModeAnchored')).toBeChecked();
    await expect(modal.locator('#folderNameInput')).toBeEditable();
  }
  await start();
  await expect(modal.locator('#workspaceAnchorStatus')).toContainText(
    'Documents could not be located'
  );
  await expect(modal.locator('#workspaceAnchorChoose')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await mkdir(docs, { mode: 0o750 });
  // Simulate Files being unavailable; all workspace reads/writes stay real.
  await page.route('**/api/file-search/**', route => route.fulfill({ status: 503 }));
  await start(true);
  await expect(path).toHaveValue(docs);
  await expect(path).toBeEditable();
  await expect(modal.locator('#workspaceSearchConsent')).not.toBeChecked();
  await expect(modal).toHaveCSS('opacity', '1');
  await path.scrollIntoViewIfNeeded();
  await page.locator('#wizardNextBtn').click();
  const role = modal.locator('#workspaceRoleRoster [data-role-id="manager"]');
  await expect(role.locator('.ws-role-row__label')).toHaveText('Documents Manager');
  const archivist = 'img[src*="/research-archivist/"]';
  await expect(role.locator(archivist)).toBeVisible();
  await page.screenshot({ path: info.outputPath('documents-team.png'), animations: 'disabled' });
  await page.locator('#wizardNextBtn').click();
  const review = modal.locator('#workspaceCreationReviewPanel');
  await expect(review).toContainText('Documents Manager');
  await expect(review.locator(archivist)).toBeVisible();
  await expect(review).toContainText(docs);
  await page.screenshot({ path: info.outputPath('documents-review.png'), animations: 'disabled' });
  await review.getByRole('button', { name: 'Edit team' }).click();
  await modal.getByRole('checkbox', { name: 'Create without agents' }).check();
  await page.locator('#wizardNextBtn').click();
  await expect(review).toContainText('No agents will be created or attached.');
  await page.screenshot({ path: info.outputPath('documents-opt-out.png') });
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await openWorkspaceAction(page);
  await expect(modal.locator('#workspaceFolderModeManaged')).toBeChecked();
  await expect(path).toHaveValue('');
  await page.locator('#wizardNextBtn').click();
  await modal.locator('#folderNameInput').fill('Documents');
  await page.locator('#wizardNextBtn').click();
  await expect(role.locator('.ws-role-row__label')).toHaveText('Manager');
  await expect(role).toContainText('Documents Manager');
  await page.screenshot({ path: info.outputPath('ordinary-blank.png') });
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await start();
  await expect(path).toHaveValue(docs);
  await modal.locator('#folderNameInput').fill('Document shelves');
  await modal.locator('#wizardNextBtn').click();
  await expect(role.locator('.ws-role-tag__name')).toHaveText('Documents Manager');
  await modal.locator('#wizardNextBtn').click();
  const confirmed = page.waitForResponse(
    r => r.request().method() === 'POST' && /create-operations\/[^/]+\/confirm$/.test(r.url())
  );
  await confirmReviewedCreation(page);
  const result = await confirmed;
  expect(result.ok(), await result.text()).toBe(true);
  const { id: existingId, folder_slug: slug } = (await result.json()).folder;
  await expect(modal).toBeHidden();
  await page.locator('#toastContainer').getByRole('button', { name: 'Open workspace' }).click();
  const current = async () => (await request.get(`/api/workspaces/${existingId}`)).json();
  const ws = await current();
  expect(ws.name).toBe('Document shelves');
  expect(ws.anchor.path).toBe(docs);
  expect(ws.agent_instances).toEqual([
    expect.objectContaining({
      name: 'Documents Manager',
      role_id: 'manager',
      role_source: 'created',
      entry_point: true
    })
  ]);
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', existingId);
  await page.locator('#personalAssistantLauncher').click();
  await expect(page.locator('#personalAssistantPanelTitle')).toHaveText('Documents Manager');
  await expect(page.locator('#personalAssistantPanelAvatar').locator(archivist)).toBeVisible();
  await expect(page.locator('#personalAssistantModelSettings')).toHaveAttribute(
    'href',
    `/workspaces/${slug}?editAgentModel=Documents+Manager`
  );
  await page.screenshot({ path: info.outputPath('manager-chat.png') });
  await page.locator('#personalAssistantClose').click();
  await expect(page.locator('#personalAssistantPanel')).toBeHidden();
  // Linking Documents as a workspace is showing Ori a folder: the quest is done
  // on the server and folded under "done" in both panels (quests-one-list FR21).
  await page.goto(base + '?mode=details');
  await page.getByRole('button', { name: 'Quests', exact: true }).click();
  const panel = page.locator('[data-hq-firstvisit]');
  await expect(panel.getByRole('button', { name: /Show your assistant a folder/ })).toHaveCount(0);
  await panel
    .locator('[data-hq-firstvisit-action="toggle-done"][data-hq-section="firsts"]')
    .click();
  await expect(panel).toContainText('Done: Show your assistant a folder');
  // A returning visit through the guide still finds the existing workspace. The
  // quest is listed open here only to reach the guide again.
  await listFolderQuestOpen(page);
  await start(false);
  await expect(modal.locator('#workspaceAnchorOpenExisting')).toBeVisible();
  await expect(path).toHaveValue(docs);
  expect(checks).toHaveLength(4);
  await modal.locator('#workspaceAnchorOpenExisting').click();
  await assertVisited(page, existingId, info);
  expect((await current()).agent_instances).toEqual(ws.agent_instances);
  expect(await readdir(docs)).toEqual([]);
});

// Lists the folder quest as open in the Quests panel. Tests here share one
// server, and an earlier one finishes the quest by linking Documents; these
// tests drive the guide the quest leads to, not the quest's own state.
async function listFolderQuestOpen(page: Page) {
  await page.route('**/api/progression', route =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            missions: [
              {
                id: 'pa-show-folder',
                title: 'Show your assistant a folder',
                status: 'available',
                section: 'firsts',
                action_url: '/?quest=show-folder',
                reward_craft: 7
              }
            ]
          }
        })
      : route.fallback()
  );
}

async function assertVisited(page: Page, id: string, info: TestInfo) {
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', id);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys(localStorage).some(k => k.startsWith('ori.hq.workspaceVisit.'))
      )
    )
    .toBe(true);
  await page.screenshot({ path: info.outputPath('actual-workspace.png'), animations: 'disabled' });
  await page.goto(base + '?mode=details');
  await page.reload();
  await page.getByRole('button', { name: 'Quests', exact: true }).click();
  // No browser flag decides a quest is done any more (quests-one-list FR1): the
  // panel shows the server's list, which says nothing about this visit.
  await expect(page.locator('[data-hq-firstvisit]')).toContainText('Things to try');
  await expect(page.locator('[data-hq-firstvisit]')).not.toContainText(
    'You opened your chosen workspace'
  );
  await expect(page.locator('[data-guided-receipt]')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('completed.png'), animations: 'disabled' });
}

for (const staffed of [false, true]) {
  test(`guided ${staffed ? 'staffed' : 'agentless'} creation offers the reviewed replacement folder without blocking New Workspace`, async ({
    page,
    request
  }, info) => {
    const sandbox = process.env.ORI_HQ_FIRST_VISIT_SANDBOX;
    test.skip(!sandbox, 'requires isolated HOME');
    const home = await realpath(sandbox!);
    expect(home).toMatch(/\/ori-(?:demo|e2e)\.[^/]+$/);
    await mkdir(join(home, 'Documents'), { recursive: true, mode: 0o750 });
    const name = staffed ? 'Reviewed letters' : 'Reviewed shelves';
    const other = join(home, name);
    await mkdir(other, { mode: 0o750 });
    await writeFile(join(other, 'letter.txt'), 'Original letter.\n', { mode: 0o600 });
    const before = await choiceInventory(request, home);
    await installLocalCdn(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
    await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
    const implicit: string[] = [],
      confirms: string[] = [];
    page.on('request', r => {
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method())) return;
      const path = new URL(r.url()).pathname;
      if (/\/create-operations\/[^/]+\/confirm$/.test(path)) confirms.push(path);
      if (
        /\/folder-agent(?:\/|$)|\/file-search\/(sources|scan)|\/hire$|\/api\/chat$|\/mission\/run|\/(tool-grants|mcp-bindings)(?:\/|$)/.test(
          path
        )
      )
        implicit.push(path);
    });
    await listFolderQuestOpen(page);
    await page.goto(base + '?mode=details');
    const card = page.locator('[data-hq-firstvisit]');
    // The Quests panel's folder quest goes straight to Home's Add folder.
    await card.getByRole('button', { name: /Show your assistant a folder/ }).click();
    const button = page.locator('#cockpitCreateWorkspaceBtn');
    await expect(button).toBeFocused();
    await page.screenshot({ path: info.outputPath('hint.png') });
    await button.press('Enter');
    const path = page.locator('#workspaceAnchorPath');
    await expect(path).toHaveValue(join(home, 'Documents'));
    await path.fill(other);
    await path.blur();
    await expect(page.locator('#workspaceAnchorStatus')).toBeHidden();
    await page.locator('#folderNameInput').fill(name);
    await page.screenshot({ path: info.outputPath('replacement-review.png') });
    await page.locator('#wizardNextBtn').click();
    if (staffed) {
      const role = page.locator('#workspaceRoleRoster [data-role-id="manager"]');
      await role.getByRole('button', { name: 'Clear Documents Manager' }).click();
      await role.getByRole('button', { name: 'Create an agent for Documents Manager' }).click();
      await expect(page.locator('#agentSystemPrompt')).toHaveValue(
        /this workspace's Documents Manager/
      );
      await page.locator('#agentName').fill('Letters Archivist');
      await page
        .locator('#agentCreateAppearanceHost')
        .getByRole('radio', { name: /^Generated/ })
        .check();
      await page
        .locator('#agentSystemPrompt')
        .fill('Help me review the letters in this workspace.');
      await page.locator('#createAgentBtn').click();
      await expect(role.locator('.ws-role-tag__name')).toHaveText('Letters Archivist');
    } else await page.getByRole('checkbox', { name: 'Create without agents' }).check();
    await page.locator('#wizardNextBtn').click();
    const review = page.locator('#workspaceCreationReviewPanel');
    await expect(review).toContainText(other);
    if (staffed) {
      await expect(review.locator('.agent-avatar--generated')).toBeVisible();
      await page.screenshot({ path: info.outputPath('manager-generated-review.png') });
    }
    await expect(review).toContainText(
      staffed ? 'Letters Archivist' : 'No agents will be created or attached.'
    );
    await review.getByRole('button', { name: 'Use automatic placement', exact: true }).click();
    const confirmation = page.waitForResponse(
      r => r.request().method() === 'POST' && r.url().endsWith('/confirm')
    );
    await review.getByRole('button', { name: 'Create workspace', exact: true }).click();
    const id = (await (await confirmation).json()).folder.id;
    const open = page.locator('#toastContainer').getByRole('button', { name: 'Open workspace' });
    await expect(open).toBeVisible();
    const ws = await (await request.get(`/api/workspaces/${id}`)).json();
    expect(ws.anchor.path).toBe(other);
    const bindings = ws.agent_instances || [];
    expect(bindings).toHaveLength(staffed ? 1 : 0);
    if (staffed)
      expect(bindings[0]).toMatchObject({
        role_id: 'manager',
        name: 'Letters Archivist',
        role_source: 'created',
        entry_point: true
      });
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).some(k => k.startsWith('ori.hq.workspaceVisit.'))
      )
    ).toBe(false);
    // A second creation starts at Blueprint, not at the Documents receipt.
    await openWorkspaceAction(page);
    await expect(page.locator('#wizardStep1')).toBeVisible();
    await expect(review).toBeHidden();
    await page.keyboard.press('Escape');
    await open.click();
    await assertVisited(page, id, info);
    expect(implicit).toEqual([]);
    expect(confirms).toHaveLength(1);
    const after = await choiceInventory(request, home);
    expect(after.hires).toEqual(before.hires);
    expect(after.sources).toEqual(before.sources);
    expect(after.workspaces).toEqual([...before.workspaces, id].sort());
    const reopened = await (await request.get(`/api/workspaces/${id}`)).json();
    expect(reopened.anchor).toEqual(ws.anchor);
    expect(reopened.agent_instances || []).toEqual(bindings);
    expect(await arrivalState(request, id)).toMatchObject({
      roles: 1,
      filled: staffed ? 1 : 0,
      goalRuns: 0,
      pending: false,
      inFlight: false
    });
    expect(await readdir(other)).toEqual(['letter.txt']);
    expect(await readFile(join(other, 'letter.txt'), 'utf8')).toBe('Original letter.\n');
  });
}
