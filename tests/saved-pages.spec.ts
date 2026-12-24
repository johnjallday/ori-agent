// A page of yours in Saved, end to end on a disposable demo server.
//
//   ./scripts/demo-server.sh 8944 "$SANDBOX"
//   PAGES_SANDBOX="$SANDBOX" PLAYWRIGHT_BASE_URL=http://localhost:8944 \
//     npx playwright test tests/saved-pages.spec.ts --workers=1
//
// The `before restart` tests need an empty Saved. Restart the server on the
// same sandbox and run again with PAGES_PHASE=after for the rest.
// PAGES_EVIDENCE names a folder for screenshots.
//
// The server reads the page and its feed, so a browser cannot answer either:
// here the read's own route is answered, and Keep, Forget and the list are real.
// savedlinkshttp/posted_test.go covers the real read. Set PAGES_OFFLINE=1 when
// the server was started with every outside connection refused, as in
// saved-links.spec.ts.
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

const sandbox = process.env.PAGES_SANDBOX;
const evidence = process.env.PAGES_EVIDENCE;
const after = process.env.PAGES_PHASE === 'after';

const MINE = 'https://studio.example.org/@me';
const BARE = 'https://plain.example.org/me';
const OTHER = 'https://news.example.org/story';
const post = (n: number) => `https://studio.example.org/p/${n}`;

test.describe.configure({ mode: 'serial' });
test.skip(!sandbox, 'Use a fresh disposable demo; set PAGES_SANDBOX to its root.');

let context: BrowserContext;
let page: Page;
let headers: Record<string, string>;
const outside: string[] = [];
let reads: Array<{ path: string; body: string | null }> = [];
let writes: string[] = [];
let answer: object = {};
let hold = false;
let release: () => void = () => {};
let real = false;

test.beforeAll(async ({ baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  headers = { Origin: new URL(baseURL!).origin, 'Content-Type': 'application/json' };
  const browser = await chromium.launch({
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']
  });
  context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 860 } });
  context.on('request', request => {
    const { hostname, protocol, pathname } = new URL(request.url());
    if (!protocol.startsWith('http')) return;
    if (hostname === 'localhost') {
      if (/^\/api\/saved-/.test(pathname) && request.method() !== 'GET') {
        if (!pathname.endsWith('/read')) writes.push(`${request.method()} ${pathname}`);
      }
      return;
    }
    if (/(^|\.)(jsdelivr\.net|fonts\.googleapis\.com|gstatic\.com)$/.test(hostname)) return;
    outside.push(request.url());
  });
  page = await context.newPage();
  await page.route(/\/api\/saved-pages\/(.+\/)?read$/, async route => {
    const request = route.request();
    reads.push({ path: new URL(request.url()).pathname, body: request.postData() });
    if (real) return route.continue();
    const json = answer;
    if (hold) await new Promise<void>(done => (release = done));
    await route.fulfill({ json }).catch(() => {}); // it may have been left
  });
  await installLocalCdn(page);
  await skipOnboarding(page);
  await page.goto('/?view=map');
});

test.beforeEach(() => {
  reads = [];
  writes = [];
  hold = false;
});
test.afterEach(() => expect(outside).toEqual([]));
test.afterAll(async () => {
  await context?.browser()?.close();
});

const dialog = () => page.locator('#savedLinksModal');
const pane = () => dialog().locator('.modal-body[data-pane="library"]');
const part = () => pane().locator('[data-posted]');
const panel = () => part().locator('.saved-links-posted-panel');
const entries = () => panel().locator('.saved-links-posted-list > li');
const boxes = () => panel().getByRole('checkbox');
const yours = () => part().getByRole('list', { name: 'Your pages' }).getByRole('listitem');
const rows = () => pane().locator('.saved-links-row');
const row = (text: string) => rows().filter({ hasText: text });
const link = () => panel().getByLabel('Link to a public page of yours');
const view = (name: 'list' | 'board') => pane().locator(`[data-view-button="${name}"]`);
const mark = (name: string) =>
  pane()
    .locator('[data-marks]')
    .getByRole('button', { name: new RegExp(`^${name} `) });
const named = (scope: ReturnType<typeof dialog>, name: string | RegExp) =>
  scope.getByRole('button', { name, exact: typeof name === 'string' });
const press = (scope: ReturnType<typeof dialog>, name: string | RegExp) =>
  named(scope, name).click();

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

async function openSaved() {
  await page
    .locator('.saved-links-control')
    .getByRole('button', { name: 'Saved', exact: true })
    .click();
  await expect(dialog().locator(':focus')).toHaveCount(1);
}

async function closeSaved() {
  await dialog().getByRole('button', { name: 'Close', exact: true }).last().press('Escape');
  await expect(dialog()).toBeHidden();
}

/** Opens the part for a page of yours, whatever an earlier test left there. */
async function hand(url: string) {
  if (!(await link().isVisible())) {
    if (await panel().isVisible()) await press(part(), 'See what you posted');
    await press(part(), 'See what you posted');
  }
  await link().fill(url);
  await press(panel(), 'See what’s there');
}

async function stored() {
  const reply = await page.request.get('/api/saved-links');
  expect(reply.ok()).toBeTruthy();
  return (await reply.json()) as {
    items: Array<{ id: string; title: string; url: string; mark: string }>;
    pages: Array<{ id: string; url: string; read_at: string }>;
  };
}

/** A change made in another window: this page does not know about it. */
async function elsewhere(method: 'post' | 'put' | 'delete', path: string, data?: object) {
  const reply = await page.request[method](path, { headers, data });
  expect(reply.ok(), await reply.text()).toBeTruthy();
}

const listed = (from = 1, to = 12, over: object = {}) => ({
  host: 'studio.example.org',
  title: 'Me',
  read_at: new Date().toISOString(),
  feed: {
    host: 'feeds.example.net',
    unusable: 1,
    more: false,
    entries: Array.from({ length: to - from + 1 }, (_, i) => ({
      url: post(from + i),
      host: 'studio.example.org',
      title: from + i === 5 ? '' : `Song <b>${from + i}</b>`,
      date: from + i === 4 ? '' : `2026-12-${String(22 - i).padStart(2, '0')}`,
      saved: false
    })),
    ...over
  }
});
const none = (problem: string, host = 'plain.example.org', title = '') => ({
  host,
  title,
  problem,
  read_at: new Date().toISOString()
});

test.describe('before restart', () => {
  test.skip(after, 'PAGES_PHASE=after');

  test('the way in is there while Saved is empty, and opening asks for nothing', async () => {
    await openSaved();
    await expect(pane().getByText('Nothing saved yet')).toBeVisible();
    await press(part(), 'See what you posted');
    await expect(link()).toBeFocused();
    await expect(panel()).toContainText('Ori reads this page once, now.');
    await expect(panel()).toContainText('reads that feed once too');
    await expect(panel()).toContainText('may be at another address');
    await shot('01-empty-form');
    // Nothing that Ori would refuse is sent.
    for (const [text, says] of [
      ['', 'Paste a link first.'],
      ['not a link', 'can’t keep this link'],
      [`https://example.org/${'a'.repeat(8000)}`, 'too long']
    ]) {
      await link().fill(text);
      await press(panel(), 'See what’s there');
      await expect(panel()).toContainText(says);
    }
    await press(panel(), 'Close');
    await expect(named(part(), 'See what you posted')).toBeFocused();
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });

  test('one press lists what was posted, with nothing ticked and nothing kept', async () => {
    await closeSaved();
    await elsewhere('post', '/api/saved-links', { url: post(2), title: 'Kept by hand' });
    await elsewhere('post', '/api/saved-links', { url: OTHER, title: 'A story' });
    const before = await stored();
    await openSaved();
    if ((await view('board').getAttribute('aria-pressed')) !== 'true') await view('board').click();
    await expect(rows()).toHaveCount(2);
    await expect(pane().locator('[data-marks]')).toBeHidden(); // nothing is made yet
    answer = listed();
    hold = true;
    await press(part(), 'See what you posted');
    await link().fill(MINE);
    // A double press and a held key are one read.
    await named(panel(), 'See what’s there').dblclick();
    await link().press('Enter');
    await expect(panel()).toContainText('Asking studio.example.org…');
    release();
    await expect(entries()).toHaveCount(12);
    expect(reads).toEqual([{ path: '/api/saved-pages/read', body: `{"url":"${MINE}"}` }]);
    await expect(boxes()).toHaveCount(11);
    for (const box of await boxes().all()) await expect(box).not.toBeChecked();
    await expect(named(panel(), /^Keep/)).toBeHidden();
    await expect(entries().nth(1)).toContainText('In Saved already');
    await expect(entries().nth(0)).toContainText('Song <b>1</b>'); // the text it is
    await expect(entries().nth(0)).toContainText('studio.example.org · Dec 22, 2026');
    await expect(entries().nth(4)).toContainText(post(5)); // no name
    await expect(panel()).toContainText('The list came from feeds.example.net.');
    await expect(panel()).toContainText('holds only its newest entries');
    await expect(panel()).toContainText('1 entry has no link Ori can keep');
    await expect(panel().getByRole('heading')).toBeFocused();
    await shot('02-listed');
    await page.reload();
    expect(await stored()).toEqual(before);
    expect(writes).toEqual([]);
    await openSaved();
    await expect(panel()).toBeHidden();
    await expect(named(part(), /^Your pages/)).toBeHidden();
  });

  test('Keep makes the ticked ones saves you made, in the feed’s order', async () => {
    await hand(MINE);
    await boxes().nth(0).check();
    await boxes().nth(1).check(); // the third entry: the second is in Saved
    await entries().nth(11).getByText('Song <b>12</b>').click();
    await expect(named(panel(), 'Keep 3 saves')).toBeVisible();
    await shot('03-ticked');
    await press(panel(), 'Keep 3 saves');
    await expect(rows()).toHaveCount(5);
    await expect(panel()).toBeHidden();
    await expect(pane()).toContainText('Kept 3 saves, marked You made.');
    await expect(row('Song <b>1</b>').getByRole('heading')).toBeFocused();
    const { items, pages } = await stored();
    expect(items.map(item => [item.url, item.mark])).toEqual([
      [post(1), 'made'],
      [post(3), 'made'],
      [post(12), 'made'],
      [OTHER, 'saved'],
      [post(2), 'saved']
    ]);
    expect(pages.map(kept => kept.url)).toEqual([MINE]);
    expect(writes).toEqual(['POST /api/saved-pages']);
    for (const name of ['list', 'board'] as const) {
      await view(name).click();
      await expect(rows().getByText('You made', { exact: true })).toHaveCount(3);
      await expect(rows().getByText('You saved', { exact: true })).toHaveCount(2);
      await expect(row('Kept by hand')).toContainText('You saved');
      await shot(`04-kept-${name}`);
    }
    await press(part(), 'Your pages (1)');
    await expect(yours()).toHaveCount(1);
    await expect(yours()).toContainText('You last kept from what Ori read on');
    await expect(yours()).toContainText('the saves you kept from it stay in Saved');
    await shot('05-your-pages');
  });

  test('Made and Saved narrow the board, with the search and in both views', async () => {
    await expect(mark('All')).toHaveText('All 5');
    await expect(mark('All')).toHaveAttribute('aria-pressed', 'true');
    await mark('Made').click();
    await expect(mark('Made')).toHaveText('Made 3');
    await expect(mark('Made')).toHaveAttribute('aria-pressed', 'true');
    await expect(rows()).toHaveCount(3);
    await expect(pane()).toContainText('3 saves match.');
    await press(pane(), 'Find pictures');
    await expect(pane().locator('[data-run]')).toContainText('Ori will read 3 saves');
    await pane().locator('[data-run]').getByRole('button', { name: 'Cancel' }).click();
    await view('list').click();
    await expect(rows()).toHaveCount(3);
    await shot('06-made-list');
    await view('board').click();
    await expect(rows()).toHaveCount(3);
    await mark('Saved').click();
    await expect(rows()).toHaveCount(2);
    // A form that is open stays, as under a search.
    await view('list').click();
    await press(row('A story'), 'Edit');
    await mark('Made').click();
    await expect(rows()).toHaveCount(4);
    await row('A story').getByRole('button', { name: 'Cancel' }).click();
    await expect(rows()).toHaveCount(3);
    await pane().getByRole('searchbox').fill('story');
    await expect(pane().getByText('No saves match')).toBeVisible();
    await press(pane(), 'Clear search');
    await expect(rows()).toHaveCount(5);
    await expect(mark('All')).toHaveAttribute('aria-pressed', 'true');
    // Not remembered: the browser keeps only the view.
    await mark('Made').click();
    expect(
      await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes('saved')))
    ).toEqual(['ori:saved-links-view:v1']);
    await page.reload();
    await openSaved();
    await expect(mark('All')).toHaveAttribute('aria-pressed', 'true');
    await expect(rows()).toHaveCount(5);
    expect(reads).toEqual([]);
  });

  test('Read again offers only what is not in Saved, as that changes', async () => {
    await press(part(), 'Your pages (1)');
    answer = listed();
    await press(yours(), 'Read again');
    await expect(entries()).toHaveCount(12);
    const { pages } = await stored();
    expect(reads).toEqual([{ path: `/api/saved-pages/${pages[0].id}/read`, body: null }]);
    await expect(boxes()).toHaveCount(8);
    await expect(entries().filter({ hasText: 'In Saved already' })).toHaveCount(4);
    await shot('07-read-again');
    // Removed here while the list is open: it is offered again, and kept again.
    await view('list').click();
    await press(row('Song <b>3</b>'), 'Remove');
    await press(row('Song <b>3</b>'), 'Remove');
    await expect(boxes()).toHaveCount(9);
    await entries().nth(2).getByRole('checkbox').check();
    // Saved in another window since: it is not doubled, and stays as it is.
    await entries().nth(5).getByRole('checkbox').check();
    await elsewhere('post', '/api/saved-links', { url: post(6), title: 'By hand too' });
    await mark('Saved').click(); // what is kept would be hidden behind this
    await press(panel(), 'Keep 2 saves');
    await expect(pane()).toContainText('Kept 1 save, marked You made.');
    await expect(pane()).toContainText('1 save was in Saved already, and stays as it was.');
    await expect(row('Song <b>3</b>').getByRole('heading')).toBeFocused();
    const now = await stored();
    expect(now.items).toHaveLength(6);
    expect(now.items.find(item => item.url === post(6))).toMatchObject({
      title: 'By hand too',
      mark: 'saved'
    });
    expect(now.pages).toHaveLength(1);
    expect(now.pages[0].read_at > pages[0].read_at).toBe(true);
    // A read that keeps nothing does not move the page's date.
    await press(yours(), 'Read again');
    await expect(entries()).toHaveCount(12);
    await press(panel(), 'Close');
    expect((await stored()).pages).toEqual(now.pages);
  });

  test('leaving ends a read, and an open list waits without being read again', async () => {
    const before = await stored();
    hold = true;
    await press(yours(), 'Read again');
    await expect(panel()).toContainText('Asking studio.example.org…');
    await dialog().locator('[data-pane-button="places"]').click();
    release();
    await dialog().locator('[data-pane-button="library"]').click();
    await expect(entries()).toHaveCount(0);
    hold = false;
    await hand(MINE);
    await boxes().first().check();
    await closeSaved();
    await openSaved();
    await expect(boxes().first()).toBeChecked();
    expect(reads).toHaveLength(2);
    // Closing the part ends its read too.
    hold = true;
    await press(part(), 'See what you posted');
    await hand(MINE);
    await expect(panel()).toContainText('Asking studio.example.org…');
    await press(panel(), 'Close');
    release();
    await expect(panel()).toBeHidden();
    expect(reads).toHaveLength(3);
    expect(await stored()).toEqual(before);
    expect(writes).toEqual([]);
  });

  test('a page without a list says why, and can be kept as one link', async () => {
    const before = await stored();
    for (const [reply, says] of [
      [none('sign_in'), 'wants you to sign in'],
      [none('too_far'), 'more times than Ori follows'],
      [none('blocked'), 'an address Ori won’t contact'],
      [listed(1, 0, { problem: 'too_large' }), 'too large for Ori to read'],
      [listed(1, 0, { problem: 'empty' }), 'no entries now'],
      [none('no_feed', 'plain.example.org', 'Plain me'), 'names no feed Ori can read']
    ] as const) {
      answer = reply;
      await hand(BARE);
      await expect(panel()).toContainText(says);
      await expect(panel()).toContainText('Nothing was saved.');
      await expect(entries()).toHaveCount(0);
      if (says.includes('sign in')) await shot('08-sign-in');
    }
    expect(await stored()).toEqual(before);
    expect(writes).toEqual([]);
    await expect(panel()).toContainText('as “Plain me”, marked You made. The page is listed too');
    await shot('09-no-feed');
    await press(panel(), 'Keep the page as one link');
    await expect(row('Plain me')).toContainText('You made');
    const now = await stored();
    expect(now.items).toHaveLength(before.items.length + 1);
    expect(now.items[0]).toMatchObject({ url: BARE, title: 'Plain me', mark: 'made' });
    expect(now.pages.map(kept => kept.url).sort()).toEqual([BARE, MINE].sort());
    // Read again now wants a sign-in. The link is in Saved, so there is nothing to keep.
    answer = none('sign_in');
    await press(yours().filter({ hasText: BARE }), 'Read again');
    await expect(panel()).toContainText('The link to this page is in Saved already.');
    await expect(named(panel(), 'Keep the page as one link')).toBeHidden();
    await press(panel(), 'Close');
  });

  test('a Keep that fails keeps the ticks, and says what would fit', async () => {
    const before = await stored();
    answer = listed();
    await hand(MINE);
    await press(panel(), 'Tick all');
    const failing = /\/api\/saved-pages$/;
    let reply: { status: number; json: object } | null = {
      status: 409,
      json: { error: 'limit', room: 2 }
    };
    await page.route(failing, route => (reply ? route.fulfill(reply) : route.abort()));
    const keep = named(panel(), /^Keep \d+ saves$/);
    await keep.click();
    await expect(panel()).toContainText('Saved has room for 2 more saves. Nothing was kept.');
    await expect(keep).toBeFocused();
    reply = null;
    await keep.click();
    await expect(panel()).toContainText('Try again: nothing is kept twice.');
    // Closed while it is under way: it still says that it failed.
    await page.unroute(failing);
    let answerKeep = () => {};
    await page.route(failing, async route => {
      await new Promise<void>(done => (answerKeep = done));
      await route.fulfill({ status: 409, json: { error: 'limit', room: 2 } });
    });
    await keep.click();
    await expect(panel()).toContainText('Keeping…');
    await press(panel(), 'Close');
    answerKeep();
    await expect(part()).toContainText('What you ticked was not kept: there is no room for it.');
    await page.unroute(failing);
    expect(await stored()).toEqual(before);
    await hand(MINE);
    await press(panel(), 'Tick all');
    await press(panel(), 'Untick all');
    await expect(keep).toBeHidden();
    await press(panel(), 'Close');
    expect(await stored()).toEqual(before);
  });

  test('a list shown while Saved could not be loaded still follows a removal', async () => {
    await elsewhere('post', '/api/saved-links', { url: post(9), title: 'Nine' });
    await closeSaved();
    await openSaved();
    await expect(row('Nine')).toHaveCount(1);
    answer = listed();
    (answer as ReturnType<typeof listed>).feed.entries[8].saved = true;
    (answer as ReturnType<typeof listed>).feed.entries[9].saved = true; // only the read knows
    const load = /\/api\/saved-links$/;
    await page.route(load, route => route.abort());
    await hand(MINE);
    await expect(entries()).toHaveCount(12);
    await page.unroute(load);
    await expect(entries().nth(8)).toContainText('In Saved already');
    await expect(entries().nth(9)).toContainText('In Saved already');
    await view('list').click();
    await press(row('Nine'), 'Remove');
    await press(row('Nine'), 'Remove');
    await expect(entries().nth(8).getByRole('checkbox')).toBeVisible();
    await expect(entries().nth(9)).toContainText('In Saved already');
    await press(panel(), 'Close');
  });

  test('Forget takes the page off the list and leaves every save', async () => {
    const before = await stored();
    answer = listed();
    await press(yours().filter({ hasText: MINE }), 'Read again');
    await expect(entries()).toHaveCount(12);
    await press(yours().filter({ hasText: MINE }), 'Forget');
    await expect(yours()).toHaveCount(1);
    await expect(part()).toContainText(
      'studio.example.org is off the list. What you kept from it is still in Saved.'
    );
    await expect(entries()).toHaveCount(12); // its open list stays
    await press(panel(), 'Close');
    const now = await stored();
    expect(now.items).toEqual(before.items);
    expect(now.pages.map(kept => kept.url)).toEqual([BARE]);
    // Forgotten in another window already.
    await elsewhere('delete', `/api/saved-pages/${now.pages[0].id}`);
    await press(yours(), 'Forget');
    await expect(named(part(), /^Your pages/)).toBeHidden();
    await expect(named(part(), 'See what you posted')).toBeFocused();
    // Handed over again, it is listed again, once.
    await hand(MINE);
    await boxes().first().check();
    await press(panel(), 'Keep 1 save');
    await expect(named(part(), 'Your pages (1)')).toBeVisible();
  });

  test('My Places has no mark and no filter', async () => {
    const { items } = await stored();
    await elsewhere('post', '/api/saved-places', {
      id: '5b0b1f0e-0d6e-4d0c-8a55-0d9f1b8a7c11',
      name: 'Studio',
      destination: { link_id: items[0].id }
    });
    await dialog().locator('[data-pane-button="places"]').click();
    const places = dialog().locator('.modal-body[data-pane="places"]');
    await expect(places.getByRole('heading', { name: 'Studio' })).toBeVisible();
    await expect(places).not.toContainText('You made');
    await expect(places).not.toContainText('You saved');
    await expect(places.locator('[data-marks]')).toHaveCount(0);
    await dialog().locator('[data-pane-button="library"]').click();
  });

  test('by keyboard alone, on a narrow screen, light and dark', async () => {
    answer = listed();
    await closeSaved();
    for (const theme of ['light', 'dark']) {
      await page.evaluate(name => {
        document.documentElement.setAttribute('data-theme', name);
        document.documentElement.setAttribute('data-bs-theme', name);
      }, theme);
      for (const [width, size] of [
        [390, 'narrow'],
        [1280, 'wide']
      ] as const) {
        await page.setViewportSize({ width, height: 800 });
        await openSaved();
        for (const name of ['list', 'board'] as const) {
          await view(name).click();
          await named(part(), 'See what you posted').focus();
          await page.keyboard.press('Enter');
          await page.keyboard.type(MINE);
          await page.keyboard.press('Enter');
          await expect(panel().getByRole('heading')).toBeFocused();
          await page.keyboard.press('Tab');
          await page.keyboard.press('Space');
          await expect(named(panel(), 'Keep 1 save')).toBeVisible();
          if ((await named(part(), /^Your pages/).getAttribute('aria-expanded')) !== 'true') {
            await press(part(), /^Your pages/);
          }
          const wide = await pane().evaluate(node => node.scrollWidth - node.clientWidth);
          expect(wide).toBeLessThanOrEqual(0);
          await named(part(), 'See what you posted').scrollIntoViewIfNeeded();
          await shot(`10-${theme}-${size}-${name}`);
          await mark('All').scrollIntoViewIfNeeded();
          await shot(`11-${theme}-${size}-${name}-saves`);
          await press(panel(), 'Close');
        }
        await closeSaved();
      }
    }
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light');
      document.documentElement.setAttribute('data-bs-theme', 'light');
    });
    await openSaved();
  });

  test('without a network a press says so and writes nothing', async () => {
    test.skip(!process.env.PAGES_OFFLINE, 'Needs a server with no way out.');
    const before = await stored();
    real = true;
    await hand('https://www.example.com/me');
    await expect(panel()).toContainText('Ori couldn’t reach www.example.com. Nothing was saved.');
    await press(panel(), 'Close');
    await press(yours(), 'Read again');
    await expect(panel()).toContainText('Ori couldn’t reach studio.example.org.');
    real = false;
    expect(await stored()).toEqual(before);
  });
});

test.describe('after restart', () => {
  test.skip(!after, 'PAGES_PHASE=before');

  test('marks and pages are still there, and nothing was asked for', async () => {
    await openSaved();
    const { items, pages } = await stored();
    const made = items.filter(item => item.mark === 'made').length;
    expect(made).toBeGreaterThan(3);
    await expect(rows().getByText('You made', { exact: true })).toHaveCount(made);
    await expect(named(part(), `Your pages (${pages.length})`)).toBeVisible();
    await expect(mark('Made')).toHaveText(`Made ${made}`);
    await expect(panel()).toBeHidden();
    await shot('12-after-restart');
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });
});
