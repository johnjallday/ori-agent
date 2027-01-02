import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo [port]
// Set ORI_GOALS_DEMO to that disposable sandbox, PLAYWRIGHT_BASE_URL to its URL.
const root = process.env.ORI_GOALS_DEMO;
const narrow = process.env.ORI_GOALS_WIDTH === '390';
const theme = process.env.ORI_GOALS_THEME === 'dark' ? 'dark' : 'light';
const restart = process.env.ORI_GOALS_RESTART === '1';
const evidence =
  'tasks/evidence-first-steps-goals/' + (narrow ? '390' : '1366') + '-' + theme + '/';
test.skip(!root, 'Requires a fresh isolated split demo');
test.describe.configure({ retries: 0, timeout: 120000 });

test('First Steps from confirmed interests', async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(realpathSync(root!)).toBe(root);
  expect(root).toMatch(/\/ori-(?:demo|e2e)\.[^/]+$/);
  expect(readFileSync(join(root!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root!, 'home');
  expect(realpathSync(home)).toBe(home);
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  if (!restart) await freshGuidedHQ(request);
  page.setDefaultTimeout(10000);
  await page.setViewportSize(narrow ? { width: 390, height: 844 } : { width: 1366, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme });
  await installLocalCdn(page);
  const dialog = page.locator('dialog.home-categories[open]');
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  const press = async (name: string) => button(name).press('Enter');
  const shot = async (name: string) => {
    await expect(dialog).toBeVisible();
    expect(
      await dialog.evaluate(el =>
        [el, el.querySelector('.pv-body')!].every(n => n.scrollWidth <= n.clientWidth + 1)
      ),
      name
    ).toBe(true);
    await page.screenshot({
      path: evidence + name + '.png',
      animations: 'disabled'
    });
  };
  const calls: string[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/home-categories')) calls.push(req.postDataJSON().action);
    if (req.method() === 'POST' && /\/(music-base|chat|heading-out\/review)$/.test(req.url()))
      calls.push(
        req.url().endsWith('/heading-out/review') ? 'away-' + req.postDataJSON().action : req.url()
      );
  });
  const open = () => page.locator('[data-home-categories]').click();
  const production = 'Music Production';
  const extra = 'Printmaking';
  const add = async (name: string) => {
    await dialog.getByLabel('Category name', { exact: true }).fill(name);
    await press('Done editing');
  };
  await page.goto('/?view=map');
  await page.evaluate(name => {
    document.documentElement.dataset.bsTheme = name;
  }, theme);
  if (restart) {
    const nav = page.locator('nav.destinations');
    if (narrow) await page.getByRole('button', { name: 'Places', exact: true }).click();
    await nav.locator('[data-category-toggle="Music Production"]').click();
    await nav.locator('[data-category-saved="Music Production"]').click();
    const ideas = page.locator('dialog.idea-dialog[open]');
    await ideas.getByText('Music Production Base', { exact: true }).click();
    await expect(ideas).toContainText('Music Project Management');
    await expect(ideas.getByRole('button', { name: 'Review setup' })).toBeVisible();
    await page.screenshot({ path: evidence + '06-restarted.png', animations: 'disabled' });
    await ideas.getByRole('button', { name: 'Not now' }).click();
    await ideas.getByRole('button', { name: 'Done', exact: true }).click();
    await open();
    await press('Choose a goal');
    await press(production);
    await press('Track my recording projects');
    await expect(dialog).toContainText('Blue Train');
    await expect(dialog).not.toContainText(/Private|logicx/);
    await expect(button('Unsave idea')).toBeVisible();
    expect(
      calls.filter(a => !['open', 'navigation', 'look-open', 'ideas', 'away-summary'].includes(a))
    ).toEqual([]);
    await press('Preview Music Production Base');
    await expect(button('Review setup')).toBeVisible();
    await press('Dismiss idea');
    await expect(dialog).toContainText('Dismissed in Ideas.');
    await expect(button('Review setup')).toHaveCount(0);
    await press('See a starting plan');
    await expect(dialog.locator('ol li')).toHaveCount(3);
    await press('Back to findings');
    await expect(button('See a starting plan')).toBeVisible();
    expect(calls.filter(a => a.includes('music-base') || a === 'look-start')).toHaveLength(0);
    return;
  }
  await open();
  await press('Add categories by hand');
  await add(production);
  for (const name of [extra, 'Travel', 'Music', 'Design & Typography', 'Software']) {
    await press('Add category');
    await add(name);
  }
  await press('Add category');
  await add('Typography'.repeat(6));
  await press('Save categories');
  await expect(button(production)).toBeVisible();
  await expect(dialog.locator('h2')).toHaveCSS('outline-style', 'none');
  await expect(dialog.locator('h2')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button(production)).toBeFocused();
  await shot('02-confirm');
  await press('Skip for now');
  await expect(dialog).toHaveCount(0);
  await open();
  await press('Choose a goal');
  await press(production);
  const later = 'Plan other interests for Away Mode';
  await expect(button(later)).toHaveCount(0);
  await shot('02-goals');
  await press('Plan my next studio session');
  await expect(dialog.locator('ol li')).toHaveCount(3);
  await expect(dialog).toContainText('20 minutes');
  await press('Save idea');
  await expect(button('Unsave idea')).toBeVisible();
  await shot('02-plan');
  await press(later);
  await expect(button(production)).toHaveCount(0);
  await press('Maybe later');
  await expect(dialog.locator('ol li')).toHaveCount(3);
  await press('Unsave idea');
  await expect(button('Save idea')).toBeVisible();
  await press('Other goals');
  await press('Other interests');
  await press(extra);
  await expect(button('Sketch a small project')).toBeVisible();
  await press('I have a different goal');
  const field = dialog.getByRole('textbox');
  await expect(button('Outline my next step')).toBeDisabled();
  await field.fill('Print two cards');
  await press('Outline my next step');
  await expect(dialog).toContainText('Print two cards');
  await shot('02-personal');
  await press('Edit goal');
  await expect(field).toHaveValue('Print two cards');
  await press('Other goals');
  await press('Other interests');
  await press(production);
  await press('I have a different goal');
  await expect(field).toHaveValue('');
  await press('Other goals');
  await press('Finish a song for release');
  await expect(dialog).toContainText('artwork');
  await press('Done');
  expect(
    calls.filter(
      action =>
        !['open', 'locations', 'add-categories', 'navigation', 'ideas', 'away-summary'].includes(
          action
        )
    )
  ).toEqual([]);
  expect(calls.filter(a => a === 'add-categories')).toHaveLength(1);

  // A separate, explicitly requested names-only review. No grouping or model.
  const pa = (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  const categories = async (action: string, fields = {}) => {
    const res = await request.post('/api/personal-assistant/home-categories', {
      headers: { Origin: baseURL! },
      data: { hq: pa.hq_workspace_id, action, ...fields }
    });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  };
  const docs = join(home, 'Documents');
  const project = join(docs, 'REAPER Projects');
  const skip = join(project, 'Private');
  const song = join(project, 'Blue Train');
  for (const path of [song, skip, join(docs, 'Album Sessions'), join(docs, 'Projects')]) {
    mkdirSync(path, { recursive: true, mode: 0o750 });
    expect(realpathSync(path)).toBe(path);
  }
  const file = join(song, 'take.rpp');
  for (const path of [file, join(skip, 'other.logicx')])
    writeFileSync(path, 'untouched', { flag: 'wx', mode: 0o600 });
  const { revision } = await categories('open');
  const reviewed = await categories('scan-discover', { revision, roots: ['documents'] });
  expect(reviewed.folders.every((f: { category: string }) => !f.category)).toBeTruthy();
  await open();
  await press('Choose a goal');
  await press(production);
  await press('Surprise me');
  await expect(dialog).toContainText('Folder name includes “reaper”');
  await press('Start without folders');
  await expect(dialog.locator('ol')).toBeVisible();
  await press('Other goals');
  await press('Track my recording projects');
  const check = (path: string) => dialog.getByRole('checkbox', { name: path, exact: true });
  await expect(check(project)).not.toBeChecked();
  await expect(check(join(docs, 'Projects'))).toHaveCount(0);
  await expect(button('Review selected folders')).toBeDisabled();
  await check(project).check();
  await expect(button(later)).toHaveCount(0);
  await shot('03-suggestions');
  await press('Review selected folders');
  await press('Exclude subfolders');
  await press('Open ' + docs);
  await press('Open ' + project);
  await check(skip).uncheck();
  await press('Review selection (1)');
  await press('Review selected folders');
  await expect(dialog).toContainText('Exclude · ' + skip);
  await shot('03-review');
  expect(calls).not.toContain('look-start');
  await press('Scan locally');
  await expect(dialog).toContainText('Blue Train');
  await expect(dialog).not.toContainText(/Private|logicx/);
  await expect(dialog).toContainText('Excluded folder');
  expect(calls.filter(a => a === 'look-start')).toHaveLength(1);
  expect(calls).not.toContain('look-guide');
  await expect(button('Preview Music Production Base')).toBeVisible();
  await shot('04-result');
  await press('Preview Music Production Base');
  await expect(dialog).toContainText('Music Project Management');
  await expect(button('Review setup')).toBeVisible();
  await expect(button('Preview Music Production Base')).toHaveCount(0);
  await press('Save idea');
  await expect(button('Unsave idea')).toBeVisible();
  await shot('04-preview');
  await press('Not now');
  await expect(button('Unsave idea')).toBeVisible();
  await press('Other goals');
  await press('Track my recording projects');
  await press(later);
  await expect(button(production)).toHaveCount(0);
  await shot('05-interests');
  await press('Travel');
  await expect(check(docs)).not.toBeChecked();
  await check(docs).check();
  await press('Open ' + docs);
  await check(project).uncheck();
  await press('Review selection (1)');
  await dialog.getByLabel('Depth for Travel').selectOption({ index: 1 });
  await expect(dialog).toContainText('Exclude · ' + project);
  await shot('05-ticket');
  await press('Cancel');
  await press('Maybe later');
  await expect(dialog).toContainText('Blue Train');
  expect((await categories('open')).tickets || []).toHaveLength(0);
  expect(calls).not.toContain('away-queue');
  await press('Other goals');
  await press('Find a song to revisit');
  await expect(dialog).toContainText('Which session is unfinished?');
  await shot('04-revisit');
  await dialog.locator('.hc-goal-outcome button').filter({ hasText: 'Blue Train' }).click();
  await expect(dialog).toContainText('Start with Blue Train');
  await press('Back to findings');
  await expect(dialog).toContainText('Which session is unfinished?');
  expect(calls.filter(a => a === 'look-start')).toHaveLength(1);
  await press('Other goals');
  await press('Other interests');
  await press(extra);
  await press('Find related folders');
  await press('Choose another folder');
  await press('Open ' + docs);
  await check(join(docs, 'Projects')).check();
  await press('Review selection (1)');
  await press('Review selected folders');
  await press('Scan locally');
  await expect(dialog).toContainText('No clear matches yet');
  await expect(button(later)).toHaveCount(0);
  await shot('04-empty');
  await press('See a starting plan');
  await expect(dialog.locator('ol')).toBeVisible();
  await press('Done');
  expect(calls.filter(a => a === 'look-start')).toHaveLength(2);
  expect(calls.filter(a => a.includes('music-base') || a === 'look-guide')).toHaveLength(0);
  const result = await categories('open');
  expect(result.folders).toEqual(reviewed.folders);
  expect(result.shared).toEqual(reviewed.shared);
  expect(result.tickets || []).toHaveLength(0);
  expect(readFileSync(file, 'utf8')).toBe('untouched');
  expect(readFileSync(join(skip, 'other.logicx'), 'utf8')).toBe('untouched');
  expect(
    calls.filter(
      a =>
        ![
          'open',
          'locations',
          'add-categories',
          'navigation',
          'ideas',
          'away-summary',
          'look-open',
          'look-browse',
          'look-start'
        ].includes(a)
    )
  ).toEqual([]);
  await open();
  await press('Choose locations');
  await press('Add categories by hand');
  await add('Woodworking');
  await press('Save categories');
  await expect(dialog.locator('.hc-option')).toHaveCount(1);
  await press('Woodworking');
  await expect(button('Sketch a small project')).toBeVisible();
  await press('Other interests');
  await press('Skip for now');
});
