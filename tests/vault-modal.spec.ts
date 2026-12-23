import { test, expect } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';

test.describe('Vault Modal', () => {
  test('hydrates available vaults when opened', async ({ page }) => {
    await installLocalCdn(page);
    let vaultListCalls = 0;

    await page.route('**/api/onboarding/status', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          needs_onboarding: false,
          completed: true,
          skipped: true
        })
      });
    });
    await page.route('**/api/vault/vaults', async route => {
      vaultListCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          count: 2,
          vaults: [
            {
              id: 'vault-personal',
              name: 'Personal',
              password_protected: true,
              record_count: 1
            },
            {
              id: 'vault-archive',
              name: 'Archive',
              password_protected: true,
              record_count: 0
            }
          ]
        })
      });
    });
    await page.route('**/api/vault/status?*', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          vault_id: 'vault-personal',
          vault_name: 'Personal',
          available: true,
          locked: false,
          writable: true,
          password_protected: true,
          requires_passphrase: false,
          record_count: 1,
          secret_store: {
            backend: 'vault_password',
            available: true,
            writable: true,
            locked: false
          }
        })
      });
    });
    await page.route('**/api/vault/folders?*', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ folders: [] })
      });
    });
    await page.route('**/api/vault/records?*', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          records: [
            {
              id: 'record-passport',
              vault_id: 'vault-personal',
              type: 'personal_note',
              label: 'Passport details',
              folder_path: '',
              workspace_id: '',
              tags: [],
              payload: { note: 'Private test content' },
              created_at: '2026-07-27T14:00:00Z',
              updated_at: '2026-07-27T14:00:00Z'
            }
          ]
        })
      });
    });

    await page.route('**/api/vault/records/record-passport?*', route =>
      route.fulfill({
        json: {
          id: 'record-passport',
          vault_id: 'vault-personal',
          type: 'personal_note',
          label: 'Passport details',
          payload: { note: 'Private test content' }
        }
      })
    );
    await page.goto('/');
    // The launcher is on demand: the page-load read of the vault list finds a
    // record and reveals it (nav-collapse FR6). Opening the modal then reads
    // the list once more, for the vault tabs.
    const launcher = page.locator('#vaultLauncherButton');
    await expect(launcher).toBeVisible();
    await expect(page.locator('#vaultNavCount')).toHaveText('1');
    const callsBeforeOpen = vaultListCalls;
    await launcher.click();

    await expect.poll(() => vaultListCalls - callsBeforeOpen).toBe(1);
    await expect(page.locator('#vaultModal')).toHaveClass(/show/);
    await expect(
      page.locator('#vaultModalFolderVaultTabs [data-action="select-folder-vault-tab"]')
    ).toHaveCount(2);
    await expect(page.locator('#vaultModalRecordsSummary')).toHaveText('1 of 1 item in Personal');
    await page.locator('#vaultModalExplorerPreview [data-action="select-record"]').first().click();
    const reveal = page.locator('#vaultModalExplorerPreview [data-action="toggle-payload"]');
    await expect(reveal).toBeVisible();
    await expect(page.locator('#vaultModal')).not.toContainText('Private test content');
    await reveal.click();
    await expect(page.locator('#vaultModal')).toContainText('Private test content');
    await page.locator('#vaultModalOpenCreateVaultBtn').click();
    await page.locator('#vaultModalNewVaultPassword').fill('fictional password');
    await page.locator('#vaultModalConfirmVaultPassword').fill('fictional password');
    await page.locator('#vaultModalCreateCancelBtn').click();
    await expect(page.locator('#vaultModalNewVaultPassword')).toHaveValue('');
    await expect(page.locator('#vaultModalConfirmVaultPassword')).toHaveValue('');
    await page.evaluate(() => Reflect.set(window, '__oriVaultDragRecord', { payload: 'private' }));
    await page.locator('#vaultModal .vault-modal-close').click();
    await expect(page.locator('#vaultModal')).not.toContainText('Passport details');
    expect(await page.evaluate(() => Reflect.get(window, '__oriVaultDragRecord'))).toBeNull();
  });
});
