import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_AWAY_DEMO;
const step = process.env.ORI_AWAY_STEP;
const endpoint = '/api/heading-out/review';
test.skip(!sandbox, 'requires scripts/e2e-away-review.sh PORT --chosen');
test(`One-time folder · ${step}`, async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(await realpath(sandbox!)).toBe(sandbox);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(sandbox!, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(await realpath(home)).toBe(home);
  const post = async (data: object, status = 200) => {
    const response = await request.post(endpoint, { headers: { Origin: baseURL! }, data });
    expect(response.status(), await response.text()).toBe(status);
    if (status === 200) return response.json();
  };
  const open = page
    .getByRole('region', { name: 'Files', exact: true })
    .getByRole('button', { name: 'Scan files' });
  const scan = page.getByRole('dialog', { name: 'Scan files' });
  const click = (name: string) => scan.getByRole('button', { name, exact: true }).click();
  const shot = async (state: string) => {
    expect(await scan.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `tasks/evidence-custom-folder-scans/${state}.png` });
  };
  await installLocalCdn(page);
  const volume = join(home, 'Fieldwork');
  const project = join(volume, 'Project');
  if (step === 'pick') {
    await freshGuidedHQ(request);
    await mkdir(project, { recursive: true });
    await page.goto('/?view=tree');
    const before = await post({ action: 'summary' });
    await open.press('Enter');
    await writeFile(join(home, 'picker-off'), '', { flag: 'wx' });
    await click('Choose a folder…');
    await expect(scan).toContainText('picker is unavailable');
    await shot('unavailable');
    await unlink(join(home, 'picker-off'));
    await writeFile(join(home, 'picker-cancel'), '', { flag: 'wx' });
    await click('Choose again');
    await expect(scan).toContainText('No folder chosen');
    await shot('cancelled');
    await unlink(join(home, 'picker-cancel'));
    await click('Choose again');
    await expect(scan).toContainText('~/Fieldwork/Project');
    const read = scan.getByRole('checkbox', { name: 'Read contents locally' });
    await expect(read).not.toBeChecked();
    await shot('picked');
    await read.check();
    await click('Review scan');
    await expect(scan).toContainText('Metadata + local reading');
    await shot('preview');
    const discarded = page.waitForResponse(
      r => r.url().endsWith(endpoint) && r.request().postDataJSON().action === 'scan-discard'
    );
    await click('Cancel');
    expect((await discarded).status()).toBe(200);
    expect(await post({ action: 'summary' })).toEqual(before);
    await open.press('Enter');
    await click('Choose a folder…');
    await expect(scan).toContainText('~/Fieldwork/Project');
    await post({ action: 'forget', revision: before.revision });
    await click('Review scan');
    await expect(scan).toContainText('Check your choices again');
    await shot('stale-choice');
    await click('Check again');
    await click('Choose a folder…');
    await expect(scan).toContainText('~/Fieldwork/Project');
    await click('Cancel');
    await rmdir(project);
  } else if (step === 'volume') {
    test.setTimeout(120000);
    expect(sandbox!.startsWith(`${await realpath('.')}/tmp-away.`)).toBe(true);
    const trace = join(home, 'scan-reads');
    const plan = join(project, 'Plans.txt');
    const explorer = page.getByRole('dialog', { name: 'Reference Explorer' });
    let mounted = false;
    function detach() {
      if (mounted) execFileSync('/usr/bin/hdiutil', ['detach', volume]);
      mounted = false;
    }
    async function attach(id: string) {
      const path = join(sandbox!, `${id}.sparseimage`);
      execFileSync('/usr/bin/hdiutil', [
        'create',
        '-size',
        '64m',
        '-type',
        'SPARSE',
        '-fs',
        'APFS',
        '-volname',
        'Fieldwork',
        path
      ]);
      await mkdir(volume, { recursive: true });
      expect(await realpath(volume)).toBe(volume);
      execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-mountpoint', volume, path]);
      mounted = true;
      const info = execFileSync('/usr/sbin/diskutil', ['info', volume], { encoding: 'utf8' });
      expect(info).toMatch(/File System Personality:\s+APFS/);
      expect(info).toMatch(/Removable Media:\s+Removable/);
      const uuid = info.match(/Volume UUID:\s+([A-F0-9-]+)/i)?.[1];
      expect(uuid).toBeTruthy();
      console.log(`Removable APFS Fieldwork · ${uuid}`);
      await mkdir(join(project, 'node_modules'), { recursive: true });
      await mkdir(join(volume, 'Sibling'));
      await writeFile(plan, `Reference: ${id}.`, { flag: 'wx' });
      await writeFile(join(project, 'node_modules', 'Skip.txt'), 'Reference: SKIP-999.', {
        flag: 'wx'
      });
      await writeFile(join(volume, 'Sibling', 'Else.txt'), 'Reference: OTHER-111.', { flag: 'wx' });
      return uuid;
    }
    try {
      const first = await attach('FIELD-332');
      await page.goto('/?view=tree');
      const before = await post({ action: 'summary' });
      const choose = async () => {
        await open.press('Enter');
        await click('Choose a folder…');
        await expect(scan).toContainText('~/Fieldwork/Project');
        const read = scan.getByRole('checkbox', { name: 'Read contents locally' });
        await expect(read).not.toBeChecked();
        await read.check();
        await click('Review scan');
        await expect(scan).toContainText('Metadata + local reading');
      };
      await choose();
      await shot('volume-preview');
      await click('Cancel');
      await expect(open).toBeFocused();
      expect(await post({ action: 'summary' })).toEqual(before);
      await expect(readFile(trace)).rejects.toMatchObject({ code: 'ENOENT' });
      await choose();
      await click('Start scan');
      await expect(scan).toContainText('1 current reference', { timeout: 20000 });
      await expect(scan).toContainText('1 of 1 checked');
      await shot('volume-report');
      const { last_scan: review } = await post({ action: 'scan-options' });
      const index = await post({ action: 'references', review, references: {} });
      const citation = index.references.items[0].ref;
      await click('Open Reference Explorer');
      await expect(explorer.getByRole('button', { name: 'Review sharing' })).toHaveCount(0);
      await expect(explorer.locator('.reference-row')).toHaveCount(1);
      await explorer.locator('.reference-row').press('Enter');
      await expect(explorer.locator('blockquote')).toHaveText('Reference: FIELD-332');
      await shot('volume-citation');
      await page.keyboard.press('Escape');
      await expect(scan).toContainText('1 current reference');
      const log = await readFile(trace, 'utf8');
      expect(new Set(log.trim().split('\n'))).toEqual(new Set([`list ${project}`, `read ${plan}`]));
      expect(await readFile(plan, 'utf8')).toBe('Reference: FIELD-332.');
      const { revision } = await post({ action: 'summary' });
      const picked = await post({ action: 'scan-pick', revision });
      const pending = await post({
        action: 'scan-review',
        revision,
        choice: { token: picked.choice.token, contents: true }
      });
      detach();
      await click('Refresh report');
      await expect(scan).toContainText('Folder access lost');
      await shot('disconnected');
      const replacement = await attach('SWAP-551');
      expect(replacement).not.toBe(first);
      await post(
        { action: 'scan', revision, choice: { token: pending.choice.token, contents: true } },
        409
      );
      await click('Refresh report');
      await expect(scan).toContainText('Folder access lost');
      await expect(scan).toContainText('1 of 1 checked');
      await expect(scan).not.toContainText(/Fieldwork|Plans.txt|FIELD-332|SWAP-551/);
      await post({ action: 'scan-reference', review, citation }, 409);
      expect((await post({ action: 'references', review, references: {} })).references.count).toBe(
        0
      );
      expect((await post({ action: 'scan-options' })).last_scan).toBe(review);
      expect(await readFile(trace, 'utf8')).toBe(log);
      await shot('replacement');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
      await click('Scan again');
      await scan.getByLabel('What should Ori find?').fill('SWAP-551');
      await click('Choose a folder…');
      await scan.getByRole('checkbox', { name: 'Read contents locally' }).check();
      await click('Review scan');
      await click('Start scan');
      await expect(scan.locator('.scan-hit')).toContainText('Plans.txt', { timeout: 20000 });
      await scan.locator('.scan-hit').press('Enter');
      await expect(scan.locator('blockquote')).toContainText('SWAP-551');
      await shot('question-mobile-dark');
      await click('Back to matches');
      await click('Open Reference Explorer');
      await explorer.getByRole('button', { name: 'Scan files' }).click();
      await click('Choose a folder…');
      await click('Review scan');
      await expect(scan).toContainText('Metadata only');
      const pressure = join(home, 'simulate-pressure');
      await writeFile(pressure, 'high', { flag: 'wx' });
      await click('Start scan');
      await expect(scan).toContainText('Mac memory pressure is high');
      await click('Pause');
      await expect(scan).toContainText('Scan paused');
      await shot('paused-mobile-dark');
      await unlink(pressure);
      const readsBefore = (await readFile(trace, 'utf8')).split('read ').length;
      await click('Resume');
      await expect(scan).toContainText('No text approved', { timeout: 20000 });
      await expect(scan).toContainText('1 of 1 checked');
      expect((await readFile(trace, 'utf8')).split('read ').length).toBe(readsBefore);
      await shot('metadata-mobile-dark');
      // Freeze a real bounded reader, revoke from outside the worker, and
      // require the poll to interrupt that read, not only hide its result.
      const hold = join(project, 'Hold.txt');
      await writeFile(hold, 'Reference: HOLD-333.', { flag: 'wx' });
      await click('Scan again');
      await click('Choose a folder…');
      await scan.getByRole('checkbox', { name: 'Read contents locally' }).check();
      await click('Review scan');
      await click('Start scan');
      await expect
        .poll(() => readFile(trace, 'utf8'), { timeout: 20000 })
        .toContain(`read ${hold}`);
      await writeFile(join(project, 'workspace.json'), '{}', { flag: 'wx' });
      await expect.poll(() => readFile(trace, 'utf8')).toContain(`cancelled ${hold}`);
      await expect(scan).toContainText('Folder access lost');
      await shot('revoked-in-flight');
    } finally {
      detach();
    }
  }
  await expect(readFile(join(home, 'requests.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
});
