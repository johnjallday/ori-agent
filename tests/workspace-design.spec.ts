import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { installLocalCdn } from './helpers/offline-cdn';
import { watchDesignModel } from './helpers/workspace-design-model';
import { recordsOnOverview, useStatementReview } from './helpers/workspace-design-records';
const marker = 'LOCAL-BOOK-98765';
let model: Awaited<ReturnType<typeof watchDesignModel>>;
test.afterEach(() => model?.close());

// Mutates a disposable wt demo's settings. Never run against a personal server.
test.skip(process.env.ORI_DESIGN_DEMO !== '1', 'Requires an isolated workspace design demo');
const localModel = process.env.ORI_DESIGN_MODEL || 'google/gemma-4-e4b';
const click = (page: Page, label: string) =>
  page.getByRole('button', { name: label, exact: true }).last().click();
const say = async (page: Page, goal: string) => {
  const input = page.locator('#personalAssistantInput');
  await expect(input).toBeEditable();
  await input.fill(goal);
  await page.locator('#personalAssistantForm [type="submit"]').click();
};
test('visible manager discovery and Home handoff', async ({ page: p, request }, testInfo) => {
  test.setTimeout(220000);
  p.setDefaultTimeout(12000);
  const base = new URL(testInfo.project.use.baseURL!);
  if (!['localhost', '127.0.0.1'].includes(base.hostname) || base.port === '8765')
    throw new Error('Use a disposable loopback wt demo only');
  model = await watchDesignModel(localModel, marker);
  await installLocalCdn(p);
  await request.post('/api/onboarding/skip');
  async function post(path: string, data: object) {
    const response = await request.post(path, { data });
    expect(response.ok(), path + ' ' + response.status()).toBeTruthy();
  }
  await post('/api/settings/workspace-root', { workspace_root: '' });
  await post('/api/settings/system-model', { provider: 'lmstudio', model: localModel });
  const assistant = async () =>
    (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  let state = await assistant();
  if (state.state === 'needs_hire') {
    await post('/api/personal-assistant/hire', {
      request_id: randomUUID(),
      if_version: state.state_version || 0,
      display_name: 'Rowan',
      mandate: 'Help me keep track of my projects.',
      focus_areas: ['plan_my_day']
    });
    state = await assistant();
  }
  if (state.state === 'needs_hq')
    await post('/api/personal-assistant/hq', {
      request_id: randomUUID(),
      if_version: state.state_version,
      name: 'Sample headquarters',
      timezone: 'UTC'
    });
  if (!(await (await request.get('/api/vault/vaults')).json()).vaults?.length)
    await post('/api/vault/vaults', { name: 'Demo ledger', vault_password: randomUUID() });
  const decisions: any[] = [];
  p.on('response', async r => {
    if (!r.url().endsWith('/api/workspace-app') || !r.ok()) return;
    const { decision } = await r.json().catch(() => ({}));
    if (decision) {
      decisions.push(decision);
      console.log('decision', JSON.stringify(decision));
    }
  });
  const snap = (name: string) => p.screenshot({ path: testInfo.outputPath(name + '.png') });
  const suffix = Date.now().toString().slice(-6);
  const create = async (name: string) => {
    const dialog = p.locator('#nameWorkspaceModal');
    await dialog.locator('input#newWorkspaceName').fill(name + ' ' + suffix);
    await dialog
      .getByRole('button', {
        name: name !== 'Monthly' ? 'Create' : 'Create with manager',
        exact: true
      })
      .click();
    await expect(p).toHaveURL(/\/workspaces\//, { timeout: 18000 });
  };
  p.on('pageerror', e => console.log('page error', e.message.slice(0, 110)));
  p.on('console', m => {
    if (m.type() === 'error' && /sandbox|CORS|Content Security|workspace-surface/.test(m.text()))
      console.log(m.text().slice(0, 240));
  });
  p.on('response', r => {
    if (r.url().includes('/workspace-surface') && !r.ok())
      console.log('frame response', r.status());
  });
  p.on('response', async r => {
    if (r.url().endsWith('/api/workspace-app') && !r.ok())
      console.log('app request', r.status(), (await r.text().catch(() => '')).slice(0, 100));
  });
  await p.goto('/?view=map');
  await click(p, 'New Workspace');
  await create('Library');
  await click(p, 'Hire a manager');
  const manager = p.locator('#addAgentModal');
  await manager.locator('#createAgentBtn').click();
  await expect(manager).toBeHidden({ timeout: 15000 });
  await p.reload();
  await click(p, 'Ask your assistant');
  await say(p, 'Track borrowed books with due dates.');
  const card = p.locator('.workspace-design').last();
  await expect(card).toContainText('Do you only borrow', { timeout: 40000 });
  await expect(card).toContainText('Manager · Workspace design');
  await snap('discovery');
  await say(p, 'Friends take mine home as well.');
  await expect(card).toContainText('Borrowed and Lent', { timeout: 35000 });
  await say(p, 'Add a field for author');
  await expect(card).toContainText('Author', { timeout: 35000 });
  expect(decisions.length).toBe(3);
  for (const d of decisions) {
    expect(d.calls).toBe(1);
    expect(d.fallback).toBe(false);
    expect(d.input_tokens + d.reserve).toBeLessThanOrEqual(d.window);
  }
  await snap('proposal');
  await click(p, 'Pause');
  await p.reload();
  await click(p, 'Resume workspace design');
  await expect(card).toContainText('Author');
  await click(p, 'Build it');
  const selector = 'iframe.workspace-records';
  const app = p.frameLocator(selector);
  const add = app.getByRole('button', { name: 'Add book', exact: true });
  await expect(add).toBeVisible({ timeout: 15000 });
  await expect(p.locator('#personalAssistantInput')).toBeHidden();
  await expect(app.getByRole('button', { name: 'Lent', exact: true })).toBeVisible();
  await snap('empty');
  await add.click();
  await app.getByLabel('Name').fill(marker);
  await app.getByLabel('Due date').fill('2030-05-06');
  await app.getByLabel('Direction').selectOption({ label: 'Lent' });
  await app.getByText('Save record').click();
  await expect(app.getByText(marker)).toBeVisible();
  await p.reload();
  await expect(app.getByText(marker)).toBeVisible({ timeout: 15000 });
  await expect(p.locator('body')).not.toContainText(marker);
  expect(
    await p.locator(selector).evaluate((node: HTMLIFrameElement) => node.contentDocument === null)
  ).toBeTruthy();
  await app.getByRole('button', { name: 'Borrowed', exact: true }).click();
  await expect(app.getByText(marker)).toBeHidden();
  await app.getByRole('button', { name: 'Lent', exact: true }).click();
  await expect(app.getByText(marker)).toBeVisible();
  await snap('active');
  const { pane, expand, press, enableRoutine, teach } = recordsOnOverview(p);
  await click(p, 'Ask your assistant');
  await say(p, 'Add a return form and calculate days remaining');
  await expect(card).toContainText('Isolated tests passed', { timeout: 35000 });
  await expect(card).toContainText('Add completion form');
  await expect(card).toContainText('Manager · Workspace design');
  await snap('change-review');
  await click(p, 'Build it');
  await expect(app.getByText('Calculation · off')).toBeVisible();
  await expand('Calculation · off');
  await app.getByLabel('Calculation access').selectOption('ask');
  await press('Save access');
  await expand('Calculation · ask');
  await press('Calculate now');
  await expect(app.locator('article strong')).toContainText('days remaining');
  await expand('Return form');
  await snap('return-form');
  await press('Mark returned');
  await expect(app.getByText('Yes', { exact: true })).toBeVisible();
  await press('Correct');
  await app.getByLabel('Author').fill('Example Writer');
  await press('Save record');
  await enableRoutine();
  await expect(app.getByText(/Skipped calculation/)).toBeVisible();
  await snap('loan-reminder');
  await press('Review rollback');
  await press('Apply this version');
  await expect(pane).toContainText('Example Writer');
  await expect(pane).not.toContainText('Return form');
  await expect(pane).toContainText('Reminder routine · off');
  await p.goto('/?view=map');
  if (!(await p.locator('#personalAssistantInput').isVisible()))
    await p.locator('#personalAssistantLauncher').click();
  await say(p, 'Create a workspace to review credit card statements monthly');
  await click(p, 'Review new workspace');
  await create('Monthly');
  await click(p, 'Continue designing this workspace');
  await expect(card).toContainText('fictional issuers', { timeout: 40000 });
  await snap('home-handoff');
  await say(p, 'Put cards that still need review first');
  await expect(card).toContainText('Unfinished entries first', { timeout: 35000 });
  await click(p, 'Build it');
  const data = await useStatementReview(p, marker, snap);
  await p.reload();
  await expect(pane).toContainText(marker, { timeout: 12000 });
  await expect(pane).toContainText('2030-06-26');
  await expect(pane.getByRole('heading', { name: /Pine Green/ })).toHaveCount(0);
  await p.goto('/?view=map');
  await click(p, 'New Workspace');
  await create('Fresh');
  await click(p, 'Hire a manager');
  await manager.locator('#createAgentBtn').click();
  await expect(manager).toBeHidden({ timeout: 15000 });
  await p.reload();
  await click(p, 'Use a private blueprint');
  await p.setViewportSize({ width: 390, height: 844 });
  await p.emulateMedia({ colorScheme: 'dark' });
  await app.getByRole('textbox', { name: 'Private blueprint' }).fill(data);
  await press('Test and review design');
  await expect(app.getByText('Fictional example')).toBeVisible();
  await snap('compact-review');
  await press('Apply this version');
  await expect(pane).not.toContainText(marker);
  await expect(pane.locator('article')).toHaveCount(0);
  await expect(pane).toContainText('Reminder routine · off');
  await teach('Pine Green');
  await expect(app.getByText('Still owed · 100.00')).toBeVisible();
  await app.getByText('Still owed · 100.00').scrollIntoViewIfNeeded();
  await snap('compact-import');
  expect(model.observed).toMatchObject({ unexpected: false, leaked: false });
  expect(model.observed.calls).toBeGreaterThanOrEqual(4);
});
