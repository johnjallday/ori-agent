import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_AWAY_DEMO;
const step = process.env.ORI_AWAY_STEP;
const evidence = 'tasks/evidence-file-scanner';
const endpoint = '/api/heading-out/review';
test.skip(!sandbox, 'requires scripts/e2e-away-review.sh PORT --scan');
test(`Scan files · ${step}`, async ({ page, request, baseURL }) => {
  test.setTimeout(120000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(await realpath(sandbox!)).toBe(sandbox);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(sandbox!, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(await realpath(home)).toBe(home);
  const post = async (url: string, data: object) => {
    const response = await request.post(url, { headers: { Origin: baseURL! }, data });
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  };
  const summary = () => post(endpoint, { action: 'summary' });
  const open = page
    .getByRole('region', { name: 'Files', exact: true })
    .getByRole('button', { name: 'Scan files' });
  const scan = page.getByRole('dialog', { name: 'Scan files' });
  const click = (name: string) => scan.getByRole('button', { name, exact: true }).click();
  const shot = async (name: string) => {
    expect(await scan.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `${evidence}/${name}.png` });
  };
  await installLocalCdn(page);
  if (step === 'scan') {
    await freshGuidedHQ(request);
    for (const folder of ['Documents', 'Downloads']) await mkdir(join(home, folder));
    await writeFile(join(home, 'Documents', 'Plan.txt'), 'Project: MAP-113.', { flag: 'wx' });
    await writeFile(join(home, 'Downloads', 'Receipt.txt'), 'Reference: BOX-872.', { flag: 'wx' });
    const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
    const quick = async (action: string, fields = {}) =>
      (await post('/api/personal-assistant/everyday-folders', { action, hq, ...fields })).folders;
    const setup = await quick('setup', {
      selected: Object.fromEntries(
        (await quick('review')).filter(f => f.key !== 'desktop').map(f => [f.key, f.review])
      )
    });
    await quick('hire', {
      hires: Object.fromEntries(
        setup
          .filter(f => f.key !== 'desktop')
          .map((f, i) => [
            f.key,
            {
              name: ['Robin', 'Arthur'][i],
              character: f.character,
              workspace_id: f.workspace_id,
              review: f.hire_review
            }
          ])
      )
    });
    for (let i = 0; i < 180; i++)
      await writeFile(join(home, 'Documents', `Note ${i}.txt`), 'Note', { flag: 'wx' });
    const pressure = join(home, 'simulate-pressure');
    await writeFile(pressure, 'high', { flag: 'wx' });
    await writeFile(join(home, 'simulate-return'), 'active', { flag: 'wx' });
    await page.goto('/?view=tree');
    const before = await summary();
    const choose = async () => {
      await open.press('Enter');
      await expect(scan.getByRole('button', { name: 'Review scan' })).toBeDisabled();
      await expect(scan.getByRole('checkbox')).toHaveCount(4);
      for (const name of ['Documents', 'Downloads']) {
        const read = scan.getByLabel(`Read contents locally for ${name}`);
        await expect(read).toBeDisabled();
        await scan.getByRole('checkbox', { name: new RegExp(`^${name} ·`) }).check();
        await expect(read).not.toBeChecked();
      }
      await scan.getByLabel('Read contents locally for Downloads').check();
      await shot('choices');
      await click('Review scan');
      await expect(scan.locator('.scan-folder').first()).toContainText('Metadata only');
      await expect(scan.locator('.scan-folder').last()).toContainText('Metadata + local reading');
      await shot('confirm');
    };
    await choose();
    await click('Cancel');
    await expect(open).toBeFocused();
    expect(await summary()).toEqual(before);
    await choose();
    await click('Start scan');
    await expect(scan).toContainText('Mac memory pressure is high');
    await shot('waiting');
    const first = (await post(endpoint, { action: 'scan-options' })).review;
    await unlink(pressure);
    await expect(scan).toContainText('Scanning files', { timeout: 15000 });
    await shot('progress');
    await click('Pause');
    await expect(scan).toContainText('Scan paused');
    await shot('paused');
    await click('Close');
    await expect(page.getByRole('switch', { name: 'Away Mode' })).not.toBeChecked();
    await open.click();
    await click('Resume');
    await expect.poll(async () => (await summary()).state, { timeout: 45000 }).toBe('complete');
    await expect(scan).toContainText('Scan ended');
    await click('Close');
    await page.getByRole('button', { name: 'Heading out', exact: true }).click();
    await page.getByRole('button', { name: 'View discovered references' }).click();
    const explorer = page.getByRole('dialog', { name: 'Reference Explorer' });
    await explorer.getByRole('button', { name: 'Scan files' }).click();
    await writeFile(pressure, 'high', { flag: 'wx' });
    await scan.getByRole('checkbox', { name: /^Documents ·/ }).check();
    await click('Review scan');
    await click('Start scan');
    await click('Stop');
    await expect(scan).toContainText('Scan ended');
    const history = await post(endpoint, { action: 'history' });
    expect(history.history.map(r => r.outcome)).toEqual(['interrupted', 'complete']);
    expect(history.history[1].id).toBe(first);
    await writeFile(join(home, 'inspection-only'), 'guard', { flag: 'wx' });
  } else {
    const v = await post(endpoint, { action: 'scan-options' });
    expect(v.state).toBeUndefined();
    expect(v.folders.every(f => !f.contents)).toBe(true);
  }
  for (const name of ['requests.jsonl', 'unexpected-read'])
    await expect(readFile(join(home, name))).rejects.toMatchObject({ code: 'ENOENT' });
});
