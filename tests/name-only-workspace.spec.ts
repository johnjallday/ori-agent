import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { listWorkspaces } from './helpers/operate-ori';

const evidence = join('tasks', 'evidence-name-only-workspace');

test('Map and Files: cancel, create once after a lost reply, and edit a conflicting name', async ({
  page,
  request
}) => {
  test.skip(!process.env.ORI_NAME_WORKSPACE_DEMO, 'Requires a fresh isolated demo');
  await mkdir(evidence, { recursive: true });
  await installLocalCdn(page);
  await request.post('/api/onboarding/skip');
  await request.post('/api/settings/workspace-root', { data: { workspace_root: '' } });
  const before = await listWorkspaces(request);
  const dialog = page.getByRole('dialog', { name: 'New Workspace', exact: true });
  const input = dialog.getByRole('textbox', { name: 'Name' });
  await page.goto('/?view=map');
  await page.locator('#cockpitCreateWorkspaceBtn').click();
  await input.fill('Discard me');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(await listWorkspaces(request)).toEqual(before);
  await page.goto('/?view=tree');
  await page.getByRole('button', { name: 'Create Workspace', exact: true }).click();
  await expect(input).toBeFocused();
  await input.fill('Album release');
  await dialog.screenshot({ path: join(evidence, '01-create.png') });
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
  await dialog.getByRole('button', { name: 'Create', exact: true }).dblclick();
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
    join(process.env.ORI_NAME_WORKSPACE_DEMO!, 'home', 'Ori Workspaces', 'album-release')
  ]);
  const write = page.getByRole('button', { name: 'Write a note', exact: true });
  const ask = page.getByRole('button', { name: 'Ask your assistant', exact: true });
  await expect(ask).toBeHidden();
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
  await page.getByRole('button', { name: 'Resources', exact: true }).click();
  const resources = page.getByRole('dialog', { name: 'Resources' });
  await resources.locator('[data-panel-section="notes"]').click();
  await expect(resources).toContainText('Track list');
  await resources.screenshot({ path: join(evidence, '03-notes-reloaded.png') });
  expect((await (await request.get(base)).json()).agent_count).toBe(0);
  await page.unroute('**/create-operations/*/confirm');
  await page.goto('/?view=map');
  await page.locator('#cockpitCreateWorkspaceBtn').click();
  await input.fill('Album release');
  await input.press('Enter');
  await expect(dialog.getByRole('status')).toContainText('already in use');
  await expect(input).toBeEditable();
  await expect(input).toHaveValue('Album release');
  await dialog.screenshot({ path: join(evidence, '02-conflict.png') });
  expect((await listWorkspaces(request)).length).toBe(after.length);

  // The Filing offer is a deterministic host action. Configure the Personal
  // Assistant relationship in the same demo; don't mock chat or send model calls.
  const pa = (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  const hire = await request.post('/api/personal-assistant/hire', {
    data: {
      request_id: 'name-workspace-hire',
      if_version: pa.state_version || 0,
      display_name: 'Atlas',
      mandate: 'Help me plan.',
      focus_areas: ['plan_my_day']
    }
  });
  expect(hire.ok(), await hire.text()).toBeTruthy();
  const hq = await request.post('/api/personal-assistant/hq', {
    data: {
      request_id: 'name-workspace-hq',
      if_version: (await hire.json()).personal_assistant.state_version,
      name: 'My HQ',
      timezone: 'UTC'
    }
  });
  expect(hq.ok(), await hq.text()).toBeTruthy();
  const installed = await listWorkspaces(request);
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
});
