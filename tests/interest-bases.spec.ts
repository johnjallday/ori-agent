import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { client, sandboxHome } from './helpers/music-shortlist-base';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_INTEREST_BASE_DEMO;
test.skip(!sandbox, 'Use an isolated wt demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 90000 });
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: 'tasks/evidence-interest-bases/' + name + '.png',
    animations: 'disabled'
  });

test.beforeEach(async ({ request, page, baseURL }) => {
  expect(new URL(baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(realpathSync(sandbox!)).toMatch(/\/ori-demo\.[^/]+$/);
  const home = await sandboxHome(request, sandbox!);
  const { get, post } = client(request);
  const root = (await get('/api/settings/workspace-root')).default_workspace_root;
  expect(root).toBe(home + '/Ori Workspaces');
  await post('/api/onboarding/skip', {});
  await post('/api/settings/workspace-root', { workspace_root: root });
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

async function reopen(page: Page, id: string) {
  await page.goto('/?view=tree');
  await page.locator('[data-tree-row="' + id + '"]').press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Open group', exact: true }).press('Enter');
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', id);
}

test('add a custom Base with the keyboard and reopen it without a manager', async ({
  page,
  request
}) => {
  const { get } = client(request);
  const before = (await get('/api/workspaces')).folders;
  const name = 'Garden ' + randomUUID().slice(0, 6);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  await page.goto('/?view=map');
  const add = page.getByRole('button', { name: 'Add Base', exact: true });
  await add.press('Enter');
  const dialog = page.locator('#addBaseDialog');
  const input = dialog.getByLabel('Base name');
  await expect(input).toBeFocused();
  for (const preset of ['Software Development', 'Writing', 'Travel']) {
    await dialog.getByRole('button', { name: preset }).press('Enter');
    await expect(input).toHaveValue(preset);
  }
  await shot(page, '01-presets');
  await input.press('Escape');
  await expect(add).toBeFocused();
  expect((await get('/api/workspaces')).folders).toEqual(before);
  await add.press('Enter');
  await input.fill(name);
  await input.press('Enter');
  const slug = name.toLowerCase().replace(' ', '-');
  await expect(page).toHaveURL(new RegExp('/workspaces/' + slug));
  const base = (await get('/api/workspaces')).folders.find((w: any) => w.name === name);
  const api = '/api/workspaces/' + base.id;
  await expect(page.locator('body')).toHaveAttribute('data-interest-base', base.id);
  expect((await get(api + '/roles')).roles.filled_count).toBe(0);
  await page.reload();
  await expect(page.locator('.ws-cmd-linked-workspaces h3')).toHaveText('Projects (0)');
  await shot(page, '02-solo');
  const denied = await request.post(api + '/runs', {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    data: { profile_id: 'general', executor: { kind: 'ori_agent', ref: 'Other' }, prompt: 'hello' }
  });
  expect(denied.status()).toBe(409);
  expect(await denied.text()).toContain('Manager');
  await page.setViewportSize({ width: 1360, height: 900 });
  await reopen(page, base.id);
  await expect(page.locator('.ws-cmd-linked-workspaces h3')).toHaveText('Projects (0)');
  await expect(page.locator('.ws-cmd-title h2')).toHaveText(name);
  await expect(page.locator('.ws-cmd-topbar')).toHaveCSS('opacity', '1');
  await shot(page, '03-reopened');
  await page.goto('/?view=map');
  await add.click();
  await input.fill(name);
  await input.press('Enter');
  await expect(dialog.getByRole('status')).toContainText('already in use');
  expect((await get('/api/workspaces')).folders).toHaveLength(before.length + 1);
  await shot(page, '04-collision');
});
