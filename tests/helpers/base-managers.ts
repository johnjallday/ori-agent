import { expect, test, type Page } from '@playwright/test';
import { looksModel } from './looks-model';

// For isolated demos started with LM_STUDIO_BASE_URL pointing to an unused
// loopback port. A model listing is enough to review a new Base manager.
export function baseManagerModels() {
  let model: Awaited<ReturnType<typeof looksModel>>;
  test.beforeAll(async () => {
    model = await looksModel(['stand-in-one']);
  });
  test.afterAll(async () => {
    await model?.stop();
  });
}

export function managerReview(page: Page) {
  return page.locator('dialog.journey-sheet[open]').filter({ hasText: /Base manager/ });
}

export async function confirmBaseManagers(page: Page, count = 1) {
  const review = managerReview(page);
  for (let i = 1; i <= count; i++) {
    await expect(review.getByRole('heading')).toHaveText(
      count === 1 ? 'Meet your Base manager' : 'Base manager ' + i + ' of ' + count
    );
    const model = review.locator('[data-model]');
    if (!(await model.inputValue())) await model.selectOption({ index: 1 });
    const confirm = review.locator('button[type="submit"]');
    if (i < count) await expect(confirm).toHaveText('Next manager');
    await confirm.press('Enter');
  }
  await expect(review).toHaveCount(0);
}
