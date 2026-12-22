import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';

// Set PLAYWRIGHT_BASE_URL and ORI_UI_SANDBOX from a fresh wt demo. No model or keychain needed.
test.skip(process.env.ORI_VAULT_JOURNEY !== '1', 'Disposable personal vault profile only');

test('personal storage, private workspace, saved item and cross-tab lock', async ({
  page,
  request
}) => {
  test.setTimeout(75000);
  page.setDefaultTimeout(8000);
  const evidence = async (name: string) => {
    if (process.env.ORI_VAULT_EVIDENCE === '1')
      await page.screenshot({
        animations: 'disabled',
        path: `tasks/evidence-personal-vault-redesign/${name}.png`
      });
  };
  const get = async (path: string) => (await request.get('/api/' + path)).json();
  const post = async (path: string, data = {}) => {
    const response = await request.post('/api/' + path, { data });
    expect(response.ok(), path).toBeTruthy();
  };
  const assistant = async () => (await get('personal-assistant')).personal_assistant;
  const url = new URL(process.env.PLAYWRIGHT_BASE_URL || '');
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(url.hostname);
  const sandbox = realpathSync(process.env.ORI_UI_SANDBOX || '');
  expect(readFileSync(join(sandbox, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  expect(await get('settings/workspace-root')).toMatchObject({
    confirmed: false,
    default_workspace_root: join(sandbox, 'Ori Workspaces')
  });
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
  await page.setViewportSize({ width: 1366, height: 900 });
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const box = page.locator('dialog[open]');
  await page.goto('/settings#vault-directory');
  await page.locator('#settingsSearch').fill('privacy');
  await page.locator('.settings-nav-item[data-private-controls]').click();
  const overview = page.locator('#privacyOverview');
  await expect(overview).toContainText('Email Vault');
  await expect(overview.getByText('Outside the vault')).toBeVisible();
  await expect(page.locator('.settings-layout')).toBeHidden();
  await evidence('privacy-first');
  await overview.getByText('Email Vault').click();
  await expect(box).toContainText('opens automatically');
  await page.keyboard.press('Escape');
  await page.goBack();
  await expect(overview).toBeHidden();
  await expect(page.locator('#settingsSearch')).toHaveValue('privacy');
  await page.goForward();
  await press('Set up Personal Vault');
  await expect(box.getByRole('button', { name: 'Confirm and create' })).toBeEnabled();
  await evidence('setup');
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  await press('Set up Personal Vault');
  const password = randomUUID();
  await page.locator('#pv-form input[type=password]').first().fill(password);
  await page.locator('#pv-form input[type=password]').last().fill(password);
  await press('Confirm and create');
  await expect(overview.getByText('Open vault')).toBeVisible();
  await expect(overview.locator('.pv-hero img')).toHaveAttribute(
    'src',
    '/icons/personal-vault-open.svg'
  );
  await evidence('privacy-open');
  await overview.getByText('Open vault').click();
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
  await expect(page.locator('#vaultPagePrivate img')).toBeVisible();
  await evidence('workspace-only');
  await page.locator('#vaultPagePrivate a').filter({ hasText: 'Open workspace' }).click();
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
  await expect(page.locator('#vaultPageFolderTree')).toBeHidden();
  const folders = page.locator('#vaultFolderFilter');
  await folders.selectOption({ label: 'Notes/Receipts' });
  await expect(preview).toContainText('Library card');
  await folders.selectOption({ label: 'All folders' });
  await press('Close item');
  await expect(preview.locator('.pv-item-detail')).toHaveCount(0);
  await expect(page.locator('#vaultAlerts')).toBeEmpty({ timeout: 6500 });
  await evidence('contents-private');
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await search.fill('NoMatch');
  await expect(page.locator('#vaultPagePrivate .pv-place')).toBeHidden();
  await expect(preview).not.toContainText('Library card');
  await search.fill('My HQ');
  await expect(page.locator('#vaultPagePrivate .pv-place')).toBeVisible();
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
  await press('Give access');
  await page.locator('#vaultGrantWorkspaceId').selectOption({ index: 1 });
  await page.locator('#vaultGrantActorId').selectOption({ index: 1 });
  await press('Review permission');
  await expect(box).toContainText('Mira');
  await expect(box).toContainText('My HQ');
  await expect(box).toContainText('vault.personal.read');
  await evidence('review-access');
  await box.getByText('Cancel').click();
  expect(await grants()).toEqual(before);

  // Verify the exact stored write capability; the Go store test exercises
  // effective access. The plugin itself is not installed or invoked.
  await page.locator('#vaultGrantActorType').selectOption('plugin');
  await page.locator('#vaultGrantPlugin').fill('fictional-plugin');
  await page.locator('#vaultGrantCapability').selectOption('vault.email.write_saved');
  await press('Review permission');
  await expect(box).toContainText('delete matching items and attachments');
  await expect(box).toContainText('return its contents');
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
  await press('Give access');
  await expect(page.locator('#vaultAlerts')).toBeEmpty({ timeout: 6500 });
  await evidence('access');
  await list.getByRole('button', { name: /Revoke.*fictional-plugin/ }).click();
  await press('Revoke permission');
  await expect(list).not.toContainText('fictional-plugin');
  expect(await grants()).toEqual(before);

  await page.getByRole('tab', { name: 'Backup & recovery' }).click();
  await expect(page.locator('#backup-pane')).toHaveCSS('opacity', '1');
  await evidence('recovery');
  await press('Export encrypted backup');
  const exportPassword = randomUUID();
  await page.locator('#vaultExportVaultPassword').fill(password);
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
  await expect(page.locator('#vaultFolderFilter option')).toHaveCount(0);
  await expect(page.locator('#vaultUnlockOverlay')).toBeVisible();
  await evidence('unlock');
  await page.setViewportSize({ width: 390, height: 844 });
  const passwordInput = page.locator('#vaultUnlockPassword');
  await passwordInput.fill('wrong');
  await passwordInput.press('Enter');
  await expect(passwordInput).toHaveValue('');
  await expect(page.locator('#vaultTabContent')).toBeHidden();
  await expect(page.locator('#vaultUnlockFeedback')).not.toBeEmpty();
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
  await page.locator('#darkModeToggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-bs-theme', 'dark');
  const contents = page.getByRole('tab', { name: 'Contents' });
  await contents.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Access', exact: true })).toBeFocused();
  await expect(page.locator('#vaultGiveAccess')).toBeVisible();
  await expect(page.locator('#grants-pane')).toHaveCSS('opacity', '1');
  await evidence('access-narrow-dark');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#backup-pane')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#settings-pane')).toBeVisible();
  await expect(page.locator('#settings-pane')).toHaveCSS('opacity', '1');
  await evidence('settings-narrow-dark');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1366, height: 900 });
  await evidence('settings-dark');
  await post('vault/vaults', { name: 'Archive', vault_password: password });
  const archive = (await vaults()).find((v: { name: string }) => v.name === 'Archive');
  await post(`vault/lock?vault_id=${archive.id}`);
  await page.goto('/settings#privacy-controls');
  await overview.locator('select').selectOption(archive.id);
  await expect(overview).toContainText('Locked');
  await evidence('multiple-dark');
  await expect(overview.getByText('Unlock to review')).toBeVisible();
  await expect(overview.locator('.pv-hero img')).toHaveAttribute(
    'src',
    '/icons/personal-vault.svg'
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await evidence('privacy-narrow');
  await page.setViewportSize({ width: 1366, height: 900 });
  await overview.getByText('Access & permissions').click();
  await expect(page.locator('#vaultTab')).toBeHidden();
  await expect(passwordInput).toBeVisible();
  await evidence('unlock-dark');
  await passwordInput.fill(password);
  await passwordInput.press('Enter');
  await expect(page.locator('#vaultAccessName')).toHaveText('Archive');
  await expect(page.locator('#grants-pane')).toBeVisible();
  await expect(page.locator('#grants-pane')).toHaveCSS('opacity', '1');
  await evidence('access-wide-dark');
  await page.goto('/vaults');
  await expect(page.locator('#vaultPageTitle')).toHaveText('Personal');
  await expect(preview).toContainText('Library card');
  await page.goto('/vaults#vault=missing');
  await expect(page.locator('#vaultUnavailable')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Library card');
  await evidence('missing-dark');
});
