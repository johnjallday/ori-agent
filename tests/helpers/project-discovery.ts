import { expect, type Page } from '@playwright/test';

// The toolbar always offers creation after HQ, even when Quick setup is complete.
export async function findMyProjects(page: Page) {
  await page.getByRole('button', { name: 'Add workspace', exact: true }).press('Enter');
  const modal = page.locator('#nameWorkspaceModal');
  await modal.getByRole('button', { name: 'Find my projects', exact: true }).press('Enter');
  await expect(modal).toBeHidden();
  await expect(page.locator('#everydayTitle')).toHaveText(/^Let Ori look at your/);
}
