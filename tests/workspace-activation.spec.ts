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
    const period = new Date().toISOString().slice(0, 7);
    await press('Enter first statement');
    await app.getByLabel('Account *').selectOption({ index: 1 });
    await app.getByLabel('Period *').fill(period);
    await app.getByLabel('Balance').fill('931.12');
    await app.getByLabel('Due date').fill(period + '-27');
    await press('Save record');
    const bill = pane.locator('article').filter({ hasText: marker });
    await expect(bill).toContainText('Still owed · 931.12');
    await button('Design this workspace').click();
    await expect(card).toContainText('What would you like to change?');
    await page.locator('#personalAssistantInput').fill('Add a spending chart by category');
    await page.locator('#personalAssistantForm [type="submit"]').click();
    const needs = card.locator('.discovery-needs');
    await expect(needs).toContainText('categorized transactions');
    await needs.getByRole('button', { name: 'Add linked transactions' }).click();
    await expect(card.locator('.design-comparison')).toContainText('transaction links');
    await apply();
    await expect(bill).toContainText('No issuer transaction evidence');
    await press('Add manual transaction', bill);
    await bill.getByLabel('Merchant *').fill('Orchard Market');
    await bill.getByLabel('Transaction date *').fill(period + '-01');
    await bill.getByLabel('Amount *').fill('42');
    await snap('manual-entry', bill);
    await press('Save transaction', bill);
    await expect(bill).toContainText('42.00 · Uncategorized');
    await press('Edit manual transaction', bill);
    await bill.getByLabel('Category').fill('Groceries');
    await bill.getByLabel('Amount *').fill('24.75');
    await press('Save transaction', bill);
    await page.reload();
    await expect(bill).toContainText('24.75 · Groceries');
    await expect(bill).toContainText('Corrected · Not issuer-confirmed');
    await expect(bill).toContainText('No payment evidence');
    await expect(bill).toContainText('Still owed · 931.12');
    await expect(bill).not.toContainText('42.00');
    await snap('corrected', bill);
    await create('Finances');
    for (const kind of ['Checking accounts', 'Savings accounts']) {
      await card.getByLabel(kind, { exact: true }).check();
      await card.getByLabel(kind + ' count').fill('1');
    }
    await button('Continue').click();
    await card.getByLabel('Monthly statement review').check();
    await button('Continue').click();
    if (mobile) await button('Open preview').click();
    const sheet = page.locator('.design-preview');
    await expect(sheet).toContainText('Checking 1');
    await expect(sheet).toContainText('Savings 1');
    await expect(sheet).not.toContainText(/card|minimum|due date/i);
    await page.screenshot({ path: info.outputPath('deposits-preview.png') });
    if (mobile) await button('Back to chat').click();
    await apply();
    await expect(pane).not.toContainText(/credit card|minimum|due date|still owed/i);
    for (const kind of ['checking', 'savings']) {
      await press(`Configure ${kind} account`);
      await app.getByLabel('Account nickname').fill(kind + ' East');
      await press('Save account');
    }
    await press('Enter first statement');
    await app.getByLabel('Account *').selectOption({ index: 2 });
    await expect(pane).not.toContainText(/card|minimum|due date/i);
    await app.getByLabel('Period *').fill(period);
    await app.getByLabel('Balance').fill('255.34');
    await press('Save record');
    await expect(pane).toContainText('Deposit balances · 255.34');
    await expect(pane).not.toContainText(/credit card|minimum|due date|still owed/i);
    await snap('deposits');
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
