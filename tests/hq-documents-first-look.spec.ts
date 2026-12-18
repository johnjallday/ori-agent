import { expect, test, type Locator } from '@playwright/test';
import { mkdir, readFile, readdir, realpath, rename, utimes, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { confirmReviewedCreation } from './helpers/confirm-reviewed-creation';
import { choiceInventory } from './helpers/workspace-choice-state';

// A split profile is essential: never authorize Documents under protected app data.
test('the manager offers a first look on Open; dismissal and return do not start work', async ({
  page,
  request
}, info) => {
  const liveModel = process.env.ORI_DOCUMENT_REVIEW_LIVE_MODEL;
  const legacy = process.env.ORI_GUIDED_LOOK_LEGACY === '1';
  const empty = process.env.ORI_GUIDED_LOOK_EMPTY === '1';
  expect(empty && Boolean(liveModel)).toBe(false);
  test.setTimeout(liveModel ? 240_000 : 120_000);
  const sandbox = process.env.ORI_HQ_FIRST_VISIT_SANDBOX;
  test.skip(!sandbox || process.env.ORI_DEMO_SPLIT_PROFILE !== '1', 'requires fresh split sandbox');
  const base = await realpath(sandbox!);
  expect(base).toMatch(/\/ori-(?:demo|e2e)\.[^/]+$/);
  const home = join(base, 'home');
  const data = join(base, 'data');
  expect(
    (await (await request.get('/api/settings/workspace-root')).json()).default_workspace_root
  ).toBe(join(home, 'Ori Workspaces'));
  const hq = await freshGuidedHQ(request);
  const root = join(home, 'Documents');
  await mkdir(root, { mode: 0o750 });
  if (!empty)
    await writeFile(join(root, 'estimate.txt'), 'Synthetic estimate for cabinet order PO-4387.', {
      mode: 0o600
    });
  if (!empty) {
    const old = new Date(Date.now() - 3600000);
    await utimes(join(root, 'estimate.txt'), old, old);
  }
  const fixtures = {
    'estimate.txt': 'Synthetic estimate for cabinet order PO-4387.',
    'packing-slip.txt': 'Kitchen remodel at Maple Street. Packing slip for cabinet order PO-4387.',
    'invoice.txt': 'Kitchen remodel at Maple Street. Invoice for cabinet order PO-4387.'
  };
  // The station acceptance starts with four real shelves and thirteen loose
  // files. Eight have unambiguous names; the others need a person's choice.
  const stationFiles: Record<string, string> = { 'estimate.txt': fixtures['estimate.txt'] };
  const stationFolders = ['Orders', 'Photos', 'Trips', 'Work'];
  if (!empty && !liveModel) {
    for (const folder of stationFolders) await mkdir(join(root, folder), { mode: 0o750 });
    const old = new Date(Date.now() - 3600_000);
    for (let i = 1; i <= 12; i++) {
      const name = i <= 8 ? `order-${i}.txt` : `note-${i - 8}.txt`;
      stationFiles[name] = `Synthetic ${name}`;
      await writeFile(join(root, name), stationFiles[name], { mode: 0o600 });
      await utimes(join(root, name), old, old);
    }
  }
  if (liveModel) {
    const configured = await request.post('/api/settings/system-model', {
      data: { provider: 'claude', model: liveModel }
    });
    expect(configured.ok()).toBe(true);
    fixtures['estimate.txt'] =
      'Kitchen remodel at Maple Street. Estimate for cabinet order PO-4387.';
    for (const [name, body] of Object.entries(fixtures)) {
      const file = join(root, name);
      await writeFile(file, body, { mode: 0o600 });
      const old = new Date(Date.now() - 3600_000);
      await utimes(file, old, old);
    }
    await mkdir(join(root, 'Project receipts'), { mode: 0o750 });
  }
  const before = await choiceInventory(request, data);
  const starts: string[] = [];
  const discoveries: string[] = [];
  const effects: string[] = [];
  page.on('request', r => {
    if (r.method() === 'GET') return;
    const path = new URL(r.url()).pathname;
    if (path.endsWith('/folder-manager-look')) starts.push(path);
    if (path.endsWith('/documents-projects')) discoveries.push(r.postDataJSON().action);
    if (
      /organization-reviews|organization-file|\/file-search\/(sources|scan)|\/api\/chat$/.test(path)
    )
      effects.push(path);
  });
  await installLocalCdn(page);
  // Exercise the manual Documents Manager fallback, independent of the model
  // configured for the manager's first look.
  await page.route('**/build-sessions/availability', route =>
    route.fulfill({ json: { available: false } })
  );
  await page.goto(hq + '?mode=details');
  await expect(page.locator('[data-cmd-documents-manager]')).toHaveCount(0);
  await expect(page.locator('#workspaceDocumentsLook')).toBeHidden();
  const suggestion = page.locator('[data-hq-firstvisit]');
  // The Quests panel's folder quest goes straight to Home's Add folder.
  await suggestion.getByRole('button', { name: /Show your assistant a folder/ }).click();
  await expect(page.locator('#cockpitCreateWorkspaceBtn')).toBeFocused();
  await page.locator('#cockpitCreateWorkspaceBtn').press('Enter');
  await expect(page.locator('#workspaceAnchorPath')).toHaveValue(root);
  await page.locator('#wizardNextBtn').click();
  await expect(page.locator('#workspaceRoleRoster img[src*="/research-archivist/"]')).toBeVisible();
  await page.locator('#wizardNextBtn').click();
  const review = page.locator('#workspaceCreationReviewPanel');
  await expect(review).toContainText('Opening the workspace does not start it');
  const confirmation = page.waitForResponse(
    r => r.request().method() === 'POST' && /create-operations\/[^/]+\/confirm$/.test(r.url())
  );
  await confirmReviewedCreation(page);
  const folder = (await (await confirmation).json()).folder;
  const id = String(folder.id);
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  const verifyBytes = async () => {
    if (empty) {
      expect(await readdir(root)).toEqual([]);
      return;
    }
    for (const [name, body] of Object.entries(liveModel ? fixtures : stationFiles))
      expect(await readFile(join(root, name), 'utf8')).toBe(body);
  };
  await verifyBytes();
  if (legacy) {
    // Only this proven disposable install: restore the missing historical
    // witness, not its saved avatar, folder, grants or team.
    execFileSync('sqlite3', [
      join(data, 'sessions.db'),
      `UPDATE workspace_creation_operations SET documents_witness=NULL WHERE workspace_id='${id}' AND state='complete'`
    ]);
  }
  await page.locator('#toastContainer').getByRole('button', { name: 'Open workspace' }).click();
  const card = page.locator('#workspaceDocumentsLook');
  const manager = page.locator('[data-cmd-documents-manager]');
  const invitation = page.getByRole('button', {
    name: /Documents Manager: Want me to look around Documents/
  });
  await expect(page.locator('body')).toHaveAttribute('data-workspace-view-mode', 'map');
  await invitation.press('Enter');
  if (legacy) {
    await expect(card.getByRole('heading')).toHaveText('Verify the Documents folder');
    await card.getByRole('button', { name: 'Verify Documents folder' }).click();
    await expect(invitation).toBeVisible();
    expect(starts).toEqual([]);
    await invitation.press('Enter');
  }
  await expect(
    card.getByRole('heading', { name: 'Want me to look around Documents?' })
  ).toBeVisible();
  await expect(card).toContainText('not document contents');
  await expect(card).toContainText('Documents Manager');
  await expect(card.locator('img[src*="/research-archivist/"]')).toBeVisible();
  await expect(page.locator('#personalAssistantPanel')).toBeHidden();
  await card.screenshot({ path: info.outputPath('first-open.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  const theme = process.env.ORI_STATION_THEME === 'light' ? 'light' : 'dark';
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme });
  await page.evaluate(value => {
    localStorage.setItem('ori-theme', value);
    document.documentElement.setAttribute('data-bs-theme', value);
  }, theme);
  await card.screenshot({ path: info.outputPath('narrow-invite.png') });
  await card.getByRole('button', { name: 'Not now' }).press('Enter');
  await expect(manager).toBeFocused();
  await page.reload();
  await expect(manager).toBeVisible();
  await expect(invitation).toBeHidden();
  await expect(card).toBeHidden();
  await page.screenshot({ path: info.outputPath('declined-return.png') });
  await manager.press('Enter');
  await card.getByRole('button', { name: 'Documents first look…' }).press('Enter');
  const action = card.getByRole('button', { name: 'Start first look' });
  await expect(action).toBeFocused();
  expect(starts).toEqual([]);
  expect(effects).toEqual([]);
  await verifyBytes();
  await action.press('Enter');
  const ready = page.getByRole('button', {
    name: /Documents Manager: Your first look is ready · Review/
  });
  const report = card.getByRole('button', { name: 'First-look report' });
  await expect(ready).toBeVisible({ timeout: 60000 });
  expect(starts).toHaveLength(1);
  await page.reload();
  await expect(ready).toBeVisible();
  await expect(page.locator('#workspaceNextActionRegion')).toHaveCount(0);
  await ready.evaluate(el => el.closest('.ws-cmd-opmap')?.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: info.outputPath('narrow-ready.png') });
  const records = async () =>
    (await (await request.get('/api/personal-assistant/folder-agent')).json()).folder_agents.filter(
      (r: { workspace_id: string }) => r.workspace_id === id
    );
  const observed = await records();
  expect(observed).toHaveLength(1);
  const ticket = observed[0].ticket_id;
  expect(ticket).toBeTruthy();
  await ready.press('Enter');
  const savedReport = page.locator('.folder-agent-card--report:visible');
  await expect(savedReport).toHaveAttribute('data-look-ticket', ticket);
  await expect(ready).toBeHidden();
  const closeChat = page.getByRole('button', { name: 'Close personal assistant' });
  if (await closeChat.isVisible()) await closeChat.click();
  const returnURL = page.url();
  await page.goto('/');
  await page.goto(returnURL);
  await expect(manager).toBeVisible();
  await expect(ready).toBeHidden();
  await expect(card).toBeHidden();
  await page.screenshot({ path: info.outputPath('narrow-return.png') });
  await page.setViewportSize({ width: 390, height: 560 });
  await expect(page.locator('.ws-cmd-map-agent.is-command-node')).not.toBeInViewport();
  await manager.press('Enter');
  await expect(report).toBeFocused();
  expect(discoveries).toEqual([]);
  const marker = page.locator('.ws-cmd-map-agent.is-command-node');
  const position = await marker.boundingBox();
  await card.getByRole('button', { name: 'Find projects…' }).press('Enter');
  await expect(card.getByLabel('Choose a folder in Documents')).toBeFocused();
  await expect(card).toContainText('No file contents are read or sent to a model.');
  await card.screenshot({ path: info.outputPath('folder-picker.png') });
  await page.keyboard.press('Escape');
  await expect(manager).toBeFocused();
  await expect(card).toBeHidden();
  expect(await marker.boundingBox()).toEqual(position);
  expect(discoveries).toEqual(['folders']);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: info.outputPath('desktop-return.png') });
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(card).toBeHidden();
  await manager.press('Enter');
  await expect(report).toBeFocused();
  await card.getByRole('button', { name: 'Close', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Map', exact: true }).click();
  await marker.click();
  await page.locator('[data-map-documents-review]').press('Enter');
  await expect(savedReport).toHaveAttribute('data-look-ticket', ticket);
  expect((await records())[0].state).toBe('reported');
  expect(starts).toHaveLength(1);
});
