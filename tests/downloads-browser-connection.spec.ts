import { test, expect, type Locator, type Page } from '@playwright/test';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHmac, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { demoHome, json, requireMailroomDemo } from './helpers/downloads-mailroom';
import { installLocalCdn } from './helpers/offline-cdn';

// Pairing Downloads for Ori from the Mailroom, on a fresh isolated demo:
//   ./scripts/e2e-fresh.sh --sandbox-env ORI_MAILROOM_SANDBOX tests/downloads-browser-connection.spec.ts
// This test plays Chrome over the extension's own protocol, with its exact
// origin. Real Chrome with the unpacked extension is the manual check in
// extensions/downloads/README.md.
requireMailroomDemo();
// One pairing per Ori: the tests share it, one after the other.
test.describe.configure({ mode: 'serial', retries: 0, timeout: 180000 });

const evidence = 'tasks/evidence-downloads-browser-connection';
const ORIGIN = 'chrome-extension://cabmhlokdpnhppmbimdhdooepcfkibep';
// The section asks again every 5 seconds while Chrome is connected.
const live = { timeout: 12000 };
const mac = (key: string, text: string) => createHmac('sha256', key).update(text).digest('hex');
const secret = () => randomBytes(32).toString('hex');

// One exchange, as extensions/downloads/bridge.js speaks it.
async function chrome(base: string, kind: 'pair' | 'report' | 'revoke', key: string) {
  const protocol = `ori-downloads-v1-${kind}`;
  // The extension always dials 127.0.0.1, the only host its socket answers on.
  const ws = new WebSocket(`ws://127.0.0.1:${new URL(base).port}/api/downloads/chrome`, {
    protocols: [protocol],
    headers: { Origin: ORIGIN }
  } as unknown as string[]);
  const inbox: (string | null)[] = [];
  const waiting: ((value: string | null) => void)[] = [];
  const put = (value: string | null) =>
    waiting.length ? waiting.shift()!(value) : inbox.push(value);
  ws.onmessage = ({ data }) => put(String(data));
  ws.onclose = () => put(null);
  ws.onerror = () => put(null);
  const next = () =>
    inbox.length
      ? Promise.resolve(inbox.shift()!)
      : new Promise<string | null>(resolve => waiting.push(resolve));
  const nonce = await next();
  if (!nonce) return { answer: null };
  const client = secret();
  const transcript = `${protocol}:${nonce}:${client}`;
  ws.send(`${client}:${mac(key, 'client:' + transcript)}`);
  const reply = await next();
  const send = (data: string) => ws.send(data);
  const close = () => ws.close();
  if (kind === 'revoke')
    return { answer: reply === mac(key, 'revoked:' + transcript) ? 'revoked' : null, close };
  const [answer, proof] = (reply || '').split(':');
  if (!reply || proof !== mac(key, `server:${transcript}:${answer}`)) return { answer: null };
  return { answer, transcript, next, send, close };
}

async function pair(base: string, code: string) {
  const talk = await chrome(base, 'pair', code);
  if (talk.answer !== 'pair') return null;
  talk.send!(mac(code, 'stored:' + talk.transcript));
  const confirmed = (await talk.next!()) === mac(code, 'paired:' + talk.transcript);
  talk.close!();
  return confirmed ? mac(code, 'key:' + talk.transcript) : null;
}

async function report(base: string, key: string, location: string) {
  const talk = await chrome(base, 'report', key);
  if (talk.answer === 'want') {
    talk.send!(`${mac(key, `location:${talk.transcript}:${location}`)}:${location}`);
    while ((await talk.next!()) !== null);
  } else talk.close?.();
  return talk.answer;
}

async function setUp(page: Page, anchored: boolean) {
  page.setDefaultTimeout(20000);
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  mkdirSync(src, { recursive: true });
  mkdirSync(evidence, { recursive: true });
  const post = async (url: string, data: unknown) => json(await page.request.post(url, { data }));
  const browser = async () => json(await page.request.get('/api/downloads/browser'));
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  let open: () => Promise<void>;
  if (anchored) {
    const { folder } = await post('/api/workspaces', {
      name: 'Downloads desk',
      blank: true,
      anchor_path: src
    });
    await page.goto('/?view=map');
    const sign = page.locator(`.ws-map-tile[data-ws-id="${folder.id}"] [data-mailroom]`);
    open = () => sign.click();
  } else {
    const { folder } = await post('/api/workspaces', { name: 'Post office', blank: true });
    const { directory } = await post(`/api/workspaces/${folder.id}/directories`, {
      path: src,
      name: 'Downloads'
    });
    await page.goto(`/workspaces/${folder.folder_slug}?mode=map`);
    const station = page.locator(`[data-cmd-hq-station="folder:${directory.id}"]:visible`).first();
    open = () => station.press('Enter');
  }
  await expect.poll(async () => (await browser()).available, { timeout: 15000 }).toBe(true);
  const section = room.locator('.dm-chrome');
  const button = (name: string) => section.getByRole('button', { name, exact: true });
  const whenToHelp = async () => {
    if (!(await room.isVisible())) await open();
    await room.getByRole('button', { name: 'When to help' }).first().click();
    await expect(section).toBeVisible();
  };
  const code = async () => {
    const field = section.getByRole('textbox', { name: 'One-time pairing code' });
    await expect(field).toHaveValue(/^\d+\.[a-f0-9]{64}$/);
    return (await field.inputValue()).split('.')[1];
  };
  return { home, src, post, browser, room, section, button, whenToHelp, code };
}

test('an anchored Downloads pairs Chrome, shows the last download and disconnects from either side', async ({
  page,
  baseURL
}) => {
  const base = baseURL!;
  const { home, src, browser, room, section, button, whenToHelp, code } = await setUp(page, true);
  // The whole section, at rest: scrolled into view, with no pointer over it.
  const shot = async (name: string) => {
    await section.locator('button').last().scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(evidence, `${name}.png`) });
  };
  const asked: string[] = [];
  page.on('request', r => {
    const { pathname } = new URL(r.url());
    if (r.method() === 'POST' && /^\/api\/(chat|workspaces\/.+\/directories\/)/.test(pathname))
      asked.push(pathname);
  });
  await whenToHelp();
  // "Only when I ask": a report never brings up a notice or a listing.
  await room.getByRole('radio', { name: 'Only when I ask' }).check();
  await room.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(room).toContainText('Saved: Only when I ask.');
  await whenToHelp();
  await expect(section).toContainText('Chrome isn’t connected.');
  await expect(section).toContainText('load the unpacked Downloads for Ori folder');
  await shot('1-disconnected');

  await test.step('a fresh code pairs once; the Mailroom shows Chrome before any report', async () => {
    await button('Get pairing code').click();
    const first = await code();
    await expect(section).toContainText('It works once. Keep it private.');
    await shot('2-code');
    expect(await pair(base, secret())).toBeNull();
    const key = await pair(base, first);
    expect(key).toBeTruthy();
    await expect(section).toContainText('Chrome is connected.');
    await expect(section).toContainText('Chrome hasn’t reported a download since Ori started.');
    await expect(section.getByRole('textbox')).toHaveCount(0);
    await shot('3-connected');
    expect(await pair(base, first)).toBeNull(); // used

    // Opening the Mailroom made its own reads. From here on, nothing may ask
    // a model or act on a file.
    const before = asked.length;
    writeFileSync(join(src, 'Invoice 1042.pdf'), 'invoice');
    mkdirSync(join(home, 'Elsewhere'), { recursive: true });
    writeFileSync(join(home, 'Elsewhere', 'Outside.pdf'), 'x');
    symlinkSync(join(home, 'Elsewhere', 'Outside.pdf'), join(src, 'Link.pdf'));
    for (const outside of [
      join(home, 'Elsewhere', 'Outside.pdf'),
      join(src, 'Link.pdf'),
      join(src, 'Missing.pdf')
    ])
      expect(await report(base, key!, outside)).toBe('want');
    expect((await browser()).last).toBeUndefined();
    expect(await report(base, secret(), join(src, 'Invoice 1042.pdf'))).toBeNull();
    expect(await report(base, key!, join(src, 'Invoice 1042.pdf'))).toBe('want');
    await expect(section).toContainText('Last download Chrome reported: Invoice 1042.pdf', live);
    await expect(section).not.toContainText(src);
    await shot('4-reported');
    await page.waitForTimeout(3000);
    await expect(page.getByRole('complementary', { name: 'New downloads' })).toHaveCount(0);
    expect((await json(await page.request.get('/api/downloads/help'))).mode).toBe('manual');
    expect(asked.slice(before)).toEqual([]);

    await test.step('Disconnect in Ori refuses the old key at once', async () => {
      await button('Disconnect').click();
      await expect(section).toContainText('Disconnected.');
      expect(await report(base, key!, join(src, 'Invoice 1042.pdf'))).toBeNull();
      expect((await browser()).connected).toBe(false);
    });
  });

  await test.step('pair again, then disconnect from Chrome', async () => {
    await button('Get pairing code').click();
    const key = await pair(base, await code());
    await expect(section).toContainText('Chrome is connected.');
    const revoked = await chrome(base, 'revoke', key!);
    expect(revoked.answer).toBe('revoked');
    await expect(section).toContainText('Chrome isn’t connected.', { timeout: 10000 });
    expect(await report(base, key!, join(src, 'Invoice 1042.pdf'))).toBeNull();
  });

  await test.step('a code left unused can be cancelled', async () => {
    await button('Get pairing code').click();
    const unused = await code();
    await button('Cancel pairing').click();
    await expect(section).toContainText('Chrome isn’t connected.');
    expect(await pair(base, unused)).toBeNull();
  });

  await test.step('a pairing Ori can no longer use says so, and can be ended', async () => {
    await button('Get pairing code').click();
    const key = await pair(base, await code());
    await expect(section).toContainText('Chrome is connected.');
    chmodSync(src, 0o000);
    try {
      await expect(section).toContainText('Downloads folder Ori can’t reach now', live);
      expect(await report(base, key!, join(src, 'Invoice 1042.pdf'))).toBe('skip');
      await shot('6-unreachable');
    } finally {
      chmodSync(src, 0o755);
    }
    await button('Disconnect').click();
    await expect(section).toContainText('Disconnected.');
  });
});

test('a linked Downloads pairs by keyboard on any screen', async ({ page, baseURL }) => {
  const base = baseURL!;
  const { src, room, section, button, whenToHelp, code } = await setUp(page, false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await whenToHelp();
  const tabTo = async (target: Locator) => {
    for (let i = 0; i < 80; i++) {
      if (await target.evaluate(el => el === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error('Tab never reached the control');
  };
  await tabTo(button('Get pairing code'));
  await page.keyboard.press('Enter');
  const key = await pair(base, await code());
  await expect(section).toContainText('Chrome is connected.');
  writeFileSync(join(src, 'Boarding pass.pdf'), 'pass');
  expect(await report(base, key!, join(src, 'Boarding pass.pdf'))).toBe('want');
  await expect(section).toContainText('Last download Chrome reported: Boarding pass.pdf', live);
  // Keyboard focus stays on the control while the section refreshes.
  await tabTo(button('Disconnect'));
  await page.waitForTimeout(5500);
  await expect(button('Disconnect')).toBeFocused();
  await button('Pair again').focus();
  await page.keyboard.press('Enter');
  await code();
  for (const [size, width, height] of [
    ['wide', 1440, 900],
    ['narrow', 390, 844]
  ] as const)
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height });
      await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
      const box = (await section.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(await room.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      await section.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(evidence, `5-linked-${size}-${theme}.png`) });
    }
  await tabTo(button('Cancel pairing'));
  await page.keyboard.press('Enter');
  await expect(section).toContainText('Chrome is connected.');
});
