import { expect, test, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';

// Change only an e2e-fresh sandbox's provider URLs. The real adapter, Home API,
// browser Geolocation API and local preference remain in the path under test.
const sandbox = process.env.HEADING_OUT_SANDBOX;
const evidence = 'tasks/evidence-heading-out';
test.skip(
  !sandbox,
  'run scripts/e2e-fresh.sh --sandbox-env HEADING_OUT_SANDBOX tests/heading-out.spec.ts'
);
test.describe.configure({ mode: 'serial' });
let provider: Server;
let weather: 'wet' | 'dry' | 'offline' = 'wet';
let queries: URL[] = [];

test.beforeAll(async ({ request }) => {
  const root = await (await request.get('/api/settings/workspace-root')).json();
  expect(root.default_workspace_root).toBe(join(sandbox!, 'Ori Workspaces'));
  expect((await (await request.get('/api/personal-hq/status')).json()).status.valid).toBe(false);
  expect((await request.post('/api/onboarding/skip')).ok()).toBe(true);
  provider = createServer((req, res) => {
    const q = new URL(req.url!, 'http://localhost');
    queries.push(q);
    res.setHeader('Content-Type', 'application/json');
    if (q.pathname === '/search') {
      res.end(
        JSON.stringify({
          results:
            q.searchParams.get('name') === 'York'
              ? [
                  {
                    name: 'York',
                    admin1: 'England',
                    country: 'United Kingdom',
                    latitude: 53.96,
                    longitude: -1.08
                  }
                ]
              : []
        })
      );
      return;
    }
    if (weather === 'offline') {
      res.writeHead(503).end();
      return;
    }
    const t = Math.floor(Date.now() / 900000) * 900;
    res.end(
      JSON.stringify({
        current: { time: t, interval: 900, rain: 0, showers: 0 },
        minutely_15: {
          time: Array.from({ length: 6 }, (_, i) => t + i * 900),
          rain: [0, 0, weather === 'wet' ? 0.8 : 0, 0, 0, 0],
          showers: [0, 0, 0, 0, 0, 0]
        }
      })
    );
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  expect(
    (
      await request.post('/api/settings/utility', {
        data: { weather_geocoding_url: base + '/search', weather_forecast_url: base + '/forecast' }
      })
    ).ok()
  ).toBe(true);
});

test.afterAll(async () => {
  if (provider) await new Promise<void>(resolve => provider.close(() => resolve()));
});

test.beforeEach(async ({ page }) => {
  queries = [];
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Count location requests without substituting the position or permission.
  await page.addInitScript(() => {
    const get = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
    navigator.geolocation.getCurrentPosition = (...args) => {
      sessionStorage.setItem('geoCalls', String(Number(sessionStorage.getItem('geoCalls')) + 1));
      return get(...args);
    };
  });
});

const panel = (p: Page) => p.getByRole('region', { name: 'Heading out', exact: true });
const button = (p: Page, name: string) => panel(p).getByRole('button', { name, exact: true });
const status = (p: Page) => panel(p).getByRole('status');
const geoCalls = (p: Page) => p.evaluate(() => Number(sessionStorage.getItem('geoCalls')));
async function capture(p: Page, name: string) {
  await panel(p).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await p.screenshot({ path: `${evidence}/${name}.png` });
}

test('next-hour rain, moved device, no work on reload, and recoverable forecast outage', async ({
  page,
  context
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await context.setGeolocation({ latitude: 51.509112, longitude: -0.126789 });
  await page.goto('/?view=map');
  await expect(page.locator('#cockpitCaptureBtn + #homeHeadingOut')).toBeVisible();
  await expect(button(page, 'Heading out')).toHaveText('');
  await expect(button(page, 'Heading out').locator('img')).toHaveAttribute(
    'src',
    '/icons/heading-out.svg'
  );
  await button(page, 'Heading out').click();
  await button(page, 'Check the forecast').click();
  await expect(panel(page)).toContainText('weather provider');
  expect(await geoCalls(page)).toBe(0);
  expect(queries).toHaveLength(0);
  await context.grantPermissions(['geolocation'], { origin: new URL(page.url()).origin });
  await button(page, 'Use current location').click();
  await expect(status(page)).toHaveText('Take an umbrella');
  await expect(panel(page)).toContainText('51.51°N, 0.13°W');
  expect(queries).toHaveLength(1);
  expect(queries[0].searchParams.get('latitude')).toBe('51.51');
  expect(queries[0].searchParams.get('longitude')).toBe('-0.13');
  expect(queries[0].searchParams.get('minutely_15')).toBe('rain,showers');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('ori.heading-out')!))).toEqual({
    mode: 'device'
  });
  await capture(page, 'desktop-next-hour-rain');
  await page.reload();
  await expect(button(page, 'Heading out')).toBeVisible();
  await expect(status(page)).toBeHidden();
  expect(await geoCalls(page)).toBe(1);
  expect(queries).toHaveLength(1);
  weather = 'dry';
  await context.setGeolocation({ latitude: 35.678912, longitude: 139.691234 });
  await button(page, 'Heading out').click();
  expect(await geoCalls(page)).toBe(1);
  await button(page, 'Check the forecast').click();
  await expect(status(page)).toHaveText('Rain looks unlikely');
  await expect(panel(page)).toContainText('35.68°N, 139.69°E');
  await capture(page, 'desktop-moved-dry');
  weather = 'offline';
  await button(page, 'Check the forecast').click();
  await expect(status(page)).toHaveText('Couldn’t check the forecast');
  await capture(page, 'desktop-unavailable');
  weather = 'wet';
  await button(page, 'Retry').click();
  await expect(status(page)).toHaveText('Take an umbrella');
  expect(await geoCalls(page)).toBe(4);
});

test('denied on a fresh phone-width setup, correct a town and check it again with one tap', async ({
  page,
  context
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  await page.goto('/?view=tree');
  const cdp = await context.newCDPSession(page);
  await cdp.send('Browser.setPermission', {
    permission: { name: 'geolocation' },
    setting: 'denied',
    origin: new URL(page.url()).origin,
    browserContextId: (await cdp.send('Target.getTargetInfo')).targetInfo.browserContextId
  });
  await button(page, 'Heading out').click();
  await button(page, 'Check the forecast').click();
  await button(page, 'Use current location').click();
  await expect(status(page)).toContainText('permission wasn’t granted');
  expect(queries).toHaveLength(0);
  await capture(page, 'phone-denied');
  const town = panel(page).getByRole('textbox', { name: 'Town or city' });
  await town.fill('Yzzz');
  await button(page, 'Find town').click();
  await expect(status(page)).toContainText('No matching town');
  await town.fill('York');
  await town.press('Enter');
  await expect(panel(page)).toContainText('York, England, United Kingdom');
  await button(page, 'Use this town').click();
  await expect(status(page)).toHaveText('Take an umbrella');
  await page.reload();
  await expect(button(page, 'Heading out')).toBeVisible();
  expect(queries.map(q => q.pathname)).toEqual(['/search', '/search', '/forecast']);
  weather = 'dry';
  await button(page, 'Heading out').click();
  expect(queries).toHaveLength(3);
  await button(page, 'Check the forecast').click();
  await expect(status(page)).toHaveText('Rain looks unlikely');
  await expect(panel(page)).toContainText('York, England, United Kingdom');
  expect(queries.map(q => q.pathname)).toEqual(['/search', '/search', '/forecast', '/forecast']);
  expect(await geoCalls(page)).toBe(1);
  await capture(page, 'phone-town-one-tap');
  const box = (await panel(page).locator('[data-panel]').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await button(page, 'Close departure check').click();
  await expect(status(page)).toBeHidden();
  await expect(button(page, 'Heading out')).toBeFocused();
});
