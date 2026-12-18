import { expect, test } from '@playwright/test';
import { readFile, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { drawer, seedHiredAssistant, FIXTURE_MODEL } from './helpers/operate-ori';
import { ensureLeadAgent, LEAD_AGENT } from './helpers/lead-agent';
import { talkToPersonalAssistant } from './helpers/assistant-recipient';

test('organization gives directions without provisioning or changing a workspace', async ({
  page,
  request
}) => {
  const sandbox = process.env.ORI_FILING_SANDBOX;
  test.skip(!sandbox, 'Requires a fresh isolated demo server (split profile)');
  expect(basename(await realpath(sandbox!))).toMatch(/^ori-demo\./);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath(process.cwd())}`
  );
  await installLocalCdn(page);
  await seedHiredAssistant(request, 'organize');
  await ensureLeadAgent(request, FIXTURE_MODEL);
  const created = await request.post('/api/workspaces', {
    data: { name: 'Album release', entry_agent_name: LEAD_AGENT }
  });
  expect(created.ok()).toBeTruthy();
  const ws = (await created.json()).folder;
  const base = `/api/workspaces/${ws.id}`;
  for (const [suffix, data] of [
    ['/notes', { name: 'Track list', content: 'Side A: First Light' }],
    ['/tickets', { title: 'Send release to mastering', state: 'backlog' }]
  ] as const)
    expect((await request.post(base + suffix, { data })).ok()).toBeTruthy();
  const snapshot = async () => {
    const get = async (path: string) => {
      const result = await request.get(base + path);
      expect(result.ok()).toBeTruthy();
      return result.json();
    };
    expect(JSON.stringify((await get('/capabilities')).capabilities)).not.toContain('file-janitor');
    return [
      (await get('/notes')).notes,
      (await get('/tickets')).tickets,
      (await get('')).agent_count
    ];
  };
  const before = await snapshot();
  await page.goto(`/workspaces/${ws.folder_slug}?mode=details`);
  await drawer(page).open();
  await talkToPersonalAssistant(page);
  const writes: string[] = [];
  page.on('request', req => {
    if (
      req.method() !== 'GET' &&
      /\/capabilities|janitor|filing|\/chat|\/workspaces$|folder-digest/.test(req.url())
    )
      writes.push(req.url());
  });
  await page.locator('#personalAssistantInput').fill('Help me organize incoming files here.');
  await page.locator('#personalAssistantSend').press('Enter');
  const answer = drawer(page).answers.last();
  await expect(answer).toContainText('Nothing was started or moved.');
  await expect(answer).toContainText('Files');
  await expect(answer).not.toContainText(/Filing|Curator/);
  expect(writes).toEqual([]);
  expect(await snapshot()).toEqual(before);
});
