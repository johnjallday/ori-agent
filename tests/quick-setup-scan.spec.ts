import { findMyProjects } from './helpers/project-discovery';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { json } from './helpers/downloads-mailroom';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// Quick setup's look across the home folder. Every journey needs its own fresh
// isolated demo, with the home apart from Ori's data:
//   ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh --sandbox-env ORI_QUICK_SCAN_SANDBOX \
//     tests/quick-setup-scan.spec.ts -- -g 'acceptance'
// 'restart' runs in the sandbox 'acceptance' left behind: --sandbox <its path>.
const sandbox = process.env.ORI_QUICK_SCAN_SANDBOX;
test.skip(!sandbox, 'Needs a fresh isolated demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 120000 });

const evidence = 'tasks/evidence-mac-look-workspaces';
const mac = process.platform === 'darwin';
const QUESTION = mac ? 'Let Ori look at your Mac?' : 'Let Ori look at your computer?';

function owned() {
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  return join(root, 'home');
}

function seed(home: string, ...paths: string[]) {
  for (const path of paths) {
    const full = join(home, path);
    mkdirSync(path.endsWith('/') ? full : dirname(full), { recursive: true });
    if (!path.endsWith('/')) writeFileSync(full, 'unchanged', { flag: 'wx' });
  }
}

async function hq(page: Page, home: string) {
  const settings = await json(await page.request.get('/api/settings/workspace-root'));
  expect(settings.default_workspace_root).toBe(join(home, 'Ori Workspaces'));
  mkdirSync(evidence, { recursive: true });
  await freshGuidedHQ(page.request);
}

async function quickSetup(page: Page) {
  page.setDefaultTimeout(10000);
  await installLocalCdn(page);
  await page.goto('/');
  return open(page);
}

async function open(page: Page) {
  await findMyProjects(page);
  const card = page.locator('#everydayFolders');
  await expect(card.locator('h3')).toHaveText(QUESTION);
  const button = (name: string) => card.getByRole('button', { name, exact: true });
  const row = (name: string) =>
    card.locator('.everyday-folder', { has: page.locator('strong', { hasText: name }) });
  return { card, button, row };
}

const listed = (card: Locator) =>
  expect(card.locator('h3')).toHaveText('Add folders to your map', { timeout: 30000 });

async function shots(page: Page, name: string) {
  const card = page.locator('#everydayFolders');
  const before = page.viewportSize()!;
  // Tall enough that the drawer does not cut the card short.
  for (const [size, width] of [
    ['wide', 1440],
    ['narrow', 360]
  ] as const)
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: 2800 });
      await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
      expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await card.screenshot({ path: join(evidence, `${name}-${size}-${theme}.png`) });
    }
  await page.setViewportSize(before);
}

async function accessible(page: Page) {
  await page.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js' });
  expect(
    await page.evaluate(async () =>
      (
        await (window as any).axe.run('#everydayFolders', {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }
        })
      ).violations.map((v: any) => v.id)
    )
  ).toEqual([]);
}

const workspaces = async (page: Page) =>
  (await json(await page.request.get('/api/workspaces'))).workspaces as any[];

const saved = (home: string, slug: string) =>
  JSON.parse(readFileSync(join(home, 'Ori Workspaces', slug, 'workspace.json'), 'utf8'));

function actions(page: Page) {
  const sent: any[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/everyday-folders')) sent.push(r.postDataJSON());
  });
  return sent;
}

test('acceptance: the question, the list, the adds, and Already connected', async ({ page }) => {
  const home = owned();
  seed(
    home,
    'Documents/letter.txt',
    'Downloads/file.txt',
    'Desktop/shot.png',
    'Beats/First/first.rpp',
    'Beats/Second/second.rpp',
    'Brain/.obsidian/',
    'Brain/note.md',
    'Code/api/go.mod',
    'Taxes 2025/return.pdf',
    'Junk/old.bin'
  );
  await hq(page, home);
  await page.setViewportSize({ width: 1440, height: 900 });
  const sent = actions(page);
  const agents = async () => (await json(await page.request.get('/api/agents'))).agents.length;
  const hired = await agents();

  const { card, button, row } = await quickSetup(page);
  await expect(card).toContainText('No file is opened.');
  await expect(card.locator('input')).toHaveCount(0);
  await accessible(page);
  await shots(page, '1-question');
  // Refusal returns to Home. Quick setup still opens the three by themselves.
  await button('Not now').click();
  await expect(card).toBeHidden();
  await page.getByRole('button', { name: 'Quick setup', exact: true }).press('Enter');
  await expect(card.locator('input:checked')).toHaveCount(3);
  await expect(button('Set up 3 workspaces')).toBeVisible();
  await expect(card).not.toContainText('Found on this');
  await shots(page, '2-not-now');
  await expect(card.getByRole('button', { name: /^Look at my/ })).toHaveCount(0);
  // The home folder itself is still refused through the ordinary chooser.
  await button('Show me a project folder').click();
  const count = (await workspaces(page)).length;
  await page.locator('[data-explore-assisted]').click();
  const typed = page.locator('.folder-path-entry:visible').first();
  await typed.locator('input').fill(home);
  await typed.locator('button').click();
  await expect(typed).toContainText('That is your whole home folder.');
  await page.screenshot({ path: join(evidence, '2b-home-folder-refused.png') });
  expect(await workspaces(page)).toHaveLength(count);
  expect(sent.map(s => s.action)).toEqual(['review', 'review']);

  // Allow.
  await page.reload();
  await open(page);
  await button('Allow').click();
  await listed(card);
  await expect(row('Beats')).toContainText('2 REAPER projects');
  await expect(row('Brain')).toContainText('1 Obsidian vault');
  await expect(row('Code')).toContainText('1 software project');
  await expect(card.locator('.everyday-folder')).toHaveCount(6);
  await expect(card).toContainText('2 folders held nothing Ori recognises.');
  await expect(card).not.toContainText('Taxes');
  await expect(card.locator('input:checked')).toHaveCount(6);
  await accessible(page);
  await shots(page, '3-list');

  await button('Add 6 workspaces').click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(evidence, '4-building.png') });
  await expect(card.locator('h3')).toHaveText('Meet your team', { timeout: 60000 });
  await expect(card.locator('.everyday-role')).toHaveCount(6);
  await expect(card).toContainText('Added: Documents, Downloads, Desktop,');
  await shots(page, '5-added');
  const setup = sent.find(s => s.action === 'setup');
  expect(Object.keys(setup).sort()).toEqual(['action', 'hq', 'scan', 'selected']);
  expect(JSON.stringify(setup)).not.toMatch(/Beats|Brain|Code|\//);
  expect(await workspaces(page)).toHaveLength(count + 6);
  expect(await agents()).toBe(hired);
  const beats = saved(home, 'beats');
  expect(JSON.stringify(beats)).toContain(join(home, 'Beats'));
  expect(beats.agent_instances || []).toEqual([]);
  expect(beats.tasks || []).toEqual([]);
  expect(beats.mcp_bindings).toMatchObject([
    { alias: 'anchor-folder', enabled: false, explicit_access: true }
  ]);
  await button('Maybe later').click();
  await expect(card).toContainText('Beats · Open role');
  await button('Explore my map').click();
  for (const slug of ['documents', 'downloads', 'desktop', 'beats', 'brain', 'code'])
    await expect(page.locator(`.ws-map-tile[data-ws-id="${saved(home, slug).id}"]`)).toBeVisible();
  await page.screenshot({ path: join(evidence, '6-map.png') });

  // A found workspace's page offers nothing Quick setup would refuse.
  await page.goto('/workspaces/beats?mode=details');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(evidence, '7-found-workspace.png') });
  await connected(page, home);
  for (const name of ['Beats', 'Code', 'Taxes 2025', 'Junk'])
    expect(existsSync(join(home, name, 'workspace.json'))).toBe(false);
  expect(readdirSync(join(home, 'Taxes 2025'))).toEqual(['return.pdf']);
});

async function connected(page: Page, home: string) {
  const before = (await workspaces(page)).length;
  const { card, button, row } = await quickSetup(page);
  await button('Allow').click();
  await listed(card);
  for (const name of ['Documents', 'Downloads', 'Desktop', 'Beats', 'Brain', 'Code']) {
    await expect(row(name)).toContainText('Already connected · Open role');
    await expect(row(name).locator('input')).toBeDisabled();
    await expect(row(name).locator('input')).not.toBeChecked();
  }
  await expect(card).toContainText('There is nothing new to add.');
  await expect(card.getByRole('button', { name: /^Add \d/ })).toHaveCount(0);
  expect(await workspaces(page)).toHaveLength(before);
  expect(saved(home, 'beats').name).toBe('Beats');
}

test('restart: the added places still read Already connected', async ({ page }) => {
  const home = owned();
  await page.setViewportSize({ width: 1440, height: 900 });
  await connected(page, home);
  await shots(page, '8-after-restart');
});

test('interrupted: a Stop before the scan starts, and a layout that was not saved', async ({
  page
}) => {
  const home = owned();
  seed(home, 'Documents/', 'Downloads/', 'Desktop/', 'Beats/one.rpp');
  await hq(page, home);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { card, button, row } = await quickSetup(page);
  // The scan's request is still on its way when Stop is pressed.
  const sent: string[] = [];
  let arrive = () => {};
  const held = new Promise<void>(done => (arrive = done));
  await page.route('**/api/personal-assistant/everyday-folders', async route => {
    const { action } = route.request().postDataJSON();
    if (action === 'scan') await held;
    sent.push(action);
    await route.continue();
  });
  await button('Allow').click();
  await button('Stop').click();
  await expect(button('Stopping…')).toBeDisabled();
  await page.waitForTimeout(500);
  expect(sent, 'nothing to stop yet').toEqual([]);
  arrive();
  await listed(card);
  expect(sent).toEqual(['scan', 'stop']);
  await page.unroute('**/api/personal-assistant/everyday-folders');

  await button('Look again').click();
  await expect(row('Beats')).toContainText('1 REAPER project');
  const ticks = card.locator('input:checked');
  for (let left = await ticks.count(); left; left--) await ticks.first().uncheck();
  await row('Beats').locator('input').check();
  // The workspace is saved; its place on the map is not.
  const layout = '**/api/workspace-map/layout*';
  await page.route(layout, route =>
    route.request().method() === 'GET' ? route.continue() : route.abort()
  );
  await button('Add 1 workspace').click();
  await expect(card.locator('h3')).toHaveText('Workspaces saved', { timeout: 20000 });
  await page.reload();
  await open(page);
  await button('Allow').click();
  await listed(card);
  await expect(row('Beats')).toContainText('Already connected');
  await expect(button('Retry layout')).toBeVisible();
  await page.unroute(layout);
  await button('Retry layout').click();
  await expect(card.locator('h3')).toHaveText('Meet your team', { timeout: 20000 });
});

test('recovery: refused, stopped, replaced and stale, by keyboard on a narrow screen', async ({
  page
}) => {
  const home = owned();
  const long = `A ${'very long folder name that goes on '.repeat(6)}end`;
  seed(
    home,
    'Documents/letter.txt',
    'Downloads/Unpacked/go.mod',
    'Desktop/shot.png',
    'Beats/one.rpp',
    'Locked/two.rpp',
    `${long}/go.mod`,
    'P1/go.mod',
    'P2/go.mod',
    'P3/go.mod',
    'P4/go.mod',
    'Zdeep/'
  );
  // Enough folders that Stop can be pressed while they are being looked at.
  for (let a = 0; a < 40; a++) {
    for (let b = 0; b < 30; b++)
      for (let c = 0; c < 20; c++)
        mkdirSync(join(home, `Zdeep ${String(a).padStart(2, '0')}`, `${b}`, `${c}`), {
          recursive: true
        });
  }
  chmodSync(join(home, 'Locked'), 0);
  chmodSync(join(home, 'Desktop'), 0);
  try {
    await hq(page, home);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 360, height: 780 });
    const sent = actions(page);
    const { card, button, row } = await quickSetup(page);

    // Hold the scan's first bytes back so the progress card can be seen.
    await page.keyboard.press('Tab');
    await expect(button('Allow')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(button('Stop')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(button('Stop')).toBeFocused();
    await expect(card.locator('progress')).toBeVisible();
    await card.screenshot({ path: join(evidence, '9-progress-narrow.png') });
    await expect(card.locator('#everydayChoices small')).toContainText('Zdeep', { timeout: 20000 });
    await page.keyboard.press('Enter');
    await listed(card);
    await expect(card).toContainText('You stopped the look early.');
    await expect(card).toContainText('left when you stopped');
    await expect(row('Beats')).toContainText('1 REAPER project');
    expect(await card.textContent()).not.toMatch(/4\d folders held nothing/);
    await shots(page, '10-stopped');

    // Look again, to the end.
    await button('Look again').click();
    await listed(card);
    await expect(card).not.toContainText('You stopped the look early.');
    for (const name of ['Locked', 'Desktop']) {
      await expect(row(name)).toContainText('does not have permission to read');
      await expect(row(name).locator('input')).toBeDisabled();
      await expect(row(name)).not.toContainText('Nothing in it');
    }
    await expect(card).toContainText('2 folders macOS refused');
    // Five are recommended; the rest, and what was downloaded, are not.
    const more = card.locator('details.everyday-more');
    await expect(more.locator('summary')).toHaveText(/^More found \(2\)$/);
    await expect(more.locator('input:checked')).toHaveCount(0);
    await more.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(row('Unpacked').locator('input')).not.toBeChecked();
    await expect(card.locator('input:checked')).toHaveCount(7);
    await accessible(page);
    await shots(page, '11-refused-and-more');

    // Allowed again: listed as any other folder.
    chmodSync(join(home, 'Locked'), 0o700);
    chmodSync(join(home, 'Desktop'), 0o700);
    await button('Look again').click();
    await listed(card);
    await expect(row('Locked')).toContainText('1 REAPER project');
    await expect(row('Locked').locator('input')).toBeEnabled();
    await expect(row('Desktop').locator('input')).toBeChecked();

    // One folder replaced between the list and the press.
    const ticks = card.locator('input:checked');
    for (let left = await ticks.count(); left; left--) await ticks.first().uncheck();
    await expect(ticks).toHaveCount(0);
    if (!(await more.evaluate(el => (el as HTMLDetailsElement).open)))
      await more.locator('summary').click();
    await row('Beats').locator('input').check();
    await row('P1').locator('input').check();
    renameSync(join(home, 'Beats'), join(home, 'Beats-old'));
    mkdirSync(join(home, 'Beats'));
    const before = (await workspaces(page)).length;
    await button('Add 2 workspaces').click();
    await expect(button('Retry Beats')).toBeVisible({ timeout: 20000 });
    await expect(card).toContainText('Added: P1.');
    await expect(card).toContainText('This folder moved or changed.');
    await expect(button('Meet your team')).toHaveCount(1);
    expect(await workspaces(page)).toHaveLength(before + 1);
    await shots(page, '12-replaced');

    // A tick from before Look again, an invented key and a path add nothing.
    const stale = [...sent].reverse().find(s => s.action === 'setup');
    await button('Look again').click();
    await listed(card);
    await expect(row('P1')).toContainText('Already connected');
    const url = '/api/personal-assistant/everyday-folders';
    const headers = { Origin: new URL(page.url()).origin };
    const post = (data: object) => page.request.post(url, { data, headers });
    const old = await json(await post(stale));
    const key = Object.keys(stale.selected).find(
      k => !old.folders.some((r: any) => r.key === k && r.added)
    )!;
    // Only the place added before is there, as a saved workspace.
    expect(old.folders.filter((r: any) => r.added).map((r: any) => r.name)).toEqual(['P1']);
    expect(old.folders.find((r: any) => r.key === key).problem).toContain('Look again');
    await post({ ...stale, selected: { [`found-${'0'.repeat(24)}`]: stale.selected[key] } });
    const path = await post({
      ...stale,
      selected: { [join(home, 'P2')]: stale.selected[key] }
    });
    expect(path.status()).toBe(400);
    expect(await workspaces(page)).toHaveLength(before + 1);

    // A scan that fails outright leaves the three.
    await page.route(
      `**${url}`,
      route =>
        route.request().postDataJSON().action === 'scan' ? route.abort() : route.continue(),
      { times: 1 }
    );
    await button('Look again').click();
    await expect(card.locator('h3')).toHaveText('Add everyday folders to your map');
    await expect(card.locator('#everydayStatus')).toContainText('couldn’t look at your');
    await expect(card.locator('.everyday-folder')).toHaveCount(3);
    await shots(page, '13-failed');
  } finally {
    chmodSync(join(home, 'Desktop'), 0o700);
    if (existsSync(join(home, 'Locked'))) chmodSync(join(home, 'Locked'), 0o700);
  }
});
