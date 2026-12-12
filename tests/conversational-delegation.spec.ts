import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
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
  const quotes = join(sandbox!, 'quotes');
  await mkdir(quotes);
  await writeFile(join(quotes, 'North.txt'), 'North: $70, including installation');
  await writeFile(join(quotes, 'South.txt'), 'South: $90, installation extra');
  const linked = await request.post(`/api/workspaces/${ws.id}/directories`, {
    data: { name: 'Quotes', path: quotes }
  });
  expect(linked.ok(), await linked.text()).toBeTruthy();
  await assistant.send(compare);
  await background.click();
  const card = page.locator('.chat-delegation').last();
  await card.getByLabel('Workspace').selectOption(ws.id);
  await card.getByLabel('Agent').selectOption({ label: 'Mira' });
  await card.getByLabel('Outcome').fill('Compare the quotes including installation.');
  await card.getByLabel('Read from').selectOption({ label: 'Quotes' });
  await card.getByLabel('North.txt').check();
  await card.getByLabel('South.txt').check();
  await page.locator('#personalAssistantInput').fill('An unsent thought');
  const start = card.getByRole('button', { name: 'Start work' });
  await expect(start).toBeEnabled();
  await shot('02-review');
  await start.click();
  await expect(card.getByRole('link', { name: 'Open ticket' })).toBeVisible();
  await expect(page.locator('#personalAssistantInput')).toHaveValue('An unsent thought');
  expect(await taskCount(request, ws.id)).toBe(1);
  await expect
    .poll(
      async () => (await (await request.get(`/api/workspaces/${ws.id}/runs`)).json()).runs?.length
    )
    .toBe(1);
  const tasks = async () =>
    (await (await request.get(`/api/orchestration/tasks?workspace_id=${ws.id}`)).json()).tasks;
  await expect.poll(async () => (await tasks())[0].result).toContain('North costs $20 less');
  await shot('02-saved');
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
  expect(await taskCount(request, ws.id)).toBe(1);
});
