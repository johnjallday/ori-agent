import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_AWAY_DEMO;
const step = process.env.ORI_AWAY_STEP;
const evidence = 'tasks/evidence-file-manager-intelligence';
const managers = ['Robin', 'Arthur', 'Drew'];
const first = 'Hotel receipt 1.txt',
  second = 'Hotel receipt 2.txt',
  match = 'Hotel receipt 3.txt';
const pin = 'Poster draft.pdf',
  poster = 'Poster export.png';
const incoming = 'Handbook v2.pdf';
const downloadDay = '2024-06-25';

test.skip(!sandbox, 'requires an isolated split-profile wt demo');
test(`Manager intelligence · ${step}`, async ({ page, request, baseURL }) => {
  test.setTimeout(120000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(await realpath(sandbox!)).toBe(sandbox);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(sandbox!, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(await realpath(home)).toBe(home);
  await installLocalCdn(page);
  const get = async (url: string) => (await request.get(url)).json();
  const post = async (url: string, data: object) => {
    const res = await request.post(url, { headers: { Origin: baseURL! }, data });
    expect(res.status(), await res.text()).toBe(200);
    return res.json();
  };
  const view = () => post('/api/heading-out/review', { action: 'view' });
  const panel = page.locator('#homeHeadingOut');
  const dialog = page.locator('dialog.away-file');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const click = (name: string) => dialog.getByRole('button', { name, exact: true }).click();
  const shot = async (name: string) => {
    const el = (await dialog.isVisible())
      ? dialog.locator('section')
      : panel.locator('[data-panel]');
    expect(await el.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `${evidence}/${name}.png` });
  };
  const requests = async () => {
    const data = await readFile(join(home, 'requests.jsonl'), 'utf8').catch(err => {
      if (err.code === 'ENOENT') return '';
      throw err;
    });
    return data
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line));
  };
  const start = async (ai = false, interrupt = false) => {
    await page.goto('/?view=map');
    await panel.getByRole('switch', { name: 'Away Mode' }).click();
    for (const name of managers)
      await panel.getByRole('checkbox', { name: new RegExp(name) }).check();
    await button('Activate Away Mode').click();
    const enable = panel.getByLabel('AI category suggestions for this review');
    await expect(enable).not.toBeChecked();
    if (ai) {
      await enable.check();
      await expect(button('Confirm this review')).toBeDisabled();
      await panel.getByLabel('Share from Downloads').selectOption('metadata');
      await expect(panel.getByLabel('Share from Documents')).toHaveValue('');
      await expect(panel.getByLabel('Share from Desktop')).toHaveValue('');
      await expect(panel).toContainText('Recording test provider · category-test');
      const limit = panel.getByLabel(/Session limit/);
      await limit.fill('20');
      await expect(button('Confirm this review')).toBeDisabled();
      await limit.fill('21');
      await limit.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await shot(interrupt ? 'ai-phone' : 'ai-desktop');
    }
    await button('Confirm this review').click();
    if (!interrupt) await expect(panel).toContainText('Review complete', { timeout: 30000 });
  };
  const report = async () => {
    await page.goto('/?view=map');
    await button('Heading out').click();
    await expect(button('End review')).toBeVisible();
  };
  const open = async (name: string) => {
    const collapsed = panel.locator('details:not([open])').filter({ has: page.getByText(name, { exact: true }) });
    if (await collapsed.count()) await collapsed.locator('summary').click();
    await panel
      .locator('li')
      .filter({ has: page.getByText(name, { exact: true }) })
      .getByRole('button', { name: 'File details' })
      .click();
    await expect(dialog.getByRole('heading', { name })).toBeVisible();
  };
  const link = async (key: string) => {
    const f = (await view()).folders.find(f => f.key === key);
    const base = `/api/workspaces/${f.workspace}/directories`;
    const id = (await get(base)).directories[0].id;
    return { id, base: `${base}/${id}` };
  };
  const originals = {
    [`Documents/${first}`]: 'private receipt 1',
    [`Documents/${second}`]: 'private receipt 2',
    'Documents/Shop receipt.txt': 'shop',
    'Downloads/Hotel receipt 4.txt': 'other',
    [`Downloads/${incoming}`]: 'manual',
    [`Desktop/${pin}`]: 'draft',
    [`Desktop/${poster}`]: 'export'
  };
  if (step === 'learn') {
    await freshGuidedHQ(request);
    for (const name of ['Documents', 'Downloads', 'Desktop', 'Downloads/Manuals'])
      await mkdir(join(home, name));
    for (const [path, text] of Object.entries(originals))
      await writeFile(join(home, path), text, { flag: 'wx' });
    const example = 'Handbook v1.pdf';
    await writeFile(join(home, 'Downloads', example), 'example', { flag: 'wx' });
    // Only approved Downloads metadata has this date. A payload with the
    // right keys from either unapproved folder must fail the assertion.
    const date = new Date(`${downloadDay}T12:00:00Z`);
    for (const name of [example, incoming, 'Hotel receipt 4.txt'])
      await utimes(join(home, 'Downloads', name), date, date);
    const hq = (await get('/api/personal-hq/status')).status.workspace.id;
    const quick = async (action: string, fields = {}) =>
      (await post('/api/personal-assistant/everyday-folders', { action, hq, ...fields })).folders;
    const setup = await quick('setup', {
      selected: Object.fromEntries((await quick('review')).map(f => [f.key, f.review]))
    });
    await quick('hire', {
      hires: Object.fromEntries(
        setup.map((f, i) => [
          f.key,
          {
            name: managers[i],
            character: f.character,
            workspace_id: f.workspace_id,
            review: f.hire_review
          }
        ])
      )
    });
    // Seed real owner decisions on disposable files before Away ever starts.
    const desk = (await link('desktop')).base + '/desktop';
    const pinned = (await get(desk)).rows.find(r => r.name === pin);
    await post(desk, { action: 'keep', items: [{ path: pin, selection: pinned.selection }] });
    const downloads = await link('downloads');
    const inbox = downloads.base + '/download-batch';
    const dest = (await post(inbox, { action: 'destinations', scope: [downloads.id] })).find(
      d => d.folder === 'Manuals'
    );
    const source = (await get(downloads.base + '/asking-files')).entries.find(
      e => e.name === example
    );
    const batch = {
      id: randomUUID(),
      items: [
        {
          path: example,
          selection: source.move_selection,
          decision: 'move',
          into: dest.into,
          folder: dest.folder,
          destination: dest.selection
        }
      ]
    };
    const { confirmation } = await post(inbox, { action: 'preview', ...batch });
    expect(
      (await post(inbox, { action: 'confirm', confirmation, ...batch })).outcomes[0].result
    ).toBe('moved');
    await start();
    await open(first);
    await click('Enable learning');
    const correct = async () => {
      await click('Correct');
      await dialog.getByLabel(/Your correction/).fill('Travel');
    };
    await correct();
    await click('Just this file');
    await expect(dialog).toContainText('Your correction: Travel');
    await click('Close');
    await open(second);
    await expect(dialog).not.toContainText('Travel');
    await correct();
    await click('Preview preference');
    await expect(dialog.getByLabel(/Filename contains/)).toHaveValue('hotel receipt');
    await shot('preview');
    await click('Save preference');
    await expect(dialog).toContainText(`Saved from ${second}`);
    await click('Close');
    await button('End review').click();
    await writeFile(join(home, 'Documents', match), 'private 3', { flag: 'wx' });
    await start();
    await writeFile(join(home, 'inspection-only'), 'yes', { flag: 'wx' });
    for (const name of ['Shop receipt.txt', 'Hotel receipt 4.txt']) {
      await open(name);
      await click('Why this?');
      await expect(dialog.locator('.away-reasons')).toBeVisible();
      await expect(dialog).not.toContainText('Travel');
      await click('Close');
    }
    for (const phone of [false, true]) {
      const layout = phone ? 'phone' : 'desktop';
      await page.setViewportSize(
        phone ? { width: 390, height: 844 } : { width: 1440, height: 960 }
      );
      await report();
      await open(match);
      await click('Why this?');
      await expect(dialog).toContainText(`Saved from ${second}`);
      await shot(`${layout}-report`);
      await click('Close');
      for (const [key, name, expected] of [
        ['documents', match, 'Your preference suggests “Travel”'],
        ['downloads', incoming, 'Downloads / Manuals'],
        ['desktop', poster, `Keep ${pin} visible`]
      ]) {
        const f = (await view()).folders.find(f => f.key === key);
        await page.goto(`/workspaces/${f.slug}?mode=details`);
        if (phone)
          await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
        const enter = page.locator(`[data-interior="${key}"] [data-interior-action="open"]`);
        if (key === 'downloads') {
          await enter.click();
          await expect(enter).toHaveText('Review inbox');
        }
        await enter.click();
        await page.getByRole('button', { name: 'Away findings', exact: true }).click();
        await dialog.getByRole('button', { name }).click();
        await click('Why this?');
        await expect(dialog.locator('.away-advice')).toContainText(expected);
        await shot(`${layout}-${key}`);
        await click('Close');
      }
    }
    expect((await get(desk)).rows.find(r => r.name === pin).kept).toBe(true);
    for (const [path, text] of Object.entries(originals))
      expect(await readFile(join(home, path), 'utf8')).toBe(text);
    return;
  }
  if (step === 'interrupt-ai') {
    expect(await requests()).toEqual([]);
    await report();
    await button('End review').click();
    await writeFile(join(home, 'interrupt-ai'), 'hold', { flag: 'wx' });
    await page.setViewportSize({ width: 390, height: 844 });
    await start(true, true);
    await expect.poll(async () => (await requests()).length).toBe(1);
    await panel.getByRole('switch', { name: 'Away Mode' }).click();
    await expect(button('Resume')).toBeVisible();
    await expect(panel).toContainText('21¢ reserved of 21¢');
    await expect(panel).toContainText(first);
    await shot('ai-paused');
    await unlink(join(home, 'interrupt-ai'));
    return;
  }
  await page.goto('/?view=map');
  await button('Heading out').click();
  await expect(panel).toContainText('Ori restarted');
  await button('Resume').click();
  await expect(panel).toContainText('Review complete', { timeout: 30000 });
  await expect(panel).toContainText('Not enough budget');
  expect(await requests()).toHaveLength(1);
  await button('End review').click();
  await start(true);
  await expect(panel).toContainText('Not enough budget');
  const analyzed = panel.locator('li').filter({ hasText: 'AI suggestion available' });
  await expect(analyzed).toHaveCount(1);
  await expect(analyzed.locator('xpath=ancestor::fieldset')).toContainText('Downloads · Arthur');
  await analyzed.getByRole('button', { name: 'File details' }).click();
  await expect(dialog).toContainText('AI suggestion: Research');
  await expect(dialog).toContainText('Modified (UTC)');
  await click('Why this?');
  await expect(dialog.locator('.away-reasons')).toBeVisible();
  await expect(dialog).toContainText('AI suggestion: Research');
  await shot('ai-result');
  await click('Close');
  await button('Turn off AI').click();
  await expect(analyzed).toHaveCount(0);
  await expect(button('End review')).toBeVisible();
  const calls = await requests();
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(calls[1]);
  for (const call of calls)
    expect(call).toEqual({
      type: expect.stringMatching(/^\.(pdf|txt)$/),
      modified_utc: downloadDay
    });
  await open(incoming);
  await expect(dialog).toContainText('Downloads / Manuals');
  await click('Reject match');
  await click('Why this?');
  await expect(dialog.locator('.away-reasons')).toBeVisible();
  await expect(dialog).not.toContainText('Manuals');
  await click('Close');
  await open(match);
  await click('Why this?');
  await expect(dialog).toContainText(`Saved from ${second}`);
  await shot('restart');
  await click('Change preference');
  await dialog.getByLabel('Suggest category').fill('Trips');
  await click('Save preference');
  await expect(dialog.locator('.away-advice')).toContainText('Your preference suggests “Trips”');
  await shot('changed');
  await click('Forget preference');
  await expect(dialog.locator('.away-reasons')).toBeVisible();
  await expect(dialog.locator('.away-advice')).not.toContainText('Trips');
  await click('Close');
  await button('End review').click();
  await start();
  await open(match);
  await expect(dialog).not.toContainText('Travel');
  await shot('forgotten');
  await click('Close');
  for (const name of [first, second]) {
    await open(name);
    await expect(dialog).toContainText('Your correction: Travel');
    await click('Close');
  }
  await open(match);
  await rename(join(home, 'Documents', match), join(home, 'retired'));
  await writeFile(join(home, 'Documents', match), 'replacement', { flag: 'wx' });
  await click('Why this?');
  await expect(dialog).toContainText('No current finding');
  await shot('replaced');
  await click('Close');
  await rename(join(home, 'Desktop'), join(home, 'disconnected'));
  await report();
  await expect(panel).toContainText('folder or manager access changed');
  await expect(panel).not.toContainText('Poster');
  await shot('revoked');
  expect(await requests()).toEqual(calls);
});
