import { test, expect, type Page, type Route } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';

// Both vault views against a faked vault whose next password has to wait: the
// page says so while it waits, and shows the server's own words afterwards.
const waits = /Ori waits 8 seconds before it checks this one/;
const words =
  'That is not this vault’s password. Too many wrong passwords for this vault: this try waited 8 seconds, and the next one waits 16 seconds.';

async function fakeVault(page: Page, locked: boolean) {
  await installLocalCdn(page);
  let held: Route | null = null;
  await page.route('**/api/onboarding/status', route =>
    route.fulfill({ json: { needs_onboarding: false, completed: true, skipped: true } })
  );
  await page.route('**/api/vault/**', route => {
    const path = new URL(route.request().url()).pathname.slice('/api/vault/'.length);
    const key = `${route.request().method()} ${path}`;
    const item = {
      id: 'v',
      name: 'Archive',
      password_protected: true,
      contents_access: 'password',
      record_count: 1
    };
    const answers: Record<string, unknown> = {
      'GET vaults': { vaults: [item] },
      'GET status': {
        vault_id: 'v',
        available: true,
        locked,
        password_protected: true,
        contents_access: 'password',
        record_count: 1,
        password_wait_seconds: held ? 8 : undefined
      },
      'POST private-index': { items: [] },
      'GET folders': { folders: [] },
      'GET records': {
        records: [
          { id: 'one', vault_id: 'v', type: 'personal_note', label: 'Garage door', folder_path: '' }
        ]
      },
      'GET grants': { grants: [] },
      'GET email-accounts': { accounts: [] },
      'GET email-oauth/providers': { providers: [] }
    };
    if (key === 'POST unlock') {
      held = route;
      return;
    }
    if (key === 'GET records/one' || key === 'POST export')
      return route.fulfill({ status: 403, json: { code: 'vault_password_needed', message: 'No' } });
    return route.fulfill(
      answers[key] ? { json: answers[key] } : { status: 503, json: { error: 'Not available' } }
    );
  });
  return async () => {
    const route = held;
    held = null;
    await route!.fulfill({ status: 401, json: { error: words, code: 'vault_password_wait' } });
  };
}

const views = [
  {
    name: 'the Vaults page',
    preview: '#vaultPageExplorerPreview',
    exportForm: '#vaultExport',
    openExport: '#vaultOpenExportDialogBtn',
    tab: '#backup-tab',
    password: '#vaultUnlockPassword',
    unlock: '#vaultUnlockBtn',
    openUnlock: '',
    open: (page: Page) => page.goto('/vaults#vault=v').then(() => {})
  },
  {
    name: 'the Vaults window',
    preview: '#vaultModalExplorerPreview',
    exportForm: '#vaultModalExport',
    openExport: '#vaultModalOpenExportBtn',
    tab: '',
    password: '#vaultModalUnlockPassword',
    unlock: '#vaultModalUnlockBtn',
    openUnlock: '#vaultModal [data-action=toggle-vault-access]',
    async open(page: Page) {
      await page.goto('/');
      await page.locator('#vaultLauncherButton').click();
    }
  }
];

for (const view of views) {
  test.describe(view.name, () => {
    test('says that Reveal’s password waits', async ({ page }) => {
      const answer = await fakeVault(page, false);
      await view.open(page);
      const preview = page.locator(view.preview);
      await preview.locator('[data-record-id=one][data-action=select-record]').click();
      await preview.locator('[data-action=toggle-payload]').click();
      const box = preview.getByLabel(/has not typed this vault’s password/);
      await box.fill('made-up');
      await box.press('Enter');
      await expect(preview.getByRole('alert')).toHaveText(waits);
      await expect(preview).not.toContainText('That is not');
      await answer();
      await expect(preview.getByRole('alert')).toHaveText(words);
      await expect(box).toBeEnabled();
    });

    test('takes a waiting password back when it is hidden or closed', async ({ page }) => {
      const taken = () =>
        page.waitForEvent('requestfailed', {
          predicate: request => request.url().includes('/api/vault/unlock'),
          timeout: 5000
        });
      await fakeVault(page, false);
      await view.open(page);
      const preview = page.locator(view.preview);
      await preview.locator('[data-record-id=one][data-action=select-record]').click();
      const toggle = preview.locator('[data-action=toggle-payload]');
      await toggle.click();
      const box = preview.getByLabel(/has not typed this vault’s password/);
      await box.fill('made-up');
      await box.press('Enter');
      await expect(preview.getByRole('alert')).toHaveText(waits);
      let gone = taken();
      await toggle.click();
      await gone;
      await expect(box).toHaveCount(0);
      await toggle.click();
      await expect(box).toBeEnabled();

      await page.unrouteAll({ behavior: 'ignoreErrors' });
      if (!view.openUnlock) return;
      await fakeVault(page, true);
      await view.open(page);
      await page.locator(view.openUnlock).click();
      await page.locator(view.password).fill('made-up');
      await page.locator(view.unlock).click();
      await expect(page.getByText(waits).first()).toBeVisible();
      gone = taken();
      await page.locator('#vaultModalUnlockCancelBtn').click();
      await gone;
      await expect(page.getByText(waits)).toHaveCount(0);
      await expect(page.getByText(/abort/i)).toHaveCount(0);
      await page.locator(view.openUnlock).click();
      await expect(page.locator(view.unlock)).toBeEnabled();
    });

    test('says that an export’s password waits', async ({ page }) => {
      const answer = await fakeVault(page, false);
      await view.open(page);
      if (view.tab) await page.locator(view.tab).click();
      await page.locator(view.openExport).click();
      await page.locator(`${view.exportForm}VaultPassword`).fill('made-up');
      await page.locator(`${view.exportForm}Password`).fill('for-the-file');
      await page.locator(`${view.exportForm}Confirm`).check();
      await page.locator(`${view.exportForm}Btn`).click();
      await expect(page.getByText(waits).first()).toBeVisible();
      await answer();
      await expect(page.getByText(words + ' Nothing was exported.').first()).toBeVisible();
      await expect(page.getByText(waits)).toHaveCount(0);
    });

    test('says that the password that unlocks it waits', async ({ page }) => {
      const answer = await fakeVault(page, true);
      await view.open(page);
      if (view.openUnlock) await page.locator(view.openUnlock).click();
      await page.locator(view.password).fill('made-up');
      await page.locator(view.unlock).click();
      await expect(page.getByText(waits).first()).toBeVisible();
      await answer();
      await expect(page.getByText(words).first()).toBeVisible();
      await expect(page.getByText(waits)).toHaveCount(0);
    });
  });
}
