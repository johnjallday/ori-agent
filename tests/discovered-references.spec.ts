import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_AWAY_DEMO;
const step = process.env.ORI_AWAY_STEP;
const evidence = 'tasks/evidence-discovered-references';
const originals = {
  'Documents/Oak estimate.txt': 'Estimate. Project: OAK-413. Private terms.',
  'Downloads/Oak invoice.txt': 'Invoice. Reference: OAK-413. Private amount.',
  'Desktop/Oak floor plan.txt': 'Floor plan. Project: OAK-914.'
};
const names = ['Documents', 'Downloads', 'Desktop'];
const managers = ['Robin', 'Arthur', 'Drew'];

test.skip(!sandbox, 'requires scripts/e2e-away-review.sh PORT --references');
test(`Discovered references · ${step}`, async ({ page, request, baseURL }) => {
  test.setTimeout(120000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(await realpath(sandbox!)).toBe(sandbox);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(sandbox!, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(await realpath(home)).toBe(home);
  const guard = join(home, 'inspection-only');
  const post = async (url: string, data: object) => {
    const result = await request.post(url, { headers: { Origin: baseURL! }, data });
    expect(result.status(), await result.text()).toBe(200);
    return result.json();
  };
  const history = (review?: string) =>
    post('/api/heading-out/review', { action: 'history', review });
  let citations = 0;
  page.on('request', r => {
    if (
      r.url().endsWith('/api/heading-out/review') &&
      r.postDataJSON()?.file?.source === 'reference'
    )
      citations++;
  });
  const panel = page.locator('#homeHeadingOut');
  const explorer = page.getByRole('dialog', { name: 'Reference Explorer' });
  const entry = panel.getByRole('button', { name: 'View discovered references' });
  const search = explorer.getByRole('searchbox');
  const scope = explorer.getByRole('combobox', { name: 'Workspace' });
  const rows = explorer.locator('.reference-row');
  const card = explorer.locator('.away-connection');
  const sharing = explorer.locator('.away-sharing');
  const tab = (name: string) => explorer.getByRole('tab', { name, exact: true });
  const click = (name: string) => explorer.getByRole('button', { name, exact: true }).click();
  const shot = async (name: string) => {
    for (const region of [explorer, explorer.locator('.reference-results')])
      expect(await region.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `${evidence}/${name}.png` });
  };
  await installLocalCdn(page);
  const start = async (read = true, included = names, watch = false) => {
    await page.goto('/?view=map');
    await panel.getByRole('switch', { name: 'Away Mode' }).click();
    for (const [i, name] of names.entries()) {
      if (!included.includes(name)) continue;
      await panel.getByRole('checkbox', { name: new RegExp(managers[i]) }).check();
      if (read) await panel.getByLabel(`Read contents locally for ${name}`).check();
    }
    await panel.getByRole('button', { name: 'Activate Away Mode' }).click();
    await expect(panel.getByLabel('AI category suggestions for this review')).not.toBeChecked();
    const pressure = join(home, 'simulate-pressure');
    if (watch) await writeFile(pressure, 'high', { flag: 'wx' });
    await panel.getByRole('button', { name: 'Confirm this review' }).click();
    if (watch) {
      await entry.click();
      await expect(explorer).toContainText('0 current references · Incomplete review');
      await unlink(pressure);
      await expect(rows).toHaveCount(3, { timeout: 30000 });
      await click('Close');
      await expect(entry).toBeFocused();
    }
    await expect(panel).toContainText('Review complete', { timeout: 30000 });
    await writeFile(guard, 'guard', { flag: 'wx' });
  };
  const denied = async (url: string) => {
    const popup = await page.context().newPage();
    await installLocalCdn(popup);
    await popup.goto(url);
    const detail = popup.locator('dialog.away-file');
    await expect(detail).toContainText('No current finding', { timeout: 15000 });
    await expect(detail).not.toContainText(/OAK|invoice|estimate/);
    await popup.close();
  };
  const open = async (phone = false) => {
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 960 });
    await page.goto(phone ? '/?view=tree' : '/?view=map');
    if (phone) await panel.getByRole('button', { name: 'Heading out', exact: true }).click();
    else {
      await page.locator('#personalAssistantLauncher').click();
      await page.locator('#todayAwayReview').click();
    }
    await expect(panel).toContainText('3 current references');
    if (phone) {
      const id = (await history()).review;
      await panel.getByRole('combobox', { name: /Review history/ }).selectOption(id);
      await expect(panel).toContainText('Coverage as reviewed');
    }
    await entry.focus();
    await page.keyboard.press('Enter');
    await expect(search).toBeFocused();
    await expect(tab('References')).toHaveAttribute('aria-selected', 'true');
    await expect(rows).toHaveCount(3);
  };
  if (step === 'report') {
    await freshGuidedHQ(request);
    for (const name of names) await mkdir(join(home, name));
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
    await start(true, names, true);
    await open();
    await expect(explorer).not.toContainText(/Private amount|Reference: OAK|Possible connection/);
    await expect(explorer).toContainText('Private to you');
    await shot('references-light');
    await search.fill('no matches');
    await expect(explorer).toContainText('No references match');
    await shot('empty-filters');
    await search.fill('floor PLAN');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('OAK-914');
    await click('Clear filters');
    await expect(search).toBeFocused();
    await expect(rows).toHaveCount(3);
    await search.fill('OAK-413');
    await expect(rows).toHaveCount(2);
    await scope.selectOption('downloads');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Oak invoice.txt');
    await shot('downloads-only');
    expect(citations).toBe(0);
    await rows.press('Enter');
    const quote = explorer.locator('blockquote');
    await expect(quote).toHaveText('Reference: OAK-413');
    await expect(quote).toBeFocused();
    expect(citations).toBe(1);
    await expect(explorer).toContainText('Oak invoice.txt');
    await expect(explorer).toContainText('Downloads · Mailroom · Passage 1');
    await expect(explorer).not.toContainText(/Private amount|estimate.txt|floor plan/);
    const url = await explorer.getByRole('link', { name: /Open in Mailroom/ }).getAttribute('href');
    expect(url).toMatch(/mode=details#away\.downloads\./);
    expect(url).not.toMatch(/OAK|\.txt|invoice/);
    await shot('invoice-evidence');
    await click('← Back to references');
    await expect(rows).toBeFocused();
    await expect(scope).toHaveValue('downloads');
    await expect(search).toHaveValue('OAK-413');
    await tab('References').press('ArrowRight');
    await expect(tab('Connections')).toBeFocused();
    await expect(explorer.locator('.away-sharing')).toBeVisible();
    await expect(explorer.locator('.away-connection')).toHaveCount(0);
    await page.keyboard.press('ArrowLeft');
    await expect(rows).toHaveCount(1);
    await expect(scope).toHaveValue('downloads');
    await expect(search).toHaveValue('OAK-413');
    expect((await history()).discovery.shared).toBeUndefined();
    // Escape while the old opener has been removed by an in-flight refresh.
    const refreshing = page.waitForRequest(
      r => r.url().endsWith('/api/heading-out/review') && r.postDataJSON().action === 'history'
    );
    await click('Refresh');
    await refreshing;
    await page.keyboard.press('Escape');
    await expect(entry).toBeFocused();
    await entry.click();
    await click('Review sharing');
    for (const name of ['Documents', 'Downloads']) {
      await sharing.getByLabel(`Project or reference numbers from ${name}`).check();
      await sharing.getByLabel(`Document categories from ${name}`).check();
      await expect(sharing.getByLabel(`Filenames from ${name}`)).not.toBeChecked();
    }
    await click('Preview sharing');
    const preview = sharing.locator('.sharing-preview');
    await expect(preview).toContainText('What Atlas · Personal Assistant in My HQ may see');
    await expect(preview).toContainText('Downloads · labeled references, categories');
    await expect(preview).not.toContainText(/Desktop|filenames|\.txt/);
    expect((await history()).discovery.shared).toBeUndefined();
    await shot('preview');
    await click('Confirm sharing');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('Possible connection · OAK-413');
    await card.locator('summary').click();
    await expect(card.locator('article')).toHaveCount(2);
    await expect(card).not.toContainText(/Desktop|OAK-914|\.txt/);
    await shot('possible-pair');
    await click('Confirm connection');
    await expect(card).toContainText('Confirmed connection');
    await shot('confirmed');
    await click('Close');
    await panel.getByRole('button', { name: 'End review' }).click();
    await expect(panel.getByRole('button', { name: 'Activate Away Mode' })).toBeVisible();
  } else {
    await open(true);
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await shot('phone-dark');
    await rows.filter({ hasText: 'Oak floor plan' }).click();
    await expect(explorer.locator('blockquote')).toHaveText('Project: OAK-914');
    await shot('evidence-phone-dark');
    await tab('Connections').click();
    await expect(card).toContainText('Confirmed connection · OAK-413');
    await card.locator('summary').click();
    const old = await card.getByRole('link', { name: /Open in Mailroom/ }).getAttribute('href');
    await shot('confirmed-history');

    // A late response must not restore a withdrawn connection in a second explorer.
    const second = await page.context().newPage();
    await installLocalCdn(second);
    await second.goto('/?view=map');
    await second.getByRole('button', { name: 'Heading out', exact: true }).click();
    await second.getByRole('button', { name: 'View discovered references' }).click();
    const other = second.getByRole('dialog', { name: 'Reference Explorer' });
    await other.getByRole('tab', { name: 'Connections' }).click();
    await expect(other).toContainText('Confirmed connection');
    let release!: () => void;
    let ready!: () => void;
    const held = new Promise<void>(resolve => {
      ready = resolve;
    });
    const unblock = new Promise<void>(resolve => {
      release = resolve;
    });
    let intercept = true;
    await second.route('**/api/heading-out/review', async route => {
      if (!intercept || route.request().postDataJSON().action !== 'connections')
        return route.continue();
      intercept = false;
      const response = await route.fetch();
      ready();
      await unblock;
      await route.fulfill({ response });
    });
    await other.getByRole('button', { name: 'Refresh', exact: true }).click();
    await held;
    await sharing.locator('summary').click();
    await click('Withdraw Downloads');
    await expect(explorer).toContainText('Sharing with Atlas · Documents');
    await expect(card).toHaveCount(0);
    await expect(panel.locator('.away-connection')).toHaveCount(0);
    await expect(other).toContainText('Sharing with Atlas · Documents');
    const delivered = second.waitForResponse(
      res =>
        res.url().endsWith('/api/heading-out/review') &&
        res.request().postDataJSON().action === 'connections'
    );
    release();
    await (await delivered).finished();
    await expect(other.locator('.away-connection')).toHaveCount(0);
    await second.close();
    await shot('withdrawn');
    await denied(old!);
    await tab('References').click();
    await expect(rows).toHaveCount(3);
    await rows.filter({ hasText: 'Oak invoice' }).click();
    await expect(explorer.locator('blockquote')).toHaveText('Reference: OAK-413');
    const privateURL = await explorer
      .getByRole('link', { name: /Open in Mailroom/ })
      .getAttribute('href');
    expect(privateURL).not.toBe(old);
    await click('File details');
    const file = page.locator('dialog.away-file');
    await expect(file).toContainText('Oak invoice.txt');
    const category = file.locator('article', { hasText: 'Possible category' });
    await category.getByRole('button', { name: 'Correct', exact: true }).click();
    await category.getByRole('textbox').fill('Unsaved draft');
    const refreshed = page.waitForResponse(
      r =>
        r.url().endsWith('/api/heading-out/review') &&
        r.request().postDataJSON().action === 'references'
    );
    await page.evaluate(() => {
      const other = new BroadcastChannel('ori-away-reviews');
      other.postMessage('changed');
      other.close();
    });
    await refreshed;
    await expect(category.getByRole('textbox')).toHaveValue('Unsaved draft');
    await category.getByRole('button', { name: 'Cancel', exact: true }).click();
    await file.getByRole('button', { name: 'Forget this file' }).click();
    await file.getByRole('button', { name: 'Forget findings' }).click();
    await expect(file).toContainText('Findings forgotten');
    await file.getByRole('button', { name: 'Close' }).click();
    await expect(rows).toHaveCount(2);
    await expect(explorer).not.toContainText('Oak invoice');
    await expect(panel).toContainText('2 current references');
    await expect(panel.locator('.away-lead')).toContainText('3 checked');
    await shot('forgotten');
    await denied(privateURL!);
    const assistant = async () =>
      (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
    await post('/api/personal-assistant/pause', { if_version: (await assistant()).state_version });
    await tab('Connections').click();
    await expect(explorer).toContainText('Sharing unavailable');
    await shot('assistant-unavailable');
    await tab('References').click();
    await rows.filter({ hasText: 'estimate' }).click();
    await expect(explorer.locator('blockquote')).toHaveText('Project: OAK-413');
    await post('/api/personal-assistant/resume', { if_version: (await assistant()).state_version });
    await click('Close');
    await expect(entry).toBeFocused();

    // A later review has more than one report page and explorer page. The
    // last workspace must be searchable before turning either page.
    const first = (await history()).review;
    for (let i = 0; i < 34; i++) {
      const text = `Ref: BOOK-${100 + i}. ` + (i ? 'Note.' : 'More text. '.repeat(20000));
      await writeFile(join(home, 'Documents', `Binder ${i}.txt`), text, { flag: 'wx' });
    }
    await unlink(guard);
    await start();
    await expect(panel).toContainText('37 current references · Incomplete review');
    await expect(panel.getByRole('region', { name: 'Coverage' })).toContainText('1 partial');
    expect((await history(first)).references.count).toBe(2);
    await entry.click();
    await expect(rows).toHaveCount(32);
    await expect(explorer).not.toContainText('Oak floor plan');
    await search.fill('floor plan');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('OAK-914');
    await click('Clear filters');
    await click('More references');
    await expect(rows).toHaveCount(5);
    await shot('partial-last-page');
    await click('Previous references');
    await expect(rows).toHaveCount(32);
    await search.fill('BOOK-111');
    await expect(rows).toHaveCount(1);
    const copy = join(home, 'Documents', 'Binder 11.txt');
    await rename(copy, join(home, 'original-binder'));
    await writeFile(copy, 'Replacement. Ref: BOOK-111.', { flag: 'wx' });
    await rows.click();
    await expect(explorer).toContainText('No current finding');
    await expect(explorer.locator('blockquote, a')).toHaveCount(0);
    await shot('replacement-refused');
    await click('Refresh references');
    await expect(explorer).toContainText('No references match');
    await expect(panel).toContainText('36 current references');
    await click('Close');
    await expect(entry).toBeFocused();
    // Change outside Ori without any notification. A successful explorer
    // read must invalidate the old report too, not just failed inspections.
    await rename(join(home, 'Documents', 'Binder 12.txt'), join(home, 'saved-binder'));
    await entry.click();
    await expect(explorer).toContainText('35 current references');
    await click('Close');
    await expect(entry).toBeFocused();
    await expect(panel).toContainText('35 current references');
    const end = async () => {
      await panel.getByRole('button', { name: 'End review' }).click();
      await expect(panel.getByRole('button', { name: 'Activate Away Mode' })).toBeVisible();
      await unlink(guard);
    };
    await end();
    await start(true, ['Desktop']);
    await entry.click();
    await expect(rows).toHaveCount(1);
    await rows.click();
    await click('File details');
    await file.getByRole('button', { name: 'Forget this file' }).click();
    await file.getByRole('button', { name: 'Forget findings' }).click();
    await expect(file).toContainText('Findings forgotten');
    await file.getByRole('button', { name: 'Close' }).click();
    await expect(explorer).toContainText('No current references found');
    await shot('empty-current');
    await click('Close');
    await end();
    await start(false);
    await entry.click();
    await expect(explorer).toContainText('No text approved');
    await expect(rows).toHaveCount(0);
    await shot('metadata-only');
    await click('Close');
    expect((await history(first)).references.count).toBe(0);
  }
  for (const [path, data] of Object.entries(originals))
    expect(await readFile(join(home, path), 'utf8')).toBe(data);
  for (const path of ['requests.jsonl', 'unexpected-read'])
    await expect(readFile(join(home, path))).rejects.toMatchObject({ code: 'ENOENT' });
});
