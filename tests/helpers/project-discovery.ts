import { expect, type Page } from '@playwright/test';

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
