import { expect, test } from '@playwright/test';
import { readFile, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { installLocalCdn } from './helpers/offline-cdn';
import { listWorkspaces, seedHiredAssistant } from './helpers/operate-ori';

test('progression never offers or fulfills a retired HQ purchase', async ({ page, request }) => {
  const sandbox = process.env.ORI_FILING_EXPANSION_SANDBOX;
  test.skip(!sandbox, 'Requires a fresh isolated demo server');
  expect(basename(await realpath(sandbox!))).toMatch(/^ori-/);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath(process.cwd())}`
  );
  await installLocalCdn(page);
  await seedHiredAssistant(request, 'retired-purchase');
  const before = (await listWorkspaces(request)).map(ws => ws.id);
  const data = { request_id: randomUUID(), cost: 7, creative: false };
  for (const body of [data, data, { check_only: true }]) {
    const response = await request.post('/api/economy/filing-expansion', { data: body });
    expect(response.status()).toBe(410);
  }
  expect((await listWorkspaces(request)).map(ws => ws.id)).toEqual(before);
  const progression = await request.get('/api/progression');
  expect(progression.ok()).toBeTruthy();
  expect(await progression.json()).not.toHaveProperty('filing_expansion');
  await page.goto('/');
  await page.locator('#cockpitQuestsToggle').press('Enter');
  const quests = page.locator('#cockpitQuestsFlyout');
  await expect(quests).toBeVisible();
  await expect(quests).not.toContainText(/Filing|Curator/);
  await expect(page.locator('[data-role="filing-expansion"]')).toHaveCount(0);
});
