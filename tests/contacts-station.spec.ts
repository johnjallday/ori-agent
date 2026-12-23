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

test('a Contacts station connects to Beeper', async ({ request, page }) => {
  test.setTimeout(90_000);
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
  const answer = async (press: 'Approve' | 'Deny', says: string) => {
    const [approval] = await Promise.all([
      page.waitForEvent('popup'),
      panel.getByRole('button', { name: 'Connect Beeper' }).click()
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
  await expect(contacts).toContainText('WhatsApp, Signal, Telegram (Robin Vale)');
  await page.screenshot({ path: `${evidence}/09-connected-map.png` });
});
