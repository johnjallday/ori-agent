import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { installLocalCdn } from './helpers/offline-cdn';

// Run only against a fresh, isolated wt demo. No models or OS keychain needed.
test.skip(process.env.ORI_VAULT_JOURNEY !== '1', 'Disposable personal vault profile only');

test('personal storage, private workspace, saved item and cross-tab lock', async ({
  page,
  request
}) => {
  test.setTimeout(75000);
  page.setDefaultTimeout(8000);
  const evidence = async (name: string) => {
    if (process.env.ORI_VAULT_EVIDENCE === '1')
      await page.screenshot({ path: `tasks/evidence-personal-vault-redesign/${name}.png` });
  };
  const get = async (path: string) => (await request.get('/api/' + path)).json();
  const post = async (path: string, data = {}) => {
    const response = await request.post('/api/' + path, { data });
    expect(response.ok(), path).toBeTruthy();
  };
  const assistant = async () => (await get('personal-assistant')).personal_assistant;
  expect((await assistant()).state).toBe('needs_hire');
  expect((await get('vault/vaults')).vaults).toHaveLength(0);
  await post('onboarding/skip');
  await post('settings/workspace-root', { workspace_root: '' });
  await post('personal-assistant/hire', {
    request_id: randomUUID(),
    if_version: (await assistant()).state_version || 0,
    display_name: 'Mira',
    mandate: 'Help me plan.',
    focus_areas: ['plan_my_day']
  });
  await post('personal-assistant/hq', {
    request_id: randomUUID(),
    if_version: (await assistant()).state_version,
    name: 'My HQ'
  });
  await installLocalCdn(page);
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const box = page.locator('dialog[open]');
  await page.goto('/settings#vault-directory');
  await page.locator('#settingsSearch').fill('privacy');
  await page.locator('.settings-nav-item[data-private-controls]').click();
  await expect(box).toContainText('Email Vault');
  await page.goBack();
  await expect(box).toHaveCount(0);
  await page.goForward();
  await press('Set up Personal Vault');
  await page.keyboard.press('Escape');
  await press('Set up Personal Vault');
  const password = randomUUID();
  await page.locator('#pv-form input[type=password]').first().fill(password);
  await page.locator('#pv-form input[type=password]').last().fill(password);
  await press('Confirm and create');
  await box.getByText('Open vault').click();
  await page.getByText('Start in personal HQ').click();
  await press('Open private app');
  await press('Propose locally');
  await press('Apply this version');
  await press('Add record');
  await page.getByLabel('Account *').fill('Fictional Pine');
  await page.getByLabel('Period *').fill('2026-03');
  await press('Save record');
  await expect(page.locator('body')).toContainText('Fictional Pine');
  await page.goto('/vaults');
  const preview = page.locator('#vaultPageExplorerPreview');
  await expect(preview).toContainText('No saved items yet');
  await expect(page.locator('#vaultPagePrivate')).toContainText('My HQ');
  await evidence('workspace-only');
  await page.locator('#vaultPagePrivate a').filter({ hasText: 'Workspace' }).click();
  await press('Open private app');
  await expect(page.locator('body')).toContainText('Fictional Pine');
  await page.goto('/vaults');
  await press('Add Item');
  await page.locator('#vaultEntryLabel').fill('Library card');
  const content = page.locator('#vaultEntryContent');
  await content.fill('Silver maple');
  await page.locator('#vaultEntryFolderPath').fill('Notes/Receipts');
  await page
    .locator('#vaultEntryAttachmentsInput')
    .setInputFiles({ name: 'fiction.txt', mimeType: 'text/plain', buffer: Buffer.from('fiction') });
  await expect(page.locator('#vaultEntryAttachmentsList')).toContainText('fiction.txt');
  await press('Save Entry');
  await expect(preview).toContainText('Library card');
  const search = page.locator('#vaultPageSearchInput');
  await search.fill('NoMatch');
  await expect(preview).not.toContainText('Library card');
  await search.fill('library');
  await preview.locator('[data-action=select-record]').click();
  await expect(preview).not.toContainText('Silver maple');
  await expect(preview).not.toContainText('fiction.txt');
  await press('Reveal');
  await expect(preview).toContainText('Silver maple');
  await expect(preview).toContainText('fiction.txt');
  await press('Edit Item');
  await expect(content).toHaveValue('Silver maple');
  await content.fill('New maple');
  await press('Update Entry');
  await expect(page.locator('#vaultEntryOverlay')).toBeHidden();
  await expect(content).toHaveValue('');
  await press('Reveal');
  await expect(preview).toContainText('New maple');
  await expect(preview).toContainText('fiction.txt');
  await evidence('edited-item');

  const vaults = async () => (await get('vault/vaults')).vaults;
  const [personal] = await vaults();
  const grants = async () => (await get(`vault/grants?vault_id=${personal.id}`)).grants;
  const before = await grants();
  await page.getByRole('tab', { name: 'Access', exact: true }).click();
  await page.locator('#vaultGrantWorkspaceId').selectOption({ index: 1 });
  await page.locator('#vaultGrantActorId').selectOption({ index: 1 });
  await press('Review permission');
  await expect(box).toContainText('Mira');
  await expect(box).toContainText('My HQ');
  await expect(box).toContainText('vault.personal.read');
  await evidence('review-access');
  await box.getByText('Cancel').click();
  expect(await grants()).toEqual(before);

  // Exercise a distinct write-only plugin grant, then revoke it without
  // changing the existing set. The plugin itself is not installed or invoked.
  await page.locator('#vaultGrantActorType').selectOption('plugin');
  await page.locator('#vaultGrantPlugin').fill('fictional-plugin');
  await page.locator('#vaultGrantCapability').selectOption('vault.email.write_saved');
  await press('Review permission');
  await press('Grant access');
  const list = page.locator('#vaultGrantsList');
  await expect(list).toContainText('fictional-plugin');
  expect(await grants()).toContainEqual(
    expect.objectContaining({
      actor_type: 'plugin',
      actor_id: 'fictional-plugin',
      capability: 'vault.email.write_saved',
      record_type: 'email_snippet',
      vault_id: personal.id
    })
  );
  await list.getByRole('button', { name: /Revoke.*fictional-plugin/ }).click();
  await press('Revoke permission');
  await expect(list).not.toContainText('fictional-plugin');
  expect(await grants()).toEqual(before);

  await page.getByRole('tab', { name: 'Backup & recovery' }).click();
  await press('Export encrypted backup');
  const exportPassword = randomUUID();
  await page.locator('#vaultExportPassword').fill(exportPassword);
  await page.locator('#vaultExportConfirm').check();
  const download = page.waitForEvent('download');
  await press('Export Vault');
  const bundle = await download;
  const afterExport = await vaults();
  const imports: string[] = [];
  page.on('request', req => {
    if (req.url().includes('/api/vault/import')) imports.push(new URL(req.url()).search);
  });
  await press('Restore from backup');
  await page.locator('#vaultImportFile').setInputFiles(await bundle.path());
  await page.locator('#vaultImportPassword').fill(exportPassword);
  await page.locator('#vaultImportVaultName').fill('Fictional restoration');
  await press('Preview restore');
  await expect(box).toContainText('1 private collection');
  await expect(box).toContainText('1 entry');
  await evidence('restore-preview');
  await box.getByText('Cancel').click();
  await page.locator('#vaultImportCancelBtn').click();
  expect(imports).toEqual(['?preview=true']);
  expect(await vaults()).toEqual(afterExport);
  await page.getByRole('tab', { name: 'Contents' }).click();
  await press('Reveal');
  await expect(preview).toContainText('New maple');

  const other = await page.context().newPage();
  await installLocalCdn(other);
  await other.goto('/settings#privacy-controls');
  await other.getByRole('button', { name: 'Lock Vault', exact: true }).click();
  await expect(page.locator('#vaultPageState')).toHaveText('Locked');
  await expect(page.locator('body')).not.toContainText('New maple');
  await expect(page.locator('body')).not.toContainText('Library card');
  await expect(search).toHaveValue('');
  await page.setViewportSize({ width: 390, height: 844 });
  const passwordInput = page.locator('#vaultUnlockPassword');
  await passwordInput.fill('wrong');
  await passwordInput.press('Enter');
  await expect(passwordInput).toHaveValue('');
  await expect(page.locator('#vaultTabContent')).toBeHidden();
  await evidence('failed-unlock');
  await page.goBack();
  await expect(page.locator('body')).not.toContainText('Fictional Pine');
  await page.goForward();
  await expect(page.locator('#vaultPageState')).toHaveText('Locked');
  await expect(page.locator('body')).not.toContainText('New maple');
  await passwordInput.fill(password);
  await passwordInput.press('Enter');
  await expect(preview).toContainText('Library card');
  await expect(preview).not.toContainText('New maple');
  await evidence('returning-narrow');
});
