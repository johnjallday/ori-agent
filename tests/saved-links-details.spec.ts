// Fill in details, end to end on a disposable demo server.
//
//   ./scripts/demo-server.sh 8939 "$SANDBOX"
//   DETAILS_SANDBOX="$SANDBOX" PLAYWRIGHT_BASE_URL=http://localhost:8939 \
//     npx playwright test tests/saved-links-details.spec.ts --workers=1
//
// The `before restart` tests need an empty Saved. Restart the server on the
// same sandbox and run again with DETAILS_PHASE=after for the rest.
// DETAILS_EVIDENCE names a folder for screenshots.
//
// The server makes the read, so a browser cannot answer it: here the read's own
// route is answered, and savedlinkshttp/details_test.go covers the real one.
// Set DETAILS_OFFLINE=1 when the server was started with every outside
// connection refused, as in saved-links.spec.ts. Then one press goes all the
// way through and finds nothing to reach.
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

const sandbox = process.env.DETAILS_SANDBOX;
const evidence = process.env.DETAILS_EVIDENCE;
const after = process.env.DETAILS_PHASE === 'after';

const SHORT = 'https://maps.app.goo.gl/AbCdEf123';
const OTHER_SHORT = 'https://maps.app.goo.gl/ZyXwVu987';
const LONG =
  'https://www.google.com/maps/place/Caf%C3%A9+Kitsun%C3%A9/@35.6,139.7,17z/data=!4m2!3m1!1s0x60188b:0x4c1';
const REEL = 'https://www.instagram.com/reel/C8abcDEFghi/';
const STORY = 'https://news.example.org/story';

test.describe.configure({ mode: 'serial' });
test.skip(!sandbox, 'Use a fresh disposable demo; set DETAILS_SANDBOX to its root.');

let context: BrowserContext;
let page: Page;
const outside: string[] = [];
const reads: Array<{ path: string; body: string | null }> = [];
let answer: object | 'wait' | 'real' = {};
let release: () => void = () => {};

const maps = { host: 'www.google.com', title: '', address: LONG, problem: 'no_title' };
const story = { host: 'news.example.org', title: 'A <b>quiet</b> café' };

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
    const { hostname, protocol } = new URL(request.url());
    if (!protocol.startsWith('http') || hostname === 'localhost') return;
    if (/(^|\.)(jsdelivr\.net|fonts\.googleapis\.com|gstatic\.com)$/.test(hostname)) return;
    outside.push(request.url());
  });
  page = await context.newPage();
  await page.route(/\/api\/saved-links\/(?:[^/]+\/)?details$/, async route => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    reads.push({ path: new URL(request.url()).pathname, body: request.postData() });
    if (answer === 'real') return route.continue();
    if (answer === 'wait') {
      await new Promise<void>(done => (release = done));
      await route.fulfill({ json: story }).catch(() => {}); // it may have been left
      return;
    }
    await route.fulfill({ json: answer });
  });
  await installLocalCdn(page);
  await skipOnboarding(page);
});

test.afterAll(async () => {
  await context?.browser()?.close();
});

const dialog = () => page.locator('#savedLinksModal');
const tab = (name: 'save' | 'library' | 'places') =>
  dialog().locator(`[data-pane-button="${name}"]`);
const pane = (name: string) => dialog().locator(`.modal-body[data-pane="${name}"]`);
const save = (text: string) => dialog().locator('.saved-links-row').filter({ hasText: text });
const card = (name: string) =>
  dialog()
    .locator('.my-places-item')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
const adding = () => dialog().locator('[data-add-place]');
const link = () => dialog().locator('#savedLinksUrl');
const name = () => dialog().locator('#savedLinksName');
const fill = (scope: ReturnType<typeof dialog>) =>
  scope.getByRole('button', { name: /^Fill in details/ });
const press = (scope: ReturnType<typeof dialog>, label: string) =>
  scope.getByRole('button', { name: label, exact: true }).click();

async function open(label: 'Save to Ori' | 'Saved') {
  await page
    .locator('.saved-links-control')
    .getByRole('button', { name: label, exact: true })
    .click();
  await expect(dialog().locator(':focus')).toHaveCount(1);
}

async function shot(file: string) {
  if (!evidence) return;
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter(a => a instanceof CSSTransition)
        .map(a => a.finished)
    )
  );
  await page.screenshot({ path: join(evidence, `${file}.png`) });
}

type Stored = {
  items: Array<{ id: string; url: string; title: string; note: string; revision: number }>;
  places: Array<{ id: string; name: string; destination: string; posts: string[] }>;
};
const stored = async () =>
  (await (await page.request.get('/api/saved-links')).json()) as unknown as Stored;
const titleOf = async (url: string) => (await stored()).items.find(i => i.url === url)?.title;

async function elsewhere(method: string, path: string, data?: object) {
  const reply = await page.request.fetch(path, {
    method,
    headers: { Origin: new URL(page.url()).origin, 'Content-Type': 'application/json' },
    data
  });
  expect(reply.ok(), await reply.text()).toBeTruthy();
}

test.describe('before restart', () => {
  test.skip(after, 'DETAILS_PHASE=after');

  test('saving, opening Saved and searching ask for no read', async () => {
    await page.goto('/?view=map');
    for (const url of [SHORT, REEL, STORY]) {
      await open('Save to Ori');
      await link().fill(url);
      await dialog().locator('[data-save]').click();
      await expect(save(url)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog()).toBeHidden();
    }
    await open('Saved');
    await dialog().getByRole('searchbox').first().fill('maps');
    await expect(save(SHORT)).toBeVisible();
    await dialog().getByRole('searchbox').first().fill('');
    await expect(save(SHORT)).toContainText('contacts maps.app.goo.gl once');
    await shot('01-saved');
    expect(reads).toEqual([]);
  });

  test('one press is one read, which is dismissed, then kept', async () => {
    const before = await stored();
    answer = maps;
    await fill(save(SHORT)).dblclick();
    await expect(save(SHORT)).toHaveCount(0); // the form shows the name, not the address
    const row = save('www.google.com calls it');
    await expect(row).toContainText('Café Kitsuné');
    await shot('02-found');
    const { id } = before.items.find(i => i.url === SHORT)!;
    expect(reads).toEqual([{ path: `/api/saved-links/${id}/details`, body: '{"picture":true}' }]);
    await press(row, 'Dismiss');
    await expect(fill(save(SHORT))).toBeFocused();
    expect(await stored()).toEqual(before);

    await page.keyboard.press('Enter');
    await expect(row).toBeVisible();
    // Enter on what was found is not a press on Keep.
    await page.keyboard.press('Enter');
    expect(await stored()).toEqual(before);
    await press(row, 'Keep');
    await expect(save(SHORT).getByRole('heading')).toHaveText('Café Kitsuné');
    expect(await titleOf(SHORT)).toBe('Café Kitsuné');
    expect(reads).toHaveLength(2);
    await fill(save(SHORT)).click();
    await expect(save(SHORT)).toContainText('the name it already has');
  });

  test('a name the link has is replaced only beside the new one, as text', async () => {
    const { id, revision } = (await stored()).items.find(i => i.url === STORY)!;
    await elsewhere('PATCH', `/api/saved-links/${id}`, { title: 'Mine', note: 'n', revision });
    await tab('library').click();
    answer = story;
    await fill(save(STORY)).click();
    const row = save('news.example.org calls it');
    await expect(row).toContainText('A <b>quiet</b> café');
    await expect(row.locator('b')).toHaveCount(0);
    await expect(row).toContainText('Its name now Mine');
    expect(await titleOf(STORY)).toBe('Mine');
    // Edit starts from what was found, and Cancel leaves it.
    await press(row, 'Edit');
    await expect(dialog().getByLabel('Name').last()).toHaveValue('A <b>quiet</b> café');
    await press(pane('library'), 'Cancel');
    expect(await titleOf(STORY)).toBe('Mine');
    // Changed in another window during the read: refused, shown, then pressed again.
    await fill(save(STORY)).click();
    await elsewhere('PATCH', `/api/saved-links/${id}`, {
      title: 'Theirs',
      note: 'n',
      revision: revision + 1
    });
    await press(row, 'Replace the name');
    await expect(row).toContainText('changed in another window');
    await expect(row).toContainText('Its name now Theirs');
    await shot('03-changed-elsewhere');
    expect(await titleOf(STORY)).toBe('Theirs');
    await press(row, 'Replace the name');
    await expect(save(STORY).getByRole('heading')).toHaveText('A <b>quiet</b> café');
    expect((await stored()).items.find(i => i.id === id)).toMatchObject({ note: 'n' });
  });

  test('a read that gives nothing says why and changes nothing', async () => {
    const before = await stored();
    const host = 'www.instagram.com';
    for (const [problem, text] of [
      ['sign_in', `${host} wants you to sign in`],
      ['timeout', `${host} took too long`],
      ['blocked', 'an address Ori won’t contact'],
      ['refused', 'didn’t give Ori the page'],
      ['no_title', 'nothing there says what this is']
    ]) {
      answer = { host, title: '', problem };
      await fill(save(REEL)).click();
      await expect(save(REEL)).toContainText(text);
      await expect(save(REEL)).toContainText('Nothing was changed.');
      await shot(`04-${problem}`);
    }
    // A key held down past the answer is still one press.
    const from = reads.length;
    await fill(save(REEL)).focus();
    await page.keyboard.down('Enter');
    await expect.poll(() => reads.length).toBe(from + 1);
    await expect(fill(save(REEL))).toBeEnabled();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.waitForTimeout(150);
    expect(reads).toHaveLength(from + 1);
    expect(await stored()).toEqual(before);
  });

  test('a row, a pane or the dialog left during the read gets nothing', async () => {
    const before = await stored();
    for (const leave of [
      () => press(save(REEL), 'Edit'),
      () => tab('save').click(),
      () => page.keyboard.press('Escape')
    ]) {
      answer = 'wait';
      const from = reads.length;
      await fill(save(REEL)).click();
      await expect(save(REEL)).toContainText('Asking www.instagram.com…');
      await fill(save(REEL)).click({ force: true }); // still one read
      await leave();
      release();
      await page.waitForTimeout(150);
      await expect(dialog().getByText('calls it')).toHaveCount(0);
      expect(reads).toHaveLength(from + 1);
      if (await dialog().isHidden()) await open('Saved');
      const editing = pane('library').getByRole('button', { name: 'Cancel', exact: true });
      if (await editing.count()) await editing.click();
      await tab('library').click();
      await expect(save(REEL)).not.toContainText('Asking');
    }
    // A search that hides the row: it comes back with nothing going on.
    answer = 'wait';
    const search = pane('library').getByRole('searchbox');
    await fill(save(REEL)).click();
    await search.fill('maps');
    await expect(save(REEL)).toHaveCount(0);
    release();
    await page.waitForTimeout(150);
    await search.fill('');
    await expect(save(REEL)).toBeVisible();
    await expect(save(REEL)).not.toContainText('Asking');
    expect(await stored()).toEqual(before);
  });

  test('a link named in another window during the read is replaced, not kept', async () => {
    const { id, revision } = (await stored()).items.find(i => i.url === REEL)!;
    const rename = (title: string, at: number) =>
      elsewhere('PATCH', `/api/saved-links/${id}`, { title, note: 'theirs', revision: at });
    answer = { host: 'www.instagram.com', title: 'Found' };
    await fill(save(REEL)).click();
    const row = save('www.instagram.com calls it');
    await rename('Theirs', revision);
    await press(row, 'Keep');
    await expect(row).toContainText('Its name now Theirs');
    await expect(row.getByRole('button', { name: 'Keep', exact: true })).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Replace the name' })).toBeEnabled();
    // Edit starts from the link as it is now, and saves at the first press.
    await press(row, 'Edit');
    await expect(pane('library').getByLabel('Note')).toHaveValue('theirs');
    await press(pane('library'), 'Save changes');
    await expect(save(REEL).getByRole('heading')).toHaveText('Found');
    await rename('', revision + 2);
  });

  test('a card: the short link gives the name, and its long form the destination', async () => {
    const { items } = await stored();
    const id = (url: string) => items.find(i => i.url === url)!.id;
    const place = '0b9c1f8e-1f0a-4a53-9d0e-2f6f5f0f7a11';
    await elsewhere('POST', '/api/saved-places', {
      id: place,
      name: 'That café',
      note: 'why',
      destination: { link_id: id(SHORT) },
      post: { link_id: id(REEL) }
    });
    await tab('places').click();
    const that = card('That café');
    await shot('05-card');

    // A post names itself, never the place.
    answer = { host: 'www.instagram.com', title: 'Ana on Instagram: matcha' };
    await fill(that).nth(1).click();
    const reel = dialog().locator('.my-places-item').filter({ hasText: 'calls it' });
    await expect(reel).toContainText('www.instagram.com calls it Ana on Instagram: matcha');
    await press(reel, 'Keep');
    await expect(that).toContainText('Ana on Instagram: matcha');
    expect((await stored()).places[0].name).toBe('That café');

    answer = maps;
    await fill(that).first().click();
    await expect(that).toContainText('www.google.com calls this place Café Kitsuné');
    await expect(that).toContainText('Its name now That café');
    await expect(that).toContainText(LONG);
    await expect(that).toContainText('leaves this place and stays in Saved');
    await shot('06-card-found');
    expect((await stored()).places[0]).toMatchObject({
      name: 'That café',
      destination: id(SHORT)
    });
    await press(that, 'Make it the destination');
    await expect(that).toContainText('Destination saved.');
    await expect(that).not.toContainText('Destination now');
    await shot('07-card-destination-done');
    // The short link has left the card with its button, so focus goes to the name.
    await press(that, 'Dismiss');
    await expect(that.getByRole('heading')).toBeFocused();
    await fill(that).first().click();
    await press(that, 'Replace the name');
    const now = card('Café Kitsuné');
    await expect(now.getByRole('heading')).toBeFocused();
    await expect(now).toContainText(LONG);
    const all = await stored();
    expect(all.places[0].destination).toBe(all.items.find(i => i.url === LONG)!.id);
    expect(all.items.some(i => i.url === SHORT)).toBe(true);
    expect(all.places[0].posts).toEqual([id(REEL)]);
  });

  test('a long form another place has leads to making them one, and a stale card is refused', async () => {
    const other = '0b9c1f8e-1f0a-4a53-9d0e-2f6f5f0f7a12';
    await elsewhere('POST', '/api/saved-places', {
      id: other,
      name: 'Other',
      destination: { url: OTHER_SHORT }
    });
    await tab('library').click();
    await tab('places').click();
    answer = maps;
    await fill(card('Other')).first().click();
    await press(card('Other'), 'Make it the destination');
    await expect(dialog().getByText('Make them one place?')).toBeVisible();
    await shot('08-taken');
    await press(pane('places'), 'Cancel');
    expect((await stored()).places).toHaveLength(2);

    answer = { ...maps, address: LONG.replace('Caf%C3%A9+Kitsun%C3%A9', 'Third') };
    await fill(card('Other')).first().click();
    await expect(card('Other')).toContainText('calls this place Third');
    await elsewhere('PUT', `/api/saved-places/${other}/destination`, {
      url: 'https://example.com/elsewhere',
      expected: (await stored()).places.find(p => p.id === other)!.destination
    });
    await press(card('Other'), 'Make it the destination');
    await expect(card('Other')).toContainText('nothing was saved');
    await expect(card('Other')).toContainText('Destination now https://example.com/elsewhere');
    await press(card('Other'), 'Dismiss');
    await elsewhere('DELETE', `/api/saved-places/${other}`);
  });

  test('while saving: a typed name stays, and an empty one is filled', async () => {
    const before = await stored();
    await tab('save').click();
    const from = reads.length;
    await fill(pane('save')).click();
    await expect(pane('save')).toContainText('Paste a link first.');
    await link().fill('javascript:alert(1)');
    await fill(pane('save')).click();
    await expect(pane('save')).toContainText('can’t keep this link');
    expect(reads).toHaveLength(from);

    await link().fill(OTHER_SHORT);
    await expect(pane('save')).toContainText('Contacts maps.app.goo.gl once');
    await name().fill('My own name');
    answer = maps;
    await fill(pane('save')).click();
    await expect(pane('save')).toContainText('The name you typed stays.');
    await expect(name()).toHaveValue('My own name');
    await shot('09-draft-typed');
    expect(reads.at(-1)).toEqual({
      path: '/api/saved-links/details',
      body: JSON.stringify({ url: OTHER_SHORT })
    });
    await name().fill('');
    await fill(pane('save')).click();
    await expect(name()).toHaveValue('Café Kitsuné');
    await expect(pane('save')).toContainText('From www.google.com.');
    await expect(link()).toHaveValue(OTHER_SHORT);
    await shot('10-draft-filled');
    // It belongs to the link that was read.
    await link().fill(STORY);
    await expect(name()).toHaveValue('');
    answer = 'wait';
    await fill(pane('save')).click();
    await link().fill(`${STORY}?2`);
    release();
    await page.waitForTimeout(150);
    await expect(name()).toHaveValue('');
    // A page's title names a link, and never a place.
    answer = story;
    await fill(pane('save')).click();
    await expect(name()).toHaveValue(story.title);
    await dialog().getByLabel('This is a place').check();
    await expect(name()).toHaveValue('');
    await fill(pane('save')).click();
    await expect(pane('save')).toContainText('Nothing here names a place');
    await expect(name()).toHaveValue('');
    await dialog().getByLabel('This is a place').uncheck();
    expect(await stored()).toEqual(before);

    // Save keeps what the field says, during a read or after one.
    await fill(pane('save')).click();
    await expect(name()).toHaveValue(story.title);
    answer = 'wait';
    await fill(pane('save')).click();
    await dialog().locator('[data-save]').click();
    release();
    await expect(save(`${STORY}?2`).getByRole('heading')).toHaveText(story.title);
    await expect(dialog().getByText('Ori didn’t open')).toHaveCount(0);
    await tab('save').click();
    await expect(name()).toHaveValue('');
    await expect(pane('save')).not.toContainText('From news');
  });

  test('a new place: the short link names it and stays its link', async () => {
    await tab('places').click();
    await press(dialog(), 'Add a place');
    answer = maps;
    await adding().getByLabel('Google Maps link').fill(OTHER_SHORT);
    await fill(adding()).click();
    await expect(adding().getByLabel('Place name')).toHaveValue('Café Kitsuné');
    await expect(adding()).toContainText('Has the same name');
    await shot('11-place-form');
    await adding().getByLabel('Place name').fill('Second');
    await press(adding(), 'Save place');
    await expect(card('Second')).toContainText(OTHER_SHORT);
    expect(outside).toEqual([]);
  });

  test('narrow, dark and keyboard', async () => {
    answer = maps;
    for (const theme of ['light', 'dark']) {
      for (const [size, width, height] of [
        ['wide', 1280, 860],
        ['narrow', 320, 640]
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
        for (const [which, start] of [
          ['save', async () => link().fill(SHORT)],
          ['library', async () => fill(save(REEL)).focus()],
          ['places', async () => fill(card('Second')).focus()]
        ] as const) {
          await tab(which).press('Enter');
          await start();
          if (which === 'save') await fill(pane('save')).focus();
          await page.keyboard.press('Enter');
          await expect(pane(which)).toContainText('www.google.com');
          const overflow = await dialog().evaluate(node =>
            [...node.querySelectorAll('.modal-body:not([hidden])'), document.documentElement].map(
              e => e.scrollWidth - e.clientWidth
            )
          );
          expect(Math.max(...overflow), `${which} ${size} ${theme}`).toBeLessThanOrEqual(1);
          await shot(`12-${which}-${size}-${theme}`);
          if (which === 'save') await link().fill('');
          else {
            await pane(which).getByRole('button', { name: 'Dismiss' }).press('Enter');
            await expect(dialog().locator(':focus')).toHaveText('Fill in details');
          }
        }
      }
    }
    await page.setViewportSize({ width: 1280, height: 860 });
  });

  test('with no network a real press reaches nothing and changes nothing', async () => {
    test.skip(!process.env.DETAILS_OFFLINE, 'The server may reach the network.');
    const before = await stored();
    answer = 'real';
    await tab('library').click();
    await fill(save(REEL)).click();
    await expect(save(REEL)).toContainText('Ori couldn’t reach www.instagram.com.', {
      timeout: 15000
    });
    await shot('13-offline');
    expect(await stored()).toEqual(before);
  });
});

test.describe('after restart', () => {
  test.skip(!after, 'DETAILS_PHASE=after');

  test('what was kept is back, and opening Saved reads nothing', async () => {
    await page.goto('/?view=map');
    await open('Saved');
    await expect(save(SHORT).getByRole('heading')).toHaveText('Café Kitsuné');
    await tab('places').click();
    await expect(card('Café Kitsuné')).toContainText(LONG);
    expect(reads).toEqual([]);
    expect(outside).toEqual([]);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
      /Kitsun|goo\.gl/
    );
  });
});
