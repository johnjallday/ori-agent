import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_IDEAS_SANDBOX;
const evidence = 'tasks/evidence-assistant-ideas';
test.skip(!sandbox, 'Needs a fresh split-profile wt demo');
test('Ideas after hiring are editable and never perform work on selection', async ({
  page,
  request
}) => {
  test.setTimeout(90000);
  const root = realpathSync(sandbox!);
  const home = join(root, 'home');
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  await installLocalCdn(page);
  await freshGuidedHQ(request);
  for (const folder of ['Desktop', 'Downloads', 'Documents']) mkdirSync(join(home, folder));
  for (const name of ['Studio Audio', 'Studio Keys', 'Studio Mixes'])
    mkdirSync(join(home, 'Documents', name));
  writeFileSync(join(home, 'Downloads', 'brief.pdf'), 'example', { flag: 'wx' });
  mkdirSync(evidence, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const actions: string[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/api/personal-assistant/everyday-folders'))
      actions.push(req.postDataJSON().action);
  });
  const shot = (name: string) => page.screenshot({ path: join(evidence, name + '.png') });
  await page.goto('/?view=map');
  await page.locator('#cockpitQuickSetup').click();
  const setup = page.locator('#everydayFolders');
  const press = (name: string) => setup.getByRole('button', { name, exact: true }).click();
  await press('Set up 3 workspaces');
  await setup.locator('.everyday-role input[type=text]').first().fill('Mabel');
  await press('Hire 3 managers');
  const ideas = page.locator('#assistantIdeas');
  await expect(ideas.locator('h3')).toHaveText('Your team is ready!', { timeout: 15000 });
  await expect(ideas).toContainText('Mabel');
  await expect(ideas.locator('.pa-ideas-list button')).toHaveCount(4);
  await expect(setup.getByText('Explore my map')).toBeVisible();
  await shot('welcome');
  await ideas.getByText('Maybe later').click();
  await expect(ideas).toBeHidden();
  const marker = page.locator('.ws-map-tile.is-hq [data-map-ideas]');
  await expect(marker).toBeVisible();
  await shot('hq');
  await marker.click();
  await ideas.getByText('Help me clean up Downloads').click();
  const draft = page.locator('#personalAssistantInput');
  await expect(draft).toHaveValue(/might be duplicates/);
  await draft.fill('Only look at PDFs');
  await ideas.getByText('What was I working on?').click();
  await expect(draft).toHaveValue('Only look at PDFs');
  await shot('draft');
  await ideas.getByText('Keep mine').click();
  await expect(draft).toHaveValue('Only look at PDFs');
  await ideas.getByText('What was I working on?').click();
  await ideas.getByText('Replace draft').click();
  await expect(draft).toHaveValue(/recently changed files/);
  await expect(page.locator('.ws-map-tile.is-idea-target')).toHaveCount(1);
  await draft.fill('');
  await expect(page.locator('.ws-map-tile.is-idea-target')).toHaveCount(0);
  await ideas.getByText('Try something new').click();
  await expect(ideas.getByText('Summarize a PDF for me')).toBeVisible();
  await shot('more');
  await ideas.getByText('Recent', { exact: true }).click();
  await expect(ideas).toContainText('Ideas you send');
  await ideas.getByText('For you', { exact: true }).click();
  await ideas.getByText('Back to chat', { exact: false }).click();
  const trigger = page.locator('#assistantIdeasButton');
  await trigger.click();
  await expect(ideas.getByText('For you', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ideas).toBeHidden();
  await trigger.click();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await ideas.getByText('Try something new').click();
  await page.waitForTimeout(500);
  await shot('mobile');
  expect(await ideas.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(
    actions.filter(action => ['look', 'scan', 'report_seen', 'report_press'].includes(action))
  ).toEqual([]);
  expect(readdirSync(join(home, 'Downloads'))).toEqual(['brief.pdf']);
  await page.reload();
  await expect(page.locator('#homeCockpit')).toHaveAttribute('data-state', 'ready');
  await expect(ideas).toBeHidden();
});
