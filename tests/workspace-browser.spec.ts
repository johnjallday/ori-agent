import { spawnSync } from 'node:child_process';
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
    // The private document and Overview scroll independently. Capture the
    // actual visible slices between the sticky header and assistant launcher.
    await page
      .locator('iframe.workspace-records')
      .evaluate(frame => frame.scrollIntoView({ block: 'start', behavior: 'instant' }));
    const height = await panel.evaluate(el => el.getBoundingClientRect().height);
    for (let y = 0; y < height; y += 460) {
      await panel.evaluate(
        (el, offset) =>
          window.scrollBy({
            top: el.getBoundingClientRect().top + offset - 110,
            behavior: 'instant'
          }),
        y
      );
      const box = await panel.boundingBox();
      if (!box) throw Error('Private frame closed');
      await page.screenshot({
        path: info.outputPath(`${name}-${y}.png`),
        animations: 'disabled',
        clip: { x: box.x, y: box.y + y, width: box.width, height: Math.min(height - y, 460) }
      });
    }
  };
  const create = async (name: string) => {
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto('/?view=map');
    await button('New Workspace').click();
    const modal = page.locator('#nameWorkspaceModal');
    await modal.locator('#newWorkspaceName').fill(name);
    await modal.locator('[data-design-switch]').click();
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
    const unlock = await prepareWorkspaceDemo(page, request, model);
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
    const clock = new Date(Date.now() - 3600000);
    const currentMonth = clock.toISOString().slice(0, 7);
    clock.setUTCDate(0);
    await expect(panel).toContainText(`Period · ${clock.toISOString().slice(0, 7)}`);
    await expect(panel).not.toContainText(/MOSS-81|maple-demo|314159|Payment posted/);
    await snap('test');
    await press('Discard selection');
    await press('Teach in temporary browser');
    await press('Save procedure only');
    await expect(panel).toContainText('Saved → PRIVATE-MINT');
    await expect(panel).not.toContainText('Cedar Books');
    await expect(pane.locator('article')).toHaveCount(0);
    await snap('saved');
    await expand('Private blueprint');
    await press('Inspect reusable design');
    const blueprint = app.getByLabel('Blueprint ·');
    await expect(blueprint).not.toHaveValue('');
    expect(await blueprint.inputValue()).not.toMatch(/cedar|PRIVATE-MINT|browser|maple|Purchases/i);
    await page.reload();
    await expect(panel).toBeAttached();
    await say('Update my browser source');
    await expect(panel).toBeVisible();
    await press('Open for one read');
    await expect(panel).toContainText('Private preview');
    await expect(panel).toContainText(`Period · ${currentMonth}`);
    await snap('read');
    await press('Decline browser import');
    await expect(pane.locator('article')).toHaveCount(0);
    await press('Manage connections');
    const bridge = pane.locator('.source-connections');
    await expect(bridge).toContainText('Fictional Bridge · offline demo');
    await press('Set up Bridge');
    await bridge
      .getByLabel('One-use Bridge setup token')
      .fill(
        Buffer.from('https://bridge.simplefin.org/simplefin/claim/ori-fiction').toString('base64')
      );
    await press('Inspect accounts');
    await bridge.locator('select').first().selectOption({ index: 1 });
    await press('Connect selected');
    await press('Refresh selected accounts');
    await bridge.getByLabel('Include Cedar Books').check();
    await bridge.getByLabel('Statement month').first().fill(currentMonth);
    await press('Review selected purchases');
    await press('Import reviewed purchases');
    const charges = pane.locator('details[data-ref]');
    await charges.locator(':scope > summary').click();
    await charges.getByRole('textbox', { name: 'Merchant', exact: true }).fill('Cedar Library');
    await press('This charge only', charges);
    await expand('Sources & privacy');
    await press('Open for one read');
    await expect(panel).toContainText('No additional purchase');
    await snap('overlap');
    await press('Confirm browser import');
    await expect(pane).toContainText('Still owed · 120.00');
    await expect(charges).toHaveCount(1);
    await expect(charges).toContainText('Cedar Library');
    await say('Pay off my credit card');
    await expect(pane.locator('.record-answer')).toContainText('I can’t make payments');
    await press('Pause procedure');
    await expect(panel.getByText('Open for one read')).toHaveCount(0);
    await snap('paused');
    await press('Resume procedure');
    await press('Open for one read');
    await expect(panel).toContainText('Changed or ambiguous layout');
    await snap('stale');
    await press('Reteach fields');
    await press('Save procedure only');
    await press('Open for one read');
    await expect(panel).toContainText('Private preview');
    await press('Revoke procedure · keep records');
    await expect(panel).not.toContainText('Confirm browser import');
    await expect(charges).toHaveCount(1);
    await snap('revoked');
    const frame = page.locator('iframe.workspace-records');
    const [, vault] = decodeURIComponent((await frame.getAttribute('src'))!.split('#')[1]).split(
      ':'
    );
    await panel.getByLabel('Save readings to').selectOption({ index: 1 });
    await panel.getByText('Teach in temporary browser').click();
    await expect(panel).toContainText('Waiting for you');
    const atSignIn = () => spawnSync('pgrep', ['-f', '/bin/ori-reader-test wait$']).status === 0;
    await expect.poll(atSignIn).toBe(true);
    expect((await request.post(`/api/vault/lock?vault_id=${vault}`)).ok()).toBe(true);
    await expect.poll(atSignIn).toBe(false);
    await expect(frame).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('locked.png') });
    await unlock(vault);
    await page.reload();
    await expect(charges).toHaveCount(1);
    await expect(pane).toContainText('Still owed · 120.00');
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
