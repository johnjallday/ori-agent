import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHQStations } from './helpers/build-hq-stations';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// ./scripts/demo-beeper.sh 18376
// export "$(FAKE_MAC_CONTACTS_ACCESS=allowed ./scripts/demo-mac-contacts.sh)"
// ORI_DISABLE_NATIVE_SECRET_STORE=1 ORI_VAULT_PASSPHRASE=made-up \
//   ORI_BEEPER_STANDIN_PORT=18376 ./scripts/e2e-fresh.sh tests/contacts-brief.spec.ts
//
// Beeper and your Mac's Contacts app are both stand-ins. No model is part of it.
// Each test goes on with the HQ and the connection of the one before.
const port = process.env.ORI_BEEPER_STANDIN_PORT || '';
const program = join(tmpdir(), 'ori-fake-beeper', 'fake-beeper');
const state = join(tmpdir(), 'ori-fake-beeper', `brief-${process.pid}.json`);
const contacts = process.env.ORI_MAC_CONTACTS_HELPER || '';
const evidence = 'tasks/evidence-contacts-brief';
test.skip(
  !port || !existsSync(program) || !existsSync(contacts),
  'requires both stand-ins and a disposable server'
);
test.describe.configure({ mode: 'serial' });

let beeper: ChildProcess | null = null;
async function startBeeper() {
  beeper = spawn(program, ['-port', port, '-state', state], { stdio: 'ignore' });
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
test.beforeAll(async () => {
  mkdirSync(evidence, { recursive: true });
  await startBeeper();
});
test.afterAll(stopBeeper);

// The HQ of freshGuidedHQ is in UTC, so the stand-in counts its days there too.
const macContacts = (...words: string[]) =>
  execFileSync(contacts, words, { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } });

const standin = (request: APIRequestContext, body: Record<string, string>) =>
  request.post(`http://127.0.0.1:${port}/standin`, { form: body });

async function sentMessages(page: Page) {
  const own = await page.context().newPage();
  await own.goto(`http://127.0.0.1:${port}/standin`);
  const sent = await own.locator('[data-sent]').allTextContents();
  await own.close();
  return sent;
}

async function connect(request: APIRequestContext, page: Page) {
  const { data, approval_url } = await (await request.post('/api/contacts/connect')).json();
  await page.goto(approval_url || data.approval_url);
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('heading', { name: 'Connected', exact: true })).toBeVisible();
  const { accounts } = await (await request.get('/api/contacts/status')).json();
  const keys = accounts
    .filter((account: any) => !account.problem && !account.name.includes('Vale Studio'))
    .map((account: any) => account.key);
  expect((await request.put('/api/contacts/accounts', { data: { accounts: keys } })).ok()).toBe(
    true
  );
  await request.post('/api/contacts/people/read');
  const list = await (await request.post('/api/contacts/people/suggest')).json();
  const keep = async (name: string, close: boolean) => {
    const person = [...list.close, ...list.others].find((one: any) => one.name === name);
    const kept = await request.put(`/api/contacts/people/${person.key}`, { data: { close } });
    expect(kept.ok()).toBe(true);
  };
  await keep('Lena Fischer', true); // 65 days quiet
  await keep('Jun Park', false);
}

const hqPath = async (request: APIRequestContext) => {
  const { status } = await (await request.get('/api/personal-hq/status')).json();
  return '/workspaces/' + encodeURIComponent(status.workspace.folder_slug) + '?mode=map';
};

function brief(page: Page) {
  const panel = page.locator('.ws-cmd-modal-panel.is-daily-brief');
  const section = panel.getByRole('region', { name: 'Contacts' });
  const drawer = page.locator('#personalAssistantPanel');
  const cards = drawer.getByRole('region', { name: 'Message to send' });
  return {
    panel,
    section,
    rows: section.getByRole('listitem'),
    drawer,
    cards,
    words: cards.getByLabel('Message', { exact: true }),
    open: async () => {
      await page.locator('[data-cmd-hq-station="daily-brief"]').click();
      await expect(panel.locator('[data-brief="body"]')).not.toContainText(/Loading|Generating/, {
        timeout: 30_000
      });
    },
    refresh: async () => {
      const button = panel.getByRole('button', { name: 'Refresh' });
      await button.click();
      await expect(button).toBeDisabled();
      await expect(button).toBeEnabled({ timeout: 30_000 });
    },
    closeDrawer: () => drawer.getByRole('button', { name: /close/i }).first().click()
  };
}

async function settle(page: Page) {
  page.setDefaultTimeout(10_000);
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
}

const opening = async (request: APIRequestContext) => {
  const { revision } = await (await request.get('/api/personal-hq/brief/current')).json();
  const { contacts: kept, ...rest } = JSON.parse(revision.content_json);
  return { kept, rest, text: revision.content_json as string };
};

test('two rows, one drafted note, one message', async ({ request, page }) => {
  test.setTimeout(180_000);
  await settle(page);
  for (const card of ['card-dana', 'card-priya']) macContacts('birthday', card, 'none');
  macContacts('birthday', 'card-mina', '3');
  await freshGuidedHQ(request);
  const { status } = await (await request.get('/api/personal-hq/status')).json();
  await buildHQStations(request, status.workspace_id, 'daily-brief', 'contacts');
  await request.post('/api/personal-hq/first-visit-state', { data: { state: 'done' } });

  // Before Beeper is connected the brief has no such section.
  await page.goto(await hqPath(request));
  const today = brief(page);
  await today.open();
  await expect(today.panel.locator('.home-daily-brief-opening')).toBeVisible();
  await expect(today.section).toHaveCount(0);
  await page.screenshot({ path: `${evidence}/01-not-connected.png` });

  await connect(request, page);
  await page.goto(await hqPath(request));
  await today.open();
  await expect(today.section).toHaveCount(0); // the brief was made before
  await today.refresh();
  await expect(today.rows).toHaveCount(2);
  await expect(today.rows.nth(0)).toContainText('Mina Cho');
  await expect(today.rows.nth(0)).toContainText('Signal');
  await expect(today.rows.nth(0)).toContainText(/Birthday \w+day/);
  await expect(today.rows.nth(1)).toContainText('Lena Fischer');
  await expect(today.rows.nth(1)).toContainText(/Nothing since \w+ \d+/);
  await today.section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${evidence}/02-two-rows.png` });
  const made = await opening(request);
  expect(made.kept).toHaveLength(2);
  expect(made.text).not.toMatch(/Mina|Lena|Signal|WhatsApp|1990/);

  // Two tabs, two presses each: one waiting card.
  const other = await page.context().newPage();
  await settle(other);
  await other.goto(await hqPath(request));
  const second = brief(other);
  await second.open();
  await expect(second.rows).toHaveCount(2);
  await today.section.getByRole('button', { name: 'Draft a note to Mina Cho' }).dblclick();
  await expect(today.panel).toBeHidden();
  await expect(today.words).toHaveValue('Happy early birthday, Mina! Hope you have a lovely day.');
  await expect(today.words).toBeFocused();
  await page.screenshot({ path: `${evidence}/03-drafted-card.png` });
  await second.section.getByRole('button', { name: 'Draft a note to Mina Cho' }).click();
  await expect(second.words).toBeVisible();
  await expect(second.cards).toHaveCount(1);
  await other.close();
  await today.closeDrawer();
  await today.open();
  await today.section.getByRole('button', { name: 'Draft a note to Mina Cho' }).click();
  await expect(today.words).toBeVisible();
  await expect(today.cards).toHaveCount(1);
  expect(await sentMessages(page)).toEqual([]);

  await standin(request, { do: 'holdactivity' }); // "You wrote today" is Ori's own record
  await today.words.fill('Happy birthday, Mina! See you soon?');
  const [approval] = await Promise.all([
    page.waitForEvent('popup'),
    today.cards.getByRole('button', { name: 'Send', exact: true }).click()
  ]);
  await approval.getByRole('button', { name: 'Approve' }).click();
  await approval.close();
  await expect(today.cards).toContainText('Sent to Mina Cho on Signal.');
  const sent = ['To Mina Cho: Happy birthday, Mina! See you soon?'];
  expect(await sentMessages(page)).toEqual(sent);
  await today.closeDrawer();
  await today.open();
  await expect(today.rows.nth(0)).toContainText('You wrote today');
  await expect(today.rows.nth(0).getByRole('button')).toHaveCount(0);
  await expect(today.rows.nth(1).getByRole('button', { name: /Say hi/ })).toBeVisible();
  await today.section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${evidence}/04-you-wrote-today.png` });
  await page.reload();
  await today.open();
  await expect(today.rows.nth(0)).toContainText('You wrote today');
  expect(await sentMessages(page)).toEqual(sent);
});

test('what cannot be read is left out, and a press says why', async ({ request, page }) => {
  test.setTimeout(180_000);
  await settle(page);
  await page.goto(await hqPath(request));
  const today = brief(page);
  await today.open();
  await expect(today.rows).toHaveCount(2);

  await today.refresh(); // the brief now knows what the test before changed
  await expect(today.rows).toHaveCount(2);
  // Beeper stopped after the brief was made: one line on the row, no card.
  await stopBeeper();
  await today.section.getByRole('button', { name: 'Say hi to Lena Fischer' }).click();
  await expect(today.rows.nth(1).getByRole('alert')).toHaveText('Beeper isn’t open.');
  await expect(today.rows.nth(0).getByRole('alert')).toHaveCount(0);
  await expect(today.panel).toBeVisible();
  await today.section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${evidence}/05-beeper-closed.png` });

  // A brief made while Beeper is closed: no section, and otherwise the same.
  await today.refresh();
  await expect(today.section).toHaveCount(0);
  await expect(today.panel).not.toContainText(/Contacts|Beeper|Data gaps/);
  const closed = await opening(request);
  expect(closed.kept).toBeUndefined();
  await page.screenshot({ path: `${evidence}/06-made-while-closed.png` });
  await startBeeper();

  // No access to the address book: only who has gone quiet, and nobody asks.
  macContacts('set-access', 'not_asked');
  await today.refresh();
  await expect(today.rows).toHaveCount(1);
  await expect(today.rows).toContainText('Lena Fischer');
  const open = await opening(request);
  expect(open.kept).toHaveLength(1);
  expect(closed.rest.data_gaps).toEqual(open.rest.data_gaps);
  expect(closed.rest.opening_summary).toBe(open.rest.opening_summary);
  expect(JSON.parse(macContacts('show')).asked || 0).toBe(0);
  await page.screenshot({ path: `${evidence}/07-no-access.png` });
  macContacts('set-access', 'allowed');
  await today.refresh();
  await expect(today.rows).toHaveCount(2);

  // Narrow, in light and dark.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['dark', 'light']) {
    await page.evaluate(name => {
      for (const attribute of ['data-theme', 'data-bs-theme'])
        document.documentElement.setAttribute(attribute, name);
    }, theme);
    await today.section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${evidence}/08-narrow-${theme}.png` });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: `${evidence}/09-wide-light.png` });

  // Paused: the rows, no button, one line.
  const { personal_assistant: pa } = await (await request.get('/api/personal-assistant')).json();
  const paused = await request.post('/api/personal-assistant/pause', {
    data: { if_version: pa.state_version }
  });
  expect(paused.ok(), await paused.text()).toBeTruthy();
  await page.reload();
  await today.open();
  await expect(today.rows).toHaveCount(2);
  await expect(today.section.getByRole('button')).toHaveCount(0);
  await expect(today.section).toContainText('Your assistant is paused');
  await today.section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${evidence}/10-paused.png` });

  // Disconnect takes the names out of the brief that is there.
  expect((await request.delete('/api/contacts/connection')).ok()).toBe(true);
  await page.reload();
  await today.open();
  await expect(today.panel.locator('.home-daily-brief-opening')).toBeVisible();
  await expect(today.section).toHaveCount(0);
  await expect(today.panel).not.toContainText(/Mina|Lena/);
  await page.screenshot({ path: `${evidence}/11-disconnected.png` });
});
