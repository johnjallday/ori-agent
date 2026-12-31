import { expect, test } from '@playwright/test';
import { readFileSync, realpathSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { baseManagerModels, confirmBaseManagers } from './helpers/base-managers';
import { installLocalCdn } from './helpers/offline-cdn';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { findMyProjects, previewInstalledMusic } from './helpers/project-discovery';

// Fresh split-profile demo only. Set ORI_BASE_STEPS_SANDBOX to its path.
const sandbox = process.env.ORI_BASE_STEPS_SANDBOX;
const evidence = 'tasks/evidence-base-first-steps';
test.skip(!sandbox, 'Requires an isolated split profile');
baseManagerModels();
test.describe.configure({ mode: 'serial', retries: 0, timeout: 90000 });

let home: string;
test.beforeAll(async ({ request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  mkdirSync(join(home, 'Desktop'), { recursive: true });
  await freshGuidedHQ(request);
});
test('skip adds nothing and never requests a scan', async ({ page, request }) => {
  await installLocalCdn(page);
  const calls: string[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/everyday-folders') || r.url().endsWith('/create-operations'))
      calls.push(r.url());
  });
  const rows = async () => (await (await request.get('/api/workspaces')).json()).workspaces;
  const before = await rows();
  await page.goto('/?view=map');
  await page.getByRole('button', { name: 'First steps', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Other first steps', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Skip interview', exact: true }).press('Enter');
  await expect(page.locator('.pv-choices')).toBeVisible();
  expect(calls).toEqual([]);
  expect(await rows()).toHaveLength(before.length);
});
test('a changed owner or unavailable Music needs a new review before any write', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  const writes: string[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/create-operations')) writes.push(r.url());
    if (r.url().endsWith('/music-base') && r.postDataJSON().action !== 'review')
      writes.push(r.url());
  });
  const rows = async () => (await (await request.get('/api/workspaces')).json()).workspaces;
  const before = await rows();
  await page.goto('/?view=map');
  const panel = page.locator('.first-discovery[open]');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  await page.getByRole('button', { name: 'First steps', exact: true }).click();
  await page.getByRole('button', { name: 'Other first steps', exact: true }).click();
  await button('Choose without scanning').click();
  await page.route('**/api/personal-assistant/music-base', route =>
    route.fulfill({ status: 503, json: { message: 'Music is unavailable.' } })
  );
  await panel.getByRole('checkbox', { name: /^Making music/ }).check();
  await button('Review 1 choice').click();
  await expect(panel).toContainText('Music is unavailable.');
  await expect(button('Create 1 Base')).toBeHidden();
  await button('Finish later').click();
  await panel.getByRole('checkbox', { name: /^Writing/ }).check();
  await button('Review 1 choice').click();
  await expect(button('Create 1 Base')).toBeEnabled();
  await page.route(
    '**/api/workspaces?discovery_hq=*',
    async route => {
      const response = await route.fetch();
      const list = await response.json();
      await route.fulfill({ response, json: { ...list, owner: 'different-owner' } });
    },
    { times: 1 }
  );
  await button('Create 1 Base').click();
  await confirmBaseManagers(page);
  await expect(panel).toContainText('Couldn’t verify Personal HQ');
  await expect(button('Create 1 Base')).toBeEnabled();
  expect(writes).toEqual([]);
  expect(await rows()).toHaveLength(before.length);
});
test('replacing the reviewed Desktop invalidates the link and blocks later choices', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  const rows = async () => (await (await request.get('/api/workspaces')).json()).workspaces;
  const before = await rows();
  await page.goto('/?view=map');
  const panel = page.locator('.first-discovery[open]');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  await page.getByRole('button', { name: 'First steps', exact: true }).click();
  await page.getByRole('button', { name: 'Other first steps', exact: true }).click();
  await button('Choose without scanning').click();
  for (const name of [/^Desktop/, /^Writing/]) await panel.getByRole('checkbox', { name }).check();
  await button('Review 2 choices').click();
  await expect(panel).toContainText(join(home, 'Desktop'));
  renameSync(join(home, 'Desktop'), join(home, 'Original Desktop'));
  mkdirSync(join(home, 'Desktop'));
  await button('Set up my map').click();
  await confirmBaseManagers(page);
  await expect(panel).toContainText('This destination changed');
  await expect(button('Set up my map')).toBeHidden();
  await expect(panel).toContainText('Pending');
  await panel.screenshot({ path: join(evidence, 'stale-desktop.png') });
  await button('Review location').click();
  await expect(panel).toContainText('Link in place · ' + join(home, 'Desktop'));
  await expect(button('Set up my map')).toBeEnabled();
  await expect(panel).not.toContainText('Quick setup');
  expect(await rows()).toHaveLength(before.length);
});
test('Trash needs a separate start-fresh choice before linking or creating', async ({ page }) => {
  await installLocalCdn(page);
  const writes: any[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/create-operations')) writes.push(r.postDataJSON().request);
    if (r.url().endsWith('/everyday-folders') && r.postDataJSON().action === 'setup')
      writes.push('link');
  });
  // Only the Trash listing is synthetic. No deletion or restore is performed.
  await page.route('**/api/workspaces/trash-twin?*', route => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: { twin: { id: 'prior', name: query.get('name'), kind: query.get('kind') } }
    });
  });
  await page.goto('/?view=map');
  const panel = page.locator('.first-discovery[open]');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  await page.getByRole('button', { name: 'First steps', exact: true }).click();
  await page.getByRole('button', { name: 'Other first steps', exact: true }).click();
  await button('Start a project').click();
  await panel.getByLabel('Project name').fill('Old project');
  await button('Review project').click();
  await expect(panel).toContainText('is in Trash');
  await expect(button('Start fresh')).toBeEnabled();
  await button('Cancel').click();
  await button('Choose without scanning').click();
  for (const name of [/^Desktop/, /^Doing research/])
    await panel.getByRole('checkbox', { name }).check();
  await button('Review 2 choices').click();
  await expect(panel).toContainText('is in Trash');
  await expect(button('Set up my map')).toBeDisabled();
  await panel.screenshot({ path: join(evidence, 'trash-review.png') });
  expect(writes).toEqual([]);
  await button('Leave out Desktop').click();
  await expect(button('Create 1 Base')).toBeDisabled();
  await panel.getByRole('checkbox', { name: 'Start fresh with Research' }).check();
  await button('Create 1 Base').click();
  await confirmBaseManagers(page);
  await expect(panel).toContainText('Meet your manager', { timeout: 20000 });
  expect(writes).toEqual([
    {
      name: 'Research',
      kind: 'group',
      interest_base: true,
      base_interest: 'corpus',
      base_manager: expect.objectContaining({ mode: 'create', name: 'Iris' }),
      trash_twin: 'start_fresh'
    }
  ]);
});
test('review a mixed selection and start only a known project', async ({ page, request }) => {
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1366, height: 900 });
  page.setDefaultTimeout(10000);
  const calls: string[] = [];
  const requests: any[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/everyday-folders')) calls.push(r.postDataJSON().action);
    if (r.url().endsWith('/create-operations')) requests.push(r.postDataJSON().request);
  });
  const rows = async () => (await (await request.get('/api/workspaces')).json()).workspaces;
  const before = await rows();
  await page.goto('/?view=map');
  const panel = page.locator('.first-discovery[open]');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const shot = async (name: string) => {
    await expect(panel).toBeVisible();
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await panel.screenshot({ path: join(evidence, name + '.png') });
  };
  await page.getByRole('button', { name: 'First steps', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Other first steps', exact: true }).press('Enter');
  await shot('01-welcome');
  await previewInstalledMusic(page);
  await button('Choose without scanning').press('Enter');
  for (const name of [/^Desktop/, /^Making music/, /^Writing/])
    await panel.getByRole('checkbox', { name }).check();
  await shot('02-manual');
  await button('Review 3 choices').press('Enter');
  await expect(panel).toContainText('2 new Bases · 1 folder link');
  await expect(panel).toContainText(join(home, 'Desktop'));
  await shot('03-review');
  await button('Leave out Desktop').click();
  await expect(panel).toContainText('2 new Bases');
  await button('Back').click();
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(2);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await button('Start a project').press('Enter');
  const input = panel.getByLabel('Project name');
  await expect(input).toBeFocused();
  await input.fill('First exhibition');
  await input.press('Enter');
  await expect(panel).toContainText('standalone workspace');
  await shot('04-project-dark');
  await button('Cancel').press('Enter');
  await expect(button('Start a project')).toBeFocused();
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(2);
  expect(requests).toEqual([]);
  await button('Start a project').click();
  await input.fill('First exhibition');
  await button('Review project').click();
  await button('Create workspace').press('Enter');
  await expect(page).toHaveURL(/\/workspaces\/first-exhibition/);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    blank: true,
    create_template_agents: false,
    name: 'First exhibition'
  });
  expect(requests[0].discovery_interest).toBeUndefined();
  const after = await rows();
  expect(after).toHaveLength(before.length + 1);
  const project = after.find((ws: any) => ws.name === 'First exhibition');
  expect(project).toMatchObject({
    kind: 'workspace',
    shape: 'managed',
    agent_count: 0,
    open_task_count: 0
  });
  expect(project.parent_id).toBeFalsy();
  expect(calls).toEqual(['review']);
  await page.goto('/?view=map');
  await findMyProjects(page);
  const card = page.locator('#everydayFolders');
  await card.getByRole('button', { name: 'Choose interests instead' }).click();
  await card.getByPlaceholder('e.g. Gardening').fill(project.name);
  await card.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(card).toContainText('This name is taken');
  await expect(card.getByRole('button', { name: 'Create Base' })).toBeHidden();
  await card.getByRole('button', { name: 'Open Workspace · First exhibition' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', project.id);
  expect(requests).toHaveLength(1);
});
