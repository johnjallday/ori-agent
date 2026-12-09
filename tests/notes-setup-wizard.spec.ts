import { expect, test } from '@playwright/test';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const root = process.env.NOTES_WIZARD_SANDBOX;
const evidence = 'tasks/evidence-notes-setup-wizard';
test.skip(!root, 'Requires a fresh disposable demo sandbox.');
test('Notes building explains ownership before creating the notebook', async ({
  page,
  request,
  baseURL
}) => {
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(root!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  const hq = await freshGuidedHQ(request);
  const status = async () =>
    (await (await request.get('/api/personal-assistant/second-brain')).json()).second_brain;
  const path = (await status()).setup_default.path;
  expect(realpathSync(join(path, '../..'))).toBe(realpathSync(root!));
  await installLocalCdn(page);
  await page.goto(hq + '?mode=map');
  const building = page.locator('[data-cmd-hq-station="second-brain"]:visible').first();
  await expect(building).toBeVisible();
  const later = page.getByRole('button', { name: 'Maybe later' });
  if (await later.isVisible()) await later.click();
  const dialog = page.locator('#notesSetupWizard');
  await building.press('Enter');
  await expect(dialog).toContainText('Yours. I never write here');
  await page.screenshot({ path: `${evidence}/map-about.png` });
  await dialog.getByRole('button', { name: 'Not now' }).press('Enter');
  expect(existsSync(path)).toBe(false);
  await building.press('Enter');
  const next = dialog.getByRole('button', { name: 'Next: where it lives' });
  await next.press('Enter');
  await expect(dialog).toContainText(path);
  await page.screenshot({ path: `${evidence}/map-where.png` });
  await dialog.getByRole('button', { name: 'Not now' }).press('Enter');
  expect(existsSync(path)).toBe(false);
  const sent: any[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/second-brain/create')) sent.push(req.postDataJSON());
  });
  await building.press('Enter');
  await next.press('Enter');
  await dialog.getByRole('button', { name: 'Set it up' }).press('Enter');
  await expect(dialog.getByRole('heading', { name: 'My Notes is ready' })).toBeVisible();
  expect(sent).toEqual([{ request_id: expect.any(String) }]);
  expect(
    readdirSync(path, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .map(e => e.name)
      .sort()
  ).toEqual(['.obsidian', 'Archive', 'Areas', 'Daily', 'Inbox', 'People', 'Projects', 'Resources']);
  await page.screenshot({ path: `${evidence}/map-ready.png` });
  await dialog.getByRole('button', { name: 'Done' }).press('Enter');
  await expect(page.locator('#personalAssistantPanel')).toBeHidden();
  expect((await status()).status).toBe('connected');
});
