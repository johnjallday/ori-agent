import { test, expect, type Page } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';

// Drive the actual page against controlled response order and refusal cases.
// Never forward a vault mutation to the server.
function gate() {
  let release: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  return { wait, release: () => release() };
}

const vault = { id: 'v', name: 'Archive', password_protected: true };
const status = { vault_id: 'v', available: true, locked: false, record_count: 1 };
const note = {
  vault_id: 'v',
  type: 'personal_note',
  id: 'existing',
  label: 'Existing',
  folder_path: 'A/B',
  payload: { note: 'fiction' }
};

async function fixture(page: Page) {
  await installLocalCdn(page);
  const writes: string[] = [];
  await page.route('**/api/onboarding/status', route =>
    route.fulfill({ json: { needs_onboarding: false, completed: true } })
  );
  await page.route('**/api/personal-hq/status', route =>
    route.fulfill({ json: { status: { valid: true, workspace_id: 'fictional' } } })
  );
  const responses = new Map<string, unknown>([
    ['vaults', { vaults: [vault] }],
    ['status', status],
    ['private-index', { items: [] }],
    ['folders', { folders: [{ path: 'A' }, { path: 'A/B' }] }],
    ['records', { records: [note] }],
    ['records/existing', note],
    ['grants', { grants: [] }],
    ['email-accounts', { accounts: [] }],
    ['email-oauth/providers', { providers: [] }]
  ]);
  await page.route('**/api/vault/**', route => {
    const req = route.request();
    const key = new URL(req.url()).pathname.slice('/api/vault/'.length);
    if (req.method() !== 'GET' && key !== 'private-index') {
      writes.push(`${req.method()} ${key}`);
      if (key === 'records') return route.fulfill({ json: { record: { id: 'added' } } });
      if (key === 'records/added/attachments') return route.fulfill({ json: {} });
      if (key === 'vaults') return route.fulfill({ json: { vault } });
      return route.abort();
    }
    if (!responses.has(key))
      return route.fulfill({ status: 503, json: { error: 'Not available' } });
    return route.fulfill({ json: responses.get(key) });
  });
  return { writes, responses };
}

test('a late selection and panel refresh cannot retarget a new note or lose its file', async ({
  page
}) => {
  const { writes } = await fixture(page);
  const records = gate(),
    selection = gate(),
    email = gate(),
    save = gate();
  await page.route('**/api/vault/email-accounts?*', async route => {
    await email.wait;
    await route.fallback();
  });
  await page.route('**/api/vault/records?*', async route => {
    await records.wait;
    await route.fallback();
  });
  await page.route('**/api/vault/records/existing?*', async route => {
    await selection.wait;
    await route.fallback();
  });
  await page.route('**/api/vault/records', async route => {
    await save.wait;
    await route.fallback();
  });
  const folders = page.waitForResponse('**/api/vault/folders?*');
  await page.goto('/vaults#vault=v');
  await folders;
  await expect(page.locator('#vaultPageFolderTree')).toContainText('Checking folders');
  await expect(page.locator('[data-action=delete-folder]')).toHaveCount(0);
  records.release();
  const load = page.waitForRequest('**/api/vault/records/existing?*');
  await page.locator('#vaultPageExplorerPreview [data-action=select-record]').click();
  await page.getByRole('button', { name: 'Reveal', exact: true }).click();
  await load;
  await page.locator('#vaultExplorerAddBtn').click();
  await page.locator('#vaultEntryLabel').fill('New');
  const loaded = page.waitForResponse('**/api/vault/records/existing?*');
  selection.release();
  await loaded;
  const panel = page.waitForResponse('**/api/vault/email-accounts?*');
  email.release();
  await panel;
  await page.locator('#vaultEntryContent').fill('separate');
  await page
    .locator('#vaultEntryAttachmentsInput')
    .setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('fiction') });
  await expect(page.locator('#vaultEntryAttachmentsList')).toContainText('note.txt');
  await expect(page.locator('#vaultEntryLabel')).toHaveValue('New');
  const saving = page.waitForRequest('**/api/vault/records');
  await page.getByRole('button', { name: 'Save Entry', exact: true }).click();
  await saving;
  await page.keyboard.press('Escape');
  await expect(page.locator('#vaultEntryOverlay')).toBeVisible();
  save.release();
  await expect.poll(() => writes).toEqual(['POST records', 'POST records/added/attachments']);
  await expect(page.locator('#vaultEntryOverlay')).toBeHidden();
});

test('an updated note cannot reveal the previous value while its new copy loads', async ({
  page
}) => {
  await fixture(page);
  await page.goto('/vaults#vault=v');
  const preview = page.locator('#vaultPageExplorerPreview');
  const reveal = preview.getByRole('button', { name: 'Reveal' });
  await preview.locator('[data-action=select-record]').click();
  await reveal.click();
  await preview.getByRole('button', { name: 'Edit Item' }).click();
  await page.locator('#vaultEntryContent').fill('new value');
  const reload = gate();
  const updated = { ...note, payload: { note: 'new value' } };
  await page.route('**/api/vault/records/existing?*', async route => {
    if (route.request().method() === 'PATCH') return route.fulfill({ json: { record: updated } });
    await reload.wait;
    return route.fulfill({ json: updated });
  });
  const reading = page.waitForRequest(
    req => req.url().includes('/api/vault/records/existing?') && req.method() === 'GET'
  );
  await page.getByRole('button', { name: 'Update Entry' }).click();
  await reveal.click();
  await reading;
  await expect(preview).toContainText('Opening');
  await expect(preview).not.toContainText('fiction');
  reload.release();
  await expect(preview).toContainText('new value');
});

test('unknown destination or catalog is not empty; panel failure keeps Lock and recovery', async ({
  page
}) => {
  const { responses } = await fixture(page);
  await page.route('**/api/personal-hq/status', route => route.abort());
  await page.goto('/vaults');
  await expect(page.locator('#vaultUnavailable')).toBeVisible();
  await expect(page.locator('#vaultPageEmptySetup')).toBeHidden();
  await expect(page.locator('body')).not.toContainText('Existing');
  responses.delete('vaults');
  await page.reload();
  await expect(page.locator('#vaultUnavailable')).toBeVisible();
  await expect(page.locator('#vaultPageEmptySetup')).toBeHidden();
  responses.set('vaults', { vaults: [vault] });
  responses.delete('folders');
  responses.delete('email-accounts');
  await page.goto('/vaults#vault=v');
  await expect(page.locator('#vaultPageRecordsSummary')).toContainText('unavailable');
  await expect(page.locator('#vaultPageLock')).toBeVisible();
  await page.getByRole('tab', { name: 'Backup & recovery' }).click();
  await expect(page.locator('#vaultOpenExportDialogBtn')).toBeEnabled();
});

test('automatic storage warns before forgetting its generated password', async ({ page }) => {
  const { responses, writes } = await fixture(page);
  responses.set('vaults', { vaults: [{ ...vault, auto_unlock: true }] });
  await page.goto('/vaults#vault=v&tab=settings');
  const warnings: string[] = [];
  page.on('dialog', async dialog => {
    warnings.push(dialog.message());
    await dialog.dismiss();
  });
  await page.locator('.pv-setting summary').filter({ hasText: 'Current vault' }).click();
  await page.locator('#vaultDeleteVaultBtn').click();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatch(/Keychain.*keep the folder.*cannot reopen.*cannot be exported/);
  expect(writes).toEqual([]);
});

for (const operation of ['remove', 'relink']) {
  test(`a simulated ${operation} clears another tab without touching storage`, async ({ page }) => {
    const reader = await fixture(page);
    await page.goto('/vaults#vault=v');
    await page.locator('#vaultPageExplorerPreview [data-action=select-record]').click();
    await page.getByRole('button', { name: 'Reveal', exact: true }).click();
    const preview = page.locator('#vaultPageExplorerPreview');
    await expect(preview).toContainText('fiction');
    const other = await page.context().newPage();
    const { responses } = await fixture(other);
    const relink = operation === 'relink';
    if (relink) {
      responses.set('vaults', { vaults: [{ ...vault, file_missing: true }] });
      responses.set('status', { ...status, available: false, locked: true, file_missing: true });
    }
    await other.route('**/api/folder-picker/select-path', route =>
      route.fulfill({ json: { success: true, selected: true, path: 'fictional' } })
    );
    await other.route(`**/api/vault/vaults/v${relink ? '/relink' : ''}`, route => {
      reader.responses.set('status', { ...status, locked: true });
      return route.fulfill({ json: { vault } });
    });
    await other.goto('/vaults#vault=v&tab=settings');
    if (relink) {
      await other.getByText('More actions', { exact: true }).click();
      await other.locator('#vaultRelinkVaultBtn').click();
    } else {
      other.on('dialog', dialog =>
        dialog.message().startsWith('Remove vault') ? dialog.accept() : dialog.dismiss()
      );
      await other.locator('.pv-setting summary').filter({ hasText: 'Current vault' }).click();
      await other.locator('#vaultDeleteVaultBtn').click();
    }
    await expect(page.locator('#vaultPageState')).toHaveText('Locked');
    await expect(preview).not.toContainText('fiction');
  });
}

test('unsupported saved item types cannot be accidentally changed to a wildcard', async ({
  page
}) => {
  const { responses, writes } = await fixture(page);
  const key = { ...note, type: 'api_key' };
  responses.set('records', { records: [key] });
  responses.set('records/existing', key);
  await page.goto('/vaults#vault=v');
  await page.locator('#vaultPageExplorerPreview [data-action=select-record]').click();
  await page.getByRole('button', { name: 'Reveal', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Item', exact: true }).click();
  await expect(page.locator('#vaultAlerts')).toContainText('cannot be edited');
  await expect(page.locator('#vaultEntryOverlay')).toBeHidden();
  expect(writes).toEqual([]);
});

test('interrupted setup resumes the newly created vault instead of creating twice', async ({
  page
}) => {
  const { responses, writes } = await fixture(page);
  responses.set('vaults', { vaults: [] });
  responses.delete('status');
  await page.goto('/settings#privacy-controls');
  await page.getByRole('button', { name: 'Set up Personal Vault' }).click();
  await page.locator('#pv-form input[type=password]').first().fill('fictional');
  await page.locator('#pv-form input[type=password]').last().fill('fictional');
  await page.getByRole('button', { name: 'Confirm and create' }).click();
  await expect(page.locator('dialog[open] .pv-error')).not.toBeEmpty();
  await expect(page.getByLabel('Vault name', { exact: true })).toBeHidden();
  responses.set('status', status);
  responses.set('vaults', { vaults: [vault] });
  await page.locator('dialog[open]').getByText('Refresh', { exact: true }).click();
  await page.getByRole('button', { name: 'Confirm and use this Vault' }).click();
  await expect(page.locator('#privacyOverview')).toContainText('Default for this HQ');
  expect(writes).toEqual(['POST vaults']);
});
