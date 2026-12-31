import { expect, test } from '@playwright/test';
import { dirname, join } from 'node:path';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// ORI_DEMO_SPLIT_PROFILE=1 wt demo. The marker and server must both
// identify the same disposable profile before creating any fixtures.
const sandbox = process.env.ORI_CATEGORIES_SANDBOX;
test.skip(!sandbox, 'Requires an isolated split demo profile');
test.describe.configure({ retries: 0, timeout: 50000 });
test('Home Categories uses only the requested folders', async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(root).toMatch(/\/ori-demo\.[^/]+$/);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  const paths = [
    'Documents/Tax Returns/receipt.pdf',
    'Documents/Demos/mix.wav',
    'Documents/Releases/list.txt',
    'Desktop/Studio/session.rpp',
    'Desktop/Client/go.mod',
    'Desktop/Unknown/list.txt',
    'Downloads/Private/hidden.mp3'
  ];
  const pa = async () =>
    (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  if ((await pa()).state === 'needs_hire') {
    for (const name of paths) {
      const dir = dirname(join(home, name));
      mkdirSync(dir, { recursive: true });
      expect(realpathSync(dir)).toBe(dir);
      writeFileSync(join(home, name), 'unchanged', { flag: 'wx' });
    }
    await freshGuidedHQ(request);
  }
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1366, height: 900 });
  const shot = async (name: string) =>
    page.screenshot({
      path: join('tasks/evidence-home-categories', name + '.png'),
      animations: 'disabled'
    });
  const panel = page.locator('dialog.home-categories[open]');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const scans: string[] = [];
  page.on('request', r => {
    if (/\/(everyday-folders|home-categories)$/.test(r.url()) && r.postDataJSON().action === 'scan')
      scans.push(r.url());
  });
  await page.goto('/?view=map');
  const open = async () => {
    await button('First steps').click();
    await button('Categories').click();
    await expect(panel).toBeVisible();
  };
  await open();
  await expect(button('Scan once')).toBeDisabled();
  await shot('01-choose');
  await button('Skip for now').click();
  expect(scans).toEqual([]);
  await open();
  for (const name of ['Documents', 'Desktop'])
    await panel.getByLabel(name, { exact: true }).check();
  await button('Scan once').click();
  for (const name of [
    'Music',
    'Software',
    'Tax',
    'Tax Returns',
    'Releases',
    'Unknown',
    'Demos',
    'Studio'
  ])
    await expect(panel).toContainText(name);
  await expect(panel).not.toContainText('Downloads');
  expect(scans).toHaveLength(1);
  await shot('02-scan');
  const category = (name: string) =>
    panel.getByRole('combobox', { name: new RegExp('/' + name + '$') });
  await category('Releases').selectOption('Music');
  await expect(category('Releases')).toHaveValue('Music');
  await button('Undo').click();
  await expect(category('Releases')).toHaveValue('');
  await button('New category').click();
  await panel.getByLabel('Category name').fill('Concerts');
  await button('Save changes').click();
  await button('Rename Concerts').click();
  await panel.getByLabel('Category name').fill('Stage');
  await button('Save changes').click();
  await button('Merge Stage').click();
  await panel.getByLabel('Merge into').selectOption('Music');
  await button('Save changes').click();
  await button('Split Music').click();
  await panel.getByRole('checkbox', { name: /Studio$/ }).check();
  await panel.getByLabel('Category name').fill('Sessions');
  await shot('03-split');
  await button('Save changes').click();
  await expect(category('Studio')).toHaveValue('Sessions');
  await button('Undo').click();
  await expect(category('Studio')).toHaveValue('Music');
  await category('Releases').selectOption('Music');
  await expect(category('Releases')).toHaveValue('Music');
  await expect(category('Unknown')).toHaveValue('');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'dark'));
  await shot('04-narrow');
  await category('Tax Returns').scrollIntoViewIfNeeded();
  await expect(category('Tax Returns')).toBeInViewport();
  await button('Assistant memory').click();
  await expect(panel.locator('input:checked')).toHaveCount(0);
  const music = panel.getByRole('checkbox', { name: 'Music', exact: true });
  await music.check();
  await panel.getByRole('checkbox', { name: /Releases$/ }).check();
  await shot('05-memory');
  await button('Save sharing').click();
  const summary = panel.locator('.hc-memory');
  await expect(summary).toContainText('Releases');
  await expect(summary).not.toContainText('Studio');
  await expect(summary).not.toContainText('Tax');
  await shot('06-approved');
  const done = panel.getByRole('button', { name: 'Done', exact: true });
  await done.click();
  await page.reload();
  await open();
  await expect(category('Releases')).toHaveValue('Music');
  await expect(category('Unknown')).toHaveValue('');
  await expect(summary).toContainText('Releases');
  await button('Assistant memory').click();
  await expect(panel.locator('input:checked')).toHaveCount(2);
  await button('Revoke all').click();
  await expect(summary).toContainText('sharing is off');
  await expect(category('Releases')).toHaveValue('Music');
  await shot('07-revoked');
  await done.click();
  for (const name of paths) expect(readFileSync(join(home, name), 'utf8')).toBe('unchanged');
});
