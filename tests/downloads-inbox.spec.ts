import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { demoHome, json, requireMailroomDemo } from './helpers/downloads-mailroom';
import { installLocalCdn } from './helpers/offline-cdn';

requireMailroomDemo();
const evidence = 'tasks/evidence-downloads-inbox-redesign';
const filenames = [
  'Proposal v1.txt',
  'Proposal v2.txt',
  'IMG_1201.jpg',
  'IMG_1202.jpg',
  'Proof.pdf',
  'Proof (1).pdf',
  'Mix.wav',
  'Mix copy.wav',
  'Invoice.pdf',
  'Setup.dmg',
  'Archive.zip',
  'Readme.md',
  'Ticket.txt',
  'Song.mp3'
];

async function desk(page: Page) {
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  const folders = ['Projects', 'Records'];
  for (const name of ['Downloads', ...folders]) mkdirSync(join(home, name), { recursive: true });
  const originals = filenames.map(name => name.replace(' (1)', ''));
  filenames.forEach((name, i) => writeFileSync(join(src, name), originals[i], { flag: 'wx' }));
  const unchanged = () =>
    filenames.forEach((name, i) =>
      expect(readFileSync(join(src, name), 'utf8')).toBe(originals[i])
    );
  const post = async (url: string, data: unknown) => json(await page.request.post(url, { data }));
  const { folder } = await post('/api/workspaces', { name: 'Inbox desk', blank: true });
  const base = `/api/workspaces/${folder.id}/directories`;
  const link = async (name: string) =>
    (await post(base, { path: join(home, name), name })).directory;
  const directory = await link('Downloads');
  for (const name of folders) await link(name);
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  await page.goto(`/workspaces/${folder.folder_slug}?mode=map`);
  const station = page.locator(`[data-cmd-hq-station="folder:${directory.id}"]:visible`).first();
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const capture = (name: string) =>
    page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  const button = (name: string) => room.getByRole('button', { name, exact: true });
  const select = (name: string) =>
    room.getByRole('checkbox', { name: 'Select ' + name, exact: true });
  return { home, src, unchanged, station, room, capture, button, select };
}

test('select, filter and preview a snapshot without sorting on disk', async ({ page }) => {
  const { src, unchanged, station, room, capture, select } = await desk(page);
  const requests: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && /directories\//.test(r.url()))
      requests.push(r.url().split('/').pop()!);
  });
  await station.press('Enter');
  await expect(room).toContainText('14 files · 4 groups');
  await capture('desk');
  await room.getByRole('button', { name: /Proposal.txt/ }).click();
  await select('group Proposal.txt').check();
  await select('Proposal v1.txt').uncheck();
  const file = room.getByRole('button', { name: /Proposal v1.txt/ });
  await file.press('Enter');
  await expect(room.locator('.dm-preview pre')).toHaveText('Proposal v1.txt');
  await capture('preview');
  await page.keyboard.press('Escape');
  await expect(file).toBeFocused();
  await room.getByLabel('File type').selectOption('Photos');
  await select('all visible').check();
  await expect(room).toContainText('3 selected · 1 hidden');
  writeFileSync(join(src, 'IMG_1203.jpg'), 'new', { flag: 'wx' });
  await expect(room).toContainText('2 files · 1 group');
  await capture('filtered');
  await room.getByRole('button', { name: 'Refresh' }).click();
  await expect(room).toContainText('15 files');
  await expect(room).toContainText('0 selected');
  await room.getByLabel('Search filenames').fill('Setup');
  await room.getByRole('button', { name: /Setup.dmg/ }).click();
  await expect(room).toContainText('Preview unavailable');
  await capture('unsupported');
  unchanged();
  expect(requests).toEqual(['preview']);
});

test('manual mixed review includes hidden files, cancels, and restores after reload', async ({
  page
}) => {
  const { unchanged, station, room, capture, select, button } = await desk(page);
  await station.press('Enter');
  await select('group Proof.pdf').check();
  await button('Compare').click();
  await expect(room).toContainText('Identical contents');
  await capture('compare');
  await page.keyboard.press('Escape');
  await button('Clear').click();
  await select('group Mix.wav').check();
  await button('Compare').click();
  await expect(room).toContainText('Different contents');
  await page.keyboard.press('Escape');
  await button('Clear').click();
  await select('Setup.dmg').check();
  await select('Readme.md').check();
  await room.getByLabel('Search filenames').fill('Invoice');
  await select('all visible').check();
  await button('Move to Trash…').click();
  await expect(room).toContainText('2 hidden by filters');
  await room.getByLabel('Browse destinations').selectOption({ label: 'Projects' });
  await room.getByLabel('Destination for Invoice.pdf').selectOption({ label: 'Projects' });
  await room.getByLabel('Destination for Readme.md').selectOption({ label: 'Keep here' });
  await capture('manual');
  await button('Review changes').click();
  await expect(button('Confirm including Trash')).toBeVisible();
  for (const name of ['Setup.dmg', 'Readme.md', 'Invoice.pdf'])
    await expect(room).toContainText(name);
  await capture('mixed-confirm');
  await button('Cancel').click();
  unchanged();
  await button('Review changes').click();
  await button('Confirm including Trash').click();
  await expect(room).toContainText('1 moved · 1 kept · 1 trashed');
  await expect(room).toContainText('11 remaining');
  await capture('manual-receipt');
  await page.reload();
  await station.press('Enter');
  await button('History').click();
  await button('Undo batch').click();
  await expect(room).toContainText('14 remaining');
  await expect(button('Undo batch')).toHaveCount(0);
  unchanged();
  await capture('manual-undo');
});
