import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { client, sandboxHome } from './helpers/music-shortlist-base';
import { baseManagerModels, confirmBaseManagers } from './helpers/base-managers';

const sandbox = process.env.ORI_LOOK_SANDBOX;
const evidence = 'tasks/evidence-base-manager-first-look';
test.skip(!sandbox, 'Requires a split-profile wt demo and a loopback LM Studio stand-in');
baseManagerModels();

async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  expect(
    await page
      .locator('dialog[open], dialog[open] > section')
      .evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1))
  ).toBeTruthy();
}

async function start(page: Page, request: APIRequestContext, code = false, model = '') {
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = await sandboxHome(request, root);
  expect(home).toBe(join(root, 'home'));
  const { post, get } = client(request);
  await post('/api/onboarding/skip', {});
  await post('/api/settings/workspace-root', { workspace_root: join(home, 'Ori Workspaces') });
  await post(
    '/api/settings/system-model',
    model ? { provider: 'ollama', model } : { provider: 'lmstudio', model: 'stand-in-one' }
  );
  await installLocalCdn(page);
  await page.goto('/?view=map');
  await page.getByRole('button', { name: 'Add Base', exact: true }).press('Enter');
  const dialog = page.locator('#addBaseDialog');
  if (code) await dialog.getByRole('button', { name: 'Software Development' }).press('Enter');
  await dialog.getByLabel('Base name').fill('Projects ' + randomUUID().slice(0, 6));
  await dialog.getByLabel('Base name').press('Enter');
  await confirmBaseManagers(page);
  await expect(page.locator('.interest-base .base-offer')).toBeVisible();
  const api = '/api/workspaces/' + (await page.locator('body').getAttribute('data-interest-base'));
  const sheet = page.locator('dialog.base-guide[open]');
  const press = async (name: string) =>
    sheet.getByRole('button', { name, exact: true }).press('Enter');
  const dir = join(home, 'Work ' + randomUUID().slice(0, 8));
  mkdirSync(dir);
  for (const name of ['Atlas', 'Private']) mkdirSync(join(dir, name));
  writeFileSync(
    join(dir, 'Atlas', 'Roadmap.md'),
    'Plan a rehearsal on Tuesday. Confirm speakers.',
    { flag: 'wx' }
  );
  writeFileSync(join(dir, 'Atlas', 'Launch checklist.txt'), 'Unapproved checklist content', {
    flag: 'wx'
  });
  writeFileSync(join(dir, 'Private', 'Secret.txt'), 'Never inspect', { flag: 'wx' });
  await page.locator('[data-guide=open]').press('Enter');
  if (code) await press('Add other folders, files, links or notes');
  for (const name of ['Atlas', 'Private']) {
    await sheet.locator('[data-source=folder]').click();
    const picker = page.locator('dialog.folder-path-dialog');
    await picker.locator('input').fill(join(dir, name));
    await picker.getByText('Use this path').press('Enter');
    await expect(picker).toHaveCount(0);
    await expect(sheet).toContainText('read-only access');
  }
  return { api, dir, sheet, press, get };
}

test.beforeEach(async ({ baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
});

test('choose materials from setup, skip and return from Overview without inspection', async ({
  page,
  request
}) => {
  const actions: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/base-guide'))
      actions.push(r.postDataJSON().action);
  });
  const { api, sheet, press, get } = await start(page, request);
  expect(actions).toEqual([]);
  await press('Review my Base');
  const privateFolder = sheet.getByRole('checkbox', { name: /Private/ });
  await privateFolder.press('Space');
  await expect(privateFolder).not.toBeChecked();
  await shot(page, '01-selection');
  await press('Skip');
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('[data-guide=groups]')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-guide=look]').press('Enter');
  await expect(privateFolder).toBeChecked();
  await shot(page, '01-return-mobile');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-guide=look]')).toBeFocused();
  expect(actions).toEqual(['look_sources', 'look_sources']);
  expect((await get(api + '/base-guide')).draft).toBeUndefined();
});

test('continue a local look, skip nested folders, and recover from interruption', async ({
  page,
  request
}) => {
  const { dir, press, sheet } = await start(page, request, true);
  for (const name of ['Plans', 'Restricted', 'node_modules']) {
    mkdirSync(join(dir, 'Atlas', name));
    writeFileSync(join(dir, 'Atlas', name, name + ' file.txt'), 'Private file contents', {
      flag: 'wx'
    });
  }
  writeFileSync(join(dir, 'Atlas', 'go.mod'), 'module test', { flag: 'wx' });
  await press('Review my Base');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await sheet.getByLabel(/Skip inside folders/).fill('Restricted');
  await press('Inspect on this device');
  await expect(sheet.getByRole('heading')).toHaveText('Partial first look');
  await expect(sheet).toContainText('2 skipped');
  await expect(sheet).not.toContainText('Plans file.txt');
  await shot(page, '02-partial');
  await press('Continue');
  await expect(sheet).toContainText('Plans file.txt');
  await expect(sheet).toContainText('Go module');
  await expect(sheet).not.toContainText(
    /Private|Secret|Restricted|node_modules|rehearsal|file contents\./
  );
  await shot(page, '02-tree');
  await press('Change materials');
  await expect(sheet.getByLabel(/Skip inside folders/)).toHaveValue('Restricted');
  await expect(sheet.getByRole('checkbox', { name: /Private/ })).not.toBeChecked();
  await press('Inspect on this device');
  await expect(sheet.getByRole('heading')).toHaveText('Partial first look');
  writeFileSync(join(dir, 'Atlas', 'added.txt'), 'Changed', { flag: 'wx' });
  await press('Continue');
  await expect(sheet.getByRole('alert')).toContainText('changed');
  await press('Change materials');
  await press('Inspect on this device');
  await expect(sheet).toContainText('added.txt');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
});

test('rebuild a reduced preview, decline, then reject changed evidence', async ({
  page,
  request
}) => {
  const { dir, sheet, press } = await start(page, request);
  const actions: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/base-guide'))
      actions.push(r.postDataJSON().action);
  });
  await press('Review my Base');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await press('Inspect on this device');
  await press('Review what to share');
  await expect(sheet).toContainText('stand-in-one');
  await sheet
    .getByRole('button', { name: 'Remove Launch checklist.txt from summary' })
    .press('Enter');
  await expect(sheet).not.toContainText('Launch checklist.txt');
  await expect(sheet.locator('.look-payload pre').first()).toContainText('Roadmap.md');
  await sheet.getByText('Exact request').press('Enter');
  await expect(sheet).not.toContainText('Checking the manager');
  await shot(page, '03-reduced');
  await press('Back to first look');
  await expect(sheet).toContainText('Launch checklist.txt');
  await press('Review what to share');
  await expect(sheet).not.toContainText('Launch checklist.txt');
  expect(actions).not.toContain('look_suggest');
  writeFileSync(join(dir, 'Atlas', 'Roadmap.md'), 'Replaced');
  await press('Send to manager');
  await expect(sheet.getByRole('alert')).toContainText('changed');
  await expect(sheet.getByText('Send to manager')).toHaveCount(0);
  await shot(page, '03-stale');
  await press('Skip');
  await expect(sheet).toHaveCount(0);
});

test('an unavailable model leaves the local review intact', async ({ page, request }) => {
  const { api, press, sheet } = await start(page, request);
  await page.route('**' + api + '/base-guide', route =>
    route.request().postDataJSON()?.action === 'look_preview'
      ? route.fulfill({
          status: 503,
          json: { error: { message: 'Your manager’s model is unavailable.' } }
        })
      : route.continue()
  );
  await press('Review my Base');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await press('Inspect on this device');
  await press('Review what to share');
  await expect(sheet.getByRole('alert')).toContainText('unavailable');
  await expect(sheet.getByText('Send to manager')).toHaveCount(0);
  await shot(page, '03-offline');
  await press('Back to first look');
  await expect(sheet).toContainText('Roadmap.md');
  await press('Done');
  await expect(sheet).toHaveCount(0);
});
