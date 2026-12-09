import { expect, type Page } from '@playwright/test';

/** Start with the explicit My Notes control; merely arriving never opens setup. */
export async function openNotesWizard(page: Page) {
  await page.goto('/my-notes');
  await page.getByRole('button', { name: 'Set up notes…' }).click();
  const wizard = page.locator('#notesSetupWizard');
  await expect(
    wizard.getByRole('heading', { name: 'Notes: a folder you own, that I keep up to date' })
  ).toBeVisible();
  return wizard;
}
export async function notesLocation(page: Page) {
  const wizard = await openNotesWizard(page);
  await wizard.getByRole('button', { name: 'Next: where it lives' }).click();
  return wizard;
}
export async function customNotebook(page: Page, parent: string) {
  const wizard = await notesLocation(page);
  const elsewhere = wizard.getByRole('button', { name: 'Somewhere else…' });
  if (await elsewhere.count()) await elsewhere.click();
  await wizard.getByLabel('or paste a folder path').fill(parent);
  await wizard.getByRole('button', { name: 'Use this path' }).click();
  await expect(wizard.locator('.notes-wizard-path')).toContainText(parent);
  return wizard;
}
