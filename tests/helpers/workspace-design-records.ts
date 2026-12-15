import { expect, type Page, type Locator } from '@playwright/test';

// Only visible controls inside the trusted records document. The real page
// cannot read that document; Playwright can inspect it as the user would.
export function recordsOnOverview(page: Page) {
  const app = page.frameLocator('iframe.workspace-records');
  const pane = app.locator('#app');
  const ready = async () => {
    await expect(pane).not.toHaveAttribute('inert', '');
  };
  const expand = (label: string, scope = pane) =>
    scope.locator('summary').filter({ hasText: label }).first().click();
  async function press(label: string, scope = pane) {
    await scope.getByRole('button', { name: label, exact: true }).click();
    await ready();
  }
  async function enableRoutine() {
    await expand('Reminder routine · off');
    await app.getByLabel('Routine access').selectOption('automatic');
    await press('Save routine');
    await expand('Reminder routine · automatic');
    await press('Run now');
    await expand('Reminder routine · automatic');
  }
  const issuer = (name: string) =>
    pane.locator('article').filter({ has: app.getByRole('heading', { name: new RegExp(name) }) });
  async function read(a: Locator) {
    await press('Read for preview', a);
    await press('Approve import', a);
    await expect(a.getByRole('button', { name: 'Approve import' })).toHaveCount(0);
  }
  async function teach(name: string, demo = false) {
    const a = issuer(name);
    if (demo) {
      await press('Start demonstration');
      await expect(app.frameLocator('iframe').getByText('Account: Pine Green')).toBeVisible();
      for (const field of await a.locator('input[type=checkbox]').all()) await field.check();
      await press('Stop and review', a);
    } else await press('Allow read-only exploration');
    await press('Approve supervised test', a);
    await expect(a.getByText(/Supervised result/)).toBeVisible();
    await press('Save procedure · replay off', a);
    await expect(a.getByLabel('Replay')).toHaveValue('off');
    await a.getByLabel('Replay').selectOption(demo ? 'automatic' : 'ask');
    await press('Set replay access', a);
    await read(a);
  }
  return { app, pane, ready, expand, press, enableRoutine, issuer, read, teach };
}

export async function useStatementReview(
  page: Page,
  marker: string,
  snap: (label: string) => Promise<unknown>
) {
  const { app, pane, press, teach, read, issuer, expand, enableRoutine } = recordsOnOverview(page);
  await expect(app.getByRole('button', { name: 'Add statement' })).toBeVisible();
  const pine = issuer('Pine Green');
  await teach('Pine Green', true);
  for (const name of ['Pine Blue', 'Vista Gold', 'Vista Gray']) await teach(name);
  const bill = pane.locator('article').filter({ hasText: 'Possible duplicate' }).first();
  await expect(bill).toContainText('Still owed · 100.00');
  await expect(app.getByText('Still owed · 120.00')).toBeVisible();
  await expect(app.getByText('Still owed · 0.00')).toBeVisible();
  await expect(app.getByText(/Missing statement/)).toBeVisible();
  await bill.scrollIntoViewIfNeeded();
  await snap('statement');
  await expand('CloudMusic', bill);
  await bill.getByRole('textbox', { name: 'Merchant' }).fill(marker);
  await press('Remember in this workspace', bill);
  await read(pine);
  await read(pine);
  await expect(bill).toContainText(marker);
  await press('Mark reviewed', bill);
  const portal = async (mode: string) => {
    await pine.getByLabel('Fictional portal').selectOption(mode);
    await press('Update portal', pine);
  };
  await portal('prior');
  await read(pine);
  await press(
    'Mark reviewed',
    pane
      .locator('article')
      .filter({ has: app.getByText('2030-04', { exact: true }) })
      .first()
  );
  await expect(bill).toContainText('Price increase');
  await bill.getByLabel('Correct due date').fill('2030-06-26');
  await press('Save date', bill);
  await expect(bill.getByRole('button', { name: 'Mark reviewed' })).toBeVisible();
  await portal('next');
  await read(pine);
  await expect(pane.locator('article').getByText('2030-06', { exact: true })).toBeVisible();
  await enableRoutine();
  await expect(app.getByText(/Source 1 · preview ready/)).toBeVisible();
  await expect(app.getByText(/Source 2 · skipped/)).toBeVisible();
  await expect(app.getByLabel('Trigger')).toHaveValue('month');
  await snap('partial-review');
  await press('Run now');
  await expand('Private blueprint');
  await press('Inspect reusable design');
  const exported = app.getByLabel('Blueprint ·');
  await expect(exported).not.toHaveValue('');
  const data = await exported.inputValue();
  expect(data).not.toMatch(/Pine|Vista|CloudMusic|automatic|2030|120\.00|LOCAL-BOOK/);
  for (const mode of ['expired', 'changed']) {
    await portal(mode);
    await expand('Reminder routine · automatic');
    await press('Run now');
    await expect(pine).toContainText(mode === 'expired' ? 'Sign-in required' : 'Page changed');
    await pine.scrollIntoViewIfNeeded();
    await snap(mode);
  }
  await press('Discard steps', pine);
  await expand('Reminder routine');
  await press('Run now');
  await expect(pine).toHaveCount(0);
  await expect(bill).toContainText(marker);
  await expect(page.locator('body')).not.toContainText(marker);
  return data;
}
