import { test, expect } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';

// Settings against a faked route: the choice is saved when it is made, and the
// list never shows a time that is not the saved one.
test('the time before a vault asks for its password again is chosen in Settings', async ({
  page
}) => {
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', route =>
    route.fulfill({ json: { needs_onboarding: false, completed: true, skipped: true } })
  );
  let saved: Record<string, unknown> = { minutes: 45, never: false, default_minutes: 15 };
  let fail = false;
  const sent: unknown[] = [];
  await page.route('**/api/settings/vault-idle', route => {
    if (route.request().method() === 'POST') {
      if (fail) return route.fulfill({ status: 500, json: { error: 'The disk is full.' } });
      const body = route.request().postDataJSON();
      sent.push(body);
      saved = { never: false, default_minutes: 15, ...body };
    }
    return route.fulfill({ json: saved });
  });
  await page.goto('/settings');
  const list = page.getByLabel('Ask for a vault’s password again');
  await expect(list).toBeEnabled();
  // A time that is not in the list is shown as it is.
  await expect(list).toHaveValue('45');
  await list.selectOption('1');
  await expect(page.locator('#vaultIdleStatus')).toContainText('Saved.');
  await list.selectOption('never');
  await expect(page.locator('#vaultIdleStatus')).toContainText('Saved.');
  await expect(list).toBeEnabled();
  expect(sent).toEqual([{ minutes: 1 }, { never: true }]);
  fail = true;
  await list.selectOption('5');
  await expect(page.locator('#vaultIdleStatus')).toHaveText('Not saved: The disk is full.');
  await expect(list).toHaveValue('never');
});
