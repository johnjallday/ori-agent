import { type Page } from '@playwright/test';

// Use the real disclosure by keyboard; it also works with the assistant drawer open.
export async function openWorkspaceAction(
  page: Page,
  name: 'Use a blueprint' | 'Build with assistant' | 'Create Group' = 'Use a blueprint'
) {
  const more = page.getByRole('button', { name: 'More workspace actions', exact: true });
  await more.press('Enter');
  await page
    .locator('.dropdown-menu.show')
    .getByRole('button', { name, exact: true })
    .press('Enter');
}
