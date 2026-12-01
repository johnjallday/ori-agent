import { expect, test } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';

// Run against an isolated demo server. No provider requests are needed.
test('a missing Manager opens setup instead of the workspace, including from a bookmark', async ({
  page,
  request
}) => {
  const name = `Manager setup ${Date.now()}`;
  const plan = await request.post('/api/workspaces/template-agent-plan', {
    data: { blank: true, workspace_name: name }
  });
  expect(plan.ok()).toBe(true);
  const created = await request.post('/api/workspaces', {
    data: {
      name,
      blank: true,
      create_template_agents: false,
      team_intent: { version: 1, mode: 'agentless', plan_revision: (await plan.json()).revision },
      role_staffing: []
    }
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { folder } = await created.json();
  try {
    const bookmark = `/workspaces/${folder.folder_slug}/plans`;
    await installLocalCdn(page);
    await page.goto(bookmark);
    const modal = page.locator('#addAgentModal');
    await expect(modal).toBeVisible();
    await expect(modal.getByRole('heading')).toContainText('Create an agent for Manager');
    await expect(modal.locator('#agentName')).toHaveValue(`${name} Manager`);
    await expect(modal.locator('#agentName')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await expect(page.getByRole('button', { name: 'Set up Manager' })).toBeFocused();
    await expect(page.getByRole('link', { name: 'Back to Home' })).toBeVisible();
    await expect(page.locator('#workspaceCommandView')).toHaveCount(0);
    await page.getByRole('button', { name: 'Set up Manager' }).click();
    await modal.locator('#agentName').fill('');
    await modal.getByRole('button', { name: 'Create and fill role' }).click();
    await expect(modal).toBeVisible();
    await expect(page.locator('#workspaceCommandView')).toHaveCount(0);
    await modal.locator('#agentName').fill(`${name} Lead`);
    await modal.getByRole('button', { name: 'Create and fill role' }).click();
    await expect(page.locator('#managerSetupAction')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${bookmark}$`));
    await page.goto(`/workspaces/${folder.folder_slug}`);
    await expect(page.locator('#workspaceCommandView')).toBeVisible();
    await expect(page.locator('#addAgentModal')).toBeHidden();
  } finally {
    await request.delete(`/api/workspaces/${folder.id}?confirm=true`);
  }
});
