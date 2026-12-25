import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { findMyProjects, reviewScanFolders } from './helpers/project-discovery';

const sandbox = process.env.ORI_EVERYDAY_SANDBOX;
const evidence = 'tasks/evidence-everyday-first-discovery';
test.skip(!sandbox, 'Select a fresh isolated split-profile wt demo');

test('explore a place before discovery, defer, review and create without linking', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(90000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  await freshGuidedHQ(request, { includeNotes: true });
  for (const name of ['Documents', 'Desktop', 'Downloads', 'Beats/First', 'Code/alpha'])
    mkdirSync(join(home, name), { recursive: true });
  const music = join(home, 'Beats/First/first.rpp');
  writeFileSync(music, 'untouched', { flag: 'wx' });
  writeFileSync(join(home, 'Code/alpha/go.mod'), 'untouched', { flag: 'wx' });
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 925 });
  const reads: string[] = [];
  const scans: any[] = [],
    setups: any[] = [];
  page.on('request', req => {
    const pathname = new URL(req.url()).pathname;
    if (
      /\/(entries|folder-manager-look|scan|monitor|index|asking-files)$/.test(pathname) ||
      /\/directories\/[^/]+\/(desktop|preview)$/.test(pathname)
    )
      reads.push(pathname);
    if (!req.url().endsWith('/everyday-folders')) return;
    const body = req.postDataJSON();
    if (body.action === 'scan') scans.push(body);
    if (body.action === 'setup') setups.push(body);
  });
  const invite = page.locator('#projectInvitation');
  const card = page.locator('#everydayFolders');
  const button = (name: string) => card.getByRole('button', { name, exact: true });
  await page.goto('/?view=map');
  await page.locator('#cockpitQuickSetup').click();
  await expect(invite).toBeHidden();
  await card.locator('[value=documents]').uncheck();
  await card.locator('[value=desktop]').uncheck();
  await button('Set up 1 workspace').click();
  await button('Maybe later').click({ timeout: 20000 });
  await button('Explore my map').click();
  const downloads = JSON.parse(
    readFileSync(join(home, 'Ori Workspaces/downloads/workspace.json'), 'utf8')
  );
  const tile = page.locator(`.ws-map-tile[data-ws-id="${downloads.id}"]`);
  await expect(tile).toBeVisible();
  await expect(invite).toBeHidden();
  await tile.press('Enter');
  await expect(page).toHaveURL(/\/workspaces\/downloads/);
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', downloads.id);
  await page.waitForFunction(
    () => JSON.parse(sessionStorage.getItem('ori.projects.everyday.v1') || '{}').visited,
    null,
    { timeout: 10000 }
  );
  await expect(page.locator('#managerSetupAction')).toHaveCount(0);
  await page.goBack();
  await expect(invite).toBeVisible();
  await expect(card).toBeHidden();
  await page.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js' });
  for (const [width, height, theme] of [
    [1440, 925, 'light'],
    [375, 812, 'dark']
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
    expect(await invite.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(async () =>
        (
          await (window as any).axe.run('#projectInvitation', {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }
          })
        ).violations.map((v: any) => v.id)
      )
    ).toEqual([]);
    await page.screenshot({ path: join(evidence, `invite-${theme}.png`) });
  }
  await invite.getByText('Maybe later').click();
  await expect(invite).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 925 });
  await page.reload();
  await expect(tile).toBeVisible();
  await expect(invite).toBeHidden();
  // Recovery storage can be unavailable even after Home has loaded.
  await page.evaluate(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage unavailable', 'SecurityError');
      }
    });
  });
  await findMyProjects(page);
  await button('Not now').click();
  await expect(card).toBeHidden();
  await page.reload();
  await findMyProjects(page);
  expect(scans).toEqual([]);
  expect(reads).toEqual([]);
  expect(setups).toHaveLength(1);
  await button('Allow').click();
  await reviewScanFolders(card);
  await expect(card).toContainText('Beats', { timeout: 20000 });
  expect(scans).toHaveLength(1);
  expect(scans[0].reader).toBeUndefined();
  await button('Preview as one project').click();
  await expect(card.getByLabel('Workspace name')).toHaveValue(/Beats.*Code|Code.*Beats/);
  await button('Back to suggestions').click();
  await button('Preview project · Beats').click();
  await card.getByLabel('Workspace name').fill('Spring sessions');
  await card.getByLabel('Goal (optional)').fill('Plan the recording weekend');
  await page.screenshot({ path: join(evidence, 'preview.png') });
  // A creation started in another tab while the project was edited.
  const key = 'ori.workspaceCreationOperation.v1';
  await page.evaluate(
    key =>
      localStorage.setItem(
        key,
        JSON.stringify({
          id: crypto.randomUUID(),
          digest: 'a'.repeat(64)
        })
      ),
    key
  );
  const editor = page.locator('#nameWorkspaceModal');
  await button('Review workspace').click();
  await expect(editor).toBeHidden();
  await expect(card).toContainText('Your draft is still here');
  await expect(card.getByLabel('Workspace name')).toHaveValue('Spring sessions');
  await expect(card.getByLabel('Goal (optional)')).toHaveValue('Plan the recording weekend');
  await page.evaluate(key => localStorage.removeItem(key), key);
  await button('Review workspace').click();
  await expect(editor.locator('#newWorkspaceName')).toHaveValue('Spring sessions');
  await expect(editor.locator('#newWorkspaceMission')).toHaveValue('Plan the recording weekend');
  await expect(editor.locator('[data-lot-detail]')).toHaveText('No files yet');
  await editor.getByRole('button', { name: 'Create solo' }).click();
  await expect(page).toHaveURL(/\/workspaces\/spring-sessions/, { timeout: 15000 });
  const saved = readFileSync(join(home, 'Ori Workspaces/spring-sessions/workspace.json'), 'utf8');
  expect(saved).not.toContain(join(home, 'Beats'));
  expect(saved).toContain('Plan the recording weekend');
  expect(readFileSync(music, 'utf8')).toBe('untouched');
  await page.goto('/?view=map');
  await expect(tile).toBeVisible();
  await expect(invite).toBeHidden();
  await findMyProjects(page);
  await button('Allow').click();
  await reviewScanFolders(card);
  await button('Preview project · Code').click();
  const check = '**/api/personal-assistant/second-brain?view=connection';
  let resume = () => {};
  const held = new Promise<void>(resolve => (resume = resolve));
  let checks = 0;
  await page.route(check, async route => {
    if (++checks === 1) await held;
    await route.continue();
  });
  try {
    await button('Keep as a note').click();
    await expect.poll(() => checks).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => checks).toBeGreaterThan(1);
    await expect(page.locator('#cockpitCaptureTitle')).toHaveValue('Code');
  } finally {
    resume();
  }
  await expect(page.locator('#cockpitCaptureTitle')).toHaveValue('Code');
  await expect(page.getByRole('button', { name: 'Save to Inbox' })).toBeEnabled();
  await page.keyboard.press('Escape');
  expect(scans).toHaveLength(2);
  expect(setups).toHaveLength(1);
});
