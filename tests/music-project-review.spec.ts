import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import {
  client,
  findBase,
  rememberScan,
  sandboxHome,
  seedMusicBase
} from './helpers/music-shortlist-base';

// Opt in on an isolated server with the reviewed Music and REAPER releases.
// Reuse the same sandbox for the sequential checkpoints.
const sandbox = process.env.ORI_PROJECT_SANDBOX;
test.skip(!sandbox, 'Disposable Music demo only');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 120_000 });
const sheet = (page: Page) => page.locator('dialog.music-project[open]');
const press = (page: Page, name: string) =>
  sheet(page).getByRole('button', { name, exact: true }).click();
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `${process.env.ORI_PROJECT_SHOTS || 'test-results/music-review'}/${name}.png`,
    animations: 'disabled'
  });
const overview = async (page: Page, slug: string) => {
  await page.goto('/workspaces/' + slug + '?mode=details', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.music-base-shortlist')).toBeVisible({ timeout: 30000 });
};
const choose = (page: Page) =>
  page.locator('.music-base-shortlist').getByRole('button', { name: 'Choose a project' }).click();
test.beforeEach(async ({ page, request }) => {
  await sandboxHome(request, sandbox!);
  await installLocalCdn(page);
  page.setDefaultTimeout(12000);
});

test('prepare a disposable shortlist', async ({ page, request }) => {
  const base = await seedMusicBase(request, sandbox!);
  writeFileSync(join(base.home, 'Music', 'Music 02', 'Earlier.rpp'), 'earlier');
  await overview(page, base.slug);
  await choose(page);
  await press(page, 'Start from scratch');
  await expect(sheet(page)).toContainText('no linked folder');
  await shot(page, '01-scratch');
  await press(page, 'Cancel');
  await rememberScan(page, request, base.id);
  await page.locator('.music-add > summary').click();
  await page.getByRole('button', { name: /^Link folders\s*List/ }).click();
  const links = page.locator('dialog.music-links[open]');
  await expect(links).toContainText(/Start an empty song list|Which folders belong/);
  if (await page.getByRole('button', { name: 'Start song list' }).isVisible())
    await page.getByRole('button', { name: 'Start song list' }).click();
  await links.getByRole('checkbox', { name: /^Music/ }).check();
  await links.getByRole('button', { name: 'Review 1 folder' }).click();
  await links.getByRole('button', { name: 'Link & list songs' }).click();
  await expect(page.locator('.music-base-library')).toContainText('12 songs listed', {
    timeout: 30000
  });
  const { get, post } = client(request);
  const api = '/api/workspaces/' + base.id + '/assistant-program';
  const rows = (await get(api + '/library/projects?view=current&folder_sections=1&sort=name')).rows;
  for (const row of rows.slice(0, 3))
    await post(api + '/library/projects/' + row.id + '/star', { starred: true });
  await post(api + '/collected', {
    id: randomUUID(),
    kind: 'idea',
    title: 'Night bus',
    text: 'Try a quiet opening',
    entry_id: rows[0].id
  });
  await post(api + '/collected', {
    id: randomUUID(),
    kind: 'reference',
    title: 'Drum sound',
    address: 'https://example.com/withheld',
    text: 'Private link'
  });
});

test('review one exact file, go back and cancel without a grant', async ({ page, request }) => {
  const base = await findBase(request);
  await overview(page, base.slug);
  const summary = page.locator('.music-add > summary');
  await summary.click();
  await page.getByRole('button', { name: /^Choose a project\s*Review/ }).click();
  await sheet(page)
    .getByRole('button', { name: /^Music 02/ })
    .click();
  await expect(sheet(page).getByLabel('Project file')).toHaveValue('');
  await sheet(page).getByLabel('Project file').selectOption('Earlier.rpp');
  await expect(sheet(page).getByRole('button', { name: 'Review choices' })).toBeDisabled();
  await sheet(page)
    .getByLabel(/Allow project folder/)
    .check();
  await sheet(page).getByLabel(/Goal/).fill('Finish the bridge');
  await sheet(page)
    .getByLabel(/Night bus/)
    .check();
  await shot(page, '02-review');
  await press(page, 'Review choices');
  await expect(sheet(page)).toContainText('Earlier.rpp');
  await expect(sheet(page)).not.toContainText('Drum sound');
  await press(page, 'Back');
  await expect(sheet(page).getByLabel(/Goal/)).toHaveValue('Finish the bridge');
  await page.keyboard.press('Escape');
  await expect(summary).toBeFocused();
  await expect(page.getByRole('region', { name: 'Linked workspaces', exact: true })).toContainText(
    'No workspaces yet'
  );
  await page.getByRole('button', { name: /^All 12 songs/ }).click();
  await page.getByRole('button', { name: 'Review workspace for Music 01', exact: true }).click();
  await expect(sheet(page)).toContainText('Music 01.rpp');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sheet(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
  expect(await sheet(page).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, '03-song-list-narrow');
  await press(page, 'Cancel');
});

test('a changed project needs a fresh review and a lost reply recovers the same child', async ({
  page,
  request
}) => {
  const base = await findBase(request);
  const { get, post } = client(request);
  const api = '/api/workspaces/' + base.id + '/assistant-program';
  const home = await sandboxHome(request, sandbox!);
  const before = (await get('/api/workspaces')).folders;
  const originals = (await get(api + '/collected')).collected.items;
  const name = 'Music 01';
  const path = join(home, 'Music', name, name + '.rpp');
  const visits: string[] = [];
  page.on('request', r => {
    if (r.url().includes('example.com/withheld')) visits.push(r.url());
  });
  await overview(page, base.slug);
  const fill = async () => {
    await sheet(page).getByLabel('Workspace name').fill('Night bus demo');
    await sheet(page).getByLabel(/Goal/).fill('Finish the bridge');
    await sheet(page)
      .getByLabel(/Allow project folder/)
      .check();
    await sheet(page)
      .getByLabel(/Night bus/)
      .check();
    await sheet(page)
      .getByLabel(/Drum sound/)
      .check();
    await sheet(page)
      .getByLabel(/Drum sound/)
      .uncheck();
    await press(page, 'Review choices');
    await expect(sheet(page).getByRole('button', { name: 'Create workspace' })).toBeVisible();
  };
  await choose(page);
  await sheet(page)
    .getByRole('button', { name: /^Music 01/ })
    .click();
  await fill();
  writeFileSync(path, 'changed before confirm');
  await press(page, 'Create workspace');
  await expect(sheet(page)).toContainText('Review needed');
  expect((await get('/api/workspaces')).folders.length).toBe(before.length);
  await shot(page, '07-stale');
  await press(page, 'Review again');
  await fill();
  await shot(page, '08-confirm');
  let accepted: any;
  await page.route(
    '**/assistant-program/project/confirm',
    async route => {
      const response = await route.fetch();
      accepted = await response.json();
      if (!response.ok()) {
        console.log('confirm failed', response.status(), accepted);
        return route.fulfill({ response });
      }
      return route.abort('failed');
    },
    { times: 1 }
  );
  await press(page, 'Create workspace');
  await expect(sheet(page).getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 20000 });
  expect(accepted.workspace_id).toBeTruthy();
  await shot(page, '09-retry');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await choose(page);
  await press(page, 'Retry');
  await expect(page).toHaveURL(new RegExp(accepted.route));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Night bus demo', { exact: true }).first()).toBeVisible({
    timeout: 20000
  });
  await shot(page, '10-created');
  const folders = (await get('/api/workspaces')).folders;
  expect(folders.length).toBe(before.length + 1);
  const child = folders.find((f: any) => f.id === accepted.workspace_id);
  expect(child.parent_id).toBe(base.id);
  const copies = (await get('/api/workspaces/' + child.id + '/notes')).notes;
  expect(copies.map((n: any) => n.name)).toEqual(['Night bus']);
  expect(originals.some((n: any) => n.id === copies[0].id)).toBe(false);
  // The related song's display name follows its new workspace. The note,
  // its relation by ID, and its content/version are unchanged.
  const original = (n: any) => ({ ...n, song: n.song?.entry_id });
  expect((await get(api + '/collected')).collected.items.map(original)).toEqual(
    originals.map(original)
  );
  const saved = JSON.parse(
    readFileSync(
      join(
        home,
        'Ori Workspaces',
        base.slug,
        'sub-workspaces',
        child.folder_slug,
        'workspace.json'
      ),
      'utf8'
    )
  );
  expect(saved.mission).toBe('Finish the bridge');
  expect(saved.goal_first_run_pending).toBeFalsy();
  expect(saved.tasks || []).toHaveLength(0);
  expect(saved.scheduled_tasks || []).toHaveLength(0);
  expect(saved.agent_instances || []).toHaveLength(0);
  expect(saved.directory_references.map((r: any) => r.path)).toEqual([join(home, 'Music', name)]);
  expect(saved.shared_data.project_entry.relative_path).toBe(name + '.rpp');
  expect(saved.setup_wizard_progress.steps[0].selected_option).toBe('file_only');
  expect(readFileSync(path, 'utf8')).toBe('changed before confirm');
  const rows = (await get(api + '/library/projects?view=shortlist&folder_sections=1')).rows;
  expect(rows.length).toEqual(3);
  const row = rows.find((r: any) => r.name === 'Night bus demo' || r.name === name);
  expect((await post(api + '/project/options', { entry_id: row.id })).route).toBe(accepted.route);
  expect(visits).toEqual([]);
});

test('manual scratch works without a model or a project folder', async ({ page, request }) => {
  const base = await findBase(request);
  const home = await sandboxHome(request, sandbox!);
  const { get, post } = client(request);
  await post('/api/settings/system-model', { provider: '', model: '' });
  await overview(page, base.slug);
  await choose(page);
  await press(page, 'Start from scratch');
  await sheet(page).getByLabel('Workspace name').fill('Blank slate');
  await sheet(page).getByLabel(/Goal/).fill('Draft an intro');
  await press(page, 'Review choices');
  await press(page, 'Create workspace');
  await expect(page).toHaveURL(/workspaces\/blank-slate/);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const child = (await get('/api/workspaces')).folders.find((f: any) => f.name === 'Blank slate');
  const saved = JSON.parse(
    readFileSync(
      join(
        home,
        'Ori Workspaces',
        base.slug,
        'sub-workspaces',
        child.folder_slug,
        'workspace.json'
      ),
      'utf8'
    )
  );
  expect(saved.mission).toBe('Draft an intro');
  expect(saved.goal_first_run_pending).toBeFalsy();
  for (const key of ['tasks', 'agent_instances', 'directory_references', 'scheduled_tasks'])
    expect(saved[key] || []).toHaveLength(0);
  await shot(page, '11-blank');
});
