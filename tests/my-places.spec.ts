// My Places, end to end on a disposable demo server.
//
//   ./scripts/demo-server.sh 8938 "$SANDBOX"
//   MY_PLACES_SANDBOX="$SANDBOX" PLAYWRIGHT_BASE_URL=http://localhost:8938 \
//     npx playwright test tests/my-places.spec.ts --workers=1
//
// The `before restart` tests need an empty Saved. Restart the server on the
// same sandbox and run again with MY_PLACES_PHASE=after for the rest.
// MY_PLACES_EVIDENCE names a folder for screenshots.
//
// The browser resolves no name except localhost and one controlled site, so a
// Google address it is handed goes nowhere. To refuse the server's own outside
// connections too, start it with sandbox-exec as in saved-links.spec.ts.
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

const sandbox = process.env.MY_PLACES_SANDBOX;
const evidence = process.env.MY_PLACES_EVIDENCE;
const after = process.env.MY_PLACES_PHASE === 'after';

const SITE = 'site.controlled.example';
const REEL = `http://${SITE}/reel/C8abcDEFghi/?igsh=MzRl`;
const maps = (name: string) =>
  `https://www.google.com/maps/place/${name}/@35.6654,139.7123,17z/data=!3m1!4b1!4m6!3m5!1s0x60188b:0x4c1`;
const KITSUNE = maps('Caf%C3%A9+Kitsun%C3%A9');
const KISSATEN = maps('%E5%96%AB%E8%8C%B6%E5%BA%97');
const SHORT = 'https://maps.app.goo.gl/AbCdEf123';

test.describe.configure({ mode: 'serial' });
test.skip(!sandbox, 'Use a fresh disposable demo; set MY_PLACES_SANDBOX to its root.');

let site: Server;
let context: BrowserContext;
let page: Page;
const visits: IncomingMessage[] = [];
const outside: string[] = [];
const sent: string[] = [];

test.beforeAll(async ({ baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  site = createServer((request, response) => {
    visits.push(request);
    response.setHeader('Content-Type', 'text/html');
    response.end('<h1>Controlled page</h1>');
  });
  await new Promise<void>(done => site.listen(0, '127.0.0.1', done));
  const { port } = site.address() as AddressInfo;
  const browser = await chromium.launch({
    args: [
      `--host-resolver-rules=MAP ${SITE}:80 127.0.0.1:${port}, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1`
    ]
  });
  context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 860 } });
  context.on('request', request => {
    const { hostname, protocol, pathname } = new URL(request.url());
    if (hostname === 'localhost' && pathname.startsWith('/api/saved-')) {
      sent.push(`${request.method()} ${pathname}`);
    }
    // The page templates' own CDN files are answered from node_modules.
    if (!protocol.startsWith('http') || hostname === 'localhost') return;
    if (/(^|\.)(jsdelivr\.net|fonts\.googleapis\.com|gstatic\.com)$/.test(hostname)) return;
    outside.push(request.url());
  });
  page = await context.newPage();
  await installLocalCdn(page);
  await skipOnboarding(page);
});

test.afterAll(async () => {
  await context?.browser()?.close();
  site?.close();
});

const dialog = () => page.locator('#savedLinksModal');
const control = (name: 'Save to Ori' | 'Saved') =>
  page.locator('.saved-links-control').getByRole('button', { name, exact: true });
const tab = (name: 'save' | 'library' | 'places') =>
  dialog().locator(`[data-pane-button="${name}"]`);
const cards = () => dialog().locator('.my-places-item');
const card = (name: string) =>
  cards().filter({ has: page.getByRole('heading', { name, exact: true }) });
const saves = () => dialog().locator('.saved-links-row');
const save = (text: string) => saves().filter({ hasText: text });
const adding = () => dialog().locator('[data-add-place]');
const field = (scope: ReturnType<typeof dialog>, label: string) =>
  scope.getByLabel(label, { exact: false }).first();
const press = (scope: ReturnType<typeof dialog>, name: string) =>
  scope.getByRole('button', { name, exact: true }).click();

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

async function open(name: 'Save to Ori' | 'Saved') {
  await control(name).click();
  await expect(dialog().locator(':focus')).toHaveCount(1);
}

type Place = {
  id: string;
  name: string;
  area: string;
  note: string;
  want_to_go: boolean;
  visited: boolean;
  favorite: boolean;
  revision: number;
  destination: string;
  posts: string[];
  collections: Array<{ name: string }>;
};
type Link = {
  id: string;
  url: string;
  title: string;
  note: string;
  collections: Array<{ name: string }>;
};

async function stored() {
  const reply = await page.request.get('/api/saved-links');
  expect(reply.ok(), await reply.text()).toBeTruthy();
  return (await reply.json()) as { items: Link[]; places: Place[] };
}

async function elsewhere(method: 'PATCH' | 'PUT' | 'POST' | 'DELETE', path: string, data?: object) {
  const reply = await page.request.fetch(path, {
    method,
    headers: { Origin: new URL(page.url()).origin, 'Content-Type': 'application/json' },
    data
  });
  expect(reply.ok(), await reply.text()).toBeTruthy();
}

// Follows a press that opens a tab, and returns the outside address it got.
async function handedOver(click: () => Promise<void>) {
  const from = outside.length;
  const popup = context.waitForEvent('page');
  await click();
  const opened = await popup;
  await expect.poll(() => outside.length).toBeGreaterThan(from);
  await opened.close();
  await page.bringToFront();
  return outside.splice(from).filter(url => !url.endsWith('/favicon.ico'));
}

test.describe('before restart', () => {
  test.skip(after, 'MY_PLACES_PHASE=after');

  test('a bare link is in Saved and is not a place', async () => {
    await page.goto('/?view=map');
    await open('Saved');
    await tab('places').click();
    await expect(dialog().getByText('No places yet')).toBeVisible();
    await expect(dialog().getByText('Add one by its name. A Google')).toBeVisible();
    await shot('01-no-places');
    await tab('save').click();
    await dialog().getByLabel('Link', { exact: true }).fill(REEL);
    await dialog().locator('#savedLinksNote').fill('Seen on a Sunday');
    await dialog().locator('#savedLinksCollection').fill('Food');
    await dialog().locator('[data-save]').click();
    await expect(saves()).toHaveCount(1);
    await tab('places').click();
    await expect(dialog().getByText('or choose Add to a place on a link in Saved')).toBeVisible();
    expect((await stored()).places).toEqual([]);
  });

  test('a destination is added from the Reel, with its name suggested', async () => {
    await tab('library').click();
    const reel = save(SITE);
    await press(reel, 'Add to a place');
    const requests = sent.length;
    await field(reel, 'Google Maps link').fill(KITSUNE);
    await expect(field(reel, 'Place name')).toHaveValue('Café Kitsuné');
    await expect(reel.getByText('Taken from the link')).toBeVisible();
    // Changing or clearing the link takes the suggestion along.
    await field(reel, 'Google Maps link').fill(SHORT);
    await expect(field(reel, 'Place name')).toHaveValue('');
    await field(reel, 'Google Maps link').fill(KITSUNE);
    await expect(field(reel, 'Place name')).toHaveValue('Café Kitsuné');
    expect(sent.slice(requests)).toEqual([]);
    expect(outside).toEqual([]);
    await field(reel, 'Area').fill('Aoyama');
    await field(reel, 'Reason').fill('The matcha tart');
    await field(reel, 'Collection').fill('Tokyo');
    await shot('02-connect-from-reel');
    await reel.getByRole('button', { name: 'Save place' }).dblclick();

    const place = card('Café Kitsuné');
    await expect(place.getByRole('heading')).toBeFocused();
    await expect(place.getByText('Aoyama')).toBeVisible();
    await expect(place.getByText('The matcha tart')).toBeVisible();
    await expect(place.locator('.saved-links-chips li > span')).toHaveText(['Tokyo']);
    await expect(place.locator('strong')).toHaveText(['www.google.com', SITE]);
    await shot('03-card');
    const { items, places } = await stored();
    expect(places).toHaveLength(1);
    expect(items).toHaveLength(2);
    expect(places[0]).toMatchObject({ want_to_go: false, visited: false, favorite: false });
    // The Reel is as it was, and says where it belongs.
    expect(items.find(i => i.url === REEL)).toMatchObject({ title: '', note: 'Seen on a Sunday' });
    await tab('library').click();
    await expect(reel.getByText('On the place')).toBeVisible();
    await expect(reel.locator('.saved-links-chips li > span')).toHaveText(['Food']);
    await reel.getByRole('button', { name: 'Café Kitsuné' }).click();
    await expect(place.getByRole('heading')).toBeFocused();
  });

  test('a typed name stays, and a short or refused link writes nothing by itself', async () => {
    await tab('save').click();
    const link = dialog().getByLabel('Link', { exact: true });
    const name = dialog().locator('#savedLinksName');
    await name.fill('My own name');
    await link.fill(KISSATEN);
    await expect(name).toHaveValue('My own name');
    await expect(dialog().locator('[data-suggested]')).toBeHidden();
    await name.fill('');
    await link.fill('');
    await link.fill(KISSATEN);
    await expect(name).toHaveValue('喫茶店');
    await shot('04-suggested-in-save');
    await link.fill(SHORT);
    await expect(name).toHaveValue('');
    // Saying it is a place asks for a name before anything is sent.
    await dialog().getByLabel('This is a place').check();
    const requests = sent.length;
    await dialog().locator('[data-save]').click();
    await expect(dialog().locator('#savedLinksStatus')).toContainText('needs a name');
    expect(sent.slice(requests)).toEqual([]);
    await dialog().getByLabel('This is a place').uncheck();
    await dialog().locator('[data-save]').click();
    await expect(save('maps.app.goo.gl')).toBeVisible();
    expect((await stored()).places).toHaveLength(1);

    await tab('places').click();
    await press(dialog(), 'Add a place');
    const secret = 'https://me:hunter2@www.google.com/maps/place/Secret/';
    await field(adding(), 'Google Maps link').fill(secret);
    await field(adding(), 'Place name').fill('Refused');
    await press(adding(), 'Save place');
    await expect(adding().getByText('can’t keep this link')).toBeVisible();
    await expect(field(adding(), 'Google Maps link')).toHaveValue(secret);
    await expect(field(adding(), 'Place name')).toHaveValue('Refused');
    // A failed request keeps the draft too, and Escape only puts it aside.
    await page.route('**/api/saved-places', route => route.abort());
    await field(adding(), 'Google Maps link').fill('');
    await press(adding(), 'Save place');
    await expect(adding().getByText('couldn’t confirm the save')).toBeVisible();
    await page.unroute('**/api/saved-places');
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await open('Saved');
    await tab('places').click();
    await expect(field(adding(), 'Place name')).toHaveValue('Refused');
    await press(adding(), 'Cancel');
    const now = await stored();
    expect(now.places).toHaveLength(1);
    expect(now.items).toHaveLength(3);
  });

  test('the same name in another area is another place, and a mark is its own', async () => {
    await press(dialog(), 'Add a place');
    await field(adding(), 'Place name').fill('café kitsuné');
    await expect(adding().getByText('Has the same name')).toBeVisible();
    await field(adding(), 'Place name').fill('Café Kitsuné');
    await field(adding(), 'Area').fill('Shinjuku');
    await field(adding(), 'Reason').fill('Closer to work');
    await field(adding(), 'Collection').fill('Tokyo');
    await shot('05-same-name-offer');
    await press(adding(), 'Save place');
    await expect(card('Café Kitsuné')).toHaveCount(2);
    const first = card('Café Kitsuné').filter({ hasText: 'Aoyama' });
    await first.getByRole('button', { name: 'Favorite' }).click();
    await expect(first.getByRole('button', { name: 'Favorite' })).toBeFocused();
    // A double click is one change, not on and off again.
    await first.getByRole('button', { name: 'Visited' }).dblclick();
    await expect(first.getByRole('button', { name: 'Visited' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.waitForTimeout(300);
    const { places } = await stored();
    expect(places.find(p => p.area === 'Aoyama')).toMatchObject({
      want_to_go: false,
      visited: true,
      favorite: true
    });
    expect(places.find(p => p.area === 'Shinjuku')).toMatchObject({
      want_to_go: false,
      visited: false,
      favorite: false,
      destination: ''
    });
  });

  test('one destination is one place: offered, cancelled, then joined', async () => {
    const second = () => cards().filter({ hasText: 'Shinjuku' });
    const before = JSON.stringify(await stored());
    await press(second(), 'Add destination');
    const row = cards().filter({ has: page.locator('form') });
    await field(row, 'Google Maps link').fill(KITSUNE);
    await press(row, 'Save destination');
    await expect(row.getByRole('heading', { name: 'Make them one place?' })).toBeVisible();
    await expect(row.getByText('already has this link')).toBeVisible();
    await expect(field(row, 'Reason')).toHaveValue('Closer to work\n\nThe matcha tart');
    await expect(row.getByText('Visited, Favorite')).toBeVisible();
    await shot('06-offer-to-join');
    await press(row, 'Cancel');
    expect(JSON.stringify(await stored())).toBe(before);
    await expect(card('Café Kitsuné')).toHaveCount(2);

    // Joined, when one of the two was changed in another window meanwhile.
    await press(second(), 'Add destination');
    await field(row, 'Google Maps link').fill(KITSUNE);
    await press(row, 'Save destination');
    await field(row, 'Name').fill('Kitsuné, joined');
    const other = (await stored()).places.find(p => p.area === 'Aoyama')!;
    await elsewhere('PATCH', `/api/saved-places/${other.id}`, {
      name: other.name,
      area: other.area,
      note: 'The matcha tart, and the garden',
      revision: other.revision
    });
    await press(row, 'Make them one place');
    await expect(row.getByText('changed in another window')).toBeVisible();
    await expect(row.getByText('and the garden')).toBeVisible();
    await expect(field(row, 'Name')).toHaveValue('Kitsuné, joined');
    expect((await stored()).places).toHaveLength(2);
    await field(row, 'Reason').fill('The matcha tart, and the garden. Closer to work');
    await row.getByRole('button', { name: 'Make them one place' }).dblclick();
    const joined = card('Kitsuné, joined');
    await expect(joined.getByRole('heading')).toBeFocused();
    await expect(cards()).toHaveCount(1);
    await expect(joined.locator('strong')).toHaveText(['www.google.com', SITE]);
    const { items, places } = await stored();
    expect(items).toHaveLength(3);
    expect(places).toHaveLength(1);
    expect(places[0]).toMatchObject({ area: 'Shinjuku', visited: true, favorite: true });
    expect(places[0].posts).toHaveLength(1);
  });

  test('two windows: a stale edit is refused and a mark survives an edit', async () => {
    const place = cards().first();
    await press(place, 'Edit');
    const [now] = (await stored()).places;
    await elsewhere('PUT', `/api/saved-places/${now.id}/marks/want_to_go`, { on: true });
    await field(place, 'Name').fill('Café Kitsuné');
    await field(place, 'Area').fill('Aoyama');
    await press(place, 'Save changes');
    await expect(place.getByRole('button', { name: 'Want to go' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await press(place, 'Edit');
    const [again] = (await stored()).places;
    await elsewhere('PATCH', `/api/saved-places/${now.id}`, { ...text(again), note: 'Elsewhere' });
    await field(place, 'Reason').fill('Here');
    await press(place, 'Save changes');
    await expect(place.getByText('changed in another window')).toBeVisible();
    await expect(field(place, 'Reason')).toHaveValue('Here');
    await press(place, 'Cancel');
    await expect(place.getByText('Elsewhere')).toBeVisible();
    await press(place, 'Edit');
    await field(place, 'Reason').fill('The matcha tart');
    await press(place, 'Save changes');
    await expect(place.getByText('The matcha tart')).toBeVisible();
  });

  test('a place found in Saved words, and the draft of a place removed elsewhere', async () => {
    await press(dialog(), 'Add a place');
    await field(adding(), 'Place name').fill('Hand typed & co');
    await field(adding(), 'Area').fill('Ueno');
    await field(adding(), 'Reason').fill('Private reason');
    await press(adding(), 'Save place');
    const hand = card('Hand typed & co');
    await expect(hand.getByText('None yet.')).toBeVisible();
    // The same Reel can be on two places.
    await press(hand, 'Add a saved link');
    await field(hand, 'Link, or words').fill('sunday');
    await shot('07-find-in-saved');
    await hand.getByRole('button', { name: `Add “${SITE}”` }).click();
    await expect(hand.getByText('Added. In Saved it is as it was.')).toBeVisible();
    await tab('library').click();
    await expect(save(SITE).getByText('On the place')).toHaveCount(2);
    await tab('places').click();
    await hand.getByRole('button', { name: `Unlink ${SITE}` }).click();
    await expect(hand.getByText('Unlinked. The link is still in Saved.')).toBeVisible();

    await press(dialog(), 'Add a place');
    await field(adding(), 'Place name').fill('Short lived');
    await press(adding(), 'Save place');
    const gone = cards().filter({ has: page.locator('form') });
    await press(card('Short lived'), 'Edit');
    await field(gone, 'Reason').fill('Unsaved words');
    const { id } = (await stored()).places.find(p => p.name === 'Short lived')!;
    await elsewhere('DELETE', `/api/saved-places/${id}`);
    await tab('library').click();
    await tab('places').click();
    await expect(field(gone, 'Reason')).toHaveValue('Unsaved words');
    await press(gone, 'Save changes');
    await expect(gone.getByText('no longer in My Places')).toBeVisible();
    await press(gone, 'Cancel');
    await expect(cards()).toHaveCount(2);
    expect(outside).toEqual([]);
    expect(visits).toHaveLength(0);
  });

  test('a destination given in another window is shown, never silently replaced', async () => {
    const hand = card('Hand typed & co');
    const { id } = (await stored()).places.find(p => p.area === 'Ueno')!;
    const elsewhereLink = maps('Ueno');
    await elsewhere('PUT', `/api/saved-places/${id}/destination`, {
      url: elsewhereLink,
      expected: ''
    });
    await press(hand, 'Want to go');
    await expect(hand.getByText(elsewhereLink)).toBeVisible();
    // Joining is refused when a destination appeared after the two were shown.
    const drop = async () => {
      const link = (await stored()).items.find(item => item.url === elsewhereLink)!;
      await elsewhere('DELETE', `/api/saved-links/${link.id}`);
      await tab('library').click();
      await tab('places').click();
      await expect(hand.getByText('None yet.')).toBeVisible();
    };
    await drop();
    await press(hand, 'Add destination');
    const row = cards().filter({ has: page.locator('form') });
    await field(row, 'Google Maps link').fill(KITSUNE);
    await press(row, 'Save destination');
    await expect(row.getByText('Joining can’t be undone')).toBeVisible();
    await elsewhere('PUT', `/api/saved-places/${id}/destination`, {
      url: elsewhereLink,
      expected: ''
    });
    for (let i = 0; i < 2; i++) {
      await press(row, 'Make them one place');
      await expect(row.getByText('Nothing was joined')).toBeVisible();
    }
    expect((await stored()).places).toHaveLength(2);
    await press(row, 'Cancel');
    await expect(hand.getByText(elsewhereLink)).toBeVisible();
    await drop();
    await press(hand, 'Want to go');
    await expect(hand.getByRole('button', { name: 'Want to go' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  test('from a link in Saved, one destination on two places is offered as one place', async () => {
    const short = (await stored()).items.find(item => item.url === SHORT)!;
    const held = crypto.randomUUID();
    await elsewhere('POST', '/api/saved-places', {
      id: held,
      name: 'Held',
      post: { link_id: short.id }
    });
    await tab('library').click();
    const row = save('maps.app.goo.gl');
    await expect(row.getByText('On the place')).toBeVisible();
    const before = JSON.stringify(await stored());
    await press(row, 'Add to a place');
    await expect(row.getByRole('button', { name: 'Add to “Held”' })).toBeVisible();
    await field(row, 'Place name').fill('hand');
    await row.getByRole('button', { name: 'Add to “Hand typed & co” · Ueno' }).click();
    const join = cards().filter({ has: page.locator('form') });
    await expect(join.getByRole('heading', { name: 'Make them one place?' })).toBeVisible();
    await expect(join.getByText('“Held” already has this link')).toBeVisible();
    await expect(field(join, 'Name')).toBeFocused();
    await press(join, 'Cancel');
    expect(JSON.stringify(await stored())).toBe(before);
    await elsewhere('DELETE', `/api/saved-places/${held}`);
  });

  test('a lost reply keeps later corrections, and a failed load keeps the form working', async () => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await tab('places').click();
    await press(dialog(), 'Add a place');
    await field(adding(), 'Place name').fill('Lost reply');
    await page.route('**/api/saved-places', async route => {
      await route.fetch();
      await route.abort();
    });
    await press(adding(), 'Save place');
    await expect(adding().getByText('couldn’t confirm the save')).toBeVisible();
    await page.unroute('**/api/saved-places');
    await field(adding(), 'Area').fill('Corrected');
    await press(adding(), 'Save place');
    await expect(adding().getByText('What you changed after that isn’t saved')).toBeVisible();
    await expect(field(adding(), 'Area')).toHaveValue('Corrected');
    await expect(card('Lost reply')).toHaveCount(1);
    // Sent again as it was first, it is simply the place already saved.
    await field(adding(), 'Area').fill('');
    await press(adding(), 'Save place');
    await expect(dialog().getByText('This place was already saved')).toBeVisible();
    await press(card('Lost reply'), 'Remove');
    await press(card('Lost reply'), 'Remove');
    await expect(cards()).toHaveCount(2);

    // Nothing loaded: the form still works, and offers come with the load.
    await page.route('**/api/saved-links', route => route.abort());
    await page.reload();
    await open('Saved');
    await tab('places').click();
    await expect(dialog().getByText('My Places couldn’t be loaded')).toBeVisible();
    await press(dialog(), 'Add a place');
    await field(adding(), 'Place name').fill('Hand typed & co');
    await field(adding(), 'Google Maps link').fill(KITSUNE);
    await press(adding(), 'Save place');
    await expect(adding().getByText('Nothing was saved')).toBeVisible();
    await expect(field(adding(), 'Place name')).toBeEnabled();
    await page.unroute('**/api/saved-links');
    await dialog().locator('[data-pane="places"] [data-retry]').click();
    await expect(adding().getByText('Has this same link')).toBeVisible();
    await expect(adding().getByText('Has the same name')).toBeVisible();
    await press(adding(), 'Cancel');
    expect(errors).toEqual([]);
    const now = await stored();
    expect([now.places.length, now.items.length]).toEqual([2, 3]);
  });
});

const text = ({ name, area, note, revision }: Place) => ({ name, area, note, revision });

test.describe('after restart', () => {
  test.skip(!after, 'MY_PLACES_PHASE=after');

  test('the card is back unchanged, and each press hands over one address', async () => {
    await page.goto('/?view=map');
    await open('Saved');
    await expect(saves()).toHaveCount(3);
    await tab('places').click();
    const place = card('Café Kitsuné');
    await expect(place.getByText('The matcha tart')).toBeVisible();
    await expect(place.getByText('Aoyama')).toBeVisible();
    await expect(place.locator('.saved-links-chips li > span')).toHaveText(['Tokyo']);
    for (const mark of ['Want to go', 'Visited', 'Favorite']) {
      await expect(place.getByRole('button', { name: mark })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
    }
    expect(outside).toEqual([]);
    expect(visits).toHaveLength(0);

    const opens = place.getByRole('link', { name: /^Open / });
    expect(await handedOver(() => opens.nth(0).click())).toEqual([KITSUNE]);
    expect(visits).toHaveLength(0);
    expect(await handedOver(() => opens.nth(1).click())).toEqual([REEL]);
    expect(visits.filter(v => v.url !== '/favicon.ico')).toHaveLength(1);
    expect(visits[0].headers.referer).toBeUndefined();

    const hand = card('Hand typed & co');
    await expect(hand.getByText('sends it this name and area')).toBeVisible();
    const [search, ...rest] = await handedOver(() =>
      hand.getByRole('link', { name: 'Search Google Maps' }).click()
    );
    expect(rest).toEqual([]);
    expect(search).toBe('https://www.google.com/maps/search/?api=1&query=Hand+typed+%26+co+Ueno');
    expect((await stored()).places.find(p => p.area === 'Ueno')!.destination).toBe('');
  });

  test('narrow, dark and keyboard', async () => {
    for (const theme of ['light', 'dark']) {
      for (const [size, width, height] of [
        ['wide', 1280, 860],
        ['narrow', 320, 640]
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
        for (const pane of ['save', 'library', 'places'] as const) {
          await tab(pane).focus();
          await page.keyboard.press('Enter');
          if (pane === 'places') {
            await dialog().getByRole('button', { name: 'Add a place' }).press('Enter');
            await expect(field(adding(), 'Google Maps link')).toBeFocused();
          }
          const overflow = await dialog().evaluate(node =>
            [
              node.querySelector('.modal-content')!,
              ...node.querySelectorAll('.modal-body:not([hidden])'),
              document.documentElement
            ].map(e => e.scrollWidth - e.clientWidth)
          );
          expect(Math.max(...overflow), `${pane} ${size} ${theme}`).toBeLessThanOrEqual(1);
          const tops = await dialog()
            .locator('[data-pane-button]')
            .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
          expect(new Set(tops).size, `tabs in one row, ${size}`).toBe(1);
          await shot(`08-${pane}-${size}-${theme}`);
        }
        await press(adding(), 'Cancel');
        await expect(dialog().locator('[data-add-place-button]')).toBeFocused();
        await card('Café Kitsuné').scrollIntoViewIfNeeded();
        await shot(`09-card-${size}-${theme}`);
      }
    }
    await page.setViewportSize({ width: 1280, height: 860 });
    // A whole place by keyboard alone.
    await dialog().locator('[data-add-place-button]').press('Enter');
    await page.keyboard.press('Tab'); // Fill in details
    await page.keyboard.press('Tab');
    await page.keyboard.type('Keyboard place');
    await page.keyboard.press('Enter');
    const made = card('Keyboard place');
    await expect(made.getByRole('heading')).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    const want = made.getByRole('button', { name: 'Want to go' });
    await expect(want).toHaveAttribute('aria-pressed', 'true');
    await expect(want).toBeFocused();
    await made.getByRole('button', { name: 'Remove' }).press('Enter');
    await expect(made.getByText('can’t be undone')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(made).toHaveCount(0);
    await expect(dialog().getByText('Removed from My Places')).toBeVisible();
  });

  test('unlinking and removing leave the other side alone', async () => {
    const place = card('Café Kitsuné');
    await place.getByRole('button', { name: `Unlink ${SITE}` }).click();
    await expect(place.getByText('Unlinked')).toBeVisible();
    await tab('library').click();
    const reel = save(SITE);
    await expect(reel.getByText('On the place')).toHaveCount(0);
    await expect(reel.getByText('Seen on a Sunday')).toBeVisible();
    await expect(reel.locator('.saved-links-chips li > span')).toHaveText(['Food']);

    // Back on by its name, from the Reel: an offer, and its own press.
    await press(reel, 'Add to a place');
    await field(reel, 'Place name').fill('kits');
    await reel.getByRole('button', { name: 'Add to “Café Kitsuné” · Aoyama' }).click();
    await expect(place.getByRole('heading')).toBeFocused();
    await expect(place.locator('strong')).toHaveText(['www.google.com', SITE]);

    // Removing the destination from Saved leaves a place without it.
    await tab('library').click();
    const destination = saves().filter({
      has: page.getByRole('heading', { name: 'Café Kitsuné', exact: true })
    });
    await expect(destination.getByText('Destination of')).toBeVisible();
    await expect(destination.getByRole('button', { name: 'Add to a place' })).toHaveCount(0);
    await destination.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(destination.getByText('stays in My Places without this link')).toBeVisible();
    await shot('10-remove-destination');
    await press(destination, 'Remove');
    await expect(saves()).toHaveCount(2);
    await tab('places').click();
    await expect(place.getByText('None yet.')).toBeVisible();
    // Removing the place leaves the Reel.
    await press(place, 'Remove');
    await expect(place.getByText('Its links stay in Saved')).toBeVisible();
    await press(place, 'Remove');
    await expect(place).toHaveCount(0);
    expect((await stored()).items.map(i => i.url).sort()).toEqual([REEL, SHORT].sort());
    expect(outside).toEqual([]);
  });

  // Last: it fills My Places past the first page of 50.
  test('a long My Places shows the oldest card and filters', async () => {
    for (let i = 0; i < 55; i++) {
      await elsewhere('POST', '/api/saved-places', {
        id: crypto.randomUUID(),
        name: `Filler ${i}`,
        collection: i % 2 ? 'Odd' : 'Even'
      });
    }
    await page.reload();
    await open('Saved');
    await tab('places').click();
    await expect(cards()).toHaveCount(50);
    await dialog().getByRole('button', { name: 'Show more' }).click();
    await expect(cards()).toHaveCount(56);
    await dialog().getByRole('searchbox').fill('UENO');
    await expect(cards()).toHaveCount(1);
    await expect(dialog().getByText('1 place matches.')).toBeVisible();
    await dialog().getByRole('searchbox').fill('nowhere at all');
    await expect(dialog().getByText('No places match')).toBeVisible();
    await press(dialog(), 'Clear search');
    await dialog().getByRole('combobox', { name: 'Collection' }).selectOption({ label: 'Odd' });
    await expect(cards()).toHaveCount(27);
  });
});
