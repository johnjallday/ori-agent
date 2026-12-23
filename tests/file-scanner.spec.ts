import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { customDiscovery } from './helpers/custom-discovery';
import { chatScan } from './helpers/chat-scan';
import { savedScans } from './helpers/saved-scans';
import { smartCollections } from './helpers/smart-collections';
import { scanEntries } from './helpers/scan-entries';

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
  const explorer = page.getByRole('dialog', { name: 'Reference Explorer' });
  const openRefs = scan.getByRole('button', { name: 'Open Reference Explorer' });
  const historyPicker = scan.getByRole('combobox', { name: /Scan history/ });
  const shot = async (name: string) => {
    const host = (await explorer.isVisible()) ? explorer : scan;
    expect(await host.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `${evidence}/${name}.png` });
  };
  await installLocalCdn(page);
  if (step === 'question-restart') return customDiscovery(page, home, true);
  if (step === 'saved-restart') return savedScans(page, home, true);
  if (step === 'collections-restart') return smartCollections(page, home, true);
  if (['scan', 'question', 'chat-scan', 'saved', 'collections', 'entries'].includes(step || '')) {
    const hqPage = await freshGuidedHQ(request);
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
    if (step === 'collections') return smartCollections(page, home);
    if (step === 'entries')
      return scanEntries(page, () => post(endpoint, { action: 'scan-options' }), hqPage);
    if (step === 'saved') return savedScans(page, home, false);
    if (step === 'chat-scan') return chatScan(page, home, summary);
    if (step === 'question') return customDiscovery(page, home, false);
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
      await expect(scan).toContainText('removes prior sharing and related connection decisions');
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
    await expect(scan).toContainText(/[1-9]\d* of 181 checked/);
    await shot('progress');
    await click('Pause');
    await expect(scan).toContainText('Scan paused');
    const checkpoint = (await post(endpoint, { action: 'scan-options' })).folders[0].progress;
    expect(checkpoint.remaining).toBeGreaterThan(0);
    expect(checkpoint.remaining).toBeLessThan(181);
    // Restarting the inventory would now add a 182nd item.
    await writeFile(join(home, 'Documents', 'Later.txt'), 'After pause', { flag: 'wx' });
    await shot('paused');
    await click('Close');
    await expect(page.getByRole('switch', { name: 'Away Mode' })).not.toBeChecked();
    await open.click();
    await click('Resume');
    await expect.poll(async () => (await summary()).state, { timeout: 45000 }).toBe('complete');
    await writeFile(join(home, 'inspection-only'), 'guard', { flag: 'wx' });
    await expect(scan).toContainText('Coverage complete');
    await expect(historyPicker).toHaveValue(first);
    await expect(scan).toContainText('181 of 181 checked');
    await expect(scan).toContainText('1 current reference');
    await expect(scan).not.toContainText(/MAP-113|BOX-872|decisions/);
    await shot('discovery');
    await openRefs.press('Enter');
    await expect(explorer.getByRole('searchbox')).toBeFocused();
    await expect(explorer.locator('.reference-row')).toHaveCount(1);
    await expect(explorer).not.toContainText(/MAP-113|Reference: BOX-872/);
    await shot('references');
    await explorer.locator('.reference-row').press('Enter');
    await expect(explorer.locator('blockquote')).toHaveText('Reference: BOX-872');
    await shot('passage');
    await page.keyboard.press('Escape');
    await expect(openRefs).toBeFocused();
    const completed = await post(endpoint, { action: 'history', review: first });
    expect(completed.discovery.shared).toBeUndefined();
    await click('Close');
    const away = page.locator('#homeHeadingOut');
    await away.getByRole('switch', { name: 'Away Mode' }).click();
    await away.getByRole('button', { name: 'Inspect saved records' }).click();
    await expect(away).toContainText('Saved Away records');
    const records = page.waitForResponse(
      r => r.url().endsWith(endpoint) && r.request().postDataJSON().action === 'records'
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await records;
    await expect(away).toContainText('Saved Away records');
    await away.getByRole('button', { name: 'Close departure check' }).click();
    await away.getByRole('button', { name: 'Heading out', exact: true }).click();
    await away.getByRole('button', { name: 'View discovered references' }).click();
    await explorer.getByRole('button', { name: 'Scan files' }).click();
    await click('Discovery Report');
    await openRefs.press('Enter');
    await explorer.getByRole('button', { name: 'Review sharing' }).click();
    await explorer.getByLabel('Project or reference numbers from Downloads').check();
    await explorer.getByRole('button', { name: 'Preview sharing' }).click();
    await explorer.getByRole('button', { name: 'Confirm sharing' }).click();
    const underlying = away.locator('.away-sharing');
    await expect(underlying).toContainText('Shared: Downloads');
    await explorer.locator('.away-sharing summary').click();
    await explorer.getByRole('button', { name: 'Withdraw Downloads' }).click();
    await expect(underlying).toContainText('Project or reference numbers');
    await expect(underlying).not.toContainText('Shared: Downloads');
    await explorer.getByRole('button', { name: 'Scan files' }).press('Enter');
    await writeFile(pressure, 'high', { flag: 'wx' });
    await scan.getByRole('checkbox', { name: /^Documents ·/ }).check();
    await click('Review scan');
    await click('Start scan');
    await click('Stop');
    await expect(scan).toContainText('Incomplete coverage');
    await expect(scan).toContainText('Not yet listed');
    await expect(scan.getByRole('button', { name: 'Resume' })).toHaveCount(0);
    await shot('interrupted');
    const history = await post(endpoint, { action: 'history' });
    expect(history.history.map(r => r.outcome)).toEqual(['interrupted', 'complete']);
    expect(history.history[1].id).toBe(first);
    expect(
      (await post(endpoint, { action: 'history', review: history.review })).discovery.shared
    ).toBeUndefined();
    await expect(historyPicker).toHaveValue(history.review);
    await historyPicker.selectOption(first);
    await expect(scan).toContainText('1 current reference');
  } else {
    const v = await post(endpoint, { action: 'scan-options' });
    expect(v.state).toBeUndefined();
    expect(v.folders.every(f => !f.contents)).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?view=tree');
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await open.press('Enter');
    await click('Discovery Report');
    await expect(historyPicker).toHaveValue(v.last_scan);
    await historyPicker.selectOption({ index: 1 });
    await expect(scan).toContainText('1 current reference');
    await shot('report-phone-dark');
    await openRefs.press('Enter');
    await expect(explorer.getByRole('searchbox')).toBeFocused();
    await explorer.locator('.reference-row').press('Enter');
    await expect(explorer.locator('blockquote')).toBeFocused();
    await shot('passage-phone-dark');
    await page.keyboard.press('Escape');
    await expect(openRefs).toBeFocused();
    await openRefs.press('Enter');
    const row = explorer.locator('.reference-row');
    await expect(row).toContainText('BOX-872');
    const receipt = join(home, 'Downloads', 'Receipt.txt');
    await rename(receipt, join(home, 'Original.txt'));
    await writeFile(receipt, 'Replacement. Reference: BOX-872.', { flag: 'wx' });
    await row.press('Enter');
    await expect(explorer).toContainText('No current finding');
    await expect(explorer.locator('blockquote')).toHaveCount(0);
    await shot('replacement-refused');
    await page.keyboard.press('Escape');
    await expect(scan).toContainText('No current references found');
    await click('Scan again');
    await scan.getByRole('checkbox', { name: /^Downloads ·/ }).check();
    await expect(scan.getByLabel('Read contents locally for Downloads')).not.toBeChecked();
    await click('Review scan');
    // An ordinary keep-running Away review wins in another tab. Even a
    // previously confirmed set of folders and the same input policy can't replace it.
    const other = await page.context().newPage();
    await installLocalCdn(other);
    await other.goto('/?view=map');
    const panel = other.locator('#homeHeadingOut');
    const toggle = panel.getByRole('switch', { name: 'Away Mode' });
    await toggle.click();
    await panel.getByRole('checkbox', { name: /^Documents ·/ }).check();
    await panel.getByRole('button', { name: 'Activate Away Mode' }).click();
    await panel.getByRole('button', { name: 'Confirm this review' }).click();
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).toContainText('Paused');
    const paused = await summary();
    expect(paused.keep_running).toBe(true);
    await click('Start scan');
    await expect(scan).toContainText('Check your choices again');
    await click('Check again');
    await expect(scan).toContainText('Away review paused');
    await shot('away-busy');
    expect(await summary()).toEqual(paused);
    await click('Close');
    await panel.getByRole('button', { name: 'End review' }).click();
    await expect(toggle).toContainText('Off');
    await other.close();
    const saved = await post(endpoint, { action: 'history' });
    expect(saved.history).toHaveLength(3);
    expect(saved.discovery.shared).toBeUndefined();
    await open.click();
    await scan.getByRole('checkbox', { name: /^Documents ·/ }).check();
    await click('Review scan');
    await click('Cancel');
    const after = await post(endpoint, { action: 'history' });
    expect(after.history).toEqual(saved.history);
    expect(after.state).toBeUndefined();
    expect(await readFile(join(home, 'Original.txt'), 'utf8')).toBe('Reference: BOX-872.');
    expect(await readFile(join(home, 'Documents', 'Plan.txt'), 'utf8')).toBe('Project: MAP-113.');
  }
  for (const name of ['requests.jsonl', 'unexpected-read'])
    await expect(readFile(join(home, name))).rejects.toMatchObject({ code: 'ENOENT' });
});
