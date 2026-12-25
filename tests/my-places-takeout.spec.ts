// Bringing Google Maps lists into My Places, end to end on a disposable demo.
//
//   TMPDIR="$SANDBOX/tmp" ./scripts/demo-server.sh 8939 "$SANDBOX" > "$SANDBOX/server.log" 2>&1
//   MY_PLACES_TAKEOUT_SANDBOX="$SANDBOX" PLAYWRIGHT_BASE_URL=http://localhost:8939 \
//     npx playwright test tests/my-places-takeout.spec.ts --workers=1
//
// The `before restart` tests need an empty Saved. Restart the server on the
// same sandbox and run again with MY_PLACES_TAKEOUT_PHASE=after for the rest.
// MY_PLACES_TAKEOUT_EVIDENCE names a folder for screenshots. With the server's
// temporary folder and its output inside the sandbox, as above, the search for
// what must not be kept covers them too. To refuse the server's own outside
// connections, start it with sandbox-exec as in saved-links.spec.ts.
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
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

const sandbox = process.env.MY_PLACES_TAKEOUT_SANDBOX;
const evidence = process.env.MY_PLACES_TAKEOUT_EVIDENCE;
const after = process.env.MY_PLACES_TAKEOUT_PHASE === 'after';

const REEL = 'https://www.instagram.com/reel/C8abcDEFghi/?igsh=MzRl';
const NOTE_REEL = 'https://www.instagram.com/reel/NOTEonly123/';
const PAGE = 'https://menu.example.com/spring';
const maps = (name: string, id: string) =>
  `https://www.google.com/maps/place/${name}/data=!4m2!3m1!1s0x60188b5e:0x${id}`;
const BAKERY = maps('Blue+Door+Bakery', '4c1');
const SHARED = maps('Shared+Roasters', '4c2');
const QUOTED = maps('Quiet+Garden', '4c3');
const SKIPPED = maps('Skipped', '4c4');
const LEFT_OUT = 'MARKERLEFTOUT';
const NOT_TICKED = 'MARKERNOTTICKED';

const HEADER = 'Title,Note,URL,Tags,Comment\n';
const WEEKEND = `Places for a slow weekend

${HEADER},,,,
Quiet Garden,"Go early, before ""the tour"".
Seen in ${NOTE_REEL}",${QUOTED},,
Shared Roasters,,${SHARED},,
Blue Door Bakery,From the file,${BAKERY},,
Skipped,${LEFT_OUT},${SKIPPED},,
`;
const COFFEE = `${HEADER}Shared Roasters,,${SHARED},,
Spring menu,,${PAGE},,
only two,cells
`;
const lists = (more: Array<Record<string, unknown>> = []) =>
  makeZip([
    { name: 'Takeout/Saved/Weekend.csv', text: WEEKEND },
    { name: 'Takeout/Saved/Coffee.csv', text: COFFEE },
    {
      name: 'Takeout/Saved/Third.csv',
      text: `${HEADER}${NOT_TICKED},,${maps('Third', '4c5')},,\n`
    },
    { name: 'Takeout/Drive/other-secret-name.txt', text: NOT_TICKED },
    ...more
  ]);

test.describe.configure({ mode: 'serial' });
test.skip(!sandbox, 'Use a fresh disposable demo; set MY_PLACES_TAKEOUT_SANDBOX to its root.');

let context: BrowserContext;
let page: Page;
let folder: string;
const outside: string[] = [];
const sent: Array<{ path: string; body: string }> = [];
const heard: string[] = [];

test.beforeAll(async ({ baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  folder = mkdtempSync(join(tmpdir(), 'takeout-spec-'));
  const browser = await chromium.launch({
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']
  });
  context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 860 } });
  context.on('request', request => {
    const { hostname, protocol, pathname } = new URL(request.url());
    if (hostname === 'localhost' && pathname.startsWith('/api/saved-')) {
      if (request.method() !== 'GET') sent.push({ path: pathname, body: request.postData() || '' });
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
});

test.afterAll(async () => {
  await context?.browser()?.close();
  if (folder) rmSync(folder, { recursive: true });
});

const dialog = () => page.locator('#savedLinksModal');
const tab = (name: 'library' | 'places') => dialog().locator(`[data-pane-button="${name}"]`);
const panel = () => dialog().locator('[data-import]');
const cards = () => dialog().locator('.my-places-item');
const card = (name: string) =>
  cards().filter({ has: page.getByRole('heading', { name, exact: true }) });
const row = (name: string) =>
  panel()
    .locator('.saved-links-item')
    .filter({ has: page.locator('.saved-links-title', { hasText: name }) });
const opener = () => dialog().getByRole('button', { name: 'Bring over Google Maps lists' });
const file = () => panel().locator('input[type="file"]');
const press = (name: string | RegExp) =>
  panel()
    .getByRole('button', typeof name === 'string' ? { name, exact: true } : { name })
    .click();
const saveButton = () => panel().getByRole('button', { name: /^(Save|Try again)/ });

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
const named = async (name: string) => (await stored()).places.find(p => p.name === name)!;
const within = (place: { collections: Array<{ name: string }> }) =>
  place.collections.map(c => c.name);

async function elsewhere(method: 'PATCH' | 'PUT' | 'POST' | 'DELETE', path: string, data?: object) {
  const reply = await page.request.fetch(path, {
    method,
    headers: { Origin: new URL(page.url()).origin, 'Content-Type': 'application/json' },
    data
  });
  expect(reply.ok(), await reply.text()).toBeTruthy();
  return reply.status() === 204 ? {} : reply.json();
}

const csv = (name: string, text: string | Buffer) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(text)
});
const zip = (buffer: Buffer, name = 'takeout-20261223T010203Z-001.zip') => ({
  name,
  mimeType: 'application/zip',
  buffer
});

async function choose(...args: Parameters<ReturnType<typeof file>['setInputFiles']>) {
  if (!(await file().count())) await opener().click();
  await file().setInputFiles(...args);
}

async function reviewZip() {
  await choose(zip(lists()));
  await panel().getByLabel('Weekend', { exact: true }).check();
  await panel().getByLabel('Coffee', { exact: true }).check();
  await press('Read the ticked lists');
  await expect(panel().getByRole('heading', { name: 'Check what comes over' })).toBeFocused();
}

// Every file under the sandbox that holds a text, whatever it is.
function holding(text: string) {
  const found: string[] = [];
  const look = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) look(path);
      else if (entry.isFile() && readFileSync(path).includes(text)) found.push(path);
    }
  };
  look(sandbox!);
  return found;
}

async function keptNowhere() {
  for (const marker of [LEFT_OUT, NOT_TICKED]) {
    expect(holding(marker), marker).toEqual([]);
    const page_ = await page.evaluate(async () => {
      const databases = (await indexedDB.databases?.()) || [];
      return JSON.stringify([
        { ...localStorage },
        { ...sessionStorage },
        databases.map(d => d.name),
        document.cookie,
        location.href,
        document.documentElement.outerHTML
      ]);
    });
    expect(page_).not.toContain(marker);
    expect(heard.join('\n')).not.toContain(marker);
  }
}

test.describe('before restart', () => {
  test.skip(after, 'MY_PLACES_TAKEOUT_PHASE=after');

  test('what it does is said before any press, and nothing is read by opening it', async () => {
    await page.goto('/?view=map');
    await openPlaces();
    await expect(dialog().getByText('No places yet')).toBeVisible();
    const reel = await elsewhere('POST', '/api/saved-links', { url: REEL, title: 'The Reel' });
    const id = crypto.randomUUID();
    await elsewhere('POST', '/api/saved-places', {
      id,
      name: 'Blue Door Bakery',
      note: 'The rye bread',
      post: { link_id: reel.item.id }
    });
    await elsewhere('PUT', `/api/saved-places/${id}/marks/visited`, { on: true });
    await tab('library').click();
    await tab('places').click();
    await expect(cards()).toHaveCount(1);
    await opener().click();
    for (const text of [
      'choose Saved for lists, Maps (your places) for Starred places, or both',
      'reads only the file you choose, on this device, and contacts no site',
      'keeps no copy, and changes neither the file nor your lists',
      'This is a snapshot',
      'keeps what you edited and removes nothing'
    ]) {
      await expect(panel().getByText(text)).toBeVisible();
    }
    await shot('01-start');
  });

  test('lists are shown by name, read once ticked, and Cancel leaves everything', async () => {
    const before = JSON.stringify(await stored());
    const from = sent.length;
    await choose(zip(lists()));
    await expect(panel().getByRole('heading', { name: '3 lists in this file' })).toBeFocused();
    await expect(panel().getByRole('checkbox')).toHaveCount(3);
    await expect(panel().getByText('other-secret-name')).toHaveCount(0);
    expect(sent.slice(from)).toEqual([]);
    await shot('02-lists');
    await press('Read the ticked lists');
    await expect(panel().getByText('Tick a list first.')).toBeVisible();
    const third = panel().getByLabel('Third', { exact: true });
    await third.check();
    await third.uncheck();
    await panel().getByLabel('Weekend', { exact: true }).check();
    await panel().getByLabel('Coffee', { exact: true }).check();
    await press('Read the ticked lists');
    await expect(panel().getByRole('heading', { name: 'Check what comes over' })).toBeFocused();
    expect(sent.slice(from).map(s => s.path)).toEqual(['/api/saved-places/import/review']);
    expect(sent.at(-1)!.body).not.toContain(NOT_TICKED);

    await expect(row('Quiet Garden').getByText('Go early, before "the tour".')).toBeVisible();
    await expect(row('Quiet Garden').getByRole('checkbox')).toBeChecked();
    await expect(row('Shared Roasters')).toHaveCount(1);
    await expect(row('Shared Roasters').getByText('In Weekend and Coffee')).toBeVisible();
    const bakery = row('Blue Door Bakery');
    await expect(bakery.getByText('It has the same name.')).toBeVisible();
    await expect(bakery.getByText('Your reason: The rye bread')).toBeVisible();
    await expect(bakery.getByText('Saved links: The Reel')).toBeVisible();
    await expect(bakery.getByRole('radio', { name: 'Leave it out' })).toBeChecked();
    await expect(row('Spring menu').getByText('Not a Google Maps link')).toBeVisible();
    await expect(row('Spring menu').getByRole('checkbox')).not.toBeChecked();
    await expect(row('Line 4').getByText('can’t read this row')).toBeVisible();
    await expect(panel().getByText('Not brought over: its description.')).toBeVisible();
    await expect(
      panel().getByText('3 new places · 1 question to answer · 2 left out', { exact: true })
    ).toBeVisible();
    await expect(panel().getByText('Places for a slow weekend')).toHaveCount(0);
    await shot('03-review');
    await bakery.scrollIntoViewIfNeeded();
    await shot('04-question');
    await press('Cancel');
    await expect(opener()).toBeFocused();
    await expect(panel()).toBeEmpty();
    expect(JSON.stringify(await stored())).toBe(before);
    await keptNowhere();
  });

  test('Escape and leaving the dialog end the review', async () => {
    const before = JSON.stringify(await stored());
    await reviewZip();
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await expect(panel()).toBeEmpty();
    await openPlaces();
    await expect(panel()).toBeEmpty();
    expect(JSON.stringify(await stored())).toBe(before);
  });

  test('one save keeps what was ticked and answered, once', async () => {
    await reviewZip();
    await row('Skipped').getByRole('checkbox').uncheck();
    await row('Blue Door Bakery').getByRole('radio', { name: 'Yes, it is' }).check();
    await expect(panel().getByText('2 new places, 1 place gets a link · 3 left out')).toBeVisible();
    await expect(saveButton()).toHaveText('Save 3');
    await saveButton().dblclick();
    await expect(dialog().getByText('Saved: 2 new places, 1 place gets a link.')).toBeVisible();
    await expect(dialog().getByText('This is a snapshot.')).toBeVisible();
    await expect(panel()).toBeEmpty();
    expect(sent.filter(s => s.path.endsWith('/import'))).toHaveLength(1);
    expect(sent.at(-1)!.body).not.toContain(LEFT_OUT);
    await shot('05-saved');

    const { items, places } = await stored();
    expect(places.map(p => p.name).sort()).toEqual([
      'Blue Door Bakery',
      'Quiet Garden',
      'Shared Roasters'
    ]);
    const at = (url: string) => items.find(item => item.url === url)?.id;
    const [bakery, garden, shared] = ['Blue Door Bakery', 'Quiet Garden', 'Shared Roasters'].map(
      name => places.find(p => p.name === name)!
    );
    expect(bakery).toMatchObject({
      note: 'The rye bread',
      visited: true,
      revision: 1,
      destination: at(BAKERY),
      posts: [at(REEL)]
    });
    expect(within(bakery)).toEqual(['Weekend']);
    expect(garden).toMatchObject({
      area: '',
      note: `Go early, before "the tour".\nSeen in ${NOTE_REEL}`,
      destination: at(QUOTED),
      want_to_go: false,
      visited: false,
      favorite: false
    });
    expect(within(shared).sort()).toEqual(['Coffee', 'Weekend']);
    expect(items.map(i => i.url).sort()).toEqual([REEL, BAKERY, QUOTED, SHARED].sort());
    await expect(card('Quiet Garden').getByText('Seen in')).toBeVisible();
    await card('Blue Door Bakery').scrollIntoViewIfNeeded();
    await shot('06-paired-card');
    await keptNowhere();
  });

  test('the same list again has nothing new, and an edit stays', async () => {
    const shared = await named('Shared Roasters');
    await elsewhere('PATCH', `/api/saved-places/${shared.id}`, {
      name: 'My roasters',
      area: 'Ueno',
      note: 'Changed reason',
      revision: shared.revision
    });
    const before = JSON.stringify(await stored());
    await choose(csv('Coffee.csv', COFFEE));
    const known = row('Shared Roasters');
    await expect(known.getByText('Already here, as “My roasters” · Ueno.')).toBeVisible();
    await expect(known.getByText('Your name for it stays “My roasters”.')).toBeVisible();
    await expect(known.getByRole('checkbox')).toHaveCount(0);
    await saveButton().click();
    await expect(panel().getByText('Nothing is ticked or answered.')).toBeVisible();
    await shot('07-again');
    await press('Cancel');
    await choose(csv('Weekend.csv', WEEKEND));
    await expect(row('Blue Door Bakery').getByText('Already here')).toBeVisible();
    await expect(panel().getByRole('radio')).toHaveCount(0);
    await press('Cancel');
    expect(JSON.stringify(await stored())).toBe(before);

    // A web page is kept as a link when the person ticks it.
    await choose(csv('Coffee.csv', COFFEE));
    await row('Spring menu').getByRole('checkbox').check();
    await saveButton().click();
    await expect(dialog().getByText('Saved: 1 link for Saved.')).toBeVisible();
    const menu = (await stored()).items.find(item => item.url === PAGE)!;
    expect(menu).toMatchObject({ title: 'Spring menu', note: '' });
    expect(within(menu)).toEqual(['Coffee']);
    expect((await stored()).places).toHaveLength(3);
    await elsewhere('DELETE', `/api/saved-links/${menu.id}`);
  });

  test('a lost reply is sent again as it was and lands once', async () => {
    const text = `${HEADER}Lost One,first,${maps('Lost', '4d1')},,\nLost Two,,${maps('Lost2', '4d2')},,\n`;
    await choose(csv('Lost.csv', text));
    await page.route('**/api/saved-places/import', async route => {
      await route.fetch();
      await route.abort();
    });
    await saveButton().click();
    await expect(panel().getByText('couldn’t confirm the save')).toBeVisible();
    await expect(row('Lost One').getByRole('checkbox')).toBeDisabled();
    await page.unroute('**/api/saved-places/import');
    const once = JSON.stringify(await stored());
    await expect(saveButton()).toHaveText('Try again');
    await saveButton().click();
    await expect(dialog().getByText('Saved: 2 new places.')).toBeVisible();
    expect(JSON.stringify(await stored())).toBe(once);
    const [first, second] = sent.filter(s => s.path.endsWith('/import')).slice(-2);
    expect(second.body).toBe(first.body);
    for (const name of ['Lost One', 'Lost Two']) {
      await elsewhere('DELETE', `/api/saved-places/${(await named(name)).id}`);
    }
  });

  test('a library changed in another window is shown again, with the ticks kept', async () => {
    const text = `${HEADER}Lost One,,${maps('Lost', '4d1')},,\nKeep off,,${maps('Off', '4d3')},,\nTwin,,${maps('Twin', '4d4')},,\n`;
    await choose(csv('Stale.csv', text));
    // A removed place's link is still in Saved, and Ori says only that.
    await expect(row('Lost One').getByText('Its link is in Saved, on no place')).toBeVisible();
    await row('Keep off').getByRole('checkbox').uncheck();
    const twin = crypto.randomUUID();
    await elsewhere('POST', '/api/saved-places', { id: twin, name: 'Twin', area: 'Kobe' });
    const before = JSON.stringify(await stored());
    await saveButton().click();
    await expect(panel().getByText('was changed in another window')).toBeVisible();
    expect(JSON.stringify(await stored())).toBe(before);
    await expect(row('Keep off').getByRole('checkbox')).not.toBeChecked();
    await expect(row('Lost One').getByRole('checkbox')).toBeChecked();
    await shot('08-changed');
    // The offered place is edited while the question is open.
    await row('Twin').getByRole('radio', { name: 'Yes, it is “Twin” · Kobe' }).check();
    await elsewhere('PATCH', `/api/saved-places/${twin}`, {
      name: 'Twin',
      area: 'Kobe',
      note: 'Elsewhere',
      revision: 1
    });
    await saveButton().click();
    await expect(row('Twin').getByText('Your reason: Elsewhere')).toBeVisible();
    await expect(row('Twin').getByRole('radio', { name: 'Leave it out' })).toBeChecked();
    await expect(
      row('Twin').getByRole('group', { name: 'Is “Twin” a place you already have?' })
    ).toBeVisible();
    await row('Twin').getByRole('radio', { name: 'No, it is another place' }).check();
    await saveButton().click();
    await expect(dialog().getByText('Saved: 2 new places.')).toBeVisible();
    expect((await stored()).places.filter(p => p.name === 'Twin')).toHaveLength(2);
    // Each look at the library was an import of its own.
    const ids = sent.filter(s => s.path.endsWith('/import')).slice(-3);
    expect(new Set(ids.map(s => JSON.parse(s.body).id)).size).toBe(3);
    await choose(csv('Stale.csv', text));
    await expect(row('Twin').getByText('Already here')).toBeVisible();
    await press('Cancel');
    for (const place of (await stored()).places.filter(p => /Twin|Lost/.test(p.name))) {
      await elsewhere('DELETE', `/api/saved-places/${place.id}`);
    }
    const { items } = await stored();
    for (const link of items.filter(item => /4d\d$/.test(item.url))) {
      await elsewhere('DELETE', `/api/saved-links/${link.id}`);
    }
  });

  test('a file or an archive that is not right is refused whole', async () => {
    const before = JSON.stringify(await stored());
    const from = sent.length;
    const big = join(folder, 'big.zip');
    writeFileSync(big, lists());
    truncateSync(big, 512 * 1024 * 1024 + 1);
    for (const [bad, text] of [
      [big, 'is bigger than Ori reads'],
      [zip(lists([{ name: '../x.csv', text: 'x' }])), 'a file name that isn’t safe'],
      [zip(lists([{ name: 'a', text: 'x', flags: 0x801 }])), 'locked with a password'],
      [zip(lists(), 'takeout-20261223T010203Z-002.zip'), 'one part of an export'],
      [zip(Buffer.from([0x1f, 0x8b, 8, 0, 0]), 'takeout.tgz'), 'doesn’t read .tgz'],
      [zip(lists().subarray(0, -9)), 'damaged or incomplete'],
      [
        zip(makeZip([{ name: 'Takeout/Maps/Reviews.json', text: '{}' }])),
        'found no Saved list'
      ],
      [zip(makeZip([{ name: 'Takeout/Gespeichert/Orte.csv', text: HEADER }])), 'made in English'],
      [csv('Orte.csv', 'Titel,Notiz,URL\nA,,https://a.example/\n'), 'isn’t a Saved list'],
      [csv('Empty.csv', HEADER), 'it is empty'],
      [csv('Latin.csv', Buffer.from(`${HEADER}Caf\xe9,,U,,\n`, 'latin1')), 'isn’t UTF-8'],
      [csv(`${'n'.repeat(61)}.csv`, COFFEE), 'longer than the 60 characters'],
      [csv('notes.txt', COFFEE), 'Choose the ZIP from Google Takeout']
    ] as const) {
      await choose(bad);
      await expect(panel().getByText(text).last(), text).toBeVisible();
      await expect(panel().getByRole('checkbox')).toHaveCount(0);
      await expect(file()).toBeFocused();
      if (bad === big) await shot('09-too-big');
    }
    // This one is only found out while it inflates, and is refused whole too.
    await choose(
      zip(
        makeZip([
          { name: 'Takeout/Saved/Good.csv', text: COFFEE },
          { name: 'Takeout/Saved/Liar.csv', text: HEADER.repeat(500), size: 100 }
        ])
      )
    );
    await press('Tick all');
    await press('Read the ticked lists');
    await expect(panel().getByText('than it says it is')).toBeVisible();
    await expect(panel().getByRole('checkbox')).toHaveCount(0);
    expect(sent.slice(from)).toEqual([]);

    // A list that cannot be read is named, and the others stand.
    await choose(
      zip(
        makeZip([
          { name: 'Takeout/Saved/Good.csv', text: COFFEE },
          { name: 'Takeout/Saved/Bad.csv', text: 'x,y\n1,2\n' }
        ])
      )
    );
    await press('Tick all');
    await press('Read the ticked lists');
    await expect(panel().getByText('“Bad” can’t be read')).toBeVisible();
    await expect(row('Shared Roasters')).toBeVisible();
    await press('Cancel');
    expect(JSON.stringify(await stored())).toBe(before);
  });

  test('a file that was changed after its lists were shown is not read', async () => {
    const path = join(folder, 'moving.zip');
    writeFileSync(path, lists());
    await choose(path);
    await panel().getByLabel('Coffee', { exact: true }).check();
    writeFileSync(path, makeZip([{ name: 'Takeout/Saved/Else.csv', text: WEEKEND }]));
    await press('Read the ticked lists');
    await expect(panel().getByText('was moved or changed since you chose it')).toBeVisible();
    await press('Cancel');
  });

  test('nothing outside was asked for, and nothing of the file is kept', async () => {
    // The search does find what is kept, so finding nothing means something.
    expect(holding('Quiet Garden')).not.toEqual([]);
    expect(existsSync(join(sandbox!, 'server.log'))).toBe(true);
    await keptNowhere();
    expect(outside).toEqual([]);
    expect(heard.filter(text => text.startsWith('pageerror'))).toEqual([]);
    expect(existsSync(join(sandbox!, 'x.csv'))).toBe(false);
  });
});

test.describe('after restart', () => {
  test.skip(!after, 'MY_PLACES_TAKEOUT_PHASE=after');

  test('everything is as it was', async () => {
    await page.goto('/?view=map');
    await openPlaces();
    await expect(cards()).toHaveCount(3);
    const { items, places } = await stored();
    expect(items.map(i => i.url).sort()).toEqual([REEL, BAKERY, QUOTED, SHARED].sort());
    expect(await named('Blue Door Bakery')).toMatchObject({ note: 'The rye bread', visited: true });
    expect(await named('My roasters')).toMatchObject({ area: 'Ueno', note: 'Changed reason' });
    expect(places.map(p => within(p).sort().join()).sort()).toEqual([
      'Coffee,Weekend',
      'Weekend',
      'Weekend'
    ]);
  });

  test('by keyboard alone, narrow and wide, light and dark', async () => {
    const text = `${HEADER}Blue Door Bakery,,${maps('Blue+Door', '4c1')}!5e0,,\nKey place,"A note, quoted",${maps('Key', '4e1')},,\n${'W'.repeat(120)},,${maps('W'.repeat(200), '4e2')},,\n`;
    for (const theme of ['light', 'dark']) {
      for (const [size, width, height] of [
        ['wide', 1280, 860],
        ['narrow', 320, 640]
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
        const fits = async (step: string) => {
          const overflow = await dialog().evaluate(node =>
            [
              node.querySelector('.modal-content')!,
              ...node.querySelectorAll('.modal-body:not([hidden])'),
              document.documentElement
            ].map(e => e.scrollWidth - e.clientWidth)
          );
          expect(Math.max(...overflow), `${step} ${size} ${theme}`).toBeLessThanOrEqual(1);
          await shot(`10-${step}-${size}-${theme}`);
        };
        await opener().focus();
        await page.keyboard.press('Enter');
        await fits('start');
        await page.keyboard.press('Tab');
        await expect(file()).toBeFocused();
        const chooser = page.waitForEvent('filechooser', { timeout: 5000 });
        await page.keyboard.press('Space');
        await (await chooser).setFiles(zip(lists()));
        await expect(panel().getByRole('heading', { name: '3 lists' })).toBeFocused();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Space');
        await expect(panel().getByRole('checkbox').first()).toBeChecked();
        await fits('lists');
        await press('Cancel');
        await choose(csv('Keys.csv', text));
        await expect(panel().getByRole('heading', { name: 'Check what' })).toBeFocused();
        await expect(row('Blue Door Bakery').getByText('Google’s own number')).toBeVisible();
        await fits('review');
        await row('Blue Door Bakery').scrollIntoViewIfNeeded();
        await fits('question');
        await press('Cancel');
      }
    }
    await page.setViewportSize({ width: 1280, height: 860 });
    await choose(csv('Keys.csv', text));
    await expect(panel().getByRole('heading', { name: 'Check what' })).toBeFocused();
    await page.keyboard.press('Tab'); // Tick all places
    await page.keyboard.press('Tab');
    await expect(panel().getByRole('radio', { name: 'Leave it out' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(panel().getByRole('radio', { name: 'Yes, it is' })).toBeChecked();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    await page.keyboard.press('Tab');
    await expect(saveButton()).toBeFocused();
    await expect(saveButton()).toHaveText('Save 1');
    await page.keyboard.press('Enter');
    await expect(dialog().getByText('Saved: 1 new place.')).toBeVisible();
    await expect(card('Key place')).toHaveCount(1);
  });

  test('what has the focus is never under the Save bar', async () => {
    const text =
      HEADER +
      Array.from({ length: 30 }, (_, i) => `Tab ${i},,${maps(`Tab${i}`, `5f${i}`)},,\n`).join('');
    for (const [width, height] of [
      [1280, 860],
      [320, 640]
    ]) {
      await page.setViewportSize({ width, height });
      await choose(csv('Tabs.csv', text));
      await press('Untick all places');
      await saveButton().click(); // the bar is at its tallest with a message in it
      await expect(panel().getByText('Nothing is ticked or answered.')).toBeVisible();
      await panel().getByRole('button', { name: 'Tick all places' }).focus();
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press('Tab');
        const seen = await page.evaluate(() => {
          const box = document.activeElement!.getBoundingClientRect();
          const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return at === document.activeElement;
        });
        expect(seen, `row ${i} at ${width}`).toBe(true);
      }
      await press('Cancel');
    }
    await page.setViewportSize({ width: 1280, height: 860 });
  });

  test('a list without a name can’t be ticked, and the others can', async () => {
    await choose(zip(lists([{ name: 'Takeout/Saved/ .csv', text: COFFEE }])));
    await expect(panel().getByRole('checkbox')).toHaveCount(4);
    await expect(panel().getByRole('checkbox').last()).toBeDisabled();
    await press('Tick all');
    await press('Read the ticked lists');
    await expect(panel().getByRole('heading', { name: 'Check what comes over' })).toBeFocused();
    await press('Cancel');
  });

  test('thousands of rows stay usable, and a full library refuses all of them', async () => {
    const rows = (from: number, n: number) =>
      HEADER +
      Array.from(
        { length: n },
        (_, i) =>
          `Row ${from + i},,${maps(`Row${from + i}`, (0x10000 + from + i).toString(16))},,\n`
      ).join('');
    await choose(csv('Many.csv', rows(0, 4000)));
    await expect(saveButton()).toHaveText('Save 4,000');
    await expect(panel().getByRole('checkbox')).toHaveCount(50);
    await press(/^Show more/);
    await expect(panel().getByRole('checkbox')).toHaveCount(100);
    await expect(panel().getByRole('checkbox').nth(50)).toBeFocused();
    await press('Untick all places');
    await expect(panel().getByText('Nothing to save · 4,000 left out')).toBeVisible();
    await press('Tick all places');
    await expect(saveButton()).toBeInViewport();
    await shot('11-thousands');
    await saveButton().click();
    await expect(dialog().getByText('Saved: 4,000 new places.')).toBeVisible();
    const before = (await stored()).places.length;
    await choose(csv('More.csv', rows(4000, 2000)));
    await saveButton().click();
    await expect(panel().getByText(/Ori has room for 99\d more/)).toBeVisible();
    await press('Cancel');
    await choose(csv('TooMany.csv', rows(0, 5001)));
    await expect(panel().getByText('more than 5,000 rows')).toBeVisible();
    await press('Cancel');
    expect((await stored()).places).toHaveLength(before);
    expect(outside).toEqual([]);
  });
});
