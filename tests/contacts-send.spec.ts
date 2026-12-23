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
const evidence = 'tasks/evidence-contacts-send';
const preview = 'PREVIEW-NOBODY-MAY-SEE';
test.skip(
  !port || !modelPort || !existsSync(program),
  'requires the stand-in Beeper, a model port and a disposable server'
);
test.describe.configure({ mode: 'serial' });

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
});
