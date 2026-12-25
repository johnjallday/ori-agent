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
  const pass = randomUUID();
  if ((await (await request.get('/api/vault/vaults')).json()).vaults?.length)
    throw new Error('Start a fresh isolated demo');
  await post('/api/vault/vaults', { name: 'Demo ledger', vault_password: pass });
  const vault = (await (await request.get('/api/vault/vaults')).json()).vaults[0].id;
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
    if (name === 'Monthly') await dialog.locator('[data-design-switch]').click();
    await dialog
      .getByRole('button', {
        name: name !== 'Monthly' ? 'Create solo' : 'Create with manager',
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
  await click(p, 'Add workspace');
  await create('Library');
  await click(p, 'Hire a manager');
  const manager = p.locator('#addAgentModal');
  await manager.locator('#createAgentBtn').click();
  await expect(manager).toBeHidden({ timeout: 15000 });
  await p.reload();
  await click(p, 'Ask your assistant');
  const card = p.locator('.workspace-design').last();
  const slot = p.locator('.workspace-design-slot');
  const workspace = await slot.getAttribute('data-workspace');
  const notes = async () =>
    (await (await request.get(`/api/workspaces/${workspace}/notes`)).json()).notes || [];
  const toolboxes = async () => {
    const r = await request.get(`/api/workspaces/${workspace}/toolboxes`);
    expect(r.ok()).toBeTruthy();
    const state = await r.json();
    // Calendar and other ordinary workspace updates advance this independent counter.
    delete state.workspace_version;
    expect(state.toolboxes).toBeDefined();
    return state;
  };
  const initial = await toolboxes();
  const ordinary = async (stage: string) => {
    const before = model.observed.calls;
    await say(p, `Reading check ${stage}: what is due tomorrow?`);
    await expect(p.locator('#personalAssistantPanel')).toContainText(`Reading reply ${stage}.`, {
      timeout: 15000
    });
    expect(model.ordinary.has(stage)).toBeTruthy();
    expect(model.observed.calls).toBe(before);
  };
  const answers = card.locator('.workspace-design-answers button');
  const discovery = async () => {
    await expect(answers.first()).toBeVisible({ timeout: 35000 });
    expect(await answers.count()).toBeGreaterThanOrEqual(2);
    expect(await answers.count()).toBeLessThanOrEqual(4);
    await expect(card).toContainText('?');
  };
  await ordinary('before');
  const unfamiliar = 'I need a way to keep track of the glaze experiments in my pottery studio.';
  await say(p, unfamiliar);
  await discovery();
  await expect(card).toContainText(/glaze|firing|pottery|ceramic/i);
  const question = await card.locator('div p').first().textContent();
  const options = await answers.allTextContents();
  await snap('open-discovery');
  await say(p, 'What is due tomorrow? Reading check interrupted');
  await expect.poll(() => model.ordinary.has('interrupted')).toBeTruthy();
  await expect(card).toContainText('Paused');
  await p.reload();
  await click(p, 'Resume workspace design');
  await discovery();
  expect(await answers.allTextContents()).toEqual(options);
  await expect(card).toContainText(question!);
  await answers.first().click();
  await expect(card).toContainText('fictional example', { timeout: 35000 });
  await expect(card).not.toContainText('local suggestion');
  const firstFields = await card.locator('details div').allTextContents();
  expect(firstFields.length).toBeGreaterThanOrEqual(2);
  await snap('open-choice');
  await click(p, 'Cancel design');
  await expect(card).toContainText('discarded');
  await say(p, 'I want to keep track of the music I am producing.');
  await discovery();
  await expect(card).toContainText(/music|track|production|song|arrangement|piece/i);
  expect(await answers.allTextContents()).not.toEqual(options);
  const previousQuestion = await card.locator('div p').first().textContent();
  await snap('another-workflow');
  await click(p, 'Ask another way');
  await expect(card).not.toContainText(previousQuestion!, { timeout: 35000 });
  await discovery();
  await snap('new-angle');
  await click(p, 'Cancel design');
  await expect(card).toContainText('discarded');
  await say(p, 'Track borrowed books with due dates.');
  await discovery();
  await say(p, 'I only borrow');
  await expect(card).toContainText('Borrowed books', { timeout: 35000 });
  await expect(card).not.toContainText('Borrowed and Lent');
  await expect(card).not.toContainText('Direction ·');
  await say(p, 'Scan covers');
  await expect(card).toContainText('manual entry instead');
  await click(p, 'Cancel design');
  await expect(card).toContainText('discarded');
  await expect(p.locator('iframe.workspace-records')).toHaveCount(0);
  await ordinary('cancelled');
  model.malformedOnce();
  await say(p, 'Track pottery experiments with a dashboard.');
  await expect(card).toContainText('local suggestion');
  await expect(card).toContainText('fictional example');
  await snap('guided-fallback');
  await p.route('**/api/workspace-app', async route => {
    if (route.request().postDataJSON()?.action === 'activate')
      return route.fulfill({ status: 409, body: 'The workspace changed. Review again.' });
    return route.continue();
  });
  await click(p, 'Build it');
  await expect(card).toContainText('workspace changed');
  await expect(card).not.toContainText(/active on Overview|ready/);
  await p.unroute('**/api/workspace-app');
  await click(p, 'Cancel design');
  await expect(card).toContainText('discarded');
  await ordinary('failed');
  const beforeDecline = model.observed.calls;
  // Change only the offer shown by the test. No keys or external endpoint.
  await p.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (input, options) => {
      const response = await original(input, options);
      if (input !== '/api/workspace-app' || JSON.parse(String(options?.body)).action !== 'start')
        return response;
      window.fetch = original;
      const body = await response.json();
      body.advisor.local = false;
      body.advisor.label = 'Example external service';
      return Response.json(body);
    };
  });
  await say(p, 'Track borrowed books with due dates, just build it');
  await expect(card).toContainText('Example external service');
  await click(p, 'Keep local');
  await expect(card).toContainText('fictional example');
  await click(p, 'Cancel design');
  await expect(card).toContainText('discarded');
  expect(model.observed.calls).toBe(beforeDecline);
  expect(await notes()).toHaveLength(0);
  expect(await toolboxes()).toEqual(initial);
  decisions.length = 0;
  await say(p, 'Track borrowed books with due dates.');
  await discovery();
  await expect(card).toContainText('Manager · Workspace design');
  await snap('discovery');
  await say(p, 'Friends take mine home as well.');
  await expect(card).toContainText('Borrowed and Lent', { timeout: 35000 });
  await say(p, 'Add a field for author');
  await expect(card).toContainText('Author', { timeout: 35000 });
  expect(decisions.map(d => d.stage)).toEqual(['discover', 'direction']);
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
  // Deliver the real mutation once, then lose its HTTP response.
  let activations = 0;
  p.on('request', r => {
    if (r.url().endsWith('/api/workspace-app') && r.postDataJSON()?.action === 'activate')
      activations++;
  });
  await p.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (input, options) => {
      const response = await original(input, options);
      if (
        input === '/api/workspace-app' &&
        JSON.parse(String(options?.body)).action === 'activate' &&
        response.ok
      ) {
        window.fetch = original;
        throw new TypeError('Simulated response loss');
      }
      return response;
    };
  });
  await click(p, 'Build it');
  const selector = 'iframe.workspace-records';
  const app = p.frameLocator(selector);
  const add = app.getByRole('button', { name: 'Add book', exact: true });
  await expect(add).toBeVisible({ timeout: 15000 });
  await expect(p.locator('#personalAssistantInput')).toBeHidden();
  await expect(app.getByRole('button', { name: 'Lent', exact: true })).toBeVisible();
  expect(activations).toBe(1);
  await snap('empty');
  await add.focus();
  await add.press('Enter');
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
  await ordinary('after');
  expect(await notes()).toHaveLength(0);
  expect(await toolboxes()).toEqual(initial);
  await say(p, 'Save that as a note.');
  await expect.poll(async () => (await notes()).length, { timeout: 12000 }).toBe(1);
  await snap('note');
  await say(p, 'Add a dashboard and a return form and calculate days remaining');
  await expect(card).toContainText('Isolated tests passed', { timeout: 35000 });
  await expect(card).toContainText('Add completion form');
  await expect(card).toContainText('Manager · Workspace design');
  await say(p, 'Send records to another workspace with network access');
  await expect(card).toContainText('unsupported');
  await say(p, 'Calculate 999 days early');
  await expect(card).toContainText('failed its isolated tests', { timeout: 35000 });
  await expect(pane).toContainText(marker);
  await expect(pane).not.toContainText('Return form');
  await snap('failed-tool');
  await click(p, 'Check current draft');
  await expect(card).toContainText('Isolated tests passed');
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
  expect(await notes()).toHaveLength(1);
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
  await post(`/api/vault/lock?vault_id=${vault}`, {});
  await expect(p.locator(selector)).toHaveCount(0, { timeout: 9000 });
  await snap('closed');
  await post('/api/vault/unlock', { vault_id: vault, vault_password: pass });
  await click(p, 'Reopen records');
  await expect(pane).toContainText(marker);
  await p.route('**/workspace-surface-assets/workspace-app.js', route => route.abort('failed'));
  await p.reload();
  await expect(p.getByRole('link', { name: 'Review access or recover records' })).toBeVisible({
    timeout: 17000
  });
  await expect(p.locator('body')).not.toContainText(marker);
  await snap('recovery');
  await p.unroute('**/workspace-surface-assets/workspace-app.js');
  await p.reload();
  await expect(pane).toContainText(marker, { timeout: 12000 });
  await expect(pane).toContainText('2030-06-26');
  await expect(pane.getByRole('heading', { name: /Pine Green/ })).toHaveCount(0);
  const finance = await slot.getAttribute('data-workspace');
  const outstanding = async () => {
    const response = await request.get('/api/personal-hq/followups?status=open');
    const { followups } = await response.json();
    expect(JSON.stringify(followups)).not.toContain(marker);
    const items = followups.filter(
      (v: { source?: { type: string; id: string } }) =>
        v.source?.type === 'private_app' && v.source.id.startsWith(`${finance}:`)
    );
    expect(items.length).toBeGreaterThan(0);
    expect(new Set(items.map((v: { source: { id: string } }) => v.source.id)).size).toBe(
      items.length
    );
    return items;
  };
  const first = await outstanding();
  await expand('Reminder routine');
  await press('Run now');
  expect(await outstanding()).toHaveLength(first.length);
  await p.goto('/?view=map');
  const tile = p.locator(`.ws-map-tile[data-ws-id="${first[0].workspace_id}"]`);
  await tile.focus();
  await p.keyboard.press('Enter');
  await expect(p).toHaveURL(/\/workspaces\//);
  const overview = p.getByRole('button', { name: 'Overview', exact: true });
  if (await overview.isVisible()) await overview.click();
  const decisionLink = p
    .locator(`.workspace-followups a[href^="/workspace-app#${finance}:"]`)
    .first();
  await expect(decisionLink).toBeVisible({ timeout: 12000 });
  await snap('hq');
  await decisionLink.click();
  await p.getByRole('combobox', { name: 'Vault' }).selectOption(vault);
  await click(p, 'Open private app');
  await expect(p.getByText('Needs your review', { exact: true })).toBeVisible();
  await p.getByRole('link', { name: '← Workspace' }).click();
  await expect(pane).toContainText(marker, { timeout: 12000 });
  await p.goto('/?view=map');
  await click(p, 'Add workspace');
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
  // Exercise the older record format (created by apply, no conversation ID)
  // and an actual revoked grant without injecting a saved state.
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.getByRole('link', { name: 'Records & recovery' }).first().click();
  await p.getByRole('combobox', { name: 'Vault' }).selectOption(vault);
  await click(p, 'Open private app');
  await p.getByLabel('Correct due date').fill('2030-06-28');
  await click(p, 'Save date');
  await expect(p.locator('#app')).not.toHaveAttribute('inert', '');
  await click(p, 'Disconnect · keep records');
  await expect(p.getByLabel('Replay', { exact: true })).toHaveCount(0);
  await p.getByRole('link', { name: '← Workspace' }).click();
  await expect(pane).toContainText('2030-06-28', { timeout: 12000 });
  await expect(pane.locator('article')).toHaveCount(1);
  await expect(pane.getByLabel('Replay', { exact: true })).toHaveCount(0);
  await snap('older-design');
  await p.goto('/?view=map');
  await click(p, 'Add workspace');
  await create('Studio');
  await click(p, 'Hire a manager');
  await manager.locator('#createAgentBtn').click();
  await expect(manager).toBeHidden({ timeout: 15000 });
  await p.reload();
  await click(p, 'Ask your assistant');
  await say(p, unfamiliar);
  await discovery();
  await say(p, 'Something different: remember the clay body and the surface texture after firing.');
  await expect(card).toContainText('fictional example', { timeout: 35000 });
  await expect(card).not.toContainText('local suggestion');
  const different = await card.locator('details div').allTextContents();
  expect(different).not.toEqual(firstFields);
  expect(different.join(' ')).toMatch(/clay|texture/i);
  await snap('open-alternative');
  await click(p, 'Build it');
  await pane.getByRole('button', { name: /^Add / }).first().click();
  await expect(pane).toContainText(/clay|texture/i);
  await pane.locator('input[type="text"]').first().fill(marker);
  await snap('open-form');
  await press('Save record');
  await expect(pane).toContainText(marker);
  await p.reload();
  await expect(pane).toContainText(marker, { timeout: 15000 });
  await expect(p.locator('body')).not.toContainText(marker);
  await snap('open-active');
  expect(model.observed).toMatchObject({ unexpected: false, leaked: false });
  expect(model.observed.calls).toBeGreaterThanOrEqual(4);
});
