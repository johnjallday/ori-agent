import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { installLocalCdn } from './helpers/offline-cdn';
import { watchDesignModel } from './helpers/workspace-design-model';

// Fresh demo only. LM_STUDIO_BASE_URL=http://127.0.0.1:8940/v1; no keys or live model.
test.skip(process.env.ORI_DESIGN_DEMO !== '1', 'Requires a disposable design demo');
test.use({ hasTouch: true });
test('guided discovery without a usable model', async ({ page, request, baseURL }, info) => {
  test.setTimeout(120000);
  page.setDefaultTimeout(12000);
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
    const snap = (name: string) =>
      page.screenshot({ path: info.outputPath(`${name}.png`), animations: 'disabled' });
    const card = page.locator('.workspace-design').last();
    const invitation = card.getByRole('button', { name: 'Design this workspace', exact: true });
    const mutations: string[] = [];
    const carried: string[] = [];
    page.on('request', r => {
      if (r.url().endsWith('/api/workspace-app')) {
        const { action, mode, goal } = r.postDataJSON();
        if (action === 'carry') carried.push(goal);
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
    await expect(invitation).toHaveCount(0);
    expect(mutations).toEqual([]);
    await say('I want to manage my personal finances.');
    await invitation.press('Enter');
    await button('Review new workspace').click();
    const dialog = page.locator('#nameWorkspaceModal');
    const name = dialog.locator('#newWorkspaceName');
    const description = dialog.getByRole('textbox', {
      name: 'What would you like this workspace to help you do?'
    });
    await expect(description).toHaveValue('I want to manage my personal finances.');
    await name.fill('Library loans');
    await expect(description).toHaveValue('I want to manage my personal finances.');
    await description.fill('Help me manage my personal finances.');
    await name.fill('Personal Finance');
    await expect(description).toHaveValue('Help me manage my personal finances.');
    await expect(dialog.getByRole('button', { name: 'Create with manager' })).toBeVisible();
    expect(mutations).toEqual([]);
    await snap('home-review');
    await dialog.getByRole('button', { name: 'Create with manager' }).click();
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    expect(carried).toEqual(['Help me manage my personal finances.']);
    await button('Continue designing this workspace').click();
    await expect(card).toContainText('What would you like to keep track of?');
    const discard = async () => {
      await button('Cancel design').click();
      await expect(card).toContainText('Draft discarded');
      await expect(page.locator('iframe.workspace-records')).toHaveCount(0);
    };
    // First complete the broad Home conversation with a late clarification.
    // Compare it with the same goal as an opener and the two direct paths.
    for (const [index, opening] of [
      goal,
      goal,
      'Help me review my four credit cards each month.',
      'Create a workspace to review credit card statements monthly.'
    ].entries()) {
      await say(opening);
      if (index === 1 || index === 2) await invitation.click();
      await expect(card).toContainText('Suggested frequency: monthly');
      await expect(card).toContainText('Manual statement review');
      await expect(card).not.toContainText(/upload|how many/i);
      if (index < 3) await expect(card).toContainText('Card 1 of 4');
      await card.locator('details').scrollIntoViewIfNeeded();
      await snap('opening-' + index);
      await discard();
    }
    await say('I have four credit cards.');
    await expect(page.locator('#personalAssistantPanel')).toContainText('I can help with that.', {
      timeout: 15000
    });
    await say('Help me review them every month.');
    await invitation.click();
    await expect(card).toContainText('Card 1 of 4');
    await expect(card).toContainText('Suggested frequency: monthly');
    await discard();
    const before = mutations.length;
    await say('Review these statements with me today');
    await expect(page.getByText('I can help with that.', { exact: true })).toHaveCount(2);
    await say('Save a note about my cards');
    const workspace = await page.locator('.workspace-design-slot').getAttribute('data-workspace');
    await expect
      .poll(
        async () =>
          (await (await request.get(`/api/workspaces/${workspace}/notes`)).json()).notes?.length
      )
      .toBe(1);
    await expect(invitation).toHaveCount(0);
    expect(mutations.slice(before).filter(action => action !== 'access')).toEqual([]);
    await snap('ordinary-chat');
    await say('I want to manage my personal finances.');
    await invitation.click();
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
    const sheet = page.locator('.workspace-design-slot .design-preview');
    await expect(sheet).toHaveCount(0);
    await snap('priorities');
    await choices.getByRole('button', { name: 'Continue' }).click();
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('Fictional preview');
    await expect(sheet.locator('.design-examples > div')).toHaveCount(5);
    await expect(sheet).toContainText('Showing 5 of 6 examples');
    await expect(page.locator('iframe.workspace-records')).toHaveCount(0);
    await snap('live-overview');
    await expect(card).toContainText('fictional issuers');
    await expect(card).toContainText('Suggested frequency: monthly');
    await expect(card).toContainText(
      'SimpleFIN Bridge requires separate setup. No automatic reads or payments.'
    );
    await expect(card).toContainText('1 × Checking accounts · 1 × Savings accounts');
    await expect(card).not.toContainText('Later · 1 × Checking accounts');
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
    await expect(sheet.locator('.design-examples > div')).toHaveCount(5);
    await expect(sheet).toContainText('Checking 1');
    await expect(sheet).toContainText('Savings 1');
    await say('What is due tomorrow? Reading check interrupted');
    await expect(card).toContainText('Paused');
    await expect(sheet).toHaveCount(0);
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
    await button('Done').click();
    await button('Close personal assistant').click();
    const design = page
      .locator('.workspace-design-slot')
      .getByRole('button', { name: 'Design this workspace' });
    await design.click();
    await expect(card).toContainText('What would you like to change?');
    await snap('active-edit-options');
    await button('Add a dashboard').click();
    await expect(card).toContainText('Add search and chart');
    await button('Cancel design').click();
    await expect(card).toContainText('Draft discarded');
    await button('Close personal assistant').click();
    await expect(app.getByRole('button', { name: 'Add statement' })).toBeVisible();
    await page.goto('/?view=map');
    await button('New Workspace').click();
    const plain = dialog.getByRole('button', { name: 'Create solo', exact: true });
    const privateApp = dialog.locator('[data-design-switch]');
    await expect(name).toBeFocused();
    await privateApp.click();
    const managed = dialog.getByRole('button', { name: 'Create with manager' });
    await expect(dialog.getByRole('button', { name: 'Design with Ori' })).toHaveCount(0);
    await expect(description).toBeEditable();
    await expect(description).toHaveAttribute(
      'placeholder',
      'For example, help me track books I borrow and when they’re due.'
    );
    await expect(description).toHaveAccessibleDescription(
      'Optional. Leave blank to choose an example later. Don’t include private records or sign-in details.'
    );
    await name.focus();
    await name.press('Tab');
    await expect(description).toBeFocused();
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await snap('new-workspace-dark');
    await name.fill('Personal Finance');
    await expect(plain).toBeHidden();
    await expect(description).toHaveValue('I want to manage my personal finances.');
    await snap('name-suggestion');
    const originalSize = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(description).toBeInViewport({ ratio: 1 });
    await expect(managed).toBeInViewport({ ratio: 1 });
    await expect(privateApp).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    await snap('name-suggestion-mobile');
    await page.setViewportSize(originalSize);
    await name.fill('Music Projects');
    await expect(description).toHaveValue('I want to track music production projects.');
    await description.fill('本'.repeat(401));
    await expect(plain).toBeHidden();
    await managed.click();
    await expect(description).toBeFocused();
    await description.fill('');
    await name.fill('Library loans');
    await expect(description).toHaveValue('');
    await expect(plain).toBeHidden();
    await expect(dialog.locator('[data-creation-material]')).toBeHidden();
    await expect(dialog).toContainText('one new manager');
    await snap('new-workspace-design');
    const beforeStarter = mutations.filter(m => m === 'begin').length;
    await managed.press('Enter');
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    await expect(card).toContainText('What would you like to track?');
    await expect(page).not.toHaveURL(/#design-workspace/);
    await snap('starter');
    expect(carried).toHaveLength(1);
    expect(mutations.filter(m => m === 'begin')).toHaveLength(beforeStarter);
    await button('Personal finances').tap();
    await expect(card).toContainText('What would you like to keep track of?');
    await discard();
    await button('Close personal assistant').click();
    await page.goto('/?view=map');
    await button('New Workspace').click();
    await name.fill('Card reviews');
    await privateApp.click();
    await expect(description).toHaveValue('');
    await description.fill('Review my four credit cards monthly.');
    await expect(plain).toBeHidden();
    await expect(dialog.locator('[data-creation-material]')).toBeHidden();
    await snap('typed-goal');
    await managed.click();
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    expect(carried.at(-1)).toBe('Review my four credit cards monthly.');
    await button('Continue designing this workspace').click();
    await expect(card).toContainText('Card 1 of 4');
    await expect(card).toContainText('Suggested frequency: monthly');
    await discard();
    await button('Close personal assistant').click();
    await page.goto('/?view=map');
    await button('New Workspace').click();
    await name.fill('Projects');
    await dialog.locator('[data-create-files]').setInputFiles({
      name: 'example.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Fictional')
    });
    await expect(description).toBeHidden();
    await expect(managed).toBeHidden();
    await expect(privateApp).toBeHidden();
    await dialog.getByLabel('Goal').fill('Discard this goal');
    await expect(plain).toBeEnabled();
    await expect(dialog.getByRole('button', { name: 'Remove example.txt' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await button('New Workspace').click();
    await expect(name).toHaveValue('Projects');
    await expect(dialog.getByLabel('Goal')).toHaveValue('');
    await expect(dialog.locator('[data-creation-material]')).toBeVisible();
    await name.fill('Music projects');
    await expect(dialog.getByLabel('Goal')).toHaveValue('');
    await name.press('Enter');
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    await page
      .locator('.workspace-design-slot summary')
      .filter({ hasText: 'Design this workspace' })
      .click();
    expect(carried).toHaveLength(2);
    await expect(button('Hire a manager')).toBeVisible();
    await button('Review manager setup').click();
    await page.locator('#addAgentModal #createAgentBtn').click();
    await expect(page.locator('#addAgentModal')).toBeHidden({ timeout: 15000 });
    await page.reload();
    await expect(button('Use a private blueprint')).toBeVisible();
    await snap('overview-design');
    await design.press('Enter');
    await button('Library loans').click();
    await button('I only borrow').click();
    await expect(card).toContainText('Preview · fictional example');
    await discard();
    await button('Close personal assistant').click();
    await design.click();
    await card.getByText('Something else', { exact: true }).click();
    const topic = card.getByLabel('Topic', { exact: true });
    await topic.fill('Garden harvests');
    await snap('custom-topic');
    await topic.press('Enter');
    await expect(card.locator('.discovery-question')).toContainText('Garden harvests');
    await discard();
    expect(mutations.filter(m => m === 'activate')).toHaveLength(1);
    for (const [subject, answer, name] of [
      ['library loans with due dates', 'Shelf code', 'library'],
      ['music production projects', 'Mix reference', 'music']
    ]) {
      if (name === 'music') {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
      }
      await say('Track ' + subject);
      await expect(card).toContainText('local suggestion');
      await expect(card).toContainText(
        name === 'music' ? 'Music production projects' : 'Library loans'
      );
      await expect(card).not.toContainText(/statement review|financ|credit card/i);
      await expect(card).toContainText('?');
      await expect(card.locator('button').first()).toBeVisible();
      await expect(card.locator('.discovery-question')).toBeInViewport({ ratio: 0.95 });
      expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
      await snap(name + '-question');
      await button('Something else').tap();
      await say(answer);
      await expect(card.locator('details')).toContainText(answer);
      await card.locator('details').scrollIntoViewIfNeeded();
      await snap(name + '-preview');
      if (name === 'music') {
        await say('Review my credit card statements every month');
        await expect(button('Build it')).toHaveCount(0);
        await button('Keep current design').tap();
        await expect(card.locator('details')).toContainText(answer);
        await snap('kept-edits');
      }
      await discard();
    }
    expect(wire.observed).toMatchObject({ unexpected: false, leaked: false });
  } finally {
    wire.close();
  }
});
