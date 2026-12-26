import { expect, test, type APIRequestContext } from '@playwright/test';
import { mkdir, readFile, readdir, realpath, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// How the person keeps their Desktop, on a disposable wt demo Desktop. Run a
// second time with ORI_STYLE_RESTART=1 after restarting the same sandbox.
const sandbox = process.env.ORI_STYLE_SANDBOX;
const restarted = process.env.ORI_STYLE_RESTART === '1';
test.skip(
  !sandbox || process.platform !== 'darwin',
  'requires a fresh split-profile macOS wt demo'
);

const shotFile = 'Screenshot 2025-03-04 at 14.15.16.png';
const folder = 'Old website';
const doc = 'Budget.xlsx';
const kept = 'Ticket.pdf';
const session = 'Session.wav';
const minute = 60000;
const day = 1440 * minute;

test('Desktop style and wait decide the suggestions, and survive a restart', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(9000);
  const base = await realpath(sandbox!);
  expect(base).toMatch(/\/ori-demo\.[^/]+$/);
  expect((await readFile(join(base, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(base, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  const desk = join(home, 'Desktop');
  const evidence = 'tasks/evidence-desktop-style-line';
  await mkdir(evidence, { recursive: true });
  await installLocalCdn(page);

  const room = page.locator('[data-interior="desktop"]');
  const bench = page.locator('dialog.desktop-bench');
  const button = (name: string) => bench.getByRole('button', { name, exact: true });
  const line = bench.locator('.desktop-style');
  const change = button('Change how I keep my Desktop');
  const radio = (name: string) => bench.getByRole('radio', { name });
  const shot = (name: string) =>
    page.screenshot({ path: join(evidence, `${name}.png`), animations: 'disabled' });
  async function look(width: number, theme: 'light' | 'dark', name: string) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
    expect(await bench.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    for (const box of await bench.locator('.desktop-actions, .desktop-actions button').all())
      await expect(box).toBeInViewport({ ratio: 1 });
    expect(
      await bench.locator('.desktop-actions').evaluate(el => el.scrollHeight <= el.clientHeight + 1)
    ).toBe(true);
    await shot(name);
  }
  async function open() {
    await page.goto('/workspaces/desktop?mode=details');
    await room.getByRole('button', { name: 'Open workbench' }).click();
    // The manager’s optional first look comes first. List the files without it.
    await button('Browse locally').click();
    await expect(line).toBeVisible();
  }
  async function choose(style: string | null, wait: string | null) {
    await change.click();
    if (style) await radio(style).check();
    if (wait) await radio(wait).check();
    await button('Save in Memory').click();
    await expect(bench).toContainText('Saved in Memory');
  }
  // Every suggested name, as the review list shows it.
  async function suggested(...names: string[]) {
    if (names.length) {
      await button('Review cleanup').click();
      for (const name of [shotFile, folder, doc, kept, session])
        await expect(bench.locator('section').getByText(name, { exact: true })).toHaveCount(
          names.includes(name) ? 1 : 0
        );
      await button('Back').click();
    } else await expect(button('Review cleanup')).toHaveCount(0);
  }

  if (restarted) {
    await open();
    await expect(line).toContainText('Keeping it empty · done with a screenshot after 1 day');
    await suggested(folder, doc);
    await shot('restart');
    return;
  }

  await freshGuidedHQ(request);
  await mkdir(join(desk, folder), { recursive: true });
  const age = (path: string, ms: number) => {
    const at = new Date(Date.now() - ms);
    return utimes(path, at, at);
  };
  await writeFile(join(desk, folder, 'index.html'), 'page', { flag: 'wx' });
  await age(join(desk, folder, 'index.html'), 21 * day);
  await age(join(desk, folder), 21 * day);
  for (const [name, ms] of [
    [shotFile, 40 * minute],
    [doc, day],
    [kept, 60 * day],
    [session, 60 * day]
  ] as const) {
    await writeFile(join(desk, name), name, { flag: 'wx' });
    await age(join(desk, name), ms);
  }
  const before = (await readdir(desk)).sort();
  const row = await setUpDesktop(request, baseURL!);

  await open();
  await button('Ungrouped files (4)').click();
  await bench.getByLabel(session).check();
  await bench.getByLabel('Group name').fill('Recording');
  await button('Save group').click();
  await button('Ungrouped files (3)').click();
  await bench.getByLabel(kept).check();
  await button('Keep visible').click();
  await button('Confirm: Keep on Desktop').click();

  await expect(line).toContainText(
    'Keeping only what you’re on now · done with a screenshot after 30 minutes'
  );
  await suggested(shotFile, folder);
  await look(1440, 'light', 'start');
  await button('Review cleanup').click();
  await expect(bench).toContainText('Nothing at its top level changed since');
  await expect(bench).toContainText('more than 30 minutes ago');
  await look(1440, 'light', 'review');
  await look(390, 'dark', 'review-narrow-dark');
  await button(`Review ${folder}`).click();
  await expect(button('Send to Trash')).toHaveCount(0);
  await button('Back').click();
  await expect(bench.getByText(folder, { exact: true })).toBeVisible();
  await button('Back').click();

  await change.click();
  await expect(radio('Only what I’m on now')).toBeChecked();
  await expect(radio('30 minutes')).toBeChecked();
  await look(1440, 'light', 'panel');
  await look(1440, 'dark', 'panel-dark');
  await look(390, 'light', 'panel-narrow');
  await look(390, 'dark', 'panel-narrow-dark');
  await button('Cancel').click();

  await choose('It’s my pile', null);
  await expect(line).toContainText('Keeping your pile');
  await suggested(shotFile);
  // HQ’s review of one set of screenshots shows the line without Change.
  const endpoint = `/api/workspaces/${row.workspace_id}`;
  const { directories } = await (await request.get(`${endpoint}/directories`)).json();
  const at = `${endpoint}/directories/${directories[0].id}/desktop`;
  const { screenshot_revision } = await (await request.get(at)).json();
  await page.goto(
    `/workspaces/desktop?mode=details&from_review=1&review_desktop=${directories[0].id}&screenshots=${encodeURIComponent(screenshot_revision)}`
  );
  await expect(bench).toContainText('Screenshots (1)');
  await expect(line).toContainText('screenshot after 30 minutes');
  await expect(change).toHaveCount(0);
  await shot('screenshots-only');
  await open();
  await choose(null, '1 day');
  await suggested();
  await choose('Keep it empty', null);
  await expect(line).toContainText('Keeping it empty · done with a screenshot after 1 day');
  await suggested(folder, doc);
  await look(1440, 'light', 'empty');

  const memory = JSON.stringify(await (await request.get(`${endpoint}/memory`)).json());
  expect(memory.match(/desktop-style:/g)).toHaveLength(1);
  expect(memory.match(/desktop-review:/g)).toHaveLength(1);

  // A choice nobody offered, or one made on an older board, saves nothing.
  const headers = { Origin: baseURL! };
  const view = await (await request.get(at)).json();
  for (const [data, status] of [
    [{ style: 'tidy' }, 400],
    [{ minutes: 45 }, 400],
    [{ style: 'pile', revision: view.revision + 'x' }, 409]
  ] as const) {
    const answer = await request.post(at, {
      headers,
      data: { action: 'preference', revision: view.revision, ...data }
    });
    expect(answer.status(), await answer.text()).toBe(status);
  }
  expect(JSON.stringify(await (await request.get(`${endpoint}/memory`)).json())).toBe(memory);

  await open();
  await suggested(folder, doc);

  // Edited in the Memory station, neither choice is guessed at. Save repairs both.
  for (const index of [0, 1]) {
    const edited = await request.put(`${endpoint}/memory/entries/${index}`, {
      headers,
      data: { type: 'feedback', text: `My own words ${index}.` }
    });
    expect(edited.ok(), await edited.text()).toBeTruthy();
  }
  await open();
  await expect(line).toContainText('Can’t verify your choices in Memory');
  await suggested();
  await change.click();
  await expect(bench.locator('input:checked')).toHaveCount(0);
  await expect(button('Save in Memory')).toBeDisabled();
  await shot('unverified');
  await button('Cancel').click();
  await choose('Keep it empty', '1 day');
  await suggested(folder, doc);
  expect((await readdir(desk)).sort()).toEqual(before);
  expect(await readdir(join(desk, folder))).toEqual(['index.html']);
});

async function setUpDesktop(request: APIRequestContext, origin: string) {
  const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
  async function quick(action: string, fields = {}) {
    const response = await request.post('/api/personal-assistant/everyday-folders', {
      headers: { Origin: origin },
      data: { hq, action, ...fields }
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()).folders.find((row: { key: string }) => row.key === 'desktop');
  }
  const review = await quick('review');
  const setup = await quick('setup', { selected: { desktop: review.review } });
  return quick('hire', {
    hires: {
      desktop: {
        name: 'Luna',
        character: setup.character,
        workspace_id: setup.workspace_id,
        review: setup.hire_review
      }
    }
  });
}
