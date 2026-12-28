import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// scripts/e2e-fresh.sh --env BUILDABLE_HQ_TEST=1 tests/buildable-hq-stations.spec.ts
const evidence = 'tasks/evidence-buildable-hq-stations';
test.skip(process.env.BUILDABLE_HQ_TEST !== '1', 'requires a disposable fresh server');

test('build a useful HQ without granting access', async ({ request, page }) => {
  test.setTimeout(90_000);
  mkdirSync(evidence, { recursive: true });
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const path = await freshGuidedHQ(request, { includeNotes: true });
  await page.goto(path + '?mode=map');
  const dismiss = page.getByRole('button', { name: 'Maybe later' });
  if (await dismiss.isVisible()) await dismiss.click();
  const grounds = page.getByRole('region', { name: 'HQ grounds' });
  const station = (key: string) => grounds.locator(`[data-cmd-hq-station="${key}"]`);
  const notes = station('second-brain');
  await expect(grounds.locator('[data-cmd-hq-station]')).toHaveCount(1);
  await expect(grounds.getByRole('button', { name: /Lead.*Atlas/ })).toBeVisible();
  await expect(grounds.locator('[data-building-variant="hq"]')).toBeVisible();
  await notes.press('Enter');
  const inventory = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('button', { name: /Quick note/ }) });
  await inventory.getByRole('button', { name: /Quick note/ }).press('Enter');
  await inventory
    .locator('[data-note-inventory-control="draft"]')
    .fill('Check the kitchen window.');
  await inventory.getByRole('button', { name: 'Save to Inbox' }).press('Enter');
  await expect(inventory).toContainText('Saved to My Notes');
  await page.keyboard.press('Escape');
  await expect(notes).toHaveAccessibleName(/1 in Inbox/);
  await page.screenshot({ path: `${evidence}/fresh-hq.png` });
  const add = page.getByRole('button', { name: 'Add a station' });
  await add.press('Enter');
  const catalog = page.getByRole('dialog', { name: 'Add a station' });
  await catalog.getByRole('radio', { name: 'Calendar' }).press('Space');
  await catalog.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(add).toBeFocused();
  await expect(grounds.locator('[data-cmd-hq-station]')).toHaveCount(1);
  const notesSpot = await notes.getAttribute('style');
  await add.press('Enter');
  await catalog.getByRole('radio', { name: 'Calendar' }).press('Space');
  await page.screenshot({ path: `${evidence}/catalog.png` });
  await catalog.getByRole('button', { name: 'Build station' }).press('Enter');
  const calendar = station('calendar-ops');
  await expect(calendar).toHaveText(/Connect calendar/);
  await page.reload();
  await expect(notes).toHaveAccessibleName(/1 in Inbox/);
  await expect(notes).toHaveAttribute('style', notesSpot!);
  await notes.press('Enter');
  await inventory.getByRole('button', { name: /Check the kitchen window/i }).press('Enter');
  await expect(inventory.locator('.hq-note-inventory__inspector')).toContainText(
    'Check the kitchen window.'
  );
  await page.keyboard.press('Escape');
  await expect(calendar).toHaveCount(1);
  await expect(calendar).toHaveText(/Connect calendar/);
  await calendar.press('Enter');
  await page.getByRole('button', { name: 'Connect calendar', exact: true }).press('Enter');
  const setup = page.locator('#addFolderModal');
  await expect(setup).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(setup).toBeHidden();
  await calendar.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const box = (await calendar.boundingBox())!;
  const field = (await grounds.boundingBox())!;
  const saved = page.waitForResponse(
    r => r.url().endsWith('/station-layout') && r.request().method() === 'PUT'
  );
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(field.x + field.width * 0.28, field.y + field.height * 0.6, { steps: 10 });
  await page.mouse.up();
  expect((await saved).ok()).toBeTruthy();
  const moved = await calendar.getAttribute('style');
  await page.reload();
  await expect(calendar).toHaveAttribute('style', moved!);
  await expect(calendar).toHaveText(/Connect calendar/);
  await page.screenshot({ path: `${evidence}/calendar-moved.png` });
  await page.locator('[data-cmd-view-mode="details"]').click();
  await expect(page.locator('[data-cmd-hq-card="calendar-ops"]')).toContainText('Connect calendar');
  await expect(page.locator('[data-cmd-hq-card="email"]')).toHaveCount(0);

  // A connected notebook is available without opting in again. Hide and
  // restore the office shortcut without replacing a draft or its connection.
  const notebook = page.locator('[data-office-action="notes"]');
  await expect(notebook).toBeVisible();
  const draft = page.locator('#hq-my-notes-draft');
  await draft.fill('Bring the spare key.');
  const customize = page.getByRole('dialog', { name: 'Customize office' });
  for (const visible of [false, true]) {
    await page.locator('[data-office-action="customize"]').click();
    await customize.getByRole('switch').setChecked(visible);
    await customize.getByRole('button', { name: 'Save changes' }).click();
    await expect(notebook).toHaveCount(visible ? 1 : 0);
    await expect(draft).toHaveCount(visible ? 1 : 0);
  }
  await expect(draft).toHaveValue('Bring the spare key.');
  await notebook.click();
  await inventory.getByRole('button', { name: /Check the kitchen window/i }).press('Enter');
  await expect(inventory.locator('.hq-note-inventory__inspector')).toContainText(
    'Check the kitchen window.'
  );
  await page.keyboard.press('Escape');

  // The voluntary Email path never treats a build as consent to mailbox access.
  const writes: string[] = [];
  page.on('request', r => {
    if (
      r.method() === 'POST' &&
      /\/api\/(personal-hq\/stations|email-setup\/|workspaces$)/.test(new URL(r.url()).pathname)
    )
      writes.push(new URL(r.url()).pathname);
  });
  // The HQ's email quest: Connect a source as its email branch, listed exactly
  // so this test does not depend on the hire's focus areas.
  await page.route('**/api/progression', route =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            missions: [
              {
                id: 'pa-connect-source',
                title: 'Set up email',
                status: 'available',
                section: 'firsts',
                action_url: '/?setup=email',
                reward_craft: 7
              }
            ]
          }
        })
      : route.fallback()
  );
  const door = page.getByRole('button', { name: 'Quests', exact: true });
  const guide = page.locator('[data-hq-firstvisit]');
  const emailIntent = async () => {
    await door.press('Enter');
    await guide.getByRole('button', { name: /Set up email/ }).press('Enter');
  };
  await emailIntent();
  await expect(guide).toContainText('Connecting a mailbox is a separate step');
  await page.screenshot({ path: `${evidence}/email-intent.png` });
  await guide.getByRole('button', { name: 'Not now' }).press('Enter');
  await add.press('Enter');
  await expect(catalog.getByRole('radio', { name: 'Email' })).toBeEnabled();
  await page.keyboard.press('Escape');
  expect(writes).toEqual([]);
  await emailIntent();
  await guide.getByRole('button', { name: 'Build station' }).press('Enter');
  await expect(guide.getByRole('button', { name: 'Review mailbox setup' })).toBeVisible();
  await guide.getByRole('button', { name: 'Maybe later' }).press('Enter');
  await expect(page.locator('[data-cmd-hq-card="email"]')).toHaveCount(1);
  // With the station there, pressing the quest goes straight to the mailbox
  // setup (D8). Opening it writes nothing.
  await emailIntent();
  const mailbox = page.locator('#emailSetupModal');
  await expect(mailbox).toBeVisible();
  expect(writes).toEqual(['/api/personal-hq/stations']);
  await mailbox.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(mailbox).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#darkModeToggle').click();
  await add.press('Enter');
  await expect(catalog.getByRole('radio', { name: 'Daily Brief' })).toHaveAccessibleDescription(
    'Catch up on your day.'
  );
  await expect(catalog.getByRole('button', { name: 'Cancel' })).toBeInViewport();
  await page.screenshot({ path: `${evidence}/phone-catalog.png` });
  await catalog.getByRole('radio', { name: 'Daily Brief' }).press('Space');
  // A lost write response is retryable and never an optimistic building.
  await page.route(
    '**/api/personal-hq/stations',
    route => route.fulfill({ status: 503, body: '{}' }),
    { times: 1 }
  );
  await catalog.getByRole('button', { name: 'Build station' }).press('Enter');
  await expect(catalog.getByRole('status')).toContainText('Could not confirm the build');
  await catalog.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(page.locator('[data-cmd-hq-card="daily-brief"]')).toHaveCount(0);
});
