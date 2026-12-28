import { expect, test, type Page } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { client } from './helpers/music-shortlist-base';
import { installLocalCdn } from './helpers/offline-cdn';

// A fresh split-profile wt demo, with the server and screenshot fixtures
// confined to the current checkout's own sandbox.
const sandbox = process.env.ORI_BASE_PLACES_SANDBOX;
test.skip(!sandbox, 'Needs an isolated split-profile demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 120000 });
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: 'tasks/evidence-base-places/' + name + '.png',
    animations: 'disabled'
  });
const control = (page: Page, key: string) => page.locator('[data-room-control="' + key + '"]');
const room = (page: Page) => page.locator('.base-room');
const press = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true }).press('Enter');

test.beforeEach(async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const { get } = client(request);
  expect((await get('/api/settings/system-paths')).home_dir).toBe(join(root, 'home'));
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.setViewportSize({ width: 1440, height: 960 });
  page.setDefaultTimeout(10000);
});

async function newBase(page: Page, name: string) {
  await page.goto('/?view=map');
  await page.locator('#cockpitAddBaseBtn').click();
  const form = page.locator('#addBaseDialog');
  await form.locator('[name="baseName"]').fill(name);
  await form.getByRole('button', { name: 'Create Base' }).click();
  await expect(page.locator('[data-cmd-view-mode="details"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(room(page)).toBeVisible();
  await expect(page.locator('.ws-cmd-linked-workspaces')).toContainText('No projects yet');
  await expect(page.locator('.music-base-collected')).toContainText('(0)');
  return (await page.locator('body').getAttribute('data-interest-base'))!;
}

async function save(page: Page, action: string, name: string, address = '') {
  await room(page).getByRole('button', { name: action, exact: true }).click();
  const sheet = page.locator('dialog.music-collected[open]');
  if (address) await sheet.getByLabel('Web address').fill(address);
  await sheet.getByLabel('Title').fill(name);
  await sheet.locator('[type=submit]').press('Enter');
  await expect(sheet).toHaveCount(0);
  await expect(
    page
      .locator('.interest-base')
      .getByRole('button', { name: new RegExp(name) })
      .first()
  ).toBeVisible();
}

test('a solo study keeps the first idea and returns keyboard focus from the small room', async ({
  page,
  request
}) => {
  const { get, post } = client(request);
  await post('/api/onboarding/skip', {});
  const { default_workspace_root } = await get('/api/settings/workspace-root');
  await post('/api/settings/workspace-root', { workspace_root: default_workspace_root });
  const id = await newBase(page, 'Photography');
  expect(id).toBeTruthy();
  await expect(room(page).locator('img')).toHaveJSProperty('complete', true);
  expect(
    await room(page)
      .locator('img')
      .evaluate((el: HTMLImageElement) => el.naturalWidth)
  ).toBeGreaterThan(0);
  await shot(page, '01-study');
  await control(page, 'in').click();
  await expect(control(page, 'reset')).toHaveText('125%');
  await control(page, 'reset').click();
  await control(page, 'spot-cabinet').press('Enter');
  await expect(room(page).locator('.base-room-side')).toContainText('No projects yet');
  await control(page, 'link-board').press('Enter');
  await save(page, 'Add idea', 'Morning reflections');
  await expect(page.locator('.music-base-collected li button')).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await control(page, 'spot-board').press('Enter');
  const panel = page.locator('dialog.base-room-sheet[open]');
  await expect(panel).toContainText('Morning reflections');
  await shot(page, '02-pinboard');
  await page.keyboard.press('Escape');
  await expect(control(page, 'spot-board')).toBeFocused();
  await page.reload();
  await expect(page.locator('.music-base-collected')).toContainText('Morning reflections');
  const notes = (await get('/api/workspaces/' + id + '/notes')).notes;
  expect(notes).toHaveLength(1);
  expect(notes[0].tags).toContain('owner-only');
  expect((await get('/api/workspaces/' + id + '/roles')).roles.filled_count).toBe(0);
});
