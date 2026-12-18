import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { confirmReviewedCreation } from './helpers/confirm-reviewed-creation';

const SHOTS = 'tasks/screenshots/workspace-team-readiness';
const RUN = Date.now().toString(36);
const createdWorkspaceIds: string[] = [];

function cardByLabel(page: Page, label: string) {
  return page.locator('#templatePicker .workspace-template-card').filter({
    has: page.locator('.workspace-template-card-label', { hasText: new RegExp(`^${label}$`) })
  });
}

async function openCreateModal(page: Page) {
  await page.evaluate(() => {
    const element = document.getElementById('addFolderModal');
    // @ts-expect-error bootstrap is a page global
    window.bootstrap.Modal.getOrCreateInstance(element).show();
  });
  await expect(page.locator('#addFolderModal')).toBeVisible();
  await expect(cardByLabel(page, 'Blank')).toBeVisible();
}

async function savedAgentNames(request: APIRequestContext) {
  const response = await request.get('/api/agents/dashboard/list?sort_by=name&order=asc');
  expect(response.ok(), await response.text()).toBe(true);
  const body = await response.json();
  const agents = Array.isArray(body) ? body : body.agents || [];
  return agents.map((agent: { name?: string }) => String(agent.name || ''));
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  mkdirSync(SHOTS, { recursive: true });
});

test.afterAll(async ({ request }) => {
  for (const id of createdWorkspaceIds) {
    await request.delete(`/api/workspaces/${id}?confirm=true`).catch(() => {});
  }
});

test.beforeEach(async ({ page }) => {
  await page.request.post('/api/onboarding/skip').catch(() => {});
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  await page.goto('/workspaces');
});

test('Blank starts with a manager of its own and creates it with the workspace', async ({
  page,
  request
}) => {
  const workspaceName = `Manager Readiness ${RUN}`;
  await openCreateModal(page);
  await cardByLabel(page, 'Blank').click();
  await page.locator('#wizardNextBtn').click();
  await expect(page.locator('#wizardStep2')).toBeVisible();
  await page.locator('#folderNameInput').fill(workspaceName);
  await page.locator('#wizardNextBtn').click();
  await expect(page.locator('#wizardStep3')).toBeVisible();
  // The manager slot is filled by default, so the Team step is complete.
  await expect(page.locator('#wizardStep3')).toContainText('Manager');
  await expect(page.locator('#wizardStep3')).toContainText(`${workspaceName} Manager`);
  await expect(page.locator('#wizardNextBtn')).toBeEnabled();
  await page.screenshot({ path: `${SHOTS}/blank-manager-default.png`, fullPage: true });
  await page.locator('#wizardNextBtn').click();

  const material = page.waitForRequest(
    request =>
      new URL(request.url()).pathname === '/api/workspaces/create-operations' &&
      request.method() === 'POST'
  );
  const created = page
    .waitForResponse(
      response =>
        /\/api\/workspaces\/create-operations\/[^/]+\/confirm$/.test(
          new URL(response.url()).pathname
        ) && response.request().method() === 'POST'
    )
    .then(async response => ({ response, body: await response.json() }));
  await confirmReviewedCreation(page, true);
  const { response, body } = await created;
  expect(response.ok(), JSON.stringify(body)).toBe(true);
  const requestBody = (await material).postDataJSON().request;
  expect(requestBody).not.toHaveProperty('guided_purpose');
  expect(requestBody.role_staffing).toEqual([
    expect.objectContaining({
      role_id: 'manager',
      mode: 'create',
      name: `${workspaceName} Manager`
    })
  ]);
  createdWorkspaceIds.push(body.folder.id);
  const names = (body.folder.agent_instances || []).map(
    (instance: { name?: string }) => instance.name
  );
  expect(names).toEqual([`${workspaceName} Manager`]);
  expect(await savedAgentNames(request)).toContain(`${workspaceName} Manager`);
});

test('Blank creates agentless only after the explicit choice', async ({ page }) => {
  await openCreateModal(page);
  await cardByLabel(page, 'Blank').click();
  await page.locator('#wizardNextBtn').click();
  await expect(page.locator('#wizardStep2')).toBeVisible();
  await page.locator('#folderNameInput').fill(`Agentless Readiness ${RUN}`);
  await page.locator('#wizardNextBtn').click();
  await expect(page.locator('#wizardStep3')).toBeVisible();
  // The default manager makes the step complete; no agents needs a choice.
  await expect(page.locator('#wizardNextBtn')).toBeEnabled();

  await page.locator('#workspaceBlankAgentlessToggle').check();
  await expect(page.locator('#wizardNextBtn')).toBeEnabled();
  await expect(page.locator('#workspaceTeamIssues')).toContainText(
    'Chat and agent work require adding one later'
  );
  await page.locator('#wizardNextBtn').click();
  await expect(page.locator('#workspaceCreationReviewPanel')).toContainText(
    'No agents will be created or attached.'
  );

  const material = page.waitForRequest(
    request =>
      new URL(request.url()).pathname === '/api/workspaces/create-operations' &&
      request.method() === 'POST'
  );
  const created = page
    .waitForResponse(
      response =>
        /\/api\/workspaces\/create-operations\/[^/]+\/confirm$/.test(
          new URL(response.url()).pathname
        ) && response.request().method() === 'POST'
    )
    .then(async response => ({ response, body: await response.json() }));
  await confirmReviewedCreation(page, true);
  const { response, body } = await created;
  expect(response.ok(), JSON.stringify(body)).toBe(true);
  const requestBody = (await material).postDataJSON().request;
  expect(requestBody.team_intent).toEqual(
    expect.objectContaining({ version: 1, mode: 'agentless' })
  );
  expect(requestBody.role_staffing).toEqual([]);
  createdWorkspaceIds.push(body.folder.id);
  expect(body.folder.agent_instances || []).toEqual([]);
});
