import { test, expect } from '@playwright/test';
import { prepareWorkspaceDemo } from './helpers/workspace-activation';
import { watchDesignModel } from './helpers/workspace-design-model';
import { recordsOnOverview } from './helpers/workspace-design-records';

test.skip(process.env.ORI_DESIGN_DEMO !== '1', 'Requires a fresh isolated design demo');
test.use({ hasTouch: true });

test('resume first-use setup without provisioning data or disclosing private values', async ({
  page,
  request,
  baseURL
}, info) => {
  test.setTimeout(180000);
  page.setDefaultTimeout(12000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(?!8765)\d+$/.test(baseURL!))
    throw Error('Use a fresh loopback demo');
  const marker = 'PRIVATE-ORCHARD';
  const model = 'ori-discovery-test';
  const wire = await watchDesignModel(model, marker, true);
  try {
    await prepareWorkspaceDemo(page, request, model);
    const mobile = process.env.ORI_CAPABILITIES_MOBILE === '1';
    const { app, pane, press, expand } = recordsOnOverview(page);
    const setup = pane.locator('.setup');
    const card = page.locator('.workspace-design').last();
    const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
    const snap = async (name: string, target = setup) => {
      await expect(page.locator('body')).not.toContainText(marker);
      expect(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1), name).toBe(true);
      if (target === setup)
        await page
          .locator('iframe.workspace-records')
          .evaluate(el => el.scrollIntoView({ block: 'start' }));
      await target.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    };
    const create = async (name: string) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/?view=map');
      await button('New Workspace').click();
      const modal = page.locator('#nameWorkspaceModal');
      await modal.locator('#newWorkspaceName').fill(name);
      await modal.getByRole('button', { name: 'Create with manager' }).click();
      await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
      if (mobile) await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: mobile ? 'dark' : 'light' });
      await page.evaluate(
        mode => document.documentElement.setAttribute('data-bs-theme', mode),
        mobile ? 'dark' : 'light'
      );
      await button('Continue designing this workspace').click();
    };
    const apply = async () => {
      await button('Build it').click();
      await expect(setup).toBeVisible();
      if (await button('Close personal assistant').isVisible())
        await button('Close personal assistant').click();
    };
    const pause = async (name: string) => {
      await press('Finish later');
      await page.reload();
      await expect(setup).toContainText('Setup paused');
      await snap(name + '-paused');
      await press('Resume setup');
    };
    await create('Personal Finance');
    await card.getByLabel('Credit cards', { exact: true }).check();
    await card.getByLabel('Credit cards count').fill('4');
    await button('Continue').click();
    await card.getByLabel('Monthly statement review').check();
    await button('Continue').click();
    await apply();
    await expect(setup).toContainText('0 of 4 configured');
    await expect(pane.locator('article')).toHaveCount(0);
    await snap('empty');
    for (const [i, name] of [marker, 'Fern', 'Cedar', 'Maple'].entries()) {
      await press('Configure credit card');
      await app.getByLabel('Account nickname').fill(name);
      await press('Save account');
      await expect(setup).toContainText(`${i + 1} of 4 configured`);
      if (i === 0) {
        await snap('one-of-four');
        await pause('finance');
        await expect(setup).toContainText('1 of 4 configured');
        await expand('Manage accounts');
        await press(`Edit ${marker}`);
        await app.getByLabel('Account nickname').fill(marker + ' East');
        await press('Save account');
      }
    }
    await expect(setup).toContainText('Setup complete');
    await expect(pane.locator('article')).toHaveCount(0);
    await snap('configured');
    for (const name of ['Library loans', 'Music projects']) {
      const library = name === 'Library loans';
      await create(name);
      if (library) await button('I only borrow').click();
      else {
        await card.getByLabel('Status', { exact: true }).check();
        await button('Continue').click();
      }
      await apply();
      await expect(setup).not.toContainText(/account|statement|card|payment/i);
      await press(library ? 'Skip optional focus' : 'Use this focus');
      await pause(library ? 'library' : 'music');
      await expect(setup).toContainText('1 of 2 steps');
      await setup.getByRole('button', { name: /Start here/ }).click();
      if (!library) await expect(app.getByLabel('Status')).toBeFocused();
      await app.getByLabel('Name *').fill(marker);
      await press('Save record');
      await expect(setup).toContainText('Setup complete');
      await snap(library ? 'library' : 'music');
    }
    expect(wire.observed).toMatchObject({ unexpected: false, leaked: false, calls: 0 });
  } finally {
    wire.close();
  }
});
