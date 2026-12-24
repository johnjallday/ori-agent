// Saved as a board, and pins, end to end on a disposable demo server.
//
//   ./scripts/demo-server.sh 8942 "$SANDBOX"
//   SAVED_BOARD_SANDBOX="$SANDBOX" PLAYWRIGHT_BASE_URL=http://localhost:8942 \
//     npx playwright test tests/saved-links-board.spec.ts --workers=1
//
// The `before restart` tests need an empty Saved. Restart the server on the
// same sandbox and run again with SAVED_BOARD_PHASE=after for the rest.
// SAVED_BOARD_EVIDENCE names a folder for screenshots.
//
// The browser resolves no name except localhost. To refuse the server's own
// outside connections too, start it with sandbox-exec as in saved-links.spec.ts.
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

const sandbox = process.env.SAVED_BOARD_SANDBOX;
const evidence = process.env.SAVED_BOARD_EVIDENCE;
const after = process.env.SAVED_BOARD_PHASE === 'after';

const MAPS =
  'https://www.google.com/maps/place/Low+Light+Bar/@35.66,139.71,17z/data=!4m2!3m1!1s0x60188b:0x4c1';
// Oldest first, as they are saved.
const LINKS = [
  { title: 'Rooftop set', url: 'https://www.youtube.com/watch?v=abc123', note: 'the slow intro' },
  { title: 'Tiny stage', url: 'https://www.instagram.com/reel/C8abcDEFghi/', note: '' },
  { title: 'Low Light Bar', url: MAPS, note: '' },
  { title: 'Night drive mix', url: 'https://soundcloud.com/someone/night-drive', note: '' },
  { title: '', url: 'https://essays.example.org/on-quiet-rooms', note: '' }
];
const NEWEST_FIRST = [
  'essays.example.org',
  'Night drive mix',
  'Low Light Bar',
  'Tiny stage',
  'Rooftop set'
];

test.describe.configure({ mode: 'serial' });
test.skip(!sandbox, 'Use a fresh disposable demo; set SAVED_BOARD_SANDBOX to its root.');

let context: BrowserContext;
let page: Page;
let headers: Record<string, string>;
const outside: string[] = [];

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
    const { hostname, protocol } = new URL(request.url());
    // The page templates' own CDN files are answered from node_modules.
    if (!protocol.startsWith('http') || hostname === 'localhost') return;
    if (/(^|\.)(jsdelivr\.net|fonts\.googleapis\.com|gstatic\.com)$/.test(hostname)) return;
    outside.push(request.url());
  });
  page = await context.newPage();
  await installLocalCdn(page);
  await skipOnboarding(page);
});

test.afterEach(() => expect(outside).toEqual([]));
test.afterAll(async () => {
  await context?.browser()?.close();
});

const dialog = () => page.locator('#savedLinksModal');
const pane = () => dialog().locator('.modal-body[data-pane="library"]');
const tab = (name: 'save' | 'library' | 'places') =>
  dialog().locator(`[data-pane-button="${name}"]`);
const rows = () => pane().locator('.saved-links-row');
const row = (title: string) => rows().filter({ has: page.locator('h3', { hasText: title }) });
const names = () => rows().locator('h3');
const pin = (title: string) => row(title).getByRole('button', { name: 'Pin', exact: true });
const press = (scope: ReturnType<typeof dialog>, name: string) =>
  scope.getByRole('button', { name, exact: true }).click();

async function shot(name: string) {
  if (!evidence) return;
  // Not halfway through a fade.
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
  await page.locator('.saved-links-control').getByRole('button', { name, exact: true }).click();
  // It takes focus once it has finished fading in.
  await expect(dialog().locator(':focus')).toHaveCount(1);
}

async function home() {
  await page.goto('/?view=map');
  await open('Saved');
}

type Link = { id: string; title: string; url: string; note: string; pinned: boolean };
async function stored() {
  const reply = await page.request.get('/api/saved-links');
  expect(reply.ok(), await reply.text()).toBeTruthy();
  return (await reply.json()).items as Array<Link & { revision: number }>;
}
const find = async (title: string) => (await stored()).find(link => link.title === title)!;

/** A change made in another window: this page does not know about it. */
async function elsewhere(method: 'post' | 'put' | 'patch' | 'delete', path: string, data?: object) {
  const reply = await page.request[method](path, { headers, data });
  expect(reply.ok(), await reply.text()).toBeTruthy();
  return reply;
}

test.describe('before restart', () => {
  test.skip(after, 'SAVED_BOARD_PHASE=after');

  test('a pin leads, and taking it off puts the save back by date', async () => {
    for (const link of LINKS) {
      await elsewhere('post', '/api/saved-links', link);
    }
    const ids = new Map((await stored()).map(link => [link.url, link.id]));
    await elsewhere('post', '/api/saved-places', {
      id: '0b9c1f8e-1f0a-4a53-9d0e-2f6f5f0f7a11',
      name: 'Low Light Bar',
      area: 'Aoyama',
      destination: { link_id: ids.get(MAPS) },
      post: { link_id: ids.get(LINKS[1].url) }
    });
    await home();
    await expect(names()).toHaveText(NEWEST_FIRST);
    await expect(pin('Rooftop set')).toHaveAttribute('aria-pressed', 'false');
    // Pressed twice in a row it is one press.
    await pin('Rooftop set').dblclick();
    await expect(names()).toHaveText(['Rooftop set', ...NEWEST_FIRST.slice(0, 4)]);
    await expect(pin('Rooftop set')).toHaveAttribute('aria-pressed', 'true');
    await expect(pin('Rooftop set')).toBeFocused();
    await expect(row('Rooftop set').getByText('Pinned', { exact: true })).toBeVisible();
    await shot('01-list-pinned');
    // A second pin on a newer save goes before it, now and after a reload.
    await pin('Low Light Bar').click();
    const both = ['Low Light Bar', 'Rooftop set', 'essays.example.org', 'Night drive mix'];
    await expect(names()).toHaveText([...both, 'Tiny stage']);
    await home();
    await expect(names()).toHaveText([...both, 'Tiny stage']);
    await pin('Low Light Bar').press('Enter');
    await expect(pin('Low Light Bar')).toBeFocused();
    await expect(names()).toHaveText(['Rooftop set', ...NEWEST_FIRST.slice(0, 4)]);
    // The search still decides what is shown.
    await pane().getByRole('searchbox').fill('night');
    await expect(names()).toHaveText(['Night drive mix']);
    await pane().getByRole('searchbox').fill('');
  });

  test('a pin that is not confirmed says so and shows what Ori has', async () => {
    // It never arrived.
    await page.route('**/pin', route => route.abort());
    await pin('Tiny stage').click();
    await expect(row('Tiny stage')).toContainText('couldn’t confirm that. This save is not pinned');
    await expect(pin('Tiny stage')).toHaveAttribute('aria-pressed', 'false');
    await shot('02-pin-not-confirmed');
    await page.unroute('**/pin');
    // It arrived, and only the answer was lost.
    await page.route('**/pin', async route => {
      await route.fetch();
      await route.abort();
    });
    await pin('Tiny stage').click();
    await expect(names().first()).toHaveText('Tiny stage');
    await expect(pin('Tiny stage')).toHaveAttribute('aria-pressed', 'true');
    await expect(pin('Tiny stage')).toBeFocused();
    await expect(row('Tiny stage')).not.toContainText('confirm');
    await page.unroute('**/pin');
    await pin('Tiny stage').click();
    await expect(names().first()).toHaveText('Rooftop set');
    // Nor could Saved be loaded to check.
    await page.route('**/api/saved-links**', route => route.abort());
    await page.route('**/pin', route => route.abort());
    await pin('Tiny stage').click();
    await expect(row('Tiny stage')).toContainText('couldn’t confirm that. Try again');
    await page.unroute('**/pin');
    await page.unroute('**/api/saved-links**');
    await press(pane(), 'Try again');
    await expect(pane().getByText('Saved couldn’t be loaded')).toBeHidden();
  });

  test('a save pinned or removed in another window', async () => {
    const { id } = await find('Tiny stage');
    // An edit is open here while it is pinned there: the draft stays, it is not
    // refused, and it keeps the pin.
    await press(row('Tiny stage'), 'Edit');
    await row('Tiny stage').getByLabel('Note').fill('front row');
    await elsewhere('put', `/api/saved-links/${id}/pin`, { on: true });
    await tab('save').click();
    await tab('library').click();
    await expect(names().first()).toHaveText('Tiny stage');
    await expect(row('Tiny stage').getByLabel('Note')).toHaveValue('front row');
    await press(row('Tiny stage'), 'Save changes');
    await expect(row('Tiny stage').getByText('front row')).toBeVisible();
    await expect(pin('Tiny stage')).toHaveAttribute('aria-pressed', 'true');
    expect(await find('Tiny stage')).toMatchObject({ note: 'front row', pinned: true });
    // Pressing what another window already did changes nothing.
    await elsewhere('put', `/api/saved-links/${id}/pin`, { on: false });
    await pin('Tiny stage').click();
    await expect(pin('Tiny stage')).toHaveAttribute('aria-pressed', 'false');
    expect(await find('Tiny stage')).toMatchObject({ pinned: false });
    // A save that is gone.
    await elsewhere('post', '/api/saved-links', { url: 'https://example.com/gone', title: 'Gone' });
    await home();
    const gone = await find('Gone');
    await elsewhere('delete', `/api/saved-links/${gone.id}`);
    await pin('Gone').click();
    await expect(row('Gone')).toHaveCount(0);
    await expect(pane().getByText('no longer in Saved')).toBeVisible();
    await expect(names().nth(1)).toBeFocused(); // the one that was after it
  });

  test('a new save goes after the pinned ones and is still pointed out', async () => {
    await tab('save').click();
    await dialog().getByLabel('Link', { exact: true }).fill('https://example.com/later');
    await dialog().locator('#savedLinksName').fill('Later');
    await dialog().locator('[data-save]').click();
    await expect(names()).toHaveText(['Rooftop set', 'Later', ...NEWEST_FIRST.slice(0, 4)]);
    await expect(row('Later').locator('h3')).toBeFocused();
    await expect(pane().getByText('Saved. Saving didn’t open or read the page.')).toBeVisible();
    await elsewhere('delete', `/api/saved-links/${(await find('Later')).id}`);
  });
});

test.describe('after restart', () => {
  test.skip(!after, 'SAVED_BOARD_PHASE=after');

  test('the pin is still there', async () => {
    await home();
    await expect(names()).toHaveText(['Rooftop set', ...NEWEST_FIRST.slice(0, 4)]);
    await expect(pin('Rooftop set')).toHaveAttribute('aria-pressed', 'true');
  });

  // Last: it fills Saved past the first page of 50.
  test('an old pinned save is on the first page, and goes past it again', async () => {
    for (let i = 0; i < 55; i++) {
      await elsewhere('post', '/api/saved-links', {
        url: `https://example.com/${i}`,
        title: `Filler ${i}`
      });
    }
    await home();
    await expect(rows()).toHaveCount(50);
    await expect(names().first()).toHaveText('Rooftop set');
    await pin('Rooftop set').click();
    await expect(row('Rooftop set')).toHaveCount(0);
    await expect(pane().getByText('back in its place by date')).toBeVisible();
    await expect(names().first()).toBeFocused();
    await press(pane(), 'Show more');
    await expect(rows()).toHaveCount(60);
    await expect(names().last()).toHaveText('Rooftop set');
    await pin('Rooftop set').click();
    await expect(names().first()).toHaveText('Rooftop set');
    await expect(pin('Rooftop set')).toBeFocused();
    await expect(pin('Rooftop set')).toBeInViewport();
  });
});
