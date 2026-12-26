import { expect, test, type Page } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';
import {
  client,
  findBase,
  rememberScan,
  sandboxHome,
  seedMusicBase
} from './helpers/music-shortlist-base';

// Opt-in: one disposable demo server with the Music and REAPER plugins staged,
//   ./scripts/reaper-demo.sh serve --music-source DIR --reaper-source DIR \
//     --sandbox "$TMPDIR/ori-demo.shortlist" --port 8941
// then ORI_SHORTLIST_SANDBOX=<that folder> BASE_URL=http://localhost:8941.
// The parts run in order on the same server.
const sandbox = process.env.ORI_SHORTLIST_SANDBOX;
const shots = process.env.ORI_SHORTLIST_SHOTS || 'test-results/music-base-shortlist';
test.skip(!sandbox, 'Requires an isolated Music demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 90_000 });

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const add = async (page: Page, item: RegExp) => {
  await page.locator('.music-add > summary').click();
  await button(page, item).click();
};
const library = (page: Page) => page.getByRole('region', { name: 'Song library' });
const workspaces = (page: Page) =>
  page.getByRole('region', { name: 'Linked workspaces', exact: true });
const collected = (page: Page) => page.getByRole('region', { name: /^Ideas & references/ });
const links = (page: Page) => page.locator('dialog.music-links[open]');
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `${shots}/${name}.png`, animations: 'disabled', fullPage: true });
const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(1);

let errors: string[] = [];
test.beforeEach(async ({ page, request }) => {
  await sandboxHome(request, sandbox!);
  await installLocalCdn(page);
  page.setDefaultTimeout(12_000);
  errors = [];
  page.on('pageerror', e => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

test('an owner links folders now and later, with no project workspace', async ({
  page,
  request
}) => {
  const base = await seedMusicBase(request, sandbox!);
  const { get } = client(request);
  const roots = async () =>
    (await get(`/api/workspaces/${base.id}/assistant-program/library/roots`)).roots.filter(
      (r: any) => !r.revoked_at
    );
  await page.goto(`/workspaces/${base.slug}?mode=details`, { waitUntil: 'domcontentloaded' });
  await expect(library(page)).toContainText('No folders linked yet', { timeout: 30_000 });
  await expect(workspaces(page)).toContainText('No workspaces yet');
  await expect(workspaces(page)).toContainText('(0)');
  await shot(page, '01-empty');

  // Escape closes the menu and returns to its button.
  const summary = page.locator('.music-add > summary');
  await summary.click();
  await button(page, /^Link folders\s*List/).focus();
  await page.keyboard.press('Escape');
  await expect(summary).toBeFocused();

  // An idea needs no folder and no list; without songs there is none to choose.
  await add(page, /^Song idea/);
  await expect(links(page).getByRole('searchbox')).toHaveCount(0);
  await expect(button(page, 'Save idea')).toBeDisabled();
  await page.getByLabel('Working title').fill('Blue hour');
  await page.getByLabel('First idea (optional)').fill('Record a scratch vocal');
  await button(page, 'Save idea').click();
  await expect(collected(page)).toContainText('Ideas & references (1)');
  await expect(collected(page).getByRole('button', { name: /^Blue hour/ })).toBeFocused();

  // Cancelling a review links nothing.
  await rememberScan(page, request, base.id);
  await add(page, /^Link folders\s*List/);
  // An uninitialized list is started by its own reviewed press.
  await expect(links(page)).toContainText(/Start an empty song list|Which folders belong/);
  if (await button(page, 'Start song list').isVisible())
    await button(page, 'Start song list').click();
  for (const name of [/^Music/, /^Studio/, /^Sketches/])
    await links(page).getByRole('checkbox', { name }).check();
  await button(page, 'Review 3 folders').click();
  await shot(page, '02-review');
  await page.keyboard.press('Escape');
  await expect(links(page)).toHaveCount(0);
  expect(await roots()).toHaveLength(0);

  await add(page, /^Link folders\s*List/);
  for (const name of [/^Music/, /^Studio/, /^Sketches/])
    await links(page).getByRole('checkbox', { name }).check();
  await button(page, 'Review 3 folders').click();
  await button(page, 'Link & list songs').click();
  await expect(library(page)).toContainText('3 folders linked · 36 songs listed', {
    timeout: 30_000
  });

  // The fourth is linked now and listed later: unlisted is not "no songs".
  await button(page, 'Manage folders').click();
  await button(page, 'Link more folders').click();
  await links(page)
    .getByRole('checkbox', { name: /^Archive/ })
    .check();
  await button(page, 'Review 1 folder').click();
  await links(page)
    .getByRole('checkbox', { name: /List songs now/ })
    .uncheck();
  await button(page, 'Link 1 folder').click();
  await expect(library(page)).toContainText('4 folders linked · 36 songs listed');
  await expect(library(page)).toContainText('1 folder is not listed yet');
  await shot(page, '03-three-listed');
  await button(page, 'Manage folders').click();
  await links(page)
    .locator('.music-link-row')
    .filter({ hasText: 'Not listed yet' })
    .getByRole('button', { name: 'List songs' })
    .click();
  await button(page, 'List songs').click();
  await expect(library(page)).toContainText('4 folders linked · 48 songs listed', {
    timeout: 30_000
  });
  await expect(library(page)).not.toContainText('not listed yet');
  await expect(button(page, /^All 48 songs/)).toBeVisible();
  await expect(workspaces(page)).toContainText('No workspaces yet');
  await shot(page, '04-all-listed');
  await page.setViewportSize({ width: 390, height: 844 });
  await noSideScroll(page);
  await shot(page, '05-narrow');
  expect((await findBase(request)).id).toBe(base.id);
});

const shortlist = (page: Page) => page.getByRole('region', { name: /^Shortlist/ });
const songs = (page: Page) => page.locator('#projectLibraryDialog');
const star = (page: Page, song: string) => button(page, `Add ${song} to the shortlist`);
const unstar = (page: Page, song: string) => button(page, `Remove ${song} from the shortlist`);
// Closing the dialog reads Overview again; a press during that read is dropped.
const closeSongs = async (page: Page) => {
  const read = page.waitForResponse(/\/assistant-program\/experience$/);
  await page.keyboard.press('Escape');
  await (await read).finished();
  await expect(songs(page)).toBeHidden();
};
const openBase = async (page: Page, slug: string) => {
  await page.goto(`/workspaces/${slug}?mode=details`, { waitUntil: 'domcontentloaded' });
  await expect(library(page)).toBeVisible({ timeout: 30_000 });
};

test('stars are kept across pages, search, grouping and a reload', async ({ page, request }) => {
  const base = await findBase(request);
  const { get, post } = client(request);
  const library_ = `/api/workspaces/${base.id}/assistant-program/library/projects`;
  const before = await get(`${library_}?folder_sections=1&view=shortlist`);
  for (const row of before.rows) await post(`${library_}/${row.id}/star`, { starred: false });
  const writes: string[] = [];
  page.on('request', r => {
    if (r.method() !== 'GET') writes.push(r.method() + ' ' + new URL(r.url()).pathname);
  });
  await openBase(page, base.slug);
  await expect(shortlist(page)).toContainText('Shortlist (0)');
  await button(page, /^Choose from all/).click();
  const list = songs(page);
  await expect(list.locator('#projectLibraryRows tr')).toHaveCount(25);
  await list.locator('[data-library-sort="name"]').click();
  await expect(list.locator('#projectLibraryRows tr').first()).toContainText('Archive 01');

  // A pick for a bulk edit is untouched by a star.
  await list.getByRole('checkbox', { name: 'Select Archive 02' }).check();
  await star(page, 'Archive 01').click();
  await expect(unstar(page, 'Archive 01')).toBeFocused();
  await expect(list.getByRole('checkbox', { name: 'Select Archive 02' })).toBeChecked();
  await button(page, /^More/).click();
  await expect(list.locator('#projectLibraryRows tr')).toHaveCount(48);
  await star(page, 'Studio 12').click();
  await expect(list.locator('[data-library-view="shortlist"]')).toHaveText('Shortlist (2)');
  await list.locator('#projectLibrarySearch').fill('Sketches 05');
  await expect(list.locator('#projectLibraryRows tr')).toHaveCount(1);
  await star(page, 'Sketches 05').click();
  await list.locator('#projectLibrarySearch').fill('');
  await expect(list.locator('#projectLibraryRows tr')).toHaveCount(25);
  await shot(page, '06-songs-stars');

  await list.locator('[data-library-view="shortlist"]').click();
  await expect(list.locator('#projectLibraryRows tr')).toHaveCount(3);
  // Taken off, the row stays so the press can be taken back.
  await unstar(page, 'Studio 12').click();
  await expect(list.locator('#projectLibraryRows tr')).toHaveCount(3);
  await star(page, 'Studio 12').click();
  await list.locator('#projectLibraryGroup').selectOption('folder');
  await expect(list.locator('[data-library-heading]').first()).toBeVisible();
  await expect(unstar(page, 'Archive 01')).toBeVisible();
  await shot(page, '07-shortlist-grouped');
  await list.locator('#projectLibraryGroup').selectOption('');
  await expect(list.locator('#projectLibraryRows tr')).toHaveCount(3);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, '08-shortlist-narrow');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.keyboard.press('Escape');

  await expect(shortlist(page)).toContainText('Shortlist (3)');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(shortlist(page)).toContainText('Shortlist (3)', { timeout: 30_000 });
  await expect(shortlist(page)).toContainText(/Studio 12\s*Studio · REAPER/);
  await expect(workspaces(page)).toContainText('(0)');
  await shot(page, '09-overview-shortlist');

  // The two ways in open their own lists.
  await button(page, /^View shortlist/).click();
  await expect(list.locator('#projectLibraryRows tr')).toHaveCount(3);
  await closeSongs(page);
  await button(page, /^All 48/).click();
  await expect(list.locator('#projectLibraryRows tr')).toHaveCount(25);
  await closeSongs(page);
  // The page's own load-time POSTs (file search, delegation) are not a star's.
  const own = writes.filter(w =>
    /\/assistant-program\/|\/api\/chat$|POST \/api\/workspaces$/.test(w)
  );
  expect(own.filter(w => !w.endsWith('/star'))).toEqual([]);
  expect(own).toHaveLength(5);

  // Off from Overview, by keyboard; the next star takes the focus.
  await unstar(page, 'Studio 12').focus();
  await page.keyboard.press('Enter');
  await expect(shortlist(page)).toContainText('Shortlist (2)');
  await expect(shortlist(page).getByRole('status')).toHaveText('Studio 12 is off the shortlist.');
  await expect(shortlist(page).locator('button.music-star').first()).toBeFocused();
  await star(page, 'Studio 12').waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 390, height: 844 });
  await noSideScroll(page);
  await shot(page, '10-overview-narrow');
});

test('ideas and references are saved, related to a song and read again', async ({
  page,
  request
}) => {
  const base = await findBase(request);
  const { get } = client(request);
  // Any request to the saved address, from this page or a new one, is a fault.
  const reached: string[] = [];
  await page.context().route(/example\.com/, route => {
    reached.push(route.request().url());
    return route.abort();
  });
  const sheet = page.locator('dialog.music-collected[open]');
  // A second run on the same server starts from the one idea part 1 saved.
  const saved = (await get(`/api/workspaces/${base.id}/assistant-program/collected`)).collected;
  for (const item of saved.items.filter((i: any) => i.title !== 'Blue hour'))
    expect((await request.delete('/api/notes/' + item.id)).ok()).toBe(true);
  const starred = async () =>
    (await get(`/api/workspaces/${base.id}/assistant-program/experience`)).experience.library
      .shortlist.total;
  await openBase(page, base.slug);
  const stars = await starred();

  await add(page, /^Song idea/);
  await page.getByLabel('Working title').fill('Night bus');
  await page
    .getByLabel('First idea (optional)')
    .fill('Tape hiss\n<img src="https://example.com/x">');
  await sheet.getByRole('searchbox').fill('Studio 1');
  await expect(sheet.getByRole('listitem')).not.toHaveCount(0);
  await expect(sheet.getByRole('listitem').last()).toContainText('Studio / Studio 12');
  await shot(page, '11-idea-song');
  await sheet.getByRole('button', { name: /^Studio 12/ }).click();
  await expect(sheet.getByRole('button', { name: 'Remove Studio 12' })).toBeFocused();
  // The answer is lost once: the same press again keeps one note.
  let lost = 0;
  await page.route('**/assistant-program/collected', async route => {
    if (route.request().method() === 'POST' && !lost++) {
      await route.fetch();
      return route.abort();
    }
    return route.continue();
  });
  await button(page, 'Save idea').click();
  await expect(sheet.getByRole('alert')).toContainText('could not confirm');
  await button(page, 'Save idea').click();
  await expect(collected(page)).toContainText('Ideas & references (2)');
  await expect(collected(page)).toContainText('About Studio 12');

  await add(page, /^Web reference/);
  await page.getByLabel('Web address').fill('http://127.0.0.1/admin');
  await sheet.getByLabel('Title').fill('Drum sound');
  await button(page, 'Save reference').click();
  await expect(sheet.getByRole('alert')).toContainText('can’t save this address');
  await page.getByLabel('Web address').fill('https://example.com/drums?take=2');
  await page.getByLabel('What to remember (optional)').fill('The room in the second verse');
  await shot(page, '12-reference');
  await button(page, 'Save reference').click();
  await expect(collected(page)).toContainText('Ideas & references (3)');
  await expect(collected(page).getByRole('status')).toContainText('Drum sound is saved');
  await expect(collected(page).getByRole('button', { name: /^Drum sound/ })).toBeFocused();
  expect(await starred()).toBe(stars);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(collected(page)).toContainText('Ideas & references (3)', { timeout: 30_000 });
  await shot(page, '13-overview-collected');
  await collected(page)
    .getByRole('button', { name: /^Drum sound/ })
    .click();
  const link = sheet.getByRole('link', { name: 'https://example.com/drums?take=2' });
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(sheet).toContainText('The room in the second verse');
  await shot(page, '14-reference-open');
  await button(page, 'Choose a song').click();
  await sheet.getByRole('searchbox').fill('Archive 03');
  await sheet.getByRole('button', { name: /^Archive 03/ }).click();
  await button(page, 'Save song').click();
  await expect(button(page, 'Open Archive 03')).toBeVisible();
  await button(page, 'All ideas & references').click();
  await expect(sheet.getByRole('listitem')).toHaveCount(3);
  await expect(sheet.getByRole('button', { name: /^Drum sound/ })).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, '15-collected-narrow');
  await page.setViewportSize({ width: 1280, height: 720 });
  await sheet.getByRole('button', { name: /^Night bus/ }).click();
  await expect(sheet).toContainText('<img src="https://example.com/x">');
  await button(page, 'Open Studio 12').click();
  await expect(songs(page)).toBeVisible();
  await expect(songs(page)).toContainText('Studio 12');
  await closeSongs(page);
  await expect(collected(page)).toContainText('About Archive 03');
  await expect(workspaces(page)).toContainText('(0)');
  await page.setViewportSize({ width: 390, height: 844 });
  await noSideScroll(page);
  await shot(page, '16-overview-collected-narrow');
  expect(reached).toEqual([]);
});
