// Save to Ori and Saved, end to end on a disposable demo server.
//
//   ./scripts/demo-server.sh 8937 "$SANDBOX"
//   SAVED_LINKS_SANDBOX="$SANDBOX" PLAYWRIGHT_BASE_URL=http://localhost:8937 \
//     npx playwright test tests/saved-links.spec.ts --workers=1
//
// The `before restart` tests need an empty Saved. Restart the server on the
// same sandbox and run again with SAVED_LINKS_PHASE=after for the rest.
// SAVED_LINKS_EVIDENCE names a folder for screenshots.
//
// The browser resolves no name except localhost and the one controlled site,
// which is served here. That says nothing about the Ori server, a separate
// process. On a Mac, start it with every outside connection refused:
//
//   sandbox-exec -p '(version 1)(allow default)(deny network-outbound
//     (remote ip))(allow network-outbound (remote ip "localhost:*"))' \
//     ./scripts/demo-server.sh 8937 "$SANDBOX"
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { goToDestination } from './helpers/home-destination';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

const sandbox = process.env.SAVED_LINKS_SANDBOX;
const evidence = process.env.SAVED_LINKS_EVIDENCE;
const after = process.env.SAVED_LINKS_PHASE === 'after';

const REEL = 'https://www.instagram.com/reel/C8abcDEFghi/?igsh=MzRlODBiNWFlZA==';
const ARTICLE = 'http://news.controlled.example/story%20one?id=7&lang=caf%C3%A9#part-2';

test.describe.configure({ mode: 'serial' });
test.skip(!sandbox, 'Use a fresh disposable demo; set SAVED_LINKS_SANDBOX to its root.');

let site: Server;
let context: BrowserContext;
let page: Page;
const visits: IncomingMessage[] = [];
const outside: string[] = [];

test.beforeAll(async ({ baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  site = createServer((request, response) => {
    visits.push(request);
    response.setHeader('Content-Type', 'text/html');
    response.end('<h1>Controlled article</h1>');
  });
  await new Promise<void>(done => site.listen(0, '127.0.0.1', done));
  const { port } = site.address() as AddressInfo;
  const browser = await chromium.launch({
    args: [
      `--host-resolver-rules=MAP news.controlled.example:80 127.0.0.1:${port}, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1`
    ]
  });
  context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 860 } });
  context.on('request', request => {
    const { hostname, protocol } = new URL(request.url());
    // The page templates' own CDN files are answered from node_modules.
    if (!protocol.startsWith('http') || hostname === 'localhost') return;
    if (/(^|\.)(jsdelivr\.net|googleapis\.com|gstatic\.com)$/.test(hostname)) return;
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
const row = (title: string) => dialog().locator('.saved-links-item').filter({ hasText: title });
const rows = () => dialog().locator('.saved-links-item');
const status = () => dialog().locator('#savedLinksStatus');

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

async function home() {
  await page.goto('/?view=map');
  await expect(control('Saved')).toBeVisible();
}

async function open(name: 'Save to Ori' | 'Saved') {
  await control(name).click();
  // It takes focus once it has finished fading in.
  await expect(dialog().locator(':focus')).toHaveCount(1);
}

async function stored() {
  const reply = await page.request.get('/api/saved-links');
  expect(reply.ok(), await reply.text()).toBeTruthy();
  return (await reply.json()).items as Array<{
    title: string;
    url: string;
    note: string;
    collections: Array<{ name: string }>;
  }>;
}

async function fill(values: { url?: string; name?: string; note?: string; collection?: string }) {
  if (values.url !== undefined) await dialog().getByLabel('Link', { exact: true }).fill(values.url);
  if (values.name !== undefined) await dialog().locator('#savedLinksName').fill(values.name);
  if (values.note !== undefined) await dialog().locator('#savedLinksNote').fill(values.note);
  if (values.collection !== undefined) {
    await dialog().locator('#savedLinksCollection').fill(values.collection);
  }
}

const save = () => dialog().locator('[data-save]');

test.describe('before restart', () => {
  test.skip(after, 'SAVED_LINKS_PHASE=after');

  test('Saved starts empty and Cancel writes nothing', async () => {
    await home();
    await shot('01-home-wide');
    await open('Saved');
    await expect(dialog().getByText('Nothing saved yet')).toBeVisible();
    await shot('02-empty');
    await dialog().getByRole('button', { name: 'Save a link' }).last().click();
    await fill({ url: 'https://example.com/never', name: 'Never' });
    await expect(dialog().getByText('This link goes to example.com')).toBeVisible();
    await dialog().getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog()).toBeHidden();
    await expect(control('Saved')).toBeFocused();
    await open('Save to Ori');
    await expect(dialog().getByLabel('Link', { exact: true })).toHaveValue('');
    expect(await stored()).toHaveLength(0);
  });

  test('unsafe links are refused and errors keep the draft', async () => {
    await expect(dialog().getByLabel('Link', { exact: true })).toBeFocused();
    for (const url of [
      'javascript:alert(1)',
      'https://user:pw@example.com/',
      'https://example.com/#access_token=abc',
      'http://127.0.0.1/'
    ]) {
      await fill({ url, note: 'keep me' });
      await save().click();
      await expect(status()).toContainText('Nothing was saved');
      await expect(dialog().locator('#savedLinksNote')).toHaveValue('keep me');
      await expect(dialog().getByLabel('Link', { exact: true })).toHaveValue(url);
    }
    await shot('03-refused');
    // A long link is refused whole, never cut to fit and saved as another one.
    const long = `https://example.com/?q=${'a'.repeat(8000)}`;
    await fill({ url: long });
    await save().click();
    await expect(status()).toContainText('This link is too long');
    await expect(dialog().getByLabel('Link', { exact: true })).toHaveValue(long);
    await page.route('**/api/saved-links', route =>
      route.request().method() === 'POST' ? route.abort() : route.continue()
    );
    await fill({ url: REEL });
    await save().click();
    await expect(status()).toContainText('couldn’t confirm');
    await expect(dialog().getByLabel('Link', { exact: true })).toHaveValue(REEL);
    await page.unroute('**/api/saved-links');
    // Escape puts the draft aside; it does not discard it.
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await open('Save to Ori');
    await expect(dialog().locator('#savedLinksNote')).toHaveValue('keep me');
    expect(await stored()).toHaveLength(0);
  });

  test('a double press saves once, as literal text', async () => {
    await fill({
      url: REEL,
      name: '<img src=x onerror=alert(1)>',
      note: 'Try the café',
      collection: 'Tokyo'
    });
    await save().dblclick();
    const reel = row('onerror');
    await expect(reel).toBeVisible();
    await expect(reel.locator('img')).toHaveCount(0);
    await expect(reel.locator('strong')).toHaveText('www.instagram.com');
    await expect(dialog().getByText('Saved. Saving didn’t open or read the page.')).toBeVisible();
    await dialog().getByRole('button', { name: 'Save a link' }).first().click();
    await fill({ url: ARTICLE });
    await page.keyboard.press('Enter');
    await expect(rows()).toHaveCount(2);
    await shot('04-library');
    expect(await stored()).toHaveLength(2);
  });

  test('a repeat offers the existing save and one explicit extra collection', async () => {
    await dialog().getByRole('button', { name: 'Save a link' }).first().click();
    await fill({ url: REEL, name: 'Other name', collection: 'Coffee' });
    await save().click();
    await expect(status()).toContainText('already in Saved');
    expect((await stored()).find(i => i.url === REEL)!.collections.map(c => c.name)).toEqual([
      'Tokyo'
    ]);
    await shot('05-already-saved');
    await dialog().getByRole('button', { name: 'Add to “Coffee”' }).click();
    await expect(row('onerror').getByText('Coffee')).toBeVisible();

    await row('onerror').getByRole('button', { name: 'Edit' }).click();
    await row('onerror').getByLabel('Name').fill('River café reel');
    await row('onerror').getByLabel('Note').fill('Order the anmitsu');
    await shot('06-edit');
    await row('onerror').getByRole('button', { name: 'Save changes' }).click();
    await expect(row('River café reel').getByRole('button', { name: 'Edit' })).toBeFocused();

    // Replaying the original save changes nothing.
    await dialog().getByRole('button', { name: 'Save a link' }).first().click();
    await fill({
      url: REEL,
      name: '<img src=x onerror=alert(1)>',
      note: 'Try the café',
      collection: 'Tokyo'
    });
    await save().click();
    await expect(status()).toContainText('already in Saved');
    await expect(dialog().locator('[data-existing-add]')).toBeHidden();
    await dialog().getByRole('button', { name: 'Show in Saved' }).click();
    const items = await stored();
    expect(items).toHaveLength(2);
    expect(items.find(i => i.url === REEL)).toMatchObject({
      title: 'River café reel',
      note: 'Order the anmitsu'
    });
  });

  test('an edit made elsewhere is not overwritten silently', async () => {
    const reel = row('River café reel');
    await reel.getByRole('button', { name: 'Edit' }).click();
    const [{ id, title, revision }] = (await stored()).filter(i => i.url === REEL) as any[];
    const other = await page.request.patch(`/api/saved-links/${id}`, {
      headers: { Origin: new URL(page.url()).origin },
      data: { title, note: 'Changed elsewhere, anmitsu', revision }
    });
    expect(other.ok(), await other.text()).toBeTruthy();
    await reel.getByLabel('Note').fill('My version');
    await reel.getByRole('button', { name: 'Save changes' }).click();
    await expect(reel.getByText('changed in another window')).toBeVisible();
    await expect(reel.getByLabel('Note')).toHaveValue('My version');
    await reel.getByRole('button', { name: 'Cancel' }).click();
    await expect(reel.getByText('Changed elsewhere, anmitsu')).toBeVisible();
    expect(outside).toEqual([]);
    expect(visits).toHaveLength(0);
  });
});

test.describe('after restart', () => {
  test.skip(!after, 'SAVED_LINKS_PHASE=after');

  test('both saves are back, and search separates no match from no saves', async () => {
    await home();
    await open('Saved');
    await expect(rows()).toHaveCount(2);
    await dialog().getByRole('searchbox').fill('ANMITSU');
    await expect(rows()).toHaveCount(1);
    await expect(rows().locator('.saved-links-chips li > span')).toHaveText(['Coffee', 'Tokyo']);
    await dialog().getByRole('searchbox').fill('nothing like this');
    await expect(dialog().getByText('No saves match', { exact: true })).toBeVisible();
    await expect(dialog().getByText('Nothing saved yet')).toBeHidden();
    await shot('07-no-match');
    await dialog().getByRole('button', { name: 'Clear search' }).click();
    await dialog().getByRole('combobox', { name: 'Collection' }).selectOption({ label: 'Coffee' });
    await expect(rows()).toHaveCount(1);
    await dialog().getByRole('combobox', { name: 'Collection' }).selectOption('');
    await expect(rows()).toHaveCount(2);
  });

  test('only Open contacts the site, with the original address', async () => {
    expect(outside).toEqual([]);
    expect(visits).toHaveLength(0);
    const popup = context.waitForEvent('page');
    await row('news.controlled.example').getByRole('link', { name: 'Open' }).click();
    const tab = await popup;
    await expect(tab.getByRole('heading', { name: 'Controlled article' })).toBeVisible();
    expect(tab.url()).toBe(ARTICLE);
    const pages = visits.filter(v => v.url !== '/favicon.ico');
    expect(pages.map(v => `${v.headers.host}${v.url}`)).toEqual([
      ARTICLE.replace('http://', '').replace(/#.*/, '')
    ]);
    expect(pages[0].headers.referer).toBeUndefined();
    expect(await tab.evaluate(() => window.opener)).toBeNull();
    await tab.close();
    // A page left in the background stops drawing, and so never looks settled.
    await page.bringToFront();
    expect(outside.every(url => new URL(url).hostname === 'news.controlled.example')).toBe(true);
  });

  test('narrow, dark, touch and keyboard', async () => {
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    for (const theme of ['light', 'dark']) {
      for (const [name, width, height] of [
        ['wide', 1280, 860],
        ['narrow', 375, 740]
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
        await control('Saved').scrollIntoViewIfNeeded();
        await shot(`08-home-${name}-${theme}`);
        await control('Saved').focus();
        await page.keyboard.press('Enter');
        await expect(dialog().locator(':focus')).toHaveCount(1);
        await expect(rows()).toHaveCount(2);
        const overflow = await dialog().evaluate(node =>
          [node.querySelector('.modal-content')!, document.documentElement].map(
            e => e.scrollWidth - e.clientWidth
          )
        );
        expect(Math.max(...overflow), `${name} ${theme}`).toBeLessThanOrEqual(1);
        await shot(`09-saved-${name}-${theme}`);
        await dialog().getByRole('button', { name: 'Save a link' }).first().press('Enter');
        await shot(`10-save-${name}-${theme}`);
        await page.keyboard.press('Escape');
        await expect(dialog()).toBeHidden();
        await expect(control('Saved')).toBeFocused();
      }
    }
    await page.setViewportSize({ width: 1280, height: 860 });
    // Focus stays inside the dialog.
    await open('Saved');
    await expect(rows()).toHaveCount(2);
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      // Wrapping round passes through the page body, never a control behind.
      expect(
        await dialog().evaluate(
          node => node.contains(document.activeElement) || document.activeElement === document.body
        )
      ).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    // An Escape pressed while the dialog is still fading in is not lost.
    await control('Saved').press('Enter');
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await expect(control('Saved')).toBeFocused();
    await open('Saved');
  });

  test('removing the article leaves the Reel', async () => {
    const article = row('news.controlled.example');
    await article.getByRole('button', { name: 'Remove' }).click();
    await article.getByRole('button', { name: 'Cancel' }).click();
    await expect(rows()).toHaveCount(2);
    await article.getByRole('button', { name: 'Remove' }).click();
    await article.getByRole('button', { name: 'Remove' }).click();
    await expect(rows()).toHaveCount(1);
    await page.reload();
    await open('Saved');
    await expect(rows()).toHaveCount(1);
    await expect(row('River café reel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
  });

  test('Map, Files, My Notes and Quick note are as they were', async () => {
    await goToDestination(page, 'files');
    await expect(control('Save to Ori')).toBeVisible();
    await goToDestination(page, 'map');
    await expect(
      page.locator('.atlas-toolbar').getByRole('link', { name: 'My Notes' })
    ).toHaveAttribute('href', '/my-notes');
    await page.locator('#cockpitCaptureBtn').click();
    await expect(page.locator('#cockpitCaptureModal')).toHaveClass(/show/);
    await expect(page.locator('#cockpitCaptureSetup')).toBeVisible();
    await shot('11-quick-note');
    await page.keyboard.press('Escape');
    await expect(page.locator('#cockpitCaptureModal')).toBeHidden();
    expect(await stored()).toHaveLength(1);
  });

  // Last: it fills Saved past the first page of 50.
  test('a long Saved still shows the oldest item and keeps a draft', async ({ baseURL }) => {
    const headers = { Origin: new URL(baseURL!).origin };
    for (let i = 0; i < 55; i++) {
      const reply = await page.request.post('/api/saved-links', {
        headers,
        data: { url: `https://example.com/${i}`, title: `Filler ${i}` }
      });
      expect(reply.ok()).toBeTruthy();
    }
    // The Reel is now the oldest. Point it out before Saved was ever loaded.
    await home();
    await open('Save to Ori');
    await expect(dialog().locator('#savedLinksCollections option')).toHaveCount(2);
    await fill({ url: REEL });
    await save().click();
    await dialog().getByRole('button', { name: 'Show in Saved' }).click();
    const reel = row('River café reel');
    await expect(reel.getByRole('heading')).toBeFocused();
    await expect(rows()).toHaveCount(56);

    // A search that matches a full page of newer items leaves the draft in view.
    await reel.getByRole('button', { name: 'Edit' }).click();
    await reel.getByLabel('Note').fill('My unsaved words');
    await dialog().getByRole('searchbox').fill('example.com');
    await expect(rows()).toHaveCount(51);
    await expect(dialog().getByLabel('Note').last()).toHaveValue('My unsaved words');
    // So does removing the item in another window.
    const { id } = (await stored()).find(i => i.url === REEL)! as unknown as { id: string };
    const gone = await page.request.delete(`/api/saved-links/${id}`, {
      headers: { ...headers, 'Content-Type': 'application/json' }
    });
    expect(gone.ok(), await gone.text()).toBeTruthy();
    await dialog().getByRole('button', { name: 'Save a link' }).first().click();
    await dialog().locator('[data-pane-button="library"]').click();
    const draft = rows().filter({ has: page.locator('textarea') });
    await expect(draft.getByLabel('Note')).toHaveValue('My unsaved words');
    await draft.getByRole('button', { name: 'Save changes' }).click();
    await expect(draft).toContainText('no longer in Saved');
    await draft.getByRole('button', { name: 'Cancel' }).click();
    await expect(draft).toHaveCount(0);
  });
});
