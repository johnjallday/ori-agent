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

const baseRow = async (request: APIRequestContext, name = 'Personal Knowledge') => {
  const tree = (await client(request).get('/api/workspaces?tree=true')).folders;
  return tree.find((row: any) => row.name === name);
};
const addProject = (request: APIRequestContext, base: string, name: string) =>
  client(request).post('/api/workspaces', {
    name,
    parent_id: base,
    blank: true,
    create_template_agents: false
  });
const fit = async (page: Page) => {
  await page.locator('[data-map-fit]:visible').first().click();
  await expect(page.locator('.ws-map-base-building').first()).toBeInViewport();
};
const preview = (page: Page) => page.locator('.ws-map-preview');
test(
  'from one workspace to ten, Home keeps two shortcuts and Move edits the complete map',
  { tag: '@grow' },
  async ({ page, request }) => {
    const { id } = await baseRow(request);
    for (let n = 1; n <= 10; n++) {
      await addProject(request, id, 'Journal ' + n);
      if (n > 4 && n < 10) continue;
      await home(page);
      await fit(page);
      const district = plot(page, id);
      await expect(district).toContainText(n + (n === 1 ? ' workspace' : ' workspaces'));
      await expect(district.locator('.ws-map-preview-lines path')).toHaveCount(n > 3 ? 2 : n);
      await expect(preview(page)).toHaveCount(n > 3 ? 2 : n);
      await expect(preview(page).filter({ hasText: 'Journal 1' })).toHaveCount(1);
      if (n > 3) {
        await expect(preview(page).filter({ hasText: 'Journal 2' })).toHaveCount(1);
        await expect(district.locator('[data-base-more]')).toContainText('+' + (n - 2) + ' more');
        await expect(preview(page).locator('.ws-map-home-pin')).toHaveCount(2);
      }
      await shot(page, '02-growth-' + n);
    }
    const collapse = plot(page, id).locator('[data-group-collapse]');
    const facade = plot(page, id).locator('[data-group-open]');
    const initial = await facade.boundingBox();
    await collapse.press('Enter');
    await expect(collapse).toHaveAttribute('aria-expanded', 'false');
    await expect(preview(page)).toHaveCount(0);
    await expect(plot(page, id).locator('[data-group-open]')).toBeVisible();
    await expect.poll(async () => (await facade.boundingBox())?.x).toBeCloseTo(initial!.x, 0);
    await expect.poll(async () => (await facade.boundingBox())?.y).toBeCloseTo(initial!.y, 0);
    await shot(page, '03-collapsed');
    await collapse.click();
    await expect(preview(page)).toHaveCount(2);
    const positions = () =>
      page.evaluate(() => (window as any).OriWorkspaceMap.getLayoutState().positions);
    const before = await positions();
    await page.locator('[data-map-arrange]').click();
    await page.locator('[data-map-drag]').click();
    await expect(page.locator('.ws-map-tile[data-ws-id]')).toHaveCount(10);
    await expect(preview(page)).toHaveCount(0);
    await page.locator('[data-map-drag]').click();
    await expect(preview(page)).toHaveCount(2);
    expect(await positions()).toEqual(before);
    await plot(page, id).locator('[data-base-more]').press('Enter');
    await expect(page.locator('.ws-cmd-base-count')).toHaveText('10 workspaces');
    await expect(page.locator('.ws-map-tile[data-ws-id]')).toHaveCount(10);
    await expect(page.locator('[data-base-landmark]')).toHaveCount(2);
    await shot(page, '04-full-map');
  }
);
