import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync, realpathSync } from 'node:fs';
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
  await page.unroute('**/assistant-program/collected?*');
  await page.unroute('**/api/workspaces?tree=true');
  await page.reload();
  await startTrip(page, request, id);
  expect(fetched).toEqual([]);
});

async function startTrip(page: Page, request: APIRequestContext, id: string) {
  const { get } = client(request);
  const children = async () =>
    (await get('/api/workspaces')).folders.filter((w: any) => w.parent_id === id);
  const ideas = async () =>
    (await get('/api/workspaces/' + id + '/assistant-program/collected')).collected.items;
  const originals = await ideas();
  const start = basePanel(page).getByRole('button', { name: 'Start project' });
  const sheet = page.locator('dialog.music-project[open]');
  const link = sheet.getByLabel(/Ferry timetable/);
  const idea = sheet.getByLabel(/Walk the coast/);
  const next = sheet.getByRole('button', { name: 'Review choices' });
  const confirm = sheet.getByRole('button', { name: 'Create workspace' });
  const name = sheet.getByLabel('Workspace name');
  const goal = sheet.getByLabel('Goal (optional)');
  const review = async () => {
    await name.fill('Island trip');
    await goal.fill('Plan a day trip');
    await next.press('Enter');
    await expect(confirm).toBeVisible();
    await expect(sheet).toContainText('No source access');
    await expect(sheet).toContainText('No assistant');
    await expect(sheet).toContainText('Copies · 1');
    await expect(sheet).toContainText('Ferry timetable');
    await expect(sheet).not.toContainText('Walk the coast');
    await expect(sheet).toContainText('future assistants');
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await start.press('Enter');
  await expect(link).not.toBeChecked();
  await expect(idea).not.toBeChecked();
  await expect(sheet).toContainText('travel/sub-workspaces');
  await expect(sheet).not.toContainText(/song|shortlist/i);
  await name.fill('Island trip');
  await next.press('Enter');
  await expect(confirm).toBeVisible();
  await expect(sheet).toContainText('Copies · 0');
  await sheet.getByRole('button', { name: 'Back' }).press('Enter');
  await expect(name).toHaveValue('Island trip');
  await goal.press('Tab');
  await expect(idea).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  await page.keyboard.press('Space');
  await expect
    .poll(async () =>
      link.evaluate(
        el =>
          el.getBoundingClientRect().bottom + 4 <=
          el.closest('dialog')!.querySelector('footer')!.getBoundingClientRect().top
      )
    )
    .toBeTruthy();
  await expect(link).toBeChecked();
  expect(await sheet.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, '11-pick');
  await review();
  await shot(page, '12-review');
  await sheet.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(start).toBeFocused();
  expect(await children()).toEqual([]);
  await page.setViewportSize({ width: 1360, height: 900 });
  const saved = basePanel(page).getByRole('button', { name: /Ferry timetable/ });
  const fromSaved = async () => {
    await saved.press('Enter');
    await collection(page).getByRole('button', { name: 'Start project' }).press('Enter');
    await expect(link).toBeChecked();
    await expect(idea).not.toBeChecked();
  };
  await fromSaved();
  await link.uncheck();
  await expect(link).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(saved).toBeFocused();
  await fromSaved();
  await review();
  await shot(page, '13-confirm');
  expect(await children()).toEqual([]);
  await page.route(
    '**/assistant-program/project/confirm',
    async route => {
      const response = await route.fetch();
      expect(response.ok(), await response.text()).toBeTruthy();
      await route.abort();
    },
    { times: 1 }
  );
  await confirm.press('Enter');
  await expect(sheet.getByRole('alert')).toContainText('Retry');
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeVisible();
  await shot(page, '14-lost-reply');
  const after = await children();
  expect(after).toHaveLength(1);
  await page.reload();
  await start.press('Enter');
  await expect(sheet).toContainText('A confirmation was interrupted');
  await sheet.getByRole('button', { name: 'Retry' }).press('Enter');
  await expect(page).toHaveURL(/\/workspaces\/island-trip/);
  const child = after[0];
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', child.id);
  await expect(page.locator('.ws-cmd-title h2')).toHaveText('Island trip');
  await expect(page.locator('.ws-cmd-topbar')).toHaveCSS('opacity', '1');
  await shot(page, '15-trip');
  expect((await children()).map((w: any) => w.id)).toEqual([child.id]);
  const copies = (await get('/api/workspaces/' + child.id + '/notes')).notes;
  expect(copies.map((n: any) => n.name)).toEqual(['Ferry timetable']);
  expect(originals.map((n: any) => n.id)).not.toContain(copies[0].id);
  expect((await get('/api/notes/' + copies[0].id)).content).toBe(
    'https://example.com/ferry\n\nLast boat leaves at six.'
  );
  const home = await sandboxHome(request, sandbox!);
  const file = join(
    home,
    'Ori Workspaces',
    'travel',
    'sub-workspaces',
    'island-trip',
    'workspace.json'
  );
  const trip = JSON.parse(readFileSync(file, 'utf8'));
  expect(trip.mission).toBe('Plan a day trip');
  expect(trip.goal_first_run_pending).toBeFalsy();
  expect(trip.allow_native_mcp_cli).toBeFalsy();
  for (const key of [
    'directory_references',
    'agent_instances',
    'tasks',
    'scheduled_tasks',
    'mcp_bindings'
  ])
    expect(trip[key] || []).toHaveLength(0);
  await reopen(page, id);
  await expect(projects(page)).toContainText('Projects (1)');
  await expect(projects(page)).toContainText('Island trip');
  await expect(basePanel(page)).toContainText('Ideas & references (2)');
  expect(await ideas()).toEqual(originals);
  await expect(page.locator('.ws-cmd-topbar')).toHaveCSS('opacity', '1');
  await shot(page, '16-originals');
}
