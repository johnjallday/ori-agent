import { expect, test } from '@playwright/test';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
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
  await installLocalCdn(page);
  expect((await request.post('/api/onboarding/skip')).ok()).toBeTruthy();
  expect(
    (
      await request.post('/api/settings/workspace-root', {
        data: { workspace_root: join(root!, 'Ori Workspaces') }
      })
    ).ok()
  ).toBeTruthy();
  const assistant = (await (await request.get('/api/personal-assistant')).json())
    .personal_assistant;
  expect(assistant.state).toBe('needs_hire');
  expect(
    (
      await request.post('/api/personal-assistant/hire', {
        data: {
          request_id: 'wizard-hire',
          if_version: assistant.state_version,
          display_name: 'Atlas',
          mandate: 'Keep my week moving.',
          focus_areas: ['plan_my_day']
        }
      })
    ).ok()
  ).toBeTruthy();
  await page.goto('/');
  await page.locator('#cockpitWelcome [data-home-welcome-action="primary"]').click();
  await expect(page.locator('#personalAssistantHQPlan')).toBeVisible();
  await expect(page.locator('#personalAssistantHQNotes')).toHaveCount(0);
  await page.screenshot({ path: `${evidence}/hq-review.png` });
  const build = page.waitForRequest(
    r => r.url().endsWith('/api/personal-assistant/hq') && r.method() === 'POST'
  );
  await page.locator('#personalAssistantHQBuild').click();
  expect((await build).postDataJSON()).not.toHaveProperty('notes');
  const result = page.locator('#personalHQResultHost');
  await expect(result).toContainText('Your HQ is ready');
  await expect(result.getByRole('button', { name: /Show me a project folder/ })).toBeVisible();
  await expect(result.getByRole('link', { name: 'Explore HQ' })).toBeVisible();
  await expect(result.getByText(/Save a first note|Set up notes|Open Notes/)).toHaveCount(0);
  await page.screenshot({ path: `${evidence}/hq-built.png` });
  const hq =
    '/workspaces/' +
    encodeURIComponent(
      (await (await request.get('/api/personal-hq/status')).json()).status.workspace.folder_slug
    );
  const status = async () =>
    (await (await request.get('/api/personal-assistant/second-brain')).json()).second_brain;
  const path = (await status()).setup_default.path;
  expect(realpathSync(join(path, '../..'))).toBe(realpathSync(root!));
  expect(existsSync(path)).toBe(false);
  const dialog = page.locator('#notesSetupWizard');
  const panel = page.locator('#personalAssistantPanel');
  await page.goto('/?quest=second-brain');
  await expect(dialog).toContainText('I write here');
  expect(new URL(page.url()).pathname).toBe(hq);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(dialog).toHaveCount(0);
  await page.goto('/my-notes');
  await page.setViewportSize({ width: 390, height: 750 });
  await page.locator('#darkModeToggle').click();
  const setup = page.getByRole('button', { name: 'Set up notes…' });
  await setup.press('Enter');
  await expect(dialog).toContainText('I write here');
  await expect(dialog.getByRole('button', { name: 'Next: where it lives' })).toBeInViewport();
  await page.screenshot({ path: `${evidence}/my-notes-narrow.png` });
  await page.keyboard.press('Escape');
  await expect(setup).toBeFocused();
  await expect(panel).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.locator('#darkModeToggle').click();
  await page.goto(hq + '?mode=details');
  await page.getByRole('button', { name: 'Set up notes…' }).press('Enter');
  await expect(dialog).toContainText('I write here');
  await page.screenshot({ path: `${evidence}/details-about.png` });
  await page.keyboard.press('Escape');
  await page.goto(hq + '?mode=map');
  const building = page.locator('[data-cmd-hq-station="second-brain"]:visible').first();
  await expect(building).toBeVisible();
  const later = page.getByRole('button', { name: 'Maybe later' });
  if (await later.isVisible()) await later.click();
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
  await page.getByRole('button', { name: 'Quests', exact: true }).press('Enter');
  await page.getByRole('button', { name: /^Set up your notes/i }).press('Enter');
  await expect(dialog).toContainText('I write here');
  await page.keyboard.press('Escape');
  const sent: unknown[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/second-brain/create')) sent.push(req.postDataJSON());
  });
  await building.press('Enter');
  await next.press('Enter');
  // Hold the response (not the real write): no guessed progress, second
  // create or Escape while the outcome is unknown.
  let answer!: () => void;
  const hold = new Promise<void>(resolve => {
    answer = resolve;
  });
  await page.route('**/second-brain/create', async route => {
    const response = await route.fetch();
    await hold;
    await route.fulfill({ response });
  });
  await dialog.getByRole('button', { name: 'Set it up' }).press('Enter');
  await expect(dialog.locator('.notes-wizard-work li')).toHaveText([
    /^○.*Make the folder/,
    /^○.*short README/,
    /^○.*what is whose/,
    /^○.*Notes in My HQ/
  ]);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: `${evidence}/map-working.png` });
  answer();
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
  await expect(building).toHaveAccessibleName(/in Inbox|set up by Ori/i);
  await page.getByRole('button', { name: 'Quests', exact: true }).press('Enter');
  await page
    .locator('[data-hq-firstvisit-action="toggle-done"][data-hq-section="firsts"]')
    .press('Enter');
  await expect(page.locator('[data-hq-quest="pa-second-brain"].is-done')).toContainText(
    'Set up your notes'
  );
  await page.goto('/my-notes');
  await page.getByRole('button', { name: 'Connection settings…' }).click();
  await expect(panel).toBeVisible();
  const card = page.locator('#personalAssistantSecondBrain');
  await card.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await card.getByRole('button', { name: 'Keep it connected' }).click();
  await card.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await card.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(card).toContainText('Disconnected My Notes');
  await expect(card).toContainText('Notes building in My HQ');
  await expect(card.getByRole('button')).toHaveCount(0);
  expect(existsSync(path)).toBe(true);
});
