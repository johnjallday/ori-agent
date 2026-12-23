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
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

const sandbox = process.env.MY_PLACES_PICK_SANDBOX;
const evidence = process.env.MY_PLACES_PICK_EVIDENCE;
const after = process.env.MY_PLACES_PICK_PHASE === 'after';

const REEL = 'https://www.instagram.com/reel/C8abcDEFghi/?igsh=MzRl';
const LOOSE = 'https://www.instagram.com/reel/OnNoPlace99/';
const BLUE =
  'https://www.google.com/maps/place/Blue+Door/@35.66,139.71,17z/data=!4m2!3m1!1s0x60188b:0x4c1';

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
});
