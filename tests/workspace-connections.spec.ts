import { expect, test } from '@playwright/test';
import { prepareWorkspaceDemo } from './helpers/workspace-activation';
import { watchDesignModel } from './helpers/workspace-design-model';
import { recordsOnOverview } from './helpers/workspace-design-records';

test.skip(process.env.ORI_SOURCE_DEMO !== '1', 'Fresh offline sourcefixture demo only');

test('private owner reviews Bridge reads before saving', async ({
  page,
  request,
  baseURL
}, info) => {
  test.setTimeout(150000);
  page.setDefaultTimeout(12000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(?!8765)\d+$/.test(baseURL!))
    throw Error('Use a fresh loopback demo');
  const model = 'ori-discovery-test';
  const wire = await watchDesignModel(model, 'PRIVATE-TEAL', true);
  const { app, pane, press, expand } = recordsOnOverview(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  const panel = pane.locator('.source-connections');
  const snap = async (name: string, target = panel) => {
    await expect(pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).resolves.toBe(true);
    await expect(page.locator('body')).not.toContainText('PRIVATE-TEAL');
    await target.screenshot({ path: info.outputPath(`${name}.png`), animations: 'disabled' });
  };
  try {
    await prepareWorkspaceDemo(page, request, model);
    await page.goto('/?view=map');
    await button('New Workspace').click();
    const modal = page.locator('#nameWorkspaceModal');
    await modal.locator('#newWorkspaceName').fill('Personal Finance');
    await modal.getByRole('button', { name: 'Create with manager' }).click();
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    await button('Continue designing this workspace').click();
    const card = page.locator('.workspace-design').last();
    await card.getByLabel('Credit cards', { exact: true }).check();
    await card.getByLabel('Credit cards count').fill('4');
    await button('Continue').click();
    await card.getByLabel('Monthly statement review').check();
    await button('Continue').click();
    await button('Build it').click();
    for (const name of ['PRIVATE-TEAL', 'Red', 'Blue', 'Gold']) {
      await press('Configure credit card');
      await app.getByLabel('Account nickname').fill(name);
      await press('Save account');
    }
    await expand('Sources & privacy');
    await press('Manage connections');
    await expect(panel).toContainText('Not connected');
    await snap('sources');
    await expect(panel).toContainText('Fictional Bridge · offline demo');
    const token = Buffer.from('https://bridge.simplefin.org/simplefin/claim/ori-fiction').toString(
      'base64'
    );
    const setup = async (label = 'Set up Bridge') => {
      await press(label);
      await snap('disclosure');
      await panel.getByLabel('One-use Bridge setup token').fill(token);
      await press('Inspect accounts');
      await expect(panel).toContainText('Unsupported currency');
      for (const item of await panel.locator('select').all()) await expect(item).toHaveValue('');
      for (let i = 0; i < 4; i++)
        await panel
          .locator('select')
          .nth(i)
          .selectOption({ index: i + 1 });
      await snap('mapping');
    };
    await setup();
    await press('Cancel setup');
    await expect(panel).toContainText('Nothing connected');
    await setup();
    await press('Connect selected');
    await expect(panel).toContainText('Connected');
    await expect(panel).not.toContainText('Unselected');
    await expect(panel.getByText('No successful refresh yet.')).toHaveCount(4);
    await snap('connected');
    expect(wire.observed.leaked).toBe(false);
  } finally {
    wire.close();
  }
});
