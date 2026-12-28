import { expect, type Page } from '@playwright/test';

// Accept the displayed choice without changing it. A missing preview or an
// error that offers to skip review must fail these journeys.
export async function confirmDefaultModelPreview(page: Page) {
  const preview = page.getByRole('dialog', { name: 'Provider preview' });
  await expect(
    preview.getByRole('heading', { name: 'Before changing the Default model' })
  ).toBeVisible();
  const confirm = preview.getByRole('button', { name: 'Continue with this model' });
  await confirm.click();
  await expect(preview).toBeHidden();
}
