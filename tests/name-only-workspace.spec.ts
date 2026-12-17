import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { listWorkspaces } from './helpers/operate-ori';

const evidence = join('tasks', 'evidence-name-only-workspace');

test('Map and Files: cancel, create once after a lost reply, and edit a conflicting name', async ({
  page,
  request
}) => {
  test.skip(!process.env.ORI_NAME_WORKSPACE_DEMO, 'Requires a fresh isolated demo');
  test.setTimeout(60_000);
  const sandbox = await realpath(process.env.ORI_NAME_WORKSPACE_DEMO!);
  expect(sandbox).toMatch(/\/ori-(?:e2e|demo)\.[^/]+$/);
  expect((await readFile(join(sandbox, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath(process.cwd())}`
  );
  const root = (await (await request.get('/api/settings/workspace-root')).json())
    .default_workspace_root;
  expect(root).toBe(join(sandbox, 'home', 'Ori Workspaces'));
  await mkdir(evidence, { recursive: true });
  await installLocalCdn(page);
  await request.post('/api/onboarding/skip');
  await request.post('/api/settings/workspace-root', { data: { workspace_root: '' } });
  const claude = process.env.ORI_NAME_WORKSPACE_CLAUDE === '1';
  const modelAvailable = async () =>
    (await (await request.get('/api/personal-assistant')).json()).personal_assistant.availability
      .model.available;
  if (!claude) expect(await modelAvailable()).toBe(false);
  const before = await listWorkspaces(request);
  const dialog = page.getByRole('dialog', { name: 'New Workspace', exact: true });
  const input = dialog.getByRole('textbox', { name: 'Name' });
  await page.goto('/?view=map');
  const more = page.getByRole('button', { name: 'More workspace actions' });
  await expect(page.getByRole('button', { name: 'Workspace setup', exact: true })).toHaveCount(0);
  await expect(page.locator('#cockpitCreateWorkspaceBtn')).toBeHidden();
  await expect(more).toHaveCount(0);
  await page.getByRole('button', { name: 'New Workspace', exact: true }).click();
  await input.fill('Discard me');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(await listWorkspaces(request)).toEqual(before);
  await page.goto('/?view=tree');
  const setup = page.locator('#addFolderModal');
  for (const action of ['Import Folder', 'Create Group']) {
    await page.getByRole('button', { name: action, exact: true }).click();
    await expect(setup).toBeVisible();
    await expect(dialog).toBeHidden();
    if (action === 'Create Group')
      await expect(setup.locator('#workspaceCreatorKindGroup')).toBeChecked();
    else await expect(setup).toHaveAttribute('data-import-mode', 'true');
    await page.keyboard.press('Escape');
    await expect(setup).toBeHidden();
  }
  expect(await listWorkspaces(request)).toEqual(before);
  await page.getByRole('button', { name: 'Create Workspace', exact: true }).click();
  await expect(input).toBeFocused();
  await input.fill('Album release');
  await dialog.screenshot({ path: join(evidence, '01-create.png') });
  if (!claude) {
    await dialog.getByRole('button', { name: 'Meet a manager' }).press('Enter');
    const review = page.locator('.journey-sheet');
    await expect(review).toContainText('No connected model');
    await expect(review.getByText('Create & hire')).toBeDisabled();
    await review.screenshot({ path: join(evidence, '01-no-model.png') });
    await page.keyboard.press('Escape');
    await expect(dialog.getByRole('button', { name: 'Create solo' })).toBeEnabled();
    expect(await listWorkspaces(request)).toEqual(before);
  }
  let confirms = 0,
    reads = 0;
  page.on('request', req => {
    if (req.method() === 'GET' && req.url().includes('/create-operations/')) reads++;
  });
  await page.route('**/create-operations/*/confirm', async route => {
    confirms++;
    expect((await route.fetch()).status()).toBe(201);
    await route.abort();
  });
  await dialog.getByRole('button', { name: 'Create solo', exact: true }).dblclick();
  await expect(page).toHaveURL(/\/workspaces\/album-release(?:\?|$)/);
  expect(confirms).toBe(1);
  expect(reads).toBe(1);
  const after = await listWorkspaces(request);
  expect(after.length).toBe(before.length + 1);
  const ws = after.find(w => w.name === 'Album release')!;
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', ws.id);
  const base = `/api/workspaces/${ws.id}`;
  expect((await (await request.get(base)).json()).agent_count).toBe(0);
  expect((await (await request.get(base + '/tickets')).json()).tickets || []).toEqual([]);
  const directories = (await (await request.get(base + '/directories')).json()).directories;
  expect(directories.map((dir: { path: string }) => dir.path)).toEqual([
    join(root, 'album-release')
  ]);
  const write = page.getByRole('button', { name: 'Write a note', exact: true });
  const ask = page.getByRole('button', { name: 'Ask your assistant', exact: true });
  await expect(ask).toBeHidden();
  await expect(write).toBeVisible();
  await page.screenshot({ path: join(evidence, '03a-workspace-actions.png') });
  await write.click();
  const editor = page.locator('#noteEditorModal');
  await editor.locator('#noteNameInput').fill('Track list');
  await editor.locator('#notePreviewContent').click();
  await editor.locator('.note-live-line-input').fill('Track list: Northbound, Side B');
  const notes = async () => (await (await request.get(base + '/notes')).json()).notes;
  await expect
    .poll(async () => {
      const note = (await notes()).find((n: { name: string }) => n.name === 'Track list');
      return note && (await (await request.get(`/api/notes/${note.id}`)).json()).content;
    })
    .toBe('Track list: Northbound, Side B');
  await page.reload();
  await expect(write).toBeVisible();
  // Resources is retired: a note is reopened from Files → Notes (FR-46).
  await expect(page.getByRole('button', { name: 'Resources', exact: true })).toHaveCount(0);
  await page.locator('[data-cmd-view-mode="files"]').click();
  const row = (label: string) =>
    page.locator('.wf-tree [role="treeitem"]', {
      has: page.locator('span', { hasText: new RegExp(`^${label}$`) })
    });
  await row('Notes').first().click();
  await row('Track list').first().click();
  await page.locator('.wf-preview [data-note-edit]').click();
  await expect(editor.locator('#noteContentInput')).toHaveValue('Track list: Northbound, Side B');
  await editor
    .locator('.modal-content')
    .screenshot({ path: join(evidence, '03-notes-reloaded.png') });
  expect((await (await request.get(base)).json()).agent_count).toBe(0);
  await page.unroute('**/create-operations/*/confirm');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?create=1');
  await expect(input).toBeFocused();
  await expect(page.locator('html')).toHaveAttribute('data-bs-theme', 'dark');
  await input.fill('Album release');
  await input.press('Enter');
  await expect(dialog.getByRole('status')).toContainText('already in use');
  await expect(input).toBeEditable();
  await expect(input).toHaveValue('Album release');
  await dialog.screenshot({ path: join(evidence, '02-conflict.png') });
  expect((await listWorkspaces(request)).length).toBe(after.length);

  // The Filing offer is a deterministic host action. Configure the Personal
  // Assistant relationship in the same demo; don't mock chat or send model calls.
  if (claude) {
    const configured = await request.post('/api/settings/system-model', {
      data: { provider: 'claude', model: 'claude-sonnet-4-6' }
    });
    expect(configured.ok()).toBe(true);
  }
  const hq = await freshGuidedHQ(request);
  if (claude) expect(await modelAvailable()).toBe(true);
  const installed = await listWorkspaces(request);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/workspaces/${ws.folder_slug}`);
  await ask.click();
  const panel = page.locator('#personalAssistantPanel');
  await panel.locator('#personalAssistantInput').fill('Help me organize incoming files here.');
  await panel.locator('#personalAssistantSend').click();
  const offer = panel.locator('[data-message-role="assistant"]').last();
  await expect(offer.getByRole('button', { name: 'Add Filing', exact: true })).toBeVisible();
  await expect(offer).toContainText('Album release');
  await offer.screenshot({ path: join(evidence, '04-filing-offer.png') });
  await offer.getByRole('button', { name: 'Not now' }).click();
  expect((await listWorkspaces(request)).map(w => w.id).sort()).toEqual(
    installed.map(w => w.id).sort()
  );

  const documents = join(sandbox, 'home', 'Documents');
  await mkdir(documents, { mode: 0o750, recursive: true });
  await page.goto(hq + '?mode=details');
  const card = page.locator('[data-hq-firstvisit]');
  // The Quests panel's folder quest goes straight to Home's Add folder.
  await card.getByRole('button', { name: /Show your assistant a folder/ }).click();
  const folder = page.getByRole('button', { name: 'Add folder', exact: true });
  await expect(folder).toBeFocused();
  await folder.press('Enter');
  await expect(folder).toBeHidden();
  await expect(page.locator('#addFolderModal')).toBeVisible();
  await expect(dialog).toBeHidden();
  const chooser = page.locator('#workspaceBuildFolderChooser');
  const fallback = page.locator('#workspaceFolderModeAnchored:checked');
  await expect(chooser.filter({ visible: true }).or(fallback)).toBeVisible();
  if (await chooser.isVisible()) {
    await expect(chooser.getByRole('button', { name: 'Documents', exact: true })).toBeVisible();
  } else {
    await expect(setup.locator('#workspaceAnchorPath')).toHaveValue(documents);
  }
  await page
    .locator('#addFolderModal')
    .screenshot({ path: join(evidence, '05-documents-setup.png') });
  expect((await listWorkspaces(request)).length).toBe(installed.length);
});
