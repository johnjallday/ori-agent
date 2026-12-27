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

const basePanel = (page: Page) => page.locator('.interest-base');
const collection = (page: Page) => page.locator('dialog.music-collected[open]');
const projects = (page: Page) => page.locator('.ws-cmd-linked-workspaces');

async function addTravel(page: Page) {
  await page.goto('/?view=map');
  await page.getByRole('button', { name: 'Add Base', exact: true }).click();
  const form = page.locator('#addBaseDialog');
  await form.getByRole('button', { name: 'Travel' }).click();
  await form.getByRole('button', { name: 'Create Base' }).click();
  await expect(page).toHaveURL(/\/workspaces\/travel\?/);
  await expect(basePanel(page)).toContainText('Ideas & references (0)');
  await expect(projects(page)).toContainText('No projects yet');
  await shot(page, '05-empty');
  return (await page.locator('body').getAttribute('data-interest-base'))!;
}

async function collect(page: Page) {
  const panel = basePanel(page);
  const sheet = collection(page);
  await panel.getByRole('button', { name: 'Save link' }).press('Enter');
  await expect(sheet.getByLabel('Web address')).toBeFocused();
  await sheet.getByLabel('Web address').fill('http://localhost/private');
  await sheet.getByLabel('Title').fill('Ferry timetable');
  const save = sheet.getByRole('button', { name: 'Save reference' });
  await save.click();
  await expect(sheet.getByRole('alert')).toContainText('public web address');
  await sheet.getByLabel('Web address').fill('https://example.com/ferry');
  await expect(sheet.getByRole('alert')).toBeEmpty();
  await sheet.getByLabel('What to remember').fill('Last boat leaves at six.');
  await shot(page, '06-link');
  await page.route(
    '**/assistant-program/collected',
    async route => {
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      await route.abort();
    },
    { times: 1 }
  );
  await save.click();
  await expect(sheet.getByRole('alert')).toContainText('could not confirm');
  await save.press('Enter');
  const link = panel.getByRole('button', { name: /Ferry timetable/ });
  await expect(link).toBeFocused();
  await panel.getByRole('button', { name: 'Add idea' }).press('Enter');
  await expect(sheet.getByLabel('Title')).toBeFocused();
  await sheet.getByLabel('Title').fill('Walk the coast');
  await sheet.getByLabel('Idea (optional)').fill('A day on the island');
  await expect(sheet).not.toContainText(/song/i);
  await shot(page, '07-idea');
  await sheet.getByRole('button', { name: 'Save idea' }).press('Enter');
  await expect(panel.getByRole('button', { name: /Walk the coast/ })).toBeFocused();
  await expect(panel).toContainText('Ideas & references (2)');
  await link.press('Enter');
  await expect(sheet.getByRole('link', { name: 'https://example.com/ferry' })).toBeVisible();
  await expect(sheet).not.toContainText(/song/i);
  await shot(page, '08-saved-link');
  await page.keyboard.press('Escape');
  await expect(link).toBeFocused();
}

test('Travel keeps two private notes through retry and reload', async ({ page, request }) => {
  const { get } = client(request);
  const fetched: string[] = [];
  page.on('request', r => {
    if (r.url().startsWith('https://example.com/')) fetched.push(r.url());
  });
  const id = await addTravel(page);
  expect(id).toBeTruthy();
  await collect(page);
  await page.reload();
  await reopen(page, id);
  await expect(basePanel(page)).toContainText('Ideas & references (2)');
  await expect(projects(page)).toContainText('Projects (0)');
  const api = '/api/workspaces/' + id;
  const { notes } = await get(api + '/notes');
  expect(notes).toHaveLength(2);
  for (const n of notes) expect(n.tags).toContain('owner-only');
  expect(fetched).toEqual([]);
  await shot(page, '09-collection');
  await page.route('**/assistant-program/collected?*', route => route.abort());
  await page.route('**/api/workspaces?tree=true', route => route.abort());
  await page.reload();
  await expect(basePanel(page)).toContainText('could not be read');
  await expect(projects(page)).toContainText('Projects are unavailable');
  await expect(projects(page)).not.toContainText('(0)');
  await shot(page, '10-offline');
});
