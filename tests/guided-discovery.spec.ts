import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { installLocalCdn } from './helpers/offline-cdn';
import { watchDesignModel } from './helpers/workspace-design-model';

// Fresh demo only. LM_STUDIO_BASE_URL=http://127.0.0.1:8940/v1; no keys or live model.
test.skip(process.env.ORI_DESIGN_DEMO !== '1', 'Requires a disposable design demo');
test.use({ hasTouch: true });
test('guided discovery without a usable model', async ({ page, request, baseURL }, info) => {
  test.setTimeout(120000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(?!8765)\d+$/.test(baseURL!))
    throw Error('Use a fresh loopback demo');
  const model = 'ori-discovery-test';
  const wire = await watchDesignModel(model, 'private-marker', true);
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
    const say = async (text: string) => {
      await page.locator('#personalAssistantInput').fill(text);
      await page.locator('#personalAssistantForm [type="submit"]').click();
    };
    const snap = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
    const card = page.locator('.workspace-design').last();
    const mutations: string[] = [];
    page.on('request', r => {
      if (r.url().endsWith('/api/workspace-app')) {
        const { action, mode } = r.postDataJSON();
        if (action !== 'start' && mode !== 'status') mutations.push(mode || action);
      }
    });
    await page.goto('/?view=map');
    if (!(await page.locator('#personalAssistantInput').isVisible()))
      await page.locator('#personalAssistantLauncher').click();
    const goal =
      'I have four credit cards. Help me review them every month, see what I still owe, and spot subscriptions that got more expensive.';
    await say(goal);
    await expect(button('Keep chatting')).toBeVisible();
    await snap('home-offer');
    await button('Keep chatting').click();
    await expect(card).toHaveCount(0);
    await expect(page.locator('#personalAssistantPanel')).toContainText('I can help with that.', {
      timeout: 15000
    });
    await say(goal);
    await expect(page.getByText('I can help with that.', { exact: true })).toHaveCount(2);
    await expect(button('Design this workspace')).toHaveCount(0);
    expect(mutations).toEqual([]);
    await say('I want to manage my personal finances.');
    await button('Design this workspace').press('Enter');
    await button('Review new workspace').click();
    const dialog = page.locator('#nameWorkspaceModal');
    await dialog.locator('#newWorkspaceName').fill('Personal Finance');
    await expect(dialog.getByRole('button', { name: 'Create with manager' })).toBeVisible();
    expect(mutations).toEqual([]);
    await snap('home-review');
    await dialog.getByRole('button', { name: 'Create with manager' }).click();
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    await button('Continue designing this workspace').click();
    await expect(card).toContainText('What would you like to keep track of?');
    const choices = card.locator('.discovery-choices');
    await choices.getByLabel('Credit cards', { exact: true }).press('Space');
    await choices.getByLabel('Credit cards count').fill('4');
    for (const kind of ['Checking accounts', 'Savings accounts']) {
      await choices.getByText(kind, { exact: true }).tap();
      await choices.getByLabel(kind + ' count').fill('1');
    }
    await snap('scope');
    await choices.getByRole('button', { name: 'Continue' }).click();
    for (const name of ['Monthly statement review', 'Payment tracking', 'Subscription monitoring'])
      await choices.getByLabel(name).check();
    await snap('priorities');
    await choices.getByRole('button', { name: 'Continue' }).click();
    await expect(card).toContainText('fictional issuers');
    await expect(card).toContainText('Suggested frequency: monthly');
    await expect(card).toContainText('Needs setup');
    await expect(card).toContainText('Later · 1 × Checking accounts');
    await card.locator('.discovery-brief').scrollIntoViewIfNeeded();
    await snap('statement-proposal');
    await say('Add a live bank connection and a category spending chart');
    const needs = card.locator('.discovery-needs');
    await expect(needs.locator('article')).toHaveCount(2);
    await needs.getByRole('button', { name: 'Defer' }).first().tap();
    await expect(needs).toContainText('Later · Live bank connection');
    await needs.getByRole('button', { name: 'Defer' }).click();
    await expect(needs).toContainText('Later · Category spending chart');
    await needs.locator('article').last().scrollIntoViewIfNeeded();
    await snap('still-wanted');
    await button('Edit choices').click();
    await card.getByLabel('Credit cards count').fill('3');
    await choices.getByRole('button', { name: 'Continue' }).click();
    await expect(card).toContainText('Card 1 of 3');
    await say('What is due tomorrow? Reading check interrupted');
    await expect(card).toContainText('Paused');
    await expect.poll(() => wire.ordinary.has('interrupted')).toBeTruthy();
    await page.reload();
    await button('Resume workspace design').click();
    await expect(card).toContainText('Card 1 of 3');
    await expect(card).toContainText('1 × Checking accounts · 1 × Savings accounts');
    await expect(card).toContainText('Payment tracking · Subscription monitoring');
    await expect(needs).toContainText('Later · Category spending chart');
    await card.locator('.discovery-brief').scrollIntoViewIfNeeded();
    await snap('resumed');
    await button('Build it').click();
    const app = page.frameLocator('iframe.workspace-records');
    await expect(app.getByRole('button', { name: 'Add statement' })).toBeVisible({
      timeout: 15000
    });
    await expect(app.locator('article')).toHaveCount(0);
    await app.getByText('Reminder routine · off').click();
    await expect(app.getByLabel('Trigger')).toHaveValue('month');
    await snap('active');
    await button('Still wanted').click();
    await expect(needs.locator('article')).toHaveCount(2);
    await needs
      .getByLabel('Edit Live bank connection')
      .selectOption({ label: 'Read-only balance sync' });
    await expect(needs).toContainText('Later · Read-only balance sync');
    await needs.getByRole('button', { name: 'Revisit' }).first().click();
    await expect(needs).toContainText('Open · Read-only balance sync');
    await needs.getByRole('button', { name: 'Resolve' }).first().click();
    await expect(needs).toContainText('Resolved · Read-only balance sync');
    await needs.getByRole('button', { name: 'Forget' }).first().click();
    await expect(needs.locator('article')).toHaveCount(1);
    expect(mutations.filter(m => m === 'activate')).toHaveLength(1);
    expect(wire.observed).toMatchObject({ unexpected: false, leaked: false });
  } finally {
    wire.close();
  }
});
