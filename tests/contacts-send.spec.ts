import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// ./scripts/demo-beeper.sh 18374
// ORI_DISABLE_NATIVE_SECRET_STORE=1 ORI_VAULT_PASSPHRASE=made-up \
//   ORI_BEEPER_STANDIN_PORT=18374 OLLAMA_BASE_URL=http://127.0.0.1:18375 \
//   ./scripts/e2e-fresh.sh tests/contacts-send.spec.ts
//
// The spec starts and stops the stand-in Beeper and a stand-in model itself.
// The model only plays the two tool calls; whether a real one makes them is for
// a demo with a real model. No message leaves this Mac.
const port = process.env.ORI_BEEPER_STANDIN_PORT || '';
const modelPort = Number(new URL(process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:0').port);
const program = join(tmpdir(), 'ori-fake-beeper', 'fake-beeper');
const state = join(tmpdir(), 'ori-fake-beeper', `spec-${process.pid}.json`);
const evidence = 'tasks/evidence-contacts-send';
const preview = 'PREVIEW-NOBODY-MAY-SEE';
test.skip(
  !port || !modelPort || !existsSync(program),
  'requires the stand-in Beeper, a model port and a disposable server'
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

// The stand-in model: "tell <name> <words>" is a find, then a proposal.
let model: Server;
const heard: string[] = [];
test.beforeAll(async () => {
  mkdirSync(evidence, { recursive: true });
  model = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('Content-Type', 'application/json');
    if (req.url !== '/api/chat') {
      res.end(JSON.stringify({ models: [{ name: 'standin-model', size: 1 }] }));
      return;
    }
    heard.push(body);
    const { messages, tools = [] } = JSON.parse(body);
    const last = messages.at(-1);
    const asked = [...messages].reverse().find((m: any) => m.role === 'user')?.content || '';
    const [, name = '', words = ''] = /\btell (\w+) (.+)/.exec(asked) || [];
    const can = tools.some((tool: any) => tool.function.name === 'contacts_find');
    const call = (name: string, args: unknown) => ({
      role: 'assistant',
      content: '',
      tool_calls: [{ function: { name, arguments: args } }]
    });
    let message: unknown = { role: 'assistant', content: 'Fine.' };
    if (can && last.role === 'tool' && last.content.includes('"reference"')) {
      const { reference } = JSON.parse(last.content.slice(last.content.indexOf('{')));
      message = call('contacts_propose_message', { reference, text: words });
    } else if (can && name && last.role !== 'tool') {
      message = call('contacts_find', { name });
    }
    res.end(JSON.stringify({ model: 'standin-model', message, done: true, done_reason: 'stop' }));
  });
  await new Promise<void>(resolve => model.listen(modelPort, '127.0.0.1', resolve));
});
test.afterAll(async () => {
  await stopBeeper();
  await new Promise(resolve => model.close(resolve));
});

const standin = (request: APIRequestContext, body: Record<string, string>) =>
  request.post(`http://127.0.0.1:${port}/standin`, { form: body });

// The station's own journey is contacts-station.spec.ts; here it is only the
// start: connected to read, with the studio's Telegram unticked.
async function connect(request: APIRequestContext, page: Page) {
  const { data, approval_url } = await (await request.post('/api/contacts/connect')).json();
  await page.goto(approval_url || data.approval_url);
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('heading', { name: 'Connected', exact: true })).toBeVisible();
  const status = await (await request.get('/api/contacts/status')).json();
  const accounts = (status.data || status).accounts;
  const ticked = accounts.filter(
    (account: any) => !account.problem && !account.name.includes('Vale Studio')
  );
  expect(ticked).toHaveLength(3);
  const chosen = await request.put('/api/contacts/accounts', {
    data: { accounts: ticked.map((account: any) => account.key) }
  });
  expect(chosen.ok()).toBeTruthy();
}

async function openDrawer(page: Page) {
  await page.waitForFunction(() => Boolean((window as any).PersonalAssistantConversation));
  const drawer = page.locator('#personalAssistantPanel');
  if (!(await drawer.isVisible())) await page.locator('#personalAssistantLauncher').click();
  await expect(page.locator('#personalAssistantInput')).toBeEnabled();
  return drawer;
}

async function say(page: Page, words: string) {
  await page.locator('#personalAssistantInput').fill(words);
  const answered = page.waitForResponse(
    response => new URL(response.url()).pathname === '/api/home-assistant/ask'
  );
  await page.locator('#personalAssistantSend').click();
  return (await answered).json();
}

const cardsOf = (page: Page) =>
  page.locator('#personalAssistantPanel').getByRole('region', { name: 'Message to send' });

test('asking for a message shows a card that asks which Dana', async ({ request, page }) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await startBeeper();
  await freshGuidedHQ(request);
  const picked = await request.post('/api/settings/system-model', {
    data: { provider: 'ollama', model: 'standin-model' }
  });
  expect(picked.ok(), await picked.text()).toBeTruthy();
  await page.goto('/');
  await openDrawer(page);

  // Not connected yet: one line that says where to connect, and no model turn.
  const refused = await say(page, "tell Dana I'm running 10 minutes late");
  expect(refused.response).toContain('Contacts station');
  expect(heard.filter(body => body.includes('running 10 minutes late'))).toHaveLength(0);
  await expect(cardsOf(page)).toHaveCount(0);
  await page.screenshot({ path: `${evidence}/01-not-connected.png` });

  await connect(request, page);
  await page.goto('/');
  await openDrawer(page);
  await say(page, "tell Dana I'm running 10 minutes late");
  const card = cardsOf(page).last();
  await expect(card.getByRole('group', { name: 'Which Dana?' })).toBeVisible();
  await expect(card.getByRole('radio')).toHaveCount(2);
  await expect(card.getByRole('radio', { name: /Dana Kim · WhatsApp/ })).not.toBeChecked();
  await expect(card).toContainText('last talked yesterday');
  await expect(card.getByLabel('Message', { exact: true })).toHaveValue(
    "I'm running 10 minutes late"
  );
  await page.screenshot({ path: `${evidence}/02-which-dana.png` });

  // Picks and words survive the card being drawn again by its own polling.
  await card.getByRole('radio', { name: /Dana Kim/ }).check();
  await card.getByLabel('Message', { exact: true }).fill('Ten minutes late, sorry!');
  await page.waitForTimeout(4500);
  await expect(card.getByLabel('Message', { exact: true })).toHaveValue('Ten minutes late, sorry!');
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toContainText('Not sent.');
  await expect(card.getByRole('button')).toHaveCount(0);
  await page.screenshot({ path: `${evidence}/03-cancelled.png` });

  // A new message withdraws a card that waits; a reload shows both as saved.
  await say(page, 'tell Omar the demo moved to Friday');
  await expect(cardsOf(page).last()).toContainText('Which Omar?');
  await say(page, 'thanks');
  await page.reload();
  await openDrawer(page);
  await expect(cardsOf(page)).toHaveCount(2);
  await expect(cardsOf(page).last()).toContainText('Not sent.');
  await expect(cardsOf(page).getByRole('button')).toHaveCount(0);

  for (const words of ['tell Whitlock hello', 'tell hikers hello']) {
    const none = await say(page, words);
    expect(none.response).toContain('I found nobody called');
    expect(none.write_card).toBeUndefined();
  }
  await stopBeeper();
  const closed = await say(page, 'tell Dana hello again');
  expect(closed.response).toBe('Beeper isn’t open. Open it, then ask again.');
  await page.screenshot({ path: `${evidence}/04-beeper-closed.png` });

  expect(heard.join('\n')).not.toContain(preview);
  expect(heard.join('\n')).not.toContain('standin-chat');
  expect(heard.join('\n')).not.toContain('555 01');
  await startBeeper();
});

// Every message the stand-in was given, as its own page lists them.
async function sentMessages(page: Page) {
  const own = await page.context().newPage();
  await own.goto(`http://127.0.0.1:${port}/standin`);
  const sent = await own.locator('[data-sent]').allTextContents();
  await own.close();
  return sent;
}

async function cardFor(page: Page, words: string) {
  const before = await cardsOf(page).count();
  await say(page, words);
  await expect(cardsOf(page)).toHaveCount(before + 1);
  await expect(page.locator('#personalAssistantPanel')).not.toContainText('Writing a reply…');
  return cardsOf(page).last();
}

// pressSend answers Beeper's page, which this Send opens.
async function pressSend(page: Page, button: ReturnType<Page['locator']>, answer: string) {
  const [approval] = await Promise.all([page.waitForEvent('popup'), button.click()]);
  await expect(approval.getByText('read and write')).toBeVisible();
  await approval.screenshot({ path: `${evidence}/05-beeper-asks.png` });
  await approval.getByRole('button', { name: answer }).click();
  await expect(approval.getByRole('heading', { name: 'Back to Ori' })).toBeVisible();
  await approval.close();
}

test('one Send sends one message, and says plainly when it did not', async ({ request, page }) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(10_000);
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  const opened: string[] = [];
  page.context().on('page', popup => opened.push(popup.url()));
  await page.goto('/');
  await openDrawer(page);

  // No on Beeper's page: nothing sent, the station and the words as they were.
  let card = await cardFor(page, "tell Dana I'm running 10 minutes late");
  const send = () => card.getByRole('button', { name: 'Send', exact: true });
  const box = () => card.getByLabel('Message', { exact: true });
  await send().click();
  await expect(card).toContainText('Pick who it goes to first.');
  await card.getByRole('radio', { name: /Dana Kim/ }).check();
  await box().fill('Ten minutes late, sorry!');
  await pressSend(page, send(), 'Deny');
  await expect(card).toContainText('You said no in Beeper. Not sent.');
  await expect(box()).toHaveValue('Ten minutes late, sorry!');
  await page.screenshot({ path: `${evidence}/06-said-no.png` });
  const station = async () => (await request.get('/api/contacts/status')).json();
  const before = await station();
  expect(before.state).toBe('connected');
  expect(before.can_send).toBeUndefined();
  expect(before.accounts.filter((account: any) => account.chosen)).toHaveLength(3);
  expect(await sentMessages(page)).toEqual([]);

  // Yes: that message goes without a second press. A reload while it waits
  // still shows the way to Beeper's page.
  const [waiting] = await Promise.all([page.waitForEvent('popup'), send().click()]);
  await waiting.getByRole('button', { name: 'Approve' }).waitFor();
  await expect(card).toContainText('Waiting for your yes on Beeper’s page.');
  await expect(send()).toHaveCount(0);
  await page.screenshot({ path: `${evidence}/07-waiting.png` });
  await page.reload();
  await openDrawer(page);
  card = cardsOf(page).last();
  await expect(card.getByRole('link', { name: 'Show Beeper’s page' })).toBeVisible();
  await waiting.getByRole('button', { name: 'Approve' }).click();
  await expect(waiting.getByRole('heading', { name: 'Back to Ori' })).toBeVisible();
  await waiting.close();
  await expect(card).toContainText('Sent to Dana Kim on WhatsApp.');
  await expect(card.getByRole('button')).toHaveCount(0);
  await page.screenshot({ path: `${evidence}/08-sent.png` });
  await page.reload();
  await openDrawer(page);
  card = cardsOf(page).last();
  await expect(card).toContainText('Sent to Dana Kim on WhatsApp.');
  await expect(card.getByRole('button')).toHaveCount(0);
  const one = 'To Dana Kim: Ten minutes late, sorry!';
  expect(await sentMessages(page)).toEqual([one]);
  expect((await station()).can_send).toBe(true);

  // The next one asks nothing. Beeper is closed at the press, then open.
  card = await cardFor(page, 'tell Priya the photos are up');
  await card.getByRole('radio', { name: /Priya Nair · Signal/ }).check();
  await stopBeeper();
  const tabs = opened.length;
  await send().click();
  await expect(card).toContainText('Beeper isn’t open. Not sent.');
  await expect(card.getByRole('button', { name: 'Open Beeper' })).toBeVisible();
  await expect(box()).toHaveValue('the photos are up');
  await page.screenshot({ path: `${evidence}/09-closed.png` });
  await card.getByRole('button', { name: 'Open Beeper' }).click(); // launches nothing here
  await expect(card).toContainText('Press Send once Beeper is open.');
  await startBeeper();
  await send().click();
  await expect(card).toContainText('Sent to Priya Nair on Signal.');
  expect(opened).toHaveLength(tabs);
  const two = 'To Priya Nair: the photos are up';
  expect(await sentMessages(page)).toEqual([one, two]);

  // A late answer: Ori cannot tell, and the card is over.
  await standin(request, { do: 'latesend' });
  card = await cardFor(page, 'tell Kim see you there');
  await send().click();
  await expect(card).toContainText('Sending…');
  await expect(card).toContainText('Ori could not tell whether it was sent. Look in Beeper.', {
    timeout: 20_000
  });
  await expect(card.getByRole('button')).toHaveCount(0);
  await page.screenshot({ path: `${evidence}/10-could-not-tell.png` });
  await standin(request, { do: 'latesend' });
  expect(await sentMessages(page)).toEqual([one, two, 'To Dana Kim: see you there']);

  // The connection ran out: the way back is the station, whose Reconnect asks
  // to read. The next Send asks again, and a blocked tab leaves a link.
  card = await cardFor(page, 'tell Omar lunch at noon');
  await card.getByRole('radio', { name: /^Omar Reyes/ }).check();
  await standin(request, { do: 'end' });
  await send().click();
  await expect(card).toContainText('Beeper’s approval ran out or was removed. Not sent.');
  await expect(card.getByRole('link', { name: 'Open Contacts' })).toHaveAttribute(
    'href',
    /contacts/
  );
  await page.screenshot({ path: `${evidence}/11-ran-out.png` });
  const other = await page.context().newPage();
  await connect(request, other);
  await other.close();
  await expect(card).toContainText('Not sent.');
  await page.waitForTimeout(4500);
  await page.evaluate(() => {
    window.open = () => null;
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await send().click();
  const link = card.getByRole('link', { name: 'Show Beeper’s page' });
  await expect(link).toBeVisible();
  await page.screenshot({ path: `${evidence}/12-blocked-tab-narrow.png` });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  ).toBeLessThanOrEqual(0);
  const [approval] = await Promise.all([page.waitForEvent('popup'), link.click()]);
  await approval.getByRole('button', { name: 'Approve' }).click();
  await expect(approval.getByRole('heading', { name: 'Back to Ori' })).toBeVisible();
  await approval.close();
  await expect(card).toContainText('Sent to Omar Reyes on Signal.');
  await page.screenshot({ path: `${evidence}/13-sent-narrow.png` });
  expect(await sentMessages(page)).toHaveLength(4);

  // Nothing a chat says sends anything, and no model heard what must not leave.
  const all = heard.join('\n');
  for (const secret of [preview, 'standin-chat', '555 01', 'standin-token', 'he is fired",'])
    expect(all).not.toContain(secret);
});
