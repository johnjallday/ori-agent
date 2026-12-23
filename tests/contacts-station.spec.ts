import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// ./scripts/demo-beeper.sh 18374
// ORI_DISABLE_NATIVE_SECRET_STORE=1 ORI_VAULT_PASSPHRASE=made-up \
//   ORI_BEEPER_STANDIN_PORT=18374 ./scripts/e2e-fresh.sh tests/contacts-station.spec.ts
//
// The spec starts and stops the stand-in Beeper itself. The server never talks
// to the real one: see internal/beeper/target.go.
const port = process.env.ORI_BEEPER_STANDIN_PORT || '';
const program = join(tmpdir(), 'ori-fake-beeper', 'fake-beeper');
const evidence = 'tasks/evidence-contacts-beeper-connect';
test.skip(!port || !existsSync(program), 'requires the stand-in Beeper and a disposable server');

let beeper: ChildProcess | null = null;
async function startBeeper() {
  beeper = spawn(program, ['-port', port], { stdio: 'ignore' });
  await expect
    .poll(() =>
      fetch(`http://127.0.0.1:${port}/v1/info`).then(
        r => r.ok,
        () => false
      )
    )
    .toBe(true);
}
async function stopBeeper() {
  const running = beeper;
  beeper = null;
  if (!running) return;
  const gone = new Promise(resolve => running.once('exit', resolve));
  running.kill();
  await gone;
}
test.afterEach(stopBeeper);
// The second test looks at the HQ that the first one made.
test.describe.configure({ mode: 'serial' });

test('a Contacts station connects to Beeper', async ({ request, page }) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  mkdirSync(evidence, { recursive: true });
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  const path = await freshGuidedHQ(request);
  await page.goto(path + '?mode=map');
  await page.getByRole('button', { name: 'Close Quests' }).click();

  const grounds = page.getByRole('region', { name: 'HQ grounds' });
  const contacts = grounds.locator('[data-cmd-hq-station="contacts"]');
  await expect(contacts).toHaveCount(0);
  await page.getByRole('button', { name: 'Add a station' }).click();
  const catalog = page.getByRole('dialog', { name: 'Add a station' });
  await expect(catalog).toContainText('Keep in touch with the people you talk to.');
  await catalog.getByRole('radio', { name: 'Contacts' }).check();
  await page.screenshot({ path: `${evidence}/01-add-a-station.png` });
  await catalog.getByRole('button', { name: 'Build station' }).click();
  await expect(contacts).toContainText('Beeper isn’t open.');
  await page.screenshot({ path: `${evidence}/02-beeper-not-open.png` });

  await contacts.click();
  const panel = page.getByRole('dialog', { name: 'Contacts' });
  await expect(panel).toContainText('Beeper isn’t open.');
  await panel.getByRole('button', { name: 'Open Beeper' }).click();
  await page.screenshot({ path: `${evidence}/03-panel-not-open.png` });
  await startBeeper();
  await expect(panel).toContainText('Ori asks to read only');
  await page.keyboard.press('Escape');
  await expect(contacts).toContainText('Connect Beeper');
  await expect(contacts).toBeFocused();
  await page.screenshot({ path: `${evidence}/04-connect.png` });

  // Deny, then Approve, on Beeper's own page.
  const answer = async (press: 'Approve' | 'Deny', says: string, start = 'Connect Beeper') => {
    const [approval] = await Promise.all([
      page.waitForEvent('popup'),
      panel.getByRole('button', { name: start }).click()
    ]);
    await expect(panel).toContainText('Waiting for Beeper');
    await expect(approval.getByText('asks for access to Beeper: read')).toBeVisible();
    if (press === 'Approve') await page.screenshot({ path: `${evidence}/05-waiting.png` });
    await approval.getByRole('button', { name: press }).click();
    await expect(approval.getByRole('heading', { name: says, exact: true })).toBeVisible();
    await approval.close();
  };
  await contacts.click();
  await answer('Deny', 'Not connected');
  await expect(panel).toContainText('You said no in Beeper');
  await page.screenshot({ path: `${evidence}/06-refused.png` });
  await answer('Approve', 'Connected');
  await expect(panel).toContainText('Ori found these accounts in Beeper.');
  await expect(panel.getByRole('checkbox')).toHaveCount(5);
  await expect(panel.getByRole('checkbox', { name: /Instagram/ })).not.toBeChecked();
  await panel.getByRole('checkbox', { name: 'Telegram (Vale Studio)' }).uncheck();
  await page.screenshot({ path: `${evidence}/07-choose.png` });
  await panel.getByRole('button', { name: 'Use these' }).click();
  await expect(panel).toContainText('Ori can read these accounts in Beeper.');
  await expect(panel).not.toContainText('Vale Studio');
  await page.screenshot({ path: `${evidence}/08-connected.png` });
  await page.keyboard.press('Escape');
  await expect(contacts).toContainText('1 gone quiet'); // the list is contacts-list.spec.ts
  await page.screenshot({ path: `${evidence}/09-connected-map.png` });

  // Closed while connected: the names stay. A new stand-in knows no old token,
  // so the connection has run out for it.
  await stopBeeper();
  await contacts.click();
  await expect(panel).toContainText('Beeper isn’t open.');
  await expect(panel).toContainText('WhatsApp, Signal, Telegram (Robin Vale) stay chosen.');
  await page.screenshot({ path: `${evidence}/10-closed-while-connected.png` });
  await startBeeper();
  await expect(panel.getByRole('button', { name: 'Reconnect Beeper' })).toBeVisible();
  await page.screenshot({ path: `${evidence}/11-reconnect.png` });
  await page.keyboard.press('Escape');
  await expect(contacts).toContainText('Reconnect Beeper');
  await contacts.click();

  const standin = (body: Record<string, string>) =>
    request.post(`http://127.0.0.1:${port}/standin`, { form: body });
  await standin({ do: 'unlink', id: 'local-signal_ba_robin' });
  await answer('Approve', 'Connected', 'Reconnect Beeper');
  await expect(panel).toContainText('No longer in Beeper, so no longer chosen: Signal.');
  await page.screenshot({ path: `${evidence}/12-reconnected.png` });

  const disconnect = panel.getByRole('button', { name: 'Disconnect' });
  await disconnect.click();
  await expect(panel.getByRole('button', { name: 'Connect Beeper' })).toBeVisible();
  await expect(panel).not.toContainText('may still list Ori');
  const beeperPage = await page.context().newPage();
  const tokenStates = async () => {
    await beeperPage.goto(`http://127.0.0.1:${port}/standin`);
    return beeperPage.locator('[data-token-state]').allTextContents();
  };
  expect(await tokenStates()).toEqual(['revoked']);
  await beeperPage.screenshot({ path: `${evidence}/13-standin-revoked.png` });

  // More than reading is not kept.
  await standin({ do: 'write' });
  await answer('Approve', 'Not connected');
  await expect(panel).toContainText('Beeper gave Ori more than reading');
  expect(await tokenStates()).toEqual(['revoked', 'revoked']);
  await standin({ do: 'write' });

  // Disconnect with Beeper closed forgets all the same.
  await answer('Approve', 'Connected');
  await panel.getByRole('button', { name: 'Use these' }).click();
  await expect(panel).toContainText('Ori can read these accounts in Beeper.');
  await stopBeeper();
  await disconnect.click();
  await expect(panel).toContainText('It may still list Ori');
  await page.screenshot({ path: `${evidence}/14-disconnected-while-closed.png` });
  await startBeeper();
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(contacts).toContainText('Connect Beeper');
});

test('Contacts in Overview, Flow, light, a narrow window and an older HQ', async ({
  request,
  page
}) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  await startBeeper();
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  const { status } = await (await request.get('/api/personal-hq/status')).json();
  const path = '/workspaces/' + encodeURIComponent(status.workspace.folder_slug);
  const grounds = page.getByRole('region', { name: 'HQ grounds' });
  const contacts = grounds.locator('[data-cmd-hq-station="contacts"]');
  const light = () =>
    page.evaluate(() => {
      for (const name of ['data-theme', 'data-bs-theme'])
        document.documentElement.setAttribute(name, 'light');
    });

  await page.goto(path + '?mode=map');
  await expect(contacts).toContainText('Connect Beeper');
  await page.getByRole('button', { name: 'Flow', exact: true }).click();
  await expect(page.getByRole('button', { name: /Contacts/ }).first()).toBeVisible();
  await page.screenshot({ path: `${evidence}/15-flow.png`, fullPage: true });
  await page.goto(path);
  await expect(page.getByText('Contacts', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: `${evidence}/16-overview.png`, fullPage: true });

  // An HQ from before the list of built stations shows every building.
  let older = false;
  await page.route(/\/api\/.*workspaces?\b/, async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const text = await response.text();
    const without = text.replace(/"hq_built_stations":\s*\[[^\]]*\],?/g, '');
    older ||= without !== text;
    return route.fulfill({ response, body: without.replace(/,(\s*})/g, '$1') });
  });
  await page.setViewportSize({ width: 1280, height: 1300 });
  await page.goto(path + '?mode=map');
  await page.getByRole('button', { name: 'Grounds', exact: true }).click();
  await expect(grounds.locator('[data-cmd-hq-station="calendar-ops"]')).toBeVisible();
  expect(older).toBe(true);
  await expect(contacts).toContainText('Connect Beeper');
  await page.screenshot({ path: `${evidence}/17-older-hq.png` });
  await light();
  await page.screenshot({ path: `${evidence}/18-older-hq-light.png` });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(contacts).toContainText('Connect Beeper');
  await page.screenshot({ path: `${evidence}/19-narrow-map.png`, fullPage: true });
  await contacts.click();
  const panel = page.getByRole('dialog', { name: 'Contacts' });
  const [approval] = await Promise.all([
    page.waitForEvent('popup'),
    panel.getByRole('button', { name: 'Connect Beeper' }).click()
  ]);
  await approval.getByRole('button', { name: 'Approve' }).click();
  await expect(approval.getByRole('heading', { name: 'Connected' })).toBeVisible();
  await approval.close();
  await expect(panel).toContainText('Ori found these accounts in Beeper.');
  await light();
  await page.screenshot({ path: `${evidence}/20-narrow-choose-light.png` });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  ).toBeLessThanOrEqual(0);
  await panel.getByRole('button', { name: 'Use these' }).click();
  await expect(panel).toContainText('Ori can read these accounts in Beeper.');
  await page.screenshot({ path: `${evidence}/21-narrow-connected-light.png` });
  await panel.getByRole('button', { name: 'Disconnect' }).click();
  await expect(panel.getByRole('button', { name: 'Connect Beeper' })).toBeVisible();
});
