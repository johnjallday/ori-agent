import { expect, test } from '@playwright/test';
import { prepareWorkspaceDemo } from './helpers/workspace-activation';
import { watchDesignModel } from './helpers/workspace-design-model';
import { recordsOnOverview } from './helpers/workspace-design-records';

test.skip(process.env.ORI_BROWSER_DEMO !== '1', 'Fresh offline browserfixture demo on a Mac only');

test('teach and review private WebKit readings', async ({ page, request, baseURL }, info) => {
  test.setTimeout(180000);
  page.setDefaultTimeout(15000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(?!8765)\d+$/.test(baseURL!))
    throw Error('Use loopback');
  const model = 'ori-discovery-test';
  const wire = await watchDesignModel(model, 'Cedar Books', true);
  const { app, pane, press, expand } = recordsOnOverview(page);
  const panel = pane.locator('.browser-reader');
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  const privateData = /Cedar Books|Maple Reader|Blue Atlas|PRIVATE-MINT|MOSS-81|maple-demo|314159/;
  const leaks: string[] = [];
  page.on('request', r => {
    if (!r.url().endsWith('/api/workspace-surface') && privateData.test(r.url() + r.postData()))
      leaks.push(r.method());
  });
  const snap = async (name: string) => {
    await expect(page.locator('body')).not.toContainText(privateData);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
      privateData
    );
    expect(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await panel.screenshot({ path: info.outputPath(`${name}.png`) });
  };
  const create = async (name: string) => {
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto('/?view=map');
    await button('New Workspace').click();
    const modal = page.locator('#nameWorkspaceModal');
    await modal.locator('#newWorkspaceName').fill(name);
    await modal.getByRole('button', { name: 'Create with manager' }).click();
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    if (process.env.ORI_CAPABILITIES_MOBILE === '1') {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: 'dark' });
    }
    await button('Continue designing this workspace').click();
  };
  const say = async (text: string) => {
    await page.locator('#personalAssistantLauncher').click();
    await page.locator('#personalAssistantInput').fill(text);
    await page.locator('#personalAssistantForm [type="submit"]').click();
  };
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
    for (const name of ['PRIVATE-MINT', 'Red', 'Blue', 'Gold']) {
      await press('Configure credit card');
      await app.getByLabel('Account nickname').fill(name);
      await press('Save account');
    }
    await say('Teach a browser source');
    await expect(panel).toBeVisible();
    await panel.getByLabel('Save readings to').selectOption({ index: 1 });
    await snap('teach');
    await press('Teach in temporary browser');
    await expect(panel).toContainText('Test read');
    await expect(panel).toContainText('2030-04');
    await expect(panel).not.toContainText(/MOSS-81|maple-demo|314159|Payment posted/);
    await snap('test');
    await press('Discard selection');
    await press('Teach in temporary browser');
    await press('Save procedure only');
    await expect(panel).toContainText('Saved → PRIVATE-MINT');
    await expect(panel).not.toContainText('Cedar Books');
    await expect(pane.locator('article')).toHaveCount(0);
    await snap('saved');
    await page.reload();
    await expect(panel).toBeAttached();
    await say('Update my browser source');
    await expect(panel).toBeVisible();
    await press('Open for one read');
    await expect(panel).toContainText('Private preview');
    await expect(panel).toContainText('2030-05');
    await snap('read');
    await press('Decline browser import');
    await expect(pane.locator('article')).toHaveCount(0);
    await press('Open for one read');
    await press('Confirm browser import');
    await expect(pane).toContainText('Still owed · 120.00');
    await expect(pane).toContainText('Observed · unverified');
    await create('Library loans');
    await button('I only borrow').click();
    await button('Build it').click();
    await expand('Sources & privacy');
    await press('Teach in temporary browser');
    await expect(panel).toContainText('Blue Atlas');
    await snap('library');
    await press('Save procedure and import');
    await expect(pane.locator('article')).toHaveCount(2);
    await press('Open for one read');
    await expect(panel).toContainText('false → true');
    await snap('returned');
    await press('Confirm browser import');
    await expect(pane.locator('article')).toHaveCount(2);
    await expect(pane.locator('article').filter({ hasText: 'Blue Atlas' })).toContainText('Yes');
    await expect(pane.locator('article').filter({ hasText: 'River' })).toContainText('No');
    expect(leaks).toEqual([]);
    expect(wire.observed.leaked).toBe(false);
  } finally {
    wire.close();
  }
});
