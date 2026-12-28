import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { baseManagerModels, confirmBaseManagers } from './helpers/base-managers';
import { installLocalCdn } from './helpers/offline-cdn';
import {
  findMyProjects,
  reviewScanFolders,
  previewInstalledMusic
} from './helpers/project-discovery';

// Run on a fresh split-profile wt demo, with the sandbox set to its printed path.
const sandbox = process.env.ORI_WORKSPACE_DISCOVERY_SANDBOX;
const evidence = 'tasks/evidence-base-first-steps/discovery';
test.skip(!sandbox, 'Requires an isolated split-profile demo');
baseManagerModels();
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
  await previewInstalledMusic(page);
  await button('Music Production').click();
  await expect(button('Create Base')).toBeEnabled();
  await expect(card).toContainText('Already enabled');
  await expect(card).toContainText('0 songs · 0 linked folders');
  await shot('base-preview');
  await button('Back').click();
  await button('Back').click();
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
  await expect(button('Create Base')).toBeEnabled();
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
  await expect(button('Create Base')).toBeEnabled();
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
  await button('Set up Software Development').click();
  await card.getByLabel('Remember this interest on this device').check();
  await shot('create');
  await button('Create Base').press('Enter');
  await confirmBaseManagers(page);
  await expect(page).toHaveURL(/\/workspaces\/software-development/, { timeout: 20000 });
  const list = async () => (await (await request.get('/api/workspaces')).json()).workspaces;
  const ws = (await list()).find((w: any) => w.name === 'Software Development');
  expect(ws.kind).toBe('group');
  expect(ws.agent_count).toBe(1);
  expect(ws.directory_references.map((ref: any) => ref.path)).toEqual([
    join(home, 'Ori Workspaces', ws.folder_slug, 'files')
  ]);
  const details = JSON.parse(
    readFileSync(join(home, 'Ori Workspaces', ws.folder_slug, 'workspace.json'), 'utf8')
  );
  expect(details.id).toBe(ws.id);
  expect(details.mission || '').toBe('');
  expect(ws.shared_data.discovery_interest).toBeUndefined();
  expect(ws.shared_data.interest_base_v1).toBe(ws.id + ':' + ws.owner_user_id);
  expect(ws.open_task_count).toBe(0);
  expect(readFileSync(join(home, 'Music/a.rpp'), 'utf8')).toBe('unchanged');
  await page.goto('/?view=map');
  await expect(page.locator(`.ws-map-district[data-group-id="${ws.id}"]`)).toBeVisible();
  await page.screenshot({ path: join(evidence, 'map.png') });
  await findMyProjects(page);
  await button('Allow').click();
  await expect(
    card.getByRole('button', { name: /^(View workspace|Set up) Software Development/ })
  ).toBeVisible();
  await expect(button('Set up Personal Knowledge')).toHaveCount(0);
  await card.getByText('Hidden (1)').click();
  await button('Restore Personal Knowledge').click();
  await expect(button('Set up Personal Knowledge')).toBeVisible();
  await card.getByRole('button', { name: /^(View workspace|Set up) Software Development/ }).click();
  await expect(button('Open Base')).toBeEnabled();
  await expect(card.getByLabel('Remember this interest on this device')).toBeChecked();
  await shot('existing');
  await card.getByLabel('Remember this interest on this device').uncheck();
  await button('Open Base').click();
  await expect(page).toHaveURL(/\/workspaces\/software-development/);
  expect((await list()).filter((w: any) => w.name === 'Software Development')).toHaveLength(1);
  await page.goto('/?view=map');
  await findMyProjects(page);
  await button('Choose interests instead').click();
  await button('Writing').click();
  await button('Create Base').click();
  await confirmBaseManagers(page);
  await expect(page).toHaveURL(/\/workspaces\/writing/);
  const writing = (await list()).find((w: any) => w.name === 'Writing');
  const renamed = await request.put('/api/workspaces/' + writing.id, { data: { name: 'Studio' } });
  expect(renamed.ok(), await renamed.text()).toBeTruthy();
  const ordinary = await request.post('/api/workspaces', {
    data: { name: 'Writing', kind: 'group', unstaffed_group: true }
  });
  expect(ordinary.ok(), await ordinary.text()).toBeTruthy();
  await page.goto('/?view=map');
  await findMyProjects(page);
  await button('Choose interests instead').click();
  await button('Writing').click();
  await expect(button('Open Base')).toBeEnabled();
  await expect(card.locator('h3')).toHaveText('Studio');
  await expect(button('Open Group · Writing')).toBeVisible();
  await shot('collision');
  const changed = await request.put('/api/workspaces/' + writing.id, { data: { name: 'Essays' } });
  expect(changed.ok(), await changed.text()).toBeTruthy();
  await button('Open Base').click();
  await expect(card).toContainText('Your map changed');
  await expect(card.locator('h3')).toHaveText('Essays');
  await button('Open Base').click();
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', writing.id);
  expect(
    (await list()).find((w: any) => w.name === 'Writing').shared_data?.interest_base_v1
  ).toBeUndefined();

  const rename = async (id: string, name: string) => {
    const response = await request.put('/api/workspaces/' + id, { data: { name } });
    expect(response.ok(), await response.text()).toBeTruthy();
  };
  const reviewWriting = async () => {
    await page.goto('/?view=map');
    await findMyProjects(page);
    await button('Choose interests instead').click();
    await button('Writing').click();
  };
  await rename((await list()).find((w: any) => w.name === 'Writing').id, 'Writers group');
  const project = await request.post('/api/workspaces', {
    data: { name: 'Writing', blank: true, create_template_agents: false }
  });
  expect(project.ok(), await project.text()).toBeTruthy();
  const standalone = (await list()).find((w: any) => w.name === 'Writing');
  await reviewWriting();
  await expect(card.locator('h3')).toHaveText('Essays');
  await expect(button('Open Workspace · Writing')).toBeEnabled();
  await shot('standalone-collision');
  await button('Open Base').click();
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', writing.id);
  expect((await list()).find((w: any) => w.id === standalone.id)).toMatchObject({
    name: 'Writing',
    kind: 'workspace',
    shape: 'managed',
    agent_count: 0
  });

  await rename(standalone.id, 'Draft');
  await page.goto('/?view=map');
  await findMyProjects(page);
  await button('Choose interests instead').click();
  await card.getByPlaceholder('e.g. Gardening').fill('Stories');
  await button('Preview').click();
  await button('Create Base').click();
  await confirmBaseManagers(page);
  await expect(page).toHaveURL(/\/workspaces\/stories/);
  const other = (await list()).find((w: any) => w.name === 'Stories');
  await rename(other.id, 'Writing');
  const before = await list();
  await reviewWriting();
  await expect(card).toContainText('Several Bases match');
  await expect(button('Open Base')).toBeHidden();
  await expect(button('Create Base')).toBeHidden();
  await expect(button('Open Base · Essays')).toBeEnabled();
  await expect(button('Open Base · Writing')).toBeEnabled();
  await shot('ambiguous');
  expect((await list()).map((w: any) => w.id).sort()).toEqual(before.map((w: any) => w.id).sort());
});
