import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { demoHome, evidence, json, requireMailroomDemo } from './helpers/downloads-mailroom';
import { installLocalCdn } from './helpers/offline-cdn';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { filingWorkspace } from './helpers/filing-workspace';

requireMailroomDemo();

test('an authorized Downloads Manager sends only the confirmed PDF and can undo it after reopening', async ({
  page,
  request
}) => {
  const home = await demoHome(page);
  const root = join(home, 'Downloads');
  const to = join(home, 'Acme');
  mkdirSync(root, { recursive: true });
  mkdirSync(to);
  const first = 'client-proof.pdf',
    second = 'second-proof.pdf';
  for (const file of [first, second]) {
    writeFileSync(join(root, file), 'synthetic ' + file, { flag: 'wx' });
    const old = new Date(Date.now() - 86400000);
    utimesSync(join(root, file), old, old);
  }
  const post = async (url: string, data: unknown) => json(await request.post(url, { data }));
  await installLocalCdn(page);
  await freshGuidedHQ(request);
  // Satisfy the disposable hire card. The metadata scan requires no inference.
  await post('/api/settings/system-model', { provider: 'ollama', model: 'ori-synthetic-model' });
  const agents = '/api/personal-assistant/folder-agent';
  const { card } = await post(agents + '/choose', { chip: 'downloads' });
  const { folder_agent: manager } = await post(agents + '/start', {
    choice_token: card.choice_token
  });
  await expect
    .poll(
      async () =>
        (await json(await request.get(agents + '/' + manager.workspace_id))).folder_agent.state
    )
    .toBe('reported');
  const ws = '/api/workspaces/' + manager.workspace_id;
  const base = ws + '/file-janitor';
  const { downloads_directory_id: link } = await json(await request.get(ws));
  expect(link).toBeTruthy();
  const station = page.locator(`[data-cmd-hq-station="folder:${link}"]:visible`).first();
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const button = (name: string) => room.getByRole('button', { name, exact: true });
  const open = async () => {
    await page.goto(manager.route + '?mode=map');
    await station.click();
    await expect(room.getByRole('heading', { name: 'Inbox' })).toBeVisible();
  };
  const review = async (name: string) => room.locator('.dm-item').filter({ hasText: name }).click();
  await page.goto(manager.route + '?mode=details');
  const overview = page.locator('[data-interior="downloads"]');
  const inbox = overview.locator('[data-interior-action="open"]');
  await expect(overview).toContainText('2 loose files');
  await inbox.press('Enter');
  await expect(room).toContainText('2 loose files');
  await page.screenshot({ path: 'tasks/evidence-downloads-inbox-redesign/overview.png' });
  await page.keyboard.press('Escape');
  await expect(inbox).toBeFocused();
  await open();
  await review(first);
  await expect(room.getByRole('link', { name: /Open Filing/ })).toBeVisible();
  await expect(button('Send to Acme')).toHaveCount(0);
  expect((await json(await request.get(base + '?review=downloads'))).status.downloads_review).toBe(
    'install'
  );
  await post(ws + '/capabilities/file-janitor/install', { source: 'in-place' });
  await post(base + '/setup?review=downloads', {});
  const receiver = await filingWorkspace(request, 'Acme', to, 'Acme');
  const { connections } = await post(base + '/connections', {
    receiver_workspace_id: receiver.id,
    kinds: ['documents']
  });
  const connection = connections.sends_to[0].id;
  await post(base + '/scan', {});
  await open();
  await review(first);
  await button('Send to Acme').click();
  const dialog = page.getByRole('dialog', { name: /Send .* to Acme\?/ });
  await expect(dialog).toContainText('top level of Acme');
  await dialog.screenshot({ path: join(evidence, 'filing-preview.png') });
  expect(existsSync(join(root, first))).toBe(true);
  await dialog.getByRole('button', { name: 'Confirm send' }).click();
  await expect(room).toContainText('Sent to the top level of Acme');
  expect(readFileSync(join(to, first), 'utf8')).toBe('synthetic ' + first);
  expect(existsSync(join(root, first))).toBe(false);
  expect(existsSync(join(root, second))).toBe(true);
  await room.screenshot({ path: join(evidence, 'filing-sent.png') });
  await open();
  await button('History').click();
  await expect(button('Undo send')).toBeVisible();
  await room.screenshot({ path: join(evidence, 'filing-history.png') });
  await button('Undo send').click();
  await expect(room).toContainText('Returned to Downloads.');
  expect(readFileSync(join(root, first), 'utf8')).toBe('synthetic ' + first);
  expect(existsSync(join(to, first))).toBe(false);
  await review(second);
  await button('Send to Acme').click();
  await expect(dialog.getByRole('button', { name: 'Confirm send' })).toBeVisible();
  expect(
    (await request.post(receiver.base + '/connections/' + connection + '/turn-off')).ok()
  ).toBeTruthy();
  await dialog.getByRole('button', { name: 'Confirm send' }).click();
  await expect(dialog).toContainText('Nothing was sent');
  await dialog.screenshot({ path: join(evidence, 'filing-disconnected.png') });
  expect(existsSync(join(root, second))).toBe(true);
  expect(existsSync(join(to, second))).toBe(false);
  expect((await json(await request.get(base + '/filings'))).filings).toHaveLength(1);
});
