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

test('lost replies and a refused attachment keep the original workspace and never replay copies', async ({
  page,
  request
}) => {
  await prepare(page, request);
  const before = await listWorkspaces(request);
  const dialog = await open(page);
  await dialog.getByLabel('Name', { exact: true }).fill('Recovery room');
  const files = ['good.txt', 'uncertain.txt', 'refused.txt'].map(name => ({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from(name)
  }));
  await dialog.locator('[data-create-files]').setInputFiles(files);
  let confirms = 0,
    uploads = 0;
  await page.route('**/create-operations/*/confirm', async route => {
    confirms++;
    expect((await route.fetch()).status()).toBe(201);
    await route.abort();
  });
  await page.route('**/api/workspaces/*/files', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    uploads++;
    if (uploads === 2) {
      expect((await route.fetch()).status()).toBe(201);
      return route.abort();
    }
    if (uploads === 3) return route.fulfill({ status: 400, json: { error: 'File refused' } });
    await route.continue();
  });
  await dialog.getByRole('button', { name: 'Create', exact: true }).dblclick();
  const status = dialog.locator('[data-create-status]');
  for (const text of [
    'Workspace created.',
    'Copied: good.txt',
    'Unconfirmed: uncertain.txt',
    'Not copied: refused.txt'
  ])
    await expect(status).toContainText(text);
  await dialog.screenshot({ path: join(evidence, '04-partial-outcome.png') });
  await dialog.getByRole('link', { name: 'Open Recovery room' }).click();
  await expect(page).toHaveURL(/\/recovery-room$/);
  const id = await page.locator('body').getAttribute('data-workspace-id');
  const attachments = async () =>
    (await (await request.get(`/api/workspaces/${id}`)).json()).attachments
      .map((a: { title: string }) => a.title)
      .sort();
  expect(await attachments()).toEqual(['good.txt', 'uncertain.txt']);
  expect(confirms).toBe(1);
  expect(uploads).toBe(3);
  expect(await listWorkspaces(request)).toHaveLength(before.length + 1);
  await page.unroute('**/api/workspaces/*/files');
  await page.locator('[data-cmd-view-mode="files"]').click();
  await page.getByRole('button', { name: 'Add files', exact: true }).click();
  await page.locator('#hubFileInput').setInputFiles(files[2]);
  await page.locator('#hubAddFileSubmitBtn').click();
  await expect.poll(attachments).toEqual(['good.txt', 'refused.txt', 'uncertain.txt']);
});

test('cancel a folder choice, start empty and add later; a blueprint link stays separate', async ({
  page,
  request
}) => {
  const home = await prepare(page, request);
  const dir = join(home, 'Cancel folder');
  await mkdir(dir, { recursive: true });
  const before = await listWorkspaces(request);
  const d = await open(page);
  await d.getByRole('button', { name: 'Link a folder' }).press('Enter');
  const path = d.getByLabel('or paste a folder path');
  await path.fill(dir);
  await path.press('Enter');
  await expect(d.getByRole('button', { name: 'Remove Cancel folder' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(d).toBeHidden();
  expect(await listWorkspaces(request)).toEqual(before);
  await page.getByRole('button', { name: 'New Workspace', exact: true }).press('Enter');
  await expect(d.getByLabel('Name', { exact: true })).toHaveValue('');
  await d.getByLabel('Name', { exact: true }).fill('Start empty');
  await d.getByLabel('Name', { exact: true }).press('Enter');
  await expect(page).toHaveURL(/\/workspaces\/start-empty$/);
  const id = await page.locator('body').getAttribute('data-workspace-id');
  const base = `/api/workspaces/${id}`;
  expect(
    (await (await request.get(base + '/directories')).json()).directories.some(
      (r: { path: string }) => r.path === dir
    )
  ).toBe(false);
  await page.locator('[data-cmd-view-mode="map"]').click();
  await page.getByRole('button', { name: 'Add files or a folder', exact: true }).click();
  await page.locator('[data-add-copy-files]').click();
  await page
    .locator('#hubFileInput')
    .setInputFiles({ name: 'later.txt', mimeType: 'text/plain', buffer: Buffer.from('later') });
  await page.locator('#hubAddFileSubmitBtn').click();
  await expect
    .poll(async () =>
      (await (await request.get(base)).json()).attachments?.map((a: { title: string }) => a.title)
    )
    .toEqual(['later.txt']);
  await page.goto('/?create=1&blueprint=research-project');
  await expect(page.locator('#addFolderModal')).toBeVisible();
  await expect(d).toBeHidden();
  await expect(page.locator('#wizardStep2RecapName')).toContainText(/research/i);
  await page.screenshot({ path: join(evidence, '05-blueprint-handoff.png') });
  expect(await listWorkspaces(request)).toHaveLength(before.length + 1);
});

test('a previous receipt cannot receive files selected for another workspace', async ({
  page,
  request
}) => {
  await prepare(page, request);
  const previous = await open(page);
  await previous.getByLabel('Name', { exact: true }).fill('First room');
  const confirmed = page.waitForResponse(
    r => r.url().endsWith('/confirm') && r.request().method() === 'POST'
  );
  await previous.getByRole('button', { name: 'Create', exact: true }).click();
  const info = (await (await confirmed).json()).creation_operation;
  await expect(page).toHaveURL(/\/first-room$/);
  const d = await open(page);
  await d.getByLabel('Name', { exact: true }).fill('Different room');
  await d.locator('[data-create-files]').setInputFiles({
    name: 'do-not-copy.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('mine')
  });
  const writes: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().includes('/api/workspaces/')) writes.push(r.url());
  });
  await page.evaluate(
    op =>
      localStorage.setItem(
        'ori.workspaceCreationOperation.v1',
        JSON.stringify({ id: op.id, digest: op.review_digest })
      ),
    info
  );
  await d.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(d.getByRole('link', { name: 'Open First room' })).toBeVisible();
  expect(writes).toEqual([]);
  expect((await listWorkspaces(request)).some(w => w.name === 'Different room')).toBe(false);
});

test('a folder path typed but never confirmed is linked by Create, not dropped', async ({
  page,
  request
}) => {
  const home = await prepare(page, request);
  const linkedTo = async (id: string | null, path: string) =>
    (await (await request.get(`/api/workspaces/${id}/directories`)).json()).directories.filter(
      (r: { path: string }) => r.path === path
    );
  const typePath = async (name: string, path: string) => {
    const d = await open(page);
    await d.getByLabel('Name', { exact: true }).fill(name);
    await d.getByRole('button', { name: 'Link a folder' }).click();
    const input = d.getByLabel('or paste a folder path');
    await expect(input).toBeEditable();
    await input.fill(path);
    return { d, input };
  };

  // One press: the path is in the field, Use this path was never pressed.
  const album = join(home, 'Typed album');
  await mkdir(album, { recursive: true });
  let { d, input } = await typePath('One press', album);
  await expect(d.getByRole('button', { name: 'Remove Typed album' })).toHaveCount(0);
  await d.screenshot({ path: join(evidence, '06-typed-path-before-create.png') });
  await d.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/workspaces\/one-press$/);
  const onePress = await page.locator('body').getAttribute('data-workspace-id');
  expect(await linkedTo(onePress, album)).toMatchObject([{ access: 'read' }]);

  // A path with no folder at it creates nothing; the field says why.
  const before = await listWorkspaces(request);
  const second = join(home, 'Second album');
  await mkdir(second, { recursive: true });
  ({ d, input } = await typePath('Typed link', join(home, 'No such folder')));
  const pathStatus = d.locator('.folder-path-entry__status');
  const created = d.locator('[data-create-status]');
  await d.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(pathStatus).toContainText('There is no folder at');
  await expect(pathStatus).toBeInViewport({ ratio: 1 });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(join(home, 'No such folder'));
  expect(await listWorkspaces(request)).toEqual(before);
  await d.screenshot({ path: join(evidence, '07-typed-path-refused.png') });

  // Correcting the text clears the error about the old one.
  await input.fill(second);
  await expect(pathStatus).toBeHidden();

  // Create with manager links the folder, then stops: a linked folder starts
  // a workspace without a manager, and that is not swapped in silently.
  await d.getByRole('button', { name: 'Create with manager' }).click();
  await expect(d.getByRole('button', { name: 'Remove Second album' })).toBeVisible();
  await expect(created).toContainText('Second album is linked and nothing was created yet.');
  await expect(created).toContainText('starts without a manager');
  await expect(d.getByRole('button', { name: 'Create with manager' })).toBeHidden();
  await expect(d.getByRole('button', { name: 'Create', exact: true })).toBeFocused();
  await expect(d.getByLabel('Name', { exact: true })).toHaveValue('Typed link');
  expect(await listWorkspaces(request)).toEqual(before);
  await d.screenshot({ path: join(evidence, '08-typed-path-manager-stop.png') });

  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/workspaces\/typed-link$/);
  const typedLink = await page.locator('body').getAttribute('data-workspace-id');
  expect((await (await request.get(`/api/workspaces/${typedLink}`)).json()).agent_count).toBe(0);
  expect(await linkedTo(typedLink, second)).toMatchObject([{ access: 'read' }]);
  expect(await listWorkspaces(request)).toHaveLength(before.length + 1);
});
