import { expect, test, type Page, type APIRequestContext } from '@playwright/test';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { listWorkspaces } from './helpers/operate-ori';

const evidence = join('tasks', 'evidence-new-workspace-attachments');
const demo = process.env.ORI_WORKSPACE_ATTACHMENTS_DEMO;
test.skip(!demo, 'Requires an isolated split-profile demo');

async function prepare(page: Page, request: APIRequestContext) {
  const sandbox = await realpath(demo!);
  expect(sandbox).toMatch(/\/ori-(?:demo|e2e)\.[^/]+$/);
  expect((await readFile(join(sandbox, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath(process.cwd())}`
  );
  const root = (await (await request.get('/api/settings/workspace-root')).json())
    .default_workspace_root;
  expect(root).toBe(join(sandbox, 'home', 'Ori Workspaces'));
  await mkdir(evidence, { recursive: true });
  await request.post('/api/onboarding/skip');
  await request.post('/api/settings/workspace-root', { data: { workspace_root: '' } });
  await installLocalCdn(page);
  return join(sandbox, 'home');
}

async function open(page: Page) {
  await page.goto('/?create=1');
  const dialog = page.locator('#nameWorkspaceModal');
  await expect(dialog.getByLabel('Name', { exact: true })).toBeFocused();
  await dialog.locator('summary').press('Enter');
  return dialog;
}

test('review, cancel, then link one read-only folder or copy files into an agentless workspace', async ({
  page,
  request
}) => {
  const home = await prepare(page, request);
  const album = join(home, 'Album release');
  await mkdir(album, { recursive: true });
  const files = ['notes.txt', 'mix.txt'].map(f => join(album, f));
  for (const path of files) await writeFile(path, 'original:' + path);
  const before = await listWorkspaces(request);
  const writes: string[] = [];
  page.on('request', r => {
    if (
      r.method() === 'POST' &&
      /\/api\/workspaces\/(?:create-operations|[^/]+\/(?:files|directories))/.test(r.url())
    )
      writes.push(r.url());
  });
  let d = await open(page);
  await d.locator('[data-create-files]').setInputFiles(files);
  await d.getByRole('button', { name: 'Remove mix.txt' }).click();
  await d.getByRole('button', { name: 'Cancel' }).press('Enter');
  expect(await listWorkspaces(request)).toEqual(before);
  expect(writes).toEqual([]);
  d = await open(page);
  const pick = async () => {
    await d.getByRole('button', { name: 'Link a folder' }).click();
    const input = d.getByLabel('or paste a folder path');
    await expect(input).toBeEditable();
    await input.fill(album);
    await input.press('Enter');
    await expect(d.getByRole('button', { name: 'Remove Album release' })).toBeVisible();
  };
  await pick();
  await expect(d.getByLabel('Name', { exact: true })).toHaveValue('Album release');
  await d.getByRole('button', { name: 'Remove Album release' }).click();
  await d.getByLabel('Name', { exact: true }).fill('Winter EP');
  await pick();
  await expect(d.getByLabel('Name', { exact: true })).toHaveValue('Winter EP');
  expect(writes).toEqual([]);
  await d.screenshot({ path: join(evidence, '01-link-review.png') });
  await d.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/workspaces\/winter-ep$/);
  const id = await page.locator('body').getAttribute('data-workspace-id');
  const base = `/api/workspaces/${id}`;
  expect((await (await request.get(base)).json()).agent_count).toBe(0);
  const dirs = (await (await request.get(base + '/directories')).json()).directories;
  expect(dirs.filter((r: { path: string }) => r.path === album)).toMatchObject([
    { access: 'read' }
  ]);
  expect((await (await request.get(base + '/tickets')).json()).tickets || []).toEqual([]);
  expect(await listWorkspaces(request)).toHaveLength(before.length + 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  d = await open(page);
  await d.getByLabel('Name', { exact: true }).fill('Copied pair');
  await d.locator('[data-create-files]').setInputFiles(files);
  await expect(d.getByRole('button', { name: 'Remove mix.txt' })).toBeVisible();
  await d.screenshot({ path: join(evidence, '02-copy-review-narrow.png') });
  await d.getByRole('button', { name: 'Create', exact: true }).press('Enter');
  await expect(page).toHaveURL(/\/workspaces\/copied-pair$/);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('[data-cmd-view-mode="files"]').click();
  await page.getByRole('treeitem', { name: 'Stored in Ori', exact: true }).click();
  for (const file of ['notes.txt', 'mix.txt'])
    await expect(
      page.getByRole('treeitem', { name: new RegExp(`(?:^|_)${file.replace('.', '\\.')}$`) })
    ).toBeVisible();
  await page.screenshot({ path: join(evidence, '03-stored-copies.png') });
  for (const path of files) expect(await readFile(path, 'utf8')).toBe('original:' + path);
  expect(await listWorkspaces(request)).toHaveLength(before.length + 2);
});
