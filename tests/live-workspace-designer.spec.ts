import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { installLocalCdn } from './helpers/offline-cdn';
import { watchDesignModel } from './helpers/workspace-design-model';

// Fresh wt demo only, with LM_STUDIO_BASE_URL=http://127.0.0.1:8940/v1.
test.skip(process.env.ORI_DESIGN_DEMO !== '1', 'Requires a disposable design demo');
test.use({ hasTouch: true });

test('customize the guided design on Overview', async ({ page, request, baseURL }, info) => {
  test.setTimeout(180000);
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
      mandate: 'Help me keep track of projects.',
      focus_areas: ['plan_my_day']
    });
    await post('personal-assistant/hq', {
      request_id: randomUUID(),
      if_version: (await assistant()).state_version,
      name: 'Sample headquarters',
      timezone: 'UTC'
    });
    await post('vault/vaults', { name: 'Private demo', vault_password: randomUUID() });
    const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
    const snap = (name: string) =>
      page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    const say = async (text: string) => {
      await page.locator('#personalAssistantInput').fill(text);
      await page.locator('#personalAssistantForm [type="submit"]').click();
    };
    const card = page.locator('.workspace-design').last();
    const sheet = page.locator('.design-preview');
    const block = (name: string) => sheet.locator(`[data-section="${name}"]`);
    const sections = () =>
      sheet
        .locator('[data-section]')
        .evaluateAll(nodes => nodes.map(el => el.getAttribute('data-section')));
    const mutations: string[] = [];
    page.on('request', r => {
      if (r.url().endsWith('/api/workspace-app')) {
        const { action, mode } = r.postDataJSON();
        if (!['start', 'access'].includes(action) && mode !== 'status')
          mutations.push(mode || action);
      }
    });
    await page.goto('/?view=map');
    await button('New Workspace').click();
    const modal = page.locator('#nameWorkspaceModal');
    await modal.locator('#newWorkspaceName').fill('Personal Finance');
    await modal.getByRole('button', { name: 'Create with manager' }).click();
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    await button('Continue designing this workspace').click();
    await card.getByLabel('Credit cards', { exact: true }).check();
    await card.getByLabel('Credit cards count').fill('4');
    await button('Continue').click();
    await card.getByLabel('Monthly statement review').check();
    await expect(sheet).toHaveCount(0);
    await button('Continue').click();
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('.design-examples > div')).toHaveCount(4);
    const original = mutations.slice();
    await button('Card list').press('Enter');
    await expect(button('Card list')).toBeFocused();
    expect(mutations).toEqual(original);
    await say("Put the ones I haven't reviewed first.");
    await expect(card).toContainText('Unfinished entries first');
    const first = sheet.locator('.design-examples > div').first();
    await expect(first).toContainText('Card 2');
    await snap('selected-conversation');
    await button('Compact rows').press('Enter');
    await expect(button('Show all fields')).toBeVisible();
    await button('Move up').press('Enter');
    await expect.poll(sections).toEqual(['entry', 'list', 'summary']);
    await button('Entry form').dragTo(button('Card list'));
    await expect.poll(sections).toEqual(['list', 'entry', 'summary']);
    await snap('keyboard-and-drag');
    await button('Summary').click();
    await say('Move this above the card list.');
    await expect.poll(sections).toEqual(['summary', 'list', 'entry']);
    await sheet.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(sections).toEqual(['list', 'entry', 'summary']);
    await page.reload();
    await button('Resume workspace design').click();
    await expect.poll(sections).toEqual(['list', 'entry', 'summary']);
    await expect(first).toContainText('Card 2');
    await sheet.getByRole('button', { name: 'Redo' }).click();
    await expect.poll(sections).toEqual(['summary', 'list', 'entry']);
    await snap('resumed-redo');
    await say('Undo');
    await expect.poll(sections).toEqual(['list', 'entry', 'summary']);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await button('Open preview').tap();
    await button('Summary').tap();
    await button('Hide summary').tap();
    await expect(block('summary')).toHaveCount(0);
    await button('Show summary').tap();
    await expect(block('summary')).toHaveCount(1);
    await button('Show dashboard').tap();
    await expect(block('dashboard')).toContainText('Filter records');
    await button('Card list').tap();
    const scroll = sheet.locator('.design-preview-scroll');
    const y = await scroll.evaluate(el => {
      el.scrollTop = 90;
      return el.scrollTop;
    });
    await snap('touch');
    await button('Back to chat').tap();
    await button('Open preview').tap();
    await expect(button('Card list')).toHaveAttribute('aria-pressed', 'true');
    expect(await scroll.evaluate(el => el.scrollTop)).toBe(y);
    await button('Back to chat').tap();
    await expect(card).toContainText('Compact rows');
    const comparison = card.getByRole('region', { name: 'Layout comparison' });
    await button('Compare layouts').tap();
    await expect(comparison).toContainText('No example entries saved');
    await expect(comparison).toContainText('Card list → Entry form → Summary → Dashboard');
    await snap('first-comparison');
    await button('Build it').tap();
    const app = page.frameLocator('iframe.workspace-records');
    await expect(app.getByRole('button', { name: 'Add statement' })).toBeVisible();
    await expect(app.locator('article')).toHaveCount(0);
    await expect(app.getByLabel('Filter records')).toBeVisible();
    await expect(app.locator('[data-section]').first()).toHaveAttribute('data-section', 'list');
    await snap('active');
    await page.setViewportSize({ width: 1280, height: 800 });
    const press = (name: string) => app.getByRole('button', { name, exact: true }).click();
    await press('Add statement');
    await app.getByLabel('Account').fill(marker);
    await app.getByLabel('Period').fill('2030-06');
    await app.getByLabel('Balance').fill('100');
    await app.getByLabel('Due date').fill('2030-06-12');
    await press('Save record');
    const record = app.locator('article').filter({ hasText: marker });
    await press('Correct');
    await app.getByLabel('Due date').fill('2030-06-21');
    await press('Save record');
    await expect(record).toContainText('Corrected');
    const customize = async () => {
      await button('Design this workspace').click();
      await button('Customize layout').click();
      await expect(card).not.toContainText(marker);
      await expect(sheet).not.toContainText(marker);
      await expect(button('Build it')).toHaveCount(0);
      await button('Summary').click();
      await button('Hide summary').click();
      await expect(comparison).toContainText('Remove summary');
      await expect(comparison).toContainText('Keep records and corrections');
    };
    await customize();
    await button('Compare layouts').click();
    await snap('compare-existing');
    const originalFrame = await page.locator('iframe.workspace-records').elementHandle();
    await button('Cancel design').click();
    await expect(card).toContainText('Draft discarded');
    await button('Close personal assistant').click();
    await expect(record).toContainText('2030-06-21');
    expect(await originalFrame!.evaluate(f => f.isConnected)).toBeTruthy();
    await expect(app.locator('[data-section="summary"]')).toBeVisible();
    await customize();
    // A second tab resuming the design advances its revision, not the active app.
    const other = await page.context().newPage();
    await installLocalCdn(other);
    await other.goto(page.url());
    await other.getByRole('button', { name: 'Resume workspace design' }).click();
    await expect(other.locator('.design-comparison')).toContainText('Remove summary');
    await other.close();
    await button('Build it').click();
    await expect(button('Refresh comparison')).toBeVisible();
    await expect(button('Build it')).toBeDisabled();
    await snap('stale');
    await button('Refresh comparison').click();
    await expect(comparison).toContainText('Remove summary');
    await button('Build it').click();
    await expect(app.locator('[data-section="summary"]')).toHaveCount(0);
    await expect(record).toContainText('Corrected');
    await press('Review rollback');
    await expect(app.locator('aside')).toContainText('No access restored');
    await snap('rollback');
    await press('Apply this version');
    await expect(app.locator('[data-section="summary"]')).toBeVisible();
    await expect(record).toContainText('2030-06-21');
    await expect(record).toContainText('Corrected');
    await expect(app.getByText('Reminder routine · off')).toBeVisible();
    await snap('corrected');
    expect(wire.observed).toMatchObject({ unexpected: false, leaked: false });
  } finally {
    wire.close();
  }
});
