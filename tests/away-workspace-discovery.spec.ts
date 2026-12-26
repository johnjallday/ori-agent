import { expect, test } from '@playwright/test';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  openSync,
  writeSync,
  closeSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { findMyProjects, previewInstalledMusic } from './helpers/project-discovery';

const sandbox = process.env.ORI_WORKSPACE_DISCOVERY_AWAY;
const evidence = 'tasks/evidence-workspace-discovery';
test.skip(!sandbox, 'Requires a fresh split-profile wt demo on a Mac');
test.describe.configure({ retries: 0, timeout: 135000 });

test('only selected Away folders suggest private workspaces and old evidence expires', async ({
  page,
  request,
  baseURL
}) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  page.setDefaultTimeout(12000);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  const put = (path: string) => {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'unchanged', { flag: 'wx' });
  };
  put('Documents/a.rpp');
  put('Documents/b.rpp');
  put('Downloads/secret/go.mod');
  put('Desktop/other.txt');
  await freshGuidedHQ(request);
  await installLocalCdn(page);
  const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
  const quick = async (action: string, fields = {}) => {
    const res = await request.post('/api/personal-assistant/everyday-folders', {
      headers: { Origin: baseURL! },
      data: { hq, action, ...fields }
    });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()).folders as any[];
  };
  const selected = Object.fromEntries((await quick('review')).map(f => [f.key, f.review]));
  const setup = await quick('setup', { selected });
  const hired = await quick('hire', {
    hires: Object.fromEntries(
      setup.map((f, i) => [
        f.key,
        {
          name: ['Robin', 'Arthur', 'Drew'][i],
          character: f.character,
          workspace_id: f.workspace_id,
          review: f.hire_review
        }
      ])
    )
  });
  expect(hired.map(f => f.manager)).toEqual(['Robin', 'Arthur', 'Drew']);
  const panel = page.locator('#homeHeadingOut');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const report = panel.getByRole('region', { name: 'Workspace ideas' });
  const shot = async (name: string) => {
    await page.screenshot({ path: join(evidence, name + '.png') });
    expect(
      await panel.locator('[data-panel]').evaluate(el => el.scrollWidth - el.clientWidth)
    ).toBeLessThanOrEqual(1);
  };
  const posted: any[] = [];
  page.on('request', r => {
    if (
      r.url().endsWith('/heading-out/review') &&
      r.method() === 'POST' &&
      r.postDataJSON().action === 'activate'
    )
      posted.push(r.postDataJSON());
  });
  const confirm = async () => {
    await page.goto('/?view=map');
    await page.waitForFunction(
      () => (window as any).PersonalAssistantPanel?._state?.personalAssistant?.state === 'active'
    );
    await panel.getByRole('switch', { name: 'Away Mode' }).click();
    await panel.getByLabel(/Documents · Robin/).check();
    await panel.getByLabel(/Downloads · Arthur/).check();
    await button('Activate Away Mode').click();
  };
  const start = async () => {
    await button('Confirm this review').click();
    await expect(panel).toContainText('Review complete', { timeout: 35000 });
  };
  const documents = panel.getByLabel('Suggest workspaces from Documents');
  const downloads = panel.getByLabel('Suggest workspaces from Downloads');
  await page.setViewportSize({ width: 1400, height: 1200 });
  await confirm();
  await expect(documents).not.toBeChecked();
  await start();
  await expect(report).toHaveCount(0);
  expect(posted[0].workspace_ideas).toBeUndefined();
  await button('End review').click();
  await expect(button('Activate Away Mode')).toBeVisible();
  await button('Close departure check').click();
  await findMyProjects(page);
  const card = page.locator('#everydayFolders');
  await card.getByRole('button', { name: 'Choose interests instead' }).click();
  const setting = card.getByLabel('Keep discovering?');
  await expect(setting).toHaveValue('ask');
  await setting.selectOption('away');
  await page.getByRole('button', { name: 'Close personal assistant' }).click();
  await confirm();
  await expect(documents).toBeChecked();
  await downloads.uncheck();
  await shot('away-confirm');
  await start();
  expect(posted[1].workspace_ideas).toEqual(['documents']);
  expect(posted[1].selected.every((f: any) => !f.contents)).toBe(true);
  expect(posted[1].ai).toBeUndefined();
  await expect(report).toContainText('Music Production');
  await expect(report).not.toContainText('Software Development');
  await expect(report).not.toContainText('a.rpp');
  await expect(report.locator('article')).toHaveCount(1);
  await shot('away-ideas');
  await previewInstalledMusic(page);
  await button('Set up Music Production').click();
  await expect(button('Create Base')).toBeEnabled();
  await expect(report).toContainText('0 linked folders');
  await button('Back').click();
  await button('Not relevant Music Production').click();
  await expect(report).toContainText('No new workspace ideas');
  await button('End review').click();
  await expect(button('Activate Away Mode')).toBeVisible();
  mkdirSync(join(home, 'Documents/writing'));
  const writing = openSync(join(home, 'Documents/writing/main.tex'), 'wx');
  try {
    writeSync(writing, 'first version');
    await confirm();
    await downloads.uncheck();
    await start();
    await expect(report).toContainText('Writing');
    await expect(report).not.toContainText('Music Production');
    await expect(panel).toContainText('reused');
    await page.setViewportSize({ width: 390, height: 880 });
    await report.scrollIntoViewIfNeeded();
    await shot('away-new');
    // Change the file in place without a refresh. Clicking the stale card
    // must recheck it before offering to save an interest or create anything.
    writeSync(writing, ' revised');
    await button('Set up Writing').click();
    await expect(report).toContainText('No new workspace ideas');
    await expect(button('Review workspace')).toHaveCount(0);
  } finally {
    closeSync(writing);
  }
  await button('End review').click();
  await expect(button('Activate Away Mode')).toBeVisible();
  await confirm();
  await downloads.uncheck();
  await start();
  await expect(panel).toContainText('1 changed');
  await expect(report).toContainText('Writing');
  await button('Stop suggestions for this review').click();
  await expect(panel).toContainText('Review complete');
  await expect(report).toHaveCount(0);
  await shot('away-stopped');
  await button('Refresh').click();
  await expect(panel).toContainText('Review complete');
  await expect(report).toHaveCount(0);
  await button('Forget Away records').click();
  const url = '**/heading-out/review';
  await page.route(url, async route => {
    if (route.request().postDataJSON().action !== 'forget') return route.continue();
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort();
  });
  await button('Forget all records').click();
  await expect(button('Check again')).toBeVisible();
  await page.unroute(url);
  await confirm();
  await expect(documents).not.toBeChecked();
  await expect(downloads).not.toBeChecked();
  await expect(button('While you were away')).toHaveCount(0);
  expect(readFileSync(join(home, 'Documents/a.rpp'), 'utf8')).toBe('unchanged');
});
