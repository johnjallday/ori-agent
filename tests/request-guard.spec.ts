import { test, expect, type Page, type Response } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * The server's request guard, seen from a real browser.
 *
 * Ori has no login, so a page on another site must not be able to make the
 * browser call it. Go tests cover the guard's rules; this spec proves the
 * browser really sends what those rules read, and that Ori's own pages still
 * work behind them.
 *
 * Run against a fresh isolated server:
 *   ./scripts/e2e-fresh.sh tests/request-guard.spec.ts
 */

// A harmless route to aim writes at: it renders a few pages in-process and
// changes nothing.
const WRITE_PATH = '/api/diagnostics/ui-smoke-test';
const READ_PATH = '/api/agents';

// The browser resolves this name to loopback, as a DNS-rebinding page's
// hostname would after its DNS answer changes. It still sends the name as Host.
// Launch options are file-level in Playwright; the rule maps this one name only.
const REBOUND_HOST = 'rebound.ori-test.example';
test.use({ launchOptions: { args: [`--host-resolver-rules=MAP ${REBOUND_HOST} 127.0.0.1`] } });

let otherSite: Server;
let otherSiteOrigin = '';

function oriOrigin(baseURL: string | undefined): string {
  return new URL(baseURL || 'http://localhost:8765').origin;
}

// For a navigation the browser keeps the whole response, so the reason is read
// from the guard's header.
function refusalReason(response: Response): string {
  expect(response.status(), response.url()).toBe(403);
  return response.headers()['x-ori-request-refused'] ?? '';
}

type RawResponse = { url: string; status: number; refused: string };

// A cross-site fetch or image is different: the browser will not hand the
// response to the page, strips its headers and body, and for a failed CORS
// read reports no response at all. The network service's own events still
// carry what the server sent, so those are what this reads.
async function watchRawResponses(page: Page): Promise<() => RawResponse[]> {
  const client = await page.context().newCDPSession(page);
  await client.send('Network.enable');
  const urls = new Map<string, string>();
  const raw: { requestId: string; status: number; refused: string }[] = [];
  client.on('Network.requestWillBeSent', event => {
    urls.set(event.requestId, event.request.url);
  });
  client.on('Network.responseReceivedExtraInfo', event => {
    const header = Object.entries(event.headers).find(
      ([name]) => name.toLowerCase() === 'x-ori-request-refused'
    );
    raw.push({ requestId: event.requestId, status: event.statusCode, refused: header?.[1] ?? '' });
  });
  return () =>
    raw.map(entry => ({
      url: urls.get(entry.requestId) ?? '',
      status: entry.status,
      refused: entry.refused
    }));
}

async function expectRefusedCrossOrigin(responses: () => RawResponse[], url: string) {
  await expect
    .poll(() => responses().find(response => response.url === url) ?? null, {
      message: `no response seen for ${url}`
    })
    .toEqual({ url, status: 403, refused: 'cross_origin' });
}

test.beforeAll(async ({ baseURL }) => {
  const ori = oriOrigin(baseURL);
  // The other site: any second web app on this machine, or a page a visited
  // site controls. It is addressed by the loopback name Ori is not using, so
  // the browser treats the two as different sites while both stay on loopback.
  otherSite = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(`<!doctype html><title>Another site</title>
      <a id="api-link" href="${ori}${READ_PATH}">api</a>
      <a id="page-link" href="${ori}/settings">page</a>
      <form id="post-form" method="post" action="${ori}${WRITE_PATH}"><button id="post-button">post</button></form>`);
  });
  await new Promise<void>(resolve => otherSite.listen(0, '127.0.0.1', resolve));
  const port = (otherSite.address() as AddressInfo).port;
  const host = new URL(ori).hostname === 'localhost' ? '127.0.0.1' : 'localhost';
  otherSiteOrigin = `http://${host}:${port}`;
});

test.afterAll(async () => {
  await new Promise(resolve => otherSite.close(resolve));
});

test("Ori's own pages read and write through the guard", async ({ page }) => {
  const refused: string[] = [];
  page.on('response', async response => {
    if (response.status() !== 403) return;
    const text = await response.text().catch(() => '');
    if (text.includes('request_refused')) refused.push(response.url());
  });

  await page.goto('/');
  await page.waitForLoadState('load');

  const write = await page.evaluate(async path => {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    return response.status;
  }, WRITE_PATH);
  expect(write).toBe(200);

  const read = await page.evaluate(async path => (await fetch(path)).status, READ_PATH);
  expect(read).toBe(200);

  expect(refused, 'the guard refused a request from one of Ori’s own pages').toEqual([]);
});

test('a page on another site cannot write to or read the API', async ({ page, baseURL }) => {
  const ori = oriOrigin(baseURL);
  const responses = await watchRawResponses(page);
  await page.goto(otherSiteOrigin);

  // A write the browser sends without asking first: no preflight, no CORS.
  await page.evaluate(
    url => fetch(url, { method: 'POST', mode: 'no-cors', body: '{}' }).catch(() => null),
    ori + WRITE_PATH
  );
  await expectRefusedCrossOrigin(responses, ori + WRITE_PATH);

  // A read. CORS already kept the page from seeing the answer; the guard also
  // keeps the route from running.
  const read = ori + READ_PATH + '?read=1';
  await page.evaluate(url => fetch(url).catch(() => null), read);
  await expectRefusedCrossOrigin(responses, read);

  // An image tag sends no Origin header at all, only Sec-Fetch-Site.
  const embedded = ori + READ_PATH + '?embedded=1';
  await page.evaluate(url => {
    const img = document.createElement('img');
    img.src = url;
    document.body.appendChild(img);
  }, embedded);
  await expectRefusedCrossOrigin(responses, embedded);
});

test('another site can link to a page but not send the browser to the API', async ({
  page,
  baseURL
}) => {
  const ori = oriOrigin(baseURL);

  await page.goto(otherSiteOrigin);
  const [apiNavigation] = await Promise.all([
    page.waitForResponse(
      response => response.url() === ori + READ_PATH && response.request().isNavigationRequest()
    ),
    page.click('#api-link')
  ]);
  expect(refusalReason(apiNavigation)).toBe('cross_origin');

  await page.goto(otherSiteOrigin);
  const [formPost] = await Promise.all([
    page.waitForResponse(
      response => response.url() === ori + WRITE_PATH && response.request().method() === 'POST'
    ),
    page.click('#post-button')
  ]);
  expect(refusalReason(formPost)).toBe('cross_origin');

  await page.goto(otherSiteOrigin);
  const [pageNavigation] = await Promise.all([
    page.waitForResponse(
      response => response.url() === ori + '/settings' && response.request().isNavigationRequest()
    ),
    page.click('#page-link')
  ]);
  expect(pageNavigation.status()).toBe(200);
});

test('a rebound hostname that resolves to this computer is refused', async ({ page, baseURL }) => {
  const port = new URL(oriOrigin(baseURL)).port;
  const response = await page.goto(`http://${REBOUND_HOST}:${port}${READ_PATH}`);
  expect(response, 'the rebound hostname did not reach the server').not.toBeNull();
  expect(refusalReason(response!)).toBe('host');

  const home = await page.goto(`http://${REBOUND_HOST}:${port}/`);
  expect(refusalReason(home!)).toBe('host');
});
