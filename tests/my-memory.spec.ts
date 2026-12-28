import { expect, test } from '@playwright/test';
import { readFile, realpath, mkdir, readdir, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_MEMORY_DEMO;
test.skip(!sandbox, 'Requires a fresh isolated wt demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 100000 });

test.beforeEach(async ({ baseURL, request, page }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = await realpath(sandbox!);
  expect(root).toMatch(/\/ori-demo\.[^/]+$/);
  expect((await readFile(join(root, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    'worktree=' + (await realpath('.'))
  );
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(root);
  page.setDefaultTimeout(10000);
  await installLocalCdn(page);
});

test('My Memory uses the same approved facts on the bookshelf and Profile', async ({
  page,
  request
}) => {
  const root = await realpath(sandbox!);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  const path = await freshGuidedHQ(request);
  expect(
    (await request.post('/api/personal-hq/first-visit-state', { data: { state: 'done' } })).ok()
  ).toBeTruthy();
  const capture = (name: string) =>
    page.screenshot({ path: 'tasks/evidence-my-memory/' + name + '.png', animations: 'disabled' });
  const facts = page.locator('#reviewedKnowledgeFacts');
  const memory = page.locator('#personalHQKnowledge');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const trip = 'I am going to Lisbon in May.';
  const train = 'I prefer trains to flights.';
  const routine = 'I bake bread on Fridays.';
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(path);
  await page.locator('[data-office-action="memory"]').first().click();
  await capture('bookshelf');
  await page.locator('[data-office-action="my-memory"]').press('Enter');
  await expect(facts).toContainText('No approved facts');
  await capture('empty');
  await memory.locator('summary').click();
  for (const text of [trip, train, 'Friday routine']) {
    await page.locator('#personalHQFactText').fill(text);
    await button('Save this fact').click();
    await expect(facts).toContainText(text);
  }
  await capture('saved');
  const flow = page.locator('.memory-flow');
  const act = (name: string) => flow.getByRole('button', { name, exact: true });
  const selectTravel = async () => {
    await expect(flow.getByRole('checkbox')).toHaveCount(3);
    await expect(flow.locator(':checked')).toHaveCount(0);
    await expect(act('Preview text')).toBeDisabled();
    await flow.getByLabel(trip).check();
    await flow.getByLabel(train).check();
  };
  await page.locator('#personalHQKnowledgeStatus button').click();
  await selectTravel();
  await capture('selection');
  const before = await clipboard();
  await act('Preview text').click();
  await expect(flow.locator('pre')).toContainText(train);
  await act('Cancel').click();
  expect(await clipboard()).toBe(before);
  const friday = facts.locator('article').filter({ hasText: 'Friday routine' });
  await friday.getByText('Edit', { exact: true }).click();
  await friday.locator('textarea').fill(routine);
  await button('Save exact wording').click();
  await expect(facts).toContainText(routine);
  await memory.locator('summary').click();
  await expect(facts.getByText('From you')).toHaveCount(3);
  await capture('shelf-facts');
  await page.keyboard.press('Escape');
  await expect(page.locator('#memoryShelf')).toBeHidden();
  await page.getByRole('link', { name: /Assistant memory in Profile/ }).click();
  await expect(facts.locator('article')).toHaveCount(3);
  for (const text of [trip, train, routine]) await expect(facts).toContainText(text);
  await memory.scrollIntoViewIfNeeded();
  await capture('profile');
  await page.locator('#exportMemory').click();
  await selectTravel();
  await act('Preview text').click();
  const expected = '- ' + trip + '\n- ' + train;
  await expect(flow.locator('pre')).toHaveText(expected);
  await capture('copy-preview');
  await page.evaluate(() => {
    const target = navigator.clipboard;
    const write = target.writeText.bind(target);
    target.writeText = () => {
      target.writeText = write;
      return Promise.reject(new Error('clipboard denied'));
    };
  });
  await act('Copy text').click();
  await expect(act('Retry copy')).toBeVisible();
  expect(await clipboard()).toBe(before);
  await capture('copy-denied');
  await act('Retry copy').click();
  await expect(flow).toContainText('Copied to clipboard');
  expect(await clipboard()).toBe(expected);
  await capture('copied');
  await act('Done').click();
  const target = join(root, 'Travel');
  await mkdir(target);
  const file = join(target, 'Ori Memory', 'About me.md');
  const folder = async () => {
    await page.locator('#exportMemory').click();
    await selectTravel();
    await act('Save a folder…').click();
    await flow.getByRole('textbox').fill(target);
    await act('Preview folder').click();
    await expect(flow).toContainText(file);
    await expect(flow.locator('pre')).toContainText('# About me');
  };
  await folder();
  const markdown = await flow.locator('pre').textContent();
  expect(markdown).toBe('# About me\n\n' + expected + '\n');
  await capture('folder-preview');
  await act('Cancel').click();
  expect(await readdir(target)).toEqual([]);
  expect(await clipboard()).toBe(expected);
  // Revoke write access only on the empty directory we just made.
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    await folder();
    await chmod(target, 0o500);
    try {
      await act('Save folder').click();
      await expect(flow).toContainText('Write access denied');
      await capture('folder-denied');
      expect(await readdir(target)).toEqual([]);
    } finally {
      await chmod(target, 0o700);
    }
    await act('Cancel').click();
  }
  await folder();
  await act('Save folder').click();
  await expect(flow).toContainText('Folder saved');
  await capture('folder-saved');
  await act('Done').click();
  expect(await readFile(file, 'utf8')).toBe(markdown);
  await folder();
  await act('Save folder').click();
  await expect(flow).toContainText('already exists');
  await capture('collision');
  await act('Change folder').click();
  await act('Choose folder…').click();
  await expect(flow).toContainText('picker unavailable');
  await capture('picker-off');
  await page.route(
    '**/api/personal-assistant/knowledge/folder-preview',
    route => route.fulfill({ json: { cancelled: true } }),
    { times: 1 }
  );
  await act('Choose folder…').click();
  await expect(flow).toContainText('No folder chosen');
  await act('Cancel').click();
  expect(await readFile(file, 'utf8')).toBe(markdown);
  const writes: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && /system-model|home-assistant\/ask|provider-choice/.test(r.url()))
      writes.push(r.url());
  });
  await page.locator('#previewProviderMemory').click();
  const provider = flow.getByLabel('AI provider');
  await expect(provider).toBeVisible();
  await provider.selectOption('claude');
  await expect(flow.locator('.memory-fit')).toContainText(trip);
  await capture('claude-preview');
  await provider.selectOption('openai');
  await expect(flow.locator('.memory-fit')).toContainText(routine);
  await capture('openai-preview');
  await act('Close').click();
  expect(writes).toEqual([]);

  // Simulate the presence of an API key in the picker only. Confirmation
  // here is cancelled, so the server never needs a cloud account.
  await page.route('**/api/providers', route =>
    route.fulfill({
      json: { providers: [{ name: 'claude', available: true, display_name: 'Claude' }] }
    })
  );
  await page.route('**/api/settings/available-models?provider=claude', route =>
    route.fulfill({ json: { available: true, models: ['sonnet'] } })
  );
  await page.goto('/settings#system-model');
  await page.locator('#systemModelProvider').selectOption('claude');
  await page.locator('#systemModelModel').selectOption('sonnet');
  await page.locator('#saveSystemModelBtn').click();
  await expect(flow).toContainText('Claude · sonnet');
  await expect(flow).toContainText(train);
  await flow.getByRole('checkbox').check();
  await capture('model-preview');
  await act('Cancel').click();
  expect(writes).toEqual([]);
  const review = async (key: string) =>
    (
      await request.get('/api/personal-assistant/knowledge/provider-preview?provider=' + key)
    ).json();
  const toggle = flow.getByRole('checkbox');
  expect((await review('claude')).allowed).toBe(false);
  await page.goto('/profile');
  await page.route(
    '**/api/personal-assistant/knowledge/provider-preview?*',
    route => route.fulfill({ status: 503, json: { error: 'Unavailable' } }),
    { times: 1 }
  );
  await page.locator('#previewProviderMemory').click();
  await expect(flow).toContainText('My Memory is unavailable');
  await expect(toggle).toHaveCount(0);
  await act('Refresh').click();
  await expect(toggle).toBeVisible();
  await act('Close').click();
  await page.locator('#previewProviderMemory').click();
  for (const [name, allowed] of [
    ['claude', true],
    ['openai', true],
    ['claude', false]
  ] as const) {
    await provider.selectOption(name);
    await expect(toggle).toHaveAccessibleName(
      'Use approved facts with ' + (name === 'claude' ? 'Claude' : 'OpenAI')
    );
    await toggle.setChecked(allowed);
    await act('Save choice').click();
    await expect(flow.getByRole('status')).toContainText('Saved.');
    expect((await review(name)).allowed).toBe(allowed);
  }
  // A broken projection must still offer revocation for an existing grant.
  // Exercise the UI here. The server test removes the ledger and saves for real.
  await page.route(
    '**/api/personal-assistant/knowledge/provider-preview?*',
    route =>
      route.fulfill({
        json: {
          unavailable: true,
          allowed: true,
          provider: 'openai',
          providers: ['openai', 'claude'],
          facts: [],
          review: 'withheld'
        }
      }),
    { times: 1 }
  );
  await provider.selectOption('openai');
  await expect(flow).toContainText('My Memory is unavailable');
  await expect(flow).not.toContainText('No approved facts yet');
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(act('Save choice')).toBeEnabled();
  await capture('unavailable-revocation');
  await provider.selectOption('claude');
  await expect(flow).toContainText(train);
  await expect(toggle).not.toBeChecked();
  await capture('claude-off');
  await toggle.check();
  await page.route(
    '**/api/personal-assistant/knowledge/provider-choice',
    route => route.fulfill({ status: 500, json: { error: 'Save failed' } }),
    { times: 1 }
  );
  await act('Save choice').click();
  await expect(flow).toContainText('Could not confirm');
  expect((await review('claude')).allowed).toBe(false);
  await act('Refresh').click();
  await expect(toggle).not.toBeChecked();
  await provider.selectOption('openai');
  await expect(toggle).toBeChecked();
  await provider.selectOption('claude');
  await expect(toggle).not.toBeChecked();
  await act('Close').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#exportMemory').focus();
  await page.keyboard.press('Enter');
  await selectTravel();
  await act('Preview text').click();
  await expect(flow.locator('pre')).toHaveText(expected);
  await capture('mobile-copy');
  const sentinel = 'Keep this clipboard content unchanged.';
  await page.evaluate(text => navigator.clipboard.writeText(text), sentinel);
  const api = '/api/personal-assistant/knowledge';
  const all = (await (await request.get(api)).json()).items;
  const saved = all.find((item: { text: string }) => item.text === trip);
  const forget = await request.post(api + '/' + saved.id + '/forget', {
    data: { version: saved.version, request_id: 'trip-forgotten' }
  });
  expect(forget.ok()).toBeTruthy();
  await act('Copy text').click();
  await expect(flow).toContainText('Review again');
  expect(await clipboard()).toBe(sentinel);
  await capture('stale');
  await act('Review current facts').click();
  await expect(flow.getByRole('checkbox')).toHaveCount(2);
  await expect(flow).not.toContainText(trip);
  await flow.getByLabel(train).check();
  await act('Preview text').click();
  await act('Copy text').click();
  await expect(flow).toContainText('Copied to clipboard');
  expect(await clipboard()).toBe('- ' + train);
  await act('Done').click();
  expect(await readFile(file, 'utf8')).toBe(markdown);
  await page.reload();
  await page.locator('#previewProviderMemory').click();
  await provider.selectOption('openai');
  await expect(toggle).toBeChecked();
  await expect(flow).toContainText(train);
  await expect(flow).not.toContainText(trip);
  expect(await flow.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await capture('mobile-provider');
  await page.keyboard.press('Escape');
  const legacy = page.locator('#connectedMemoryExport');
  await expect(legacy.locator('pre')).toContainText(train);
  await button('Copy for Claude import').click();
  await expect(legacy).toContainText('Copied.');
  expect(await clipboard()).toBe(await legacy.locator('pre').textContent());
  await capture('claude-import');
  await page.setViewportSize({ width: 1280, height: 840 });
  expect(errors).toEqual([]);
});

test('The assistant and Settings confirm model and provider together', async ({
  page,
  request
}) => {
  const flow = page.locator('.memory-flow');
  const toggle = flow.getByRole('checkbox');
  const act = (name: string) => flow.getByRole('button', { name, exact: true });
  const capture = (name: string) =>
    page.screenshot({ path: 'tasks/evidence-my-memory/' + name + '.png', animations: 'disabled' });
  const review = async (key: string) =>
    (
      await request.get('/api/personal-assistant/knowledge/provider-preview?provider=' + key)
    ).json();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // Only provider availability and the list of models are simulated. Use
  // registered local providers to exercise the actual combined settings save.
  await page.route('**/api/providers', route =>
    route.fulfill({
      json: {
        providers: [{ name: 'lmstudio', available: true, ready: true, display_name: 'LM Studio' }]
      }
    })
  );
  await page.route('**/api/settings/available-models?provider=lmstudio', route =>
    route.fulfill({ json: { available: true, models: ['local-example'] } })
  );
  await page.goto('/');
  await page.getByRole('button', { name: /Atlas Personal Assistant/ }).click();
  await page.getByRole('button', { name: 'Choose a model', exact: true }).click();
  await page.locator('#chooseModelSave').click();
  await expect(toggle).toHaveAccessibleName('Use approved facts with LM Studio');
  await toggle.check();
  await capture('assistant-model');
  await act('Continue with this model').click();
  await expect(page.locator('#chooseModelSave')).toHaveCount(0);
  expect((await review('lmstudio')).allowed).toBe(true);
  await page.goto('/settings#system-model');
  await page.locator('#systemModelProvider').selectOption('lmstudio');
  await page.locator('#systemModelModel').selectOption('local-example');
  await page.locator('#saveSystemModelBtn').click();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  const submission = page.waitForResponse(
    r => r.request().method() === 'POST' && r.url().endsWith('/api/settings/system-model')
  );
  await act('Continue with this model').click();
  expect((await submission).ok()).toBe(true);
  expect((await review('lmstudio')).allowed).toBe(false);
  expect((await review('openai')).allowed).toBe(true);
  expect((await review('claude')).allowed).toBe(false);
  expect(errors).toEqual([]);
});
