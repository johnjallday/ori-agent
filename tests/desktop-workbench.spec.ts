import { expect, test } from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';
import { installLocalCdn } from './helpers/offline-cdn';

// Two phases against one deliberately preserved wt demo sandbox. Never seed
// an existing Desktop or run against a server with a different HOME.
const sandbox = process.env.ORI_DESKTOP_DEMO;
test.skip(!sandbox || process.platform !== 'darwin', 'needs a fresh, disposable macOS wt demo');

test('Desktop cleanup, disconnection, Undo and retained choices', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(90000);
  const root = realpathSync(sandbox!);
  expect(basename(root)).toMatch(/^ori-demo\.[\w-]+$/);
  expect(root).not.toBe(realpathSync(homedir()));
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  expect(new URL(baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  const settings = await (await request.get('/api/settings/workspace-root')).json();
  expect(settings.default_workspace_root).toBe(join(root, 'Ori Workspaces'));
  expect(['', settings.default_workspace_root]).toContain(settings.effective_workspace_root);
  const desk = join(root, 'Desktop');
  const docs = join(root, 'Documents');
  const downloads = join(root, 'Downloads');
  const evidence = 'tasks/evidence-desktop-workbench';
  mkdirSync(evidence, { recursive: true });
  const shot = (name: string) =>
    page.screenshot({ path: join(evidence, `${name}.png`), animations: 'disabled' });
  const post = async (path: string, data: object) => {
    const r = await request.post('/api/' + path, {
      data,
      headers: { Origin: new URL(baseURL!).origin }
    });
    expect(r.ok(), await r.text()).toBeTruthy();
    return r.json();
  };
  const create = async (name: string, anchor_path: string) =>
    (await post('workspaces', { name, blank: true, create_template_agents: true, anchor_path }))
      .folder;
  const link = async (owner: string, path: string, access = 'write') => {
    const { selection_token } = await post('folder-picker/select-path', {
      workspace_id: owner,
      path
    });
    const { directory } = await post(`workspaces/${owner}/directories`, {
      name: basename(path),
      selection_token,
      access
    });
    expect(directory.access).toBe(access);
    return directory.id;
  };
  const shots = Array.from(
    { length: 15 },
    (_, i) => `Screenshot 2025-01-01 at 09.00.${String(i).padStart(2, '0')}.png`
  );
  const pdfs = ['Statement.pdf', 'Schedule.pdf'];
  const song = join(desk, 'Night Drive', 'Night Drive.rpp');
  const mix = (location: string) => join(location, 'Exports', 'mix.wav');
  const bench = page.locator('dialog.desktop-bench');
  const button = (name: string) => bench.getByRole('button', { name, exact: true });
  const status = bench.locator('header strong');
  const station = page
    .locator('[data-cmd-hq-station^="folder:"]:visible')
    .filter({ hasText: 'Desktop' });
  async function enter() {
    await expect(station).toHaveCount(1);
    await station.focus();
    await page.keyboard.press('Enter');
    await expect(bench).toBeVisible();
    await expect(status).not.toHaveText('Checking…');
  }
  const folders = () => bench.getByRole('button', { name: /^Review folders/ }).click();
  const protectedSong = async () => {
    await expect(bench.getByText('Night Drive', { exact: true })).toBeVisible();
    await expect(bench.getByText(/Protected · used by a workspace/)).toBeVisible();
    await expect(button('Review Night Drive')).toHaveCount(0);
    expect(readFileSync(song, 'utf8')).toBe('song fixture');
  };
  await installLocalCdn(page);
  const url = '/workspaces/workbench?mode=map';
  if (process.env.ORI_DESKTOP_RESTART === '1') {
    expect(realpathSync(desk)).toBe(desk);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
    await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
    await page.goto(url);
    await enter();
    await expect(status).toHaveText('Clear');
    await expect(bench.locator('.desktop-manager')).toHaveCSS('animation-name', 'none');
    await expect(page.locator('html')).toHaveAttribute('data-bs-theme', 'dark');
    await button('Kept (1)').click();
    await expect(bench).toContainText(shots[0]);
    await shot('restart-kept');
    await button('Back').click();
    await folders();
    await protectedSong();
    await shot('restart-protected');
    await page.keyboard.press('Escape');
    await expect(station).toBeFocused();
    writeFileSync(
      join(desk, 'Screenshot 2026-01-01 at 11.12.13.png'),
      readFileSync(join(desk, shots[0])),
      { flag: 'wx' }
    );
    await enter();
    await expect(status).toHaveText('In use');
    await expect(bench).not.toContainText('Trash');
    await expect(bench).not.toContainText('Review cleanup');
    expect(await bench.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await shot('recent-mobile-dark');
    await button('Back to map').click();
    await expect(station).toContainText('In use');
    return;
  }
  for (const path of [desk, docs, downloads]) mkdirSync(path);
  await post('onboarding/skip', {});
  await post('settings/workspace-root', { workspace_root: '' });
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
  for (const name of shots) {
    const path = join(desk, name);
    writeFileSync(path, png);
    utimesSync(path, 1000000000, 1000000000);
  }
  for (const name of pdfs) {
    writeFileSync(join(desk, name), name);
    utimesSync(join(desk, name), 1000000000, 1000000000);
  }
  mkdirSync(join(desk, 'Exports'));
  writeFileSync(mix(desk), 'mix fixture');
  for (const path of [mix(desk), join(desk, 'Exports')]) utimesSync(path, 1000000000, 1000000000);
  mkdirSync(join(desk, 'Night Drive'));
  writeFileSync(song, 'song fixture');
  await create('Night Drive', join(desk, 'Night Drive'));
  const ws = await create('Workbench', desk);
  const documents = await link(ws.id, docs);
  await link(ws.id, downloads);
  await page.goto(url);
  await expect(station).toContainText('Needs attention');
  const mailroom = page
    .locator('[data-cmd-hq-station^="folder:"]:visible')
    .filter({ hasText: 'Downloads' });
  await expect(mailroom).toContainText('No loose files');
  await mailroom.press('Enter');
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  await expect(room).toContainText('No loose files');
  await expect(bench).toHaveCount(0);
  await shot('acceptance-mailroom');
  await page.keyboard.press('Escape');
  await expect(mailroom).toBeFocused();
  // Measure the saved map position, not the page's animated entrance transform.
  const position = () =>
    station.evaluate(el => [
      el.style.getPropertyValue('--station-x'),
      el.style.getPropertyValue('--station-y'),
      window.scrollX,
      window.scrollY
    ]);
  await page.evaluate(() => window.scrollTo({ top: 100, behavior: 'instant' }));
  const start = await position();
  const original = await station.elementHandle();
  expect(start[0]).not.toBe('');
  expect(start[3]).toBeGreaterThan(0);
  await enter();
  await expect(bench.locator('.desktop-manager')).toHaveCSS('animation-name', 'desk-check');
  await expect(bench).toContainText('Screenshots older than 30 minutes15');
  await expect(bench).toContainText('Untouched for two weeks3');
  await shot('acceptance-summary');
  await button('Later').click();
  await expect(station).toBeFocused();
  expect(readdirSync(desk).sort()).toEqual([...shots, ...pdfs, 'Exports', 'Night Drive'].sort());
  expect(readdirSync(docs)).toEqual([]);
  await enter();
  await button('Review cleanup').click();
  await bench.getByLabel(shots[0]).check();
  await button('Keep on Desktop').click();
  await button('Confirm: Keep on Desktop').click();
  await expect(button('Kept (1)')).toBeVisible();
  await button('Review cleanup').click();
  await button('Select all Screenshots').click();
  await expect(bench.locator('input:checked')).toHaveCount(14);
  await shot('acceptance-selection');
  await button('Send to Trash').click();
  await expect(bench.locator('li')).toHaveCount(14);
  await shot('acceptance-trash');
  await button('Confirm: Send to Trash').click();
  await expect(bench).toContainText('Moved 14 items');
  expect(readdirSync(join(root, '.Trash')).sort()).toEqual(shots.slice(1));
  await button('Review cleanup').click();
  await button('Select all Untouched for two weeks').click();
  await button('Move to…').click();
  await button('Documents').click();
  await button('Confirm: Move to Documents').click();
  await expect(bench).toContainText('Moved 2 items');
  for (const name of pdfs) expect(readFileSync(join(docs, name), 'utf8')).toBe(name);
  const reviewExports = async () => {
    await folders();
    await protectedSong();
    await button('Review Exports').click();
    await expect(bench).toContainText('mix.wav');
    await expect(button('Send to Trash')).toHaveCount(0);
    await button('Move to…').click();
    await button('Documents').click();
    await expect(button('Confirm: Move to Documents')).toBeVisible();
  };
  await reviewExports();
  await shot('acceptance-folder-preview');
  const removed = await request.delete(`/api/workspaces/${ws.id}/directories/${documents}`);
  expect(removed.ok()).toBeTruthy();
  await button('Confirm: Move to Documents').click();
  await expect(bench).toContainText('disconnected');
  await expect(button('Undo')).toHaveCount(0);
  await shot('acceptance-disconnected');
  expect(readFileSync(mix(desk), 'utf8')).toBe('mix fixture');
  expect(existsSync(mix(docs))).toBe(false);
  await link(ws.id, docs);
  await button('Back to map').click();
  await enter();
  for (let pass = 0; pass < 2; pass++) {
    await reviewExports();
    await button('Confirm: Move to Documents').click();
    await expect(status).toHaveText('Clear');
    expect(readFileSync(mix(docs), 'utf8')).toBe('mix fixture');
    if (!pass) {
      await button('Undo').click();
      await expect(bench).toContainText('Put back 1 item');
      expect(readFileSync(mix(desk), 'utf8')).toBe('mix fixture');
      await shot('acceptance-undo');
    }
  }
  expect(readdirSync(desk).sort()).toEqual(['Night Drive', shots[0]]);
  await shot('acceptance-clear');
  await button('Back to map').click();
  await expect(station).toBeFocused();
  await expect(station).toContainText('Clear');
  expect(await position()).toEqual(start);
  expect(await original.evaluate(node => node === document.activeElement)).toBe(true);
  await shot('acceptance-map');
  writeFileSync(join(downloads, 'sample.txt'), 'Download preview', { flag: 'wx' });
  await enter();
  await button('Open Files').click();
  const files = page.locator('#workspace-files-view');
  await expect(files).toBeVisible();
  await expect(files).toContainText(shots[0]);
  const item = (name: string) => files.getByRole('treeitem').filter({ hasText: name });
  await expect(item('Documents')).toBeVisible();
  await expect(item(pdfs[0])).toBeVisible();
  await expect(item('Downloads')).toBeVisible();
  await item('sample.txt').click();
  await expect(files.locator('pre')).toHaveText('Download preview');
  await page.mouse.move(0, 0);
  await shot('acceptance-files');

  const linked = await create('Reader', '');
  await link(linked.id, desk, 'read');
  await page.goto(`/workspaces/${linked.folder_slug}?mode=map`);
  await enter();
  await expect(bench).toContainText('Read only.');
  await expect(status).toHaveText('Clear');
  await expect(button('Kept (1)')).toBeVisible();
  await expect(button('Undo')).toHaveCount(0);
  await shot('linked-read-only');
});
