import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { findMyProjects, reviewScanFolders } from './helpers/project-discovery';

// Run on a fresh split-profile wt demo, with the sandbox set to its printed path.
const sandbox = process.env.ORI_WORKSPACE_DISCOVERY_SANDBOX;
const evidence = 'tasks/evidence-workspace-discovery';
test.skip(!sandbox, 'Requires an isolated split-profile demo');
test.describe.configure({ retries: 0, timeout: 90000 });

test('an interview and a one-time scan suggest interests before any folder grants', async ({
  page,
  request,
  baseURL
}) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  const settings = await (await request.get('/api/settings/workspace-root')).json();
  expect(settings.default_workspace_root).toBe(join(home, 'Ori Workspaces'));
  for (const path of [
    'Music/a.rpp',
    'Documents/Songs/b.rpp',
    'sdk/go.mod',
    'Projects/package.json',
    'Notes/.obsidian/config.json',
    'Downloads/item.txt',
    'Desktop/item.txt'
  ]) {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'unchanged', { flag: 'wx' });
  }
  await freshGuidedHQ(request);
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const actions: string[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/everyday-folders') && req.method() === 'POST')
      actions.push(req.postDataJSON().action);
  });
  await page.setViewportSize({ width: 1366, height: 1650 });
  await page.goto('/');
  const card = page.locator('#everydayFolders');
  const button = (name: string) => card.getByRole('button', { name, exact: true });
  const shot = async (name: string) => {
    await expect(card).toBeVisible();
    expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await card.screenshot({ path: join(evidence, name + '.png') });
  };
  page.setDefaultTimeout(12000);
  await page.route(
    '**/api/personal-assistant/everyday-folders',
    route => route.fulfill({ status: 403 }),
    { times: 1 }
  );
  await page.getByRole('button', { name: 'Add workspace', exact: true }).press('Enter');
  await page
    .locator('#nameWorkspaceModal')
    .getByRole('button', { name: 'Find my projects', exact: true })
    .press('Enter');
  await expect(card).toContainText('Couldn’t check folders.');
  await button('Choose interests instead').click();
  await expect(button('Writing')).toBeVisible();
  await button('Back').click();
  await findMyProjects(page);
  await shot('permission');
  await button('Choose interests instead').click();
  await shot('interview');
  await card.getByLabel('Something else?').fill('Gardening');
  await button('Preview').click();
  await expect(card.locator('h3')).toHaveText('Set up Gardening?');
  expect(actions).not.toContain('scan');
  await button('Back').click();

  await expect(card.getByLabel('Something else?')).toHaveValue('Gardening');
  // Exercise the real creator with a simulated provider listing, then cancel
  // before any provider operation. The ordinary path below uses the real list.
  const catalog = '**/api/workspaces/group-templates';
  const base = {
    id: 'group-template:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    revision: 'first',
    name: 'Music Production Base',
    proposed_group_name: 'Music Production',
    provider: { kind: 'plugin', plugin_id: 'music-project-management' },
    program_id: 'music-producer-assistant',
    kind: 'managed_home',
    availability: { state: 'creatable', actions: ['review_create_group'] },
    home: { state: 'absent' }
  };
  await page.route(catalog, route => route.fulfill({ json: { group_templates: [base] } }));
  await button('Music Production').click();
  await button('Review Music Production Base').click();
  const group = page.locator('#addFolderModal');
  await expect(group).toBeVisible();
  await expect(card).toBeHidden();
  await expect(group.locator('[name=workspace-group-template]:checked')).toHaveValue(base.id);
  await expect(group.locator('#folderNameInput')).toHaveValue('Music Production');
  await group.screenshot({ path: join(evidence, 'base-preview.png') });
  await page.keyboard.press('Escape');
  await expect(group).toBeHidden();
  await page.unroute(catalog);
  await findMyProjects(page);
  await button('Allow').click();
  await expect(button('Set up Music Production')).toHaveCount(1, { timeout: 30000 });
  await expect(card).toContainText('I found 2 REAPER projects.');
  await expect(card).toContainText('I found 2 software projects.');
  await expect(button('Set up Personal Knowledge')).toBeVisible();
  await expect(card.locator('input:checked')).toHaveCount(0);
  await expect(card).not.toContainText('sdk');
  await shot('suggestions');
  await page.setViewportSize({ width: 360, height: 1800 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await shot('suggestions-mobile-dark');
  await page.setViewportSize({ width: 1366, height: 920 });
  await button('Set up Music Production').click();
  await expect(button('Review workspace')).toBeEnabled();
  await shot('preview');
  await button('Back').click();
  await reviewScanFolders(card);
  await expect(card).toContainText('sdk');
  const documents = card.locator('[value=documents]');
  await documents.uncheck();
  await button('Back to workspace ideas').click();
  await reviewScanFolders(card);
  await expect(documents).not.toBeChecked();
  await button('Back to workspace ideas').click();
  expect(actions.filter(a => a === 'scan')).toHaveLength(1);
  expect(actions).not.toContain('setup');

  await button('Not now Software Development').click();
  await button('Not relevant Personal Knowledge').click();
  await expect(button('Set up Software Development')).toHaveCount(0);
  await expect(card).toContainText('For later (1)');
  await expect(card).toContainText('Hidden (1)');
  await shot('deferred');
  await card.getByText('For later (1)').click();
  await button('Set up').click();
  await expect(button('Review workspace')).toBeEnabled();
  await button('Back').click();
  await card.getByText('For later (1)').click();
  await button('Restore Software Development').click();
  await button('Add another interest').click();
  await button('Personal Knowledge').click();
  await card.getByLabel('Remember this interest on this device').check();
  await button('Back').click();
  await expect(card).toContainText('Hidden (1)');
  await button('Back').click();
  await expect(button('Set up Software Development')).toBeVisible();
  await button('Set up Music Production').click();
  await card.getByLabel('Remember this interest on this device').check();
  await button('Review workspace').click();
  const form = page.locator('#nameWorkspaceModal');
  await expect(form.locator('#newWorkspaceName')).toHaveValue('Music Production');
  await expect(form.locator('#newWorkspaceMission')).toBeHidden();
  await expect(form.locator('[data-creation-material]')).toBeHidden();
  await expect(form.getByRole('button', { name: 'Meet a manager' })).toBeVisible();
  await form.screenshot({ path: join(evidence, 'create.png') });
  await form.getByRole('button', { name: 'Create solo' }).click();
  await expect(page).toHaveURL(/\/workspaces\/music-production/, { timeout: 20000 });
  const list = async () => (await (await request.get('/api/workspaces')).json()).workspaces;
  const ws = (await list()).find((w: any) => w.name === 'Music Production');
  expect(ws.shape).toBe('managed');
  expect(ws.agent_count).toBe(0);
  expect(ws.directory_references.map((r: any) => r.path)).toEqual([
    join(home, 'Ori Workspaces', ws.folder_slug)
  ]);
  const details = JSON.parse(
    readFileSync(join(home, 'Ori Workspaces', ws.folder_slug, 'workspace.json'), 'utf8')
  );
  expect(details.id).toBe(ws.id);
  expect(details.mission || '').toBe('');
  expect(ws.shared_data.discovery_interest).toBe('audio');
  expect(ws.open_task_count).toBe(0);
  expect(readFileSync(join(home, 'Music/a.rpp'), 'utf8')).toBe('unchanged');
  await page.goto('/?view=map');
  await expect(page.locator(`.ws-map-tile[data-ws-id="${ws.id}"]`)).toBeVisible();
  await page.screenshot({ path: join(evidence, 'map.png') });
  await findMyProjects(page);
  await button('Allow').click();
  await expect(
    card.getByRole('button', { name: /^(View workspace|Set up) Music Production/ })
  ).toBeVisible();
  await expect(button('Set up Personal Knowledge')).toHaveCount(0);
  await card.getByText('Hidden (1)').click();
  await button('Restore Personal Knowledge').click();
  await expect(button('Set up Personal Knowledge')).toBeVisible();
  await card.getByRole('button', { name: /^(View workspace|Set up) Music Production/ }).click();
  await expect(button('Open workspace')).toBeEnabled();
  await expect(card.getByLabel('Remember this interest on this device')).toBeChecked();
  await shot('existing');
  await card.getByLabel('Remember this interest on this device').uncheck();
  await button('Open workspace').click();
  await expect(page).toHaveURL(/\/workspaces\/music-production/);
  expect((await list()).filter((w: any) => w.name === 'Music Production')).toHaveLength(1);
  await page.goto('/?view=map');
  await findMyProjects(page);
  await button('Choose interests instead').click();
  await button('Software Development').click();
  await button('Review workspace').click();
  await form.locator('#newWorkspaceName').fill('Studio');
  await form.getByRole('button', { name: 'Create solo' }).click();
  await expect(page).toHaveURL(/\/workspaces\/studio/, { timeout: 20000 });
  await page.goto('/?view=map');
  await findMyProjects(page);
  await button('Choose interests instead').click();
  await button('Software Development').click();
  await expect(button('Open workspace')).toBeEnabled();
  await expect(card.locator('h3')).toHaveText('Studio');
});
