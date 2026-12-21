import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_AWAY_DEMO;
const step = process.env.ORI_AWAY_STEP;
const evidence = 'tasks/evidence-connected-discoveries';
const originals = {
  'Documents/Oak estimate.txt': 'Estimate. Project: OAK-413.',
  'Downloads/Oak invoice.txt': 'Invoice. Reference: OAK-413.',
  'Desktop/Oak floor plan.txt': 'Floor plan. Ref: OAK-413.',
  'Desktop/Oak estimate.txt': 'Estimate. Project: OAK-914.'
};
const names = ['Documents', 'Downloads', 'Desktop'];
const managers = ['Robin', 'Arthur', 'Drew'];

test.skip(!sandbox, 'requires scripts/e2e-away-review.sh PORT --connections');
test(`Connected discoveries · ${step}`, async ({ page, request, baseURL }) => {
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
  const assistant = async () =>
    (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  const ownership = async () => {
    const workspaces = (await (await request.get('/api/workspaces')).json()).folders;
    const memory =
      (await (await request.get('/api/personal-assistant/knowledge')).json()).items || [];
    return {
      projects: workspaces.map(w => [w.id, w.project_path || '']).sort(),
      approved: memory.filter(item => item.state === 'approved')
    };
  };
  let baseline: Awaited<ReturnType<typeof ownership>>;
  const forbidden: string[] = [];
  page.context().on('request', r => {
    const path = new URL(r.url()).pathname;
    if (
      r.method() === 'POST' &&
      /\/(projects|memory|knowledge|move|move-items|chat|heading-out)$/.test(path)
    )
      forbidden.push(path);
  });
  await installLocalCdn(page);
  const panel = page.locator('#homeHeadingOut');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const picker = panel.getByRole('combobox', { name: /Review history/ });
  const options = panel.locator('.away-sharing');
  const card = panel.locator('.away-connection');
  const shot = async (name: string) => {
    expect(
      await panel.locator('[data-panel]').evaluate(el => el.scrollWidth <= el.clientWidth + 1)
    ).toBe(true);
    if (await card.count()) await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: `${evidence}/${name}.png` });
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
    for (const [i, name] of names.entries()) {
      await panel.getByRole('checkbox', { name: new RegExp(managers[i]) }).check();
      await panel.getByLabel(`Read contents locally for ${name}`).check();
    }
    await button('Activate Away Mode').click();
    await expect(panel.getByLabel('AI category suggestions for this review')).not.toBeChecked();
    await button('Confirm this review').click();
    await expect(panel).toContainText('Review complete', { timeout: 30000 });
  };
  const share = async (folders: string[], filenames = false) => {
    await options.locator('summary').click();
    for (const name of folders) {
      const field = options.getByLabel(`Project or reference numbers from ${name}`);
      await expect(field).not.toBeChecked();
      await field.check();
      await options.getByLabel(`Document categories from ${name}`).check();
      const filename = options.getByLabel(`Filenames from ${name}`);
      await expect(filename).not.toBeChecked();
      if (filenames) await filename.check();
    }
    await button('Preview sharing').click();
    await expect(options).toContainText('What Atlas');
    await shot(`preview-${folders[0]}${filenames ? '-names' : ''}`);
    await button('Confirm sharing').click();
    await expect(options).toContainText(`Shared: ${folders[0]}`);
  };
  const citation = async (room: string, phone = false) => {
    const link = card.getByRole('link', { name: `Open in ${room}` });
    const url = await link.getAttribute('href');
    expect(url).not.toMatch(/OAK|\.txt|invoice|estimate/);
    const tab = await page.context().newPage();
    await installLocalCdn(tab);
    await tab.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 960 });
    await tab.goto(url!);
    const dialog = tab.locator('dialog.away-file');
    const [filename, quote] = {
      Library: ['Oak estimate.txt', 'Project: OAK-413'],
      Mailroom: ['Oak invoice.txt', 'Reference: OAK-413'],
      Workbench: ['Oak floor plan.txt', 'Ref: OAK-413']
    }[room]!;
    await expect(dialog.locator('header')).toContainText(`${room} · Away findings`, {
      timeout: 15000
    });
    await expect(dialog.getByRole('heading')).toHaveText(filename);
    await expect(dialog.locator('blockquote')).toContainText('Passage 1');
    await expect(dialog.locator('blockquote p')).toHaveText(quote);
    await expect(dialog).not.toContainText('OAK-914');
    await tab.screenshot({ path: `${evidence}/${room}${phone ? '-phone' : ''}.png` });
    return { tab, dialog, url };
  };
  const denied = async (url: string) => {
    const tab = await page.context().newPage();
    await installLocalCdn(tab);
    await tab.goto(url);
    const dialog = tab.locator('dialog.away-file');
    await expect(dialog).toContainText('No current finding', { timeout: 15000 });
    await expect(dialog).not.toContainText(/OAK-413|invoice|plan.txt|estimate.txt/);
    await tab.close();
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
    baseline = await ownership();
    await start();
    await writeFile(join(home, 'inspection-only'), 'guard', { flag: 'wx' });
    await open(true);
    expect((await history()).discovery.shared).toBeUndefined();
    await expect(card).toHaveCount(0);
    await expect(panel).toContainText('4 current references');
    await button('View discovered references').click();
    const explorer = page.getByRole('dialog', { name: 'Reference Explorer' });
    await expect(explorer).toContainText('OAK-914');
    await explorer.getByRole('button', { name: 'Close', exact: true }).click();
    await shot('sharing-off');
    await share(['Documents', 'Downloads']);
    await expect(card).toHaveCount(1);
    await card.locator('summary').click();
    await expect(card).toContainText('OAK-413');
    await expect(card.locator('article')).toHaveCount(2);
    await expect(card).not.toContainText(/Desktop|\.txt|OAK-914/);
    await shot('pair');
    expect(Object.keys((await history()).discovery.shared)).toEqual(['documents', 'downloads']);
    await share(['Desktop']);
    await card.locator('summary').click();
    await expect(card.locator('article')).toHaveCount(3);
    await expect(card).not.toContainText(/\.txt|OAK-914/);
    await shot('three');
    for (const room of ['Library', 'Mailroom', 'Workbench']) {
      const { tab } = await citation(room, room === 'Workbench');
      await tab.close();
    }
    await button('Confirm connection').click();
    await expect(card).toContainText('Confirmed connection');
    await shot('confirmed');
    await button('End review').click();
    await expect(button('Activate Away Mode')).toBeVisible();
  } else {
    baseline = await ownership();
    await open(false, true);
    const first = (await history()).review;
    await picker.selectOption(first);
    await expect(card).toContainText('Confirmed connection');
    await shot('confirmed-history-phone');
    await card.locator('summary').click();
    const oldMail = await card.getByRole('link', { name: 'Open in Mailroom' }).getAttribute('href');
    await post('/api/personal-assistant/pause', { if_version: (await assistant()).state_version });
    await button('Not related').click();
    await expect(panel).toContainText('The review changed');
    await button('Check again').click();
    await expect(options).toContainText('Sharing unavailable');
    await expect(panel).toContainText('4 current references');
    await expect(card).toHaveCount(0);
    await expect(panel.getByRole('region', { name: 'Coverage' })).toContainText('2 of 2 checked');
    await shot('paused');
    await denied(oldMail!);
    await post('/api/personal-assistant/resume', { if_version: (await assistant()).state_version });
    await open(false, true);
    await expect(card).toContainText('Confirmed connection');
    // Hold a real, pre-withdrawal response while a second tab withdraws.
    // It must not repaint the old card when delivered out of order.
    const second = await page.context().newPage();
    await installLocalCdn(second);
    await second.goto('/?view=map');
    await second.getByRole('button', { name: 'Heading out', exact: true }).click();
    await second.locator('.away-sharing summary').click();
    let release!: () => void;
    const unblock = new Promise<void>(resolve => {
      release = resolve;
    });
    let received!: () => void;
    const held = new Promise<void>(resolve => {
      received = resolve;
    });
    await page.route('**/api/heading-out/review', async route => {
      if (route.request().postDataJSON().action !== 'history') return route.continue();
      const response = await route.fetch();
      received();
      await unblock;
      await route.fulfill({ response });
    });
    await button('Refresh').click();
    await held;
    await second.getByRole('button', { name: 'Withdraw Downloads' }).click();
    await expect(second.locator('.away-connection')).toContainText('Possible connection');
    release();
    await expect(card).toContainText('Possible connection');
    await page.unroute('**/api/heading-out/review');
    await second.close();
    await expect(options).not.toContainText('Shared: Downloads');
    expect(Object.keys((await history()).discovery.shared)).toEqual(['desktop', 'documents']);
    await expect(card).toContainText('Possible connection');
    await expect(card).not.toContainText(/Downloads|invoice/);
    await expect(card.locator('article')).toHaveCount(2);
    await card.locator('summary').click();
    await shot('withdraw-phone');
    await denied(oldMail!);
    await open(true);
    await expect(card).not.toContainText(/Downloads|invoice/);
    await picker.selectOption(first);
    await expect(card.locator('article')).toHaveCount(2);
    await card.locator('summary').click();
    const oldDesk = await card
      .getByRole('link', { name: 'Open in Workbench' })
      .getAttribute('href');
    const doc = await citation('Library', true);
    await doc.dialog.getByRole('button', { name: 'Forget this file' }).click();
    await doc.dialog.getByRole('button', { name: 'Forget findings' }).click();
    await expect(doc.dialog).toContainText('Findings forgotten');
    await doc.tab.close();
    await expect(card).toHaveCount(0);
    await expect(panel.locator('.away-lead')).toContainText('No decisions waiting · 4 checked');
    await expect(panel).toContainText('3 current references');
    await shot('forgotten');
    for (const review of [undefined, first])
      expect((await history(review)).discovery.connections).toBeUndefined();
    await denied(oldDesk!);
    await denied(doc.url!);
    expect(await ownership()).toEqual(baseline);

    // A separate awkward-case review: don't disturb the originals. Replace
    // just a disposable fourth candidate under the same name and reference.
    const copy = join(home, 'Desktop', 'Working copy.txt');
    const guard = join(home, 'inspection-only');
    await writeFile(copy, 'Reference: OAK-413', { flag: 'wx' });
    await unlink(guard);
    await start();
    await writeFile(guard, 'guard', { flag: 'wx' });
    await open(false);
    await share(names, true);
    await card.locator('summary').click();
    await expect(card.locator('article')).toHaveCount(4);
    const copyLink = await card
      .locator('article', { hasText: 'Working copy.txt' })
      .locator('a')
      .getAttribute('href');
    await rename(copy, join(home, 'saved-copy'));
    await writeFile(copy, 'Replacement. Reference: OAK-413', { flag: 'wx' });
    await button('Confirm connection').click();
    await expect(panel).toContainText('The review changed');
    await denied(copyLink!);
    await button('Check again').click();
    await expect(card.locator('article')).toHaveCount(3);
    await expect(card).not.toContainText('Working copy');
    await shot('replacement');
    await card.locator('summary').click();
    const correction = await citation('Mailroom');
    const category = correction.dialog.locator('article', { hasText: 'Possible category' });
    await category.getByRole('button', { name: 'Correct', exact: true }).click();
    await category.getByRole('textbox').fill('Survey');
    await category.getByRole('button', { name: 'Save correction' }).click();
    await expect(correction.dialog).toContainText('Category updated');
    await correction.tab.close();
    await expect(card).toContainText('Survey');

    const hq = (await assistant()).hq_workspace_id;
    const temporary = (await history()).folders.find(f => f.key === 'desktop').workspace;
    await post('/api/personal-hq/replace', { workspace_id: temporary });
    await button('Refresh').click();
    await expect(options).toContainText('Sharing unavailable');
    await expect(card).toHaveCount(0);
    await shot('changed-hq');
    await post('/api/personal-hq/replace', { workspace_id: hq });
    await open(true, true);
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await expect(card).toContainText('Possible connection');
    await card.getByRole('button', { name: 'Edit', exact: true }).click();
    await shot('edit-phone-dark');
    await button('Remove Desktop').click();
    await expect(card.locator('article')).toHaveCount(2);
    await expect(card).not.toContainText('Desktop');
    await button('Not related').click();
    await expect(options).toBeVisible();
    await expect(card).toHaveCount(0);
    await shot('rejected-phone-dark');
    await button('End review').click();
    await expect(button('Activate Away Mode')).toBeVisible();
    await unlink(copy);
    await unlink(guard);
    await start();
    await writeFile(guard, 'guard', { flag: 'wx' });
    await open(false);
    await share(names);
    await expect(card).toHaveCount(0);
    await expect(panel.getByRole('region', { name: 'Coverage' })).toContainText(
      '2 of 2 checked · 2 reused'
    );
    await shot('quiet-repeat');
  }
  expect(await ownership()).toEqual(baseline);
  await expect(readFile(join(home, 'Ori Workspaces', 'my-hq', 'MEMORY.md'))).rejects.toMatchObject({
    code: 'ENOENT'
  });
  expect(forbidden).toEqual([]);
  for (const [path, data] of Object.entries(originals))
    expect(await readFile(join(home, path), 'utf8')).toBe(data);
  for (const path of ['requests.jsonl', 'unexpected-read'])
    await expect(readFile(join(home, path))).rejects.toMatchObject({ code: 'ENOENT' });
});
