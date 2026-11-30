import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { drawer, seedWorkspace } from './helpers/operate-ori';
import { clearBlockingModals } from './helpers/onboarding';
import { talkToPersonalAssistant } from './helpers/assistant-recipient';

test('Album release: ask for Filing in place', async ({ page, request }) => {
  const sandbox = process.env.ORI_FILING_SANDBOX;
  test.skip(!sandbox, 'Requires a fresh isolated demo server (split profile)');
  expect(basename(await realpath(sandbox!))).toMatch(/^ori-demo\./);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath(process.cwd())}`
  );
  const evidence = join('tasks', 'evidence-filing-in-current-workspace');
  await mkdir(evidence, { recursive: true });
  await installLocalCdn(page);
  const post = async (url: string, data = {}) => {
    const response = await request.post(url, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response;
  };
  await post('/api/onboarding/skip');
  await post('/api/settings/workspace-root', { workspace_root: '' });
  let pa = (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  if (!pa.assistant_id)
    pa = (
      await (
        await post('/api/personal-assistant/hire', {
          request_id: 'filing-here-hire',
          if_version: pa.state_version || 0,
          display_name: 'Atlas',
          mandate: 'Help me plan.',
          focus_areas: ['plan_my_day']
        })
      ).json()
    ).personal_assistant;
  if (!pa.hq_workspace_id)
    await post('/api/personal-assistant/hq', {
      request_id: 'filing-here-hq',
      if_version: pa.state_version,
      name: 'My HQ',
      timezone: 'UTC'
    });
  const ws = await seedWorkspace(request, 'Album release');
  const base = `/api/workspaces/${ws.id}`;
  await post(base + '/notes', { name: 'Track list', content: 'Side A: First Light' });
  await post(base + '/tickets', { title: 'Send release to mastering', state: 'backlog' });
  const url = `/workspaces/${ws.folder_slug}?view=details`;
  const panel = page.locator('#personalAssistantPanel');
  const offer = page.locator('#homeAssistantConversation [data-message-role="assistant"]').last();
  const ask = async () => {
    await drawer(page).open();
    await talkToPersonalAssistant(page);
    await panel.locator('#personalAssistantInput').fill('Help me organize incoming files here.');
    await panel.locator('#personalAssistantSend').click();
    await expect(offer).toContainText('Album release');
  };
  await page.goto(url);
  await expect(
    page.getByRole('dialog', { name: 'Hire a Commander for this workspace?' })
  ).toBeVisible();
  await clearBlockingModals(page);
  await ask();
  await expect(offer.getByRole('button', { name: 'Add Filing', exact: true })).toBeVisible();
  await offer.screenshot({ path: join(evidence, '01-add-filing.png') });
  await offer.getByRole('button', { name: 'Not now' }).press('Enter');
  await expect(offer).toContainText('Nothing changed.');
  const catalog = async () =>
    (await (await request.get(base + '/capabilities')).json()).capabilities.find(
      (c: any) => c.definition.id === 'file-janitor'
    );
  expect((await catalog()).installed).toBe(false);
});
