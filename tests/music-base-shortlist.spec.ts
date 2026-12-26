import { expect, test, type Page } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';
import {
  changedFiles,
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

  // Leave three stars for the next part, which may follow a server restart.
  await page.setViewportSize({ width: 1280, height: 720 });
  await button(page, /^All 48/).click();
  await songs(page).locator('#projectLibrarySearch').fill('Studio 12');
  await expect(songs(page).locator('#projectLibraryRows tr')).toHaveCount(1);
  if (await star(page, 'Studio 12').isVisible()) await star(page, 'Studio 12').click();
  await expect(unstar(page, 'Studio 12')).toBeVisible();
  await closeSongs(page);
  await expect(shortlist(page)).toContainText('Shortlist (3)');
});

// Stop and start the server on the same data before this part to see a restart.
test('the same Base is there in a new browser', async ({ page, request }) => {
  const base = await findBase(request);
  const { get } = client(request);
  await openBase(page, base.slug);
  await expect(shortlist(page)).toContainText('Shortlist (3)');
  await expect(collected(page)).toContainText('Ideas & references (3)');
  await expect(collected(page)).toContainText('About Studio 12');
  await expect(collected(page)).toContainText('example.com');
  await expect(library(page)).toContainText('4 folders linked · 48 songs listed');
  await expect(library(page)).not.toContainText('Song details are on');
  await expect(workspaces(page)).toContainText('(0)');
  await shot(page, '17-after-restart');
  await unstar(page, 'Archive 01').click();
  await expect(shortlist(page)).toContainText('Shortlist (2)');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(shortlist(page)).toContainText('Shortlist (2)', { timeout: 30_000 });

  // Listing took names only: no song has details, and no file changed.
  const url = `/api/workspaces/${base.id}/assistant-program/library/projects?folder_sections=1&page_size=50`;
  const { rows } = await get(url);
  expect(rows).toHaveLength(48);
  expect(rows.filter((row: any) => row.facts)).toEqual([]);
  expect(changedFiles(await sandboxHome(request, sandbox!))).toEqual([]);
});

test('a populated Base keeps its work when a folder is unlinked', async ({ page, request }) => {
  const base = await findBase(request);
  const { get, post } = client(request);
  const api = `/api/workspaces/${base.id}/assistant-program`;
  const row = async (name: string) =>
    (await get(`${api}/library/projects?folder_sections=1&text=${encodeURIComponent(name)}`))
      .rows[0];
  const active = page.locator('dialog.home-active-songs[open]');
  const pick = (name: string) => active.getByRole('checkbox', { name, exact: true });
  const members = async () =>
    (await get('/api/workspaces')).folders.filter((f: any) => /^Archive 0/.test(f.name));

  // Two active songs with a workspace each; then one goes on hold.
  await openBase(page, base.slug);
  await button(page, /^Choose active songs/).click();
  await pick('Archive 03').check();
  await pick('Archive 05').check();
  await active.locator('.active-songs-create input').first().check();
  await button(page, 'Review changes').click();
  await shot(page, '18-active-review');
  await active.locator('button[type="submit"]').click();
  await expect(active).toBeHidden({ timeout: 60_000 });
  await button(page, /^Change active songs/).click();
  await pick('Archive 05').uncheck();
  await button(page, 'Review changes').click();
  await active.locator('button[type="submit"]').click();
  await expect(active).toBeHidden({ timeout: 60_000 });
  expect(await members()).toHaveLength(2);

  // A session plan for the active one.
  await expect(page.locator('.home-experience-status')).toContainText('1 active song');
  await button(page, /^Plan a session/).click();
  const plan = page.locator('dialog.home-review[open]');
  const choice = plan.getByRole('button', { name: /^Archive 03/ });
  await expect(plan.getByLabel('Session goal').or(choice).first()).toBeVisible();
  if (await choice.isVisible()) await choice.click();
  await plan.getByLabel('Session goal').fill('Balance the drums');
  await button(page, 'Review plan').click();
  await button(page, 'Save session plan').click();
  await expect(plan).toBeHidden();

  // Star, unstar and star the active song; star one with no workspace.
  await button(page, /^All 48/).click();
  for (const name of ['Archive 03', 'Archive 04']) {
    await songs(page).locator('#projectLibrarySearch').fill(name);
    await expect(songs(page).locator('#projectLibraryRows tr')).toHaveCount(1);
    await star(page, name).click();
    await unstar(page, name).click();
    await star(page, name).click();
    await expect(unstar(page, name)).toBeVisible();
  }
  await closeSongs(page);
  await expect(shortlist(page)).toContainText('Shortlist (4)');
  const ids = { kept: (await row('Archive 03')).id, gone: (await row('Archive 04')).id };
  const notes = (await get(`${api}/collected`)).collected.items;
  const drums = notes.find((n: any) => n.title === 'Drum sound');
  await post(`${api}/collected/${drums.id}/song`, { entry_id: ids.gone });

  const state = async () => {
    const work = [];
    for (const name of ['Archive 03', 'Archive 05']) {
      const { id, status, connection, workspace_id } = await row(name);
      const { fields } = await get(`${api}/library/projects/${id}`);
      const { rows: sessions } = await get(`${api}/library/projects/${id}/sessions`);
      work.push({ id, status, connection, workspace_id, fields, sessions });
    }
    const details = [];
    for (const { id } of await members()) {
      const full = await get('/api/workspaces/' + id);
      // Only the clock may differ.
      const { updated_at: _, workspace_progress: __, ...rest } = full.workspace || full;
      details.push(rest);
    }
    return { work, details };
  };
  const before = await state();
  expect(before.work.map(w => w.status)).toEqual(['active', 'on_hold']);
  expect(JSON.stringify(before.work[0].sessions)).toContain('Balance the drums');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await button(page, 'Manage folders').click({ timeout: 30_000 });
  await links(page)
    .locator('.music-link-row')
    .filter({ hasText: 'Archive' })
    .getByRole('button', { name: 'Unlink' })
    .click();
  await button(page, 'Unlink folder').click();
  await expect(library(page)).toContainText('3 folders linked · 36 songs listed');

  // The connected song stays picked; the one only that folder held leaves.
  await expect(shortlist(page)).toContainText('Shortlist (3)');
  await expect(shortlist(page)).toContainText('Archive 03');
  await expect(shortlist(page)).not.toContainText('Archive 04');
  expect(await state()).toEqual(before);
  expect(await row('Archive 04')).toMatchObject({ starred: true });
  expect((await row('Archive 04')).can_star).toBeFalsy();
  await collected(page)
    .getByRole('button', { name: /^Drum sound/ })
    .click();
  const sheet = page.locator('dialog.music-collected[open]');
  await expect(sheet).toContainText('The room in the second verse');
  await expect(sheet).toContainText('About Archive 04. It is not in a linked folder now');
  await expect(sheet.getByRole('button', { name: /^Open/ })).toHaveCount(0);
  await shot(page, '19-song-unavailable');
  // Saving with nothing changed keeps the name; only Remove would take it off.
  await button(page, 'Change song').click();
  await button(page, 'Save song').click();
  await expect(sheet).toContainText('About Archive 04. It is not in a linked folder now');
  await button(page, 'Change song').click();
  await button(page, 'Remove Archive 04').click();
  await sheet.getByRole('searchbox').fill('Archive 04');
  await expect(sheet).toContainText('No song in your linked folders has this name.');
  await page.keyboard.press('Escape');
  await shot(page, '20-after-unlink');
  // Ori no longer reads through that folder.
  const files = await request.get(`${api}/library/projects/${ids.gone}/files`);
  expect(files.ok()).toBe(false);
  expect(changedFiles(await sandboxHome(request, sandbox!))).toEqual([]);
});

test('without its plugin the Base is readable and refuses changes', async ({ page, request }) => {
  const base = await findBase(request);
  const { get, post } = client(request);
  const api = `/api/workspaces/${base.id}/assistant-program`;
  const song = (await get(`${api}/library/projects?folder_sections=1&text=Studio%2012`)).rows[0];
  await openBase(page, base.slug);
  await add(page, /^Song idea/);
  await page.getByLabel('Working title').fill('Too late');
  await post('/api/plugins/music-project-management/disable', {});
  try {
    // A form opened before the plugin went away saves nothing.
    await button(page, 'Save idea').click();
    await expect(page.locator('dialog.music-collected[open]').getByRole('alert')).toContainText(
      'read-only'
    );
    const refused = await request.post(`${api}/library/projects/${song.id}/star`, {
      data: { starred: false },
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    expect(refused.status()).toBe(409);
    expect((await get(`${api}/collected`)).collected.total).toBe(3);
    // The Base's own Overview is the plugin's, so the ordinary page stands in.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText('its plugin is disabled')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.music-add')).toHaveCount(0);
    await shot(page, '21-plugin-off');
  } finally {
    await post('/api/plugins/music-project-management/enable', {});
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(shortlist(page)).toContainText('Shortlist (3)', { timeout: 30_000 });
  await expect(collected(page)).toContainText('Ideas & references (3)');
});

// A folder linked again is a new grant: its songs are new records, so nothing
// saved about the old ones is moved onto them by name.
test('linking the folder again lists new songs and guesses nothing', async ({ page, request }) => {
  const base = await findBase(request);
  await openBase(page, base.slug);
  await rememberScan(page, request, base.id);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(shortlist(page)).toContainText('Shortlist (3)', { timeout: 30_000 });
  await button(page, 'Manage folders').click();
  await button(page, 'Link more folders').click();
  await links(page)
    .getByRole('checkbox', { name: /^Archive/ })
    .check();
  await button(page, 'Review 1 folder').click();
  await button(page, 'Link & list songs').click();
  await expect(library(page)).toContainText('4 folders linked · 48 songs listed', {
    timeout: 30_000
  });
  await expect(shortlist(page)).toContainText('Shortlist (3)');
  await collected(page)
    .getByRole('button', { name: /^Drum sound/ })
    .click();
  const sheet = page.locator('dialog.music-collected[open]');
  await expect(sheet).toContainText('About Archive 04. It is not in a linked folder now');
  // The owner points it at the new record, which the chooser finds alone.
  await button(page, 'Change song').click();
  await button(page, 'Remove Archive 04').click();
  await sheet.getByRole('searchbox').fill('Archive 04');
  await expect(sheet.locator('.music-song-picker li')).toHaveCount(1);
  await sheet.locator('.music-song-picker li button').click();
  await button(page, 'Save song').click();
  await expect(button(page, 'Open Archive 04')).toBeVisible();
});

test('an ordinary group with the same name gets none of it', async ({ page, request }) => {
  const { get, post } = client(request);
  const base = await findBase(request);
  const name = 'Shortlist Base';
  const plan = await post('/api/workspaces/template-agent-plan', {
    group_roster: true,
    group_name: name
  });
  await post('/api/workspaces', {
    name,
    kind: 'group',
    group_roster: true,
    create_template_agents: true,
    template_agent_review: {
      version: 1,
      plan_revision: plan.revision,
      expectations: [{ index: 0, name: plan.agents[0].name, action: plan.agents[0].action }]
    }
  });
  const group = (await get('/api/workspaces')).folders.find(
    (f: any) => f.name === name && f.id !== base.id
  );
  expect(group).toBeTruthy();
  const api = `/api/workspaces/${group.id}/assistant-program`;
  expect((await request.get(`${api}/collected`)).status()).toBe(404);
  await page.goto(`/workspaces/${encodeURIComponent(group.folder_slug)}?mode=details`, {
    waitUntil: 'domcontentloaded'
  });
  await expect(page.getByRole('heading', { name: 'Shortlist Base' }).first()).toBeVisible({
    timeout: 30_000
  });
  await expect(page.getByText('Shortlist Base Manager').first()).toBeVisible();
  await expect(page.locator('.music-add')).toHaveCount(0);
  await expect(shortlist(page)).toHaveCount(0);
  await expect(collected(page)).toHaveCount(0);
});
