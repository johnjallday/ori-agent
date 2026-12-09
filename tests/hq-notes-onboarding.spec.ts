// Compatibility: a pre-wizard build really persisted an unfinished Notes step.
// Produce the record with the still-supported legacy request, then reload the
// current UI. A new client never sends this choice.
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  existsSync,
  realpathSync
} from 'node:fs';
import { installLocalCdn } from './helpers/offline-cdn';

test('an older HQ with an occupied notebook destination can retry Notes after reload', async ({
  page,
  request
}) => {
  const root = process.env.NOTES_WIZARD_SANDBOX;
  test.skip(!root, 'Needs an owned e2e-fresh sandbox');
  expect(readFileSync(join(root!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  const post = async (url: string, data: unknown) => {
    const response = await request.post(url, { data });
    expect(response.ok(), url).toBeTruthy();
    return response.json();
  };
  const get = async (url: string) => (await request.get(url)).json();
  await post('/api/onboarding/skip', {});
  const parent = join(root!, 'Ori Workspaces');
  await post('/api/settings/workspace-root', { workspace_root: parent });
  const pa = async () => (await get('/api/personal-assistant')).personal_assistant;
  const before = await pa();
  expect(before.state).toBe('needs_hire');
  await post('/api/personal-assistant/hire', {
    request_id: 'legacy-hire',
    if_version: before.state_version,
    display_name: 'Atlas',
    mandate: 'Keep my week moving.',
    focus_areas: ['plan_my_day']
  });
  const endpoint = '/api/personal-assistant/second-brain';
  const path = (await get(endpoint)).second_brain.setup_default.path;
  expect(path).toBe(join(parent, 'My Notes'));
  mkdirSync(path);
  writeFileSync(join(path, 'Mine.md'), 'Keep me.');
  await post('/api/personal-assistant/hq', {
    request_id: 'legacy-build',
    if_version: (await pa()).state_version,
    name: 'My HQ',
    timezone: 'UTC',
    scope: 'all',
    include_future_workspaces: true,
    notes: { include: true, witness: path }
  });
  const active = await pa();
  expect(active.state).toBe('active');
  expect((await get(endpoint)).second_brain.setup.status).toBe('failed');
  renameSync(path, path + ' (mine)');
  await installLocalCdn(page);
  await page.goto('/');
  await page.reload();
  const panel = page.locator('#personalAssistantPanel');
  if (await panel.isHidden()) await page.locator('#personalAssistantLauncher').click();
  const retry = page.locator('#personalAssistantHQNotesRetry');
  await expect(retry).toBeVisible();
  await page.screenshot({ path: 'tasks/evidence-notes-setup-wizard/legacy-retry.png' });
  await retry.click();
  await expect.poll(async () => (await get(endpoint)).second_brain.status).toBe('connected');
  expect((await pa()).hq_workspace_id).toBe(active.hq_workspace_id);
  expect(readFileSync(join(path + ' (mine)', 'Mine.md'), 'utf8')).toBe('Keep me.');
  expect(existsSync(join(path, 'Inbox', 'README.md'))).toBe(true);
});
