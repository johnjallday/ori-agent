// Saved shown as a board of tiles, end to end on a disposable demo server. Pins
// have saved-links-board.spec.ts, which needs another sandbox of its own.
//
//   ./scripts/demo-server.sh 8943 "$SANDBOX"
//   SAVED_TILES_SANDBOX="$SANDBOX" PLAYWRIGHT_BASE_URL=http://localhost:8943 \
//     npx playwright test tests/saved-board.spec.ts --workers=1
//
// The `before restart` tests need an empty Saved. Restart the server on the
// same sandbox and run again with SAVED_BOARD_PHASE=after for the rest.
// SAVED_BOARD_EVIDENCE names a folder for screenshots.
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

const sandbox = process.env.SAVED_TILES_SANDBOX;
const evidence = process.env.SAVED_BOARD_EVIDENCE;
const after = process.env.SAVED_BOARD_PHASE === 'after';

const VIEW_KEY = 'ori:saved-links-view:v1';
const MAPS =
  'https://www.google.com/maps/place/Low+Light+Bar/@35.66,139.71,17z/data=!4m2!3m1!1s0x60188b:0x4c1';
// Oldest first, as they are saved. The oldest is pinned.
const LINKS = [
  { title: 'Rooftop set', url: 'https://www.youtube.com/watch?v=abc123', note: 'the slow intro' },
  { title: 'Tiny stage', url: 'https://www.instagram.com/reel/C8abcDEFghi/', note: '' },
  { title: 'Low Light Bar', url: MAPS, note: '' },
  { title: 'Night drive mix', url: 'https://soundcloud.com/someone/night-drive', note: '' },
  { title: '', url: 'https://essays.example.org/on-quiet-rooms', note: '' }
];
const ORDER = [
  'Rooftop set',
  'essays.example.org',
  'Night drive mix',
  'Low Light Bar',
  'Tiny stage'
];

test.describe.configure({ mode: 'serial' });
test.skip(!sandbox, 'Use a fresh disposable demo; set SAVED_TILES_SANDBOX to its root.');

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
  context = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 860 },
    // After the restart, the same browser as before it.
    storageState: after ? join(sandbox!, 'browser-state.json') : undefined
  });
  context.on('request', request => {
    const { hostname, protocol } = new URL(request.url());
    // The page templates' own CDN files are answered from node_modules.
    if (!protocol.startsWith('http') || hostname === 'localhost') return;
    if (/(^|\.)(jsdelivr\.net|fonts\.googleapis\.com|gstatic\.com)$/.test(hostname)) return;
    outside.push(request.url());
  });
  context.setDefaultTimeout(8000); // a control that is not there fails soon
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
type Scope = ReturnType<typeof dialog>;
const control = (scope: Scope, name: string) => scope.getByRole('button', { name, exact: true });
const press = (scope: Scope, name: string) => control(scope, name).click();
const cover = (title: string) => row(title).locator('.saved-links-cover');
const view = (name: 'List' | 'Board') => control(pane(), name);
const width = () =>
  dialog()
    .locator('.modal-content')
    .evaluate(node => node.clientWidth);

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

type Link = { id: string; title: string; url: string; note: string; revision: number };
async function stored() {
  const reply = await page.request.get('/api/saved-links');
  expect(reply.ok(), await reply.text()).toBeTruthy();
  return (await reply.json()) as { items: Link[]; places: Array<{ name: string }> };
}
const find = async (title: string) => (await stored()).items.find(link => link.title === title)!;

/** A change made in another window: this page does not know about it. */
async function elsewhere(method: 'post' | 'put' | 'patch' | 'delete', path: string, data?: object) {
  const reply = await page.request[method](path, { headers, data });
  expect(reply.ok(), await reply.text()).toBeTruthy();
}

test.describe('before restart', () => {
  test.skip(after, 'SAVED_BOARD_PHASE=after');

  test('the switch lays the same saves out as tiles', async () => {
    for (const link of LINKS) await elsewhere('post', '/api/saved-links', link);
    await elsewhere('put', `/api/saved-links/${(await find('Rooftop set')).id}/pin`, { on: true });
    await elsewhere('post', '/api/saved-places', {
      id: '0b9c1f8e-1f0a-4a53-9d0e-2f6f5f0f7a11',
      name: 'Low Light Bar',
      area: 'Aoyama',
      destination: { link_id: (await find('Low Light Bar')).id },
      post: { link_id: (await find('Tiny stage')).id }
    });
    await home();
    await expect(view('List')).toHaveAttribute('aria-pressed', 'true');
    await expect(names()).toHaveText(ORDER);
    await expect(cover('Rooftop set')).toBeHidden();
    const narrow = await width();
    await pane().getByRole('searchbox').fill('night');
    // By keyboard, and what was searched for stays.
    await view('List').focus();
    await page.keyboard.press('Tab');
    await expect(view('Board')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(view('Board')).toHaveAttribute('aria-pressed', 'true');
    await expect(view('List')).toHaveAttribute('aria-pressed', 'false');
    await expect(names()).toHaveText(['Night drive mix']);
    await pane().getByRole('searchbox').fill('nothing like this');
    await expect(rows()).toHaveCount(0);
    await pane().locator('[data-clear]').click();
    await expect(names()).toHaveText(ORDER);
    await expect.poll(width).toBeGreaterThan(narrow + 200);
    const tops = await rows().evaluateAll(all => all.map(n => n.getBoundingClientRect().top));
    expect(new Set(tops.slice(0, 3)).size, 'tiles stand side by side').toBe(1);

    for (const [title, kind] of [
      ['Rooftop set', 'video'],
      ['Tiny stage', 'video'],
      ['Low Light Bar', 'place'],
      ['Night drive mix', 'sound'],
      ['essays.example.org', 'plain']
    ]) {
      await expect(cover(title)).toBeVisible();
      await expect(cover(title)).toHaveAttribute('data-cover', kind);
      await expect(cover(title)).toHaveAttribute('aria-hidden', 'true');
      expect(await cover(title).textContent()).toBe('');
    }
    await expect(row('Rooftop set').getByText('Pinned', { exact: true })).toBeVisible();
    await expect(row('Rooftop set').getByText('the slow intro')).toBeVisible();
    await expect(row('Low Light Bar')).toContainText('Destination of Low Light Bar · Aoyama');
    await expect(row('Tiny stage')).toContainText('On the place Low Light Bar · Aoyama');
    await shot('10-board');

    // Wide is for the tiles only.
    for (const other of ['save', 'places'] as const) {
      await tab(other).click();
      await expect.poll(width).toBe(narrow);
    }
    // The view is all the browser keeps, and Saved opens in it.
    const kept = await page.evaluate(() => ({ ...localStorage }) as Record<string, string>);
    expect(kept[VIEW_KEY]).toBe('board');
    for (const word of ['Rooftop', 'youtube', 'slow intro', 'Aoyama']) {
      expect(JSON.stringify(kept)).not.toContain(word);
    }
    await home();
    await expect(view('Board')).toHaveAttribute('aria-pressed', 'true');
    await expect(names()).toHaveText(ORDER);
    // A word it does not know is List, and the next opening follows a change.
    await page.evaluate(key => localStorage.setItem(key, 'mosaic'), VIEW_KEY);
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await open('Saved');
    await expect(view('List')).toHaveAttribute('aria-pressed', 'true');
    await view('Board').click();
  });

  test('a tile is short until More, and Escape leaves the tile first', async () => {
    const tile = row('Rooftop set');
    const tools = ['Fill in details', 'Edit', 'Add to collection', 'Add to a place', 'Remove'];
    for (const name of tools) await expect(control(tile, name)).toBeHidden();
    // In reading order: Open, Pin, More, and then what More shows.
    await tile.getByRole('link', { name: 'Open' }).focus();
    await page.keyboard.press('Tab');
    await expect(control(tile, 'Pin')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(control(tile, 'More')).toBeFocused();
    // Tab held down goes past Pin; Enter held down presses it once.
    await control(tile, 'Pin').focus();
    await page.keyboard.down('Tab');
    await page.keyboard.down('Shift');
    await page.keyboard.down('Tab');
    await page.keyboard.down('Tab');
    await expect(tile.getByRole('link', { name: 'Open' })).toBeFocused();
    await page.keyboard.up('Tab');
    await page.keyboard.up('Shift');
    await control(tile, 'More').focus();
    await expect(control(tile, 'More')).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Enter');
    await expect(control(tile, 'Less')).toHaveAttribute('aria-expanded', 'true');
    for (const name of tools) {
      await expect(control(tile, name)).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(control(tile, name)).toBeFocused();
    }
    await expect(tile.getByText('https://www.youtube.com/watch?v=abc123')).toBeVisible();
    await expect(tile.getByText('Only Open hands the link to your browser')).toBeVisible();
    await shot('11-board-tile-open');
    await page.keyboard.press('Escape');
    await expect(control(tile, 'Edit')).toBeHidden();
    await expect(control(tile, 'More')).toBeFocused();
    await expect(dialog()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await open('Saved');
    // The destination's own link offers no Add to a place, and leads to the place.
    const bar = row('Low Light Bar');
    await press(bar, 'More');
    await expect(control(bar, 'Edit')).toBeVisible();
    await expect(control(bar, 'Add to a place')).toHaveCount(0);
    await press(bar, 'Low Light Bar · Aoyama');
    await expect(dialog().locator('.my-places-item h3').first()).toBeFocused();
    await tab('library').click();
  });

  test('a draft and a change are the same in both views', async () => {
    const tile = row('Rooftop set');
    const note = tile.getByLabel('Note');
    await press(tile, 'More');
    await press(tile, 'Edit');
    await note.fill('half a thought');
    await view('List').click();
    await expect(note).toHaveValue('half a thought');
    // Begun as a tile and left as a row, and the other way round.
    await press(tile, 'Cancel');
    await expect(tile.getByText('the slow intro')).toBeVisible();
    await expect(control(tile, 'Edit')).toBeFocused();
    await press(row('Tiny stage'), 'Edit');
    await view('Board').click();
    await shot('12-board-form');
    await press(row('Tiny stage'), 'Cancel');
    await expect(control(row('Tiny stage'), 'Edit')).toBeFocused();
    // A change made elsewhere since the draft began is not saved over.
    await press(tile, 'Edit');
    await note.fill('mine');
    const { id, title, revision } = await find('Rooftop set');
    await elsewhere('patch', `/api/saved-links/${id}`, { title, note: 'theirs', revision });
    await view('List').click();
    await press(tile, 'Save changes');
    await expect(tile).toContainText('changed');
    await shot('13-list-refused');
    expect(await find('Rooftop set')).toMatchObject({ note: 'theirs' });
    await home();
    await view('Board').click();
    await press(tile, 'More');
    await press(tile, 'Edit');
    await note.fill('the quiet ending');
    await press(tile, 'Save changes');
    await expect(tile.getByText('the quiet ending')).toBeVisible();
    await view('List').click();
    await expect(tile.getByText('the quiet ending')).toBeVisible();
    await view('Board').click();
  });

  test('a read under way is one read, whichever view shows', async () => {
    let reads = 0;
    let release = () => {};
    await page.route(/\/details$/, async route => {
      reads++;
      await new Promise<void>(done => (release = done));
      await route.fulfill({ json: { host: 'soundcloud.com', title: 'Night drive (live)' } });
    });
    await view('List').click();
    const tile = row('Night drive mix');
    const read = control(tile, 'Fill in details');
    await read.click();
    await view('Board').click();
    await expect(tile).toContainText('Asking soundcloud.com');
    await expect(read).toBeVisible();
    await read.click({ force: true }); // pressed again while it reads
    release();
    await expect(tile).toContainText('Night drive (live)');
    await shot('14-board-details');
    expect(reads).toBe(1);
    await page.unroute(/\/details$/);
    await home();
    expect(await find('Night drive mix')).toBeTruthy();
  });

  test('a new save is pointed out as a tile, and Remove goes to a neighbour', async () => {
    await tab('save').click();
    await dialog().getByLabel('Link', { exact: true }).fill('https://example.com/later');
    await dialog().locator('#savedLinksName').fill('Later');
    await dialog().locator('[data-save]').click();
    await expect(row('Later').locator('h3')).toBeFocused();
    await expect(names().first()).toHaveText('Rooftop set');
    await expect(row('Later')).toBeInViewport();
    // On a place, then gone from Saved. The place stays.
    await elsewhere('post', '/api/saved-places', {
      id: '0b9c1f8e-1f0a-4a53-9d0e-2f6f5f0f7a12',
      name: 'Later on',
      post: { link_id: (await find('Later')).id }
    });
    await home();
    await expect(row('Later')).toContainText('On the place Later on');
    await press(row('Later'), 'More');
    await press(row('Later'), 'Remove');
    await shot('15-board-remove');
    await row('Later')
      .getByRole('button', { name: /^Remove/ })
      .click();
    await expect(row('Later')).toHaveCount(0);
    await expect(names().nth(1)).toBeFocused();
    expect((await stored()).places.map(place => place.name)).toContain('Later on');
    // Removed in another window while its form is open: the form says so.
    await elsewhere('post', '/api/saved-links', { url: 'https://example.com/gone', title: 'Gone' });
    await home();
    await press(row('Gone'), 'More');
    await press(row('Gone'), 'Edit');
    await elsewhere('delete', `/api/saved-links/${(await find('Gone')).id}`);
    await view('List').click();
    await view('Board').click();
    await press(row('Gone'), 'Save changes');
    await expect(row('Gone')).toContainText('no longer in Saved');
    // A save whose form is open can still be pointed out.
    await home();
    await press(row('Tiny stage'), 'More');
    await press(row('Tiny stage'), 'Edit');
    await tab('save').click();
    await dialog().getByLabel('Link', { exact: true }).fill(LINKS[1].url);
    await dialog().locator('[data-save]').click();
    await press(dialog(), 'Show in Saved');
    await expect(row('Tiny stage').locator('h3')).toBeFocused();
    await home();
  });

  test('empty, failed and awkward libraries on the board', async () => {
    const made = { note: '', collections: [], revision: 1, created_at: '2026-12-23T00:00:00Z' };
    const link = (over: object) => ({
      ...made,
      title: '',
      url: 'https://example.com/a',
      host: 'example.com',
      openable: true,
      pinned: false,
      ...over
    });
    const place = (id: string, name: string) => ({
      ...made,
      id,
      name,
      area: '',
      destination: '',
      posts: ['long']
    });
    const list = /\/api\/saved-links$/;

    await page.route(list, route => route.fulfill({ json: { items: [], places: [] } }));
    await home();
    await expect(pane().getByText('Nothing saved yet')).toBeVisible();
    await expect(view('Board')).toBeHidden();
    await expect(dialog()).not.toHaveAttribute('data-wide');
    await shot('16-board-empty');
    await page.unroute(list);

    await page.route(list, route => route.abort());
    await home();
    await expect(pane().getByText('Saved couldn’t be loaded')).toBeVisible();
    await page.unroute(list);

    const long = 'Une très longue nuit '.repeat(9).trim();
    const items = [
      link({ id: 'bad', url: 'https://user:pw@example.com/', host: '', openable: false }),
      link({ id: 'long', title: long, note: long.repeat(3) }),
      link({ id: 'rtl', title: 'مقهى هادئ', note: 'ملاحظة' })
    ];
    const places = ['One', 'Two', 'Three', 'Four'].map((name, i) => place(`p${i}`, name));
    await page.route(list, route => route.fulfill({ json: { items, places } }));
    await home();
    await expect(rows().nth(0)).toContainText('Ori won’t open this address');
    await expect(rows().nth(0).locator('[data-cover="plain"]')).toBeVisible();
    const wordy = rows().nth(1);
    await expect(wordy.getByText('and 2 more')).toBeVisible();
    await expect(control(wordy, 'Three')).toBeHidden();
    const cut = () => wordy.locator('h3').evaluate(n => n.scrollHeight > n.clientHeight + 1);
    expect(await cut()).toBe(true);
    await shot('17-board-awkward');
    await press(wordy, 'More');
    expect(await cut()).toBe(false);
    await expect(control(wordy, 'Three')).toBeVisible();
    await expect(wordy.getByText('and 2 more')).toBeHidden();
    await page.unroute(list);
    await home();
  });

  test('narrow and wide, light and dark, in both views', async () => {
    for (const theme of ['light', 'dark']) {
      for (const [size, w, height] of [
        ['wide', 1280, 860],
        ['narrow', 390, 780]
      ] as const) {
        await page.setViewportSize({ width: w, height });
        await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
        for (const name of ['List', 'Board'] as const) {
          await view(name).click();
          const over = await dialog().evaluate(node =>
            [node, ...node.querySelectorAll('.modal-content, .modal-body, .saved-links-row')].map(
              n => n.scrollWidth - n.clientWidth
            )
          );
          expect(Math.max(...over), `${name} ${size} ${theme}`).toBeLessThanOrEqual(1);
          await shot(`18-${name.toLowerCase()}-${size}-${theme}`);
        }
        if (size === 'wide') continue;
        const lefts = await rows().evaluateAll(all => all.map(n => n.getBoundingClientRect().left));
        expect(new Set(lefts).size, 'one column').toBe(1);
        const tile = row('Tiny stage');
        for (const node of [control(tile, 'Pin'), control(tile, 'More'), view('Board')]) {
          expect((await node.boundingBox())!.height).toBeGreaterThanOrEqual(43.9);
        }
      }
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'light'));
    await page.setViewportSize({ width: 1280, height: 860 });
    await context.storageState({ path: join(sandbox!, 'browser-state.json') });
  });
});

test.describe('after restart', () => {
  test.skip(!after, 'SAVED_BOARD_PHASE=after');

  test('it opens on the board, the pin leads, and an old save can be pointed out', async () => {
    await home();
    await expect(view('Board')).toHaveAttribute('aria-pressed', 'true');
    await expect(names()).toHaveText(ORDER);
    // In List too, a pin taken off is back by date in both views.
    await view('List').click();
    await press(row('Rooftop set'), 'Pin');
    await expect(names()).toHaveText([...ORDER.slice(1), ORDER[0]]);
    await view('Board').click();
    await expect(names()).toHaveText([...ORDER.slice(1), ORDER[0]]);
    // Past the first page of 50, with a pinned save ahead of it.
    for (let i = 0; i < 55; i++) {
      await elsewhere('post', '/api/saved-links', {
        url: `https://example.com/${i}`,
        title: `Filler ${i}`
      });
    }
    await elsewhere('put', `/api/saved-links/${(await find('Filler 9')).id}/pin`, { on: true });
    await home();
    await expect(rows()).toHaveCount(50);
    await expect(row('Tiny stage')).toHaveCount(0);
    await tab('save').click();
    await dialog().getByLabel('Link', { exact: true }).fill(LINKS[1].url);
    await dialog().locator('[data-save]').click();
    await press(dialog(), 'Show in Saved');
    await expect(row('Tiny stage').locator('h3')).toBeFocused();
    await expect(row('Tiny stage')).toBeInViewport();
    await expect(names().first()).toHaveText('Filler 9');
    // Show more goes on, and a change of view keeps how far it went.
    await home();
    await press(pane(), 'Show more');
    await expect(rows()).toHaveCount(60);
    await view('List').click();
    await expect(rows()).toHaveCount(60);
    await view('Board').click();
  });
});
