import { expect, test } from '@playwright/test';
import { dirname, join } from 'node:path';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { installLocalCdn } from './helpers/offline-cdn';

// Fresh TMPDIR="$PWD/.tmp/" ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo.
const sandbox = process.env.ORI_STARTERS_SANDBOX;
test.skip(!sandbox, 'Requires an isolated split-profile demo');
test.describe.configure({ retries: 0, timeout: 90000 });
test('Explore locally without a model or folder managers', async ({ page, request, baseURL }) => {
  page.setDefaultTimeout(10000);
  const root = realpathSync(sandbox!);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(root).toMatch(/\/ori-demo\.[^/]+$/);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect(realpathSync(home)).toBe(home);
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  const post = async (url: string, data: object) => {
    const res = await request.post(url, { data, headers: { Origin: baseURL! } });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
  const pa = async () =>
    (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  const before = await pa();
  expect(before.state).toBe('needs_hire');
  const seed = (name: string, content = '') => {
    const path = join(home, name);
    mkdirSync(dirname(path), { recursive: true, mode: 0o750 });
    expect(realpathSync(dirname(path))).toBe(dirname(path));
    writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
  };
  seed('Documents/Software/ori-agent/go.mod', 'module example.org/demo');
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1366, height: 900 });
  const category = page.locator('dialog.home-categories[open]');
  const press = (name: string) => category.getByRole('button', { name, exact: true }).click();
  const ideas = page.locator('#assistantIdeas');
  const choose = (name: string) => ideas.getByRole('button', { name, exact: true }).click();
  const draft = page.locator('#personalAssistantInput');
  const trigger = page.locator('#assistantIdeasButton');
  const marker = page.locator('.ws-map-tile.is-hq [data-map-ideas]');
  const shot = async (name: string) => {
    if (await ideas.isVisible())
      expect(await ideas.evaluate(el => el.scrollWidth - el.clientWidth), name).toBeLessThanOrEqual(
        1
      );
    await page.screenshot({
      path: join('tasks/evidence-category-exploration-ideas', name + '.png'),
      animations: 'disabled'
    });
  };
  const actions: string[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/home-categories')) actions.push(r.postDataJSON().action);
    if (
      r.method() === 'POST' &&
      /\/(chat|manager-review|music-base|everyday-folders)$/.test(r.url())
    )
      actions.push(r.url());
  });
  await post('/api/onboarding/skip', {});
  await post('/api/settings/workspace-root', { workspace_root: '' });
  await post('/api/personal-assistant/hire', {
    request_id: 'starter-hire',
    if_version: before.state_version || 0,
    display_name: 'Atlas',
    focus_areas: ['plan_my_day']
  });
  await page.goto('/');
  await page.locator('#cockpitWelcome [data-home-welcome-action="primary"]').click();
  await page.locator('#personalAssistantHQBuild').click();
  await page.locator('[data-private-defer]').click();
  await expect(category.locator('.hc-home .hc-full-path')).toHaveText(home, { timeout: 15000 });
  await press('Clear all');
  await category.getByRole('checkbox', { name: 'Documents', exact: true }).check();
  await press('Scan locally instead');
  await expect(category).toContainText('Software');
  actions.length = 0;
  await press('Done');
  await expect(page.locator('#homeCockpit')).toHaveAttribute('data-view', 'map');
  await expect(marker).toBeVisible();
  await shot('01-home');
  await marker.click();
  await expect(ideas.locator('.pa-starter')).toHaveCount(3);
  await shot('02-starters');
  await page.keyboard.press('Escape');
  await expect(draft).toBeFocused();
  await draft.fill('Keep my own draft');
  await trigger.click();
  await ideas.getByText('Make a short list').click();
  const field = ideas.getByRole('textbox');
  await field.fill('Prioritize my week');
  await choose('Show my next step');
  await expect(ideas.locator('.pa-starter-result')).toContainText('Prioritize my week');
  await shot('03-edit');
  await choose('← Back to chat');
  await expect(draft).toHaveValue('Keep my own draft');
  await expect(draft).toBeFocused();
  await page.locator('#personalAssistantClose').click();
  const software = page.locator('nav.destinations [data-category="Software"]');
  await software.click();
  await press('Ideas for Software');
  await expect(ideas).toContainText('Plan a release');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'dark'));
  await shot('04-category');
  expect(actions.filter(a => !['ideas', 'navigation', 'open'].includes(a))).toEqual([]);
});
