import { test, expect, type Page } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';

// Both vault views against a faked vault: the server decides who sees contents,
// and these pages must ask, show and forget as it says. No real vault is used.
const code = 'made-up-code-4417';
const password = 'made-up-password';
const row = {
  id: 'one',
  vault_id: 'v',
  type: 'personal_note',
  label: 'Garage door',
  folder_path: '',
  tags: ['home']
};
const other = { ...row, id: 'two', label: 'Bike lock' };

type Vault = { locked: boolean; proof: boolean; automatic: boolean; idled?: boolean };

async function fakeVault(page: Page, vault: Vault) {
  await installLocalCdn(page);
  const requests: { key: string; body: Record<string, unknown> | null }[] = [];
  await page.route('**/api/onboarding/status', route =>
    route.fulfill({ json: { needs_onboarding: false, completed: true, skipped: true } })
  );
  await page.route('**/api/vault/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice('/api/vault/'.length);
    const key = `${request.method()} ${path}`;
    const body = request.postData()?.startsWith('{') ? request.postDataJSON() : null;
    requests.push({ key, body });
    const access = vault.automatic ? 'never' : vault.proof ? 'granted' : 'password';
    const item = {
      id: 'v',
      name: 'Archive',
      password_protected: true,
      auto_unlock: vault.automatic,
      contents_access: access,
      record_count: 2
    };
    const refuse = (status: number, refusal: string, message: string) =>
      route.fulfill({
        status,
        json: {
          code: refusal,
          message,
          details: vault.idled ? { contents_ended: 'idle' } : undefined
        }
      });
    switch (key) {
      case 'GET vaults':
        return route.fulfill({ json: { vaults: [item] } });
      case 'GET status':
        return route.fulfill({
          json: {
            vault_id: 'v',
            available: true,
            locked: vault.locked,
            password_protected: true,
            contents_access: access,
            record_count: 2
          }
        });
      case 'POST private-index':
        return route.fulfill({ json: { items: [] } });
      case 'GET folders':
        return route.fulfill({ json: { folders: [] } });
      case 'GET records':
        return route.fulfill({ json: { records: [row, other] } });
      case 'GET grants':
        return route.fulfill({ json: { grants: [] } });
      case 'GET email-accounts':
        return route.fulfill({ json: { accounts: [] } });
      case 'GET email-oauth/providers':
        return route.fulfill({ json: { providers: [] } });
      case 'POST unlock':
        if (body?.vault_password !== password)
          return route.fulfill({ status: 401, json: { error: 'vault: incorrect vault password' } });
        vault.proof = true;
        vault.locked = false;
        return route.fulfill({ json: { vault_id: 'v', locked: false, contents_access: access } });
      case 'GET records/one':
      case 'GET records/two':
        if (vault.locked)
          return route.fulfill({ status: 423, json: { error: 'vault: vault locked' } });
        if (vault.automatic) return refuse(403, 'vault_contents_withheld', 'Not shown.');
        if (!vault.proof) return refuse(403, 'vault_password_needed', 'Password needed.');
        return route.fulfill({
          json: { ...(path.endsWith('one') ? row : other), payload: { note: code } }
        });
      case 'POST export':
        if (!vault.proof) return refuse(403, 'vault_password_needed', 'Password needed.');
        return route.fulfill({ json: { version: 2, ciphertext: 'made-up' } });
      default:
        return route.fulfill({ status: 503, json: { error: 'Not available' } });
    }
  });
  const reads = () => requests.filter(r => r.key.startsWith('GET records/')).length;
  return { requests, reads };
}

const views = [
  {
    name: 'the Vaults page',
    preview: '#vaultPageExplorerPreview',
    locked: '#vaultUnlockPassword',
    async open(page: Page) {
      await page.goto('/vaults#vault=v');
    }
  },
  {
    name: 'the Vaults window',
    preview: '#vaultModalExplorerPreview',
    locked: '',
    async open(page: Page) {
      await page.goto('/');
      await page.locator('#vaultLauncherButton').click();
    }
  }
];

for (const view of views) {
  test.describe(view.name, () => {
    test('reads contents on Reveal and lets go of them on Hide or another record', async ({
      page
    }) => {
      const { reads } = await fakeVault(page, { locked: false, proof: true, automatic: false });
      await view.open(page);
      const preview = page.locator(view.preview);
      await preview.locator('[data-record-id=one][data-action=select-record]').click();
      await expect(preview).toContainText('home');
      expect(reads()).toBe(0);
      const toggle = preview.locator('[data-action=toggle-payload]');
      await toggle.click();
      await expect(preview).toContainText(code);
      expect(reads()).toBe(1);
      await expect(toggle).toHaveText(/Hide/);
      await toggle.click();
      expect(await page.content()).not.toContain(code);
      await toggle.click();
      await expect(preview).toContainText(code);
      await preview.locator('[data-record-id=two][data-action=select-record]').click();
      await expect(toggle).toHaveText(/Reveal/);
      expect(await page.content()).not.toContain(code);
    });

    test('asks for the password when another browser opened the vault', async ({ page }) => {
      const { requests } = await fakeVault(page, {
        locked: false,
        proof: false,
        automatic: false
      });
      await view.open(page);
      const preview = page.locator(view.preview);
      await preview.locator('[data-record-id=one][data-action=select-record]').click();
      await preview.locator('[data-action=toggle-payload]').click();
      const box = preview.getByLabel(/has not typed this vault’s password/);
      await expect(box).toBeFocused();
      await expect(preview.locator('[data-action=edit-record]')).toHaveCount(0);
      await expect(preview.locator('[data-action=focus-editor]')).toHaveCount(0);
      await box.fill('wrong');
      await box.press('Enter');
      await expect(preview.getByRole('alert')).toHaveText('That is not this vault’s password.');
      await expect(box).toHaveValue('');
      await expect(page.locator('body')).not.toContainText(code);
      await box.fill(password);
      await box.press('Enter');
      await expect(preview).toContainText(code);
      expect(requests.filter(r => r.key === 'POST unlock').map(r => r.body)).toEqual([
        { vault_id: 'v', vault_password: 'wrong' },
        { vault_id: 'v', vault_password: password }
      ]);
    });

    test('asks again, and says why, once the vault was not used for a while', async ({ page }) => {
      const vault: Vault = { locked: false, proof: true, automatic: false };
      await fakeVault(page, vault);
      await view.open(page);
      const preview = page.locator(view.preview);
      await preview.locator('[data-record-id=one][data-action=select-record]').click();
      const toggle = preview.locator('[data-action=toggle-payload]');
      await toggle.click();
      await expect(preview).toContainText(code);
      vault.proof = false;
      vault.idled = true;
      // Coming back to the page is when it hears; the vault stays open.
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(preview).not.toContainText(code);
      await expect(preview).toContainText('Garage door');
      await toggle.click();
      const box = preview.getByLabel(/not been used here for a while/);
      await expect(box).toBeFocused();
      await box.fill(password);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(box).toHaveValue(password);
      await box.press('Enter');
      await expect(preview).toContainText(code);
    });

    test('goes back to the locked view when the vault was locked elsewhere', async ({ page }) => {
      const vault = { locked: false, proof: true, automatic: false };
      await fakeVault(page, vault);
      await view.open(page);
      const preview = page.locator(view.preview);
      await preview.locator('[data-record-id=one][data-action=select-record]').click();
      vault.locked = true;
      vault.proof = false;
      await preview.locator('[data-action=toggle-payload]').click();
      await expect(preview).toContainText('unlock the vault', { ignoreCase: true });
      await expect(page.locator('body')).not.toContainText('Garage door');
      if (view.locked) await expect(page.locator(view.locked)).toBeVisible();
    });

    test('the vault Ori opens by itself says so and offers no Reveal', async ({ page }) => {
      const { reads } = await fakeVault(page, { locked: false, proof: false, automatic: true });
      await view.open(page);
      const preview = page.locator(view.preview);
      await preview.locator('[data-record-id=one][data-action=select-record]').click();
      await expect(preview).toContainText('Ori uses these itself and does not show them.');
      await expect(preview.locator('[data-action=toggle-payload]')).toHaveCount(0);
      await expect(preview.locator('[data-action=edit-record]')).toHaveCount(0);
      await expect(preview.locator('[data-action=focus-editor]')).toHaveCount(0);
      await expect(preview.locator('[data-action=delete-record]')).toBeVisible();
      expect(reads()).toBe(0);
    });
  });
}

const exportForms = [
  { view: views[0], id: '#vaultExport', open: '#vaultOpenExportDialogBtn', tab: '#backup-tab' },
  { view: views[1], id: '#vaultModalExport', open: '#vaultModalOpenExportBtn', tab: '' }
];
for (const form of exportForms) {
  test(`${form.view.name} exports with the vault's password and one for the file`, async ({
    page
  }) => {
    const { requests } = await fakeVault(page, { locked: false, proof: false, automatic: false });
    await form.view.open(page);
    if (form.tab) await page.locator(form.tab).click();
    await page.locator(form.open).click();
    const own = page.locator(`${form.id}VaultPassword`);
    await expect(own).toBeVisible();
    await expect(page.locator(`label[for="${form.id.slice(1)}Password"]`)).toHaveText(
      'New password for the exported file'
    );
    await page.locator(`${form.id}Password`).fill('for-the-file');
    await page.locator(`${form.id}Confirm`).check();
    let downloads = 0;
    page.on('download', () => downloads++);
    await own.fill('wrong');
    await page.locator(`${form.id}Btn`).click();
    await expect(page.getByText('Nothing was exported').first()).toBeVisible();
    expect(downloads).toBe(0);
    await own.fill(password);
    const download = page.waitForEvent('download');
    await page.locator(`${form.id}Btn`).click();
    await download;
    const sent = requests.filter(r => r.key === 'POST export').at(-1)?.body;
    expect(sent).toEqual({
      vault_id: 'v',
      workspace_id: '',
      current_vault_password: password,
      bundle_password: 'for-the-file',
      confirm: true
    });
    await expect(own).toHaveValue('');
  });

  test(`${form.view.name} says the vault Ori opens by itself cannot be exported`, async ({
    page
  }) => {
    const { requests } = await fakeVault(page, { locked: false, proof: false, automatic: true });
    await form.view.open(page);
    if (form.tab) await page.locator(form.tab).click();
    await page.locator(form.open).click();
    await expect(page.getByText('This vault cannot be exported.').first()).toBeVisible();
    await expect(page.locator(`${form.id}VaultPassword`)).toBeHidden();
    expect(requests.filter(r => r.key === 'POST export')).toEqual([]);
  });
}

test('a file dragged from the window carries nothing once it is hidden', async ({ page }) => {
  await fakeVault(page, { locked: false, proof: true, automatic: false });
  await views[1].open(page);
  const preview = page.locator(views[1].preview);
  const entry = preview.locator('[data-record-id=one][data-action=select-record]');
  await entry.click();
  await preview.locator('[data-action=toggle-payload]').click();
  await expect(preview).toContainText(code);
  await entry.dispatchEvent('dragstart');
  const carried = () =>
    page.evaluate(() => JSON.stringify(Reflect.get(window, '__oriVaultDragRecord') ?? null));
  expect(await carried()).toContain(code);
  await preview.locator('[data-action=toggle-payload]').click();
  expect(await carried()).toBe('null');
});
