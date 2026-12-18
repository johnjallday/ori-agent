import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';

// A split-profile wt demo or e2e-fresh.sh with --sandbox-env ORI_LIBRARY_SANDBOX.
// The normal New Workspace dialog links the folder before its Manager is hired.
test('a Manager hired after linking Documents opens the Library and the original linked report', async ({
  page,
  request,
  baseURL
}) => {
  const path = process.env.ORI_LIBRARY_SANDBOX;
  test.skip(!path || process.env.ORI_DEMO_SPLIT_PROFILE !== '1', 'requires isolated Documents');
  test.setTimeout(60000);
  const base = await realpath(path!);
  expect(dirname(base)).toBe(await realpath(tmpdir()));
  expect(basename(base)).toMatch(/^ori-(demo|e2e)\.[^/]+$/);
  expect((await readFile(join(base, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    'worktree=' + process.cwd()
  );
  const root = await (await request.get('/api/settings/workspace-root')).json();
  expect(root.default_workspace_root).toBe(join(base, 'home', 'Ori Workspaces'));
  const documents = join(base, 'home', 'Documents');
  const file = join(documents, 'Agreement.txt');
  const text = 'Notice period is three days.';
  const evidence = 'tasks/evidence-documents-living-library';
  await mkdir(evidence, { recursive: true });
  await installLocalCdn(page);
  // Keep this hire offline even on machines with connected CLI providers.
  await page.route('**/api/providers', route => route.fulfill({ json: { providers: [] } }));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('oriWorkspaceCommandViewMode', 'map'));
  const library = page.locator('[data-cmd-library]');
  const room = page.getByRole('dialog', { name: 'Documents Library' });
  const grants = async () =>
    (await request.get('/api/file-search/sources', { headers: { 'X-Ori-Search': '1' } })).json();
  if (process.env.ORI_LIBRARY_RESTART === '1') {
    await page.goto('/workspaces/documents?mode=map');
  } else {
    await mkdir(documents, { mode: 0o700 });
    await writeFile(file, text, { flag: 'wx', mode: 0o600 });
    expect((await request.post('/api/onboarding/skip')).ok()).toBe(true);
    expect(
      (await request.post('/api/settings/workspace-root', { data: { workspace_root: '' } })).ok()
    ).toBe(true);
    await page.goto('/?create=1');
    const d = page.locator('#nameWorkspaceModal');
    await d.locator('summary').click();
    await d.getByRole('button', { name: 'Link a folder' }).click();
    const input = d.getByLabel('or paste a folder path');
    await input.fill(documents);
    await input.press('Enter');
    await expect(d.getByLabel('Name', { exact: true })).toHaveValue('Documents');
    await d.getByRole('button', { name: 'Create solo', exact: true }).click();
    await expect(page).toHaveURL(/\/workspaces\/documents(?:\?|$)/);
    await expect(page.locator('.journey-welcome')).toBeVisible();
    await page.locator('[data-cmd-view-mode="map"]').click();
    const roster = page.locator('.ws-cmd-map-empty.is-agent-empty');
    await expect(roster).not.toContainText('look around');
    await expect(library).toHaveCount(0);
    await roster.getByRole('button', { name: 'Hire a manager' }).click();
    const modal = page.locator('#addAgentModal');
    await modal.locator('[data-agent-create-field="name"]').fill('Documents Manager');
    const hired = page.waitForResponse(
      r => r.url().endsWith('/roles/manager') && r.request().method() === 'PUT'
    );
    await modal.locator('#createAgentBtn').click();
    expect((await (await hired).json()).looks_started).toBe(0);
    await expect(modal).toBeHidden();
    await page.locator('[data-cmd-view-mode="details"]').click();
    const welcome = page.locator('.journey-welcome');
    await expect(welcome).toContainText('model provider');
    await welcome.getByText('Allow first look').click();
    await expect(welcome.getByText('Allow first look')).toBeHidden();
    await page.locator('[data-cmd-view-mode="map"]').click();
  }
  const id = await page.locator('body').getAttribute('data-workspace-id');
  const reports = async () =>
    (await (await request.get('/api/personal-assistant/folder-agent/' + id + '/links')).json())
      .folder_agents;
  await expect.poll(async () => (await reports())[0]?.root_policy).toBe('documents_inbox');
  const [report] = await reports();
  const state = async () =>
    (
      await request.post('/api/file-search/library', {
        data: { workspace: id, action: 'state' },
        headers: { Origin: new URL(baseURL!).origin, 'X-Ori-Search': '1' }
      })
    ).status();
  await expect(library).toBeVisible();
  expect(await state()).toBe(200);
  await page.screenshot({ path: join(evidence, 'linked-map.png') });
  await library.press('Enter');
  await expect(room).toContainText('Content search is off');
  const initial = await grants();
  if (process.env.ORI_LIBRARY_RESTART !== '1') expect(initial).toEqual([]);
  await room.getByRole('button', { name: /Librarian/ }).click();
  await expect(page.locator('dialog.linked-look-report[open]')).toHaveAttribute(
    'data-linked-look',
    report.link
  );
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(library).toBeVisible();
  await page.locator('.ws-cmd-map-agent.is-command-node').click();
  await page.locator('[data-map-library]').press('Enter');
  await room.getByRole('button', { name: 'Folder access' }).click();
  if (!initial.length) {
    await room.getByRole('button', { name: 'Review Documents filename access' }).click();
    await expect(room).toContainText('Allow Files to index names and metadata in Documents');
    expect(await grants()).toEqual([]);
    await page.screenshot({ path: join(evidence, 'linked-access.png') });
    await room.getByRole('button', { name: 'Allow filenames' }).click();
  }
  await expect(room).toContainText('Filenames only');
  expect((await grants())[0].workspace).toMatchObject({ id, link: report.link });
  expect((await reports()).map((r: { ticket_id: string }) => r.ticket_id)).toEqual([
    report.ticket_id
  ]);
  expect(await readFile(file, 'utf8')).toBe(text);
  const original = join(base, 'original-documents');
  await rename(documents, original);
  try {
    await mkdir(documents, { mode: 0o700 });
    expect(await state()).toBe(409);
    await page.reload();
    await expect(page.locator('.ws-cmd-map-agent.is-command-node')).toBeVisible();
    await expect(library).toHaveCount(0);
    expect((await request.get('/api/workspaces/' + id + '/folder-manager-draft')).status()).toBe(
      204
    );
  } finally {
    await rename(documents, join(base, 'replacement-' + Date.now()));
    await rename(original, documents);
  }
});
