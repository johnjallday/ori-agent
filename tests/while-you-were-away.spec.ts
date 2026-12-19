import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_AWAY_DEMO;
const step = process.env.ORI_AWAY_STEP;
const evidence = 'tasks/evidence-while-you-were-away';
const managers = ['Robin', 'Arthur', 'Drew'];
const originals = {
  'Documents/Terms.txt': 'Contract expires on 2031-03-12.',
  'Documents/Notes.md': 'Meeting notes. '.repeat(12000),
  'Downloads/Guide.pdf': 'first',
  'Downloads/Guide v2.pdf': 'second',
  'Desktop/Poster export.png': 'poster'
};
const changed = 'Changed contract. Due 2033-05-02.';

test.skip(!sandbox, 'requires scripts/e2e-away-review.sh PORT --history');
test(`While you were away · ${step}`, async ({ page, request, baseURL }) => {
  test.setTimeout(130000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(await realpath(sandbox!)).toBe(sandbox);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(sandbox!, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(await realpath(home)).toBe(home);
  const headers = { Origin: baseURL! };
  const post = async (url: string, data: object) => {
    const res = await request.post(url, { headers, data });
    expect(res.status(), await res.text()).toBe(200);
    return res.json();
  };
  const history = (review?: string) =>
    post('/api/heading-out/review', { action: 'history', review });
  const inspection = join(home, 'inspection-only');
  const forbidden: string[] = [];
  let confirmingKeep = false;
  let keeps = 0;
  page.context().on('request', r => {
    const path = new URL(r.url()).pathname;
    if (
      path === '/api/heading-out' ||
      (r.method() === 'POST' &&
        /\/(tasks|move|move-items|download-ticket|download-batch|folder-manager-look)$/.test(path))
    )
      forbidden.push(path);
    if (r.method() === 'POST' && path.endsWith('/desktop')) {
      const { action, items } = r.postDataJSON();
      if (
        confirmingKeep &&
        action === 'keep' &&
        items?.length === 1 &&
        items[0].path === 'Poster export.png'
      )
        keeps++;
      else if (action !== 'visit') forbidden.push(`${path}:${action}`);
    }
  });
  await installLocalCdn(page);
  const panel = page.locator('#homeHeadingOut');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const section = (name: string) => panel.getByRole('region', { name, exact: true });
  const picker = panel.getByRole('combobox', { name: /Review history/ });
  const shot = async (name: string, tab = page) => {
    const area = tab === page ? panel.locator('[data-panel]') : tab.locator('dialog[open]').last();
    expect(await area.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await tab.screenshot({ path: `${evidence}/${name}.png` });
  };
  const open = async (today: boolean, phone = false) => {
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 960 });
    await page.goto(phone ? '/?view=tree' : '/?view=map');
    if (today) {
      await page.locator('#personalAssistantLauncher').click();
      await page.locator('#todayAwayReview').click();
    } else await button('Heading out').click();
    await expect(picker).toBeVisible();
  };
  const start = async () => {
    await page.goto('/?view=map');
    await panel.getByRole('switch', { name: 'Away Mode' }).click();
    for (const name of managers)
      await panel.getByRole('checkbox', { name: new RegExp(name) }).check();
    await panel.getByLabel('Read contents locally for Documents').check();
    await button('Activate Away Mode').click();
    await expect(panel.getByLabel('AI category suggestions for this review')).not.toBeChecked();
    await button('Confirm this review').click();
    await expect(panel).toContainText('Review complete', { timeout: 30000 });
    await writeFile(inspection, 'guard', { flag: 'wx' });
  };
  const room = async (name: string, phone = false) => {
    const link = panel.getByRole('link', { name: `Open in ${name}` }).first();
    const path = await link.getAttribute('href');
    expect(path).toMatch(/mode=details#away\./);
    expect(path).not.toMatch(/Guide|Terms|Poster/);
    const tab = await page.context().newPage();
    await installLocalCdn(tab);
    await tab.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 960 });
    await tab.goto(path!);
    if (phone)
      await tab.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    const dialog = tab.locator('dialog.away-file');
    await expect(dialog).toBeVisible({ timeout: 15000 });
    const click = (label: string) =>
      dialog.getByRole('button', { name: label, exact: true }).click();
    return { tab, dialog, click, path };
  };
  const handled = section('Handled');
  if (step === 'report') {
    await freshGuidedHQ(request);
    for (const name of ['Documents', 'Downloads', 'Desktop']) await mkdir(join(home, name));
    for (const [path, data] of Object.entries(originals))
      await writeFile(join(home, path), data, { flag: 'wx' });
    const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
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
    await start();
    for (const phone of [false, true]) {
      await open(!phone, phone);
      await expect(panel.locator('.away-lead')).toContainText('2 decisions waiting · 5 checked');
      await expect(section('Coverage')).toContainText('1 partial');
      await shot(phone ? 'heading-phone' : 'today');
      const { tab, dialog, click } = await room('Mailroom', phone);
      await expect(dialog).toContainText('Guide v2.pdf');
      await expect(dialog).not.toContainText('Poster');
      await click('Why this?');
      await expect(dialog.locator('.away-reasons')).toContainText('recurring download');
      await shot(phone ? 'mailroom-phone' : 'mailroom', tab);
      await click('Review comparison');
      await click('Cancel');
      expect((await history()).pending).toBe(2);
      if (phone) {
        await click('Dismiss finding');
        await expect(dialog.locator('.away-followup')).toContainText('Dismissed');
        await shot('dismissed', tab);
      }
      await tab.close();
    }
    for (const today of [true, false]) {
      await open(today, today);
      await expect(handled.locator('article')).toHaveCount(1);
      await expect(handled).toContainText('Dismissed');
      await expect(panel.locator('.away-lead')).toContainText('1 decision waiting');
    }
    await button('End review').click();
    await expect(button('Activate Away Mode')).toBeVisible();
    await open(true);
    await expect(picker.locator('option')).toHaveCount(2);
    await expect(handled).toContainText('Dismissed');
    await unlink(inspection);
    await writeFile(join(home, 'Documents/Terms.txt'), changed);
    await start();
    for (const phone of [false, true]) {
      await open(true, phone);
      await expect(section('Discovered').getByText('Changed', { exact: true })).toHaveCount(1);
      await expect(handled).toContainText('Dismissed');
      const library = await room('Library', phone);
      await expect(library.dialog.getByRole('heading')).toContainText('Terms.txt');
      await library.click('Why this?');
      await library.dialog.getByRole('button', { name: 'View evidence' }).first().click();
      await expect(library.dialog.locator('blockquote')).toContainText('2033-05-02');
      await shot(phone ? 'library-phone' : 'library', library.tab);
      await library.tab.close();
      const desk = await room('Workbench', phone);
      await expect(desk.dialog).toContainText('Poster export.png');
      await expect(desk.dialog).not.toContainText('Terms.txt');
      await desk.click('Why this?');
      await shot(phone ? 'workbench-phone' : 'workbench', desk.tab);
      await desk.click('Keep on Desktop');
      const bench = desk.tab.locator('dialog.desktop-bench');
      await expect(bench.getByRole('button', { name: 'Confirm: Keep on Desktop' })).toBeVisible();
      expect((await history()).pending).toBe(1);
      if (phone) {
        confirmingKeep = true;
        await bench.getByRole('button', { name: 'Confirm: Keep on Desktop' }).click();
        await expect(bench).toContainText('Choice saved');
        confirmingKeep = false;
        expect(keeps).toBe(1);
      } else await bench.getByRole('button', { name: 'Cancel' }).click();
      await desk.tab.close();
    }
    await open(false);
    await expect(handled).toContainText('Kept on Desktop');
    await expect(panel.locator('.away-lead')).toContainText('No decisions waiting');
    await shot('quiet');
  } else {
    await open(true, true);
    const reviews = (await history()).history;
    expect(reviews).toHaveLength(2);
    for (const [i, review] of reviews.entries()) {
      expect(review.started && review.ended && review.outcome).toBe('complete');
      await picker.selectOption(review.id);
      await expect(section('Coverage')).toContainText(
        i ? '2 of 2 checked · 0 reused' : '2 of 2 checked · 2 reused'
      );
      await expect(handled.locator('article')).toHaveCount(2);
      await expect(handled).toContainText('Dismissed');
      await expect(handled).toContainText('Kept on Desktop');
      await shot(`history-${i}`);
    }
    await button('Latest report').click();
    const oldDoc = await panel
      .getByRole('link', { name: 'Open in Library' })
      .first()
      .getAttribute('href');
    const pair = await room('Mailroom');
    await pair.click('Forget this file');
    await pair.click('Forget findings');
    await expect(pair.dialog).toContainText('Findings forgotten');
    await pair.tab.close();
    await rename(join(home, 'Documents'), join(home, 'revoked'));
    await open(false);
    await expect(section('Coverage')).toContainText('folder or manager access changed');
    await expect(handled).not.toContainText('Guide');
    await shot('revoked');
    for (const review of reviews) {
      const data = JSON.stringify(await history(review.id));
      expect(data).not.toMatch(/Terms.txt|2033-05-02|2031-03-12|Possible copy|Dismissed/);
    }
    for (const old of [pair.path, oldDoc]) {
      await page.goto(old!);
      const detail = page.locator('dialog.away-file');
      await expect(detail).toContainText('No current finding', { timeout: 15000 });
      await expect(detail).not.toContainText(/Terms.txt|Guide|2033-05-02/);
    }
  }
  expect(forbidden).toEqual([]);
  for (const [path, text] of Object.entries(originals)) {
    const current = step === 'restart' ? path.replace('Documents/', 'revoked/') : path;
    expect(await readFile(join(home, current), 'utf8')).toBe(
      path.endsWith('Terms.txt') ? changed : text
    );
  }
  for (const path of ['requests.jsonl', 'unexpected-read'])
    await expect(readFile(join(home, path))).rejects.toMatchObject({ code: 'ENOENT' });
});
