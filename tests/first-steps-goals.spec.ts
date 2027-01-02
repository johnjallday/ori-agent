import { expect, test } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo [port]
// Set ORI_GOALS_DEMO to that disposable sandbox, PLAYWRIGHT_BASE_URL to its URL.
const root = process.env.ORI_GOALS_DEMO;
test.skip(!root, 'Requires a fresh isolated split demo');
test.describe.configure({ retries: 0, timeout: 120000 });

test('First Steps from confirmed interests', async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(realpathSync(root!)).toBe(root);
  expect(root).toMatch(/\/ori-demo\.[^/]+$/);
  expect(readFileSync(join(root!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root!, 'home');
  expect(realpathSync(home)).toBe(home);
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  await freshGuidedHQ(request);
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
      path: 'tasks/evidence-first-steps-goals/' + name + '.png',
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
  await open();
  await press('Add categories by hand');
  await add(production);
  for (const name of [extra, 'Travel', 'Music', 'Design & Typography', 'Software']) {
    await press('Add category');
    await add(name);
  }
  await press('Save categories');
  await expect(button(production)).toBeVisible();
  await shot('02-confirm');
  await press('Skip for now');
  await expect(dialog).toHaveCount(0);
  await open();
  await press('Choose a goal');
  await press(production);
  await shot('02-goals');
  await press('Plan my next studio session');
  await expect(dialog.locator('ol li')).toHaveCount(3);
  await expect(dialog).toContainText('20 minutes');
  await shot('02-plan');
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
});
