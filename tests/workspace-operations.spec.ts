import { expect, test } from '@playwright/test';
import { prepareWorkspaceDemo } from './helpers/workspace-activation';
import { installLocalCdn } from './helpers/offline-cdn';
import { watchDesignModel } from './helpers/workspace-design-model';
import { recordsOnOverview } from './helpers/workspace-design-records';

test.skip(process.env.ORI_DESIGN_DEMO !== '1', 'Requires a fresh isolated demo');
test.use({ hasTouch: true });

test('ask privately on Overview without submitting a chat turn', async ({
  page,
  request,
  baseURL
}, info) => {
  test.setTimeout(240000);
  page.setDefaultTimeout(12000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(?!8765)\d+$/.test(baseURL!))
    throw Error('Use a fresh loopback demo');
  const marker = 'PRIVATE-HEATHER';
  const model = 'ori-discovery-test';
  const wire = await watchDesignModel(model, marker, true);
  const mobile = process.env.ORI_CAPABILITIES_MOBILE === '1';
  const { app, pane, teach, press, read, issuer, expand, ready } = recordsOnOverview(page);
  const answer = pane.locator('.record-answer');
  const card = page.locator('.workspace-design').last();
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  const leaks: string[] = [];
  const privateText =
    /PRIVATE-HEATHER|How much do I owe|Just Pine Green|24\.75|CloudMusic|grocery transaction|What got more expensive/i;
  let confirmations = 0;
  page.on('request', r => {
    if (r.url().endsWith('/api/workspace-surface')) {
      if (r.postDataJSON().command.action === 'confirm-record') confirmations++;
    } else if (privateText.test(r.url() + r.postData())) leaks.push(r.method());
  });
  const snap = async (name: string) => {
    await expect(page.locator('body')).not.toContainText(privateText);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
      privateText
    );
    if (await pane.count()) {
      expect(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1), name).toBe(true);
      await expect.poll(async () => (await answer.boundingBox())?.y).toBeGreaterThan(55);
      await expect.poll(async () => (await answer.boundingBox())?.y).toBeLessThan(480);
    }
    await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
  };
  const create = async (name: string) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?view=map');
    await button('Add workspace').click();
    const modal = page.locator('#nameWorkspaceModal');
    await modal.locator('#newWorkspaceName').fill(name);
    await modal.locator('[data-design-switch]').click();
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
    await expect(app.getByLabel('Ask about these records')).toBeVisible();
    await expect(button('Close personal assistant')).toBeHidden();
  };
  const say = async (text: string) => {
    const input = page.locator('#personalAssistantInput');
    if (!(await input.isVisible())) await page.locator('#personalAssistantLauncher').click();
    await input.fill(marker);
    expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(marker);
    await input.fill(text);
    await page.locator('#personalAssistantForm [type="submit"]').click();
    await expect(input).toHaveValue('');
  };
  try {
    await prepareWorkspaceDemo(page, request, model);
    // The bundled issuer's current cycle is May 2030.
    await page.clock.setFixedTime(new Date(2030, 4, 16, 12));
    await create('Personal Finance');
    await card.getByLabel('Credit cards', { exact: true }).check();
    await card.getByLabel('Credit cards count').fill('4');
    await button('Continue').click();
    await card.getByLabel('Monthly statement review').check();
    await button('Continue').click();
    await apply();
    await say(`Pay off my credit card ${marker}`);
    await expect(answer).toContainText('Nothing changed');
    await snap('refusal');
    await say(`The blue one ${marker}`);
    await button('Ask privately').click();
    await expect(answer).toContainText('Which records');
    await snap('clarify');
    for (const name of ['Pine Green', 'Pine Blue', 'Vista Gold', 'Vista Gray']) await teach(name);
    const ask = async (text: string) => {
      await ready();
      const input = app.getByLabel('Ask about these records');
      await input.fill(text);
      await expect(input).toHaveValue(text);
      await press('Ask privately');
      await expect(input).toHaveValue('');
    };
    const bill = pane.locator('article').filter({ hasText: 'Issuer · pay1 · posted' }).first();
    await press('Mark reviewed', bill);
    await press('Mark reviewed', pane.locator('article').filter({ hasText: 'pay2 · scheduled' }));
    await say('How much do I owe?');
    await expect(answer).toContainText('$220.00 known outstanding across 3 statements');
    await expect(answer).toContainText('3 of 4 accounts');
    await expect(answer).toContainText('scheduled');
    await expect(answer).toContainText('Minimum covered');
    await snap('partial-total');
    await ask("Which cards haven't I reviewed?");
    await expect(answer).toContainText('1 unreviewed · 1 missing');
    await expect(answer).toContainText('Vista Gold · Unreviewed · Statement covered');
    await snap('review');
    await ask('Show my spending by category');
    await expect(answer).toContainText('Add linked transactions');
    await snap('no-chart');
    const pine = issuer('Pine Green');
    await pine.getByLabel('Fictional portal').selectOption('prior');
    await press('Update portal', pine);
    await read(pine);
    const prior = pane.locator('article').filter({ hasText: 'b1 · CloudMusic' });
    await ask('Show my subscriptions');
    await expect(answer).toContainText('Insufficient evidence');
    await press('Mark reviewed', prior);
    await ask('Show my subscriptions');
    await expect(answer).toContainText('Not confirmed subscriptions');
    await ask('What got more expensive?');
    await expect(answer).toContainText('CloudMusic · $9.00 → $12.00');
    await answer.getByRole('button', { name: /Earlier charge/ }).click();
    await expect(answer).toContainText('Period: 2030-04');
    await snap('candidates');
    await ask('show me the details');
    await expect(answer).toContainText('Period: 2030-04');
    await page.evaluate(() => (window as any).PersonalAssistantRecipient.forgetSession());
    await expect(answer).toBeEmpty();
    await ask('that one');
    await expect(answer).toContainText('Which record?');
    await say('Add a spending chart to my dashboard');
    await card.getByRole('button', { name: 'Add linked transactions' }).click();
    await apply();
    for (const [ref, category, target] of [
      ['a1 · CloudMusic', 'Music', bill],
      ['a2 · Cafe', 'Food', bill],
      ['b1 · CloudMusic', 'Music', prior]
    ] as const) {
      await expand(ref, target);
      await target.getByRole('textbox', { name: 'Category' }).fill(category);
      await press('Link as distinct posting', target);
    }
    await expand('a3 · Cafe', bill);
    await press('Exclude duplicate', bill);
    await press('Mark reviewed', bill);
    await press('Mark reviewed', prior);
    await button('Still wanted').click();
    await card.getByRole('button', { name: 'Review category spending chart' }).click();
    await apply();
    await say('Show my spending by category');
    await expect(answer).toContainText('Partial coverage');
    await ask('Compare that with last month');
    await expect(answer).toContainText('No comparable prior month');
    await snap('non-comparable');
    await say('Just Pine Green');
    await expect(answer).toContainText('Pine Green');
    await ask('Compare that with last month');
    await expect(answer).toContainText('2030-04 · 9.00 → 2030-05 · 17.40 · Change 8.40');
    await expect(answer).not.toContainText('Pine Blue');
    await snap('filtered-comparison');
    await ask('Last month');
    await expect(answer).toContainText('Known total · 9.00');
    await ask('Show my spending chart');
    await ask('Just Pine Green');
    await say('Add a $42 grocery transaction');
    await expect(answer.getByLabel('Amount')).toHaveValue('42');
    await say('Actually, make that $24.75');
    await expect(answer.getByLabel('Amount')).toHaveValue('24.75');
    await expect(answer.getByLabel('Target statement').locator('option:checked')).toContainText(
      'Pine Green · 2030-05'
    );
    await answer.getByLabel('Merchant or description').fill(marker);
    await expect(answer.getByLabel('Merchant or description')).toHaveValue(marker);
    await snap('manual-proposal');
    await expect(bill).not.toContainText(marker);
    const confirm = async () => {
      await press('Confirm change', answer);
      await expect(answer).toContainText('Saved in this Vault');
    };
    // Lose the response *after* the real encrypted CAS. Reopening must
    // recover the one saved change, never replay a blind retry.
    await pane.evaluate(() => {
      const fetch = window.fetch;
      window.fetch = async (resource, init) => {
        const result = await fetch(resource, init);
        if (result.ok && JSON.parse(String(init?.body)).command.action === 'confirm-record') {
          window.fetch = fetch;
          await result.text();
          throw new TypeError('Interrupted');
        }
        return result;
      };
    });
    await answer.getByRole('button', { name: 'Confirm change' }).dblclick();
    await button('Reopen records').click();
    await expect(bill).toContainText('24.75');
    expect(confirmations).toBe(1);
    await ask('Confirm');
    await ask('Add a $42 grocery transaction');
    await press('Cancel change', answer);
    await expect(answer).toContainText('Nothing saved');
    expect(confirmations).toBe(1);
    await expect(bill).not.toContainText('42.00');
    await expect(bill).toContainText('Still owed · 100.00');
    await ask('How much do I owe?');
    await answer.getByRole('button', { name: /Pine Green/ }).click();
    await ask('Categorize transaction as Pantry');
    await answer.getByRole('button', { name: new RegExp(marker) }).click();
    await expect(answer.getByLabel('Category')).toHaveValue('Pantry');
    await confirm();
    await page.reload();
    await expect(bill.getByText(/24\.75 · Pantry/)).toHaveCount(1);
    await expect(bill).toContainText('Not issuer-confirmed');
    await expect(bill).toContainText('Still owed · 100.00');
    await ask('How much do I owe?');
    await answer.getByRole('button', { name: /Vista Gold/ }).click();
    await ask('Mark that one reviewed');
    await expect(answer).toContainText('Vista Gold');
    await confirm();
    await ask("Which cards haven't I reviewed?");
    await expect(answer).toContainText('1 unreviewed · 1 missing');
    await expect(answer).toContainText('Pine Green · Unreviewed');
    await say('How should I budget?');
    await expect(page.locator('#personalAssistantPanel')).toContainText('I can help with that.', {
      timeout: 15000
    });
    await expect(page.locator('#personalAssistantPanel')).not.toContainText(privateText);
    await page.screenshot({ path: info.outputPath('ordinary-chat.png') });
    await button('Close personal assistant').click();
    await page.clock.setFixedTime(new Date());
    await create('Library loans');
    await button('I only borrow').click();
    await apply();
    await ask('Show me the details');
    await expect(answer).toContainText('Which record?');
    const day = (offset: number) => {
      const d = new Date();
      d.setDate(d.getDate() + offset);
      return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
        .map(x => String(x).padStart(2, '0'))
        .join('-');
    };
    const nextMonday = 7 - ((new Date().getDay() + 6) % 7);
    for (const [name, date] of [
      ['Orchard', day(-2)],
      ['River', day(nextMonday)]
    ]) {
      await ask('Add a book named ' + name);
      await answer.getByLabel('Due date').fill(date);
      await confirm();
    }
    await ask(`Which books are due on ${day(-2)}?`);
    await expect(answer).toContainText('Orchard');
    await expect(answer).not.toContainText('River');
    await snap('loan-day');
    await say('Which books are overdue?');
    await expect(answer).toContainText('Orchard');
    await expect(answer).not.toContainText('River');
    await snap('overdue');
    await ask('Show those due next week');
    await answer.getByRole('button', { name: /River/ }).click();
    await ask('Mark that book returned');
    await expect(answer.getByLabel('Returned')).toHaveValue('true');
    await snap('return-proposal');
    await confirm();
    await ask('Show those due next week');
    await expect(answer).toContainText('0 matching');
    await create('Music projects');
    await card.getByLabel('Status', { exact: true }).check();
    await button('Continue').click();
    await apply();
    await ask('that one');
    await expect(answer).toContainText('Which record?');
    await ask('Add a project named Night');
    await answer.getByLabel('Status').fill('Mixing');
    await confirm();
    await button('Design this workspace').click();
    await button('Add linked sessions').click();
    await apply();
    await press('Add to Sessions');
    await app.getByLabel('Link to').selectOption({ index: 1 });
    await app.getByLabel('Name *', { exact: true }).fill('Studio A');
    await press('Save record');
    await say('Filter to mixing');
    await answer.getByRole('button', { name: /Night/ }).click();
    await ask('Show its sessions');
    await expect(answer).toContainText('Studio A');
    await snap('sessions');
    await ask('Show its sessions this month');
    await expect(answer).toContainText('0 linked');
    await expect(answer).toContainText('1 missing dates excluded');
    await expect(answer).not.toContainText('Studio A');
    await snap('session-gap');
    await ask('Change its status to mastering');
    await expect(answer.getByLabel('Status')).toHaveValue('Mastering');
    await snap('status-proposal');
    await confirm();
    await ask('Filter to mastering');
    await expect(answer).toContainText('Night');
    await ask('Change its status to mixing');
    const save = answer.getByRole('button', { name: 'Confirm change' });
    await expect(save).toBeVisible();
    const other = await page.context().newPage();
    await installLocalCdn(other);
    await other.goto(page.url());
    const second = recordsOnOverview(other);
    await expect(second.pane.locator('.record-answer')).toBeEmpty();
    await second.app.getByLabel('Ask about these records').fill('Add a project named Sunrise');
    await second.press('Ask privately');
    await second.press('Confirm change');
    await expect(second.pane).toContainText('Sunrise');
    await other.close();
    const count = confirmations;
    // A newer revision invalidates the proposal without waiting for Send.
    await expect(save).toHaveCount(0, { timeout: 9000 });
    await expect(answer).toBeEmpty();
    await page.reload();
    await ask('Filter to mastering');
    await expect(answer).toContainText('Night');
    await ask('Change its status to mixing');
    await save.focus();
    const { vaults } = await (await request.get('/api/vault/vaults')).json();
    expect((await request.post(`/api/vault/lock?vault_id=${vaults[0].id}`)).ok()).toBeTruthy();
    await page.keyboard.press('Enter');
    await expect(page.locator('iframe.workspace-records')).toHaveCount(0, { timeout: 9000 });
    expect(confirmations).toBe(count);
    await say(`Show my spending chart ${marker}`);
    await expect(page.locator('#personalAssistantPanelStatus')).toContainText('Nothing sent');
    await snap('locked');
    expect(leaks).toEqual([]);
    expect(wire.observed).toMatchObject({ unexpected: false, leaked: false, calls: 0 });
  } finally {
    wire.close();
  }
});
