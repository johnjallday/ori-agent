import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

// The Home's Songs dialog (tasks/prd-home-songs-list.md, Part B), against the
// seeded demo:
//   ./scripts/reaper-demo.sh serve --music-source <music 0.8.0> \
//     --reaper-source <reaper> --sandbox "$TMPDIR/ori-demo.songs" --port 8936
//   ./scripts/home-songs-demo.sh http://localhost:8936 "$TMPDIR/ori-demo.songs"
//   ./scripts/e2e.sh --port 8936 --env ORI_HOME_SONGS_DIALOG_SANDBOX="$TMPDIR/ori-demo.songs" \
//     tests/home-songs-dialog.spec.ts
// Model-free. Screenshots go to the feature's evidence folder.

const sandbox = process.env.ORI_HOME_SONGS_DIALOG_SANDBOX || '';
const evidence = 'tasks/evidence-home-songs-list';
const home = '/workspaces/music-production-home';
test.skip(!sandbox, 'Requires the seeded Songs demo (scripts/home-songs-demo.sh)');
test.beforeAll(() => mkdirSync(evidence, { recursive: true }));

const songsButton = (page: Page) => page.locator('[data-home-songs]');
const dialogOf = (page: Page) => page.locator('#projectLibraryDialog');
// Settled frames: CSS animations and transitions are finished first.
const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: `${evidence}/${name}.png`, animations: 'disabled', fullPage });
// The dialog removes its own request from the address once it has opened (the
// page may still add its view, ?mode=…).
const requestGone = (page: Page) => expect(page).not.toHaveURL(/[?&](panel=songs|song=|tab=)/);

// Writes to the Home's library: arriving and browsing must make none.
function libraryWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && request.url().includes('/assistant-program/library'))
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return writes;
}

test('1.0 the Songs button is on every tab and opens the whole list in a dialog', async ({
  page
}) => {
  const writes = libraryWrites(page);
  await page.goto(home);
  const button = songsButton(page);
  await expect(button).toHaveText(/^\s*Songs\s*8\s*$/);
  for (const tab of ['Overview', 'Map', 'Tickets', 'Files']) {
    await page
      .locator(`[data-cmd-view-mode]`, { hasText: new RegExp(`^${tab}`) })
      .first()
      .click();
    await expect(button).toBeVisible();
    await expect(page.locator('[data-assistant-program-entry]')).toHaveText('Team and settings');
  }
  await shot(page, '1-button-files-tab');
  await button.click();
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#projectLibraryTitle')).toHaveText(/^\s*Songs\s*8\s*$/);
  await expect(dialog.locator('#projectLibraryRows > tr')).toHaveCount(8);
  await expect(dialog.locator('#projectLibrarySearch')).toBeFocused();
  // What moved with the list: views, Collections, filters, selection.
  await expect(dialog.getByRole('group', { name: 'Project views' })).toBeVisible();
  await expect(dialog.locator('#projectLibraryCollections')).toBeVisible();
  await expect(dialog.locator('.project-library-filters > summary')).toHaveText('Filters');
  await shot(page, '1-dialog');
  await dialog.getByRole('checkbox', { name: 'Select Glass Hours' }).check();
  await expect(dialog.locator('#projectLibraryBulk')).toBeVisible();
  await dialog.getByRole('checkbox', { name: 'Select Glass Hours' }).uncheck();
  // A row's name opens its pane beside the list, inside the dialog (B10).
  await dialog.getByRole('button', { name: 'Inspect Glass Hours' }).click();
  await expect(dialog.locator('#projectLibraryPaneTitle')).toHaveText('Glass Hours');
  await expect(dialog.locator('#projectLibraryResults')).toBeVisible();
  await shot(page, '1-pane');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
  expect(writes).toEqual([]);
});

test('1.0 Team and settings keeps the folder controls under Folders, numbered without a gap', async ({
  page
}) => {
  await page.goto(`${home}/assistant`);
  const folders = page.locator('#projectLibraryPanel');
  await expect(folders.getByRole('heading', { name: 'Folders', exact: true })).toBeVisible();
  await expect(page.locator('#projectLibraryRows')).toHaveCount(0);
  await expect(page.locator('#projectLibrarySearch')).toHaveCount(0);
  await expect(folders.locator('#projectLibraryAdd')).toBeVisible();
  await expect(folders.locator('#projectLibraryRescan')).toBeVisible();
  await expect(folders.locator('#projectLibraryRoots .project-library-root')).toHaveCount(1);
  const numbers = await page
    .locator('.assistant-program-panel:not([hidden]) .assistant-program-panel-index')
    .allTextContents();
  expect(numbers.map(text => text.slice(0, 2))).toEqual(
    numbers.map((_, index) => String(index + 1).padStart(2, '0'))
  );
  expect(numbers).toContain(
    `${String(numbers.findIndex(text => text.endsWith('FOLDERS')) + 1).padStart(2, '0')} / FOLDERS`
  );
  await shot(page, '1-folders', true);
  // The list is one press away, on the Home.
  await folders.getByRole('link', { name: 'Open Songs' }).click();
  await expect(dialogOf(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${home}(\\?|$)`));
  await requestGone(page);
});

test('1.0 a link opens the dialog on its song and tab, and arriving changes nothing', async ({
  page
}) => {
  const writes = libraryWrites(page);
  await page.goto(`${home}?panel=songs&song=glass-hours&tab=files`);
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#projectLibraryPaneTitle')).toHaveText('Glass Hours');
  await expect(dialog.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.locator('#projectLibraryPaneTitle')).toBeFocused();
  await requestGone(page);
  await expect(dialog.locator('#projectLibraryRows input[type=checkbox]:checked')).toHaveCount(0);
  await shot(page, '1-link-song-tab');
  expect(writes).toEqual([]);
});

test('1.0 in a narrow window the dialog fills it and the pane replaces the list, with Back', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(home);
  await songsButton(page).click();
  const dialog = dialogOf(page);
  await expect(dialog.locator('#projectLibraryRows > tr')).toHaveCount(8);
  const box = await dialog.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(388);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(page, '1-narrow-list');
  await dialog.getByRole('button', { name: 'Inspect Glass Hours' }).click();
  await expect(dialog.locator('#projectLibraryResults')).toBeHidden();
  const back = dialog.getByRole('button', { name: 'Back to projects' });
  await expect(back).toBeVisible();
  await shot(page, '1-narrow-pane');
  await back.click();
  await expect(dialog.locator('#projectLibraryResults')).toBeVisible();
});

const rowNames = (page: Page) =>
  dialogOf(page).locator('#projectLibraryRows > tr .project-library-name').allTextContents();

async function openSongs(page: Page) {
  await page.goto(home);
  await songsButton(page).click();
  await expect(dialogOf(page).locator('#projectLibraryRows > tr')).toHaveCount(8);
}

test('2.0 type a name and press Enter: the song opens in its app', async ({ page }) => {
  const searches: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (
      url.pathname.endsWith('/assistant-program/library/projects') &&
      url.searchParams.get('text')
    )
      searches.push(url.searchParams.get('text') || '');
  });
  await openSongs(page);
  const dialog = dialogOf(page);
  // Newest save first, and no Find button (B3, B5).
  expect((await rowNames(page))[0]).toBe('Night Drive');
  await expect(dialog.getByRole('button', { name: 'Find' })).toHaveCount(0);
  // Each row has its Open or Set up (B9).
  await expect(dialog.getByRole('button', { name: 'Open in REAPER: Night Drive' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Set up: Glass Hours' })).toBeVisible();
  await shot(page, '2-row-buttons');
  // The list narrows as you type, with one request when typing pauses.
  await dialog.locator('#projectLibrarySearch').pressSequentially('pap', { delay: 40 });
  await expect(dialog.locator('#projectLibraryRows > tr')).toHaveCount(1);
  expect(await rowNames(page)).toEqual(['Paper Moons']);
  expect(searches).toEqual(['pap']);
  await shot(page, '2-typed');
  await page.keyboard.press('Enter');
  await expect(dialog.locator('#projectLibraryStatus')).toHaveText(
    'Request verified. Desktop launches are disabled in this sandbox.'
  );
  await shot(page, '2-enter-opened');
});

test('2.0 Enter on a song not set up starts the review and sets nothing up', async ({ page }) => {
  const writes = libraryWrites(page);
  await openSongs(page);
  const dialog = dialogOf(page);
  await dialog.locator('#projectLibrarySearch').fill('glass');
  await expect(dialog.locator('#projectLibraryRows > tr')).toHaveCount(1);
  await page.keyboard.press('Enter');
  // The existing review, reachable inside the dialog.
  const sheet = dialog.locator('[data-library-sheet]');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('heading', { level: 2 })).toContainText('Set up projects from');
  await shot(page, '2-enter-review');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(dialog).toBeVisible();
  expect(writes).toEqual([]);
});

test('2.0 a press on a row outside its button opens its pane; Enter with no match says so', async ({
  page
}) => {
  await openSongs(page);
  const dialog = dialogOf(page);
  await dialog
    .locator('#projectLibraryRows > tr', { hasText: 'Static Bloom' })
    .locator('td')
    .nth(3)
    .click();
  await expect(dialog.locator('#projectLibraryPaneTitle')).toHaveText('Static Bloom');
  await dialog.locator('#projectLibrarySearch').fill('no such song');
  await expect(dialog.locator('#projectLibraryEmpty')).toBeVisible();
  await dialog.locator('#projectLibrarySearch').press('Enter');
  await expect(dialog.locator('#projectLibraryStatus')).toHaveText(
    'Nothing matches, so there is nothing to open.'
  );
});

const heading = (page: Page, name: string) =>
  dialogOf(page).locator('#projectLibraryHeadRow th', {
    has: page.getByRole('button', { name, exact: true })
  });
const rangeInput = (page: Page, column: string, end: 'min' | 'max') =>
  dialogOf(page).locator(`[data-range-column="${column}"][data-range-end="${end}"]`);

test('3.0 the columns are Name and the Home’s own; a heading sorts, and again reverses', async ({
  page
}) => {
  await openSongs(page);
  const dialog = dialogOf(page);
  expect(
    await dialog.locator('#projectLibraryHeadRow .project-library-sort').allTextContents()
  ).toEqual(['Name', 'Last saved', 'Tempo', 'Length', 'Tracks']);
  // The song's group sits under its name (B6).
  await expect(
    dialog
      .locator('#projectLibraryRows > tr', { hasText: 'Night Drive' })
      .locator('.project-library-group')
  ).toHaveText('Album One');
  await expect(heading(page, 'Last saved')).toHaveAttribute('aria-sort', 'descending');
  await heading(page, 'Tempo').getByRole('button').click();
  await expect(heading(page, 'Tempo')).toHaveAttribute('aria-sort', 'ascending');
  await expect
    .poll(() => rowNames(page))
    .toEqual([
      'Static Bloom',
      'Glass Hours',
      'Second Wind',
      'Low Tide',
      'Night Drive',
      'Paper Moons',
      'Late Signal',
      'Rough Sketch'
    ]);
  await heading(page, 'Tempo').getByRole('button').click();
  await expect(heading(page, 'Tempo')).toHaveAttribute('aria-sort', 'descending');
  // A song with no tempo is last both times.
  await expect
    .poll(() => rowNames(page))
    .toEqual([
      'Late Signal',
      'Paper Moons',
      'Night Drive',
      'Low Tide',
      'Second Wind',
      'Glass Hours',
      'Static Bloom',
      'Rough Sketch'
    ]);
  await expect(
    dialog
      .locator('#projectLibraryRows > tr', { hasText: 'Rough Sketch' })
      .locator('td.project-library-fact')
      .first()
  ).toHaveText('—');
  await shot(page, '3-tempo-descending');
});

test('3.0 a lowest and a highest Tempo keep only the songs in that range, and are remembered', async ({
  page
}) => {
  await openSongs(page);
  const dialog = dialogOf(page);
  await dialog.locator('.project-library-filters > summary').click();
  await dialog.getByRole('textbox', { name: 'Lowest Tempo' }).fill('100');
  await dialog.getByRole('textbox', { name: 'Highest Tempo' }).fill('130');
  await dialog.getByRole('button', { name: 'Apply filters' }).click();
  await expect.poll(() => rowNames(page)).toEqual(['Night Drive', 'Low Tide', 'Second Wind']);
  await expect(dialog.locator('#projectLibraryApplied')).toHaveText('Tempo 100–130');
  await shot(page, '3-tempo-range');
  // Remembered across a reload, like the other filters (B11).
  await page.reload();
  await songsButton(page).click();
  await expect.poll(() => rowNames(page)).toEqual(['Night Drive', 'Low Tide', 'Second Wind']);
  await expect(rangeInput(page, 'tempo_bpm', 'min')).toHaveValue('100');
  await expect(rangeInput(page, 'tempo_bpm', 'max')).toHaveValue('130');
});

test('3.0 with song details off only Last saved shows, and a sort by Tempo falls back to it', async ({
  page
}) => {
  await openSongs(page);
  const dialog = dialogOf(page);
  await heading(page, 'Tempo').getByRole('button').click();
  await expect(heading(page, 'Tempo')).toHaveAttribute('aria-sort', 'ascending');
  await page.keyboard.press('Escape');
  // The Home now answers as it does with its switch off: its tree shows Last
  // saved alone. (The real switch is not flipped: turning it back on can start
  // reading project files.)
  await page.route('**/assistant-program/library/roots*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.columns = [{ id: 'last_saved', label: 'Last saved', kind: 'last_saved' }];
    body.song_details = { ...(body.song_details || {}), state: 'off' };
    await route.fulfill({ response, json: body });
  });
  await songsButton(page).click();
  await expect(dialog.locator('#projectLibraryHeadRow .project-library-sort')).toHaveText([
    'Name',
    'Last saved'
  ]);
  await expect(dialog.locator('#projectLibraryColumnsOff')).toBeVisible();
  await expect(
    dialog.getByRole('link', { name: 'Turn them on in Team and settings' })
  ).toHaveAttribute('href', `${home}/assistant#projectLibrarySongDetails`);
  await expect(heading(page, 'Last saved')).toHaveAttribute('aria-sort', 'descending');
  expect((await rowNames(page))[0]).toBe('Night Drive');
  await shot(page, '3-details-off');
});

test('3.0 a lowest above the highest says so and asks for nothing', async ({ page }) => {
  await openSongs(page);
  const dialog = dialogOf(page);
  const searches: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/assistant-program/library/projects'))
      searches.push(request.url());
  });
  await dialog.locator('.project-library-filters > summary').click();
  await dialog.getByRole('textbox', { name: 'Lowest Tempo' }).fill('140');
  await dialog.getByRole('textbox', { name: 'Highest Tempo' }).fill('100');
  await dialog.getByRole('button', { name: 'Apply filters' }).click();
  await expect(dialog.locator('#projectLibraryStatus')).toHaveText(
    'The lowest Tempo is above the highest.'
  );
  await expect(dialog.getByRole('textbox', { name: 'Lowest Tempo' })).toBeFocused();
  await expect(dialog.locator('#projectLibraryRows > tr')).toHaveCount(8);
  expect(searches).toEqual([]);
});

test('4.0 a song’s “Open in Home” opens the Songs dialog on that song', async ({ page }) => {
  const writes = libraryWrites(page);
  await page.goto('/workspaces/night-drive');
  const open = page.getByRole('link', { name: 'Open in Home' }).first();
  await expect(open).toHaveAttribute(
    'href',
    /^\/workspaces\/music-production-home\?panel=songs&song=night-drive$/
  );
  await open.click();
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#projectLibraryPaneTitle')).toHaveText('Night Drive');
  await requestGone(page);
  await shot(page, '4-open-in-home');
  expect(writes).toEqual([]);
});

test('4.0 an old link to a song’s session notes on Team and settings opens the dialog on them', async ({
  page
}) => {
  await page.goto(`${home}/assistant#project-session=paper-moons`);
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${home}(\\?|$)`));
  await expect(dialog.locator('#projectLibraryPaneTitle')).toHaveText('Paper Moons');
  await expect(dialog.getByRole('tab', { name: 'Sessions' })).toHaveAttribute(
    'aria-selected',
    'true'
  );
});

test('4.0 a link to a folder control still lands on Team and settings', async ({ page }) => {
  await page.goto(`${home}/assistant#projectLibrarySongDetails`);
  await expect(page.locator('#projectLibrarySongDetailsTitle')).toBeFocused();
  await expect(dialogOf(page)).toHaveCount(0);
});
