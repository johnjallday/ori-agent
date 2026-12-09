import { expect, test } from '@playwright/test';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.NOTES_WIZARD_SANDBOX;
test.skip(!sandbox, 'Needs a fresh, owned disposable server');
test('read a selected folder only after the model disclosure; leave its files unchanged', async ({
  page,
  request
}) => {
  test.setTimeout(100000);
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  const hq = await freshGuidedHQ(request);
  const live = process.env.NOTES_WIZARD_LIVE === '1';
  const model = 'claude-haiku-4-5';
  const configured = await request.post('/api/settings/system-model', {
    data: live ? { provider: 'claude', model } : { provider: '', model: '' }
  });
  expect(configured.ok()).toBeTruthy();
  const folder = join(sandbox!, 'Demo vault');
  mkdirSync(folder);
  const filename = join(folder, 'Garden.md');
  const content = '# Garden\n\n- [ ] Buy seeds for the spring garden\n';
  writeFileSync(filename, content);
  const before = statSync(filename).mtimeMs;
  await installLocalCdn(page);
  await page.goto(hq + '?mode=map');
  const building = page.locator('[data-cmd-hq-station="second-brain"]:visible').first();
  await expect(building).toBeVisible();
  const later = page.getByRole('button', { name: 'Maybe later' });
  if (await later.isVisible()) await later.click();
  await building.press('Enter');
  const dialog = page.locator('#notesSetupWizard');
  await dialog.getByRole('button', { name: 'Next: where it lives' }).press('Enter');
  await dialog.getByRole('radio', { name: 'A folder I already have' }).check();
  const read = dialog.getByRole('button', { name: 'Read it' });
  await expect(read).toBeDisabled();
  for (const line of [
    'Read-only. Nothing is moved, edited, or deleted.',
    "Ori won't save notes, journal entries or project notes here",
    'up to 300 of the most recent, none over 256 KB',
    live
      ? `Short excerpts go to your model, claude/${model}`
      : 'No model is set, so the summary is counts only.',
    'Ori keeps the folder path and the list of open items in Personal HQ, not your notes.'
  ])
    await expect(dialog).toContainText(line);
  await dialog.getByLabel('or paste a folder path').fill(folder);
  await dialog.getByRole('button', { name: 'Use this path' }).click();
  await expect(read).toBeEnabled();
  const evidence = `tasks/evidence-notes-setup-wizard/read${live ? '-live' : ''}`;
  await page.screenshot({ path: `${evidence}-consent.png` });
  const endpoint = '/api/personal-assistant/second-brain';
  expect((await (await request.get(endpoint)).json()).second_brain.status).toBe('not_connected');
  const sent = page.waitForRequest(r => r.url().endsWith('/second-brain/connect'));
  await read.click();
  expect((await sent).postDataJSON()).toEqual({
    request_id: expect.any(String),
    selection_token: expect.any(String)
  });
  await expect(dialog).toContainText('Demo vault is connected', { timeout: 75000 });
  await expect(dialog).toContainText('1 note · 1 open item');
  if (live)
    expect((await (await request.get(endpoint + '/look')).json()).look.result.headline_by).toBe(
      'model'
    );
  expect(readdirSync(folder)).toEqual(['Garden.md']);
  expect(readFileSync(filename, 'utf8')).toBe(content);
  expect(statSync(filename).mtimeMs).toBe(before);
  await page.screenshot({ path: `${evidence}-ready.png` });
});
