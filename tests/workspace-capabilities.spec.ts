import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { installLocalCdn } from './helpers/offline-cdn';
import { watchDesignModel } from './helpers/workspace-design-model';
import { recordsOnOverview } from './helpers/workspace-design-records';

// New wt demo per run. The loopback stub refuses all design inference.
test.skip(process.env.ORI_DESIGN_DEMO !== '1', 'Requires a fresh isolated design demo');
test.use({ hasTouch: true });

test('review related workspace records without disclosing them', async ({
  page,
  request,
  baseURL
}, info) => {
  test.setTimeout(240000);
  page.setDefaultTimeout(10000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(?!8765)\d+$/.test(baseURL!))
    throw Error('Use a fresh loopback demo');
  const model = 'ori-discovery-test';
  const marker = 'PRIVATE-RECORD';
  const wire = await watchDesignModel(model, marker, true);
  try {
    await installLocalCdn(page);
    const post = async (path: string, data = {}) => {
      const r = await request.post('/api/' + path, { data });
      expect(r.ok(), `${path}: ${r.status()}`).toBeTruthy();
    };
    await post('onboarding/skip');
    await post('settings/workspace-root', { workspace_root: '' });
    await post('settings/system-model', { provider: 'lmstudio', model });
    const assistant = async () =>
      (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
    const state = await assistant();
    expect(state.state).toBe('needs_hire');
    await post('personal-assistant/hire', {
      request_id: randomUUID(),
      if_version: state.state_version || 0,
      display_name: 'Rowan',
      mandate: 'Help me organize projects.',
      focus_areas: ['plan_my_day']
    });
    await post('personal-assistant/hq', {
      request_id: randomUUID(),
      if_version: (await assistant()).state_version,
      name: 'Demo headquarters',
      timezone: 'UTC'
    });
    await post('vault/vaults', { name: 'Demo', vault_password: randomUUID() });
    const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
    const card = page.locator('.workspace-design').last();
    const comparison = card.locator('.design-comparison');
    const { app, pane, press, teach, expand, issuer, read } = recordsOnOverview(page);
    const mobile = process.env.ORI_CAPABILITIES_MOBILE === '1';
    const leaks: string[] = [];
    page.on('response', async res => {
      if (res.url().endsWith('/api/workspace-app') && res.ok()) {
        const value = await res.text().catch(() => '');
        if (value.includes(marker) || value.includes('CloudMusic'))
          leaks.push(res.request().postDataJSON().action);
      }
    });
    const replay = issuer('Pine Green').getByLabel('Replay');
    const snap = async (name: string) => {
      await expect(page.locator('body')).not.toContainText(marker);
      if (await pane.count())
        expect(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1), name).toBe(true);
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
    const apply = async (text: string) => {
      await button('Build it').click();
      await expect(pane).toContainText(text);
      if (await button('Close personal assistant').isVisible())
        await button('Close personal assistant').click();
    };
    const say = async (text: string) => {
      await page.locator('#personalAssistantInput').fill(text);
      await page.locator('#personalAssistantForm [type="submit"]').click();
    };
    const edit = async (name: string) => {
      await button('Design this workspace').click();
      await button(name).click();
      await expect(comparison).toBeVisible();
      await expect(card).not.toContainText(marker);
    };
    await create('Personal Finance');
    await card.getByLabel('Credit cards', { exact: true }).check();
    await card.getByLabel('Credit cards count').fill('4');
    await button('Continue').click();
    await card.getByLabel('Monthly statement review').check();
    await button('Continue').click();
    await apply('Add statement');
    for (const name of ['Pine Green', 'Pine Blue', 'Vista Gold', 'Vista Gray']) await teach(name);
    const bill = pane.locator('article').filter({ hasText: 'Possible duplicate' }).first();
    await expect(bill).toContainText('Still owed · 100.00');
    await expect(bill).toContainText('Minimum covered · balance outstanding');
    await expect(pane).toContainText('pay2 · scheduled · 120.00');
    await expect(
      pane
        .locator('article')
        .filter({ hasText: 'Statement covered' })
        .getByRole('button', { name: 'Mark reviewed' })
    ).toBeVisible();
    await expect(pane).toContainText('Still owed · 120.00');
    await expect(pane).toContainText('Statement covered · review is separate');
    await expect(pane).toContainText('Missing statement');
    await expect(pane).toContainText('Known still owed · 220.00');
    await expect(pane).toContainText('3 of 4 recorded accounts · Incomplete');
    const report = pane.locator('.ledger-report').first();
    await report.scrollIntoViewIfNeeded();
    await snap('known-total');
    await button('Design this workspace').click();
    await expect(card).toContainText('What would you like to change?');
    await say('Add spending by category and a live bank connection');
    const needs = card.locator('.discovery-needs');
    await expect(needs).toContainText('Live bank access is unavailable');
    await expect(needs).toContainText('Add local categorization');
    await expect(button('Build it')).toHaveCount(0);
    await needs.locator('article').last().scrollIntoViewIfNeeded();
    await snap('spending-gap');
    await button('Done').click();
    await button('Close personal assistant').click();
    await page.reload();
    await button('Still wanted').click();
    await needs.getByRole('button', { name: 'Add linked transactions' }).click();
    await expect(comparison).toContainText('transaction links');
    await snap('transaction-review');
    await apply('Not linked');
    await expand('a1 · CloudMusic', bill);
    await bill.getByLabel('Category').first().fill('Music');
    await press('Link as distinct posting', bill);
    await expect(bill).toContainText('Posted · Music');
    await bill.scrollIntoViewIfNeeded();
    await snap('linked-posting');
    await page.reload();
    await button('Still wanted').click();
    await expect(needs).toContainText('Categorized postings are available');
    await expect(pane).not.toContainText('Spending by category');
    await needs.locator('article').last().scrollIntoViewIfNeeded();
    await snap('ready-to-review');
    await needs.getByRole('button', { name: 'Review category spending chart' }).click();
    await expect(comparison).toContainText('source drill-down');
    await apply('Spending by category');
    await expect(report).toContainText('Known total · 12.00');
    await expect(report).toContainText('Outside spending totals · 2');
    await expand('Music · 12.00', report);
    await report.scrollIntoViewIfNeeded();
    await snap('category-chart');
    await report.getByRole('button', { name: /CloudMusic/ }).click();
    await expect(bill).toBeFocused();
    // Confirm one of the ambiguous postings and explicitly exclude the other.
    const cafe = bill.locator('details').filter({ hasText: 'a2 · Cafe' });
    await expand('a2 · Cafe', bill);
    await press('Link as distinct posting', cafe);
    await expect(report).toContainText('Uncategorized · 5.40');
    await expand('a2 · Cafe', bill);
    await cafe.getByLabel('Category').fill('Food');
    await press('Link as distinct posting', cafe);
    await expand('a3 · Cafe', bill);
    await press('Exclude duplicate', bill.locator('details').filter({ hasText: 'a3 · Cafe' }));
    await expect(report).toContainText('Known total · 17.40');
    await press('Mark reviewed', bill);
    const pine = issuer('Pine Green');
    await expect(replay).toHaveValue('off');
    await replay.selectOption('ask');
    await press('Set replay access', pine);
    await read(pine);
    await expect(bill).toContainText('Posted · Music');
    await pine.getByLabel('Fictional portal').selectOption('prior');
    await press('Update portal', pine);
    await read(pine);
    const prior = pane.locator('article').filter({ hasText: 'b1 · CloudMusic' });
    await expand('b1 · CloudMusic', prior);
    await prior.getByLabel('Category').fill('Music');
    await press('Link as distinct posting', prior);
    await expect(report).toContainText('No comparable prior month');
    await press('Mark reviewed', prior);
    await expect(bill).toContainText(
      'Price increase · CloudMusic · 2030-04 9.00 (b1) → 12.00 (a1)'
    );
    await expect(report).toContainText('No comparable prior month');
    await report
      .getByLabel('Account and source')
      .selectOption({ label: 'Pine Green · pine.invalid' });
    await expect(report).toContainText('2030-04 · 9.00 → 2030-05 · 17.40 · Change 8.40');
    await expect(report).toContainText('Music · 12.00 · previously 9.00');
    await expand('Sources · 2030-04', report);
    await report.getByText(/CloudMusic \(b1\)/).scrollIntoViewIfNeeded();
    await snap('comparable');
    await bill.getByText(/Price increase/).scrollIntoViewIfNeeded();
    await snap('subscription');
    await bill.getByLabel('Correct due date').fill('2030-06-21');
    await press('Save date', bill);
    await button('Design this workspace').click();
    await expect(card).toContainText('What would you like to change?');
    await say('Add a 30-day upcoming payments chart component');
    await expect(comparison).toContainText('30-day chart');
    if (mobile) await button('Open preview').tap();
    const windowPreview = page.locator('.design-preview .design-window');
    await expect(windowPreview).toContainText('Known in window · 200.00');
    await expect(windowPreview).not.toContainText('Pine');
    await windowPreview.locator('summary').first().click();
    await snap('component-preview');
    if (mobile) await button('Back to chat').tap();
    await apply('Upcoming payments');
    const upcoming = app.locator('.design-window');
    await upcoming.getByLabel('Starting on').fill('2030-06-01');
    await expect(upcoming).toContainText('Known in window · 220.00 · 1 incomplete');
    await expand('2030-06-20', upcoming);
    await expect(upcoming.getByText(/Pine Blue/)).toBeVisible();
    await upcoming.scrollIntoViewIfNeeded();
    await snap('upcoming');
    await press('Review rollback');
    await expect(pane.locator('aside')).toContainText(
      'Component: 30-day chart by Due date (remaining) → none'
    );
    await pane
      .locator('aside')
      .getByText(/Changes: Component/)
      .scrollIntoViewIfNeeded();
    await snap('rollback-review');
    await press('Apply this version');
    await expect(upcoming).toHaveCount(0);
    await expect(bill).toContainText('Posted · Music');
    await expect(bill).toContainText('2030-06-21');
    await expect(bill).toContainText('Corrected');
    await expect(replay).toHaveValue('off');
    await expect(pane).toContainText('Reminder routine · off');
    await button('Design this workspace').click();
    await expect(card).toContainText('What would you like to change?');
    await say('Add upcoming payments component and send records');
    await expect(card).toContainText('unsupported');
    await expect(button('Build it')).toHaveCount(0);
    await snap('unsafe-refused');
    await button('Close personal assistant').click();
    await page.reload();
    await expect(upcoming).toHaveCount(0);
    await expect(bill).toContainText('2030-06-21');
    await expect(report).toContainText('Known total · 17.40');
    await expect(replay).toHaveValue('off');

    for (const [topic, name, related, add] of [
      ['library', 'Library loans', 'Books', 'Add library loan'],
      ['music', 'Music projects', 'Sessions', 'Add music production project']
    ]) {
      await create(name);
      if (topic === 'library') await button('I only borrow').click();
      else {
        await card.getByLabel('Status', { exact: true }).check();
        await button('Continue').click();
      }
      await apply(add);
      await press(add);
      await app.getByLabel('Name *', { exact: true }).fill(marker);
      await press('Save record');
      await edit('Add linked ' + related.toLowerCase());
      await expect(comparison).toContainText('by record ID');
      await apply('Add to ' + related);
      await press('Add to ' + related);
      await app.getByLabel('Name *', { exact: true }).fill('Example');
      await press('Save record');
      await expect(app.locator('#notice')).toContainText('parent record');
      await app.getByLabel('Link to').selectOption({ index: 1 });
      await app.getByLabel('Category').fill('Studio');
      await app.getByLabel('Amount').fill('12.25');
      await app.getByLabel('Date', { exact: true }).fill('2030-06-01');
      await press('Save record');
      await page.reload();
      const child = pane.locator('article').filter({ hasText: 'Studio' });
      await expect(child).toContainText(marker);
      await expect(page.locator('body')).not.toContainText(marker);
      await child.scrollIntoViewIfNeeded();
      await snap(topic + '-linked');
      await edit('Add grouped charts');
      await apply('Grouped chart');
      const chart = pane.locator('.ledger-report').last();
      await chart.getByLabel('Measure').selectOption('Amount');
      await chart.getByLabel('Month').selectOption('2030-06');
      await chart.getByLabel('Filter chart').fill('studio');
      await expand('Studio · 12.25', chart);
      await expect(chart).toContainText('Known total · 12.25');
      await chart.scrollIntoViewIfNeeded();
      await snap(topic + '-chart');
      await chart.getByRole('button', { name: /Studio/ }).click();
      await expect(child).toBeFocused();
      await press('Correct', child);
      await app.getByLabel('Amount').fill('13.75');
      await press('Save record');
      await press('Review rollback');
      await expect(pane.locator('aside')).toContainText('Remove grouped charts');
      await press('Apply this version');
      await expect(pane.locator('.ledger-report')).toHaveCount(0);
      await expect(child).toContainText('13.75');
      await expect(child).toContainText('Corrected');
      await expect(child).toContainText(marker);
      await child.scrollIntoViewIfNeeded();
      await snap(topic + '-rollback');
    }
    expect(leaks).toEqual([]);
    expect(wire.observed).toMatchObject({ unexpected: false, leaked: false, calls: 0 });
  } finally {
    wire.close();
  }
});
