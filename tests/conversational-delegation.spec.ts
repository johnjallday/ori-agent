import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  drawer,
  FIXTURE_MODEL,
  listWorkspaces,
  seedHiredAssistant,
  taskCount
} from './helpers/operate-ori';

test('review work in the original conversation without creating it on suggestion', async ({
  page,
  request
}) => {
  const sandbox = process.env.ORI_DELEGATION_SANDBOX;
  test.skip(
    !sandbox || !process.env.ORI_WORKSPACE_PROVIDER_FIXTURE,
    'Use assistant-workspace-demo.py --delegation'
  );
  expect(basename(sandbox!)).toMatch(/^ori-demo\./);
  const evidence = join(process.cwd(), 'tasks/evidence-conversational-delegation');
  await mkdir(evidence, { recursive: true, mode: 0o750 });
  await seedHiredAssistant(request, 'delegate');
  const agent = await request.post('/api/agents', {
    data: {
      name: 'Mira',
      catalog_role: 'orchestrator',
      model: FIXTURE_MODEL.model,
      llm_provider: FIXTURE_MODEL.provider
    }
  });
  expect(agent.ok(), await agent.text()).toBeTruthy();
  const created = await request.post('/api/workspaces', {
    data: { name: 'Downloads', entry_agent_name: 'Mira' }
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const ws = (await listWorkspaces(request)).find(row => row.name === 'Downloads')!;
  const assistant = drawer(page);
  const shot = (name: string) => page.screenshot({ path: join(evidence, `${name}.png`) });
  await page.goto('/');
  await assistant.open();
  const answer = await assistant.send('What is a workspace?');
  expect(answer.response).toBeTruthy();
  expect(answer.delegation).toBeUndefined();
  const compare = 'Compare the two authorized quotes and recommend one.';
  const response = await assistant.send(compare);
  expect(response.operation || response.confirmation || response.hire_proposal).toBeFalsy();
  const background = page.getByRole('button', { name: 'Work in background', exact: true });
  await expect(background).toHaveCount(1);
  await shot('01-hq-offer');
  await page.getByRole('button', { name: 'Keep chatting' }).click();
  expect(await taskCount(request, ws.id)).toBe(0);
  await page.goto(`/workspaces/${ws.folder_slug}`);
  await assistant.open();
  await page
    .locator('#personalAssistantInput')
    .fill('Every Friday, prepare a Downloads cleanup report.');
  const manager = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chat');
  await page.locator('#personalAssistantSend').click();
  expect(await (await manager).json()).toMatchObject({
    delegation: { cadence: 'weekly' },
    message_id: expect.any(String)
  });
  await expect(page.getByRole('button', { name: 'Review schedule', exact: true })).toBeVisible();
  await shot('01-manager-offer');
  expect(await taskCount(request, ws.id)).toBe(0);
});
