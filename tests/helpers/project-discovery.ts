import { expect, type Page } from '@playwright/test';

// Ordinary discovery tests can inspect and cancel the review offline.
// The Music-specific suite exercises the actual installer on a fresh demo.
export async function previewInstalledMusic(page: Page) {
  await page.route('**/api/personal-assistant/music-base', async route => {
    expect(route.request().postDataJSON().action).toBe('review');
    await route.fulfill({
      json: {
        step: 'ready',
        name: 'Music Production',
        digest: 'a'.repeat(64),
        plugin: { plugin_id: 'music-project-management', ready: true, version: '0.17.0' }
      }
    });
  });
}

// The toolbar always offers creation after HQ, even when Quick setup is complete.
export async function findMyProjects(page: Page) {
  await page.getByRole('button', { name: 'Add workspace', exact: true }).press('Enter');
  const modal = page.locator('#nameWorkspaceModal');
  await modal.getByRole('button', { name: 'Find my projects', exact: true }).press('Enter');
  await expect(modal).toBeHidden();
  await expect(page.locator('#everydayTitle')).toHaveText(/^Let Ori look at your/);
}

// A scan first offers blank workspaces. Folder grants have their own review.
export async function reviewScanFolders(card: import('@playwright/test').Locator, timeout = 30000) {
  const title = card.locator('h3');
  await expect(title).toHaveText(/^(Workspaces for you|Add folders to your map)$/, { timeout });
  if ((await title.textContent()) === 'Workspaces for you') {
    await card.getByRole('button', { name: 'Review folders', exact: true }).click();
  }
  await expect(title).toHaveText('Add folders to your map');
}
