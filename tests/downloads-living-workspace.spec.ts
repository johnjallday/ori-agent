import { test, expect, type Page, type APIResponse } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_MAILROOM_SANDBOX;
const evidence = 'tasks/evidence-downloads-living-workspace';
test.skip(!sandbox || process.platform !== 'darwin', 'Needs a fresh isolated Mac wt demo');
async function json(r: APIResponse) {
  expect(r.ok(), `${r.url()} ${r.status()}: ${(await r.text()).slice(0, 280)}`).toBeTruthy();
  return r.json();
}

async function setup(page: Page) {
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const home = sandbox!;
  const src = join(home, 'Downloads');
  const target = join(home, 'Night Drive');
  const other = join(home, 'Archive', 'Downloads');
  for (const dir of [src, target, other]) mkdirSync(dir, { recursive: true });
  const post = async (url: string, data: unknown) => json(await page.request.post(url, { data }));
  const { folder } = await post('/api/workspaces', { name: 'Post office', blank: true });
  const base = `/api/workspaces/${folder.id}/directories`;
  const link = async (path: string, name: string) => (await post(base, { path, name })).directory;
  const directory = await link(src, 'Downloads');
  const destination = await link(target, 'Night Drive');
  const lookalike = await link(other, 'Old Downloads');
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  const url = `/workspaces/${folder.folder_slug}?mode=map`;
  await page.goto(url);
  const station = page.locator(`[data-cmd-hq-station="folder:${directory.id}"]:visible`).first();
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  return {
    home,
    src,
    target,
    folder,
    base,
    link,
    directory,
    destination,
    lookalike,
    post,
    station,
    room,
    url
  };
}

test('Downloads mailroom uses the actual link and returns to the map', async ({ page }) => {
  const { src, station, room, lookalike } = await setup(page);
  await expect(station).toContainText('No loose files');
  const other = page.locator(`[data-cmd-hq-station="folder:${lookalike.id}"]`).first();
  await expect(other).not.toContainText('loose files');
  await station.press('Enter');
  await expect(room).toContainText('No loose files');
  await room.screenshot({ path: join(evidence, 'empty.png') });
  await page.keyboard.press('Escape');
  await expect(station).toBeFocused();
  writeFileSync(join(src, 'Demo.pdf'), 'local');
  await page.reload();
  await expect(station).toContainText('1 loose file');
  await station.focus();
  const before = await station.boundingBox();
  await station.press('Enter');
  await expect(room).toContainText('1 loose file');
  await expect(room.locator('.dm-arrival')).toHaveCount(0);
  await room.screenshot({ path: join(evidence, 'first-review.png') });
  await room.getByRole('button', { name: 'Back to map' }).click();
  await expect(station).toBeFocused();
  expect(await station.boundingBox()).toEqual(before);
  await station.click();
  await room.getByRole('button', { name: 'All files' }).click();
  await expect(page.locator('#workspace-files-view')).toContainText('Demo.pdf');
});

test('partial and unavailable listings stay readable on a reduced-motion phone', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  const { src, station, room, url, base, directory } = await setup(page);
  for (let i = 0; i < 510; i++) writeFileSync(join(src, 'Photo ' + i + '.png'), 'photo');
  const writes: string[] = [];
  page.on('request', r => {
    if (r.method() !== 'GET' && /directories|suggest-folders|file-janitor|\/tickets/.test(r.url()))
      writes.push(r.url());
  });
  await page.goto(url);
  await expect(station).toContainText('partial');
  await station.click();
  await room.getByRole('button', { name: 'Open inbox' }).click();
  await expect(room).toContainText('Some items could not be listed');
  expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'phone-partial.png') });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  expect(writes).toEqual([]);
  await page.route('**' + base + '/' + directory.id + '/asking-files', route =>
    route.fulfill({ status: 403, json: { message: 'Unavailable' } })
  );
  await page.reload();
  await expect(station).toContainText('Unavailable');
  await station.click();
  await expect(room).toContainText('Check access');
  await room.screenshot({ path: join(evidence, 'unavailable.png') });
});
