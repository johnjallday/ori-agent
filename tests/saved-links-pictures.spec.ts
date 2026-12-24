// A picture on a tile, end to end on a disposable demo server.
//
//   ./scripts/demo-server.sh 8943 "$SANDBOX"
//   PICTURES_SANDBOX="$SANDBOX" PLAYWRIGHT_BASE_URL=http://localhost:8943 \
//     npx playwright test tests/saved-links-pictures.spec.ts --workers=1
//
// The `before restart` tests need an empty Saved. Restart the server on the
// same sandbox and run again with PICTURES_PHASE=after for the rest.
// PICTURES_EVIDENCE names a folder for screenshots.
//
// The server reads a page and fetches its picture, so a browser cannot answer
// either: here the read's own route is answered, and what it "found" goes to the
// real Keep. savedlinkshttp/pictures_test.go covers the real read and fetch. Set
// PICTURES_OFFLINE=1 when the server was started with every outside connection
// refused, as in saved-links.spec.ts.
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

const sandbox = process.env.PICTURES_SANDBOX;
const evidence = process.env.PICTURES_EVIDENCE;
const after = process.env.PICTURES_PHASE === 'after';

const STORY = 'https://news.example.org/story';
const REEL = 'https://www.instagram.com/reel/C8abcDEFghi/';
const VIDEO = 'https://www.youtube.com/watch?v=abc123';
const MIX = 'https://soundcloud.com/someone/night-drive';
const LONG = `https://shop.example.org/${'a'.repeat(2100)}`; // kept, and too long to read

test.describe.configure({ mode: 'serial' });
test.skip(!sandbox, 'Use a fresh disposable demo; set PICTURES_SANDBOX to its root.');

let context: BrowserContext;
let page: Page;
let headers: Record<string, string>;
let pictures: Record<'red' | 'blue' | 'tall', string>;
const outside: string[] = [];
let reads: Array<{ id: string; body: string | null }> = [];
let writes: string[] = [];
let answers: Record<string, object> = {}; // by address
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
      if (pathname.startsWith('/api/saved-links') && !['GET', 'POST'].includes(request.method())) {
        writes.push(`${request.method()} ${pathname}`);
      }
      return;
    }
    if (/(^|\.)(jsdelivr\.net|fonts\.googleapis\.com|gstatic\.com)$/.test(hostname)) return;
    outside.push(request.url());
  });
  page = await context.newPage();
  await page.route(/\/api\/saved-links\/[^/]+\/details$/, async route => {
    const request = route.request();
    const id = new URL(request.url()).pathname.split('/')[3];
    reads.push({ id, body: request.postData() });
    if (real) return route.continue();
    const url = (await stored()).find(item => item.id === id)?.url || ''; // it may be removed
    if (hold) await new Promise<void>(done => (release = done));
    await route.fulfill({ json: answers[url] || {} }).catch(() => {}); // it may have been left
  });
  await installLocalCdn(page);
  await skipOnboarding(page);
  await page.goto('/?view=map');
  pictures = await page.evaluate(() => {
    const draw = (color: string, width: number, height: number) => {
      const canvas = Object.assign(document.createElement('canvas'), { width, height });
      const to = canvas.getContext('2d')!;
      to.fillStyle = color;
      to.fillRect(0, 0, width, height);
      to.fillStyle = '#ffffff';
      to.fillRect(width / 4, height / 4, width / 2, height / 2);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    };
    return {
      red: draw('#b03030', 480, 252),
      blue: draw('#2050b0', 480, 270),
      tall: draw('#307040', 270, 480)
    };
  });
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
const tab = (name: 'save' | 'library' | 'places') =>
  dialog().locator(`[data-pane-button="${name}"]`);
const view = (name: 'list' | 'board') => pane().locator(`[data-view-button="${name}"]`);
const tiles = () => pane().locator('.saved-links-row');
const tile = (text: string) => tiles().filter({ hasText: text });
const form = () => tiles().filter({ has: page.locator('form') });
const image = (text: string) => tile(text).locator('.saved-links-cover img');
const drawn = (text: string) => tile(text).locator('.saved-links-cover svg');
const bar = () => pane().locator('[data-run]');
const press = (scope: ReturnType<typeof dialog>, name: string) =>
  scope.getByRole('button', { name, exact: true }).click();

/** Opens a tile that an earlier test may have left open. */
async function openTile(text: string) {
  const more = tile(text).getByRole('button', { name: 'More', exact: true });
  if (await more.isVisible()) await more.click();
}

async function fill(text: string) {
  await openTile(text);
  await press(tile(text), 'Fill in details');
}

/** The picture is really there, and not a broken one. */
const shows = (text: string) =>
  expect
    .poll(() => image(text).evaluate((node: HTMLImageElement) => node.naturalWidth))
    .toBeGreaterThan(100);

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

async function openBoard() {
  await page
    .locator('.saved-links-control')
    .getByRole('button', { name: 'Saved', exact: true })
    .click();
  await expect(dialog().locator(':focus')).toHaveCount(1);
  if ((await view('board').getAttribute('aria-pressed')) !== 'true') await view('board').click();
}

type Link = { id: string; title: string; url: string; note: string; picture: string };
async function stored() {
  const reply = await page.request.get('/api/saved-links');
  expect(reply.ok()).toBeTruthy();
  return (await reply.json()).items as Array<Link & { revision: number }>;
}
const at = async (url: string) => (await stored()).find(link => link.url === url)!;

/** A change made in another window: this page does not know about it. */
async function elsewhere(method: 'post' | 'put' | 'patch' | 'delete', path: string, data?: object) {
  const reply = await page.request[method](path, { headers, data });
  expect(reply.ok(), await reply.text()).toBeTruthy();
}

const found = (host: string, title: string, data: string) => ({
  host,
  title,
  ...(title ? {} : { problem: 'no_title' }),
  picture: { host: 'cdn.example.net', data }
});

test.describe('before restart', () => {
  test.skip(after, 'PICTURES_PHASE=after');

  test('saving and the board ask no site for anything', async () => {
    for (const [url, title] of [
      [LONG, 'Long one'],
      [MIX, 'Night drive mix'],
      [VIDEO, 'Rooftop set'],
      [REEL, 'Tiny stage'],
      [STORY, '']
    ]) {
      await elsewhere('post', '/api/saved-links', { url, title });
    }
    await openBoard();
    await expect(tiles()).toHaveCount(5);
    await expect(pane().locator('.saved-links-cover svg')).toHaveCount(5);
    await expect(pane().locator('img')).toHaveCount(0);
    await tile(STORY).getByRole('button', { name: 'More', exact: true }).click();
    await expect(tile(STORY)).toContainText('to find a name and a picture. The picture may come');
    await shot('01-drawn');
    expect(reads).toEqual([]);
  });

  test('one press offers the name and the picture, and only Keep keeps them', async () => {
    const before = await stored();
    answers = { [STORY]: found('news.example.org', 'A quiet café', pictures.red) };
    await press(tile(STORY), 'Fill in details');
    await expect(form()).toContainText('Picture from cdn.example.net');
    await expect(form().getByLabel('news.example.org calls it')).toHaveValue('A quiet café');
    await expect(form().getByLabel('Use this picture')).toBeChecked();
    await expect(form().getByLabel('Use this name')).toBeChecked(); // it had none
    await shot('02-found');
    expect(reads).toEqual([{ id: (await at(STORY)).id, body: '{"picture":true}' }]);
    await press(form(), 'Dismiss');
    await expect(drawn(STORY)).toBeVisible();
    await press(tile(STORY), 'Fill in details');
    await expect(form()).toBeVisible();
    await page.reload();
    expect(await stored()).toEqual(before);
    await openBoard();
    await expect(drawn(STORY)).toBeVisible();

    await fill(STORY);
    await press(form(), 'Keep');
    await expect(tile('A quiet café').getByRole('heading')).toBeFocused();
    await shows('A quiet café');
    await shot('03-kept');
    const { id, picture, title } = await at(STORY);
    expect(title).toBe('A quiet café');
    expect(writes).toEqual([`PUT /api/saved-links/${id}/picture`, `PATCH /api/saved-links/${id}`]);
    await expect(image('A quiet café')).toHaveAttribute(
      'src',
      `/api/saved-links/${id}/picture?v=${picture}`
    );
    await expect(image('A quiet café')).toHaveAttribute('alt', '');
    const reply = await page.request.get(`/api/saved-links/${id}/picture`);
    expect(reply.headers()).toMatchObject({
      'content-type': 'image/jpeg',
      'cache-control': 'no-store'
    });
    await page.reload();
    await openBoard();
    await shows('A quiet café');
    // The list stays text.
    await view('list').click();
    await expect(image('A quiet café')).toBeHidden();
    await expect(tile('A quiet café').getByText('Take off the picture')).toBeHidden();
    await view('board').click();
  });

  test('a name the person gave stays, and each part can be left out', async () => {
    answers = { [VIDEO]: found('www.youtube.com', 'Official title', pictures.blue) };
    await fill('Rooftop set');
    await expect(form()).toContainText('Its name now Rooftop set');
    await expect(form().getByLabel('Use this name')).not.toBeChecked();
    await form().getByLabel('Use this picture').uncheck();
    await press(form(), 'Keep');
    await expect(form()).toContainText('Choose what to keep');
    expect(writes).toEqual([]);
    await form().getByLabel('Use this name').check();
    await form().getByLabel('www.youtube.com calls it').fill('My own words');
    await press(form(), 'Keep');
    await expect(drawn('My own words')).toBeVisible();
    expect(await at(VIDEO)).toMatchObject({ title: 'My own words', picture: '' });
    await fill('My own words');
    await press(form(), 'Keep');
    await shows('My own words');
    expect((await at(VIDEO)).title).toBe('My own words');
  });

  test('a picture it has is shown beside the new one, and replaced on a press', async () => {
    answers = { [VIDEO]: found('www.youtube.com', '', pictures.red) };
    const had = (await at(VIDEO)).picture;
    await fill('My own words');
    await expect(form().getByText('Its picture now')).toBeVisible();
    await expect(form().getByText('The one found')).toBeVisible();
    await shot('04-replace');
    await press(form(), 'Dismiss');
    expect((await at(VIDEO)).picture).toBe(had);
    // Taken off in another window while the offer is open: said, then pressed again.
    await press(tile('My own words'), 'Fill in details');
    await elsewhere('delete', `/api/saved-links/${(await at(VIDEO)).id}/picture`);
    await press(form(), 'Replace the picture');
    await expect(form()).toContainText('taken off in another window');
    expect((await at(VIDEO)).picture).toBe('');
    await press(form(), 'Keep');
    await shows('My own words');
    // With a name found too, what was typed and chosen stays through that.
    answers = { [VIDEO]: found('www.youtube.com', 'Official title', pictures.blue) };
    await press(tile('My own words'), 'Fill in details');
    await form().getByLabel('Use this name').check();
    await form().getByLabel('www.youtube.com calls it').fill('Typed here');
    await elsewhere('delete', `/api/saved-links/${(await at(VIDEO)).id}/picture`);
    await press(form(), 'Keep');
    await expect(form()).toContainText('taken off in another window');
    await expect(form().getByLabel('Use this name')).toBeChecked();
    await expect(form().getByLabel('www.youtube.com calls it')).toHaveValue('Typed here');
    await form().getByLabel('Use this name').uncheck();
    await press(form(), 'Keep');
    await shows('My own words');
    // The same one again is said to be the same.
    answers = {
      [VIDEO]: {
        host: 'www.youtube.com',
        title: 'My own words',
        picture: { host: 'cdn.example.net', same: true }
      }
    };
    await press(tile('My own words'), 'Fill in details');
    await expect(tile('My own words')).toContainText('It has this picture already.');
  });

  test('no picture has its own line, and the name is offered all the same', async () => {
    const before = await stored();
    for (const [problem, line] of [
      ['none', 'names no picture'],
      ['blocked', 'an address Ori won’t contact'],
      ['too_large', 'is too large'],
      ['unusable', 'isn’t a picture Ori can use'],
      ['timeout', 'The picture took too long'],
      ['refused', 'didn’t give Ori the picture'],
      ['unreachable', 'couldn’t reach the picture']
    ]) {
      const picture = { host: 'cdn.example.net', problem };
      answers = { [MIX]: { host: 'soundcloud.com', title: 'A mix', picture } };
      await fill('Night drive mix');
      await expect(form()).toContainText('soundcloud.com calls it A mix');
      await expect(form()).toContainText(line);
      if (problem === 'blocked') await shot('05-no-picture');
      await press(form(), 'Dismiss');
      answers = { [MIX]: { host: 'soundcloud.com', title: '', problem: 'no_title', picture } };
      await fill('Night drive mix');
      await expect(tile('Night drive mix')).toContainText(line);
      await expect(tile('Night drive mix')).toContainText('Nothing was changed.');
    }
    answers = { [MIX]: { host: 'soundcloud.com', title: '', problem: 'timeout' } };
    await fill('Night drive mix');
    await expect(tile('Night drive mix')).toContainText('soundcloud.com took too long');
    // What the server cannot use after all is refused by Keep, and nothing is kept.
    answers = { [MIX]: found('soundcloud.com', '', Buffer.from('<svg/>').toString('base64')) };
    await fill('Night drive mix');
    await press(form(), 'Keep');
    await expect(form()).toContainText('can’t use this picture after all');
    await press(form(), 'Dismiss');
    expect(await stored()).toEqual(before);
  });

  test('left during the read, or with the offer open, nothing is kept', async () => {
    const before = await stored();
    answers = { [MIX]: found('soundcloud.com', 'A mix', pictures.tall) };
    for (const leave of [
      () => tab('places').click(),
      () => page.keyboard.press('Escape'),
      () => press(tile('Night drive mix'), 'Edit')
    ]) {
      hold = true;
      const from = reads.length;
      await tile('Night drive mix').scrollIntoViewIfNeeded();
      if (await tile('Night drive mix').getByRole('button', { name: 'More' }).isVisible()) {
        await openTile('Night drive mix');
      }
      await tile('Night drive mix').getByRole('button', { name: 'Fill in details' }).dblclick();
      await expect.poll(() => reads.length).toBe(from + 1);
      // On the board Escape first closes the tile, and then the dialog.
      await leave();
      if ((await dialog().isVisible()) && leave.toString().includes('Escape')) await leave();
      release();
      await page.waitForTimeout(150);
      hold = false;
      if (await dialog().isHidden()) await openBoard();
      await tab('library').click();
      await expect(pane().getByText('Picture from')).toHaveCount(0);
      if (await form().count()) await press(form(), 'Cancel');
      expect(reads).toHaveLength(from + 1);
    }
    await fill('Night drive mix');
    await expect(form()).toContainText('Picture from');
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await page.reload();
    await openBoard();
    expect(await stored()).toEqual(before);
    expect(writes).toEqual([]);
  });

  test('a picture is taken off, and one that cannot be shown is a drawn cover', async () => {
    const { id } = await at(VIDEO);
    await openTile('My own words');
    await press(tile('My own words'), 'Take off the picture');
    await expect(drawn('My own words')).toBeVisible();
    await expect(tile('My own words')).toContainText('Ori’s copy is gone');
    await expect(tile('My own words').getByText('Take off the picture')).toHaveCount(0);
    expect((await page.request.get(`/api/saved-links/${id}/picture`)).status()).toBe(404);
    await shot('06-taken-off');

    const story = await at(STORY);
    const path = `**/api/saved-links/${story.id}/picture*`;
    await page.route(path, route => route.fulfill({ status: 404, json: { error: 'not_found' } }));
    await page.reload();
    await openBoard();
    await expect(drawn('A quiet café')).toBeVisible();
    await expect(image('A quiet café')).toHaveCount(0);
    await press(bar(), 'Find pictures');
    await expect(bar()).toContainText('Ori will read 4 saves'); // it counts as having none
    await press(bar(), 'Cancel');
    await page.unroute(path);
    // Ori had it all along: a read that says so brings it back, one press or many.
    const same = { host: 'cdn.example.net', same: true };
    answers = { [STORY]: { host: 'news.example.org', title: 'A quiet café', picture: same } };
    await fill('A quiet café');
    await expect(tile('A quiet café')).toContainText('It has this picture already.');
    await shows('A quiet café');
    await expect(tile('A quiet café').getByText('Take off the picture')).toBeVisible();
    await page.route(path, route => route.fulfill({ status: 503, json: {} }));
    await page.reload();
    await openBoard();
    await expect(drawn('A quiet café')).toBeVisible();
    await page.unroute(path);
    await pane().getByRole('searchbox').fill('quiet');
    await press(bar(), 'Find pictures');
    await press(bar(), 'Read 1 save');
    await expect(bar()).toContainText('1 had its picture already.');
    await shows('A quiet café');
    await pane().getByRole('searchbox').fill('');

    // A form opened while a picture is being taken off keeps what was typed.
    await elsewhere('put', `/api/saved-links/${id}/picture`, { data: pictures.blue, expected: '' });
    await tab('library').click();
    await shows('My own words');
    let go: () => void = () => {};
    await page.route(`**/api/saved-links/${id}/picture`, async route => {
      await new Promise<void>(done => (go = done));
      await route.continue();
    });
    await openTile('My own words');
    await press(tile('My own words'), 'Take off the picture');
    await press(tile('My own words'), 'Edit');
    await form().getByLabel('Note').fill('half typed');
    go();
    await expect(pane()).toContainText('Ori’s copy is gone');
    await expect(form().getByLabel('Note')).toHaveValue('half typed');
    await press(form(), 'Cancel');
    await expect(drawn('My own words')).toBeVisible();
    await page.unroute(`**/api/saved-links/${id}/picture`);
  });

  test('the press says how many and which sites, and Cancel asks for nothing', async () => {
    await press(bar(), 'Find pictures');
    await expect(bar()).toContainText('Ori will read 3 saves, one at a time, each once.');
    await expect(bar()).toContainText('1 save already has a picture.');
    await expect(bar()).toContainText('won’t read the address of 1 save.');
    for (const host of ['www.instagram.com', 'www.youtube.com', 'soundcloud.com']) {
      await expect(bar()).toContainText(host);
    }
    await expect(bar()).not.toContainText('news.example.org');
    await shot('07-asking');
    await press(bar(), 'Cancel');
    await expect(bar().getByRole('button', { name: 'Find pictures' })).toBeFocused();
    // It follows what is on screen, and what was said goes when that changes.
    await press(bar(), 'Find pictures');
    await pane().getByRole('searchbox').fill('mix');
    await expect(bar().getByRole('button', { name: /^Read/ })).toHaveCount(0);
    await press(bar(), 'Find pictures');
    await expect(bar()).toContainText('Ori will read 1 save,');
    await press(bar(), 'Cancel');
    await pane().getByRole('searchbox').fill('quiet');
    await press(bar(), 'Find pictures');
    await expect(bar()).toContainText('has a picture already. Nothing was requested.');
    await pane().getByRole('searchbox').fill('');
    expect(reads).toEqual([]);
  });

  test('Stop ends the run, and what it found stays offered', async () => {
    const before = await stored();
    answers = {
      [REEL]: found('www.instagram.com', 'x', pictures.tall),
      [VIDEO]: found('www.youtube.com', 'x', pictures.blue),
      [MIX]: { host: 'soundcloud.com', title: 'x', picture: { problem: 'none' } }
    };
    hold = true;
    await press(bar(), 'Find pictures');
    await press(bar(), 'Read 3 saves');
    await expect(bar()).toContainText('Reading 1 of 3: www.instagram.com…');
    // The save it is reading is not read a second time by its own press.
    await fill('Tiny stage');
    await expect(tile('Tiny stage')).toContainText('Find pictures is reading this save now.');
    release();
    await expect(bar()).toContainText('Reading 2 of 3');
    await shows('Tiny stage');
    await shot('08-reading');
    await press(bar(), 'Stop');
    release();
    await expect(bar()).toContainText('Stopped after 1 of 3 saves. 1 of 1 save gave a picture.');
    await page.waitForTimeout(200);
    expect(reads).toHaveLength(2);
    await expect(tile('Tiny stage')).toContainText('Not kept yet');
    await expect(bar().getByRole('button', { name: 'Keep 1 picture' })).toBeEnabled();
    // In the list there is no picture to choose. Back on the board it is offered.
    await view('list').click();
    await expect(bar()).toBeHidden();
    await expect(tile('Tiny stage').getByText('Not kept yet')).toBeHidden();
    await view('board').click();
    await expect(tile('Tiny stage')).toContainText('Not kept yet');
    // Leaving without Keep keeps nothing.
    await tab('places').click();
    await tab('library').click();
    await expect(pane().getByText('Not kept yet')).toHaveCount(0);
    expect(await stored()).toEqual(before);
    expect(writes).toEqual([]);
  });

  test('a run in the list, a closed dialog and a removed save', async () => {
    await elsewhere('post', '/api/saved-links', {
      url: 'https://gone.example.org/',
      title: 'Gone'
    });
    await tab('library').click();
    await expect(tile('Gone')).toBeVisible();
    hold = true;
    const start = async () => {
      await press(bar(), 'Find pictures');
      await press(bar(), 'Read 4 saves');
      await expect(bar()).toContainText('Reading 1 of 4: gone.example.org…');
    };
    for (const leave of [() => view('list').click(), () => page.keyboard.press('Escape')]) {
      const from = reads.length;
      await start();
      await leave();
      release();
      await page.waitForTimeout(200);
      expect(reads).toHaveLength(from + 1);
      if (await dialog().isHidden()) await openBoard();
      await view('board').click();
      await expect(bar().getByRole('button', { name: 'Find pictures' })).toBeVisible();
    }
    // Removed in another window while its site answers: the run goes on.
    answers['https://gone.example.org/'] = found('gone.example.org', '', pictures.blue);
    await start();
    await elsewhere('delete', `/api/saved-links/${(await at('https://gone.example.org/')).id}`);
    hold = false;
    release();
    await expect(bar()).toContainText('3 of 4 saves gave a picture. 1 named no picture.');
    await tile('Tiny stage')
      .getByLabel(/^Keep this picture/)
      .uncheck();
    await press(bar(), 'Keep 2 pictures');
    await expect(bar()).toContainText('1 picture kept.');
    await expect(bar()).toContainText('1 save changed or went in another window');
    await shows('My own words');
    await expect(drawn('Tiny stage')).toBeVisible();
    await tab('places').click();
    await tab('library').click();
    await expect(tile('Gone')).toHaveCount(0);
    await elsewhere('delete', `/api/saved-links/${(await at(VIDEO)).id}/picture`);
    await tab('library').click();
    await expect(drawn('My own words')).toBeVisible();
  });

  test('to the end: one is left out, a hidden one is not kept, the rest are', async () => {
    answers[MIX] = found('soundcloud.com', 'x', pictures.red);
    await press(bar(), 'Find pictures');
    await press(bar(), 'Read 3 saves');
    await expect(bar()).toContainText('3 of 3 saves gave a picture.');
    expect(writes).toEqual([]);
    await tile('Tiny stage')
      .getByLabel(/^Keep this picture from cdn.example.net/)
      .uncheck();
    await expect(bar().getByRole('button', { name: 'Keep 2 pictures' })).toBeVisible();
    await shot('09-offered');
    await pane().getByRole('searchbox').fill('mix');
    await expect(bar().getByRole('button', { name: 'Keep 1 picture' })).toBeVisible();
    await expect(bar()).toContainText('2 pictures found for saves that aren’t on screen now');
    await pane().getByRole('searchbox').fill('');
    // A form over a found picture takes it out of sight, and so out of the press.
    await openTile('Night drive mix');
    await press(tile('Night drive mix'), 'Edit');
    await expect(bar().getByRole('button', { name: 'Keep 1 picture' })).toBeVisible();
    await press(form(), 'Cancel');
    await press(bar(), 'Keep 2 pictures');
    await expect(bar()).toContainText('2 pictures kept.');
    await shows('Night drive mix');
    await shows('My own words');
    await expect(drawn('Tiny stage')).toBeVisible();
    await shot('10-kept');
    expect(writes).toHaveLength(2);
    // The run offers no name and changes none.
    expect((await stored()).map(link => link.title)).toEqual([
      'A quiet café',
      'Tiny stage',
      'My own words',
      'Night drive mix',
      'Long one'
    ]);
  });

  test('Keep goes through when the board is left, and leaves the next run alone', async () => {
    await elsewhere('delete', `/api/saved-links/${(await at(MIX)).id}/picture`);
    await tab('library').click();
    await expect(drawn('Night drive mix')).toBeVisible();
    let go: () => void = () => {};
    await page.route(/\/picture$/, async route => {
      await new Promise<void>(done => (go = done));
      await route.continue();
    });
    await press(bar(), 'Find pictures');
    await press(bar(), 'Read 2 saves');
    await tile('Tiny stage')
      .getByLabel(/^Keep this picture/)
      .uncheck();
    await press(bar(), 'Keep 1 picture');
    await expect(bar()).toContainText('Keeping 1 picture…');
    await tab('places').click();
    await tab('library').click();
    hold = true;
    await press(bar(), 'Find pictures');
    await press(bar(), 'Read 2 saves');
    await expect(bar()).toContainText('Reading 1 of 2');
    go();
    await shows('Night drive mix');
    await expect(bar().getByRole('button', { name: 'Stop' })).toBeVisible();
    await expect(bar()).toContainText('Reading 1 of 2');
    await press(bar(), 'Stop');
    release();
    await expect(bar()).toContainText('Stopped after 0 of 2 saves.');
    await page.unroute(/\/picture$/);
  });

  test('the line at the end stays when what was found is gone by then', async () => {
    await elsewhere('post', '/api/saved-links', {
      url: 'https://gone.example.org/',
      title: 'Gone'
    });
    await elsewhere('delete', `/api/saved-links/${(await at(MIX)).id}/picture`);
    await tab('library').click();
    await expect(tile('Gone')).toBeVisible();
    answers[MIX] = { host: 'soundcloud.com', title: 'x', picture: { problem: 'none' } };
    answers[REEL] = { host: 'www.instagram.com', title: 'x', picture: { problem: 'none' } };
    answers['https://gone.example.org/'] = found('gone.example.org', '', pictures.blue);
    hold = true;
    await press(bar(), 'Find pictures');
    await press(bar(), 'Read 3 saves');
    await expect(bar()).toContainText('Reading 1 of 3');
    release();
    await expect(tile('Gone')).toContainText('Not kept yet');
    await expect.poll(() => reads.length).toBe(2);
    await openTile('Gone');
    await press(tile('Gone'), 'Remove');
    await press(form(), 'Remove');
    await expect(tile('Gone')).toHaveCount(0);
    hold = false;
    release();
    await expect(bar()).toContainText('1 of 3 saves gave a picture. 2 named no picture.');
    await expect(bar().getByRole('button', { name: 'Find pictures' })).toBeVisible();
    answers[REEL] = found('www.instagram.com', 'x', pictures.tall);
    answers[MIX] = found('soundcloud.com', 'x', pictures.red);
    await pane().getByRole('searchbox').fill('mix');
    await press(bar(), 'Find pictures');
    await press(bar(), 'Read 1 save');
    await press(bar(), 'Keep 1 picture');
    await shows('Night drive mix');
    await pane().getByRole('searchbox').fill('');
  });

  test('offline halfway is said once, by reason', async () => {
    await elsewhere('delete', `/api/saved-links/${(await at(MIX)).id}/picture`);
    await tab('library').click();
    await expect(drawn('Night drive mix')).toBeVisible();
    answers[MIX] = { host: 'soundcloud.com', title: '', problem: 'unreachable' };
    await press(bar(), 'Find pictures');
    await press(bar(), 'Read 2 saves');
    await expect(bar()).toContainText('1 of 2 saves gave a picture. 1 couldn’t be reached.');
    await press(bar(), 'Keep none');
    await expect(pane().getByText('Not kept yet')).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test('a removed save takes its picture along', async () => {
    const { id } = await at(VIDEO);
    expect((await page.request.get(`/api/saved-links/${id}/picture`)).status()).toBe(200);
    await openTile('My own words');
    await press(tile('My own words'), 'Remove');
    await press(form(), 'Remove');
    await expect(tile('My own words')).toHaveCount(0);
    expect((await page.request.get(`/api/saved-links/${id}/picture`)).status()).toBe(404);
    await expect(pane()).toContainText('Removed from Saved.');
  });

  test('narrow, dark and keyboard', async () => {
    answers = {
      [REEL]: found('www.instagram.com', 'Ana on Instagram', pictures.tall),
      [MIX]: found('soundcloud.com', 'A mix', pictures.blue),
      [STORY]: found('news.example.org', 'Another name', pictures.tall)
    };
    const key = (scope: ReturnType<typeof dialog>, name: string) =>
      scope.getByRole('button', { name, exact: true }).press('Enter');
    for (const theme of ['light', 'dark']) {
      for (const [size, width, height] of [
        ['wide', 1280, 860],
        ['narrow', 320, 640]
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
        const fits = async (name: string) => {
          const overflow = await dialog().evaluate(node =>
            [...node.querySelectorAll('.modal-body:not([hidden])'), document.documentElement].map(
              e => e.scrollWidth - e.clientWidth
            )
          );
          expect(Math.max(...overflow), `${name} ${size} ${theme}`).toBeLessThanOrEqual(1);
          await shot(`11-${name}-${size}-${theme}`);
        };
        await key(tile('A quiet café'), 'More');
        await key(tile('A quiet café'), 'Fill in details');
        await expect(form()).toContainText('Its picture now');
        await fits('offer');
        await key(form(), 'Dismiss');
        await expect(dialog().locator(':focus')).toHaveText('Fill in details');
        await key(tile('A quiet café'), 'Less');
        await key(bar(), 'Find pictures');
        await expect(bar().locator(':focus')).toHaveCount(1);
        await fits('asking');
        await key(bar(), 'Read 2 saves');
        await expect(bar()).toContainText('2 of 2 saves gave a picture.');
        await expect(bar().locator(':focus')).toHaveCount(1);
        await tile('Tiny stage')
          .getByLabel(/^Keep this picture/)
          .focus();
        await page.keyboard.press('Space');
        await expect(bar().getByRole('button', { name: 'Keep 1 picture' })).toBeVisible();
        await fits('offered');
        await key(bar(), 'Keep none');
        await expect(bar().getByRole('button', { name: 'Find pictures' })).toBeFocused();
      }
    }
    await page.setViewportSize({ width: 1280, height: 860 });
    expect(writes).toEqual([]);
  });

  test('with no network a real press and a real run reach nothing', async () => {
    test.skip(!process.env.PICTURES_OFFLINE, 'The server may reach the network.');
    const before = await stored();
    real = true;
    await page.reload();
    await openBoard();
    await fill('Tiny stage');
    await expect(tile('Tiny stage')).toContainText('Ori couldn’t reach www.instagram.com.', {
      timeout: 15000
    });
    await press(bar(), 'Find pictures');
    await press(bar(), 'Read 2 saves');
    await expect(bar()).toContainText('None of 2 saves gave a picture. 2 couldn’t be reached.', {
      timeout: 30000
    });
    await shot('12-offline');
    expect(await stored()).toEqual(before);
    real = false;
  });
});

test.describe('after restart', () => {
  test.skip(!after, 'PICTURES_PHASE=after');

  test('a kept picture is back, and nothing was read for it', async () => {
    await openBoard();
    await shows('A quiet café');
    await expect(drawn('Tiny stage')).toBeVisible();
    await shot('13-after-restart');
    expect(reads).toEqual([]);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
      /quiet|example\.net|data:image/
    );
  });
});
