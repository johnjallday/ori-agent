import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_AWAY_DEMO;
const evidence = 'tasks/evidence-file-understanding';
const step = process.env.ORI_AWAY_STEP || 'edit';
const managers = ['Robin', 'Arthur', 'Drew'];
const rooms = {
  documents: ['Documents', 'Oak estimate.pdf'],
  downloads: ['Downloads', 'Handbook (1).pdf'],
  desktop: ['Desktop', 'Poster export.png']
};

test.skip(!sandbox, 'requires an isolated split-profile wt demo');
test(`File understanding · ${step}`, async ({ page, request, baseURL }) => {
  test.setTimeout(120000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(await realpath(sandbox!)).toBe(sandbox);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(sandbox!, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(await realpath(home)).toBe(home);
  const headers = { Origin: baseURL! };
  const endpoint = '/api/heading-out/review';
  const view = async () =>
    (await request.post(endpoint, { headers, data: { action: 'view' } })).json();
  await installLocalCdn(page);
  const panel = page.locator('#homeHeadingOut');
  const dialog = page.locator('dialog.away-file');
  const shot = async (name: string) => {
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `${evidence}/${name}.png` });
  };
  const close = async () => dialog.getByRole('button', { name: 'Close', exact: true }).click();
  const expiry = async () => {
    const date = dialog.locator('article').filter({ hasText: '2031-03-12 · page 2' });
    await date.getByRole('button', { name: 'View evidence' }).click();
    const quote = date.locator('blockquote');
    await expect(quote).toContainText('PDF page 2');
    await expect(quote).toContainText('Offer terms. Expires on 2031-03-12. Delivery included.');
  };
  const report = async () => {
    await page.goto('/?view=map');
    await panel.getByRole('button', { name: 'Heading out' }).click();
  };
  const fromReport = async (name: string) => {
    await panel
      .locator('li')
      .filter({ has: page.locator('bdi', { hasText: name }) })
      .getByRole('button', { name: 'File details' })
      .click();
    await expect(dialog.getByRole('heading', { name })).toBeVisible();
  };
  const fromRoom = async (key: string, name: string) => {
    const folder = (await view()).folders.find(f => f.key === key);
    await page.goto(`/workspaces/${folder.slug}?mode=details`);
    const open = page.locator(`[data-interior="${key}"] [data-interior-action="open"]`);
    if (key === 'downloads') {
      await expect(open).toHaveText('Show incoming files');
      await open.click();
      await expect(open).toHaveText('Review inbox');
    }
    await open.click();
    await page.getByRole('button', { name: 'Away findings', exact: true }).click();
    await dialog.getByRole('button', { name, exact: false }).click();
    await expect(dialog.getByRole('heading', { name })).toBeVisible();
  };
  const estimate = join(home, 'Documents', rooms.documents[1]);
  if (step === 'restart') {
    await fromRoom('documents', rooms.documents[1]);
    await expect(dialog).toContainText('Your correction: Garden budget');
    await expect(dialog).toContainText('Observed: estimate');
    await expiry();
    await shot('restarted');
    await close();
    await fromRoom('downloads', 'Handbook.pdf');
    await expect(dialog).not.toContainText('Handbook (1).pdf');
    await close();
    await report();
    await expect(panel).toContainText('Your category: Garden budget');
    await expect(panel).not.toContainText('Possible copy or version');
    await fromReport(rooms.documents[1]);
    const old = await readFile(estimate);
    await rename(estimate, join(home, 'old.pdf'));
    await writeFile(estimate, old, { flag: 'wx' });
    await dialog.getByRole('button', { name: 'View evidence' }).first().click();
    await expect(dialog).toContainText('No current finding');
    await expect(dialog).not.toContainText('Garden budget');
    await expect(dialog).not.toContainText('2031-03-12');
    await shot('replaced');
    await close();
    await rename(join(home, 'Desktop'), join(home, 'revoked'));
    await report();
    await expect(panel).toContainText('Skipped · folder or manager access changed');
    await expect(panel).not.toContainText('Garden budget');
    await expect(panel).not.toContainText('Poster');
    await expect(panel).not.toContainText('2031-03-12');
    await expect(panel).not.toContainText('Oak estimate.pdf');
    await panel.getByText(/Skipped · folder or manager/).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${evidence}/revoked.png` });
    await fromReport('Bench notes.txt');
    await dialog.getByRole('button', { name: 'Forget this file' }).click();
    await dialog.getByRole('button', { name: 'Forget findings' }).click();
    await expect(dialog).toContainText('Findings forgotten');
    await shot('forgotten');
    await close();
    await expect(panel).toContainText('While you were away');
    await expect(panel).not.toContainText('Bench notes.txt');
    const docs = (await view()).folders[0];
    await page.goto(`/workspaces/${docs.slug}?mode=details`);
    await page.locator('[data-interior="documents"] [data-interior-action="open"]').click();
    await page.getByRole('button', { name: 'Away findings', exact: true }).click();
    await expect(dialog).toContainText('Skipped · file changed');
    await expect(dialog).not.toContainText('Garden budget');
    await expect(dialog).not.toContainText('Bench notes.txt');
    expect(await readFile(join(home, 'Documents/Bench notes.txt'), 'utf8')).toBe(
      'Working notes. Ref: OAK-413.'
    );
    expect(await readFile(estimate)).toEqual(old);
    await close();
    await report();
    await panel.getByRole('button', { name: 'End review', exact: true }).click();
    await panel.getByRole('button', { name: 'Inspect saved records' }).click();
    await expect(panel).toContainText('Long.md');
    // An independent client changes the saved records while the report is open.
    const file = { key: 'documents', workspace: docs.workspace };
    const list = await (
      await request.post(endpoint, { headers, data: { action: 'file', file } })
    ).json();
    const ref = list.folders[0].findings.find(d => d.path === 'Long.md').ref;
    const forget = await request.post(endpoint, {
      headers,
      data: {
        action: 'file',
        revision: list.revision,
        file: { ...file, ref, edit: { action: 'forget' } }
      }
    });
    expect(forget.ok()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(panel).toContainText('Saved Away records');
    await expect(panel).not.toContainText('Long.md');
    // A filesystem permission change does not advance the Away revision.
    await expect(panel).toContainText('Broken.pdf');
    await rename(join(home, 'Documents'), join(home, 'documents-revoked'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(panel).not.toContainText('Broken.pdf');
    await expect(panel).toContainText('Saved Away records');
    return;
  }
  await freshGuidedHQ(request);
  for (const [name] of Object.values(rooms)) await mkdir(join(home, name));
  await page.setContent(
    '<p>Oak estimate for a garden bench. Project: OAK-413.</p><p style="break-before: page">Offer terms. Expires on 2031-03-12. Delivery included.</p>'
  );
  const pdf = await page.pdf();
  for (const [path, bytes] of Object.entries({
    'Documents/Oak estimate.pdf': pdf,
    'Documents/Bench notes.txt': 'Working notes. Ref: OAK-413.',
    'Documents/Long.md': 'Issued 2032-03-01. ' + 'Long document. '.repeat(10000),
    'Documents/Broken.pdf': 'not actually a PDF',
    'Documents/Due 2031-12-31.bin': 'Due 2028-10-11',
    'Downloads/Handbook.pdf': 'synthetic download',
    'Downloads/Handbook (1).pdf': 'a different download',
    'Desktop/Poster export.png': 'synthetic design',
    'Desktop/Poster export 2.png': 'synthetic export'
  }))
    await writeFile(join(home, path), bytes, { flag: 'wx' });
  const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
  const quick = async (action: string, fields = {}) => {
    const res = await request.post('/api/personal-assistant/everyday-folders', {
      headers,
      data: { hq, action, ...fields }
    });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()).folders;
  };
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
  await page.goto('/?view=map');
  const toggle = panel.getByRole('switch', { name: 'Away Mode' });
  await toggle.click();
  for (const name of managers)
    await panel.getByRole('checkbox', { name: new RegExp(name) }).check();
  await panel.getByLabel('Read contents locally for Documents').check();
  await panel.getByRole('button', { name: 'Activate Away Mode' }).click();
  await panel.getByRole('button', { name: 'Confirm this review' }).click();
  await expect(toggle).toHaveText(/Done/, { timeout: 45000 });
  // The test-only reader overlay records any content read after this point.
  await writeFile(join(home, 'inspection-only'), 'yes', { flag: 'wx' });
  const before = await view();
  expect(before.folders.map(f => f.contents)).toEqual([true, false, false]);
  for (const phone of [false, true]) {
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 960 });
    const layout = phone ? 'phone' : 'desktop';
    await report();
    if (phone)
      await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await fromReport(rooms.documents[1]);
    await expiry();
    await shot(`${layout}-report`);
    await close();
    for (const [key, [, name]] of Object.entries(rooms)) {
      await fromRoom(key, name);
      await expect(dialog).toContainText(
        key === 'documents' ? '2031-03-12 · page 2' : 'Metadata only'
      );
      if (key === 'documents') {
        await expect(dialog).toContainText('Bench notes.txt');
        await expect(dialog).toContainText('“Project: OAK-413” (page 1)');
        await expect(dialog).toContainText('“Ref: OAK-413” (passage 1)');
        await expiry();
      } else {
        await expect(dialog).not.toContainText('View evidence');
        await expect(dialog).toContainText(
          key === 'downloads' ? 'Possible copy or version' : 'Working group or export'
        );
        await expect(dialog).toContainText('Filename clue: both names group under');
      }
      await dialog.getByRole('button', { name: 'Why this?' }).click();
      await expect(dialog.locator('.away-reasons')).toContainText(
        key === 'documents'
          ? 'related work'
          : key === 'downloads'
            ? 'recurring download'
            : 'working group'
      );
      await shot(`${layout}-${key}`);
      await close();
    }
  }
  expect(await view()).toEqual(before);
  await report();
  for (const [name, label, state] of [
    ['Long.md', 'Partial local read', 'partial'],
    ['Broken.pdf', 'text unavailable', 'unreadable'],
    ['Due 2031-12-31.bin', 'unsupported format', 'unsupported']
  ]) {
    await fromReport(name);
    await expect(dialog).toContainText(label);
    if (state === 'partial') await expect(dialog).toContainText('Some text may be missing');
    else await expect(dialog).not.toContainText('Stated date');
    await shot(state);
    await close();
  }
  await fromReport(rooms.documents[1]);
  const category = dialog.locator('article').filter({ hasText: 'Possible category' });
  await category.getByRole('button', { name: 'Correct', exact: true }).click();
  await category.getByRole('textbox').fill('Garden budget');
  await category.getByRole('button', { name: 'Save correction' }).click();
  await expect(category).toContainText('Your correction: Garden budget');
  await shot('corrected');
  await close();
  await expect(panel).toContainText('Your category: Garden budget');
  await fromReport(rooms.downloads[1]);
  await dialog.getByRole('button', { name: 'Reject match' }).click();
  await expect(dialog).toContainText('Metadata only');
  await expect(dialog).not.toContainText('Handbook.pdf');
  await shot('rejected');
  await close();
  await expect(panel).toContainText('While you were away');
  await expect(panel).not.toContainText('Possible copy or version');
  expect(await readFile(estimate)).toEqual(pdf);
});
