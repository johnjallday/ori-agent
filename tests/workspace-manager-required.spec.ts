import { expect, test, type APIRequestContext } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';

// Run against an isolated demo server. No provider requests are needed.
async function createUnstaffedWorkspace(request: APIRequestContext, name: string) {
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
  return (await created.json()).folder;
}

test('a missing Manager opens setup instead of the workspace, including from a bookmark', async ({
  page,
  request
}) => {
  const name = `Manager setup ${Date.now()}`;
  const folder = await createUnstaffedWorkspace(request, name);
  try {
    const bookmark = `/workspaces/${folder.folder_slug}/plans`;
    await installLocalCdn(page);
    await page.goto(bookmark);
    const modal = page.locator('#addAgentModal');
    await expect(modal).toBeVisible();
    await expect(modal.getByRole('heading')).toContainText('Create an agent for Manager');
    await expect(modal.locator('#agentName')).toHaveValue(`${name} Manager`);
    await expect(modal.locator('#agentName')).toBeFocused();
    const changeCharacter = modal.getByRole('button', { name: 'Change character' });
    await changeCharacter.click();
    const picker = page.getByRole('dialog', { name: 'Choose a character' });
    await expect(picker).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(changeCharacter).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await expect(page.getByRole('button', { name: 'Set up Manager' })).toBeFocused();
    await expect(page.getByRole('link', { name: 'Back to Home' })).toBeVisible();
    await expect(page.locator('#workspaceCommandView')).toHaveCount(0);
    await page.getByRole('button', { name: 'Set up Manager' }).click();
    await expect(modal.getByRole('radio', { name: 'Character', exact: true })).toBeChecked();
    await modal.getByRole('radio', { name: 'Generated', exact: true }).check();
    await expect(modal.getByRole('img', { name: 'Preview: generated appearance' })).toBeVisible();
    await changeCharacter.click();
    await picker.getByRole('radio', { name: /Insight Researcher/ }).click();
    await picker.getByRole('button', { name: 'Choose character' }).click();
    await expect(modal.getByRole('img', { name: 'Preview: character art' })).toBeVisible();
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
    const roster = await request.get(`/api/workspaces/${folder.id}/roles`);
    expect((await roster.json()).roles.roles).toContainEqual(
      expect.objectContaining({
        role_id: 'manager',
        agent: expect.objectContaining({
          name: `${name} Lead`,
          appearance: expect.objectContaining({
            mode: 'character',
            character: expect.objectContaining({ catalog_id: 'insight-researcher' })
          })
        })
      })
    );
  } finally {
    await request.delete(`/api/workspaces/${folder.id}?confirm=true`);
  }
});

test('creating a Manager keeps the suggested character without opening the picker', async ({
  page,
  request
}) => {
  const name = `Default character ${Date.now()}`;
  const folder = await createUnstaffedWorkspace(request, name);
  try {
    await installLocalCdn(page);
    await page.goto(`/workspaces/${folder.folder_slug}`);
    const modal = page.locator('#addAgentModal');
    await expect(modal.locator('.appearance-source__title')).toHaveText(['Character', 'Generated']);
    await expect(modal.getByRole('radio', { name: 'Character', exact: true })).toBeChecked();
    const portrait = modal.getByRole('img', { name: 'Preview: character art' }).locator('img');
    const shown = await portrait.getAttribute('src');
    await modal.getByRole('button', { name: 'Create and fill role' }).click();
    await expect(page.locator('#managerSetupAction')).toHaveCount(0);
    const roster = await request.get(`/api/workspaces/${folder.id}/roles`);
    const [manager] = (await roster.json()).roles.roles;
    expect(manager.agent.appearance.mode).toBe('character');
    expect(shown).toContain(`/characters/${manager.agent.appearance.character.catalog_id}/`);
  } finally {
    await request.delete(`/api/workspaces/${folder.id}?confirm=true`);
  }
});
