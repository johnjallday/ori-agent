import { expect, test, type Page, type APIRequestContext } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { client } from './helpers/music-shortlist-base';
import { installLocalCdn } from './helpers/offline-cdn';

// Run on a fresh ORI_DEMO_SPLIT_PROFILE=1 wt demo, then restart that profile
// for the persistence check. Never seed another checkout or a personal server.
const sandbox = process.env.ORI_BUILDINGS_SANDBOX;
test.skip(!sandbox, 'Requires a disposable split-profile demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 100000 });
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: 'tasks/evidence-base-map-buildings/' + name + '.png',
    animations: 'disabled'
  });
const plot = (page: Page, id: string) =>
  page.locator('.ws-map-base-plot[data-group-id="' + id + '"]');
const home = async (page: Page) => {
  await page.goto('/?view=map');
  await page.waitForFunction(
    () => (window as any).OriWorkspaceMap?.getLayoutState().status === 'ready'
  );
};
async function createBase(page: Page, name: string) {
  await home(page);
  await page.locator('#cockpitAddBaseBtn').click();
  const dialog = page.locator('#addBaseDialog');
  await dialog.locator('[name="baseName"]').fill(name);
  await dialog.getByRole('button', { name: 'Create Base' }).press('Enter');
  await expect(page.locator('.base-room')).toBeVisible();
  return (await page.locator('body').getAttribute('data-interest-base'))!;
}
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
  await page.setViewportSize({ width: 1440, height: 960 });
  page.setDefaultTimeout(10000);
});
test(
  'empty Base buildings keep their actions after the first idea',
  { tag: '@empty' },
  async ({ page, request }) => {
    const { get, post } = client(request);
    await post('/api/onboarding/skip', {});
    const { default_workspace_root } = await get('/api/settings/workspace-root');
    await post('/api/settings/workspace-root', { workspace_root: default_workspace_root });
    const id = await createBase(page, 'Personal Knowledge');
    await page.locator('.base-room').getByRole('button', { name: 'Add idea', exact: true }).click();
    const sheet = page.locator('dialog.music-collected[open]');
    await sheet.getByLabel('Title').fill('Field notes');
    await sheet.locator('[type=submit]').press('Enter');
    await expect(sheet).toHaveCount(0);
    const lab = await createBase(page, 'Software Development');
    const custom = await createBase(
      page,
      'A long weekend walking by the sea and through the mountains'
    );
    await home(page);
    for (const [base, variant] of [
      [id, 'library'],
      [lab, 'lab'],
      [custom, 'house']
    ]) {
      const district = plot(page, base);
      await expect(
        district.locator('.ws-map-base-building [data-building-variant="' + variant + '"]')
      ).toBeVisible();
      await expect(district.locator('[data-group-menu]')).toBeVisible();
      await expect(district).toContainText('0 workspaces');
    }
    await expect(page.locator('.ws-map-base-building')).toHaveCount(3);
    await expect(page.locator('.ws-map-tile[data-ws-id]')).toHaveCount(0);
    await shot(page, '01-empty');
    await plot(page, id).locator('[data-group-open]').press('Enter');
    await expect(page.locator('.interest-base')).toContainText('Field notes');
    expect((await get('/api/workspaces/' + id + '/notes')).notes).toHaveLength(1);
  }
);
