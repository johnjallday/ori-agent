import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { stageReviewedFolderPackages } from './helpers/reviewed-folder-packages';
import {
  client,
  seedMusicBase,
  findBase,
  rememberScan,
  FOLDERS
} from './helpers/music-shortlist-base';

// Run on a fresh split-profile wt demo. All fixtures and packages belong to
// that disposable server. Nothing on the host Desktop or Music folder is used.
const sandbox = process.env.ORI_BASE_NAV_SANDBOX;
test.skip(!sandbox, 'Requires a fresh split-profile demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 240000 });
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: 'tasks/evidence-base-navigation/' + name + '.png',
    animations: 'disabled'
  });
const places = (page: Page) => page.getByRole('navigation', { name: 'Places' });
const destination = (page: Page, id: string) =>
  places(page).locator('[data-destination="' + id + '"]');
const menu = (page: Page) => page.getByRole('button', { name: 'Places', exact: true });

test.beforeEach(async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  expect((await client(request).get('/api/settings/system-paths')).home_dir).toBe(
    join(root, 'home')
  );
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 950 });
  page.setDefaultTimeout(15000);
});

test('stage reviewed packages and a fresh Music Base', async ({ request }) => {
  const { get } = client(request);
  expect((await get('/api/workspaces')).folders).toHaveLength(0);
  await stageReviewedFolderPackages(request);
  const base = await seedMusicBase(request, sandbox!);
  mkdirSync(join(base.home, 'Desktop'), { recursive: true });
});

test('list 48 songs with no projects and link Desktop', async ({ page, request, baseURL }) => {
  const { get, post } = client(request);
  const base = await findBase(request);
  const hq = (await get('/api/personal-hq/status')).status.workspace.id;
  const folders = '/api/personal-assistant/everyday-folders';
  const quick = async (data: object) => {
    const res = await request.post(folders, { data, headers: { Origin: baseURL! } });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
  const desktop = (await quick({ hq, action: 'review' })).folders.find(
    (row: any) => row.key === 'desktop'
  );
  await quick({ hq, action: 'setup', selected: { desktop: desktop.review } });
  await page.goto('/workspaces/' + base.slug + '?mode=details');
  await expect(page.locator('.music-base-library')).toContainText('No folders linked yet', {
    timeout: 30000
  });
  await rememberScan(page, request, base.id);
  await page.locator('.music-add > summary').click();
  await page.getByRole('button', { name: /^Link folders\s*List/ }).click();
  const links = page.locator('dialog.music-links[open]');
  await expect(links).toContainText(/Start an empty song list|Which folders belong/);
  const start = links.getByRole('button', { name: 'Start song list' });
  if (await start.isVisible()) await start.click();
  for (const folder of FOLDERS)
    await links.getByRole('checkbox', { name: new RegExp('^' + folder) }).check();
  await links.getByRole('button', { name: 'Review 4 folders' }).click();
  await links.getByRole('button', { name: 'Link & list songs' }).click();
  await expect(page.locator('.music-base-library')).toContainText('48 songs listed', {
    timeout: 30000
  });
  const api = '/api/workspaces/' + base.id + '/assistant-program/library/projects';
  const song = (await get(api + '?view=current&folder_sections=1&sort=name')).rows[0];
  await post(api + '/' + song.id + '/star', { starred: true });
  await expect(page.locator('.ws-cmd-linked-workspaces')).toContainText('No workspaces yet');
  await shot(page, '01-library');
});

test('direct solo creation', async ({ page }) => {
  await page.goto('/?view=map');
  await page.locator('#cockpitNewWorkspaceBtn').click();
  const create = page.locator('#nameWorkspaceModal');
  await create.getByRole('textbox', { name: 'Name' }).fill('Sketchbook');
  await create.getByRole('button', { name: 'Create solo', exact: true }).click();
  await expect(page.locator('.ws-cmd-title h2')).toHaveText('Sketchbook');
  await expect(places(page)).toBeVisible();
});

test('open an empty general Base without hiring', async ({ page }) => {
  await page.goto('/workspaces/sketchbook');
  await destination(page, '').click();
  await expect(destination(page, '')).toHaveAttribute('aria-current', 'page');
  await page.locator('#cockpitAddBaseBtn').click();
  const form = page.locator('#addBaseDialog');
  await form.getByRole('button', { name: 'Travel' }).click();
  await form.getByRole('button', { name: 'Create Base' }).click();
  await expect(page.locator('.interest-base')).toContainText('Ideas & references (0)');
  await expect(page.locator('.ws-cmd-linked-workspaces')).toContainText('No projects yet');
});

test('Places on Home and workspace pages, keyboard and narrow menu', async ({ page, request }) => {
  const tree = (await client(request).get('/api/workspaces?tree=true')).folders;
  const travel = tree.find((row: any) => row.navigation_kind === 'base');
  const music = tree.find((row: any) => row.navigation_kind === 'music');
  const desktop = tree.find((row: any) => row.navigation_kind === 'desktop');
  const solo = tree.find((row: any) => row.name === 'Sketchbook');
  expect([travel, music, desktop, solo].filter(Boolean)).toHaveLength(4);
  await page.goto('/?view=tree');
  await expect(page.locator('[data-tree-row="' + travel.id + '"]')).toBeVisible();
  await expect(destination(page, '')).toHaveAttribute('aria-current', 'page');
  await shot(page, '02-home-files');
  await destination(page, travel.id).press('Enter');
  await expect(destination(page, travel.id)).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.interest-base')).toBeVisible();
  await shot(page, '03-empty-base');
  await destination(page, music.id).press('Enter');
  await expect(page.locator('.music-base-library')).toContainText('48 songs listed');
  await destination(page, desktop.id).click();
  await expect(destination(page, desktop.id)).toHaveAttribute('aria-current', 'page');
  await page.setViewportSize({ width: 390, height: 844 });
  await menu(page).press('Enter');
  await expect(destination(page, desktop.id)).toBeFocused();
  await shot(page, '04-mobile');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeFocused();
  await menu(page).click();
  await destination(page, solo.id).click();
  await expect(page.locator('.ws-cmd-title h2')).toHaveText('Sketchbook');
});
