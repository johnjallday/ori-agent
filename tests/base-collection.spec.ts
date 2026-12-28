import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { client, sandboxHome } from './helpers/music-shortlist-base';
import { baseManagerModels, confirmBaseManagers } from './helpers/base-managers';

const sandbox = process.env.ORI_COLLECTION_SANDBOX;
const evidence = 'tasks/evidence-base-collection-setup';
test.skip(!sandbox, 'Requires an isolated split-profile wt demo');
baseManagerModels();

async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  expect(
    await page
      .locator('dialog[open]')
      .evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1))
  ).toBeTruthy();
}

test.beforeEach(async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = await sandboxHome(request, root);
  expect(home).toBe(join(root, 'home'));
  const { post } = client(request);
  await post('/api/onboarding/skip', {});
  await post('/api/settings/workspace-root', { workspace_root: join(home, 'Ori Workspaces') });
  await post('/api/settings/system-model', { provider: 'lmstudio', model: 'stand-in-one' });
  await installLocalCdn(page);
  page.setDefaultTimeout(10000);
});

async function addBase(page: Page, code = false) {
  await page.goto('/?view=map');
  await page.getByRole('button', { name: 'Add Base', exact: true }).press('Enter');
  const dialog = page.locator('#addBaseDialog');
  const name = (code ? 'Workshop ' : 'Home Projects ') + randomUUID().slice(0, 5);
  if (code) {
    const preset = dialog.getByRole('button', { name: 'Software Development' });
    await preset.press('Enter');
    await expect(preset).toHaveAttribute('aria-pressed', 'true');
  }
  await dialog.getByLabel('Base name').fill(name);
  if (code) await shot(page, '01-interest');
  await dialog.getByLabel('Base name').press('Enter');
  await confirmBaseManagers(page);
  await expect(page.locator('.interest-base .base-offer')).toBeVisible();
  return '/api/workspaces/' + (await page.locator('body').getAttribute('data-interest-base'));
}

test('a selected interest follows the Base independently of name and appearance', async ({
  page
}) => {
  await addBase(page, true);
  const pick = page.locator('[data-room-control=interest]');
  await expect(pick).toHaveValue('code');
  await shot(page, '01-saved');
  for (const choice of ['', 'code']) {
    const saved = page.waitForResponse(r => r.url().endsWith('/collected/room') && r.ok());
    await pick.selectOption(choice);
    await saved;
    await page.reload();
    await expect(pick).toHaveValue(choice);
    await expect(page.locator('[data-room-control=appearance]')).toHaveValue('study');
  }
});

test('setup starts with materials and a goal needs a separate note confirmation', async ({
  page,
  request
}) => {
  const api = await addBase(page);
  const sheet = page.locator('dialog.base-guide[open]');
  const { get } = client(request);
  const saved = async () => (await get(api + '/assistant-program/collected?room=1')).items;
  await page.locator('[data-guide=open]').press('Enter');
  for (const title of ['Link folders', 'Add files', 'Save a link', 'Write a note'])
    await expect(sheet.getByText(title, { exact: true })).toBeVisible();
  await expect(sheet.getByLabel('Your goal')).toHaveCount(0);
  await shot(page, '02-materials');
  await sheet.getByRole('button', { name: 'Maybe later' }).press('Enter');
  await page.reload();
  await page.locator('[data-guide=open]').press('Enter');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, '02-mobile');
  await sheet.getByText('I’m starting from scratch').press('Enter');
  await sheet.getByLabel('Your goal').fill('Restore the garden');
  await shot(page, '02-goal');
  await sheet.getByRole('button', { name: 'Save goal' }).press('Enter');
  const form = page.locator('dialog.music-collected[open]');
  await expect(form.locator('textarea')).toHaveValue(/Restore the garden/);
  await expect(form.locator('textarea')).toHaveJSProperty('rows', 9);
  await shot(page, '02-first-note');
  expect(await saved()).toHaveLength(0);
  await form.getByText('Cancel').press('Enter');
  await page.reload();
  await expect(page.locator('.base-offer')).toContainText('Restore the garden');
  await page.getByText('Draft a note', { exact: true }).press('Enter');
  await form.getByLabel('Title').fill('Seeds');
  await form.locator('textarea').fill('Try marigolds');
  await form.getByText('Save note', { exact: true }).click();
  await expect(form).toHaveCount(0);
  expect((await saved()).map((x: any) => x.title)).toEqual(['Seeds']);
});

test('live local suggestion groups only reviewed materials, without a goal', async ({
  page,
  request
}) => {
  test.skip(!process.env.ORI_COLLECTION_OLLAMA, 'Explicit local model required');
  test.setTimeout(100000);
  const { get, post } = client(request);
  const home = await sandboxHome(request, sandbox!);
  const model = process.env.ORI_COLLECTION_OLLAMA!;
  await post('/api/settings/system-model', { provider: 'ollama', model });
  const api = await addBase(page);
  const room = async () => get(api + '/assistant-program/collected?room=1');
  const sheet = page.locator('dialog.base-guide[open]');
  const visits: string[] = [];
  page.on('request', r => {
    if (r.url().includes('example.com/tiles')) visits.push(r.url());
  });
  await page.locator('[data-guide=open]').click();
  const root = join(home, 'Test ' + randomUUID().slice(0, 5));
  mkdirSync(root);
  for (const name of ['Kitchen plans', 'Bathroom estimates']) {
    const path = join(root, name);
    mkdirSync(path);
    writeFileSync(join(path, 'private.txt'), 'Unopened');
    await sheet.locator('[data-source=folder]').click();
    const picker = page.locator('dialog.folder-path-dialog');
    await picker.locator('input').fill(path);
    await picker.getByText('Use this path').click();
    await expect(picker).toBeHidden();
    await expect(sheet).toContainText('read-only access');
  }
  await sheet.locator('[data-source=file]').click();
  await sheet.locator('input[type=file]').setInputFiles({
    name: 'Kitchen budget.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Private file')
  });
  await sheet.getByText('Upload copies').click();
  await expect(sheet.locator('.guide-counts')).toContainText('1 file');
  for (const kind of ['reference', 'idea']) {
    await sheet.locator('[data-source=' + kind + ']').click();
    const form = page.locator('dialog.music-collected[open]');
    if (kind === 'reference')
      await form.getByLabel('Web address').fill('https://example.com/tiles');
    await form.getByLabel('Title').fill(kind === 'reference' ? 'Tile designs' : 'Excluded note');
    await form.locator('textarea').fill('Private reminder');
    await form.locator('button[type=submit]').click();
    await expect(form).toHaveCount(0);
  }
  await expect(sheet.locator('.guide-counts')).toContainText('1 note');
  await shot(page, '03-added');
  await sheet.getByText('Done', { exact: true }).click();
  await page.reload();
  await page.locator('[data-guide=groups]').click();
  await expect(sheet).toContainText(model);
  await expect(sheet.getByRole('checkbox')).toHaveCount(5);
  await sheet.getByRole('checkbox', { name: /Excluded note/ }).uncheck();
  await expect(sheet).toContainText('Send and suggest (4)');
  await shot(page, '03-names');
  expect((await room()).collection.groups).toBeUndefined();
  await sheet.getByText('Send and suggest (4)').click();
  await expect(sheet.locator('input[aria-label="Name of group 1"], [role=alert]')).toBeVisible({
    timeout: 50000
  });
  await expect(sheet.getByLabel('Name of group 1')).toBeVisible();
  await sheet.getByLabel('Name of group 1').fill('Renovation');
  await expect(sheet).not.toContainText('Excluded note');
  await shot(page, '03-suggestion');
  expect((await room()).collection.groups).toBeUndefined();
  await sheet.getByText('Use groups').click();
  await expect(sheet).toHaveCount(0);
  const saved = await room();
  expect(Object.values(saved.collection.groups)).toContain('Renovation');
  expect(Object.keys(saved.collection.groups)).toHaveLength(4);
  expect(
    saved.collection.groups['note:' + saved.items.find((x: any) => x.title === 'Excluded note').id]
  ).toBeUndefined();
  expect(visits).toEqual([]);
  expect((await get(api + '/base-guide')).confirmed).toBeUndefined();
});
