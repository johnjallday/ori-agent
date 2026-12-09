import { execFileSync } from 'node:child_process';
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';
import { notesLocation } from './helpers/notes-setup';

// The vault stage of scripts/second-brain-e2e.sh supplies a disposable real vault.
const endpoint = '/api/personal-assistant/second-brain';
const vault = process.env.SECOND_BRAIN_VAULT || '';
const sandbox = process.env.SECOND_BRAIN_SANDBOX || '';
const current = async (request: APIRequestContext) =>
  (await (await request.get(endpoint)).json()).second_brain;
function snapshot(root: string) {
  const entries: string[] = [];
  function walk(dir: string) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else
        entries.push(
          `${relative(root, path)}:${statSync(path).mtimeMs}:${createHash('sha256').update(readFileSync(path)).digest('hex')}`
        );
    }
  }
  walk(root);
  return entries.sort();
}
test.describe.configure({ mode: 'serial' });
test.skip(!vault, 'Needs the isolated vault stage of scripts/second-brain-e2e.sh');
test.beforeEach(async ({ page }) => installLocalCdn(page));
test.beforeAll(async ({ request }) => {
  const status = await current(request);
  if (status.status !== 'not_connected')
    expect(
      (
        await request.post(`${endpoint}/disconnect`, {
          data: { request_id: 'vault-test-disconnect', if_version: status.version }
        })
      ).ok()
    ).toBe(true);
});
test('even an aged, deferred Notes ask does not reappear on Home or Today', async ({
  page,
  request
}) => {
  test.skip(!sandbox, 'Needs the owned demo sandbox');
  const result = await request.post(`${endpoint}/ask`, {
    data: { decision: 'later', request_id: 'vault-test-later' }
  });
  expect(result.ok()).toBe(true);
  execFileSync(resolve('scripts/second-brain-age.sh'), ['--ask', sandbox, '7']);
  await page.goto('/');
  const panel = page.locator('#personalAssistantPanel');
  if (await panel.isHidden()) await page.locator('#personalAssistantLauncher').click();
  await expect(panel).toBeVisible();
  await expect(
    panel.getByText(/Still want to set up your notes|Where your notes live/i)
  ).toHaveCount(0);
  const today = (await (await request.get('/api/personal-assistant/today')).json()).today;
  expect(today.needs_you.items.some((i: { kind: string }) => i.kind === 'second_brain_ask')).toBe(
    false
  );
  expect((await current(request)).status).toBe('not_connected');
});
test('read the detected vault, review the unchanged result, then disconnect without writing', async ({
  page,
  request
}) => {
  const before = snapshot(vault);
  const wizard = await notesLocation(page);
  await wizard.getByLabel('A folder I already have').check();
  await wizard.getByRole('button', { name: /Second Brain/ }).click();
  await expect(wizard).toContainText('Read-only. Nothing is moved, edited, or deleted.');
  await expect(wizard).toContainText(/Short excerpts go to your model|No model is set/);
  await wizard.getByRole('button', { name: 'Read it' }).click();
  await expect(wizard.getByRole('heading', { name: 'Second Brain is connected' })).toBeVisible({
    timeout: 75000
  });
  await expect(wizard).toContainText('12 open items');
  await wizard.getByRole('button', { name: 'Done' }).click();
  await page.goto('/');
  const panel = page.locator('#personalAssistantPanel');
  if (await panel.isHidden()) await page.locator('#personalAssistantLauncher').click();
  const strip = page.locator('#personalAssistantTodayStripToggle');
  const card = page.locator('#personalAssistantSecondBrain');
  if ((await strip.getAttribute('aria-expanded')) === 'false') await strip.click();
  const action = (id: string) => card.locator(`[data-second-brain-action="${id}"]`);
  await expect(action('add')).toHaveText('Add 8 as follow-ups');
  await card.getByText('Show everything (12)').click();
  await expect(
    card.locator('.pa-second-brain__open', { hasText: 'Projects/Album Release' })
  ).toHaveAttribute('href', 'obsidian://open?vault=Second%20Brain&file=Projects%2FAlbum%20Release');
  await action('add').click();
  await expect(card).toContainText(/Added 8 follow-ups to Personal HQ\.|You already added those\./);
  const { look } = await (await request.get(`${endpoint}/look`)).json();
  const again = await request.post(`${endpoint}/look/${look.look_id}/follow-ups`, {
    data: { items: 'suggested', request_id: 'vault-test-accept-again' }
  });
  expect((await again.json()).follow_ups).toMatchObject({ created: 0, skipped: 8 });
  await action('again').click();
  await expect(card).toContainText('Ori looked a moment ago. Look again in a few minutes.');
  await page.goto('/my-notes');
  await page.getByRole('button', { name: 'Connection settings…' }).click();
  await expect(card).toContainText(
    'Read-only: Ori reads this folder for open items and never writes to it.'
  );
  await expect(card.locator('[data-second-brain-capture]')).toHaveCount(0);
  await action('disconnect').click();
  await expect(card.getByRole('heading', { name: 'Disconnect Second Brain?' })).toBeVisible();
  await action('cancel').click();
  expect((await current(request)).status).toBe('connected');
  await action('disconnect').click();
  await action('confirm-disconnect').click();
  await expect(card).toContainText('Disconnected Second Brain.');
  await expect(card.getByRole('button')).toHaveCount(0);
  expect((await current(request)).status).toBe('not_connected');
  expect(snapshot(vault)).toEqual(before);
});
