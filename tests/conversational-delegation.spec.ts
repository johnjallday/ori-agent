import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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
  const shot = (name: string) => page.screenshot({ path: join(evidence, `${name}.png`) });
  const card = page.locator('.chat-delegation').last();
  const contained = async () => {
    await expect(card).toBeVisible();
    expect(
      await card.evaluate(
        node =>
          node.scrollWidth <= node.clientWidth + 1 &&
          node.getBoundingClientRect().right <= window.innerWidth
      )
    ).toBe(true);
  };
  if (process.env.ORI_DELEGATION_PHASE === 'reopen') {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
    const ws = (await listWorkspaces(request)).find(row => row.name === 'Downloads')!;
    await page.goto('/');
    const tile = page.locator(`.ws-map-tile[data-ws-id="${ws.id}"]`);
    await tile.locator('.ws-map-tile-flag.has-chat-work').click();
    const picker = page.getByRole('dialog', { name: 'Work from chat' });
    await expect(picker).toBeVisible();
    await shot('04-picker');
    await picker.getByRole('button', { name: /Friday/ }).click();
    await expect(card).toContainText('Schedule cancelled', { timeout: 20000 });
    await card.locator('summary').filter({ hasText: 'Open result' }).click();
    await expect(card).toContainText('Downloads review');
    await contained();
    await shot('04-restart');
    const tasks = (
      await (await request.get(`/api/orchestration/tasks?workspace_id=${ws.id}`)).json()
    ).tasks;
    expect(tasks).toHaveLength(2);
    expect(tasks.map((t: any) => t.execution_count).sort()).toEqual([1, 2]);
    expect(tasks.some((t: any) => t.next_run || t.schedule)).toBe(false);
    await card.getByRole('link', { name: 'Open ticket' }).click();
    await expect(page.locator('#hubTicketDetailTitle')).toContainText('Friday');
    await page.goto(`/workspaces/${ws.folder_slug}`);
    if (await page.locator('#personalAssistantPanel').isVisible())
      await page.locator('#personalAssistantClose').click();
    await page.locator('[data-cmd-give-work]').click();
    await expect(page.locator('#giveWorkWhat')).toBeVisible();
    await shot('05-give-work');
    await page.locator('[data-give-work-cancel]').click();
    await page.locator('[data-cmd-view-mode="tickets"]').click();
    await page.locator('#hubTicketsViewBoard').click();
    await expect(page.locator('.ticket-board-column-title').first()).toHaveText('Backlog');
    await shot('05-backlog');
    expect(await taskCount(request, ws.id)).toBe(2);
    return;
  }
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
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'light'));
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
  await page.getByRole('button', { name: 'Keep chatting' }).press('Enter');
  await expect(page.locator('#personalAssistantInput')).toBeFocused();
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
  await background.press('Enter');
  await expect(card.getByLabel('Outcome')).toBeFocused();
  await card.getByLabel('Workspace').selectOption(ws.id);
  await card.getByLabel('Agent').selectOption({ label: 'Mira' });
  await card.getByLabel('Outcome').fill('Compare the quotes including installation.');
  await card.getByLabel('Read from').selectOption({ label: 'Quotes' });
  await card.getByLabel('North.txt').check();
  await card.getByLabel('South.txt').check();
  await page.locator('#personalAssistantInput').fill('An unsent thought');
  const start = card.getByRole('button', { name: 'Start work' });
  await expect(start).toBeEnabled();
  await contained();
  await shot('02-review');
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await contained();
  await start.scrollIntoViewIfNeeded();
  await shot('05-mobile-review');
  await page.setViewportSize(desktop);
  let lost = false;
  await page.route('**/api/chat/delegation', async route => {
    if (!lost && route.request().postDataJSON().action === 'confirm') {
      const changed = await route.fetch({
        postData: { ...route.request().postDataJSON(), brief: 'Unreviewed change' }
      });
      expect(changed.status()).toBe(409);
      expect(await taskCount(request, ws.id)).toBe(0);
      const saved = await route.fetch();
      expect(saved.ok(), await saved.text()).toBeTruthy();
      const replay = await route.fetch();
      expect((await replay.json()).ticket).toBe((await saved.json()).ticket);
      lost = true;
      return route.abort('failed');
    }
    return route.continue();
  });
  await start.click();
  const check = card.getByRole('button', { name: 'Check saved work' });
  await expect(check).toBeFocused();
  await shot('05-lost-response');
  await check.press('Enter');
  expect(lost).toBe(true);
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
  await page.locator('#personalAssistantInput').fill('');
  await page.locator('#personalAssistantClose').click();
  await page.reload();
  const tile = page.locator(`.ws-map-tile[data-ws-id="${ws.id}"]`);
  await expect(tile).toHaveAccessibleName(/press B for work from chat/, { timeout: 20000 });
  await expect(tile.locator('.ws-map-tile-status')).toHaveText('Finished', { timeout: 20000 });
  await expect(tile.locator('.ws-map-tile-status')).toBeVisible();
  await shot('04-map');
  const pos = await tile.boundingBox();
  await tile.press('b');
  await expect(page.locator('#personalAssistantPanel')).toBeVisible();
  await card.locator('summary').filter({ hasText: 'Open result' }).click();
  await expect(card).toContainText('North costs $20 less');
  await shot('04-result');
  await page.locator('#personalAssistantClose').click();
  expect((await tile.boundingBox())?.x).toBeCloseTo(pos!.x, 0);
  expect((await tile.boundingBox())?.y).toBeCloseTo(pos!.y, 0);
  expect(await taskCount(request, ws.id)).toBe(1);
  expect((await (await request.get(`/api/workspaces/${ws.id}/runs`)).json()).runs).toHaveLength(1);
  const inbox = join(sandbox!, 'Downloads');
  await mkdir(inbox, { recursive: true });
  const sample = join(inbox, 'Original.txt');
  await writeFile(sample, 'Keep this safe');
  const access = await request.post(`/api/workspaces/${ws.id}/directories`, {
    data: { name: 'Downloads', path: inbox }
  });
  expect(access.ok(), await access.text()).toBeTruthy();
  const directory = (await access.json()).directory.id;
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
  await page.getByRole('button', { name: 'Review schedule', exact: true }).click();
  await expect(card.getByRole('combobox', { name: 'Day', exact: true })).toHaveValue('5');
  const schedule = card.getByRole('button', { name: 'Schedule review', exact: true });
  await expect(schedule).toBeEnabled();
  await expect(card).toContainText('Next:');
  await contained();
  await shot('03-friday');
  await page.setViewportSize({ width: 390, height: 844 });
  await contained();
  await schedule.scrollIntoViewIfNeeded();
  await shot('05-mobile-schedule');
  await page.setViewportSize(desktop);
  await schedule.click();
  const recurring = async () => (await tasks()).find((t: any) => t.schedule);
  await expect(card).toContainText('Scheduled');
  expect((await recurring()).execution_count || 0).toBe(0);
  test.setTimeout(360000);
  const change = async () => {
    await card.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(card).toContainText('Schedule paused');
    await shot('03-paused');
    await card.getByRole('button', { name: 'Edit schedule' }).click();
    await card.getByLabel('Repeat').selectOption('daily');
    await card.getByLabel('Time zone').fill('UTC');
    await card
      .getByLabel('Time', { exact: true })
      .fill(new Date(Date.now() + 70000).toISOString().slice(11, 16));
    await card.getByRole('button', { name: 'Save schedule' }).click();
    await card.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(card).toContainText('Scheduled');
  };
  await change();
  await expect
    .poll(async () => (await recurring()).result, { timeout: 150000, intervals: [2000] })
    .toContain('Downloads review');
  expect(await readFile(sample, 'utf8')).toBe('Keep this safe');
  await expect(card).toContainText('Finished', { timeout: 20000 });
  await card.locator('summary').filter({ hasText: 'Open result' }).click();
  await expect(card).toContainText('Downloads review');
  await shot('04-report');
  await change();
  expect(
    (await request.delete(`/api/workspaces/${ws.id}/directories/${directory}`)).ok()
  ).toBeTruthy();
  await expect
    .poll(async () => (await recurring()).status, { timeout: 150000, intervals: [2000] })
    .toBe('failed');
  expect((await recurring()).execution_history).toHaveLength(2);
  expect(await readFile(sample, 'utf8')).toBe('Keep this safe');
  await page.reload();
  await assistant.open();
  await expect(card).toContainText('Failed', { timeout: 20000 });
  await card.locator('summary').filter({ hasText: 'Open result' }).click();
  await expect(card).toContainText('Downloads review');
  await shot('04-revoked');
  await card.getByRole('button', { name: 'Cancel schedule' }).click();
  await expect(card).toContainText('Schedule cancelled');
  expect(await recurring()).toBeUndefined();
  expect(await taskCount(request, ws.id)).toBe(2);
  await shot('03-cancelled');
});
