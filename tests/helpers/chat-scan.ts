import { expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { readFile, rename, writeFile } from 'node:fs/promises';

export async function chatScan(page: Page, home: string, summary: () => Promise<unknown>) {
  const question = 'Find contracts expiring within six months.';
  const soon = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
  const file = join(home, 'Downloads', 'Spruce.txt');
  await writeFile(file, `Contract expires on ${soon}.`, { flag: 'wx' });
  await writeFile(join(home, 'Downloads', 'Oak.txt'), `Contract expires on ${later}.`, {
    flag: 'wx'
  });
  const drawer = page.locator('#personalAssistantPanel');
  const input = page.locator('#personalAssistantInput');
  const open = async (url: string) => {
    await page.goto(url);
    await page.waitForFunction(() => Boolean((window as any).PersonalAssistantConversation));
    if (!(await drawer.isVisible())) await page.locator('#personalAssistantLauncher').click();
    await expect(input).toBeEnabled();
  };
  const send = async (text: string, path = '/api/home-assistant/ask') => {
    await input.fill(text);
    const reply = page.waitForResponse(r => new URL(r.url()).pathname === path, { timeout: 20000 });
    await page.locator('#personalAssistantSend').click();
    // Keep the existing private-records choice on workspace pages. The
    // requesting manager is reached through ordinary drawer chat.
    const ordinary = drawer.getByRole('button', { name: 'Send as ordinary chat' });
    if (await ordinary.isVisible()) await ordinary.click();
    const response = await reply;
    expect(response.status(), await response.text()).toBe(200);
    await page.waitForFunction(() => !(window as any).OriAskRouting.getState().busy);
    return response.json();
  };
  const shot = (name: string) =>
    page.screenshot({ path: `tasks/evidence-agent-file-scanner/${name}.png` });
  const scan = page.getByRole('dialog', { name: 'Private scan request' });
  const click = (name: string) => scan.getByRole('button', { name, exact: true }).click();
  const review = () => drawer.getByRole('button', { name: 'Review private scan' }).last().click();
  const before = await summary();
  await open('/');
  const first = await send(question);
  expect(first.scan_request, JSON.stringify(first)).toMatchObject({ manager: false });
  await shot('proposal');
  await review();
  await expect(scan).toContainText('Atlas · Personal Assistant');
  await expect(scan.getByLabel('Document types')).toHaveValue('contract');
  await expect(scan.getByLabel('Keywords')).toHaveValue('');
  await expect(scan.getByLabel('Read contents locally for Downloads')).toBeDisabled();
  await shot('criteria');
  await click('Decline');
  await expect(drawer).toContainText('Declined · Nothing scanned');
  expect(await summary()).toEqual(before);
  await shot('declined');
  await send(question);
  await review();
  await scan.getByRole('checkbox', { name: /^Downloads ·/ }).check();
  const read = scan.getByLabel('Read contents locally for Downloads');
  await expect(read).not.toBeChecked();
  await read.check();
  await click('Review scan');
  await expect(scan).toContainText('Metadata + local reading');
  await shot('confirm');
  const command = (action: string) =>
    page.waitForResponse(
      r =>
        r.url().endsWith('/api/heading-out/chat-scan') &&
        r.request().postDataJSON().action === action
    );
  const start = command('start');
  await click('Start scan');
  const started = await start;
  expect(started.status(), await started.text()).toBe(200);
  const replay = async (data: object) =>
    page.evaluate(
      async body =>
        (
          await fetch('/api/heading-out/chat-scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          })
        ).status,
      data
    );
  expect(await replay(started.request().postDataJSON())).toBe(409);
  await expect(scan).toContainText('Discovery Report', { timeout: 30000 });
  await expect(scan).toContainText(question);
  await expect(scan.locator('.scan-hit')).toHaveCount(2);
  await shot('report');
  await click('Close');
  await expect(drawer).not.toContainText(/Spruce|Oak.txt|Contract expires on/);
  await drawer.getByRole('button', { name: 'Open Discovery Report' }).click();
  await scan.locator('.scan-hit').filter({ hasText: 'Spruce.txt' }).click();
  await expect(scan.locator('blockquote')).toContainText(`Contract expires on ${soon}.`);
  await expect(drawer).not.toContainText(/Spruce|Oak.txt|Contract expires on/);
  await shot('citation');
  await click('Preview sharing');
  await expect(scan).toContainText('Spruce.txt');
  await expect(scan).not.toContainText(/Oak.txt/);
  await expect(scan).toContainText('Atlas · Personal Assistant');
  await shot('preview');
  await click('Keep private');
  await expect(scan).toContainText('Discovery Report');
  await expect(drawer.getByRole('button', { name: 'View shared findings' })).toHaveCount(0);
  await scan.getByLabel('Select Spruce.txt for sharing').check();
  await click('Preview sharing (1)');
  const sharing = command('share');
  await click('Share once');
  const shared = await sharing;
  expect(shared.status(), await shared.text()).toBe(200);
  expect((await shared.json()).delivery.findings.map(f => f.file)).toEqual(['Spruce.txt']);
  expect(await replay(shared.request().postDataJSON())).toBe(409);
  await expect(scan).toContainText('Shared findings');
  await expect(scan).not.toContainText(/Oak.txt/);
  await shot('shared');
  await click('Close');
  await send('Check shared findings.');
  await expect(drawer).toContainText('Findings: 1 · Cited passages: 1');
  await expect(drawer).not.toContainText(/Spruce|Oak.txt|Contract expires on/);
  const endpoint = '**/api/heading-out/chat-scan';
  const inbox = drawer.getByRole('button', { name: 'View shared findings' });
  // A delayed 200 must not overwrite a newer revocation from another tab.
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  let delayed = false;
  await page.route(endpoint, async route => {
    if (route.request().postDataJSON().action !== 'inbox') return route.continue();
    if (delayed) return route.fulfill({ status: 409 });
    delayed = true;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await page.evaluate(() => new BroadcastChannel('ori-away-reviews').postMessage('changed'));
    await held;
    await route.fulfill({ response });
  });
  await inbox.click();
  await expect(scan).toContainText('No current evidence');
  const late = command('inbox');
  release();
  await (await late).finished();
  await page.unroute(endpoint);
  await expect(scan).not.toContainText(/Spruce|Contract expires on/);
  await click('Close');
  await inbox.click();
  await expect(scan).toContainText(`Contract expires on ${soon}.`);
  await expect(scan).not.toContainText(/Oak.txt/);
  await expect(drawer).not.toContainText(/Spruce|Oak.txt|Contract expires on/);
  const requests = join(home, 'requests.jsonl');
  await click('Preview provider request');
  await expect(scan).toContainText('Recording test provider');
  await expect(scan).not.toContainText('Oak.txt');
  await shot('provider-preview');
  await expect(readFile(requests)).rejects.toMatchObject({ code: 'ENOENT' });
  // Finish the only send while hidden. A fresh inbox check on return must
  // restore its answer without ever replaying the approval.
  await page.route(endpoint, async route => {
    if (route.request().postDataJSON().action !== 'send') return route.continue();
    const response = await route.fetch();
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await route.fulfill({ response });
  });
  const sending = command('send');
  await click('Approve and send once');
  const sent = await sending;
  expect(sent.status()).toBe(200);
  await sent.finished();
  await page.unroute(endpoint);
  await expect(scan).not.toContainText('Research');
  const refreshed = command('inbox');
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect((await refreshed).status()).toBe(200);
  await expect(scan).toContainText('Research');
  expect(await replay(sent.request().postDataJSON())).toBe(409);
  const recorded = await readFile(requests, 'utf8');
  expect(JSON.parse(recorded).map(f => f.file)).toEqual(['Spruce.txt']);
  await shot('provider-answer');
  await click('Close');
  const options = await page.evaluate(async () =>
    (
      await fetch('/api/heading-out/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'scan-options' })
      })
    ).json()
  );
  const docs = options.folders.find(f => f.key === 'documents');
  expect(docs.slug).toBeTruthy();
  await open(`/workspaces/${docs.slug}?mode=details`);
  await expect(drawer).toHaveAttribute('data-recipient', 'workspace_entry');
  const denied = await send('Scan Downloads for contracts.', '/api/chat');
  expect(denied.scan_request).toBeUndefined();
  expect(denied.response).toContain('only propose a scan of their own managed folder');
  await expect(drawer).not.toContainText(/Spruce|Oak.txt|Contract expires on/);
  await expect(drawer.getByRole('button', { name: 'View shared findings' })).toHaveCount(0);
  await shot('manager-refusal');
  const receipt = await send('Check shared findings.', '/api/chat');
  expect(receipt.response).toContain('no current shared findings');
  const own = await send('Scan Documents for plans.', '/api/chat');
  expect(own.scan_request, JSON.stringify(own)).toMatchObject({ manager: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await review();
  await expect(scan).toContainText(docs.manager);
  await expect(scan.getByRole('checkbox')).toHaveCount(2);
  await expect(scan).not.toContainText('Downloads');
  await scan.getByRole('checkbox', { name: /^Documents ·/ }).check();
  await click('Review scan');
  await expect(scan.locator('.scan-folder')).toContainText('Metadata only');
  await shot('manager-confirm-phone-dark');
  let starts = 0;
  await page.route(endpoint, async route => {
    if (route.request().postDataJSON().action !== 'start') return route.continue();
    starts++;
    expect((await route.fetch()).status()).toBe(200);
    await route.abort();
  });
  await click('Start scan');
  await expect(scan).toContainText('Discovery Report', { timeout: 30000 });
  await page.unroute(endpoint);
  expect(starts).toBe(1);
  await expect(scan.locator('.scan-hit')).toHaveCount(1);
  await expect(scan).toContainText('Filename only');
  await scan.getByLabel('Select Plan.txt for sharing').check();
  await click('Preview sharing (1)');
  await expect(scan).toContainText('No cited text');
  expect(await scan.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await scan.evaluate(el => getComputedStyle(el).display)).toBe('flex');
  await shot('manager-preview-phone-dark');
  const plan = join(home, 'Documents', 'Plan.txt');
  await rename(plan, join(home, 'original-plan.txt'));
  await writeFile(plan, 'Replacement plan.', { flag: 'wx' });
  const stale = command('share');
  await click('Share once');
  expect((await stale).status()).toBe(409);
  await expect(scan).toContainText('No current evidence');
  await expect(scan).not.toContainText('Plan.txt');
  await shot('replacement-blocked');
  await click('Close');
  await expect(drawer.getByRole('button', { name: 'View shared findings' })).toHaveCount(0);
  expect(await readFile(join(home, 'original-plan.txt'), 'utf8')).toBe('Project: MAP-113.');
  expect(await readFile(file, 'utf8')).toBe(`Contract expires on ${soon}.`);
  expect(await readFile(requests, 'utf8')).toBe(recorded);
}
