import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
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
  }
  await expect(readFile(join(home, 'requests.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
});
