// Likes from an Instagram archive in Saved, end to end on a disposable demo.
//
//   ./scripts/demo-server.sh 8945 "$SANDBOX"
//   LIKES_SANDBOX="$SANDBOX" PLAYWRIGHT_BASE_URL=http://localhost:8945 \
//     npx playwright test tests/saved-likes.spec.ts --workers=1
//
// The `before restart` tests need an empty Saved. Restart the server on the
// same sandbox and run again with LIKES_PHASE=after for the rest.
// LIKES_EVIDENCE names a folder for screenshots. Every archive here is made up,
// in the shape of tests/fixtures/instagram-likes. To refuse the server's own
// outside connections, start it with sandbox-exec as in saved-links.spec.ts.
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  truncateSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeZip } from './helpers/make-zip.mjs';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

const sandbox = process.env.LIKES_SANDBOX;
const evidence = process.env.LIKES_EVIDENCE;
const after = process.env.LIKES_PHASE === 'after';

const FILE = 'your_instagram_activity/likes/liked_posts.json';
const SAMPLE = JSON.parse(readFileSync('tests/fixtures/instagram-likes/liked_posts.json', 'utf8'));
const CAPTION = 'MARKERCAPTION';
const HASHTAG = 'MARKERHASHTAG';
const OTHER_FILE = 'MARKEROTHERFILE';

// Username, display name and number of likes: 200 in all.
const ACCOUNTS: Array<[string, string, number]> = [
  ['north.room.music', 'North Room', 88],
  ['sample_bakery_seoul', '예시 베이커리', 47],
  ['made.up.runner', '', 34],
  ['markup_studio', 'Studio <b>One</b>', 23],
  ['not_ticked_account', 'MARKERNOTTICKED', 7],
  ['just_one', 'Just One', 1]
];
const link = (n: number) => `https://www.instagram.com/${n % 2 ? 'p' : 'reel'}/Made-up-${n}/`;
const HELD = link(5); // of North Room, and saved by hand before
const NEWEST = Date.UTC(2026, 10, 30, 12) / 1000;

const garbled = (text: string) => Buffer.from(text).toString('latin1');

function entry(n: number, username: string, name: string) {
  const one = structuredClone(SAMPLE[0]);
  one.timestamp = NEWEST - n * 86400;
  const items = one.label_values;
  items[0].value = items[0].href = link(n);
  items[1].value = `${CAPTION} ${n}`;
  items.at(-3).dict[0].dict[0].value = HASHTAG;
  const owner = items.at(-2).dict[0].dict;
  owner[1].value = garbled(name);
  owner[2].value = username;
  return one;
}

let next = 0;
const LIKES = ACCOUNTS.flatMap(([username, name, count]) =>
  Array.from({ length: count }, () => entry(++next, username, name))
);
const BROKEN = structuredClone(SAMPLE[0]);
BROKEN.label_values.at(-2).dict = [];

type Entry = Parameters<typeof makeZip>[0][number];
const listOf = (likes: unknown) => ({ name: FILE, text: JSON.stringify(likes) });
const archive = (entries: Entry[], options?: object) =>
  makeZip(
    [
      { name: 'personal_information/other-secret-name.json', text: OTHER_FILE },
      { name: 'your_instagram_activity/likes/liked_comments.json', text: OTHER_FILE },
      ...entries
    ],
    options
  );
const zip = (buffer: Buffer, name = 'instagram-made_up-2026-12-24-aB3dE5fG.zip') => ({
  name,
  mimeType: 'application/zip',
  buffer
});
const GOOD = zip(archive([listOf([...LIKES, BROKEN])]));

test.describe.configure({ mode: 'serial' });
test.skip(!sandbox, 'Use a fresh disposable demo; set LIKES_SANDBOX to its root.');

let context: BrowserContext;
let page: Page;
let folder: string;
const outside: string[] = [];
const heard: string[] = [];
let sent: Array<{ what: string; body: string }> = [];

test.beforeAll(async ({ baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  folder = mkdtempSync(join(tmpdir(), 'likes-spec-'));
  const browser = await chromium.launch({
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']
  });
  context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 860 } });
  context.on('request', request => {
    const { hostname, protocol, pathname } = new URL(request.url());
    if (hostname === 'localhost' && pathname.startsWith('/api/saved-')) {
      if (request.method() !== 'GET') {
        sent.push({ what: `${request.method()} ${pathname}`, body: request.postData() || '' });
      }
    }
    if (!protocol.startsWith('http') || hostname === 'localhost') return;
    if (/(^|\.)(jsdelivr\.net|fonts\.googleapis\.com|gstatic\.com)$/.test(hostname)) return;
    outside.push(request.url());
  });
  page = await context.newPage();
  page.on('console', message => heard.push(message.text()));
  page.on('pageerror', error => heard.push(`pageerror ${error.message}`));
  await installLocalCdn(page);
  await skipOnboarding(page);
  await page.goto('/?view=map');
});

test.beforeEach(() => {
  sent = [];
});
test.afterEach(() => {
  expect(outside).toEqual([]);
  const said = heard.join('\n');
  for (const secret of ['MARKER', 'pageerror', 'Made-up', 'north.room']) {
    expect(said).not.toContain(secret);
  }
});
test.afterAll(async () => {
  await context?.browser()?.close();
  if (folder) rmSync(folder, { recursive: true });
});

const dialog = () => page.locator('#savedLinksModal');
const pane = () => dialog().locator('.modal-body[data-pane="library"]');
const opener = () => pane().getByRole('button', { name: 'Bring in your likes' });
const panel = () => pane().getByRole('region', { name: 'Your likes' });
const file = () => panel().getByLabel('The ZIP from Instagram');
// While a file is read, the form's own heading has the focus.
const listHeading = () => panel().getByRole('heading', { name: 'Whose posts' });
const accounts = () => panel().getByRole('list', { name: 'Accounts' }).getByRole('listitem');
const account = (text: string) => accounts().filter({ hasText: text });
const box = (text: string) => account(text).getByRole('checkbox');
const boxes = () => panel().getByRole('checkbox');
const keep = () => panel().getByRole('button', { name: /^Keep / });
const press = (name: string) => panel().getByRole('button', { name, exact: true }).click();
const rows = () => pane().locator('.saved-links-row');
const view = (name: 'list' | 'board') => pane().locator(`[data-view-button="${name}"]`);
const mark = (name: string) =>
  pane()
    .locator('[data-marks]')
    .getByRole('button', { name: new RegExp(`^${name} `) });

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
  // The dialog takes the focus once it has faded in, not before.
  await expect(dialog().locator('[data-search]:focus, #savedLinksTitle:focus')).toHaveCount(1);
}

async function closeSaved() {
  await dialog().getByRole('button', { name: 'Close', exact: true }).last().press('Escape');
  await expect(dialog()).toBeHidden();
}

async function choose(...args: Parameters<ReturnType<typeof file>['setInputFiles']>) {
  if (!(await panel().isVisible())) await opener().click();
  else if (!(await file().count())) await press('Choose another file');
  await file().setInputFiles(...args);
}

async function stored() {
  const reply = await page.request.get('/api/saved-links');
  expect(reply.ok(), await reply.text()).toBeTruthy();
  return (await reply.json()) as {
    items: Array<{ id: string; title: string; url: string; mark: string; liked_at?: string }>;
  };
}

/** A change made in another window: this page does not know about it. */
async function elsewhere(method: 'POST' | 'DELETE', path: string, data?: object) {
  const reply = await page.request.fetch(path, {
    method,
    headers: { Origin: new URL(page.url()).origin, 'Content-Type': 'application/json' },
    data
  });
  expect(reply.ok(), await reply.text()).toBeTruthy();
}

test.describe('before restart', () => {
  test.skip(after, 'LIKES_PHASE=after');

  test('the way in is there while Saved is empty, beside the one for a page', async () => {
    await openSaved();
    await expect(pane().getByText('Nothing saved yet')).toBeVisible();
    const pages = pane().getByRole('button', { name: 'See what you posted' });
    const [one, two] = [await pages.boundingBox(), await opener().boundingBox()];
    expect(Math.abs(one!.y - two!.y)).toBeLessThan(2);
    await opener().click();
    await expect(file()).toBeFocused();
    await expect(panel()).toContainText('in the format JSON');
    await expect(panel()).toContainText('It contacts no site');
    await shot('01-choose');
    await press('Cancel');
    await expect(opener()).toBeFocused();
    expect(sent).toEqual([]);
  });

  test('an archive that gives no list is refused whole, and says why', async () => {
    const big = `[${' '.repeat(4 * 1024 * 1024)}]`;
    const good = listOf(LIKES);
    for (const [buffer, says] of [
      [archive([]), 'no list of liked posts'],
      [archive([{ name: FILE.replace('json', 'html'), text: '<html>' }]), 'HTML'],
      [archive([{ name: FILE, text: big }]), 'shorter date range'],
      [archive([listOf(Array(5001).fill(0))]), 'more than 5,000 likes'],
      [archive([{ name: FILE, text: '{' }]), 'is damaged'],
      [archive([listOf({ likes_media_likes: [] })]), 'doesn’t know the way'],
      [archive([listOf([BROKEN])]), 'doesn’t know the way'],
      [archive([listOf([])]), 'is empty'],
      [archive([good, { name: '../up.txt', text: 'x' }]), 'isn’t safe'],
      [archive([good, { name: 'a.txt', text: 'x', flags: 1 }]), 'locked with a password'],
      [archive([good], { disk: 1 }), 'one part of an archive that was split'],
      [archive([{ ...good, crc: 1 }]), 'damaged or incomplete'],
      [archive([good], { count: 10001 }), 'bigger than Ori reads'],
      [Buffer.from(good.text), 'This isn’t a ZIP']
    ] as Array<[Buffer, string]>) {
      await choose(zip(buffer));
      await expect(panel()).toContainText(says);
      await expect(panel()).toContainText('Nothing was saved.');
      await expect(accounts()).toHaveCount(0);
      if (says === 'HTML') await shot('02-refused-html');
    }
    expect(await panel().textContent()).not.toContain('other-secret-name');
    // Over the reader's limit for a whole archive, and gone once chosen.
    const path = join(folder, 'large.zip');
    writeFileSync(path, '');
    truncateSync(path, 512 * 1024 * 1024 + 4);
    writeFileSync(path, 'PK', { flag: 'r+' });
    await choose(path);
    await expect(panel()).toContainText('This archive is bigger than Ori reads');
    await expect(file()).toBeFocused();
    expect((await stored()).items).toEqual([]);
    expect(sent).toEqual([]);
  });

  test('the likes are listed by account, with nothing ticked and nothing sent', async () => {
    await press('Cancel');
    await closeSaved();
    await elsewhere('POST', '/api/saved-links', { url: HELD, title: 'Kept by hand' });
    const before = await stored();
    await openSaved();
    await choose(GOOD);
    await expect(accounts()).toHaveCount(6);
    await expect(listHeading()).toBeFocused();
    await expect(panel()).toContainText('This file holds 200 likes, from 6 accounts.');
    await expect(panel()).toContainText('1 is in Saved already, and stays as it is.');
    await expect(panel()).toContainText('1 entry couldn’t be read, and won’t be kept.');
    const shown = await accounts().allTextContents();
    expect(shown).toEqual([
      'North Roomnorth.room.music · 88 likes · 1 in Saved already',
      '예시 베이커리sample_bakery_seoul · 47 likes',
      'made.up.runner34 likes',
      'Studio <b>One</b>markup_studio · 23 likes',
      'MARKERNOTTICKEDnot_ticked_account · 7 likes',
      'Just Onejust_one · 1 like'
    ]);
    await expect(boxes()).toHaveCount(6);
    for (const one of await boxes().all()) await expect(one).not.toBeChecked();
    await expect(keep()).toBeHidden();
    await shot('03-accounts');
    await box('North Room').check();
    await expect(keep()).toHaveText('Keep 87 likes');
    await press('Cancel');
    await expect(opener()).toBeFocused();
    await expect(rows()).toHaveCount(1);
    await page.reload();
    expect(await stored()).toEqual(before);
    // Leaving the pane, or the dialog, writes nothing either.
    await openSaved();
    await choose(GOOD);
    await box('North Room').check();
    await dialog().locator('[data-pane-button="places"]').click();
    await dialog().locator('[data-pane-button="library"]').click();
    await expect(box('North Room')).toBeChecked();
    await closeSaved();
    expect(await stored()).toEqual(before);
    expect(sent).toEqual([]);
    await openSaved();
  });

  test('a second archive takes the place of the open list, ticks and all', async () => {
    await box('Just One').check();
    await choose(zip(archive([{ ...listOf(SAMPLE), name: `made-up/${FILE}` }])));
    await expect(accounts()).toHaveCount(5);
    await expect(keep()).toBeHidden();
    await choose(GOOD);
    await expect(accounts()).toHaveCount(6);
    await expect(keep()).toBeHidden();
    await press('Tick all');
    await expect(keep()).toHaveText('Keep 199 likes');
    await press('Untick all');
    await expect(keep()).toBeHidden();
    expect(sent).toEqual([]);
  });

  test('a list follows what is saved and removed while it is open', async () => {
    const one = link(200); // the only like of Just One
    await box('Just One').check();
    await elsewhere('POST', '/api/saved-links', { url: one, title: 'Elsewhere' });
    await closeSaved();
    await openSaved(); // which loads Saved again
    await expect(account('Just One')).toContainText('1 like · in Saved already');
    await expect(box('Just One')).toBeHidden();
    await expect(keep()).toBeHidden();
    await expect(panel()).toContainText('2 are in Saved already');
    await view('list').click();
    const row = rows().filter({ hasText: 'Elsewhere' });
    await row.getByRole('button', { name: 'Remove' }).click();
    await row.getByRole('button', { name: 'Remove' }).click();
    await expect(box('Just One')).toBeVisible();
    await expect(box('Just One')).not.toBeChecked();
    expect(sent.map(({ what }) => what.split('/')[0])).toEqual(['DELETE ']);
  });

  test('a Keep that fails keeps the ticks, and says what would fit', async () => {
    const before = await stored();
    await box('North Room').check();
    const path = /\/api\/saved-likes$/;
    let reply: { status: number; json: object } | null = {
      status: 409,
      json: { error: 'limit', room: 2 }
    };
    await page.route(path, route => (reply ? route.fulfill(reply) : route.abort()));
    await keep().click();
    await expect(panel()).toContainText('Saved has room for 2 more saves. Nothing was kept.');
    await expect(keep()).toBeFocused();
    reply = { status: 503, json: { error: 'unavailable' } }; // as while a reset is accepted
    await keep().click();
    await expect(panel()).toContainText('Your ticks are still here.');
    await expect(box('North Room')).toBeChecked();
    reply = null;
    await keep().click();
    await expect(panel()).toContainText('Try again: nothing is kept twice.');
    await page.unroute(path);
    // Closed while it is under way: it still says that it failed.
    let answer = () => {};
    await page.route(path, async route => {
      await new Promise<void>(done => (answer = done));
      await route.fulfill({ status: 409, json: { error: 'limit', room: 2 } });
    });
    await keep().click();
    await expect(panel()).toContainText('Keeping…');
    await press('Close');
    answer();
    await expect(pane()).toContainText('The likes you ticked were not kept');
    await page.unroute(path);
    expect(await stored()).toEqual(before);
    // Too many for Saved is said before the press.
    const items = Array.from({ length: 4990 }, (_, i) => ({
      ...before.items[0],
      id: `x${i}`,
      url: `https://example.com/${i}`,
      collections: []
    }));
    const load = /\/api\/saved-links$/;
    await page.route(load, route => route.fulfill({ json: { items, places: [], pages: [] } }));
    await choose(GOOD);
    await box('Just One').check();
    await expect(panel()).not.toContainText('Saved has room');
    await box('North Room').check();
    await expect(panel()).toContainText(
      'Saved has room for 10 more saves. Untick some before you keep these.'
    );
    await shot('04-no-room');
    await page.unroute(load);
    await press('Cancel');
  });

  test('Keep makes the ticked accounts’ likes saves you liked, once', async () => {
    await closeSaved();
    await openSaved();
    await choose(GOOD);
    await box('North Room').check();
    await account('예시 베이커리').getByText('예시 베이커리').click();
    await expect(keep()).toHaveText('Keep 134 likes');
    await shot('05-ticked');
    await keep().dblclick();
    await expect(panel()).toBeHidden();
    await expect(pane()).toContainText(
      'Kept 134 likes, marked You liked. 1 like was in Saved already, and stays as it was.'
    );
    await expect(rows().first().getByRole('heading')).toBeFocused();
    expect(sent.map(({ what }) => what)).toEqual(['POST /api/saved-likes']);
    const [{ body }] = sent;
    for (const secret of ['MARKER', 'made.up.runner', 'just_one', 'example.com']) {
      expect(body, secret).not.toContain(secret);
    }
    const { items } = await stored();
    expect(items).toHaveLength(135);
    expect(items[0]).toMatchObject({
      url: link(1),
      title: 'North Room',
      mark: 'liked',
      liked_at: new Date((NEWEST - 86400) * 1000).toISOString().replace('.000', '')
    });
    expect(items.filter(item => item.title === '예시 베이커리')).toHaveLength(47);
    const held = items.filter(item => item.url === HELD);
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ title: 'Kept by hand', mark: 'saved' });
    // The same Keep again changes nothing.
    await elsewhere('POST', '/api/saved-likes', JSON.parse(body));
    expect((await stored()).items).toEqual(items);
  });

  test('Liked narrows both views, and a like is a save like any other', async () => {
    await expect(mark('All')).toHaveText('All 135');
    await expect(mark('Saved')).toHaveText('Saved 1');
    await expect(mark('Made')).toBeHidden(); // nothing is made
    await mark('Liked').click();
    await expect(mark('Liked')).toHaveText('Liked 134');
    await expect(mark('Liked')).toHaveAttribute('aria-pressed', 'true');
    await expect(pane()).toContainText('134 saves match.');
    for (const name of ['list', 'board'] as const) {
      await view(name).click();
      await expect(rows()).toHaveCount(50);
      await expect(rows().first()).toContainText('You liked · Nov 29, 2026');
      await expect(rows().filter({ hasText: 'You saved' })).toHaveCount(0);
      await rows().first().scrollIntoViewIfNeeded();
      await shot(`06-liked-${name}`);
    }
    await pane().getByRole('searchbox').fill('베이커리');
    await expect(pane()).toContainText('47 saves match.');
    await shot('07-not-ascii');
    await pane().getByRole('searchbox').fill('Kept by hand');
    await expect(pane().getByText('No saves match')).toBeVisible();
    await pane().getByRole('button', { name: 'Clear search' }).click();
    await expect(mark('All')).toHaveAttribute('aria-pressed', 'true');
    await expect(rows().filter({ hasText: 'Kept by hand' })).toHaveCount(0); // it is far down

    await view('list').click();
    const row = rows().first();
    await row.getByRole('button', { name: 'Pin' }).click();
    await expect(row.getByText('Pinned', { exact: true })).toBeVisible();
    await row.getByRole('button', { name: 'Edit' }).click();
    await row.getByLabel('Name').fill('My own name');
    await row.getByRole('button', { name: 'Save changes' }).click();
    await expect(row.getByRole('heading')).toHaveText('My own name');
    await expect(row).toContainText('You liked · Nov 29, 2026');
    await expect(row.getByRole('link', { name: 'Open' })).toBeVisible();
    await row.getByRole('button', { name: 'Remove' }).click();
    await row.getByRole('button', { name: 'Remove' }).click();
    await expect(mark('Liked')).toHaveText('Liked 133');
    // The same file offers what was removed, and only that.
    await choose(GOOD);
    await expect(account('North Room')).toContainText('88 likes · 87 in Saved already');
    await expect(box('예시 베이커리')).toBeHidden();
    await expect(account('예시 베이커리')).toContainText('47 likes · in Saved already');
    await shot('08-again');
    await box('North Room').check();
    await expect(keep()).toHaveText('Keep 1 like');
    await keep().click();
    await expect(mark('Liked')).toHaveText('Liked 134');
  });

  test('a list that is out of date, and an answer that is lost, cost no like', async () => {
    const keepPath = /\/api\/saved-likes$/;
    const loadPath = /\/api\/saved-links$/;
    const removeElsewhere = async (url: string) => {
      const item = (await stored()).items.find(one => one.url === url)!;
      await elsewhere('DELETE', `/api/saved-links/${item.id}`);
    };
    // One is removed before the list is shown, and one after it.
    await removeElsewhere(link(10));
    await choose(GOOD);
    await box('North Room').check();
    await expect(keep()).toHaveText('Keep 1 like');
    await removeElsewhere(link(11));
    await keep().click();
    await expect(pane()).toContainText('Kept 2 likes, marked You liked.');
    await expect(mark('Liked')).toHaveText('Liked 134');

    // The Keep lands, and its answer does not arrive.
    await choose(GOOD);
    await box('Just One').check();
    await page.route(keepPath, async route => {
      await route.fetch();
      await route.abort();
    });
    await keep().click();
    await expect(pane()).toContainText('The likes you ticked are in Saved.');
    await expect(panel()).toBeHidden();
    await expect(mark('Liked')).toHaveText('Liked 135');
    await page.unroute(keepPath);
    await removeElsewhere(link(200));

    // A failure leaves the focus where the person has gone meanwhile.
    await choose(GOOD);
    await box('Just One').check();
    let answer = () => {};
    await page.route(keepPath, async route => {
      await new Promise<void>(done => (answer = done));
      await route.fulfill({ status: 503, json: { error: 'unavailable' } });
    });
    await keep().click();
    await expect(panel()).toContainText('Keeping…');
    await pane().getByRole('searchbox').focus();
    answer();
    await expect(panel()).toContainText('Your ticks are still here.');
    await expect(pane().getByRole('searchbox')).toBeFocused();
    await page.unroute(keepPath);

    // Saved can't be loaded: what was loaded before is not taken for the truth.
    await page.route(loadPath, route => route.abort());
    await choose(GOOD);
    await expect(panel()).toContainText('Ori couldn’t check which are in Saved already.');
    await expect(boxes()).toHaveCount(6);
    await page.unroute(loadPath);
    // A refusal is part of what the field is described by.
    await choose(zip(Buffer.from('no archive')));
    await expect(file()).toHaveAccessibleDescription(/This isn’t a ZIP.*Nothing was saved\./);
    await press('Cancel');
  });

  test('by keyboard alone, narrow and wide, light and dark', async () => {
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
          await opener().focus();
          await page.keyboard.press('Enter');
          await expect(file()).toBeFocused();
          await file().setInputFiles(GOOD);
          await expect(listHeading()).toBeFocused();
          await page.keyboard.press('Tab');
          await page.keyboard.press('Tab');
          await expect(box('Studio')).toBeFocused();
          await page.keyboard.press('Space');
          await expect(keep()).toHaveText('Keep 23 likes');
          const wide = await pane().evaluate(node => node.scrollWidth - node.clientWidth);
          expect(wide).toBeLessThanOrEqual(0);
          await shot(`09-${theme}-${size}-${name}`);
          await mark('All').scrollIntoViewIfNeeded();
          await shot(`10-${theme}-${size}-${name}-saves`);
          await press('Cancel');
        }
        await closeSaved();
      }
    }
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light');
      document.documentElement.setAttribute('data-bs-theme', 'light');
    });
    expect(sent).toEqual([]);
  });

  test('My Places shows no mark and no day of a like', async () => {
    const { items } = await stored();
    await elsewhere('POST', '/api/saved-places', {
      id: '5b0b1f0e-0d6e-4d0c-8a55-0d9f1b8a7c22',
      name: 'Studio',
      destination: { link_id: items[0].id }
    });
    await openSaved();
    await dialog().locator('[data-pane-button="places"]').click();
    const places = dialog().locator('.modal-body[data-pane="places"]');
    await expect(places.getByRole('heading', { name: 'Studio' })).toBeVisible();
    await expect(places).not.toContainText('You liked');
    await closeSaved();
  });
});

test.describe('after restart', () => {
  test.skip(!after, 'LIKES_PHASE=before');

  test('the likes are still there, and nothing was asked for', async () => {
    await openSaved();
    await expect(mark('Liked')).toHaveText('Liked 134');
    await mark('Liked').click();
    await expect(rows().first()).toContainText('You liked · Nov');
    await expect(panel()).toBeHidden();
    const { items } = await stored();
    expect(items.filter(item => item.url === HELD)).toHaveLength(1);
    await shot('11-after-restart');
    expect(sent).toEqual([]);
  });
});
