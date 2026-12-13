import { expect, test } from '@playwright/test';
import { readFile, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// scripts/e2e-fresh.sh --sandbox-env HQ_REVIEW_SANDBOX tests/hq-review-next.spec.ts -- --workers=1
// No provider, folder grants or response stubs. The second writer uses the
// ordinary follow-up edit API while the original tab has a confirmation open.
test('a linked decision stays one decision through a stale confirmation and a revisit', async ({
  page,
  request
}) => {
  const sandbox = process.env.HQ_REVIEW_SANDBOX;
  test.skip(!sandbox, 'requires a fresh isolated demo server');
  const home = await realpath(sandbox!);
  expect(basename(home)).toMatch(/^ori-(?:demo|e2e)\./);
  expect((await readFile(join(home, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath(process.cwd())}`
  );
  const get = async (path: string) => (await request.get(path)).json();
  const post = async (path: string, data: unknown) => {
    const response = await request.post(path, { data });
    expect(response.ok(), `${path}: ${response.status()}`).toBeTruthy();
    return response.json();
  };
  expect((await get('/api/settings/workspace-root')).default_workspace_root).toBe(
    join(home, 'Ori Workspaces')
  );
  const path = await freshGuidedHQ(request);
  await post('/api/personal-hq/first-visit-state', { state: 'done' });
  const hq = (await get('/api/personal-hq/status')).status.workspace_id;
  const review = () => get(`/api/personal-hq/review?workspace_id=${encodeURIComponent(hq)}`);
  const ticketPath = `/api/workspaces/${encodeURIComponent(hq)}/tickets`;
  const tickets = async () => (await get(ticketPath)).tickets;
  const base = '/api/personal-hq/followups';
  const { followup } = await post(base, { category: 'needs_decision', title: 'Renew insurance' });
  const due = new Date(Date.now() + 86400000).toISOString();
  const edit = (title: string) => post(`${base}/edit`, { id: followup.id, title, due_at: due });
  await edit(followup.title);
  await post(`${base}/ticket`, { id: followup.id, workspace_id: hq });
  const [linked] = await tickets();
  expect(linked.title).toBe(followup.title);
  const change = await request.patch(`${ticketPath}/${linked.id}`, {
    data: { due_date: due, version: linked.version }
  });
  expect(change.ok()).toBeTruthy();
  const before = await tickets();
  expect(before).toHaveLength(1);
  expect((await review()).rows).toHaveLength(1);
  await installLocalCdn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${path}?mode=map`);
  const strip = page.locator('[data-hq-review-strip]');
  const next = strip.getByRole('button', { name: 'Review next' });
  const dialog = page.getByRole('dialog', { name: 'Review next' });
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  await expect(strip).toContainText('Due tomorrow');
  await expect(page.locator('#personalAssistantPanel')).toBeHidden();
  await next.focus();
  await page.keyboard.press('Enter');
  await button('Snooze').click();
  await edit('Updated insurance');
  await button('Confirm snooze').click();
  await expect(dialog).toContainText('Could not verify');
  await button('Check again').click();
  await expect(dialog).toContainText('Updated insurance');
  await button('Skip').click();
  await expect(dialog).toBeHidden();
  await expect(next).toBeFocused();
  await page.reload();
  await expect(next).toBeVisible();
  await expect(strip).not.toContainText('Due tomorrow');
  await next.click();
  await button('Snooze').click();
  await button('Confirm snooze').click();
  await expect(dialog).toBeHidden();
  await expect(next).toBeHidden();
  expect(await review()).toMatchObject({ rows: [], partial: false });
  expect(await tickets()).toEqual(before);
});
