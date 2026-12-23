// Pick a place, in My Places, end to end on a disposable demo server.
//
//   ./scripts/demo-server.sh 8941 "$SANDBOX"
//   MY_PLACES_PICK_SANDBOX="$SANDBOX" PLAYWRIGHT_BASE_URL=http://localhost:8941 \
//     npx playwright test tests/my-places-pick.spec.ts --workers=1
//
// The `before restart` tests need an empty Saved. Restart the server on the
// same sandbox and run again with MY_PLACES_PICK_PHASE=after for the rest.
// MY_PLACES_PICK_EVIDENCE names a folder for screenshots.
//
// The browser resolves no name except localhost, so an address it is handed
// goes nowhere. To refuse the server's own outside connections too, start it
// with sandbox-exec as in saved-links.spec.ts.
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { makeZip } from './helpers/make-zip.mjs';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

const sandbox = process.env.MY_PLACES_PICK_SANDBOX;
const evidence = process.env.MY_PLACES_PICK_EVIDENCE;
const after = process.env.MY_PLACES_PICK_PHASE === 'after';

const REEL = 'https://www.instagram.com/reel/C8abcDEFghi/?igsh=MzRl';
const LOOSE = 'https://www.instagram.com/reel/OnNoPlace99/';
const BLUE =
  'https://www.google.com/maps/place/Blue+Door/@35.66,139.71,17z/data=!4m2!3m1!1s0x60188b:0x4c1';
const DIRECTIONS = 'https://www.google.com/maps/dir/?api=1&destination=Blue+Door+Caf%C3%A9+Aoyama';

test.describe.configure({ mode: 'serial' });
test.skip(!sandbox, 'Use a fresh disposable demo; set MY_PLACES_PICK_SANDBOX to its root.');

let context: BrowserContext;
let page: Page;
const outside: string[] = [];
const sent: string[] = [];
const heard: string[] = [];

test.beforeAll(async ({ baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  const browser = await chromium.launch({
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']
  });
  context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 860 } });
  context.on('request', request => {
    const { hostname, protocol, pathname, search } = new URL(request.url());
    if (hostname === 'localhost' && pathname.startsWith('/api/saved-')) {
      sent.push(`${request.method()} ${pathname}${search}`);
    }
    // The page templates' own CDN files are answered from node_modules.
    if (!protocol.startsWith('http') || hostname === 'localhost') return;
    if (/(^|\.)(jsdelivr\.net|fonts\.googleapis\.com|gstatic\.com)$/.test(hostname)) return;
    outside.push(request.url());
  });
  page = await context.newPage();
  page.on('console', message => heard.push(message.text()));
  page.on('pageerror', error => heard.push(`pageerror ${error.message}`));
  await installLocalCdn(page);
  await skipOnboarding(page);
});

test.afterAll(async () => {
  await context?.browser()?.close();
});

const dialog = () => page.locator('#savedLinksModal');
const tab = (name: 'library' | 'places') => dialog().locator(`[data-pane-button="${name}"]`);
const section = () => dialog().locator('[data-pick]');
const from = () => section().getByRole('combobox', { name: 'Pick from' });
const picked = () => section().getByRole('group', { name: 'Picked place' });
const why = () => picked().locator('#myPlacesPickWhy');
const suggested = () => picked().getByRole('heading');
const spoken = () => section().getByRole('status');
const press = (name: string) => section().getByRole('button', { name, exact: true }).click();
const card = (name: string) =>
  dialog()
    .locator('.my-places-item')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });

async function shot(name: string) {
  if (!evidence) return;
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter(a => a instanceof CSSTransition)
        .map(a => a.finished)
    )
  );
  await page.screenshot({ path: join(evidence, `${name}.png`) });
}

async function openPlaces() {
  await page
    .locator('.saved-links-control')
    .getByRole('button', { name: 'Saved', exact: true })
    .click();
  await expect(dialog().locator(':focus')).toHaveCount(1);
  await tab('places').click();
}

type Place = {
  id: string;
  name: string;
  area: string;
  note: string;
  visited: boolean;
  want_to_go: boolean;
  favorite: boolean;
  revision: number;
  destination: string;
  posts: string[];
  collections: Array<{ id: string; name: string }>;
};

async function stored() {
  const reply = await page.request.get('/api/saved-links');
  expect(reply.ok(), await reply.text()).toBeTruthy();
  return (await reply.json()) as { items: Array<{ id: string; url: string }>; places: Place[] };
}
const named = async (name: string) => (await stored()).places.find(p => p.name === name)!;

async function elsewhere(method: 'PATCH' | 'PUT' | 'POST' | 'DELETE', path: string, data?: object) {
  const reply = await page.request.fetch(path, {
    method,
    headers: { Origin: new URL(page.url()).origin, 'Content-Type': 'application/json' },
    data
  });
  expect(reply.ok(), await reply.text()).toBeTruthy();
}
const make = (name: string, more: object = {}) =>
  elsewhere('POST', '/api/saved-places', { id: crypto.randomUUID(), name, ...more });
const visit = async (name: string, on: boolean) =>
  elsewhere('PUT', `/api/saved-places/${(await named(name)).id}/marks/visited`, { on });

// What another window changed arrives with the next load.
async function reload() {
  await tab('library').click();
  const loaded = page.waitForResponse('**/api/saved-links');
  await tab('places').click();
  await loaded;
}

// Follows a press that opens a tab, and returns every outside address it got.
async function handedOver(name: string) {
  const at = outside.length;
  const popup = context.waitForEvent('page');
  await section().getByRole('link', { name, exact: true }).click();
  const opened = await popup;
  await expect.poll(() => outside.length).toBeGreaterThan(at);
  await opened.close();
  await page.bringToFront();
  return outside.splice(at).filter(url => !url.endsWith('/favicon.ico'));
}

// The same press when Ori opens nothing: what its tab says instead.
async function toldInTab(name: string) {
  const popup = context.waitForEvent('page');
  await section().getByRole('link', { name, exact: true }).click();
  const opened = await popup;
  await opened.waitForLoadState();
  const text = await opened.locator('body').innerText();
  await opened.close();
  await page.bringToFront();
  return text;
}

// A change no route makes, written to the demo's own database.
function onDisk(sql: string, ...values: string[]) {
  execFileSync('python3', [
    '-c',
    'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); assert c.execute(sys.argv[2],sys.argv[3:]).rowcount == 1; c.commit()',
    join(sandbox!, 'sessions.db'),
    sql,
    ...values
  ]);
}

test.describe('before restart', () => {
  test.skip(after, 'MY_PLACES_PICK_PHASE=after');

  test('nothing to pick from: not loaded, no places, then no area and no collection', async () => {
    await page.goto('/?view=map');
    await page.route('**/api/saved-links', route => route.abort());
    await openPlaces();
    await expect(dialog().getByText('My Places couldn’t be loaded')).toBeVisible();
    await expect(section()).toBeHidden();
    await page.unroute('**/api/saved-links');
    await dialog().locator('[data-pane="places"] [data-retry]').click();
    await expect(dialog().getByText('No places yet')).toBeVisible();
    await expect(section()).toBeHidden();

    await make('Plain place');
    await reload();
    await expect(from().locator('option')).toHaveText(['All of My Places']);
    await press('Pick a place');
    await expect(suggested()).toHaveText('Plain place');
    await expect(why()).toHaveText(
      'Picked at random from the one place in My Places not marked Visited.'
    );
    await shot('01-one-plain-place');
    await elsewhere('DELETE', `/api/saved-places/${(await named('Plain place')).id}`);
    await reload();
    await expect(section()).toBeHidden();
  });

  test('a collection gives its one place, with why, the reason and the Reel', async () => {
    await elsewhere('POST', '/api/saved-links', { url: LOOSE, collection: 'Weekend' });
    await elsewhere('POST', '/api/saved-links', {
      url: LOOSE.replace('99', '98'),
      collection: 'Links only'
    });
    await elsewhere('POST', '/api/saved-links', { url: REEL });
    const reel = (await stored()).items.find(item => item.url === REEL)!;
    await make('Blue Door Café', {
      area: 'Aoyama',
      note: 'The matcha tart',
      collection: 'Weekend',
      destination: { url: BLUE },
      post: { link_id: reel.id }
    });
    await make('Been There', { area: 'AOYAMA', collection: 'Weekend' });
    await visit('Been There', true);
    await reload();
    // One Aoyama, and no collection that has only links.
    await expect(from().locator('option')).toHaveText(['All of My Places', /^aoyama$/i, 'Weekend']);
    const before = JSON.stringify(await stored());
    const requests = sent.length;
    await from().selectOption({ label: 'Weekend' });
    await expect(picked()).toBeHidden();
    await press('Pick a place');
    await expect(suggested()).toHaveText('Blue Door Café');
    await expect(suggested()).toBeFocused();
    await expect(suggested()).toHaveAccessibleDescription(/^Picked at random from the one place/);
    await expect(why()).toHaveText(
      'Picked at random from the one place in the collection “Weekend” not marked Visited.'
    );
    await expect(picked().getByText('Aoyama', { exact: true })).toBeVisible();
    await expect(picked().getByText('The matcha tart')).toBeVisible();
    await expect(picked().getByText(REEL)).toBeVisible();
    await shot('02-weekend');
    await press('Try another');
    await expect(picked().getByText('There is no other one to try')).toBeVisible();
    await expect(spoken()).toContainText('This is the only place in the collection “Weekend”');
    await expect(section().getByRole('button', { name: 'Try another' })).toBeFocused();
    await expect(suggested()).toHaveText('Blue Door Café');
    await shot('03-the-only-one');
    expect(sent.slice(requests)).toEqual([]);
    expect(JSON.stringify(await stored())).toBe(before);
  });

  test('two places alternate, and Try another keeps focus and is read out', async () => {
    await make('Second Garden', { collection: 'Weekend' });
    await reload();
    const requests = sent.length;
    let last = (await suggested().textContent())!;
    for (let i = 0; i < 6; i++) {
      await press('Try another');
      const now = (await suggested().textContent())!;
      expect(now).not.toBe(last);
      await expect(section().getByRole('button', { name: 'Try another' })).toBeFocused();
      await expect(spoken()).toContainText(now);
      await expect(why()).toContainText('from the 2 places in');
      last = now;
    }
    // A double click is one press.
    await section().getByRole('button', { name: 'Try another' }).dblclick();
    await expect(suggested()).not.toHaveText(last);
    last = (await suggested().textContent())!;
    // A set chosen anew still leaves out the last one, and forgets it on close.
    await from().selectOption({ index: 0 });
    await expect(picked()).toBeHidden();
    await press('Pick a place');
    await expect(suggested()).not.toHaveText(last);
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await openPlaces();
    await expect(picked()).toBeHidden();
    expect(sent.slice(requests).filter(line => line !== 'GET /api/saved-links')).toEqual([]);
  });

  test('the suggestion follows its card and other windows', async () => {
    await visit('Second Garden', true);
    await reload();
    await from().selectOption({ label: 'Weekend' });
    await press('Pick a place');
    await expect(suggested()).toHaveText('Blue Door Café');
    // Edited, then taken out of the collection.
    const blue = await named('Blue Door Café');
    const text = { name: 'Blue Door <b>', area: '', note: '', revision: blue.revision };
    await elsewhere('PATCH', `/api/saved-places/${blue.id}`, text);
    await reload();
    await expect(suggested()).toHaveText('Blue Door <b>');
    await expect(picked().getByText('The matcha tart')).toHaveCount(0);
    await card('Blue Door <b>').getByRole('button', { name: 'Take out of Weekend' }).click();
    await expect(why()).toContainText('It is no longer in the collection “Weekend”.');
    await elsewhere('POST', `/api/saved-places/${blue.id}/collections`, { name: 'Weekend' });
    const edited = await named('Blue Door <b>');
    await elsewhere('PATCH', `/api/saved-places/${blue.id}`, {
      name: blue.name,
      area: blue.area,
      note: blue.note,
      revision: edited.revision
    });
    await reload();
    await expect(why()).not.toContainText('no longer');

    // Marked on its card: the last one, so all of them are.
    await card('Blue Door Café').getByRole('button', { name: 'Visited' }).click();
    await expect(why()).toHaveText(
      '“Blue Door Café” is marked Visited, so it doesn’t come up. Every place in the collection “Weekend” is marked Visited.'
    );
    await expect(card('Blue Door Café').getByRole('button', { name: 'Visited' })).toBeFocused();
    await expect(section().getByRole('button', { name: 'Try another' })).toBeHidden();
    await expect(picked().getByText('turn off Visited on its card')).toBeVisible();
    await press('Pick a place');
    await expect(why()).toHaveText('Every place in the collection “Weekend” is marked Visited.');
    await expect(why()).toBeFocused();
    await shot('04-all-visited');
    await make('Elsewhere', { area: 'Ueno' });
    await reload();
    await press('Pick from all of My Places');
    await expect(suggested()).toHaveText('Elsewhere');
    await expect(from()).toHaveValue('all:');

    // Removed in another window, with others left to try.
    await visit('Blue Door Café', false);
    await elsewhere('DELETE', `/api/saved-places/${(await named('Elsewhere')).id}`);
    await reload();
    await expect(why()).toContainText('“Elsewhere” was removed, or joined with another place.');
    await press('Try another');
    await expect(suggested()).toHaveText('Blue Door Café');
    expect(outside).toEqual([]);
    expect(heard.filter(line => /Blue Door|Weekend|pageerror/.test(line))).toEqual([]);
  });

  test('an area picks from its places in any letter case, and a removed one is named as it was last', async () => {
    await make('Ginza One', { area: 'Ginza' });
    await make('Ginza Two', { area: 'GINZA' });
    await reload();
    const area = from().locator('option', { hasText: /^ginza$/i });
    await expect(area).toHaveCount(1);
    const label = (await area.textContent())!;
    await from().selectOption({ label });
    // A double click is one press here too.
    await section().getByRole('button', { name: 'Pick a place' }).dblclick();
    await expect(why()).toHaveText(
      `Picked at random from the 2 places in the area “${label}” not marked Visited.`
    );
    const names = [await suggested().textContent()];
    await press('Try another');
    names.push(await suggested().textContent());
    expect(names.sort()).toEqual(['Ginza One', 'Ginza Two']);
    const now = await named((await suggested().textContent())!);
    await elsewhere('PATCH', `/api/saved-places/${now.id}`, {
      name: 'Renamed',
      area: now.area,
      note: now.note,
      revision: now.revision
    });
    await reload();
    await expect(suggested()).toHaveText('Renamed');
    await elsewhere('DELETE', `/api/saved-places/${now.id}`);
    await reload();
    await expect(why()).toContainText('“Renamed” was removed, or joined with another place.');
    await press('Pick a place');
    await section().getByRole('button', { name: 'Pick a place' }).focus();
    const { id } = (await stored()).places.find(p => /^ginza$/i.test(p.area))!;
    await elsewhere('DELETE', `/api/saved-places/${id}`);
    await reload();
    await expect(from()).toHaveValue('all:');
  });

  test('each press hands over one address, and changes nothing', async () => {
    await from().selectOption({ label: 'Weekend' });
    await press('Pick a place');
    await expect(suggested()).toHaveText('Blue Door Café');
    const before = JSON.stringify(await stored());
    await expect(picked().getByText('sends it only this name and area')).toBeVisible();
    await expect(picked().getByText('decides where the route starts')).toBeVisible();
    await expect(picked().getByText('which goes to www.google.com')).toBeVisible();
    await shot('05-ways-to-go');
    expect(await handedOver('Directions')).toEqual([DIRECTIONS]);
    expect(await handedOver('Open in Google Maps')).toEqual([BLUE]);
    expect(await handedOver('Open www.instagram.com')).toEqual([REEL]);
    expect(JSON.stringify(await stored())).toBe(before);
    await page.reload();
    await openPlaces();
    await expect(picked()).toBeHidden();
    expect(JSON.stringify(await stored())).toBe(before);
    await expect(card('Blue Door Café').getByRole('button', { name: 'Visited' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  test('Mark visited sets that mark only, and Undo brings the place back', async () => {
    const before = await named('Blue Door Café');
    await elsewhere('PUT', `/api/saved-places/${before.id}/marks/want_to_go`, { on: true });
    await reload();
    await from().selectOption({ label: 'Weekend' });
    await press('Pick a place');
    const requests = sent.length;
    // A double click is one change. Its second click lands on nothing.
    await section().getByRole('button', { name: 'Mark visited' }).dblclick();
    await expect(why()).toHaveText(
      '“Blue Door Café” is marked Visited, so it doesn’t come up. Every place in the collection “Weekend” is marked Visited.'
    );
    await expect(why()).toBeFocused();
    await page.waitForTimeout(300);
    const path = `/api/saved-places/${before.id}/marks/visited`;
    expect(sent.slice(requests)).toEqual([`PUT ${path}`]);
    expect(await named('Blue Door Café')).toEqual({ ...before, want_to_go: true, visited: true });
    await shot('06-marked-visited');
    await press('Undo');
    await expect(suggested()).toHaveText('Blue Door Café');
    await expect(suggested()).toBeFocused();
    expect(sent.slice(requests)).toEqual([`PUT ${path}`, `PUT ${path}`]);
    expect(await named('Blue Door Café')).toEqual({ ...before, want_to_go: true });
    await press('Pick a place');
    await expect(suggested()).toHaveText('Blue Door Café');
    expect(outside).toEqual([]);
  });

  test('a mark that is not confirmed leaves the suggestion, and says so', async () => {
    await page.route('**/marks/visited', route => route.abort());
    await press('Mark visited');
    await expect(picked().getByText('Ori couldn’t confirm that')).toBeVisible();
    await expect(spoken()).toContainText('Ori couldn’t confirm that');
    await expect(suggested()).toHaveText('Blue Door Café');
    await expect(section().getByRole('button', { name: 'Mark visited' })).toBeFocused();
    await expect(from()).toBeEnabled();
    await shot('07-not-confirmed');
    await page.unroute('**/marks/visited');
    // Marked in another window before the press: it is what was asked for.
    await visit('Blue Door Café', true);
    await press('Mark visited');
    await expect(why()).toContainText('“Blue Door Café” is marked Visited');
    await page.route('**/marks/visited', route => route.abort());
    await press('Undo');
    await expect(picked().getByText('Ori couldn’t confirm that')).toBeVisible();
    await expect(why()).toContainText('“Blue Door Café” is marked Visited');
    await page.unroute('**/marks/visited');
    await press('Undo');
    await expect(suggested()).toHaveText('Blue Door Café');
    // Focus that has moved on while Ori waits is not taken back.
    await page.route('**/marks/visited', async route => {
      await new Promise(done => setTimeout(done, 500));
      await route.abort();
    });
    await press('Mark visited');
    const way = section().getByRole('link', { name: 'Directions' });
    await way.focus();
    await expect(picked().getByText('Ori couldn’t confirm that')).toBeVisible();
    await expect(way).toBeFocused();
    await page.unroute('**/marks/visited');
    // Closed before the answer: the mark is kept, and nothing is shown for it.
    await page.route('**/marks/visited', async route => {
      await new Promise(done => setTimeout(done, 700));
      await route.continue();
    });
    const answered = page.waitForResponse('**/marks/visited');
    await press('Mark visited');
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await answered;
    await page.unroute('**/marks/visited');
    await expect(page.locator('.saved-links-control button:focus')).toHaveCount(1);
    await openPlaces();
    await expect(picked()).toBeHidden();
    expect((await named('Blue Door Café')).visited).toBe(true);
    await visit('Blue Door Café', false);
    await reload();
  });

  test('without a destination there is a search, and no directions', async () => {
    await visit('Second Garden', false);
    await reload();
    await from().selectOption({ label: 'Weekend' });
    await press('Pick a place');
    if ((await suggested().textContent()) !== 'Second Garden') await press('Try another');
    await expect(suggested()).toHaveText('Second Garden');
    await expect(section().getByRole('link')).toHaveText(['Search Google Maps']);
    await expect(picked().getByText('sends it only this name.')).toBeVisible();
    await shot('08-no-destination');
    const before = JSON.stringify(await stored());
    expect(await handedOver('Search Google Maps')).toEqual([
      'https://www.google.com/maps/search/?api=1&query=Second+Garden'
    ]);
    expect(JSON.stringify(await stored())).toBe(before);
  });

  test('gone or changed in another window before the press', async () => {
    await make('Going', {
      collection: 'Going',
      destination: { url: 'https://going.example.com/' }
    });
    await reload();
    await from().selectOption({ label: 'Going' });
    await press('Pick a place');
    // A destination that is not Maps is named by where it leads.
    await expect(section().getByRole('link', { name: 'Open going.example.com' })).toBeVisible();
    const going = await named('Going');
    await elsewhere('DELETE', `/api/saved-places/${going.id}/links/${going.destination}`);
    expect(await toldInTab('Directions')).toContain('has no destination now');
    await elsewhere('DELETE', `/api/saved-places/${going.id}`);
    expect(await toldInTab('Directions')).toContain('no longer in My Places');
    await press('Mark visited');
    await expect(why()).toContainText('“Going” was removed, or joined with another place.');
    await expect(why()).toBeFocused();
    await expect(from()).toHaveValue('all:');
    await press('Try another');
    await expect(suggested()).toBeVisible();
    expect(outside).toEqual([]);
  });

  test('an address that is not safe is not opened', async () => {
    await make('Unsafe', {
      collection: 'Unsafe',
      destination: { url: 'https://unsafe.example.com/' }
    });
    const { destination } = await named('Unsafe');
    onDisk(
      'UPDATE saved_links SET url=? WHERE id=?',
      'https://me:pw@unsafe.example.com/',
      destination
    );
    await reload();
    await from().selectOption({ label: 'Unsafe' });
    await press('Pick a place');
    await expect(picked().getByText('Ori won’t open this address')).toBeVisible();
    await expect(section().getByRole('link')).toHaveText(['Directions']);
    expect(await handedOver('Directions')).toEqual([
      'https://www.google.com/maps/dir/?api=1&destination=Unsafe'
    ]);
    await elsewhere('DELETE', `/api/saved-places/${(await named('Unsafe')).id}`);
  });

  test('a collection brought in from Takeout can be picked from', async () => {
    const list = `Title,Note,URL,Tags,Comment
Quiet Garden,Go early,https://www.google.com/maps/place/Quiet+Garden/data=!4m2!3m1!1s0x60188b5e:0x4c3,,
Shared Roasters,,https://www.google.com/maps/place/Shared+Roasters/data=!4m2!3m1!1s0x60188b5e:0x4c2,,
`;
    await dialog().getByRole('button', { name: 'Bring over Google Maps lists' }).click();
    const panel = dialog().locator('[data-import]');
    await panel.locator('input[type="file"]').setInputFiles({
      name: 'takeout-list.zip',
      mimeType: 'application/zip',
      buffer: makeZip([{ name: 'Takeout/Saved/Kyoto list.csv', text: list }])
    });
    await panel.getByLabel('Kyoto list', { exact: true }).check();
    await panel.getByRole('button', { name: 'Read the ticked lists' }).click();
    await panel.getByRole('button', { name: /^Save/ }).click();
    await expect(card('Quiet Garden')).toBeVisible();
    await from().selectOption({ label: 'Kyoto list' });
    const requests = sent.length;
    await press('Pick a place');
    await expect(why()).toContainText('from the 2 places in the collection “Kyoto list”');
    const names = [await suggested().textContent()];
    await press('Try another');
    names.push(await suggested().textContent());
    expect(names.sort()).toEqual(['Quiet Garden', 'Shared Roasters']);
    expect(sent.slice(requests)).toEqual([]);
    await shot('09-from-takeout');
    expect(outside).toEqual([]);
  });

  test('another owner’s places are not offered', async () => {
    await make('Someone else’s', { area: 'Their area' });
    const { id } = await named('Someone else’s');
    onDisk('UPDATE saved_places SET owner_id=? WHERE id=?', 'other', id);
    await reload();
    await expect(from().locator('option', { hasText: 'Their area' })).toHaveCount(0);
    await from().selectOption({ index: 0 });
    await press('Pick a place');
    const { places } = await stored();
    await expect(why()).toContainText(`the ${places.filter(p => !p.visited).length} places`);
    for (const way of ['search', 'directions']) {
      const reply = await page.request.get(`/api/saved-places/${id}/${way}`, { maxRedirects: 0 });
      expect(reply.status(), way).toBe(404);
    }
  });

  test('narrow and wide, light and dark, and by keyboard alone', async () => {
    const long = 'Averyveryverylongnamewithoutanyspace'.repeat(5);
    await make(long, {
      area: 'Long '.repeat(19).trim(),
      note: 'A long reason, kept as it was typed. '.repeat(20),
      collection: 'A collection with a name as long as Ori lets one be, really',
      destination: { url: `https://${'long-host-'.repeat(5)}x.example.com/${'path'.repeat(60)}` }
    });
    await reload();
    for (const theme of ['light', 'dark']) {
      for (const [size, width, height] of [
        ['wide', 1280, 860],
        ['narrow', 320, 640]
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
        for (const [name, set] of [
          ['weekend', 'Weekend'],
          ['long', 'A collection with a name as long as Ori lets one be, really']
        ]) {
          await from().selectOption({ label: set });
          await press('Pick a place');
          if (name === 'weekend' && (await suggested().textContent()) !== 'Blue Door Café') {
            await press('Try another');
          }
          const overflow = await dialog().evaluate(node =>
            [
              node.querySelector('.modal-content')!,
              ...node.querySelectorAll('.modal-body:not([hidden])'),
              node.querySelector('.my-places-pick-card')!,
              document.documentElement
            ].map(e => e.scrollWidth - e.clientWidth)
          );
          expect(Math.max(...overflow), `${name} ${size} ${theme}`).toBeLessThanOrEqual(1);
          await from().scrollIntoViewIfNeeded();
          await shot(`10-${name}-${size}-${theme}`);
        }
      }
    }
    await page.setViewportSize({ width: 1280, height: 860 });
    await from().focus();
    await page.keyboard.type('Weekend');
    await expect(from().locator('option:checked')).toHaveText('Weekend');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(suggested()).toBeFocused();
    const first = await suggested().textContent();
    await page.keyboard.press('Shift+Tab');
    await expect(section().getByRole('button', { name: 'Try another' })).toBeFocused();
    await page.keyboard.press('Space');
    await expect(suggested()).not.toHaveText(first!);
    await page.keyboard.press('Space');
    await expect(suggested()).toHaveText(first!);
    await section().getByRole('button', { name: 'Mark visited' }).focus();
    await page.keyboard.press('Enter');
    await expect(why()).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(section().getByRole('button', { name: 'Undo' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(suggested()).toBeFocused();
    await expect(suggested()).toHaveText(first!);
    // Left for after the restart: one place marked by a pick, one not.
    await from().selectOption({ label: 'Weekend' });
    await press('Pick a place');
    if ((await suggested().textContent()) !== 'Second Garden') await press('Try another');
    await press('Mark visited');
    await expect(why()).toContainText('“Second Garden” is marked Visited');
    expect(outside).toEqual([]);
    expect(heard.filter(line => /Blue Door|Garden|Weekend|pageerror/.test(line))).toEqual([]);
  });
});

test.describe('after restart', () => {
  test.skip(!after, 'MY_PLACES_PICK_PHASE=after');

  test('the marks are as they were left, and no pick was remembered', async () => {
    await page.goto('/?view=map');
    await openPlaces();
    await expect(card('Second Garden')).toBeVisible();
    await expect(picked()).toBeHidden();
    await expect(from()).toHaveValue('all:');
    expect((await named('Second Garden')).visited).toBe(true);
    expect((await named('Blue Door Café')).visited).toBe(false);
    const kept = await page.evaluate(async () =>
      JSON.stringify([
        { ...localStorage },
        { ...sessionStorage },
        ((await indexedDB.databases?.()) || []).map(d => d.name),
        document.cookie,
        location.href
      ])
    );
    expect(kept).not.toMatch(/Blue Door|Garden|Weekend/);
    await from().selectOption({ label: 'Weekend' });
    await press('Pick a place');
    await expect(suggested()).toHaveText('Blue Door Café');
    await press('Try another');
    await expect(picked().getByText('There is no other one to try')).toBeVisible();
    expect(outside).toEqual([]);
  });
});
