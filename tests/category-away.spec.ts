import { expect, test, type Locator } from '@playwright/test';
import { access, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_AWAY_DEMO;
const step = process.env.ORI_AWAY_STEP;
const evidence = 'tasks/evidence-category-away-exploration';
test.skip(!sandbox, 'requires scripts/e2e-away-review.sh PORT --categories');

test('Category tickets · ' + step, async ({ page, request, baseURL }) => {
  test.setTimeout(230000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(await realpath(sandbox!)).toBe(sandbox);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(sandbox!, 'home');
  expect(await realpath(home)).toBe(home);
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  const trace = join(home, 'ticket-listings');
  const path = (file: string) => join(home, file);
  const post = async (url: string, data: object, status = 200) => {
    const response = await request.post(url, { headers: { Origin: baseURL! }, data });
    expect(response.status(), await response.text()).toBe(status);
    return status === 200 ? response.json() : null;
  };
  const away = (action: string, fields = {}, status = 200) =>
    post('/api/heading-out/review', { action, ...fields }, status);
  const restart = step === 'categories-restart';
  if (!restart) {
    await freshGuidedHQ(request);
    for (const name of [
      'Documents/plain.txt',
      'Software/Project/go.mod',
      'Shared/Songs/song.rpp',
      'Shared/Photos/shot.jpg',
      'Shared/Tax/private.jpg',
      'Revocable/lost.jpg'
    ]) {
      await mkdir(dirname(path(name)), { recursive: true });
      await writeFile(path(name), 'sample', { flag: 'wx' });
    }
  }
  const hq = (await (await request.get('/api/personal-assistant')).json()).personal_assistant
    .hq_workspace_id;
  const categories = (action: string, fields = {}) =>
    post('/api/personal-assistant/home-categories', { hq, action, ...fields });
  if (!restart) {
    const { revision } = await categories('scan-discover', { roots: ['documents'] });
    await categories('add-categories', { revision, labels: ['Software', 'Music', 'Photography'] });
  }
  await installLocalCdn(page);
  await page.goto('/?view=map');
  const dialog = page.locator('dialog.home-categories');
  const panel = page.locator('#headingOutPanel');
  const byName = (el: Locator, name: string) => el.getByRole('button', { name, exact: true });
  const pick = (name: string) => byName(dialog, name).press('Enter');
  const button = (name: string) => byName(panel, name);
  const check = (name: string) => dialog.getByRole('checkbox', { name: path(name), exact: true });
  const open = () => page.locator('[data-home-categories]').click();
  const out = () => page.getByRole('button', { name: 'Heading out', exact: true }).click();
  const shot = async (name: string, el: Locator) => {
    await expect(el).toBeVisible();
    expect(await el.evaluate(e => e.scrollWidth <= e.clientWidth + 2)).toBe(true);
    await page.screenshot({ path: evidence + '/' + name + '.png' });
  };
  const noListing = async () => expect(access(trace)).rejects.toMatchObject({ code: 'ENOENT' });
  const openSaved = async (name: string) => {
    await open();
    await pick('Explore a category');
    await pick(name);
    await expect(dialog).toContainText('What I found');
    await expect(dialog).toContainText('1 finding');
    await expect(dialog).not.toContainText(/Revocable|Revoked|Tax/);
  };
  if (restart) {
    await openSaved('Music');
    await shot('restarted-music', dialog);
    await pick('Forget findings');
    await pick('Forget findings');
    await expect(dialog).toContainText('Where should I look?');
    await pick('Skip for now');
    await page.reload();
    await openSaved('Photography');
    await shot('retained-photography', dialog);
    await pick('Done');
    const saved = await categories('open');
    expect(saved.saved_looks.sort()).toEqual(['Photography', 'Software']);
    expect((await away('history')).category_results.map(r => r.category)).toEqual(['Photography']);
    expect((await away('view')).tickets).toBeUndefined();

    // Hold the first real listing in the test build until Cancel reaches
    // the worker. A cancellation while waiting for capacity cannot pass.
    await open();
    await pick('Plan for Away Mode');
    await pick('Music');
    await check('Shared').check();
    await pick('Open ' + path('Shared'));
    await check('Shared/Tax').uncheck();
    await pick('Review selection (1)');
    await pick('Queue ticket');
    await expect(byName(dialog, 'Withdraw Music')).toBeVisible();
    await pick('Done');
    await writeFile(path('hold-ticket'), 'wait', { flag: 'wx' });
    await out();
    const include = panel.getByLabel('Include pending category tickets');
    await expect(include.or(button('New review'))).toBeVisible();
    if (await button('New review').isVisible()) await button('New review').click();
    await include.check();
    await button('Activate Away Mode').click();
    await button('Confirm this review').click();
    const listings = async () => (await readFile(trace, 'utf8')).trim().split('\n');
    await expect.poll(async () => (await listings()).length, { timeout: 160000 }).toBe(4);
    await button('Cancel review').click();
    await expect(button('Activate Away Mode')).toBeDisabled();
    expect((await categories('open')).saved_looks.sort()).toEqual(['Photography', 'Software']);
    expect((await away('view')).tickets).toBeUndefined();
    const history = await away('history');
    expect(history.category_results).toMatchObject([{ category: 'Music', status: 'cancelled' }]);
    expect(await listings()).toHaveLength(4);
    await button('While you were away').click();
    await expect(panel).toContainText('Music · cancelled');
    await shot('cancelled-in-progress', panel);
    return;
  }
  await open();
  await pick('Done');
  await expect(dialog).toBeHidden();
  expect((await categories('open')).tickets).toBeUndefined();
  await open();
  await pick('Explore a category');
  await pick('Software');
  await pick('Browse Home');
  await check('Software').check();
  await check('Documents').check();
  await pick('Review selection (2)');
  await check('Documents').uncheck();
  await pick('Plan for Away Mode');
  await expect(byName(dialog, 'Software')).toHaveCount(0);
  for (const name of ['Music', 'Photography']) {
    await pick(name);
    await check('Shared').press('Space');
    if (name === 'Photography') await check('Revocable').check();
    await pick('Open ' + path('Shared'));
    await check('Shared/Tax').uncheck();
    await pick(name === 'Music' ? 'Review selection (1)' : 'Review selection (2)');
    await dialog.getByRole('combobox').selectOption({ index: name === 'Music' ? 2 : 3 });
    await pick('Queue ticket');
    await expect(byName(dialog, 'Withdraw ' + name)).toBeVisible();
    if (name === 'Music') {
      await pick('Back');
      await expect(check('Software')).toBeChecked();
      await expect(check('Documents')).not.toBeChecked();
      await shot('retained-foreground', dialog);
      await pick('Scan locally');
      await expect(dialog).toContainText('What I found');
      await pick('Plan for Away Mode');
    }
  }
  await shot('queued', dialog);
  await pick('Done');
  const stale = await away('view');
  expect(stale.folders.every(f => f.problem)).toBe(true);
  await away(
    'activate',
    { revision: stale.revision, selected: [{ key: 'documents', proof: 'unmanaged' }] },
    409
  );
  await out();
  await panel.getByLabel('Include pending category tickets').check();
  await button('Activate Away Mode').click();
  await expect(panel).toContainText('Shared/Tax');
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  await shot('confirm', panel);
  await noListing();
  await button('Confirm this review').click();
  await expect(panel).toContainText('CPU must stay below', { timeout: 12000 });
  await shot('capacity', panel);
  await away('activate', { revision: stale.revision, category_offer: stale.category_offer }, 409);
  await noListing();
  await writeFile(path('simulate-return'), 'input', { flag: 'wx' });
  await expect(button('Resume')).toBeVisible({ timeout: 12000 });
  await shot('return', panel);
  await rename(path('Revocable'), path('Revoked'));
  await unlink(path('simulate-return'));
  await button('Resume').click();
  await expect(button('Dismiss report')).toBeVisible({ timeout: 160000 });
  const listings = (await readFile(trace, 'utf8')).trim().split('\n').sort();
  expect(listings).toEqual(['Shared', 'Shared/Photos', 'Shared/Songs'].map(path));
  const cards = panel.getByRole('region', { name: 'Category tickets' });
  await expect(cards).toContainText('Music · completed');
  await expect(cards).toContainText('Photography · partial');
  await expect(cards).toContainText('skipped');
  await cards.scrollIntoViewIfNeeded();
  await shot('completed-report', panel);
  await page.setViewportSize({ width: 390, height: 800 });
  await shot('completed-narrow', panel);
  await page.setViewportSize({ width: 1360, height: 920 });
  await button('View findings for Photography').click();
  await expect(dialog).toContainText('1 finding');
  await expect(dialog).not.toContainText(/Revocable|Revoked|Tax/);
  await shot('partial', dialog);
  await pick('Done');
  if (!(await panel.isVisible())) await out();
  await button('Ideas for Music').click();
  const ideas = page.locator('dialog.idea-dialog');
  await expect(ideas.getByRole('combobox', { name: 'Ideas by category' })).toHaveValue('Music');
  await shot('music-ideas', ideas);
  await ideas.locator('.pa-starter').first().click();
  await expect(byName(ideas, 'Show my next step')).toBeVisible();
  await shot('local-exercise', ideas);
  await byName(ideas, 'Done').click();
  if (!(await panel.isVisible())) await out();
  await button('Dismiss report').click();
  await expect(button('Activate Away Mode')).toBeDisabled();
  expect((await away('view')).tickets).toBeUndefined();
  expect((await readFile(trace, 'utf8')).trim().split('\n').sort()).toEqual(listings);
});
