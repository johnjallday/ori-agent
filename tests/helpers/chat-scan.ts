import { expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';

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
    const reply = page.waitForResponse(r => new URL(r.url()).pathname === path);
    await page.locator('#personalAssistantSend').click();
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
  await drawer.getByRole('button', { name: 'View shared findings' }).click();
  await expect(scan).toContainText(`Contract expires on ${soon}.`);
  await expect(scan).not.toContainText(/Oak.txt/);
  await expect(drawer).not.toContainText(/Spruce|Oak.txt|Contract expires on/);
  await click('Close');
  await expect(readFile(join(home, 'requests.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
}
