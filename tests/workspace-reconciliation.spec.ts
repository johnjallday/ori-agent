import { expect, test } from '@playwright/test';
import { textStatementPDF } from './helpers/statement-pdf';
import { prepareWorkspaceDemo } from './helpers/workspace-activation';
import { watchDesignModel } from './helpers/workspace-design-model';
import { recordsOnOverview } from './helpers/workspace-design-records';

test.skip(process.env.ORI_RECONCILIATION_DEMO !== '1', 'Fresh isolated demo only');

test('calendar and evidence stay inside the private workspace', async ({
  page,
  request,
  baseURL
}, info) => {
  test.setTimeout(240000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(?!8765)\d+$/.test(baseURL!))
    throw Error('Use a fresh loopback demo');
  page.setDefaultTimeout(12000);
  const model = 'ori-discovery-test';
  const wire = await watchDesignModel(model, 'Pine Green', true);
  const { app, pane, press, issuer, teach, read, enableRoutine, expand } = recordsOnOverview(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  const answer = pane.locator('.record-answer');
  const report = pane.locator('.ledger-report').first();
  const ask = async (text: string) => {
    await app.getByLabel('Ask about these records').fill(text);
    await press('Ask privately');
  };
  const snap = async (name: string, target = answer) => {
    expect(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await target.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
  };
  const leaks: string[] = [];
  page.on('request', r => {
    if (
      !r.url().endsWith('/api/workspace-surface') &&
      /Pine Green|I paid|Pine Blue|PRIVATE-LARK/i.test(r.url() + r.postData())
    )
      leaks.push(r.method());
  });
  try {
    await prepareWorkspaceDemo(page, request, model);
    await page.clock.setFixedTime(new Date(2030, 11, 15, 12));
    await page.goto('/?view=map');
    await button('Add workspace').click();
    const modal = page.locator('#nameWorkspaceModal');
    await modal.locator('#newWorkspaceName').fill('Personal Finance');
    await modal.locator('[data-design-switch]').click();
    await modal.getByRole('button', { name: 'Create with manager' }).click();
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    if (process.env.ORI_CAPABILITIES_MOBILE === '1') {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: 'dark' });
    }
    await button('Continue designing this workspace').click();
    const card = page.locator('.workspace-design').last();
    await card.getByLabel('Credit cards', { exact: true }).check();
    await card.getByLabel('Credit cards count').fill('4');
    await button('Continue').click();
    await card.getByLabel('Monthly statement review').check();
    await button('Continue').click();
    await button('Build it').click();
    for (const name of ['Pine Green', 'Pine Blue', 'Vista Gold', 'Vista Gray']) {
      await press('Configure credit card');
      await app.getByLabel('Account nickname').fill(name);
      await press('Save account');
    }
    const statement = async (index: number, period: string, due: string) => {
      await press('Add statement');
      await app.getByLabel('Account *').selectOption({ index });
      await app.getByLabel('Period *').fill(period);
      await app.getByLabel('Balance').fill('120');
      await app.getByLabel('Minimum').fill('20');
      await app.getByLabel('Due date').fill(due);
      await press('Save record');
    };
    await statement(2, '2030-11', '2030-12-20');
    await expect(report).toContainText('2030-12 · Known still owed · Unknown');
    await ask('Which cards are missing this month?');
    await expect(answer).toContainText('4 missing');
    await expect(answer).toContainText('2030-12');
    await snap('current');
    await ask('Show the latest available statement');
    await expect(answer).toContainText('Latest available · 2030-11');
    await snap('latest');
    await ask('What about this month?');
    await expect(answer).toContainText('2030-12 · 0 of 4');
    await press('Latest available', report);
    await expect(report).toContainText('2030-11 · Known still owed · 120.00');
    await snap('overview', report);
    await press('This month', report);
    await expect(report).toContainText('0 of 4 accounts');
    await page.clock.setFixedTime(new Date(2030, 4, 16, 12));
    await press('This month', report);
    await statement(1, '2030-05', '2030-06-20');
    const green = pane
      .locator('article')
      .filter({ hasText: 'Pine Green' })
      .filter({ hasText: 'Still owed' })
      .first();
    await press('Record payment', green);
    await green.getByLabel('Owner observation').selectOption('scheduled');
    await green.getByLabel('Payment amount').fill('20');
    await green.getByLabel('Payment reference').fill('pay1');
    await press('Confirm change', green);
    await expect(green).toContainText('Owner · scheduled');
    await expect(green).toContainText('Still owed · 120.00');
    await ask('I paid $20 toward Pine Green yesterday');
    await press('Cancel change', answer);
    await expect(green).not.toContainText('Owner · reported');
    await page.locator('#personalAssistantLauncher').click();
    await page.locator('#personalAssistantInput').fill('I paid $20 toward Pine Green yesterday');
    await page.locator('#personalAssistantForm [type="submit"]').click();
    await expect(answer.getByLabel('Payment date')).toHaveValue('2030-05-15');
    await expect(answer.getByLabel('Payment amount')).toHaveValue('20');
    await answer.getByLabel('Payment reference').fill('pay1');
    await snap('proposal');
    await press('Confirm change', answer);
    await expect(green).toContainText('Owner · reported · 2030-05-15');
    await expect(green).toContainText('Still owed · 120.00');
    await snap('history', green);
    const pine = issuer('Pine Green');
    await press('Allow read-only exploration');
    await press('Approve supervised test', pine);
    await press('Save procedure · replay off', pine);
    await pine.getByLabel('Replay').selectOption('ask');
    await press('Set replay access', pine);
    await press('Read for preview', pine);
    await pine.getByLabel(/same fictional statement/).check();
    await press('Approve import', pine);
    await read(pine);
    await expect(green).toContainText('Still owed · 100.00');
    await expect(green).toContainText('Minimum covered · balance outstanding');
    await expect(green.getByText(/Issuer · pay1 · posted/)).toHaveCount(1);
    for (const name of ['Pine Blue', 'Vista Gold', 'Vista Gray']) await teach(name);
    await ask('How much do I owe this month?');
    await expect(answer).toContainText('$220.00 known outstanding across 3 statements');
    await expect(answer).toContainText('3 of 4 accounts');
    await snap('partial-total');
    await pine.getByLabel('Fictional portal').selectOption('reversal');
    await press('Update portal', pine);
    await read(pine);
    await read(pine);
    await expect(green).toContainText('Still owed · 120.00');
    await expect(green.getByText(/Issuer · pay1 · reversed/)).toHaveCount(1);
    await snap('reversal', green);
    await ask('Pay my card');
    await expect(answer).toContainText('Nothing changed');
    await snap('refusal');
    await press('Mark reviewed', green);
    await read(pine);
    await expect(green).toContainText('Statement inspected');
    await expect(green).toContainText('Transactions incomplete · Possible duplicate');
    await ask('Which cards are incomplete this month?');
    await expect(answer).toContainText('Vista Gold · Unreviewed · Statement covered');
    await expect(answer).toContainText('Pine Green · Reviewed · Transactions incomplete');
    await snap('inspection');
    await enableRoutine();
    const reminders = async () => {
      const data = await (await request.get('/api/personal-hq/followups?status=open')).json();
      expect(JSON.stringify(data)).not.toMatch(/Pine Green|Pine Blue|120\.00|PRIVATE-LARK/);
      return data.followups.filter(
        (x: { source?: { type: string } }) => x.source?.type === 'private_app'
      );
    };
    const items = await reminders();
    const ids = (rows: typeof items) => rows.map((r: { id: string }) => r.id).sort();
    expect(items.length).toBeGreaterThan(0);
    expect(new Set(items.map((r: { source: { id: string } }) => r.source.id)).size).toBe(
      items.length
    );
    await press('Run now');
    expect(ids(await reminders())).toEqual(ids(items));
    const gold = pane.locator('article').filter({ hasText: 'Issuer · pay3 · posted' });
    const target = await gold.getAttribute('data-decision');
    const decision = items.find((r: { source: { id: string } }) =>
      r.source.id.endsWith(':' + target)
    );
    expect(
      (await request.post('/api/personal-hq/followups/dismiss', { data: { id: decision.id } })).ok()
    ).toBeTruthy();
    await expand('Reminder routine · automatic');
    await press('Run now');
    expect(ids(await reminders())).not.toContain(decision.id);
    await expect(gold).toContainText('Needs inspection');
    await expect(gold).toContainText('Still owed · 0.00');
    await snap('covered-not-inspected', gold);
    await button('Design this workspace').click();
    await page.locator('#personalAssistantInput').fill('Add a spending chart by category');
    await page.locator('#personalAssistantForm [type="submit"]').click();
    await card.getByRole('button', { name: 'Add linked transactions' }).click();
    await button('Build it').click();
    const file = pane.locator('.file-import').first();
    const upload = async (month: string, amount: string, status = 'posted', pdf = false) => {
      await expand('Sources & privacy');
      await file.getByLabel('Import into account').selectOption({ index: 1 });
      const date = `2030-${month}`;
      const csv = `Account,Period,Balance,Minimum,Due date,Reference,Merchant,Date,Amount,Status\nPine Green,${date},120,20,${date}-28,lark${month},PRIVATE-LARK,${date}-12,${amount},${status}`;
      const lines = [
        'Account: Pine Green',
        `Period: ${date}`,
        'Statement balance: $120.00',
        'Minimum payment due: 20.00',
        `Payment due date: ${date}-28`,
        `${date}-12 lark${month} ${status} PRIVATE-LARK ${amount}`
      ];
      await file
        .getByLabel('Choose a local file')
        .setInputFiles(
          pdf
            ? { name: 'charges.pdf', mimeType: 'application/pdf', buffer: textStatementPDF(lines) }
            : { name: 'charges.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) }
        );
      await press('Read for review', file);
      await press('Review values', file);
      await file.getByLabel('Select all').check();
      await press('Check selected information', file);
      await press('Import selected', file);
      await expect(app.locator('#notice')).toHaveText('');
    };
    const imported = (month: string) =>
      pane.locator('article').filter({ hasText: `lark${month} · PRIVATE-LARK` });
    await upload('08', '18.00', 'pending');
    const aug = imported('08');
    await press('Mark reviewed', aug);
    await expect(aug).toContainText('Transactions incomplete · Pending');
    await expect(aug.getByText('Confirm transaction coverage')).toHaveCount(0);
    await snap('pending', aug);
    await upload('08', '18.00');
    await expect(aug).toContainText('Needs inspection');
    await upload('07', '12.00');
    await upload('09', '15.00', 'posted', true);
    for (const month of ['07', '08', '09']) {
      const bill = imported(month);
      await expand('PRIVATE-LARK', bill);
      await bill.getByLabel('Category').fill('Music');
      await press('Link as distinct posting', bill);
      await press('Mark reviewed', bill);
      await expect(bill).toContainText('Coverage not confirmed');
      await bill.getByLabel('I checked the original').check();
      await press('Confirm transaction coverage', bill);
      await expect(bill).toContainText('Owner confirmed (not issuer verified)');
    }
    await upload('08', '18.00');
    await expect(aug).toContainText('Owner confirmed');
    await button('Still wanted').click();
    await card.getByRole('button', { name: 'Review category spending chart' }).click();
    await button('Build it').click();
    await expect(report.getByRole('heading', { name: 'Spending by category' })).toBeVisible();
    await expect(button('Close personal assistant')).toBeHidden();
    const compare = async (month: string) => {
      await ask(`Show spending for Pine Green in 2030-${month}`);
      await expect(answer).toContainText(`Spending by category · 2030-${month} · Pine Green`);
      await ask('Compare that with last month');
    };
    await compare('08');
    await expect(answer).toContainText('2030-07 · 12.00 → 2030-08 · 18.00 · Change 6.00');
    await expand('Sources · 2030-07', answer);
    await expand('Music · 18.00', answer);
    await expect(answer).toContainText('PRIVATE-LARK (lark08)');
    await snap('csv-comparison');
    await compare('09');
    await expect(answer).toContainText('2030-08 · 18.00 → 2030-09 · 15.00 · Change −3.00');
    await expand('Music · 15.00', answer);
    await expect(answer).toContainText('PDF');
    await snap('pdf-comparison');
    await aug.getByLabel('Correct due date').fill('2030-08-29');
    await press('Save date', aug);
    await expect(aug).toContainText('Needs inspection');
    await compare('09');
    await expect(answer).toContainText('2030-08 · Pine Green · Statement not reviewed');
    await expect(answer).not.toContainText('Change −3.00');
    await snap('correction');
    expect(leaks).toEqual([]);
    expect(wire.observed.leaked).toBe(false);
  } finally {
    wire.close();
  }
});
