import { expect, test } from '@playwright/test';
import { join, dirname } from 'node:path';
import { mkdirSync, readFileSync, realpathSync, writeFileSync, renameSync } from 'node:fs';
import { installLocalCdn } from './helpers/offline-cdn';

// ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo. Repeat with
// ORI_LOOK_PHASE=after on a restart of the very same disposable profile.
const sandbox = process.env.ORI_CATEGORIES_SANDBOX;
test.skip(!sandbox, 'Needs the split demo sandbox');
test.describe.configure({ retries: 0, timeout: 90000 });
test('a local First Look starts with the chosen folder and nothing else', async ({
  page,
  request,
  baseURL
}) => {
  const root = realpathSync(sandbox!);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(root).toMatch(/\/ori-demo\.[^/]+$/);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  const post = async (path: string, data: object) => {
    const res = await request.post(path, { data, headers: { Origin: baseURL! } });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
  const projects = join(home, 'Portfolio', 'Projects');
  const main = join(projects, 'ori-agent');
  const panel = page.locator('dialog.home-categories[open]');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const check = (name: string) => panel.getByRole('checkbox', { name, exact: true });
  const shot = async (name: string) => {
    if (await panel.isVisible())
      expect(
        await panel.evaluate(el =>
          [el, el.querySelector('.pv-body')!].every(n => n.scrollWidth <= n.clientWidth + 1)
        ),
        name
      ).toBe(true);
    await page.screenshot({
      path: join('tasks/evidence-category-first-look', name + '.png'),
      animations: 'disabled'
    });
  };
  const nav = page.locator('nav.destinations');
  const software = nav.locator('[data-category="Software"]');
  const actions: string[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/home-categories')) actions.push(r.postDataJSON().action);
  });
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1366, height: 900 });
  const pa = async () =>
    (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  const before = await pa();
  if (before.state === 'needs_hire') {
    const seed = (name: string, data = '') => {
      const file = join(home, name);
      mkdirSync(dirname(file), { recursive: true, mode: 0o750 });
      expect(realpathSync(dirname(file))).toBe(dirname(file));
      writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
    };
    seed('Documents/Software/go.mod');
    seed('Portfolio/Private/never-list-me/secret.go');
    seed('Portfolio/Projects/ori-agent/go.mod');
    seed(
      'Portfolio/Projects/ori-agent/.git/worktrees/review/gitdir',
      join(projects, 'review/.git') + '\n'
    );
    seed('Portfolio/Projects/ori-agent/.git/worktrees/review/commondir', '../..\n');
    seed('Portfolio/Projects/review/.git', 'gitdir: ../ori-agent/.git/worktrees/review\n');
    seed('Portfolio/Projects/unconfirmed/.git', 'gitdir: ../../Private/never-list-me\n');
    seed('Portfolio/Projects/archive/ori-agent/.git/HEAD');
    seed('Portfolio/Projects/false-match/package.json');
    seed('Portfolio/Projects/' + 'Long-directory-name-'.repeat(6) + '/a/b/c/extra.txt');
    await post('/api/onboarding/skip', {});
    await post('/api/settings/workspace-root', { workspace_root: '' });
    await post('/api/personal-assistant/hire', {
      request_id: 'look-hire',
      if_version: before.state_version || 0,
      display_name: 'Atlas',
      focus_areas: ['plan_my_day']
    });
    await page.goto('/');
    await page.locator('#cockpitWelcome [data-home-welcome-action="primary"]').click();
    await page.locator('#personalAssistantHQBuild').click();
    await page.locator('[data-private-defer]').click();
    await expect(panel.locator('.hc-home .hc-full-path')).toHaveText(home, { timeout: 15000 });
    await button('Clear all').click();
    await check('Documents').check();
    await button('Scan locally instead').click();
    await expect(panel).toContainText('Software');
    await shot('01-first-steps');
    await button('Done').click();
    await expect(page.locator('#homeCockpit')).toHaveAttribute('data-view', 'map');
    await expect(
      page.locator('dialog[open], .modal.show, #projectInvitation:not([hidden])')
    ).toHaveCount(0);
    expect(actions.filter(a => a.startsWith('look-'))).toEqual([]);
    await shot('02-skip-home');
    const { folder } = await post('/api/workspaces', { name: 'Code desk', blank: true });
    await post('/api/workspaces/' + folder.id + '/directories', { name: 'ori-agent', path: main });
  }
  await page.goto('/?view=map');
  await software.click();
  await button('First Look').click();
  await expect(panel.getByLabel('First Look category')).toHaveValue('Software');
  await button('Browse Home').click();
  await button('Open ' + join(home, 'Portfolio')).click();
  await check(projects).check();
  await expect(check(join(home, 'Portfolio/Private'))).not.toBeChecked();
  await shot('03-specific-folder');
  await button('Review selection (1)').click();
  await expect(panel).toContainText('3 levels');
  await expect(panel).not.toContainText('never-list-me');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('04-before-start');
  const endpoint = '**/api/personal-assistant/home-categories';
  // Hold a browser request before sending it, then discard it on Stop.
  await page.route(endpoint, async route => {
    if (route.request().postDataJSON().action !== 'look-start') return route.continue();
    await button('Stop').click();
    await route.abort();
  });
  await button('Start First Look').click();
  await expect(panel).toContainText('Review stopped');
  await page.unroute(endpoint);
  await expect(check(projects)).toBeChecked();
  await shot('05-stopped');
  await button('Start First Look').click();
  await expect(panel).toContainText('ori-agent');
  await expect(panel).not.toContainText('never-list-me');
  await expect(panel).toContainText('Partial results');
  await shot('06-retry');
  await page.setViewportSize({ width: 1366, height: 900 });
  await shot('07-results');
  await expect(panel).toContainText('Go module');
  await expect(panel).toContainText('Links to review');
  await expect(panel).not.toContainText('Verified linked checkout');
  await button('Choose folders').click();
  await panel.getByRole('checkbox', { name: /Verify Git checkouts/ }).check();
  await shot('08-opt-in');
  await button('Start First Look').click();
  const primary = panel.locator('.hc-finding').filter({ hasText: 'Go module' });
  await expect(primary).toContainText('Verified linked checkout');
  await expect(primary).toContainText('review');
  await expect(panel.getByText('Git repository marker', { exact: false })).toHaveCount(2);
  await expect(panel).toContainText('unconfirmed');
  await expect(panel).not.toContainText('never-list-me');
  await shot('09-verified');
  const uncertain = panel.locator('.hc-finding').filter({ hasText: 'unconfirmed' });
  await uncertain.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await expect(uncertain).toBeInViewport({ ratio: 0.8 });
  await shot('10-uncertain');
});
