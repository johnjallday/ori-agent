import { expect, test } from '@playwright/test';
import { prepareWorkspaceDemo } from './helpers/workspace-activation';
import { watchDesignModel } from './helpers/workspace-design-model';
import { recordsOnOverview } from './helpers/workspace-design-records';

test.skip(process.env.ORI_ACQUISITION_DEMO !== '1', 'Fresh disposable demo only');

test('review local data inside private records', async ({ page, request, baseURL }, info) => {
  test.setTimeout(180000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(?!8765)\d+$/.test(baseURL!)) throw Error('Use a fresh loopback demo');
  const marker = 'PRIVATE-ORCHID';
  const model = 'ori-discovery-test';
  const wire = await watchDesignModel(model, marker, true);
  const { app, pane, expand } = recordsOnOverview(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  const create = async (name: string) => {
    await page.goto('/?view=map');
    await button('New Workspace').click();
    const modal = page.locator('#nameWorkspaceModal');
    await modal.locator('#newWorkspaceName').fill(name);
    await modal.getByRole('button', { name: 'Create with manager' }).click();
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    await button('Continue designing this workspace').click();
  };
  const sources = pane.locator('details').filter({ has: app.getByText('Sources & privacy', { exact: true }) }).first();
  try {
    await prepareWorkspaceDemo(page, request, model);
    await create('Personal Finance');
    const card = page.locator('.workspace-design').last();
    await card.getByLabel('Credit cards', { exact: true }).check();
    await card.getByLabel('Credit cards count').fill('4');
    await button('Continue').click();
    await card.getByLabel('Monthly statement review').check();
    await button('Continue').click();
    await button('Build it').click();
    await expand('Sources & privacy');
    await expect(sources).toContainText('Only this unlocked Vault');
    await expect(sources).toContainText('Balance, Minimum, Due date');
    await sources.screenshot({ path: info.outputPath('01-sources.png') });
    expect(wire.observed.leaked).toBe(false);
  } finally {
    wire.close();
  }
});
